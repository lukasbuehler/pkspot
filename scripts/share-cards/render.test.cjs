const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { readFile } = require('node:fs/promises');
const { createRequire } = require('node:module');
const sharp = createRequire(resolve('functions/package.json'))('sharp');
const { renderShareCard, shareCardFingerprint } = require('../../functions/lib/functions/src/shareCards/render.js');
const { shouldPrepareShareCard } = require('../../functions/lib/functions/src/shareCards/policy.js');
const assets = { fontFile: resolve('src/assets/fonts/Roboto/Roboto-VariableFont_wdth,wght.ttf') };
const input = { kind:'spot', audience:'public', title:'A <Spot> & friends', subtitle:'Zürich, Switzerland' };
// WhatsApp drops link-preview images above roughly 300 KB.
const WHATSAPP_PREVIEW_LIMIT = 300 * 1024;
test('all local fixtures produce an opaque 1200x630 JPEG within the WhatsApp preview limit', async () => {
  const { fixtures } = await import('./fixtures.mjs');
  const logo = await readFile('src/assets/brand/pkspot/pkspot_logo_oneline_dark.png');
  // Includes the 16-photo community collage and three-photo Spot collages.
  assert.ok(fixtures.some(fixture => fixture.kind === 'community' && fixture.photos.length === 16));
  for (const fixture of fixtures) {
    const photos = await Promise.all(fixture.photos.map(path => readFile(path)));
    const jpeg = await renderShareCard({...fixture, audience:'public', photos}, {...assets, logo});
    const metadata = await sharp(jpeg).metadata();
    assert.equal(metadata.format,'jpeg',fixture.id); assert.equal(metadata.width,1200); assert.equal(metadata.height,630);
    assert.equal(metadata.hasAlpha,false,fixture.id);
    assert.ok(jpeg.length < WHATSAPP_PREVIEW_LIMIT, `${fixture.id}: ${jpeg.length} bytes`);
  }
});
test('lossless PNG output remains available for the checked-in fallback', async () => {
  const png = await renderShareCard(input, assets, {format:'png'});
  const metadata = await sharp(png).metadata();
  assert.equal(metadata.format,'png'); assert.equal(metadata.width,1200); assert.equal(metadata.height,630);
});
test('stored cards are served with the type of their format', () => {
  const { shareCardImageType } = require('../../functions/lib/functions/src/shareCards/render.js');
  assert.equal(shareCardImageType('share_cards/events/key/lease.jpg'),'image/jpeg');
  assert.equal(shareCardImageType('share_cards/events/key/legacy.png'),'image/png');
});
test('unreadable photos use the designed fallback; restricted data is rejected', async () => {
  const plain = await renderShareCard(input,assets);
  const broken = await renderShareCard({...input,photos:[Buffer.from('broken')]},assets);
  assert.ok(plain.length > 1000); assert.ok(broken.length > 1000);
  await assert.rejects(renderShareCard({...input,audience:'restricted'},assets));
});
test('fingerprints change with text and photo content', () => {
  assert.equal(shareCardFingerprint(input),shareCardFingerprint({...input}));
  assert.notEqual(shareCardFingerprint(input),shareCardFingerprint({...input,title:'Updated'}));
  assert.notEqual(shareCardFingerprint({...input,photos:[Buffer.from('a')]}),shareCardFingerprint({...input,photos:[Buffer.from('b')]}));
});
test('only public share clicks prepare cards, never content changes', () => {
  for(const kind of ['spot','event','community','profile','page']) {
    assert.equal(shouldPrepareShareCard({kind,publiclyDiscoverable:true,trigger:'share_dialog'}),true);
    assert.equal(shouldPrepareShareCard({kind,publiclyDiscoverable:true,trigger:'content_changed'}),false);
    assert.equal(shouldPrepareShareCard({kind,publiclyDiscoverable:false,trigger:'share_dialog'}),false);
  }
});
test('ratings appear only for rated Spots and reject invalid values', async () => {
  const plain = await renderShareCard(input, assets);
  assert.deepEqual(await renderShareCard({...input,rating:0},assets), plain);
  assert.notDeepEqual(await renderShareCard({...input,rating:4.2},assets), plain);
  const event = {...input,kind:'event'};
  assert.deepEqual(await renderShareCard({...event,rating:4.2},assets), await renderShareCard(event,assets));
  for(const rating of [-1,6,NaN,Infinity,'4.2']) await assert.rejects(renderShareCard({...input,rating},assets));
  assert.notEqual(shareCardFingerprint(input),shareCardFingerprint({...input,rating:4.2}));
});

const {projectCard, sourceFingerprint, storageMediaPath} = require('../../functions/lib/functions/src/shareCards/source.js');
test('source projection fails closed for restricted entities and excludes private fields', () => {
  assert.equal(projectCard('profile',{display_name:'Child',public_search:true}), null);
  assert.equal(projectCard('community',{displayName:'Town',published:false}), null);
  assert.equal(projectCard('event',{name:'Private',published:true,visibility:'private'}), null);
  const data={name:{en:{text:'Spot'}},rating:0,secret:'never',media:[{type:'image',src:'spot_pictures/a.png',isReported:true}]};
  const source=projectCard('spot',data);
  assert.equal(source.input.title,'Spot'); assert.deepEqual(source.media,[]);
  assert.ok(!JSON.stringify(source).includes('never'));
  assert.equal(sourceFingerprint(source),sourceFingerprint(projectCard('spot',{...data,secret:'changed'})));
  assert.notEqual(sourceFingerprint(source),sourceFingerprint(projectCard('spot',{...data,rating:4})));
});
test('media resolution cannot escape the published folders or fetch arbitrary hosts', () => {
  const bucket='test.appspot.com';
  assert.equal(storageMediaPath(`https://firebasestorage.googleapis.com/v0/b/${bucket}/o/spot_pictures%2Fphoto.jpg?alt=media`,bucket),'spot_pictures/photo.jpg');
  for(const url of ['https://127.0.0.1/private','media_intake/a.jpg','spot_pictures/../secret.jpg',`https://firebasestorage.googleapis.com/v0/b/other/o/spot_pictures%2Fa.jpg`]) assert.equal(storageMediaPath(url,bucket),null);
});

test('bundled app images are allowed, external and escaping URLs are not', () => {
  const { siteAssetPath, mediaReferenceCandidates } = require('../../functions/lib/functions/src/shareCards/source.js');
  const bucket = 'test.appspot.com';
  for (const value of ['assets/swissjam/banner.jpg', '/assets/swissjam/banner.jpg', 'https://pkspot.app/assets/swissjam/banner.jpg', 'https://test.pkspot.app/assets/swissjam/banner.jpg']) {
    assert.equal(siteAssetPath(value), 'assets/swissjam/banner.jpg');
  }
  for (const value of ['https://evil.example/assets/a.jpg', 'https://pkspot.app/assets/a.jpg?x=1', 'assets/../secret.jpg', 'assets/a.svg', 'assets/a', 'other/a.jpg', 'http://pkspot.app.evil.example/assets/a.jpg', 'https://pkspot.app@evil.example/assets/a.jpg']) {
    assert.equal(siteAssetPath(value), null, value);
  }
  assert.deepEqual(mediaReferenceCandidates('assets/swissjam/banner.jpg', bucket), ['site:assets/swissjam/banner.jpg']);
  assert.deepEqual(mediaReferenceCandidates('event_media/photo.jpg', bucket), ['event_media/photo_800x800.jpg', 'event_media/photo.jpg']);
  assert.deepEqual(mediaReferenceCandidates('https://127.0.0.1/private.jpg', bucket), []);
});

test('media candidates resolve extensionless legacy uploads and existing derivatives', () => {
  const { shareCardMediaCandidates } = require('../../functions/lib/functions/src/shareCards/source.js');
  for (const [path, resized] of [
    ['spot_pictures/photo', 'spot_pictures/photo_800x800'],
    ['spot_pictures/photo.jpg', 'spot_pictures/photo_800x800.jpg'],
    ['spot_pictures/photo_400x400', 'spot_pictures/photo_800x800'],
    ['event_media/photo_400x400.png', 'event_media/photo_800x800.png'],
  ]) assert.deepEqual(shareCardMediaCandidates(path), [resized, path]);
  assert.deepEqual(shareCardMediaCandidates('spot_pictures/photo_800x800'), ['spot_pictures/photo_800x800']);
});


test('collage tiles preserve the center of portrait photos', async () => {
  const photo = await sharp(Buffer.from(`<svg width="900" height="1200">
    <rect width="900" height="1200" fill="red"/>
    <rect y="500" width="900" height="200" fill="#00ff00"/>
  </svg>`)).png().toBuffer();
  for (const count of [1, 2, 3]) {
    const png = await renderShareCard({...input, photos: Array(count).fill(photo)}, assets);
    const {data, info} = await sharp(png).raw().toBuffer({resolveWithObject: true});
    const centers = count === 1 ? [[1100, 315]] : [[1100, 205], [1100, 523]];
    if (count === 3) centers.push([700, 523]);
    for (const [x, y] of centers) {
      const offset = (y * info.width + x) * info.channels;
      assert.ok(data[offset + 1] > data[offset] * 2, `${count}-photo tile at ${x},${y} must show the green center`);
    }
  }
});

test('logo shadow darkens its surroundings without darkening the lettering', async () => {
  const photo = await sharp({create:{width:900,height:630,channels:4,background:'white'}}).png().toBuffer();
  const logo = await sharp({create:{width:220,height:40,channels:4,background:'white'}}).png().toBuffer();
  const card = await renderShareCard({...input,photos:[photo]}, {...assets,logo});
  const {data,info} = await sharp(card).raw().toBuffer({resolveWithObject:true});
  const red = (x,y) => data[(y * info.width + x) * info.channels];
  assert.ok(red(921,585) < red(900,585) - 10, 'soft shadow extends outside the logo');
  assert.equal(red(930,585), 255, 'logo remains white');
});

test('photo-free cards use distinct entity-specific background artwork', async () => {
  const crops = [];
  for (const kind of ['spot','event','profile','community','page']) {
    const png = await renderShareCard({...input,kind,title:'Example',subtitle:''}, assets);
    crops.push(await sharp(png).extract({left:700,top:250,width:450,height:250}).png().toBuffer());
  }
  for(let i=0;i<crops.length;i++) for(let j=i+1;j<crops.length;j++) assert.notDeepEqual(crops[i],crops[j]);
});

test('community layouts cover the whole image rectangle without gaps or overlap for 1–16 photos', () => {
  const { communityPhotoTiles } = require('../../functions/lib/functions/src/shareCards/collage.js');
  assert.deepEqual(communityPhotoTiles(0), []);
  for (let count = 1; count <= 16; count++) {
    const tiles = communityPhotoTiles(count);
    assert.equal(tiles.length, count);
    assert.equal(tiles.reduce((area, tile) => area + tile.width * tile.height, 0), 900 * 630);
    for (const [index, tile] of tiles.entries()) {
      assert.ok(tile.left >= 300 && tile.left + tile.width <= 1200);
      assert.ok(tile.top >= 0 && tile.top + tile.height <= 630);
      assert.ok(tile.width >= 225 && tile.height >= 157);
      for (const other of tiles.slice(index + 1)) {
        assert.ok(tile.left + tile.width <= other.left || other.left + other.width <= tile.left ||
          tile.top + tile.height <= other.top || other.top + other.height <= tile.top);
      }
    }
  }
  assert.equal(communityPhotoTiles(20).length, 16);
  assert.deepEqual(communityPhotoTiles(3).map(tile => tile.width * tile.height), [283500, 141750, 141750]);
});

test('community collage repacks broken photos before allocating tiles', async () => {
  const photo = await sharp({create:{width:500,height:500,channels:4,background:'#21d322'}}).png().toBuffer();
  const community = {...input,kind:'community',title:'Sydney'};
  assert.deepEqual(await renderShareCard({...community,photos:[photo]},assets),
    await renderShareCard({...community,photos:[Buffer.from('broken'),photo,Buffer.from('broken')]},assets));
  const photos = Array(16).fill(photo);
  const grid = await renderShareCard({...community,photos},assets);
  assert.equal((await sharp(grid).metadata()).width, 1200);
  const changed = [...photos]; changed[15] = Buffer.from('different');
  assert.notEqual(shareCardFingerprint({...community,photos}), shareCardFingerprint({...community,photos:changed}));
});

test('title sizing keeps short titles large and Genesis words intact', async () => {
  const { renderTitle } = require('../../functions/lib/functions/src/shareCards/title.js');
  const short = await renderTitle('Sydney',630,246,assets.fontFile);
  assert.equal(short.fontSize,76); assert.deepEqual(short.lines,['Sydney']);
  const genesis = await renderTitle('FIMBULWINTERJAM GENESIS',630,246,assets.fontFile);
  assert.ok(genesis.fontSize >= 48 && genesis.fontSize < 76);
  assert.deepEqual(genesis.lines,['FIMBULWINTERJAM','GENESIS']);
  assert.equal(genesis.truncated,false); assert.ok(genesis.info.width <= 630 && genesis.info.height <= 246);
  const forced = await renderTitle('Find your spot.\nMake your move.',930,246,assets.fontFile);
  assert.deepEqual(forced.lines,['Find your spot.','Make your move.']);
});

test('extreme titles stop at 48 and ellipsize inside the reserved rectangle', async () => {
  const { renderTitle } = require('../../functions/lib/functions/src/shareCards/title.js');
  for (const title of ['W'.repeat(240), 'Long event title with many words '.repeat(7)]) {
    const result = await renderTitle(title,630,246,assets.fontFile);
    assert.equal(result.fontSize,48); assert.equal(result.truncated,true);
    assert.ok(result.lines.at(-1).endsWith('…'));
    assert.ok(result.info.width <= 630 && result.info.height <= 246);
  }
});

test('locality community cards show the country while retaining their Spot count', () => {
  const data={published:true,displayName:'Zürich',scope:'locality',counts:{totalSpots:141},
    geography:{countryCode:'CH',countryName:'Switzerland'}};
  const english=projectCard('community',data);
  assert.equal(english.input.locationLabel,'Switzerland');
  assert.equal(english.input.subtitle,'141 Spots');
  assert.equal(projectCard('community',data,'de-CH').input.locationLabel,'Schweiz');
  assert.equal(projectCard('community',{...data,geography:{countryName:'Recorded country'}}).input.locationLabel,'Recorded country');
  assert.equal(projectCard('community',{...data,scope:'country',displayName:'Switzerland'}).input.locationLabel,undefined);
  assert.equal(projectCard('community',{...data,geography:{}}).input.locationLabel,undefined);
});

test('event cards include localized locality alongside the date and venue', () => {
  const data={name:'An event',published:true,start:{seconds:1797033600},venue_string:'Parkourhall1',
    locality_string:'Liège, Belgium',country_code:'BE',place_key:'town-key',
    place_names:{key:'town-key',locality:{en:'Liège',de:'Lüttich',nl:'Luik'}}};
  const english=projectCard('event',data);
  assert.equal(english.input.locationLabel,'Liège');
  assert.ok(english.input.subtitle.includes('Parkourhall1'));
  assert.equal(projectCard('event',data,'de-CH').input.locationLabel,'Lüttich');
  assert.equal(projectCard('event',data,'nl').input.locationLabel,'Luik');
  assert.equal(projectCard('event',{...data,place_key:'moved-town'}).input.locationLabel,'Liège');
  assert.equal(projectCard('event',{...data,place_names:undefined,venue_string:''}).input.locationLabel,'Liège');
  assert.equal(projectCard('event',{name:'Unknown place',published:true}).input.locationLabel,undefined);
  assert.notEqual(sourceFingerprint(english),sourceFingerprint(projectCard('event',{...data,locality_string:'Elsewhere',place_names:undefined})));
});

test('type labels have no accent bar and place context leaves the supporting row intact', async () => {
  for(const kind of ['spot','event','community']) {
    // Lossless output, so the exact background colour is not JPEG-rounded.
    const png=await renderShareCard({...input,kind,title:'Zürich',locationLabel:'Switzerland',subtitle:'141 Spots'},assets,{format:'png'});
    const {data,info}=await sharp(png).raw().toBuffer({resolveWithObject:true});
    const offset=(62*info.width+58)*info.channels;
    assert.deepEqual([...data.subarray(offset,offset+3)],[24,25,31]);
    // The location and count occupy independent bands and produce real glyphs.
    for(const [top,height] of [[230,80],[429,72]]) {
      const area=await sharp(png).extract({left:56,top,width:420,height}).stats();
      assert.ok(area.channels[0].max>150);
    }
  }
  const long={...input,kind:'event',title:'W'.repeat(240),locationLabel:'Järfälla',subtitle:'11 December 2026 · Parkourhall1'};
  const png=await renderShareCard(long,assets);
  assert.equal((await sharp(png).metadata()).height,630);
  await assert.rejects(renderShareCard({...input,locationLabel:'x'.repeat(241)},assets));
});

test('event cards format full calendar ranges in the event time zone and locale', () => {
  const base={name:'Camp',published:true,time_zone:'Europe/Zurich'};
  const stamp=value=>({seconds:Date.parse(value)/1000});
  const subtitle=(data,locale='en')=>projectCard('event',{...base,...data},locale).input.subtitle;
  const range=(start,end,locale='en',timeZone='UTC')=>new Intl.DateTimeFormat(locale,
    {day:'numeric',month:'short',year:'numeric',timeZone}).formatRange(new Date(start),new Date(end));
  for(const [start,end] of [['2026-12-11','2026-12-13'],['2026-11-30','2026-12-02'],['2026-12-31','2027-01-02']]) {
    for(const locale of ['en','de-CH']) {
      assert.equal(subtitle({timing:{start_date:start,end_date:end,mode:'date_only'}},locale),range(start,end,locale));
    }
  }
  const start=stamp('2026-12-11T23:30:00Z'); // Dec 12 at the venue, Dec 11 in UTC.
  const single=new Intl.DateTimeFormat('en',{day:'numeric',month:'short',year:'numeric',timeZone:'Europe/Zurich'}).format(new Date(start.seconds*1000));
  for(const end of [undefined,stamp('2026-12-12T20:00:00Z'),stamp('2026-12-10T12:00:00Z'),{seconds:NaN}]) {
    assert.equal(subtitle({start,end}),single);
  }
  assert.equal(subtitle({start,end:stamp('2026-12-13T20:00:00Z')}),range('2026-12-11T23:30:00Z','2026-12-13T20:00:00Z','en','Europe/Zurich'));
  assert.equal(subtitle({start_seconds:start.seconds,end_seconds:Date.parse('2026-12-13T20:00:00Z')/1000}),
    subtitle({start,end:stamp('2026-12-13T20:00:00Z')}));
  assert.equal(subtitle({start,end:stamp('2026-12-15T00:00:00Z'),timing:{start_date:'2026-12-11',mode:'open_end'}}),new Intl.DateTimeFormat('en',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date('2026-12-11T00:00:00Z')));
  assert.equal(subtitle({end:stamp('2026-12-15T00:00:00Z')}),'');
  assert.equal(subtitle({start:{seconds:NaN}}),'');
});
