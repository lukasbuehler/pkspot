/**
 * Presence dots drawn into one canvas instead of one AdvancedMarkerElement
 * each.
 *
 * Google repositions every advanced marker in JavaScript on each frame of a
 * vector-map pan, restyles it, and measures every clickable one for keyboard
 * focus. A dense city view has dozens of these 6–7 px dots, which made that
 * per-frame work the largest cost of a pan on Android. One canvas costs a few
 * drawing calls per dot instead, and only when the view leaves the area it
 * already holds (see `draw`).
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
/** Painted area beyond each edge of the map, as a share of its size. */
const MARGIN = 0.3;
/**
 * Device pixels per CSS px at most. The dots are small circles; 2 keeps them
 * sharp, and the canvas with its margin stays about as large as a
 * viewport-sized one at 3.
 */
const MAX_DPR = 2;

export function createPresenceDotLayer<T>(map: google.maps.Map): PresenceDotLayer<T> {
  // google.maps is loaded at runtime, so the subclass is built here.
  class Layer extends google.maps.OverlayView implements PresenceDotLayer<T> {
    private canvas: HTMLCanvasElement | null = null;
    private dots: readonly PresenceDot<T>[] = [];
    // Web Mercator world coordinates (0..1) of `dots`, computed once per set.
    private world: Float64Array = new Float64Array(0);
    // The dots as last painted, for hit-testing: `drawnIndex[k]` is the index
    // in `drawnDots` of the dot painted at (`drawnX[k]`, `drawnY[k]`), in div
    // pixels. Kept apart from `dots`, which may already be newer.
    private drawnDots: readonly PresenceDot<T>[] = [];
    private drawnIndex: number[] = [];
    private drawnX: number[] = [];
    private drawnY: number[] = [];
    private pendingFrame: number | null = null;
    // What the canvas holds: the area it covers in div pixels and the world
    // to div pixel map it was painted with. Null when it must be repainted.
    private painted: PaintedArea | null = null;
    // The map's size in CSS px, kept by a ResizeObserver. Reading
    // `clientWidth` in every draw() forced a layout on each pan frame.
    private size: { width: number; height: number } | null = null;
    private resizeObserver: ResizeObserver | null = null;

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
      if (typeof ResizeObserver !== "undefined") {
        this.resizeObserver = new ResizeObserver(([entry]) => {
          const { width, height } = entry.contentRect;
          this.size = { width, height };
          this.repaintSoon();
        });
        this.resizeObserver.observe(map.getDiv());
      }
    }

    override onRemove(): void {
      if (this.pendingFrame !== null) cancelAnimationFrame(this.pendingFrame);
      this.pendingFrame = null;
      this.resizeObserver?.disconnect();
      this.resizeObserver = null;
      this.canvas?.remove();
      this.canvas = null;
      this.painted = null;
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
      this.repaintSoon();
    }

    /**
     * Repaint in the next frame. The dots change on many change-detection
     * passes during a pan, while Google also calls draw() for camera frames:
     * this paints once per frame at most.
     */
    private repaintSoon(): void {
      this.painted = null;
      this.pendingFrame ??= requestAnimationFrame(() => {
        this.pendingFrame = null;
        this.draw();
      });
    }

    /**
     * Google calls this for every camera frame. Overlay panes are placed in
     * "div pixels", which stay fixed to the map while it pans flat: the pane
     * moves, and the canvas with it. So a pan repaints only when the view
     * leaves the painted margin; a zoom, a tilt or new dots repaint at once.
     * Only `fromLatLngToDivPixel` is used: `fromLatLngToContainerPixel`
     * measures the map with getBoundingClientRect, a forced layout per call.
     */
    override draw(): void {
      if (this.pendingFrame !== null) {
        cancelAnimationFrame(this.pendingFrame);
        this.pendingFrame = null;
      }
      const canvas = this.canvas;
      const projection = this.getProjection();
      if (!canvas || !projection) return;
      if (!this.size) {
        const mapDiv = map.getDiv();
        this.size = { width: mapDiv.clientWidth, height: mapDiv.clientHeight };
      }
      const { width, height } = this.size;
      const center = map.getCenter();
      const centerDiv = center && projection.fromLatLngToDivPixel(center);
      if (!center || !centerDiv || !width || !height) return;
      // The map's center is the container's center.
      const view = {
        left: centerDiv.x - width / 2,
        top: centerDiv.y - height / 2,
        right: centerDiv.x + width / 2,
        bottom: centerDiv.y + height / 2,
      };
      const affine = this.worldToDiv(projection, center);
      if (this.painted && affine && stillCovers(this.painted, affine, view)) return;

      const marginX = Math.round(width * MARGIN);
      const marginY = Math.round(height * MARGIN);
      const area: PaintedArea = {
        left: Math.floor(view.left) - marginX,
        top: Math.floor(view.top) - marginY,
        right: Math.floor(view.left) + Math.ceil(width) + marginX,
        bottom: Math.floor(view.top) + Math.ceil(height) + marginY,
        affine,
      };
      const areaWidth = area.right - area.left;
      const areaHeight = area.bottom - area.top;
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      const pixelWidth = Math.round(areaWidth * dpr);
      const pixelHeight = Math.round(areaHeight * dpr);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
        canvas.style.width = `${areaWidth}px`;
        canvas.style.height = `${areaHeight}px`;
      }
      canvas.style.transform = `translate(${area.left}px, ${area.top}px)`;

      const context = canvas.getContext("2d");
      if (!context) return;
      context.setTransform(dpr, 0, 0, dpr, -area.left * dpr, -area.top * dpr);
      context.clearRect(area.left, area.top, areaWidth, areaHeight);
      context.globalAlpha = DOT_OPACITY;
      const drawnIndex: number[] = [];
      const drawnX: number[] = [];
      const drawnY: number[] = [];
      const world = this.world;
      const dots = this.dots;
      // Grouped by style, so the fill colour changes only a few times a paint.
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
          const point = projection.fromLatLngToDivPixel(
            new google.maps.LatLng(dot.location.lat, dot.location.lng),
          );
          if (!point) continue;
          x = point.x;
          y = point.y;
        }
        const r = dot.style.size / 2;
        if (x < area.left - r || y < area.top - r || x > area.right + r || y > area.bottom + r) {
          continue;
        }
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
      // A tilted view is a perspective that no affine map matches; it
      // repaints on every frame, as `painted` stays null.
      this.painted = affine ? area : null;
      this.drawnDots = dots;
      this.drawnIndex = drawnIndex;
      this.drawnX = drawnX;
      this.drawnY = drawnY;
    }

    /**
     * World to div pixels, as one affine map from three projections near the
     * center: the scale and rotation; the rest is arithmetic. Null for a
     * tilted camera.
     */
    private worldToDiv(
      projection: google.maps.MapCanvasProjection,
      center: google.maps.LatLng,
    ): WorldToDiv | null {
      if (map.getTilt()) return null;
      const [cx, cy] = toWorld(center.lat(), center.lng());
      // About 100 px at the current zoom, so rounding stays small.
      const step = 100 / (256 * 2 ** (map.getZoom() ?? 0));
      const p0 = projection.fromLatLngToDivPixel(center);
      const p1 = projection.fromLatLngToDivPixel(fromWorld(cx + step, cy));
      const p2 = projection.fromLatLngToDivPixel(fromWorld(cx, cy + step));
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
      const point = projection.fromLatLngToDivPixel(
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

/** Affine map from world coordinates (0..1) to div pixels. */
export interface WorldToDiv {
  cx: number;
  cy: number;
  x0: number;
  y0: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

/** The area a canvas covers, in div pixels, and the map it was painted with. */
export interface PaintedArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
  affine: WorldToDiv | null;
}

/** Below this, two maps paint the same pixels (0.25 px over 4,000 px). */
const SAME_SCALE = 1e-4;

/**
 * Whether a painted canvas still shows the dots right: the world sits at the
 * same div pixels (a flat pan, no zoom) and the view is inside the area.
 */
export function stillCovers(
  painted: PaintedArea,
  affine: WorldToDiv,
  view: { left: number; top: number; right: number; bottom: number },
): boolean {
  const was = painted.affine;
  if (!was) return false;
  const scale = Math.hypot(was.ax, was.ay, was.bx, was.by);
  for (const k of ["ax", "ay", "bx", "by"] as const) {
    if (Math.abs(affine[k] - was[k]) > scale * SAME_SCALE) return false;
  }
  // Where the old map puts the current center, against where it is now.
  let dx = affine.cx - was.cx;
  dx -= Math.round(dx);
  const dy = affine.cy - was.cy;
  const x = was.x0 + dx * was.ax + dy * was.bx;
  const y = was.y0 + dx * was.ay + dy * was.by;
  if (Math.abs(x - affine.x0) > 0.5 || Math.abs(y - affine.y0) > 0.5) return false;
  return (
    view.left >= painted.left &&
    view.top >= painted.top &&
    view.right <= painted.right &&
    view.bottom <= painted.bottom
  );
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
