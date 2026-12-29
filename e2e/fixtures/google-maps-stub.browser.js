/**
 * A stand-in for the Google Maps JavaScript API, answered to the app's own
 * script request by google-maps.ts. It runs in the page, so it is plain
 * browser JavaScript and never loads anything itself.
 *
 * It keeps a real Web Mercator camera (bounds, projection, fitting, dragging,
 * wheel zoom, taps), real `gmp-advanced-marker` elements and overlay panes, so
 * the app's own map code runs unchanged. It draws no map: there are no tiles,
 * and circles, polygons, rectangles and classic markers only keep their state.
 * Google collision handling and marker dragging are left out. Place lookups
 * find nothing.
 *
 * Only what the app uses is here. Anything else is missing on purpose, so new
 * code fails with a clear "not a constructor" or "not a function" error
 * instead of passing against a guess.
 */
(() => {
  "use strict";

  const TILE = 256;
  const MAX_ZOOM = 22;
  /** Margin fitBounds() leaves when the caller gives no padding, as Google does. */
  const DEFAULT_FIT_PADDING = 45;
  /** How long the camera must rest before "idle". */
  const IDLE_DELAY_MS = 50;
  /** Pointer travel that turns a press into a drag, in CSS px. */
  const DRAG_THRESHOLD_PX = 4;

  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  const wrapLng = (lng) => (lng >= -180 && lng <= 180 ? lng : ((((lng + 180) % 360) + 360) % 360) - 180);

  /** Web Mercator world coordinates, 0..1 from the north-west corner. */
  const toWorld = (latLng) => {
    const sin = clamp(Math.sin((latLng.lat() * Math.PI) / 180), -0.9999, 0.9999);
    return { x: (latLng.lng() + 180) / 360, y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI) };
  };
  const fromWorld = ({ x, y }) =>
    new LatLng((Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI, x * 360 - 180);

  // --- Events and observable objects ------------------------------------------

  class MVCObject {
    #listeners = new Map();
    #values = {};

    addListener(name, handler) {
      if (!this.#listeners.has(name)) this.#listeners.set(name, new Set());
      const entry = { handler };
      this.#listeners.get(name).add(entry);
      return { remove: () => this.#listeners.get(name)?.delete(entry) };
    }
    /** Used by `google.maps.event`, not part of the public class in Google's API. */
    emitStubEvent(name, ...args) {
      for (const { handler } of [...(this.#listeners.get(name) ?? [])]) handler.apply(this, args);
    }
    clearStubListeners(name) {
      if (name) this.#listeners.delete(name);
      else this.#listeners.clear();
    }
    get(key) {
      return this.#values[key];
    }
    set(key, value) {
      if (this.#values[key] === value) return;
      this.#values[key] = value;
      this.emitStubEvent(`${key.toLowerCase()}_changed`);
    }
    setValues(values) {
      for (const [key, value] of Object.entries(values ?? {})) if (value !== undefined) this.set(key, value);
    }
  }

  class MVCArray extends MVCObject {
    #items;
    constructor(items = []) {
      super();
      this.#items = [...items];
    }
    getArray() {
      return this.#items;
    }
    getAt(index) {
      return this.#items[index];
    }
    getLength() {
      return this.#items.length;
    }
    forEach(callback) {
      this.#items.forEach(callback);
    }
    insertAt(index, item) {
      this.#items.splice(index, 0, item);
      this.emitStubEvent("insert_at", index);
    }
    removeAt(index) {
      const [removed] = this.#items.splice(index, 1);
      this.emitStubEvent("remove_at", index, removed);
      return removed;
    }
    setAt(index, item) {
      const previous = this.#items[index];
      this.#items[index] = item;
      this.emitStubEvent("set_at", index, previous);
    }
    push(item) {
      this.insertAt(this.#items.length, item);
      return this.#items.length;
    }
    clear() {
      while (this.#items.length) this.removeAt(this.#items.length - 1);
    }
  }

  const event = {
    addListener: (target, name, handler) => target.addListener(name, handler),
    addListenerOnce(target, name, handler) {
      const listener = target.addListener(name, function (...args) {
        listener.remove();
        handler.apply(this, args);
      });
      return listener;
    },
    removeListener: (listener) => listener?.remove(),
    clearListeners: (target, name) => target.clearStubListeners(name),
    clearInstanceListeners: (target) => target.clearStubListeners(),
    trigger: (target, name, ...args) => target.emitStubEvent(name, ...args),
  };

  // --- Geometry ---------------------------------------------------------------

  class Point {
    constructor(x, y) {
      this.x = x;
      this.y = y;
    }
  }

  class LatLng {
    #lat;
    #lng;
    constructor(latOrLiteral, lng, noWrap = false) {
      const literal = typeof latOrLiteral === "object" ? LatLng.literal(latOrLiteral) : { lat: latOrLiteral, lng };
      if (!Number.isFinite(literal.lat) || !Number.isFinite(literal.lng)) {
        throw new TypeError(`LatLng: not a valid position: ${literal.lat}, ${literal.lng}`);
      }
      this.#lat = clamp(literal.lat, -90, 90);
      this.#lng = noWrap ? literal.lng : wrapLng(literal.lng);
    }
    static literal(value) {
      return typeof value.lat === "function" ? { lat: value.lat(), lng: value.lng() } : value;
    }
    static from(value) {
      return value instanceof LatLng ? value : new LatLng(value);
    }
    lat() {
      return this.#lat;
    }
    lng() {
      return this.#lng;
    }
    equals(other) {
      return !!other && Math.abs(this.#lat - other.lat()) < 1e-9 && Math.abs(this.#lng - other.lng()) < 1e-9;
    }
    toJSON() {
      return { lat: this.#lat, lng: this.#lng };
    }
  }

  /** `west` may be larger than `east`: the area then crosses the 180° meridian. */
  class LatLngBounds {
    #box = null;
    constructor(swOrBounds, ne) {
      if (!swOrBounds) return;
      if (swOrBounds instanceof LatLngBounds) this.#box = swOrBounds.toJSON();
      else if ("north" in swOrBounds) {
        const { north, south, east, west } = swOrBounds;
        this.#box = { north, south, east, west };
      } else {
        const sw = LatLng.from(swOrBounds);
        const corner = LatLng.from(ne ?? swOrBounds);
        this.#box = { north: corner.lat(), south: sw.lat(), east: corner.lng(), west: sw.lng() };
      }
    }
    static from(value) {
      return value instanceof LatLngBounds ? value : new LatLngBounds(value);
    }
    isEmpty() {
      return !this.#box || this.#box.south > this.#box.north;
    }
    getSouthWest() {
      return new LatLng(this.#box.south, this.#box.west);
    }
    getNorthEast() {
      return new LatLng(this.#box.north, this.#box.east);
    }
    getCenter() {
      const { north, south, east, west } = this.#box;
      return new LatLng((north + south) / 2, (west + (east < west ? east + 360 : east)) / 2);
    }
    contains(position) {
      if (this.isEmpty()) return false;
      const { lat, lng } = LatLng.from(position).toJSON();
      const { north, south, east, west } = this.#box;
      const insideLng = west <= east ? lng >= west && lng <= east : lng >= west || lng <= east;
      return lat >= south && lat <= north && insideLng;
    }
    extend(position) {
      const { lat, lng } = LatLng.from(position).toJSON();
      if (!this.#box) {
        this.#box = { north: lat, south: lat, east: lng, west: lng };
        return this;
      }
      this.#box.north = Math.max(this.#box.north, lat);
      this.#box.south = Math.min(this.#box.south, lat);
      if (!this.contains({ lat: this.#box.south, lng })) {
        // Grow towards the nearer side.
        const eastward = (((lng - this.#box.east) % 360) + 360) % 360;
        const westward = (((this.#box.west - lng) % 360) + 360) % 360;
        if (eastward <= westward) this.#box.east = lng;
        else this.#box.west = lng;
      }
      return this;
    }
    union(other) {
      const bounds = LatLngBounds.from(other);
      return this.extend(bounds.getSouthWest()).extend(bounds.getNorthEast());
    }
    toJSON() {
      return this.#box ? { ...this.#box } : { north: -1, south: 1, east: -180, west: 180 };
    }
  }

  // --- Map --------------------------------------------------------------------

  const element = (style, className = "") => {
    const node = document.createElement("div");
    node.className = className;
    node.style.cssText = style;
    return node;
  };

  class StubMap extends MVCObject {
    controls = new Proxy([], {
      get: (target, key) => (/^\d+$/u.test(String(key)) ? (target[key] ??= new MVCArray()) : target[key]),
    });
    overlayMapTypes = new MVCArray();

    #div;
    #root;
    #pane;
    #panes = {};
    #options = {};
    #world = { x: 0.5, y: 0.5 };
    #zoom = 0;
    #size = { width: 0, height: 0 };
    /** World pixels (at `paneZoom`) of the pane's origin. A pan only moves the pane. */
    #paneOrigin = { x: 0, y: 0 };
    #paneZoom = null;
    /** Runs once the map has a size; a map that is still hidden cannot fit bounds. */
    #pendingFit = null;
    #frame = null;
    #idleTimer = null;
    #tilesLoaded = false;
    /** Markers and overlays, each with `layoutOnStubMap()`. */
    #children = new Set();

    constructor(div, options = {}) {
      super();
      this.#div = div;
      div.style.overflow = "hidden";
      if (getComputedStyle(div).position === "static") div.style.position = "relative";
      this.#root = element("position:absolute;inset:0;overflow:hidden;background:#242f3e", "gm-style");
      this.#pane = element("position:absolute;left:0;top:0;width:0;height:0");
      for (const [index, name] of ["mapPane", "overlayLayer", "markerLayer", "overlayMouseTarget", "floatPane"].entries()) {
        this.#panes[name] = element(`position:absolute;left:0;top:0;z-index:${100 + index}`);
        this.#pane.append(this.#panes[name]);
      }
      this.#root.append(this.#pane, ...StubMap.#credits());
      div.replaceChildren(this.#root);
      this.setOptions(options);
      this.#listenForGestures();
      new ResizeObserver(() => this.#measure()).observe(div);
      this.#measure();
    }

    /**
     * The logo and credit row in the structure the app's styles place:
     * `.gm-style-cc` parts in one bottom-right row, the logo's parent on the left.
     */
    static #credits() {
      const row = element("position:absolute;right:0;bottom:0;z-index:1000001;display:flex;height:14px;font:10px/14px sans-serif;color:#fff");
      for (const text of ["Map stub", "Terms"]) {
        const part = element("padding:0 6px", "gm-style-cc");
        part.textContent = text;
        row.append(part);
      }
      const corner = element("position:absolute;left:0;bottom:0;z-index:1000000;margin:0 5px");
      const logo = element("width:66px;height:26px");
      logo.title = "Google Maps stub";
      corner.append(logo);
      return [corner, row];
    }

    getDiv() {
      return this.#div;
    }
    getCenter() {
      return fromWorld(this.#world);
    }
    getZoom() {
      return this.#zoom;
    }
    /** Undefined until the map has been laid out, as in Google's API. */
    getBounds() {
      const { width, height } = this.#size;
      if (!width || !height) return undefined;
      const scale = TILE * 2 ** this.#zoom;
      const halfX = width / 2 / scale;
      const northWest = fromWorld({ x: 0, y: Math.max(0, this.#world.y - height / 2 / scale) });
      const southEast = fromWorld({ x: 0, y: Math.min(1, this.#world.y + height / 2 / scale) });
      const wholeWorld = halfX >= 0.5;
      return new LatLngBounds({
        north: northWest.lat(),
        south: southEast.lat(),
        west: wholeWorld ? -180 : wrapLng((this.#world.x - halfX) * 360 - 180),
        east: wholeWorld ? 180 : wrapLng((this.#world.x + halfX) * 360 - 180),
      });
    }
    getHeading() {
      return this.#options.heading ?? 0;
    }
    getTilt() {
      return this.#options.tilt ?? 0;
    }
    getMapTypeId() {
      return this.#options.mapTypeId ?? "roadmap";
    }
    /** The stub draws no vector map, so it never claims to be one. */
    getRenderingType() {
      return "RASTER";
    }
    getMapCapabilities() {
      return { isAdvancedMarkersAvailable: true, isDataDrivenStylingAvailable: false };
    }
    getHeadingInteractionEnabled() {
      return this.#options.headingInteractionEnabled ?? null;
    }
    getTiltInteractionEnabled() {
      return this.#options.tiltInteractionEnabled ?? null;
    }
    getProjection() {
      return {
        fromLatLngToPoint: (latLng) => {
          const { x, y } = toWorld(LatLng.from(latLng));
          return new Point(x * TILE, y * TILE);
        },
        fromPointToLatLng: ({ x, y }) => fromWorld({ x: x / TILE, y: y / TILE }),
      };
    }

    setOptions(options) {
      const { center, zoom, ...rest } = options ?? {};
      const mapTypeBefore = this.getMapTypeId();
      for (const [key, value] of Object.entries(rest)) if (value !== undefined) this.#options[key] = value;
      if (this.#options.backgroundColor) this.#root.style.backgroundColor = this.#options.backgroundColor;
      this.#root.style.touchAction = this.#options.gestureHandling === "cooperative" ? "pan-x pan-y" : "none";
      if (this.getMapTypeId() !== mapTypeBefore) this.emitStubEvent("maptypeid_changed");
      this.moveCamera({ center: center ?? undefined, zoom: zoom ?? undefined });
    }
    setCenter(center) {
      this.moveCamera({ center });
    }
    setZoom(zoom) {
      this.moveCamera({ zoom });
    }
    setMapTypeId(mapTypeId) {
      this.setOptions({ mapTypeId });
    }
    setHeading(heading) {
      this.#options.heading = heading;
      this.emitStubEvent("heading_changed");
    }
    setTilt(tilt) {
      this.#options.tilt = tilt;
      this.emitStubEvent("tilt_changed");
    }
    setHeadingInteractionEnabled(enabled) {
      this.#options.headingInteractionEnabled = enabled;
    }
    setTiltInteractionEnabled(enabled) {
      this.#options.tiltInteractionEnabled = enabled;
    }
    moveCamera({ center, zoom }) {
      if (center || zoom !== undefined) this.#pendingFit = null;
      this.#moveTo(center ? toWorld(LatLng.from(center)) : this.#world, zoom ?? this.#zoom);
    }
    panTo(center) {
      this.setCenter(center);
    }
    panBy(x, y) {
      const scale = TILE * 2 ** this.#zoom;
      this.#moveTo({ x: this.#world.x + x / scale, y: this.#world.y + y / scale }, this.#zoom);
    }
    panToBounds(bounds) {
      this.setCenter(LatLngBounds.from(bounds).getCenter());
    }
    fitBounds(bounds, padding = DEFAULT_FIT_PADDING) {
      const target = LatLngBounds.from(bounds);
      if (target.isEmpty()) return;
      this.#pendingFit = () => {
        const pad = typeof padding === "number"
          ? { top: padding, right: padding, bottom: padding, left: padding }
          : { top: 0, right: 0, bottom: 0, left: 0, ...padding };
        const northEast = toWorld(target.getNorthEast());
        const southWest = toWorld(target.getSouthWest());
        const spanX = northEast.x < southWest.x ? northEast.x + 1 - southWest.x : northEast.x - southWest.x;
        const spanY = southWest.y - northEast.y;
        const zoomFor = (pixels, span) => Math.log2(Math.max(pixels, 1) / TILE / Math.max(span, 1e-12));
        const fitted = this.#allowedZoom(Math.min(
          zoomFor(this.#size.width - pad.left - pad.right, spanX),
          zoomFor(this.#size.height - pad.top - pad.bottom, spanY),
        ), Math.floor);
        const scale = TILE * 2 ** fitted;
        this.#moveTo({
          x: southWest.x + spanX / 2 + (pad.right - pad.left) / 2 / scale,
          y: northEast.y + spanY / 2 + (pad.bottom - pad.top) / 2 / scale,
        }, fitted);
      };
      this.#applyPendingFit();
    }

    // Used by the stub's markers and overlays.

    attachStubChild(child) {
      this.#children.add(child);
      if (this.#paneZoom !== null) child.layoutOnStubMap();
    }
    detachStubChild(child) {
      this.#children.delete(child);
    }
    getStubPanes() {
      return this.#panes;
    }
    /** Position in the panes. Takes the copy of the world nearest the centre. */
    stubPanePixel(latLng) {
      const world = toWorld(LatLng.from(latLng));
      const scale = TILE * 2 ** this.#paneZoom;
      const x = world.x - Math.round(world.x - this.#world.x);
      return new Point(x * scale - this.#paneOrigin.x, world.y * scale - this.#paneOrigin.y);
    }
    stubContainerPixel(latLng) {
      const pane = this.stubPanePixel(latLng);
      const offset = this.#paneOffset();
      return new Point(pane.x + offset.x, pane.y + offset.y);
    }
    stubLatLngAt({ x, y }) {
      const scale = TILE * 2 ** this.#zoom;
      return fromWorld({
        x: this.#world.x + (x - this.#size.width / 2) / scale,
        y: this.#world.y + (y - this.#size.height / 2) / scale,
      });
    }
    stubLatLngAtPanePixel({ x, y }) {
      const offset = this.#paneOffset();
      return this.stubLatLngAt({ x: x + offset.x, y: y + offset.y });
    }

    #paneOffset() {
      const scale = TILE * 2 ** this.#zoom;
      return {
        x: this.#paneOrigin.x - this.#world.x * scale + this.#size.width / 2,
        y: this.#paneOrigin.y - this.#world.y * scale + this.#size.height / 2,
      };
    }

    #allowedZoom(zoom, round = Math.round) {
      const { minZoom, maxZoom, isFractionalZoomEnabled } = this.#options;
      const whole = isFractionalZoomEnabled ? zoom : round(zoom);
      return clamp(whole, minZoom ?? 0, maxZoom ?? MAX_ZOOM);
    }

    #moveTo(world, requestedZoom) {
      const zoom = this.#allowedZoom(requestedZoom);
      const box = this.#options.restriction?.latLngBounds;
      let next = { x: world.x - Math.floor(world.x), y: clamp(world.y, 0, 1) };
      if (box) {
        const { north, south, east, west } = LatLngBounds.from(box).toJSON();
        const { lat, lng } = fromWorld(next).toJSON();
        next = toWorld(new LatLng(clamp(lat, south, north), west <= east ? clamp(lng, west, east) : lng));
      }
      const centerChanged = next.x !== this.#world.x || next.y !== this.#world.y;
      const zoomChanged = zoom !== this.#zoom;
      if (!centerChanged && !zoomChanged) return;
      this.#world = next;
      this.#zoom = zoom;
      if (centerChanged) this.emitStubEvent("center_changed");
      if (zoomChanged) this.emitStubEvent("zoom_changed");
      this.#requestDraw();
    }

    #measure() {
      const { clientWidth: width, clientHeight: height } = this.#div;
      if (width === this.#size.width && height === this.#size.height) return;
      this.#size = { width, height };
      this.#applyPendingFit();
      this.#requestDraw();
    }

    #applyPendingFit() {
      if (!this.#pendingFit || !this.#size.width || !this.#size.height) return;
      const fit = this.#pendingFit;
      this.#pendingFit = null;
      fit();
    }

    #requestDraw() {
      this.#frame ??= requestAnimationFrame(() => {
        this.#frame = null;
        if (this.#size.width && this.#size.height) this.#draw();
      });
    }

    #draw() {
      const offset = this.#paneOffset();
      // Start the panes afresh after a zoom, and before a long pan carries them
      // so far that a marker belongs on another copy of the world.
      const relayout = this.#paneZoom !== this.#zoom ||
        Math.abs(offset.x) > this.#size.width || Math.abs(offset.y) > this.#size.height;
      if (relayout) {
        const scale = TILE * 2 ** this.#zoom;
        this.#paneZoom = this.#zoom;
        this.#paneOrigin = {
          x: this.#world.x * scale - this.#size.width / 2,
          y: this.#world.y * scale - this.#size.height / 2,
        };
      }
      const { x, y } = this.#paneOffset();
      this.#pane.style.transform = `translate(${x}px, ${y}px)`;
      for (const child of [...this.#children]) child.layoutOnStubMap(!relayout);
      this.emitStubEvent("bounds_changed");
      clearTimeout(this.#idleTimer);
      this.#idleTimer = setTimeout(() => {
        if (!this.#tilesLoaded) {
          this.#tilesLoaded = true;
          this.emitStubEvent("tilesloaded");
        }
        this.emitStubEvent("idle");
      }, IDLE_DELAY_MS);
    }

    #pixelOf(domEvent) {
      const box = this.#div.getBoundingClientRect();
      return new Point(domEvent.clientX - box.left, domEvent.clientY - box.top);
    }

    #zoomAround(pixel, zoom) {
      const allowed = this.#allowedZoom(zoom);
      const anchor = toWorld(this.stubLatLngAt(pixel));
      const scale = TILE * 2 ** allowed;
      this.#moveTo({
        x: anchor.x - (pixel.x - this.#size.width / 2) / scale,
        y: anchor.y - (pixel.y - this.#size.height / 2) / scale,
      }, allowed);
    }

    #listenForGestures() {
      const root = this.#root;
      let press = null;
      let dragged = false;
      const mayMove = () => this.#options.gestureHandling !== "none";

      root.addEventListener("pointerdown", (down) => {
        dragged = false;
        if (!down.isPrimary || down.button !== 0) return;
        press = { id: down.pointerId, x: down.clientX, y: down.clientY, dragging: false };
      });
      root.addEventListener("pointermove", (move) => {
        if (press?.id !== move.pointerId || !mayMove()) return;
        // Released outside the map before the drag began, so no pointerup came.
        if (!(move.buttons & 1)) {
          press = null;
          return;
        }
        // Cooperative maps leave one-finger swipes to the page.
        if (this.#options.gestureHandling === "cooperative" && move.pointerType === "touch") return;
        const x = move.clientX - press.x;
        const y = move.clientY - press.y;
        if (!press.dragging) {
          if (Math.hypot(x, y) < DRAG_THRESHOLD_PX) return;
          press.dragging = dragged = true;
          root.setPointerCapture(move.pointerId);
          this.emitStubEvent("dragstart");
        }
        press.x = move.clientX;
        press.y = move.clientY;
        this.panBy(-x, -y);
        this.emitStubEvent("drag");
      });
      const release = (up) => {
        if (press?.id !== up.pointerId) return;
        if (press.dragging) this.emitStubEvent("dragend");
        press = null;
      };
      root.addEventListener("pointerup", release);
      root.addEventListener("pointercancel", release);

      root.addEventListener("wheel", (wheel) => {
        if (!mayMove() || this.#options.scrollwheel === false) return;
        if (this.#options.gestureHandling === "cooperative" && !wheel.ctrlKey && !wheel.metaKey) return;
        wheel.preventDefault();
        const step = this.#options.isFractionalZoomEnabled ? -wheel.deltaY / 300 : -Math.sign(wheel.deltaY);
        this.#zoomAround(this.#pixelOf(wheel), this.#zoom + step);
      }, { passive: false });

      const mouseEvent = (domEvent) => {
        const pixel = this.#pixelOf(domEvent);
        return { domEvent, latLng: this.stubLatLngAt(pixel), pixel, stop: () => domEvent.stopPropagation() };
      };
      const reachesMap = (domEvent) =>
        !dragged && !domEvent.target.closest?.("gmp-advanced-marker")?.gmpClickable;
      root.addEventListener("click", (click) => {
        if (reachesMap(click)) this.emitStubEvent("click", mouseEvent(click));
      });
      root.addEventListener("dblclick", (dblclick) => {
        if (!reachesMap(dblclick)) return;
        this.emitStubEvent("dblclick", mouseEvent(dblclick));
        if (mayMove() && !this.#options.disableDoubleClickZoom) {
          this.#zoomAround(this.#pixelOf(dblclick), this.#zoom + 1);
        }
      });
    }
  }

  class OverlayView extends MVCObject {
    #map = null;
    #added = false;
    getMap() {
      return this.#map;
    }
    setMap(map) {
      if (this.#map === map) return;
      if (this.#map) {
        this.#map.detachStubChild(this);
        if (this.#added) this.onRemove();
        this.#added = false;
      }
      this.#map = map;
      map?.attachStubChild(this);
    }
    layoutOnStubMap() {
      if (!this.#added) {
        this.#added = true;
        this.onAdd();
      }
      this.draw();
    }
    getPanes() {
      return this.#added ? this.#map.getStubPanes() : null;
    }
    getProjection() {
      const map = this.#map;
      if (!map || !this.#added) return undefined;
      return {
        fromLatLngToDivPixel: (latLng) => map.stubPanePixel(latLng),
        fromLatLngToContainerPixel: (latLng) => map.stubContainerPixel(latLng),
        fromDivPixelToLatLng: (pixel) => map.stubLatLngAtPanePixel(pixel),
        fromContainerPixelToLatLng: (pixel) => map.stubLatLngAt(pixel),
      };
    }
    onAdd() {}
    draw() {}
    onRemove() {}
  }

  // --- Markers and shapes -----------------------------------------------------

  class AdvancedMarkerElement extends HTMLElement {
    #map = null;
    #position = null;
    #content = null;
    /** Google wraps the content too. The app's styles take its taps away by this class name. */
    #container = document.createElement("div");
    #clickable = false;
    #draggable = false;
    #zIndex = null;
    #anchor = { left: "-50%", top: "-100%" };
    /** Backs `addListener`; the element itself already is an EventTarget. */
    #events = new MVCObject();
    collisionBehavior;

    constructor(options = {}) {
      super();
      this.style.cssText = "position:absolute;left:0;top:0";
      this.#container.className = "stub-content-container";
      this.append(this.#container);
      const { map, title, ...rest } = options;
      if (title) this.title = title;
      for (const [key, value] of Object.entries(rest)) if (value !== undefined) this[key] = value;
      this.#updatePointerEvents();
      this.addEventListener("click", (click) => this.#activate(click));
      this.addEventListener("keydown", (keydown) => {
        if (!this.#clickable || keydown.target !== this) return;
        if (keydown.key !== "Enter" && keydown.key !== " ") return;
        // Space would scroll the page.
        keydown.preventDefault();
        this.#activate(keydown);
      });
      this.map = map ?? null;
    }
    #activate(domEvent) {
      if (!this.#clickable) return;
      this.dispatchEvent(new Event("gmp-click"));
      this.#events.emitStubEvent("click", { domEvent, latLng: this.#position && LatLng.from(this.#position) });
    }
    addListener(name, handler) {
      return this.#events.addListener(name, handler);
    }
    get map() {
      return this.#map;
    }
    set map(map) {
      if (this.#map === (map ?? null)) return;
      this.#map?.detachStubChild(this);
      this.remove();
      this.#map = map ?? null;
      this.#map?.attachStubChild(this);
    }
    get position() {
      return this.#position;
    }
    set position(position) {
      this.#position = position ? LatLng.from(position).toJSON() : null;
      this.layoutOnStubMap();
    }
    get content() {
      return this.#content;
    }
    set content(content) {
      this.#content = content ?? null;
      this.#container.replaceChildren(...(content ? [content] : []));
    }
    get zIndex() {
      return this.#zIndex;
    }
    set zIndex(zIndex) {
      this.#zIndex = zIndex ?? null;
      this.style.zIndex = zIndex ?? "";
    }
    get anchorLeft() {
      return this.#anchor.left;
    }
    set anchorLeft(left) {
      this.#anchor.left = left;
      this.layoutOnStubMap();
    }
    get anchorTop() {
      return this.#anchor.top;
    }
    set anchorTop(top) {
      this.#anchor.top = top;
      this.layoutOnStubMap();
    }
    get gmpClickable() {
      return this.#clickable;
    }
    /**
     * A clickable marker is a button. Google makes all markers one tab stop
     * with arrow keys between them; here each one is a tab stop.
     */
    set gmpClickable(clickable) {
      if (this.#clickable === !!clickable) return;
      this.#clickable = !!clickable;
      if (this.#clickable) {
        this.setAttribute("role", "button");
        this.tabIndex = 0;
      } else {
        this.removeAttribute("role");
        this.removeAttribute("tabindex");
      }
      this.#updatePointerEvents();
    }
    get gmpDraggable() {
      return this.#draggable;
    }
    set gmpDraggable(draggable) {
      this.#draggable = !!draggable;
      this.#updatePointerEvents();
    }
    #updatePointerEvents() {
      const pointerEvents = this.#clickable || this.#draggable ? "auto" : "none";
      this.style.pointerEvents = pointerEvents;
      this.#container.style.pointerEvents = pointerEvents;
    }
    /** The bottom centre of the content sits on the position unless an anchor says otherwise. A flat pan moves the pane instead. */
    layoutOnStubMap(paneMovedOnly = false) {
      if (!this.#map || (paneMovedOnly && this.isConnected)) return;
      if (!this.#position) {
        this.remove();
        return;
      }
      const layer = this.#map.getStubPanes().markerLayer;
      if (this.parentNode !== layer) layer.append(this);
      const { x, y } = this.#map.stubPanePixel(this.#position);
      this.style.transform = `translate(calc(${x}px + ${this.#anchor.left}), calc(${y}px + ${this.#anchor.top}))`;
    }
  }
  customElements.define("gmp-advanced-marker", AdvancedMarkerElement);

  /**
   * State only: nothing is drawn, so nothing can be tapped or dragged. The
   * constructor calls the subclass's setOptions(), before private fields of the
   * subclass exist, so shapes keep everything in `get`/`set`.
   */
  class Shape extends MVCObject {
    constructor(options) {
      super();
      this.setOptions(options);
    }
    setOptions(options) {
      this.setValues(options);
    }
    getMap() {
      return this.get("map") ?? null;
    }
    setMap(map) {
      this.set("map", map);
    }
    getVisible() {
      return this.get("visible") ?? true;
    }
    getDraggable() {
      return this.get("draggable") ?? false;
    }
    getEditable() {
      return this.get("editable") ?? false;
    }
  }

  class Marker extends Shape {
    setOptions({ position, ...options } = {}) {
      super.setOptions(options);
      if (position !== undefined) this.setPosition(position);
    }
    getPosition() {
      return this.get("position");
    }
    setPosition(position) {
      this.set("position", position && LatLng.from(position));
    }
    setTitle(title) {
      this.set("title", title);
    }
    setLabel(label) {
      this.set("label", label);
    }
    setIcon(icon) {
      this.set("icon", icon);
    }
    setClickable(clickable) {
      this.set("clickable", clickable);
    }
    setDraggable(draggable) {
      this.set("draggable", draggable);
    }
    setVisible(visible) {
      this.set("visible", visible);
    }
    setZIndex(zIndex) {
      this.set("zIndex", zIndex);
    }
  }

  class Circle extends Shape {
    setOptions({ center, ...options } = {}) {
      super.setOptions(options);
      if (center) this.setCenter(center);
    }
    getCenter() {
      return this.get("center");
    }
    setCenter(center) {
      this.set("center", LatLng.from(center));
    }
    getRadius() {
      return this.get("radius");
    }
    setRadius(radius) {
      this.set("radius", radius);
    }
  }

  class Rectangle extends Shape {
    setOptions({ bounds, ...options } = {}) {
      super.setOptions(options);
      if (bounds) this.setBounds(bounds);
    }
    getBounds() {
      return this.get("bounds");
    }
    setBounds(bounds) {
      this.set("bounds", LatLngBounds.from(bounds));
    }
  }

  class Polygon extends Shape {
    constructor(options) {
      super(options);
      if (!this.getPaths()) this.setPaths([]);
    }
    setOptions({ paths, ...options } = {}) {
      super.setOptions(options);
      if (paths) this.setPaths(paths);
    }
    getPath() {
      return this.getPaths().getAt(0);
    }
    getPaths() {
      return this.get("paths");
    }
    setPath(path) {
      this.setPaths(path);
    }
    /** Takes one path or a list of paths, each an array or an MVCArray. */
    setPaths(paths) {
      const list = (value) => (value instanceof MVCArray ? value.getArray() : value);
      const items = list(paths);
      const nested = items.length > 0 && (Array.isArray(items[0]) || items[0] instanceof MVCArray);
      const toPath = (path) => (path instanceof MVCArray ? path : new MVCArray(path.map((point) => LatLng.from(point))));
      this.set("paths", new MVCArray((nested ? items : [paths]).map(toPath)));
    }
  }

  // --- Services ---------------------------------------------------------------

  /** Every position is in Zürich, so labels made from it stay the same. */
  class Geocoder {
    async geocode() {
      return { results: [{ address_components: [{ long_name: "Zürich", short_name: "Zürich", types: ["locality"] }] }] };
    }
  }

  class Place {
    constructor({ id }) {
      this.id = id;
    }
    async fetchFields() {
      throw new Error("The Google Maps stub has no Place details.");
    }
    static async searchByText() {
      return { places: [] };
    }
    static async searchNearby() {
      return { places: [] };
    }
  }

  const settings = {};

  const libraries = {
    core: {
      ColorScheme: { DARK: "DARK", FOLLOW_SYSTEM: "FOLLOW_SYSTEM", LIGHT: "LIGHT" },
      LatLng,
      LatLngBounds,
      MVCArray,
      MVCObject,
      Point,
      Settings: { getInstance: () => settings },
      event,
    },
    maps: {
      Circle,
      FeatureType: { COUNTRY: "COUNTRY" },
      Map: StubMap,
      MapTypeId: { HYBRID: "hybrid", ROADMAP: "roadmap", SATELLITE: "satellite", TERRAIN: "terrain" },
      OverlayView,
      Polygon,
      Rectangle,
      RenderingType: { RASTER: "RASTER", UNINITIALIZED: "UNINITIALIZED", VECTOR: "VECTOR" },
    },
    marker: {
      AdvancedMarkerElement,
      CollisionBehavior: {
        OPTIONAL_AND_HIDES_LOWER_PRIORITY: "OPTIONAL_AND_HIDES_LOWER_PRIORITY",
        REQUIRED: "REQUIRED",
        REQUIRED_AND_HIDES_OPTIONAL: "REQUIRED_AND_HIDES_OPTIONAL",
      },
      Marker,
    },
    geocoding: { Geocoder },
    places: {
      AutocompleteSessionToken: class AutocompleteSessionToken {},
      AutocompleteSuggestion: { fetchAutocompleteSuggestions: async () => ({ suggestions: [] }) },
      Place,
      SearchNearbyRankPreference: { DISTANCE: "DISTANCE", POPULARITY: "POPULARITY" },
    },
  };

  window.google = {
    maps: {
      ...libraries.core,
      ...libraries.maps,
      CollisionBehavior: libraries.marker.CollisionBehavior,
      Marker,
      marker: libraries.marker,
      version: "stub",
      importLibrary: async (name) => {
        const library = libraries[name];
        if (!library) throw new Error(`The Google Maps stub has no "${name}" library.`);
        return library;
      },
    },
  };

  const callback = new URL(document.currentScript.src).searchParams.get("callback");
  // Google calls back in a later task, after the script's own load event. The
  // app reports its loading progress from both, in that order.
  if (callback) setTimeout(() => window[callback](), 0);
})();
