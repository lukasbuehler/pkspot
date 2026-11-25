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

test('the iPhone Duo is captured in the Simulator at the store sizes', () => {
  // The open Duo's set is landscape: the same inner display size, turned.
  assert.deepEqual(device('iphoneDuoInnerLandscape').output, { width: 2853, height: 2007 });
  assert.equal(device('iphoneDuoInnerLandscape').simulator.orientation, 'landscape');
  assert.ok(config.defaultDevices.includes('iphoneDuoInnerLandscape'));
  assert.ok(!config.defaultDevices.includes('iphoneDuoInner'), 'one inner Duo set');
  // Only the Duo needs the Simulator: iPhone 17 and iPad keep the browser
  // captures, whose tab bar matches the iOS versions before 27.
  assert.deepEqual(config.devices.filter(item => item.simulator).map(item => item.id), ['iphoneDuoOuter', 'iphoneDuoInnerLandscape']);
  // The closed Duo leads with the IMAX Spot.
  assert.equal(device('iphoneDuoOuter').sceneOrder[0], 'details');
  assert.deepEqual([...device('iphoneDuoOuter').sceneOrder].sort(), config.scenes.map(scene => scene.id).sort());
  for (const id of ['iphoneDuoOuter', 'iphoneDuoInnerLandscape']) {
    const { simulator, frame, output } = device(id);
    assert.match(simulator.deviceType, /^com\.apple\.CoreSimulator\.SimDeviceType\./, id);
    const { screen } = frame.asset;
    assert.ok(Math.abs(screen.width / screen.height - output.width / output.height) < 0.01, `${id} frame screen aspect`);
  }
  // Each Duo display is captured on its own: the outer one closed, the inner one open.
  assert.notEqual(device('iphoneDuoOuter').simulator.display, device('iphoneDuoInnerLandscape').simulator.display);
  // Not charging: the green charging ring distracts in the store.
  assert.notEqual(config.simulator.statusBar.batteryState, 'charging');
  assert.equal(config.simulator.statusBar.time, config.systemUi.time, 'iOS and Android show the same time');
});

test('scene photos exist', async () => {
  const { existsSync } = await import('node:fs');
  for (const scene of config.scenes) {
    for (const [id, layout] of Object.entries(scene.layouts ?? {})) {
      if (layout.photo) assert.ok(existsSync(new URL(`../../${layout.photo.path}`, import.meta.url)), `${scene.id}/${id} photo`);
    }
  }
});

test('creative assets use the store sizes and art safe areas', () => {
  assert.deepEqual(asset('appStoreHeader').output, { width: 3840, height: 1646 });
  assert.deepEqual(asset('appStoreHeader').safeArea, { x: 1097, y: 493, width: 1646, height: 661 });
  assert.deepEqual(asset('appStoreSearchResults').output, { width: 3840, height: 2560 });
  assert.deepEqual(asset('appStoreSearchResults').safeArea, { x: 836, y: 765, width: 2168, height: 1030 });
  assert.deepEqual(asset('playFeatureGraphic').output, { width: 1024, height: 500 });
  // Every asset is written as an opaque PNG; the header also as a video.
  for (const item of config.creativeAssets) {
    assert.match(item.outputPathPattern, /\.png$/, item.id);
  }
  assert.match(asset('appStoreHeader').videoPathPattern, /\.mp4$/);
});

test('the header video loops seamlessly within the App Store length limits', () => {
  const header = asset('appStoreHeader');
  const world = device(header.backdrop.device);
  const worldWidth = world.viewport.width * world.viewport.deviceScaleFactor;
  // Google Maps renders whole zoom levels only: one world is 256 * 2^zoom CSS px.
  assert.ok(Number.isInteger(Math.log2(world.viewport.width / 256)), 'viewport is one world wide');
  assert.ok(Number.isInteger(worldWidth), 'world width in pixels');
  const { fps, step } = header.pan;
  assert.ok([30, 60].includes(fps), 'frame rate');
  assert.equal(worldWidth % step, 0, 'the last frame leads back into the first');
  const seconds = worldWidth / step / fps;
  assert.ok(seconds >= 5 && seconds <= 30, `${seconds}s loop`);
});

test('spot photos exist and cover the whole canvas', async () => {
  const { existsSync } = await import('node:fs');
  for (const item of config.creativeAssets.filter(entry => entry.kind === 'spotPhoto')) {
    const { photo, output } = item;
    assert.ok(existsSync(new URL(`../../${photo.path}`, import.meta.url)), `${item.id} photo file`);
    assert.ok(photo.x <= 0 && photo.y <= 0 && photo.x + photo.width >= output.width, `${item.id} photo covers the width`);
  }
});

test('store art uses the public-domain map; Google Maps stays a reference', async () => {
  const { existsSync } = await import('node:fs');
  assert.ok(existsSync(new URL('./assets/world/natural-earth-50m.json.gz', import.meta.url)), 'Natural Earth data');
  for (const item of config.creativeAssets.filter(entry => entry.kind === 'worldMap')) {
    if (item.reference) {
      // Apple does not allow copyright symbols, which Google's credit needs.
      assert.match(item.outputPathPattern, /^output\//, `${item.id} stays out of the upload folders`);
      continue;
    }
    assert.equal(item.basemap?.source, 'naturalEarth', `${item.id} basemap`);
    assert.ok(!item.attribution, `${item.id} needs no map credit`);
    const capture = config.captures.find(entry => entry.id === item.backdrop.capture);
    assert.equal(capture.transparent, true, `${item.id} captures only the app's markers`);
  }
});

test('world map crops fit the capture and show each place once', () => {
  for (const item of config.creativeAssets.filter(entry => entry.kind === 'worldMap')) {
    const world = device(item.backdrop.device);
    const worldWidth = world.viewport.width * world.viewport.deviceScaleFactor;
    const captureHeight = Math.floor(world.viewport.height * world.viewport.deviceScaleFactor);
    const { crop } = item.backdrop;
    assert.ok(crop.width <= worldWidth, `${item.id} crop narrower than one world`);
    assert.ok(crop.x >= 0 && crop.x < worldWidth, `${item.id} crop start`);
    assert.ok(crop.y >= 0 && crop.y + crop.height <= captureHeight, `${item.id} crop height`);
    assert.ok(Math.abs(crop.width / crop.height - item.output.width / item.output.height) < 0.002, `${item.id} crop aspect`);
  }
});

test('creative asset text boxes sit inside the art safe area', () => {
  for (const item of config.creativeAssets) {
    const { text, output } = item;
    // Art whose copy may leave the safe area (as in Apple's own templates)
    // keeps its text box on the canvas; the renderer checks the logo itself.
    const holdsAll = !item.safeAreaHolds || item.safeAreaHolds.includes('slogan');
    const safeArea = holdsAll ? item.safeArea : { x: 0, y: 0, ...output };
    assert.ok(text.x >= safeArea.x && text.y >= safeArea.y, `${item.id} text origin`);
    assert.ok(text.x + text.width <= safeArea.x + safeArea.width, `${item.id} text width`);
    assert.ok(text.y + text.height <= safeArea.y + safeArea.height, `${item.id} text height`);
  }
});

test('creative assets reference configured devices and captures', async () => {
  for (const item of config.creativeAssets) {
    if (item.placements) assert.ok(device(item.device), `${item.id} device`);
    if (item.backdrop) {
      assert.equal(device(item.backdrop.device)?.nativePlatform, 'web', `${item.id} backdrop device`);
      if (!item.backdrop.crop) {
        const { width, height } = device(item.backdrop.device).viewport;
        // Matching aspect ratios keep the map attribution inside the cropped backdrop.
        assert.ok(Math.abs(width / height - item.output.width / item.output.height) < 0.01, `${item.id} backdrop aspect`);
      }
    }
    for (const { capture } of [...(item.placements ?? []), ...(item.backdrop ? [item.backdrop] : [])]) {
      assert.ok(config.captures.some(entry => entry.id === capture), `${item.id} capture ${capture}`);
    }
  }
  for (const locale of config.locales) {
    const copy = JSON.parse(await readFile(new URL(`./locales/${locale.id}.json`, import.meta.url), 'utf8'));
    for (const item of config.creativeAssets) {
      if (item.kind === 'worldMap' || item.kind === 'spotPhoto') {
        assert.equal(copy[item.copyKey]?.lines.length, 2, `${locale.id}/${item.id} slogan lines`);
        continue;
      }
      assert.ok(copy[item.copyKey]?.title.trim(), `${locale.id}/${item.id} title`);
      assert.ok(copy[item.copyKey]?.subtitle.trim(), `${locale.id}/${item.id} subtitle`);
    }
  }
});
