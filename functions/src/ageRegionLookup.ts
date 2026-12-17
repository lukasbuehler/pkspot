import {iso1A2Code} from "@rapideditor/country-coder";
import * as usStatesTopology from "us-atlas/states-10m.json";
import type {IsoRegion} from "../../src/db/utils/iso-region-codes";

/**
 * Coarse GPS region lookup for age eligibility.
 *
 * The client sends coordinates rounded to two decimals (about 1 km). They are
 * rounded again here, turned into a country (and a US state), and discarded:
 * nothing about the position is stored or logged. Country borders come from
 * country-coder (OpenStreetMap-derived, includes microstates); US states from
 * the US Census 1:10m cartographic boundaries packaged by us-atlas.
 */

/** Precision applied to coordinates before any lookup. */
export const GPS_REGION_DECIMALS = 2;

/** US state and territory FIPS codes to their ISO 3166-2 suffix. */
const US_FIPS_TO_SUBDIVISION: Readonly<Record<string, string>> = {
  "01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO",
  "09": "CT", "10": "DE", "11": "DC", "12": "FL", "13": "GA", "15": "HI",
  "16": "ID", "17": "IL", "18": "IN", "19": "IA", "20": "KS", "21": "KY",
  "22": "LA", "23": "ME", "24": "MD", "25": "MA", "26": "MI", "27": "MN",
  "28": "MS", "29": "MO", "30": "MT", "31": "NE", "32": "NV", "33": "NH",
  "34": "NJ", "35": "NM", "36": "NY", "37": "NC", "38": "ND", "39": "OH",
  "40": "OK", "41": "OR", "42": "PA", "44": "RI", "45": "SC", "46": "SD",
  "47": "TN", "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA",
  "54": "WV", "55": "WI", "56": "WY", "60": "AS", "66": "GU", "69": "MP",
  "72": "PR", "78": "VI",
};

type Position = [number, number];
type Ring = Position[];

interface TopologyGeometry {
  type: "Polygon" | "MultiPolygon";
  id: string;
  arcs: number[][] | number[][][];
}

interface Topology {
  transform: {scale: [number, number]; translate: [number, number]};
  arcs: Position[][];
  objects: {states: {geometries: TopologyGeometry[]}};
}

interface StateShape {
  subdivision: string;
  /** Every ring of every polygon; even-odd handles holes. */
  rings: Ring[];
  bbox: [number, number, number, number];
}

let stateShapes: StateShape[] | undefined;

/**
 * Decodes the quantized, delta-encoded TopoJSON arcs into rings.
 * @return {StateShape[]} One shape per state or territory.
 */
function loadStateShapes(): StateShape[] {
  if (stateShapes) return stateShapes;
  const topology = ((usStatesTopology as unknown as {default?: Topology})
    .default ?? usStatesTopology) as unknown as Topology;
  const [scaleX, scaleY] = topology.transform.scale;
  const [translateX, translateY] = topology.transform.translate;
  const arcs = topology.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]): Position => {
      x += dx;
      y += dy;
      return [x * scaleX + translateX, y * scaleY + translateY];
    });
  });
  const ring = (indexes: number[]): Ring => {
    const points: Ring = [];
    for (const index of indexes) {
      const arc = index >= 0 ? arcs[index] : [...arcs[~index]].reverse();
      points.push(...(points.length ? arc.slice(1) : arc));
    }
    return points;
  };

  stateShapes = topology.objects.states.geometries.flatMap((geometry) => {
    const suffix = US_FIPS_TO_SUBDIVISION[geometry.id];
    if (!suffix) return [];
    const polygons = geometry.type === "Polygon" ?
      [geometry.arcs as number[][]] :
      geometry.arcs as number[][][];
    const rings = polygons.flatMap((polygon) => polygon.map(ring));
    const bbox: StateShape["bbox"] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of rings.flat()) {
      bbox[0] = Math.min(bbox[0], x);
      bbox[1] = Math.min(bbox[1], y);
      bbox[2] = Math.max(bbox[2], x);
      bbox[3] = Math.max(bbox[3], y);
    }
    return [{subdivision: `US-${suffix}`, rings, bbox}];
  });
  return stateShapes;
}

/**
 * Even-odd ray casting over all rings of one shape.
 * @param {Position} point Longitude and latitude.
 * @param {Ring[]} rings Outer rings and holes.
 * @return {boolean} Whether the point is inside.
 */
function containsPoint([x, y]: Position, rings: Ring[]): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
  }
  return inside;
}

/**
 * US state for a point, or undefined outside every state shape.
 * @param {Position} point Longitude and latitude.
 * @return {string|undefined} ISO 3166-2 code such as `US-CA`.
 */
function usSubdivisionForPoint(point: Position): string | undefined {
  const [x, y] = point;
  return loadStateShapes().find(({bbox, rings}) =>
    x >= bbox[0] && x <= bbox[2] && y >= bbox[1] && y <= bbox[3] &&
    containsPoint(point, rings)
  )?.subdivision;
}

/**
 * Rounds a coordinate to the lookup precision.
 * @param {number} value Latitude or longitude.
 * @return {number} Rounded value.
 */
function roundCoordinate(value: number): number {
  const factor = 10 ** GPS_REGION_DECIMALS;
  return Math.round(value * factor) / factor;
}

/**
 * Region for untrusted client coordinates. Returns undefined for invalid
 * input or a point outside every country (for example open sea).
 * @param {unknown} latitude Client latitude.
 * @param {unknown} longitude Client longitude.
 * @return {IsoRegion|undefined} Country and, in the US, the state.
 */
export function regionForCoordinates(
  latitude: unknown,
  longitude: unknown,
): IsoRegion | undefined {
  if (
    typeof latitude !== "number" || typeof longitude !== "number" ||
    !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 || Math.abs(longitude) > 180
  ) {
    return undefined;
  }
  const point: Position = [
    roundCoordinate(longitude),
    roundCoordinate(latitude),
  ];
  const country = iso1A2Code(point);
  if (!country) return undefined;
  if (country !== "US") return {country};
  const subdivision = usSubdivisionForPoint(point);
  return subdivision ? {country, subdivision} : {country};
}
