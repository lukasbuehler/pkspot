import type { VisibleViewport } from "../../maps/map-base";
import type { CommunityMapMarker } from "./community-dot-marker.component";
import {
  getTileCoordinatesForLocationAndZoom,
} from "../../../../scripts/TileCoordinateHelpers";

export const COMMUNITY_DOT_SIZE_PX = 8;
export const COMMUNITY_DOTS_PER_TILE = 10;
/** A town shows its border from this size on. Below that it is a dot. */
const TOWN_BORDER_MIN_PX = 24;
/**
 * A border much larger than the screen only tints everything, and the coarse
 * line is visibly off the real one.
 */
const BORDER_MAX_PX = 2_000;
/** Up to this size the coarse border of a country is as good as the pixels (COARSE_PX in geo/build/build.py). */
const EXACT_BORDER_MIN_PX = 1_000;
/**
 * An area up to this size can be tapped. Above it the tap belongs to the map. A
 * country may be as large as the map, or France would stop where Germany goes on.
 */
const COMMUNITY_AREA_CLICK_MAX_PX = 320;

export function limitCommunityDotsPerTile(
  communities: readonly CommunityMapMarker[],
  zoom: number,
): CommunityMapMarker[] {
  const tileZoom = Math.max(2, Math.min(16, Math.floor(zoom))) & ~1;
  const tileCounts = new Map<string, number>();

  return communities.filter((community) => {
    const tile = getTileCoordinatesForLocationAndZoom(
      community.center.lat,
      community.center.lng,
      tileZoom,
    );
    const tileKey = `${tile.x}:${tile.y}`;
    const count = tileCounts.get(tileKey) ?? 0;
    if (count >= COMMUNITY_DOTS_PER_TILE) return false;

    tileCounts.set(tileKey, count + 1);
    return true;
  });
}

export function shouldShowCommunityAreaPresence(
  community: CommunityMapMarker,
): boolean {
  return !community.pinVisible || community.showAreaPresence === true;
}

/**
 * A full pin stays on top of the border of its town. A circle has no shape that
 * anyone would know, so there the pin yields once the circle is larger.
 */
export function shouldShowCommunityPin(
  community: CommunityMapMarker,
  zoom: number,
): boolean {
  if (!community.pinVisible) return false;
  if (
    community.scope !== "locality" ||
    community.borderBox ||
    !shouldShowCommunityAreaPresence(community)
  ) {
    return true;
  }

  // The icon pin is approximately 48 CSS pixels before its marker scale.
  return communityCircleDiameterPx(community, zoom) <= 48 * (community.pinSize ?? 0.86);
}

export function shouldShowCommunityDot(
  community: CommunityMapMarker,
  zoom: number,
): boolean {
  if (community.scope !== "locality") return false;

  return community.borderBox
    ? communityAreaPx(community, zoom) < TOWN_BORDER_MIN_PX
    : communityCircleDiameterPx(community, zoom) <= COMMUNITY_DOT_SIZE_PX;
}

/** Whether the map draws the border of a community, or its circle without one. */
export function shouldShowCommunityArea(
  community: CommunityMapMarker,
  zoom: number,
): boolean {
  if (community.borderBox && communityAreaPx(community, zoom) > BORDER_MAX_PX) {
    return false;
  }
  if (community.scope === "country") {
    return !!community.pinVisible && !!community.borderBox;
  }
  return (
    community.scope === "locality" &&
    shouldShowCommunityAreaPresence(community) &&
    !shouldShowCommunityDot(community, zoom)
  );
}

/**
 * The communities that the map draws as an area. A part of a town can be a
 * community with the border of the whole town: only the first of them, the one
 * with the most Spots, draws it.
 */
export function communitiesWithArea(
  communities: readonly CommunityMapMarker[],
  zoom: number,
): CommunityMapMarker[] {
  const borders = new Set<string>();
  return communities.filter((community) => {
    if (!shouldShowCommunityArea(community, zoom)) return false;
    const box = community.borderBox;
    if (!box) return true;
    const border = [box.north, box.south, box.east, box.west].join();
    if (borders.has(border)) return false;
    borders.add(border);
    return true;
  });
}

/** @param mapPx The shorter side of the map, see `shorterSidePx`. */
export function isCommunityAreaClickable(
  community: CommunityMapMarker,
  zoom: number,
  mapPx = 0,
): boolean {
  const max =
    community.scope === "country"
      ? Math.max(COMMUNITY_AREA_CLICK_MAX_PX, mapPx)
      : COMMUNITY_AREA_CLICK_MAX_PX;
  return communityAreaPx(community, zoom) <= max;
}

/** The shorter side of the visible map in steps of 10 pixels. */
export function shorterSidePx({ bbox, zoom }: VisibleViewport): number {
  return Math.round(Math.min(...sidesPx(bbox, zoom)) / 10) * 10;
}

/** Width and height on the map, which draws the same distance longer near the poles. */
function sidesPx(
  box: google.maps.LatLngBoundsLiteral,
  zoom: number,
): [number, number] {
  const worldPx = 256 * Math.pow(2, zoom);
  const y = (lat: number) =>
    Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
  return [
    (((box.east - box.west + 360) % 360) / 360 || 1) * worldPx,
    (y(box.north) - y(box.south)) * worldPx,
  ];
}

/**
 * Whether the map needs the exact border of a country. Smaller than that, its
 * islands and fjords are a tangle of lines.
 */
export function needsExactBorder(
  box: google.maps.LatLngBoundsLiteral,
  zoom: number,
): boolean {
  return Math.max(...sidesPx(box, zoom)) > EXACT_BORDER_MIN_PX;
}

/** The longer side of the border on the screen, or the width of the circle. */
function communityAreaPx(community: CommunityMapMarker, zoom: number): number {
  return community.borderBox
    ? Math.max(...sidesPx(community.borderBox, zoom))
    : communityCircleDiameterPx(community, zoom);
}

export function communityCircleDiameterPx(
  community: CommunityMapMarker,
  zoom: number,
): number {
  return (
    (community.radiusM * 2) /
    metersPerPixelAtLatitude(community.center.lat, zoom)
  );
}

function metersPerPixelAtLatitude(latitude: number, zoom: number): number {
  const latitudeRadians = (latitude * Math.PI) / 180;
  return (156_543.033_92 * Math.cos(latitudeRadians)) / Math.pow(2, zoom);
}
