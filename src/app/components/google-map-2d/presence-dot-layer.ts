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
    private drawn: { x: number; y: number; r: number; dot: PresenceDot<T> }[] = [];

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
      this.canvas?.remove();
      this.canvas = null;
      this.drawn = [];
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
      this.draw();
    }

    override draw(): void {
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
      if (!centerDiv || !centerContainer) return;
      const origin = { x: centerDiv.x - centerContainer.x, y: centerDiv.y - centerContainer.y };
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const pixelWidth = Math.round(width * dpr);
      const pixelHeight = Math.round(height * dpr);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
      }
      canvas.style.transform = `translate(${origin.x}px, ${origin.y}px)`;

      const context = canvas.getContext("2d");
      if (!context) return;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, width, height);
      context.globalAlpha = DOT_OPACITY;
      this.drawn = [];
      const toContainer = this.worldToContainer(projection, center);
      const world = this.world;
      // Grouped by style, so the fill colour changes only a few times a frame.
      const byStyle = new Map<PresenceDotStyle, { x: number; y: number }[]>();
      this.dots.forEach((dot, i) => {
        const point = toContainer
          ? toContainer(world[i * 2], world[i * 2 + 1])
          : projection.fromLatLngToContainerPixel(
              new google.maps.LatLng(dot.location.lat, dot.location.lng),
            );
        if (!point) return;
        const r = dot.style.size / 2;
        if (point.x < -r || point.y < -r || point.x > width + r || point.y > height + r) {
          return;
        }
        let points = byStyle.get(dot.style);
        if (!points) byStyle.set(dot.style, (points = []));
        points.push(point);
        this.drawn.push({ x: point.x, y: point.y, r, dot });
      });
      for (const [style, points] of byStyle) {
        const r = style.size / 2;
        fillCircles(context, points, r, style.border);
        fillCircles(context, points, Math.max(r - 1, 0), style.fill);
      }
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
    ): ((x: number, y: number) => { x: number; y: number }) | null {
      if (map.getTilt()) return null;
      const [cx, cy] = toWorld(center.lat(), center.lng());
      // About 100 px at the current zoom, so rounding stays small.
      const step = 100 / (256 * 2 ** (map.getZoom() ?? 0));
      const p0 = projection.fromLatLngToContainerPixel(center);
      const p1 = projection.fromLatLngToContainerPixel(fromWorld(cx + step, cy));
      const p2 = projection.fromLatLngToContainerPixel(fromWorld(cx, cy + step));
      if (!p0 || !p1 || !p2) return null;
      const ax = (p1.x - p0.x) / step;
      const ay = (p1.y - p0.y) / step;
      const bx = (p2.x - p0.x) / step;
      const by = (p2.y - p0.y) / step;
      return (x, y) => {
        // Take the copy of the world nearest the center.
        let dx = x - cx;
        dx -= Math.round(dx);
        const dy = y - cy;
        return { x: p0.x + dx * ax + dy * bx, y: p0.y + dx * ay + dy * by };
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
      for (let i = this.drawn.length - 1; i >= 0; i--) {
        const { x, y, r, dot } = this.drawn[i];
        const distance = Math.hypot(point.x - x, point.y - y);
        if (distance <= r + TAP_SLOP_PX && distance < bestDistance) {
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

function fillCircles(
  context: CanvasRenderingContext2D,
  points: readonly { x: number; y: number }[],
  r: number,
  color: string,
): void {
  context.fillStyle = color;
  // One path per circle. Skia draws a lone circle as a fast oval; one path
  // holding every circle went through general path rendering and doubled
  // GPU jank during pans on a Pixel 8 Pro.
  for (const { x, y } of points) {
    context.beginPath();
    context.arc(x, y, r, 0, Math.PI * 2);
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
