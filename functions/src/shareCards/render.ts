import { createRequire } from "node:module";
import type { OverlayOptions } from "sharp";
const sharp = createRequire(__filename)("sharp") as typeof import("sharp").default;
import { createHash } from "node:crypto";
import { communityPhotoTiles, MAX_COMMUNITY_PHOTOS } from "./collage";
import { escapeText, renderTitle } from "./title";
import { shareCardPlaceholders } from "./placeholder";

export type ShareCardKind = "spot" | "event" | "community" | "profile" | "page";
export interface ShareCardInput {
  kind: ShareCardKind;
  title: string;
  subtitle: string;
  /** Locality or country shown directly below the title, ahead of supporting metadata. */
  locationLabel?: string;
  detail?: string;
  label?: string;
  /** Average Spot rating out of five. Missing or zero means unrated. */
  rating?: number;
  /** Static brand cards can place the icon above the background artwork. */
  showBrandIcon?: boolean;
  /** A caller must authorize publication before supplying public data here. */
  audience: "public" | "restricted";
  photos?: Buffer[];
}
export interface ShareCardAssets { fontFile: string; logo?: Buffer; icon?: Buffer }
/** JPEG keeps photo cards well below the roughly 300 KB limit that WhatsApp
 * applies to link-preview images. PNG remains available for lossless design
 * assets, such as the checked-in fallback, and pixel-exact layout tests. */
export type ShareCardFormat = "jpeg" | "png";
export interface ShareCardRenderOptions { format?: ShareCardFormat }
// Bumped when the layout changes, so the next explicit Share replaces a cached card.
export const SHARE_CARD_VERSION = "prototype-15";
export const SHARE_CARD_SIZE = { width: 1200, height: 630 };
/** Tried in order until the subtitle fits in two lines. */
const SUBTITLE_SIZES = [38, 34, 30];
const SUBTITLE_MAX_HEIGHT = 100;

/** No network, Firebase, or filesystem writes. The local lab and future worker
 * call this exact renderer with resolved, publication-approved asset buffers.
 * Raster artwork has a fixed palette independent of the viewer's app theme. */
export async function renderShareCard(input: ShareCardInput, assets: ShareCardAssets,
  options: ShareCardRenderOptions = {}): Promise<Buffer> {
  if (input.audience !== "public") throw new Error("Restricted content cannot produce a public share card");
  if (!input.title.trim() || input.title.length > 240 || input.subtitle.length > 240 || (input.detail?.length ?? 0) > 160 || (input.locationLabel?.length ?? 0) > 240) {
    throw new Error("Share card text is missing or too long");
  }
  if (input.rating !== undefined && (!Number.isFinite(input.rating) || input.rating < 0 || input.rating > 5)) {
    throw new Error("Spot rating must be between zero and five");
  }
  const photos: Buffer[] = [];
  const limit = input.kind === "community" ? MAX_COMMUNITY_PHOTOS : 3;
  // Decode before choosing a layout, so corrupt images never leave empty tiles.
  for (const photo of (input.photos ?? []).slice(0, limit)) {
    try {
      photos.push(await sharp(photo, { limitInputPixels: 40_000_000 }).rotate()
        .resize({ width: 1200, height: 1200, fit: "inside", withoutEnlargement: true }).png().toBuffer());
    } catch { /* Use fewer, larger photos or the entity artwork. */ }
  }
  const communityTiles = input.kind === "community" ? communityPhotoTiles(photos.length) : [];
  const layers: OverlayOptions[] = [];
  const svg = (body: string): Buffer => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630">${body}</svg>`);
  layers.push({ input: svg(`<rect width="1200" height="630" fill="#18191f"/>
    ${shareCardPlaceholders[input.kind]}`) });
  // Start photos inside the fully opaque gradient so their left edge is hidden.
  // Optional supporting crops share that same edge; failed media uses artwork.
  for (const [index, photo] of photos.entries()) {
    const collage = photos.length > 1;
    const box = communityTiles[index] ?? (!collage ? { left: 300, top: 0, width: 900, height: 630 }
      : index === 0 ? { left: 300, top: 0, width: 900, height: 410 }
      : { left: index === 1 ? 300 : 753, top: 416, width: photos.length === 2 ? 900 : 447, height: 214 });
    try {
      const image = await sharp(photo, { limitInputPixels: 40_000_000 }).rotate()
        .resize(box.width, box.height, { fit: "cover", position: "centre" }).png().toBuffer();
      layers.push({ input: image, left: box.left, top: box.top });
    } catch { /* Keep a valid, intentionally designed fallback for broken photos. */ }
  }
  layers.push({ input: svg(`<defs><linearGradient id="shade"><stop offset="0" stop-color="#18191f"/><stop offset=".3" stop-color="#18191f"/><stop offset=".48" stop-color="#18191f" stop-opacity=".88"/><stop offset=".8" stop-color="#18191f" stop-opacity=".22"/><stop offset="1" stop-color="#18191f" stop-opacity=".12"/></linearGradient></defs><rect width="1200" height="630" fill="url(#shade)"/>`) });
  const addText = async (text: string, left: number, top: number, width: number, height: number, size: number, color: string, bold = false) => {
    if (!text) return;
    const png = await sharp({ text: {
      text: `<span foreground="${color}">${escapeText(text)}</span>`,
      font: `Roboto ${bold ? "Bold " : ""}${size}`, fontfile: assets.fontFile,
      width, rgba: true, wrap: "word-char", align: "left",
    } }).resize({ width, height, fit: "inside", withoutEnlargement: true }).png().toBuffer();
    layers.push({ input: png, left, top });
  };
  await addText((input.label ?? input.kind).slice(0, 40).toUpperCase(), 56, 63, 700, 36, 30, "#b9bdff", true);
  if (input.kind === "spot" && input.rating && input.rating > 0) {
    const rating = await sharp({ text: {
      text: `<span foreground="#f4f3ff">${input.rating.toFixed(1)}</span>`,
      font: "Roboto Bold 34", fontfile: assets.fontFile, rgba: true,
    } }).png().toBuffer({ resolveWithObject: true });
    // Size the pill from actual glyph bounds for balanced padding on both sides.
    const padding = 22, starSize = 34, gap = 12, height = 64;
    const width = padding * 2 + starSize + gap + rating.info.width;
    const left = SHARE_CARD_SIZE.width - 56 - width;
    layers.push({ input: svg(`<rect x="${left}" y="48" width="${width}" height="${height}" rx="${height / 2}" fill="#18191f" fill-opacity=".9"/><g transform="translate(${left + padding} 63)"><path d="m17 0 5 11 12 2-9 9 2 12-10-6-11 6 2-12-9-9 13-2z" fill="#b9bdff"/></g>`) });
    layers.push({ input: rating.data, left: left + padding + starSize + gap,
      top: 48 + Math.round((height - rating.info.height) / 2) });
  }
  const titleWidth = photos.length ? 630 : 930;
  // Reserve a small place line even when a long title reaches its minimum size.
  // Supporting counts/date/venue keep their own fixed row below this region.
  const title = await renderTitle(input.title, titleWidth, input.locationLabel ? 192 : 246, assets.fontFile);
  layers.push({ input: title.data, left: 56, top: 155 });
  if (input.locationLabel) {
    await addText(input.locationLabel, 58, 155 + title.info.height + 18, titleWidth, 36, 30, "#e2e0eb");
  }
  // The date and venue keep to the text column, so they never run over the
  // photo. A long venue wraps to a second line in a smaller size, and the
  // detail line moves down below it.
  let subtitleBottom = 429;
  if (input.subtitle) {
    let subtitle: { data: Buffer; info: { height: number } } | undefined;
    for (const size of SUBTITLE_SIZES) {
      subtitle = await sharp({ text: {
        text: `<span foreground="#e2e0eb">${escapeText(input.subtitle)}</span>`,
        font: `Roboto ${size}`, fontfile: assets.fontFile,
        width: titleWidth, rgba: true, wrap: "word-char", align: "left",
      } }).png().toBuffer({ resolveWithObject: true });
      if (subtitle.info.height <= SUBTITLE_MAX_HEIGHT) break;
    }
    const fitted = subtitle!.info.height <= SUBTITLE_MAX_HEIGHT ? subtitle!
      : await sharp(subtitle!.data).resize({ height: SUBTITLE_MAX_HEIGHT, fit: "inside" }).png().toBuffer({ resolveWithObject: true });
    layers.push({ input: fitted.data, left: 58, top: 429 });
    subtitleBottom = 429 + fitted.info.height;
  }
  await addText(input.detail ?? "", 58, Math.max(510, subtitleBottom + 14), titleWidth, 42, 30, "#b9bdff");
  if (input.showBrandIcon && assets.icon) {
    const icon = await sharp(assets.icon).resize(200, 200, { fit: "inside" }).png().toBuffer();
    layers.push({ input: icon, left: 944, top: 108 });
  }
  if (assets.logo) {
    const logo = await sharp(assets.logo).resize({ width: 220, height: 58, fit: "inside" }).png().toBuffer();
    // Blur the glyph alpha, not a rectangular backing, and leave room for the halo.
    const shadow = await sharp(logo).ensureAlpha()
      .linear([0, 0, 0, 0.85], [0, 0, 0, 0])
      .extend({ top: 12, bottom: 12, left: 12, right: 12, background: '#00000000' })
      .blur(4).png().toBuffer();
    layers.push({ input: shadow, left: 912, top: 555 });
    layers.push({ input: logo, left: 924, top: 565 });
  } else await addText("PK SPOT", 924, 565, 220, 42, 36, "#f4f3ff", true);
  // Flatten the composite first: chaining composite() and flatten() on one
  // pipeline would flatten the base canvas before the layers are applied.
  const { data, info } = await sharp({ create: { ...SHARE_CARD_SIZE, channels: 4, background: "#18191f" } })
    .composite(layers).raw().toBuffer({ resolveWithObject: true });
  const opaque = sharp(data, { raw: info }).flatten({ background: "#18191f" });
  // Full chroma keeps the coloured label and rating text crisp; photo-heavy
  // cards still stay near 150 KB at this quality.
  return options.format === "png" ? opaque.png().toBuffer()
    : opaque.jpeg({ quality: 82, mozjpeg: true, chromaSubsampling: "4:4:4" }).toBuffer();
}

/** Cards prepared before the JPEG renderer are stored as `.png` and remain
 * valid until the next explicit Share replaces them. */
export function shareCardImageType(path: string): "image/jpeg" | "image/png" {
  return /\.jpe?g$/i.test(path) ? "image/jpeg" : "image/png";
}

/** Content-based keys let callers coalesce work and retain an old card until a
 * replacement succeeds. Callers must include the fonts/logo/template revision. */
export function shareCardFingerprint(input: ShareCardInput): string {
  const hash = createHash("sha256").update(SHARE_CARD_VERSION)
    .update(JSON.stringify({ ...input, photos: undefined }));
  for (const photo of (input.photos ?? []).slice(0, input.kind === "community" ? MAX_COMMUNITY_PHOTOS : 3)) hash.update(photo);
  return hash.digest("hex").slice(0, 24);
}
