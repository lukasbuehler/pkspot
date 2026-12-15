import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const require = createRequire(import.meta.url);
const { resolveCardSource, collections, storageMediaPath, shareCardMediaCandidates, siteAssetPath } = require('../../functions/lib/functions/src/shareCards/source.js');
const { DEFAULT_STORAGE_BUCKET } = require('../../functions/lib/functions/src/storageBucket.js');
const execute = promisify(execFile);
let token, tokenExpires = 0;
async function cloudRead(url, body) {
  if (!token || Date.now() >= tokenExpires) {
    try {
      const { stdout } = await execute('gcloud', ['auth', 'print-access-token'], { timeout: 15000 });
      token = stdout.trim(); tokenExpires = Date.now() + 240000;
    } catch { throw new Error('Google Cloud login unavailable. Run gcloud auth login and retry.'); }
  }
  const response = await fetch(url, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Google Cloud read failed (${response.status}). Check your gcloud login and project access.`);
  return response;
}
export function decodeValue(value) {
  if ('mapValue' in value) return decodeFields(value.mapValue.fields ?? {});
  if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(decodeValue);
  if ('timestampValue' in value) return { seconds: Date.parse(value.timestampValue) / 1000 };
  if ('integerValue' in value) return Number(value.integerValue);
  return Object.values(value)[0];
}
const decodeFields = fields => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeValue(value)]));
async function readDocument(collection, id) {
  const response = await cloudRead(`https://firestore.googleapis.com/v1/projects/parkour-base-project/databases/(default)/documents/${collection}/${encodeURIComponent(id)}`);
  return response ? decodeFields((await response.json()).fields ?? {}) : undefined;
}
async function readBySlug(collection, slug) {
  const response = await cloudRead('https://firestore.googleapis.com/v1/projects/parkour-base-project/databases/(default)/documents:runQuery', {
    structuredQuery: { from: [{ collectionId: collection }],
      where: { fieldFilter: { field: { fieldPath: 'slug' }, op: 'EQUAL', value: { stringValue: slug } } }, limit: 1 },
  });
  const document = (await response.json()).find(row => row.document)?.document;
  return document ? decodeFields(document.fields ?? {}) : undefined;
}
async function readPhoto(src) {
  const assetPath = siteAssetPath(src);
  if (assetPath) {
    // Same rule as the function: bundled images come from our own site only.
    const response = await fetch(`https://pkspot.app/${assetPath}`, { redirect: 'error' }).catch(() => null);
    return response?.ok && response.headers.get('content-type')?.startsWith('image/') ? Buffer.from(await response.arrayBuffer()) : null;
  }
  const path = storageMediaPath(src, DEFAULT_STORAGE_BUCKET);
  if (!path) return null;
  for (const candidate of shareCardMediaCandidates(path)) {
    const url = `https://storage.googleapis.com/storage/v1/b/${DEFAULT_STORAGE_BUCKET}/o/${encodeURIComponent(candidate)}`;
    const response = await cloudRead(url);
    if (!response) continue;
    const metadata = await response.json();
    if (Number(metadata.size) > 12 * 1024 * 1024 || !metadata.contentType?.startsWith('image/')) continue;
    const photo = await cloudRead(`${url}?alt=media&generation=${encodeURIComponent(metadata.generation)}`);
    if (photo) return Buffer.from(await photo.arrayBuffer());
  }
  return null;
}
export async function loadLiveSource(kind, id, access = { readDocument, readPhoto, readBySlug }) {
  if (!['spot', 'event', 'community'].includes(kind) || typeof id !== 'string' ||
      !/^[\w:.-]{1,200}$/.test(id) || id === '.' || id === '..') {
    throw new Error('Choose a type and enter a valid entity ID or slug.');
  }
  let document = await access.readDocument(collections[kind], id);
  if (!document && kind !== 'community') {
    const slug = id.toLowerCase();
    const alias = await access.readDocument(`${kind}_slugs`, slug);
    const target = alias?.[`${kind}_id`];
    if (typeof target === 'string' && /^[\w:.-]{1,200}$/.test(target)) {
      document = await access.readDocument(collections[kind], target);
    }
    // Older entities can have a slug without a corresponding alias document.
    if (!document) document = await access.readBySlug(collections[kind], slug);
  }
  if (!document && kind === 'community') {
    const alias = await access.readDocument('community_slugs', id.toLowerCase());
    if (typeof alias?.communityKey === 'string' && /^[\w:.-]{1,200}$/.test(alias.communityKey)) {
      document = await access.readDocument(collections[kind], alias.communityKey);
    }
  }
  const source = await resolveCardSource(kind, document,
    ids => Promise.all(ids.map(spotId => access.readDocument('spots', spotId))), DEFAULT_STORAGE_BUCKET);
  if (!source) throw new Error('Not found or not eligible for a public share card.');
  const photos = (await Promise.all(source.media.map(access.readPhoto))).filter(Boolean);
  return { ...source.input, photos };
}
