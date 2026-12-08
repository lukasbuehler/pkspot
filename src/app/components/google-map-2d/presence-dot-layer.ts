/**
 * Presence dots drawn into one canvas instead of one AdvancedMarkerElement
 * each.
 *
 * Google repositions every advanced marker in JavaScript on each frame of a
 * vector-map pan, restyles it, and measures every clickable one for keyboard
 * focus. A dense city view has dozens of these 6–7 px dots, which made that
 * per-frame work the largest cost of a pan on Android. One canvas redrawn in
 * `draw()` costs a few drawing calls per dot instead.
 *
 * Taps are hit-tested by the map component (see `dotAt`), because the canvas
 * takes no pointer events and the map keeps its gestures.
 */

export interface PresenceDotStyle {
  fill: string;
  border: string;
  /** Outer diameter in CSS px, border included. */
  size: number;
}

export interface PresenceDot<T = unknown> {
  id: string;
  location: google.maps.LatLngLiteral;
  style: PresenceDotStyle;
  /** What a tap on the dot selects. */
  target: T;
}

/** Extra reach around a dot for a finger, in CSS px. */
const TAP_SLOP_PX = 10;
const DOT_OPACITY = 0.82;

export function createPresenceDotLayer<T>(map: google.maps.Map): PresenceDotLayer<T> {
  // google.maps is loaded at runtime, so the subclass is built here.
  class Layer extends google.maps.OverlayView implements PresenceDotLayer<T> {
    private canvas: HTMLCanvasElement | null = null;
    private dots: readonly PresenceDot<T>[] = [];
    // Web Mercator world coordinates (0..1) of `dots`, computed once per set.
    private world: Float64Array = new Float64Array(0);
    // The dots as last painted, for hit-testing: `drawnIndex[k]` is the index
    // in `drawnDots` of the dot painted at (`drawnX[k]`, `drawnY[k]`). Kept
    // apart from `dots`, which may already be newer than the canvas.
    private drawnDots: readonly PresenceDot<T>[] = [];
    private drawnIndex: number[] = [];
    private drawnX: number[] = [];
    private drawnY: number[] = [];
    private pendingFrame: number | null = null;

    override onAdd(): void {
      const canvas = document.createElement("canvas");
      canvas.className = "presence-dot-layer";
      canvas.setAttribute("aria-hidden", "true");
      const style = canvas.style;
      style.position = "absolute";
      style.pointerEvents = "none";
      style.left = "0";
      style.top = "0";
      this.canvas = canvas;
      // Below every marker: the dots were the lowest markers before too.
      this.getPanes()?.overlayLayer.appendChild(canvas);
    }

    override onRemove(): void {
      if (this.pendingFrame !== null) cancelAnimationFrame(this.pendingFrame);
      this.pendingFrame = null;
      this.canvas?.remove();
      this.canvas = null;
      this.drawnDots = [];
      this.drawnIndex = [];
      this.drawnX = [];
      this.drawnY = [];
    }

    setDots(dots: readonly PresenceDot<T>[]): void {
      if (dots === this.dots) return;
      this.dots = dots;
      const world = new Float64Array(dots.length * 2);
      dots.forEach((dot, i) => {
        const [x, y] = toWorld(dot.location.lat, dot.location.lng);
        world[i * 2] = x;
        world[i * 2 + 1] = y;
      });
      this.world = world;
      // The dots change on many change-detection passes during a pan, while
      // Google also calls draw() for every camera frame. Drawing once per
      // frame at most keeps that from repeating the whole canvas.
      this.pendingFrame ??= requestAnimationFrame(() => {
        this.pendingFrame = null;
        this.draw();
      });
    }

    override draw(): void {
      // A camera frame paints the latest dots too.
      if (this.pendingFrame !== null) {
        cancelAnimationFrame(this.pendingFrame);
        this.pendingFrame = null;
      }
      const canvas = this.canvas;
      const projection = this.getProjection();
      const mapDiv = map.getDiv();
      if (!canvas || !projection) return;
      const width = mapDiv.clientWidth;
      const height = mapDiv.clientHeight;
      // The canvas covers the visible map. Overlay panes are positioned in
      // "div pixels", which move against the container during a pan.
      // Where the container's top left corner sits in div pixels.
      const center = map.getCenter();
      const centerDiv = center && projection.fromLatLngToDivPixel(center);
      const centerContainer = center && projection.fromLatLngToContainerPixel(center);
      if (!center || !centerDiv || !centerContainer) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const pixelWidth = Math.round(width * dpr);
      const pixelHeight = Math.round(height * dpr);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
      }
      canvas.style.transform = `translate(${centerDiv.x - centerContainer.x}px, ${centerDiv.y - centerContainer.y}px)`;

      const context = canvas.getContext("2d");
      if (!context) return;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, width, height);
      context.globalAlpha = DOT_OPACITY;
      const drawnIndex: number[] = [];
      const drawnX: number[] = [];
      const drawnY: number[] = [];
      const affine = this.worldToContainer(projection, center);
      const world = this.world;
      const dots = this.dots;
      // Grouped by style, so the fill colour changes only a few times a frame.
      // Indices into drawnX/drawnY, per style.
      const byStyle = new Map<PresenceDotStyle, number[]>();
      for (let i = 0; i < dots.length; i++) {
        const dot = dots[i];
        let x: number;
        let y: number;
        if (affine) {
          // Take the copy of the world nearest the center.
          let dx = world[i * 2] - affine.cx;
          dx -= Math.round(dx);
          const dy = world[i * 2 + 1] - affine.cy;
          x = affine.x0 + dx * affine.ax + dy * affine.bx;
          y = affine.y0 + dx * affine.ay + dy * affine.by;
        } else {
          const point = projection.fromLatLngToContainerPixel(
            new google.maps.LatLng(dot.location.lat, dot.location.lng),
          );
          if (!point) continue;
          x = point.x;
          y = point.y;
        }
        const r = dot.style.size / 2;
        if (x < -r || y < -r || x > width + r || y > height + r) continue;
        let group = byStyle.get(dot.style);
        if (!group) byStyle.set(dot.style, (group = []));
        group.push(drawnX.length);
        drawnIndex.push(i);
        drawnX.push(x);
        drawnY.push(y);
      }
      for (const [style, group] of byStyle) {
        const r = style.size / 2;
        fillCircles(context, group, drawnX, drawnY, r, style.border);
        fillCircles(context, group, drawnX, drawnY, Math.max(r - 1, 0), style.fill);
      }
      this.drawnDots = dots;
      this.drawnIndex = drawnIndex;
      this.drawnX = drawnX;
      this.drawnY = drawnY;
    }

    /**
     * World to container pixels for this frame, as one affine map.
     *
     * `draw()` runs on every camera frame of a pan, and one
     * `fromLatLngToContainerPixel` call per dot was most of its cost. Three
     * calls near the center give the scale and rotation; the rest is
     * arithmetic. A tilted camera is a perspective view that no affine map
     * matches, so it falls back to projecting each dot.
     */
    private worldToContainer(
      projection: google.maps.MapCanvasProjection,
      center: google.maps.LatLng,
    ): WorldToContainer | null {
      if (map.getTilt()) return null;
      const [cx, cy] = toWorld(center.lat(), center.lng());
      // About 100 px at the current zoom, so rounding stays small.
      const step = 100 / (256 * 2 ** (map.getZoom() ?? 0));
      const p0 = projection.fromLatLngToContainerPixel(center);
      const p1 = projection.fromLatLngToContainerPixel(fromWorld(cx + step, cy));
      const p2 = projection.fromLatLngToContainerPixel(fromWorld(cx, cy + step));
      if (!p0 || !p1 || !p2) return null;
      return {
        cx,
        cy,
        x0: p0.x,
        y0: p0.y,
        ax: (p1.x - p0.x) / step,
        ay: (p1.y - p0.y) / step,
        bx: (p2.x - p0.x) / step,
        by: (p2.y - p0.y) / step,
      };
    }

    dotAt(latLng: google.maps.LatLng | google.maps.LatLngLiteral): PresenceDot<T> | null {
      const projection = this.getProjection();
      if (!projection) return null;
      const point = projection.fromLatLngToContainerPixel(
        latLng instanceof google.maps.LatLng ? latLng : new google.maps.LatLng(latLng),
      );
      if (!point) return null;
      let best: PresenceDot<T> | null = null;
      let bestDistance = Infinity;
      // Later dots are drawn on top; prefer them on a tie.
      for (let k = this.drawnIndex.length - 1; k >= 0; k--) {
        const dot = this.drawnDots[this.drawnIndex[k]];
        if (!dot) continue;
        const distance = Math.hypot(point.x - this.drawnX[k], point.y - this.drawnY[k]);
        if (distance <= dot.style.size / 2 + TAP_SLOP_PX && distance < bestDistance) {
          best = dot;
          bestDistance = distance;
        }
      }
      return best;
    }
  }
  const layer = new Layer();
  layer.setMap(map);
  return layer;
}

/** Affine map from world coordinates (0..1) to container pixels. */
interface WorldToContainer {
  cx: number;
  cy: number;
  x0: number;
  y0: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

function fillCircles(
  context: CanvasRenderingContext2D,
  group: readonly number[],
  xs: readonly number[],
  ys: readonly number[],
  r: number,
  color: string,
): void {
  context.fillStyle = color;
  // One path per circle. Skia draws a lone circle as a fast oval; one path
  // holding every circle went through general path rendering and doubled
  // GPU jank during pans on a Pixel 8 Pro.
  for (const k of group) {
    context.beginPath();
    context.arc(xs[k], ys[k], r, 0, Math.PI * 2);
    context.fill();
  }
}

/** Web Mercator world coordinates, both in 0..1. */
export function toWorld(lat: number, lng: number): [number, number] {
  const sin = Math.min(Math.max(Math.sin((lat * Math.PI) / 180), -0.9999), 0.9999);
  return [(lng + 180) / 360, 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)];
}

function fromWorld(x: number, y: number): google.maps.LatLng {
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
  return new google.maps.LatLng(lat, x * 360 - 180, true);
}

export interface PresenceDotLayer<T> {
  setDots(dots: readonly PresenceDot<T>[]): void;
  /** The dot under a tap at this location, if any. */
  dotAt(latLng: google.maps.LatLng | google.maps.LatLngLiteral): PresenceDot<T> | null;
  setMap(map: google.maps.Map | null): void;
}
