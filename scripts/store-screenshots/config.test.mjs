import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const config = JSON.parse(await readFile(new URL('./config.json', import.meta.url), 'utf8'));
const device = id => config.devices.find(item => item.id === id);
const asset = id => config.creativeAssets.find(item => item.id === id);

// Sizes from App Store Connect "Screenshot specifications" and "Creative
// assets specifications" and Google Play "Add preview assets". Update them
// together with the store requirement, never to make a render pass.
test('device outputs match accepted store screenshot sizes', () => {
  assert.deepEqual(device('iphone63').output, { width: 1206, height: 2622 }); // required Dynamic Island (medium)
  assert.deepEqual(device('iphone65').output, { width: 1242, height: 2688 });
  assert.deepEqual(device('iphoneDuoOuter').output, { width: 1398, height: 2034 });
  assert.deepEqual(device('iphoneDuoInner').output, { width: 2007, height: 2853 });
  for (const id of ['iphone63', 'iphoneDuoOuter', 'iphoneDuoInner']) {
    const { viewport, output } = device(id);
    assert.equal(viewport.width * viewport.deviceScaleFactor, output.width, `${id} width`);
    assert.equal(viewport.height * viewport.deviceScaleFactor, output.height, `${id} height`);
  }
  assert.equal(device('iphone63').captureFrom, 'iphone65');
  assert.deepEqual(device('iphone63').viewport, device('iphone65').viewport);
});

test('creative assets use the store sizes and art safe areas', () => {
  assert.deepEqual(asset('appStoreHeader').output, { width: 3840, height: 1646 });
  assert.deepEqual(asset('appStoreHeader').safeArea, { x: 1097, y: 493, width: 1646, height: 661 });
  assert.deepEqual(asset('appStoreSearchResults').output, { width: 3840, height: 2560 });
  assert.deepEqual(asset('appStoreSearchResults').safeArea, { x: 836, y: 765, width: 2168, height: 1030 });
  assert.deepEqual(asset('playFeatureGraphic').output, { width: 1024, height: 500 });
  // The header must be a PNG; every asset is written as an opaque PNG.
  for (const item of config.creativeAssets) {
    assert.match(item.outputPathPattern, /\.png$/, item.id);
  }
});

test('creative asset text boxes sit inside the art safe area', () => {
  for (const item of config.creativeAssets) {
    const { text, safeArea } = item;
    assert.ok(text.x >= safeArea.x && text.y >= safeArea.y, `${item.id} text origin`);
    assert.ok(text.x + text.width <= safeArea.x + safeArea.width, `${item.id} text width`);
    assert.ok(text.y + text.height <= safeArea.y + safeArea.height, `${item.id} text height`);
  }
});

test('creative assets reference configured devices and captures', async () => {
  for (const item of config.creativeAssets) {
    assert.ok(device(item.device), `${item.id} device`);
    if (item.backdrop) {
      assert.equal(device(item.backdrop.device)?.nativePlatform, 'web', `${item.id} backdrop device`);
      const { width, height } = device(item.backdrop.device).viewport;
      // Matching aspect ratios keep the map attribution inside the cropped backdrop.
      assert.ok(Math.abs(width / height - item.output.width / item.output.height) < 0.01, `${item.id} backdrop aspect`);
    }
    for (const { capture } of [...item.placements, ...(item.backdrop ? [item.backdrop] : [])]) {
      assert.ok(config.captures.some(entry => entry.id === capture), `${item.id} capture ${capture}`);
    }
  }
  for (const locale of config.locales) {
    const copy = JSON.parse(await readFile(new URL(`./locales/${locale.id}.json`, import.meta.url), 'utf8'));
    for (const item of config.creativeAssets) {
      assert.ok(copy[item.copyKey]?.title.trim(), `${locale.id}/${item.id} title`);
      assert.ok(copy[item.copyKey]?.subtitle.trim(), `${locale.id}/${item.id} subtitle`);
    }
  }
});
