import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLANCK_METRES, SOIL_DEPTH, ROCK_DEPTH, WORLD_FLOOR_METRES, HOME_X, HOME_Z,
  GRASS_COLOR, GRASS_DRY_COLOR, GRASS_LUSH_COLOR, SOIL_COLOR, STONE_COLOR, ROCK_COLOR,
  SAND_COLOR, SNOW_COLOR, GRAVEL_COLOR, MUD_COLOR, MOSS_COLOR, SWAMP_MUD_COLOR, SWAMP_MOSS_COLOR,
  SWAMP_X, SWAMP_Z, SWAMP_LEVEL_METRES, SWAMP_RELIEF_METRES, ROCK, TERRAIN_SEED, BIOME_SLOTS, materialColor
} from '../../src/engine/boxel/boxel-spec.js';
import {
  DEFAULT_FIELD, createTerrainField, heightAt, SLOPE_BOUND, isTerrainField,
  fieldHeightBoxels, fieldSurfaceAt, fieldSurfaceMaterial, fieldColorAt, fieldSolidAt,
  fieldColumnTop, fieldColumnTopMetres, fieldGlsl
} from '../../src/engine/boxel/terrain-field.js';
import {
  createSeededCurve, DEFAULT_CURVE, curveMarchSlope
} from '../../src/engine/boxel/terrain-curve.js';
import {
  buildTile, tileKey, tileSurface, tileContains, tileColumnTop, tileColumnTopMetres,
  tileMaterialAt, tileColorAt, tileSolidAt, tileMixels
} from '../../src/engine/boxel/boxel-tile.js';
import {
  createStreamer, stepStreamer, streamerTileAt, streamerColumnTop, streamerColumnTopMetres,
  streamerColorAt, streamerMixels
} from '../../src/engine/boxel/boxel-streamer.js';
import {BoxelWorld} from '../../src/engine/boxel/boxel-world.js';

const PALETTE = new Set([GRASS_COLOR, GRASS_DRY_COLOR, GRASS_LUSH_COLOR, SOIL_COLOR,
  STONE_COLOR, ROCK_COLOR, SAND_COLOR, SNOW_COLOR, GRAVEL_COLOR, MUD_COLOR, MOSS_COLOR,
  SWAMP_MUD_COLOR, SWAMP_MOSS_COLOR]);

test('SeededCurve gives seeded random hills and ridges with a matching GLSL twin and slope bound', () => {
  const a = createSeededCurve({seed: TERRAIN_SEED});
  const b = createSeededCurve({seed: TERRAIN_SEED});
  const c = createSeededCurve({seed: 'another seed'});
  assert.ok(Object.isFrozen(a), 'a curve is a frozen data record');
  assert.ok(Object.isFrozen(a.octaves) && Object.isFrozen(a.ridges) && Object.isFrozen(a.octaves[0]));
  let differs = false, min = Infinity, max = -Infinity;
  for (let i = 0; i < 200; i++) {
    const x = i * 0.37 - 30, z = i * 0.21 - 15;
    const h = a.heightMetres(x, z);
    assert.equal(h, b.heightMetres(x, z), 'same seed gives the same height');
    if (Math.abs(h - c.heightMetres(x, z)) > 1e-6) differs = true;
    min = Math.min(min, h); max = Math.max(max, h);
    const e = 1e-3;
    const gx = (a.heightMetres(x + e, z) - a.heightMetres(x - e, z)) / (2 * e);
    const gz = (a.heightMetres(x, z + e) - a.heightMetres(x, z - e)) / (2 * e);
    assert.ok(Math.hypot(gx, gz) <= a.slopeBound, 'gradient stays inside the slope bound');
  }
  assert.ok(differs, 'a different seed gives different terrain');
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 60; i++) for (let j = 0; j < 60; j++) {
    const h = a.heightMetres(i * 1.0 - 30, j * 1.0 - 30);
    lo = Math.min(lo, h); hi = Math.max(hi, h);
  }
  assert.ok(lo < 8 && hi > 12, `a 60 m square has real hills and valleys (${lo}..${hi})`);
  assert.ok(min < max && min > 0.5 && max < 22, 'heights stay inside the curve range');
  assert.ok(Math.abs(SLOPE_BOUND - DEFAULT_CURVE.slopeBound) < 1e-12);
  assert.ok(Math.abs(heightAt(1.5, -2.5) - DEFAULT_CURVE.heightMetres(1.5, -2.5)) < 1e-12);
  // The ray step slope is tighter than the proven bound but above the real slopes.
  assert.ok(a.marchSlope < a.slopeBound && a.marchSlope > 0);
  const e = 0.35;
  for (let i = 0; i < 120; i++) {
    const x = i * 0.73 - 40, z = i * 0.41 - 25;
    const gx = (a.heightMetres(x + e, z) - a.heightMetres(x, z)) / e;
    const gz = (a.heightMetres(x, z + e) - a.heightMetres(x, z)) / e;
    assert.ok(Math.hypot(gx, gz) < a.marchSlope, 'real slopes stay below the step slope');
  }
  const glsl = a.glsl();
  assert.match(glsl, /float terrainHeight\(vec2 p\)/);
  assert.match(glsl, /float curveTone\(vec2 p\)/);
  assert.equal((glsl.match(/float curveLattice\(ivec2 p\) \{/g) || []).length, 1, 'curveLattice is defined once');
  assert.equal((glsl.match(/float terrainHeight\(vec2 p\) \{/g) || []).length, 1, 'terrainHeight is defined once');
  assert.ok(glsl.includes(`${a.hash}u`), 'GLSL carries the 32-bit seed hash');
  for (const o of a.octaves) assert.ok(glsl.includes(String(o.frequency)), 'octave frequency in GLSL');
  for (const r of a.ridges) assert.ok(glsl.includes(String(r.frequency)), 'ridge frequency in GLSL');
  assert.ok(glsl.includes('1.0 - abs(curveNoise('), 'ridges are creased in GLSL');
  assert.equal(a.lattice(3, -7), b.lattice(3, -7));
  assert.ok(a.lattice(3, -7) >= -1 && a.lattice(3, -7) < 1);
  assert.equal(a.hasTone, true);
  assert.ok(Math.abs(a.tone(2.5, -1.5)) <= 1);
  assert.ok(Math.abs(b.tone(2.5, -1.5) - a.tone(2.5, -1.5)) < 1e-12);
  // The biome lookup picks one slot per c. 1 km cell from the seed hash.
  assert.equal(a.hasBiome, true);
  assert.match(glsl, /float curveBiome\(vec2 p\)/);
  for (const [x, z] of [[2.5, -1.5], [0, 0], [-1800, 2300]]) {
    const slot = a.biome(x, z);
    assert.ok(Number.isInteger(slot) && slot >= 0 && slot < BIOME_SLOTS.length, 'biome is a slot index');
    assert.equal(b.biome(x, z), slot, 'the same seed gives the same biome');
  }
  const seenSlots = new Set();
  for (let i = 0; i < 600; i++) seenSlots.add(a.biome(i * 137 - 30000, i * 71 - 15000));
  assert.ok(seenSlots.size >= 6, 'biome cells pick several biomes');
  // Custom octaves and ridges work, and bad ones throw.
  // The seeded curve carries the large +/-100 m shelf and the -100 m floor datum;
  // near home the shelf weight is 0, so the hills stay as they were.
  assert.equal(a.floorMetres, WORLD_FLOOR_METRES);
  assert.ok(a.shelf.length >= 2 && a.shelfMetres > 0, 'the seeded curve has a shelf');
  assert.ok(Math.abs(a.heightMetres(HOME_X, HOME_Z) - 8.05) < 0.05, 'home elevation stays about 8 m');
  let slam = Infinity, sham = -Infinity, sea = 0, land = 0;
  for (let z = -2500; z <= 2500; z += 25) for (let x = -2500; x <= 2500; x += 25) {
    const h = a.heightMetres(x, z);
    slam = Math.min(slam, h); sham = Math.max(sham, h);
    if (h < 0) sea++; else land++;
  }
  assert.ok(slam <= -94 && slam >= -100, `the sea floor reaches about -100 m (${slam.toFixed(1)})`);
  assert.ok(sham >= 94 && sham <= 100, `land rises to about +100 m (${sham.toFixed(1)})`);
  assert.ok(sea > 0.3 * (sea + land) && land > 0.3 * (sea + land), 'the world has both sea and land');
  assert.ok(a.glsl().includes('float terrainShelf(vec2 p)'), 'the shelf has a GLSL twin');
  assert.ok(a.glsl().includes('shelfW'), 'the GLSL shelf fades in from home');
  assert.ok(a.glsl().includes('float terrainSwampMask(vec2 p)'), 'the swamp blend has a GLSL twin');
  assert.ok(a.glsl().includes('float terrainSwampHeight(vec2 p)'), 'the swamp floor has a GLSL twin');
  assert.ok(a.glsl().includes('h = mix(h, terrainSwampHeight(p), swampW);'), 'terrainHeight blends in the swamp floor');
  assert.ok(Math.abs(a.heightMetres(SWAMP_X, SWAMP_Z)) <= SWAMP_LEVEL_METRES + SWAMP_RELIEF_METRES + 1e-9,
    'the swamp centre sits a few boxels from sea level');
  assert.throws(() => createSeededCurve({swampEdge: 0}), RangeError);
  assert.throws(() => createSeededCurve({swampFrequency: 0}), RangeError);
  assert.throws(() => createSeededCurve({biomeCellMetres: 0}), RangeError);
  assert.throws(() => createSeededCurve({biomeJitter: 1.5}), RangeError);
  assert.throws(() => createSeededCurve({shelf: [{wavelength: 0, angle: 0, weight: 1}]}), RangeError);
  assert.throws(() => createSeededCurve({shelf: [], shelfFarMetres: 10, shelfNearMetres: 20}), RangeError);
  // Custom octaves and ridges work, and bad ones throw. No shelf means no shift.
  const custom = createSeededCurve({seed: 'x', octaves: [{frequency: 1, amplitude: 0}], ridges: [], shelf: [], base: 2});
  assert.equal(custom.heightMetres(0.3, 0.7), 2);
  assert.equal(custom.shelf.length, 0);
  assert.throws(() => createSeededCurve({octaves: []}), TypeError);
  assert.throws(() => createSeededCurve({ridges: [{frequency: 0, amplitude: 1}]}), RangeError);
});

test('TerrainField takes any curve as solidity: whatever is below the curve is solid', () => {
  // A custom curve is any plain record with heightMetres, glsl and slopeBound.
  const curve = {
    slopeBound: 0.1,
    heightMetres(x, z) { return 8.4 + 0.01 * x + 0.01 * z; },
    glsl() { return 'float terrainHeight(vec2 p){return 8.4 + 0.01 * p.x + 0.01 * p.y;}'; }
  };
  const f = createTerrainField(PLANCK_METRES, curve);
  assert.ok(Object.isFrozen(f), 'a field is a frozen data record');
  assert.equal(isTerrainField(f), true);
  assert.equal(f.curve, curve, 'the field keeps the curve record it was given');
  assert.equal(f.slopeBound, 0.1);
  assert.equal(f.marchSlope, 0.1, 'a custom curve steps with its slope bound');
  assert.equal(f.hasTone, false);
  assert.equal(f.hasBiome, false);
  assert.equal(curveMarchSlope(curve), 0.1);
  assert.equal(curve.hasTone, undefined, 'the curve record is not changed');
  assert.ok(fieldGlsl(f).startsWith(curve.glsl()), 'field GLSL starts with the curve GLSL');
  assert.ok(fieldGlsl(f).includes('float curveTone(vec2 p) { return 0.0; }'), 'custom curves get a flat tone');
  assert.ok(fieldGlsl(f).includes('float curveBiome(vec2 p) { return 0.0; }'), 'custom curves get biome slot 0 (grass)');
  assert.match(fieldGlsl(f), /int baseColor\(ivec3 c\)/);
  for (const [wx, wz] of [[-20, 5], [0, 0], [37, -11]]) {
    const cx = (wx + 0.5) * PLANCK_METRES, cz = (wz + 0.5) * PLANCK_METRES;
    const h = Math.floor(curve.heightMetres(cx, cz) / PLANCK_METRES + 0.5);
    assert.equal(fieldHeightBoxels(f, wx, wz), h);
    assert.equal(fieldColorAt(f, wx, h - 1, wz), GRASS_COLOR, 'a gentle, mid-height ramp is grass');
    for (let d = 1; d <= SOIL_DEPTH; d++)
      assert.equal(fieldColorAt(f, wx, h - 1 - d, wz), SOIL_COLOR, 'soil boxel under the top');
    assert.equal(fieldColorAt(f, wx, h - 2 - SOIL_DEPTH, wz), STONE_COLOR, 'stone below the soil band');
    assert.equal(fieldColorAt(f, wx, h, wz), 0);
    assert.equal(fieldSolidAt(f, wx, h - 1, wz), true);
    assert.equal(fieldSolidAt(f, wx, h, wz), false);
    assert.equal(fieldColumnTop(f, wx, wz), h - 1);
  }
  // Tiles are built from the same field record and answer with the ramp curve.
  const tile = buildTile(f, {tx: 0, tz: 0, cells: 4});
  const h0 = fieldHeightBoxels(f, 0, 0);
  assert.equal(tileColumnTop(tile, 0, 0), h0 - 1);
  assert.equal(tileColorAt(f, tile, 0, h0 - 1, 0), GRASS_COLOR);
  assert.throws(() => createTerrainField(PLANCK_METRES, {}), TypeError);
  assert.throws(() => createTerrainField(PLANCK_METRES, {heightMetres: () => 1, glsl: () => '', slopeBound: NaN}), TypeError);
  assert.throws(() => createTerrainField(0), RangeError);
});

test('BoxelTile gives exact boxel columns and colored greedy Mixels for one tile', () => {
  const field = DEFAULT_FIELD;
  const tile = buildTile(field, {level: 0, tx: -1, tz: 2, cells: 8});
  assert.equal(tile.kind, 'boxel-tile');
  assert.equal(tile.key, tileKey(-1, 2));
  assert.ok(Object.isFrozen(tile), 'a tile is a frozen data record');
  assert.equal(tile.originX, -8);
  assert.equal(tile.originZ, 16);
  assert.equal(tile.sizeBoxels, 8);
  assert.equal(tile.level, 0);
  assert.equal(tile.cellBoxels, 1);
  assert.ok(tile.solidBoxels > 0);
  const surf = tileSurface(field, tile);
  assert.ok(surf instanceof Uint8Array && surf.length === 64);
  // Column heights and colors match the field for every column of the tile.
  for (let lz = 0; lz < 8; lz++) for (let lx = 0; lx < 8; lx++) {
    const wx = tile.originX + lx, wz = tile.originZ + lz;
    const h = fieldHeightBoxels(field, wx, wz);
    const surface = fieldSurfaceAt(field, wx, wz);
    assert.equal(surf[lx + 8 * lz], surface);
    assert.equal(tileColumnTop(tile, wx, wz), h - 1);
    assert.equal(tile.floorMetres, WORLD_FLOOR_METRES);
    assert.equal(tileColumnTopMetres(tile, wx, wz), h * PLANCK_METRES + tile.floorMetres);
    assert.equal(tileColorAt(field, tile, wx, h - 1, wz), materialColor(surface), 'top boxel has the surface material color');
    assert.equal(tileColorAt(field, tile, wx, h, wz), 0, 'air has color 0');
    const band = surface === ROCK ? ROCK_DEPTH : SOIL_DEPTH;
    const bandColor = surface === ROCK ? ROCK_COLOR : SOIL_COLOR;
    for (let d = 1; d <= band; d++)
      assert.equal(tileColorAt(field, tile, wx, h - 1 - d, wz), bandColor, 'band boxel under the top');
    assert.equal(tileColorAt(field, tile, wx, h - 2 - band, wz), STONE_COLOR, 'stone below the band');
    assert.equal(tileColorAt(field, tile, wx, -1, wz), STONE_COLOR);
    assert.equal(tileMaterialAt(field, tile, wx, h - 1, wz), surface);
    assert.equal(tileSolidAt(field, tile, wx, h - 1, wz), true);
    assert.equal(tileSolidAt(field, tile, wx, h, wz), false);
  }
  assert.equal(tileContains(tile, tile.originX, tile.originZ), true);
  assert.equal(tileContains(tile, tile.originX + 7, tile.originZ + 7), true);
  assert.equal(tileContains(tile, tile.originX - 1, tile.originZ), false);
  // Big greedy Mixels cover every solid boxel exactly once, span layers, and
  // carry one picked top-boxel color. The procedural boxel texture paints the
  // per-boxel colors and brightness on top.
  const boxes = tileMixels(field, tile);
  const again = tileMixels(field, buildTile(field, {level: 0, tx: -1, tz: 2, cells: 8}));
  assert.deepEqual(
    again.map(b => [b.x, b.y, b.z, b.w, b.h, b.l, b.color]),
    boxes.map(b => [b.x, b.y, b.z, b.w, b.h, b.l, b.color]),
    'Mixels are a pure derivation of field and tile');
  let volume = 0;
  const covered = new Set();
  let spansLayers = 0;
  for (const b of boxes) {
    assert.ok(b.w > 0 && b.h > 0 && b.l > 0);
    assert.ok(PALETTE.has(b.color), 'every solid Mixel has a terrain boxel color');
    assert.equal(b.color, tileColorAt(field, tile, b.x, b.y + b.h - 1, b.z), 'Mixel color is picked from its top boxel');
    volume += b.w * b.h * b.l;
    let mixed = false;
    for (let y = 0; y < b.h; y++) for (let z = 0; z < b.l; z++) for (let x = 0; x < b.w; x++) {
      const wx = b.x + x, wy = b.y + y, wz = b.z + z;
      const k = wx + ',' + wy + ',' + wz;
      assert.ok(!covered.has(k), 'no boxel is covered twice');
      covered.add(k);
      const c = tileColorAt(field, tile, wx, wy, wz);
      assert.notEqual(c, 0, 'every Mixel boxel is solid');
      if (y === 0) mixed = true;
      if (c !== b.color) mixed = true;
    }
    if (mixed) spansLayers++;
  }
  assert.equal(volume, tile.solidBoxels);
  assert.equal(covered.size, tile.solidBoxels, 'Mixels cover every solid boxel exactly once');
  assert.ok(spansLayers > 0, 'big Mixels span layers and colours; the texture paints the boxels');
  assert.ok(boxes.length < tile.sizeBoxels * tile.sizeBoxels, 'greedy merge gives fewer boxes than columns');
  assert.ok(boxes.length <= tile.cells * tile.cells, 'at most one big Mixel starts per coarse column');
  assert.ok(boxes.some(b => b.h > ROCK_DEPTH + SOIL_DEPTH + 2), 'Mixels grow down past the top layers');
});

test('Coarse tiles average boxels into 2^k cells with averaged color', () => {
  const field = DEFAULT_FIELD;
  const LEVEL = 2;
  const S = 1 << LEVEL;
  const tile = buildTile(field, {level: LEVEL, tx: 0, tz: 0, cells: 8});
  assert.equal(tile.cellBoxels, S);
  assert.equal(tile.soilCells, SOIL_DEPTH >> LEVEL, 'soil band averaged by 2^level cells');
  assert.equal(tile.rockCells, ROCK_DEPTH >> LEVEL, 'rock band averaged by 2^level cells');
  const surf = tileSurface(field, tile);
  for (let lz = 0; lz < 8; lz++) for (let lx = 0; lx < 8; lx++) {
    const wx = tile.originX + lx * S, wz = tile.originZ + lz * S;
    const cx = (wx + S * 0.5) * PLANCK_METRES, cz = (wz + S * 0.5) * PLANCK_METRES;
    const h = Math.max(0, Math.floor((field.curve.heightMetres(cx, cz) - field.floorMetres) / (S * PLANCK_METRES) + 0.5));
    const surface = fieldSurfaceMaterial(field, cx, cz);
    const bandCells = surface === ROCK ? tile.rockCells : tile.soilCells;
    const bandColor = surface === ROCK ? ROCK_COLOR : SOIL_COLOR;
    const cellColor = depth => depth <= 0 ? materialColor(surface)
      : depth <= bandCells ? bandColor : STONE_COLOR;
    assert.equal(surf[lx + 8 * lz], surface);
    assert.equal(tileColumnTop(tile, wx + 1, wz + 2), h * S - 1);
    assert.equal(tileColumnTopMetres(tile, wx, wz), h * S * PLANCK_METRES + field.floorMetres);
    assert.equal(tileColorAt(field, tile, wx, (h - 1) * S + 3, wz), cellColor(0), 'top coarse cell color');
    assert.equal(tileColorAt(field, tile, wx, (h - 2) * S + 1, wz), cellColor(1), 'coarse cell under the top');
    assert.equal(tileColorAt(field, tile, wx, (h - 3) * S + 1, wz), cellColor(2), 'coarse cell deeper down');
    assert.equal(tileColorAt(field, tile, wx, h * S, wz), 0);
  }
  let volume = 0;
  const colors = new Set();
  for (const b of tileMixels(field, tile)) {
    assert.ok(b.x % S === 0 && b.y % S === 0 && b.z % S === 0 && b.w % S === 0 && b.h % S === 0 && b.l % S === 0);
    assert.ok(PALETTE.has(b.color), 'coarse Mixels keep a terrain boxel color');
    colors.add(b.color);
    volume += b.w * b.h * b.l;
  }
  assert.equal(volume, tile.solidBoxels);
  assert.ok(colors.size >= 1, 'coarse Mixels carry the surface color and the stone body color');
  // Level 1 keeps the boxel-averaged bands from SOIL_DEPTH and ROCK_DEPTH.
  const ONE_LEVEL = 1, ONE_S = 1 << ONE_LEVEL;
  const one = buildTile(field, {level: ONE_LEVEL, tx: 0, tz: 0, cells: 4});
  assert.equal(one.soilCells, SOIL_DEPTH >> ONE_LEVEL);
  assert.equal(one.rockCells, ROCK_DEPTH >> ONE_LEVEL);
  const h1 = one.heights[0];
  const s1 = tileSurface(field, one)[0];
  const oneBand = s1 === ROCK ? one.rockCells : one.soilCells;
  const oneBandColor = s1 === ROCK ? ROCK_COLOR : SOIL_COLOR;
  assert.equal(tileColorAt(field, one, 0, (h1 - 1) * ONE_S, 0), materialColor(s1));
  for (let d = 1; d <= oneBand; d++)
    assert.equal(tileColorAt(field, one, 0, (h1 - 1 - d) * ONE_S, 0), oneBandColor, 'coarse band cell');
  assert.equal(tileColorAt(field, one, 0, (h1 - 2 - oneBand) * ONE_S, 0), STONE_COLOR, 'stone below the coarse band');
  assert.equal(createSeededCurve({seed: TERRAIN_SEED}).hash, field.curve.hash);
});

test('BoxelStreamer streams a colored tile window around the focus within budget', () => {
  const field = DEFAULT_FIELD;
  let s = createStreamer(field, {tileCells: 8, window: 4, budget: 2, cacheLimit: 32, prefetch: 1});
  assert.ok(Object.isFrozen(s), 'the streamer state is a frozen record');
  assert.equal(s.kind, 'boxel-streamer');
  const first = stepStreamer(s, 0, 0);
  assert.equal(first.events.changed, true);
  assert.equal(first.events.built, 2);
  assert.equal(first.events.added.length, 2);
  assert.equal(first.events.removed.length, 0);
  s = first.streamer;
  assert.equal(s.tiles.size, 2, 'first step builds up to the budget');
  assert.equal(s.pending.length, 14);
  for (let i = 0; i < 7; i++) s = stepStreamer(s, 0, 0).streamer;
  assert.equal(s.tiles.size, 16, 'the whole 4 x 4 window is loaded');
  assert.equal(s.pending.length, 0);
  for (let i = 0; i < 14; i++) s = stepStreamer(s, 0, 0).streamer;
  assert.ok(s.cache.size > 0 && s.cache.size <= 32, 'leftover budget prefetched the ring into the cache');
  // A one-tile move to the right installs the 4 new tiles from the cache.
  const hitsBefore = s.cacheHits;
  const moved = stepStreamer(s, s.tileMetres, 0);
  assert.equal(moved.events.changed, true);
  assert.equal(moved.events.added.length, 4);
  assert.equal(moved.events.removed.length, 4);
  assert.equal(moved.events.cacheHits, 4);
  s = moved.streamer;
  assert.equal(s.tiles.size, 16, 'the loaded set never grows past the window');
  assert.equal(s.cacheHits - hitsBefore, 4, 'the entering tile column was prefetched');
  // Every loaded tile sits in the window around the focus tile.
  for (const t of s.tiles.values()) {
    assert.ok(t.tx >= -1 && t.tx <= 2 && t.tz >= -2 && t.tz <= 1);
    assert.equal(t.level, 0);
    assert.equal(t.cells, 8);
  }
  // Boxel results equal the curve field inside the window and are absent outside.
  const wx = 3, wz = -5;
  const top = fieldColumnTop(field, wx, wz);
  assert.ok(streamerTileAt(s, wx, wz), 'column is inside a loaded tile');
  assert.equal(streamerTileAt(s, 1000, 1000), null);
  assert.equal(streamerColumnTop(s, wx, wz), top);
  assert.equal(streamerColumnTopMetres(s, wx, wz), fieldColumnTopMetres(field, wx, wz));
  assert.equal(streamerColorAt(s, wx, top, wz), fieldColorAt(field, wx, top, wz));
  assert.equal(streamerColorAt(s, wx, top + 1, wz), 0);
  assert.equal(streamerColumnTop(s, 1000, 1000), undefined, 'outside the window nothing is streamed');
  assert.equal(streamerColorAt(s, 1000, 0, 1000), undefined);
  const streamed = streamerMixels(s);
  assert.equal(streamed.length, [...s.tiles.values()].reduce((n, t) => n + tileMixels(field, t).length, 0));
  assert.ok(streamed.every(b => PALETTE.has(b.color)), 'every streamed Mixel has a terrain boxel color');
  assert.ok(s.boxelCount > 0);
  let sum = 0;
  for (const t of s.tiles.values()) sum += t.solidBoxels;
  assert.equal(s.boxelCount, sum);
  // Jump 5 m away: old tiles retire at once, the loaded set stays bounded,
  // and the window fills at the new focus within the budget.
  const far = 5; // metres
  const farTile = Math.floor(far / s.tileMetres);
  let moves = 0;
  while (moves++ < 20 && !(s.pending.length === 0 && s.tiles.size === 16 &&
    [...s.tiles.values()].every(t => t.tx >= farTile - 2 && t.tx <= farTile + 1 && t.tz >= farTile - 2 && t.tz <= farTile + 1))) {
    s = stepStreamer(s, far, far).streamer;
    assert.ok(s.tiles.size <= 16, 'loaded tiles never exceed the window');
  }
  assert.ok(moves < 20, 'window recentred at the new focus');
  assert.equal(streamerColumnTop(s, wx, wz), undefined, 'old window is retired');
  assert.ok(s.cache.size <= 32);
  const fx = Math.floor(far / PLANCK_METRES), fz = Math.floor(far / PLANCK_METRES);
  assert.equal(streamerColumnTop(s, fx, fz), fieldColumnTop(field, fx, fz));
  assert.equal(streamerColorAt(s, fx, fieldColumnTop(field, fx, fz), fz), fieldColorAt(field, fx, fieldColumnTop(field, fx, fz), fz));
  // Returning rebuilds the same boxels and colors from the seeded curve.
  for (let i = 0; i < 8; i++) s = stepStreamer(s, 0, 0).streamer;
  assert.equal(streamerColumnTop(s, wx, wz), fieldColumnTop(field, wx, wz));
  assert.equal(streamerColorAt(s, wx, fieldColumnTop(field, wx, wz), wz), fieldColorAt(field, wx, fieldColumnTop(field, wx, wz), wz));
  // Two streamers with the same seed build identical tiles; another seed differs.
  const otherField = createTerrainField(PLANCK_METRES, createSeededCurve({seed: 'other'}));
  let o = createStreamer(otherField, {tileCells: 8, window: 2, budget: 4, cacheLimit: 0, prefetch: 0});
  o = stepStreamer(o, 0, 0).streamer;
  const mine = s.tiles.get('0,0'), theirs = o.tiles.get('0,0');
  assert.ok(mine && theirs);
  const again = buildTile(field, {tx: 0, tz: 0, cells: 8});
  assert.deepEqual([...mine.heights], [...again.heights], 'same seed, same tile heights');
  assert.notDeepEqual([...mine.heights], [...theirs.heights], 'a different seed gives different tiles');
});

test('BoxelWorld uses streamed colored boxel tiles and falls back to the field outside them', () => {
  const world = new BoxelWorld();
  let s = createStreamer(world.field, {tileCells: 8, window: 4, budget: 64, cacheLimit: 0, prefetch: 0});
  s = stepStreamer(s, 0, 0).streamer;
  world.setStreamer(s);
  assert.equal(s.tiles.size, 16);
  const wx = 2, wz = 2;
  const top = fieldColumnTop(world.field, wx, wz);
  const topColor = fieldColorAt(world.field, wx, top, wz);
  assert.ok(streamerTileAt(world.streamer, wx, wz), 'column is inside a streamed tile');
  assert.equal(world.columnTop(wx, wz), top);
  assert.equal(world.columnTopMetres(wx, wz), (top + 1) * PLANCK_METRES + world.floorMetres);
  assert.equal(world.colorAt(wx, top, wz), topColor);
  // An edit overrides the streamed tile.
  assert.equal(world.setVoxel(wx, top, wz, 0), true);
  assert.equal(world.colorAt(wx, top, wz), 0);
  assert.equal(world.columnTop(wx, wz), top - 1);
  // Far outside the window the field answers.
  assert.equal(streamerTileAt(world.streamer, 5000, 5000), null);
  const farTop = fieldColumnTop(world.field, 5000, 5000);
  assert.equal(world.colorAt(5000, farTop, 5000), fieldColorAt(world.field, 5000, farTop, 5000));
  // A raycast through the streamed window resolves against the tile boxels.
  const hit = world.raycast({x: (wx + 0.5) * PLANCK_METRES, y: world.columnTopMetres(wx, wz) + 3, z: (wz + 0.5) * PLANCK_METRES}, {x: 0, y: -1, z: 0}, 8);
  assert.ok(hit);
  assert.equal(hit.wy, top - 1, 'dug pixel is skipped');
  assert.equal(hit.color, fieldColorAt(world.field, wx, top - 1, wz));
});

test('Generator records are frozen data with no back-references to later stages', () => {
  const curve = createSeededCurve();
  const field = createTerrainField(PLANCK_METRES, curve);
  assert.ok(Object.isFrozen(curve) && Object.isFrozen(field));
  assert.equal(field.curve, curve, 'the field holds the curve record, not a copy');
  assert.equal('streamer' in field, false);
  assert.equal('tiles' in field, false);
  const tile = buildTile(field, {tx: 1, tz: -2, cells: 8});
  assert.ok(Object.isFrozen(tile));
  assert.equal('field' in tile, false, 'a tile does not hold the field it came from');
  assert.equal('curve' in tile, false);
  assert.ok(tile.heights instanceof Int32Array && tile.heights.length === 64);
  // Building twice gives the same data and does not change the field.
  const b = buildTile(field, {tx: 1, tz: -2, cells: 8});
  assert.deepEqual([...b.heights], [...tile.heights]);
  assert.equal(tile.key, '1,-2');
  // The surface and Mixel derivations are pure functions of field + tile.
  assert.deepEqual([...tileSurface(field, b)], [...tileSurface(field, tile)]);
  const m1 = tileMixels(field, tile).map(m => [m.x, m.y, m.z, m.w, m.h, m.l, m.color]);
  const m2 = tileMixels(field, b).map(m => [m.x, m.y, m.z, m.w, m.h, m.l, m.color]);
  assert.deepEqual(m1, m2);
  assert.throws(() => buildTile(null), TypeError);
  assert.throws(() => buildTile(field, {level: -1}), RangeError);
  assert.throws(() => buildTile(field, {cells: 0}), RangeError);
  // A GLSL twin starts from the curve GLSL and exposes the material rule.
  assert.ok(fieldGlsl(field).startsWith(curve.glsl()));
  assert.match(fieldGlsl(field), /int baseColor\(ivec3 c\)/);
});

test('stepStreamer is a pure reducer: new record, unchanged input, data events', () => {
  const field = DEFAULT_FIELD;
  const s0 = createStreamer(field, {tileCells: 8, window: 2, budget: 1, cacheLimit: 4, prefetch: 0});
  assert.equal(s0.version, 0);
  assert.equal(s0.tiles.size, 0);
  assert.equal(s0.center, null);
  const r1 = stepStreamer(s0, 0, 0);
  assert.ok(Object.isFrozen(r1.streamer) && Object.isFrozen(r1.events));
  assert.ok(Object.isFrozen(r1.events.added) && Object.isFrozen(r1.events.removed));
  // The input state is untouched.
  assert.equal(s0.version, 0);
  assert.equal(s0.tiles.size, 0);
  assert.equal(s0.center, null);
  assert.equal(s0.pending.length, 0);
  // Only the new state has the built tile, and the event names it.
  assert.equal(r1.streamer.tiles.size, 1);
  assert.equal(r1.streamer.version, 1);
  assert.equal(r1.events.built, 1);
  assert.equal(r1.events.prefetched, 0);
  assert.equal(r1.events.added.length, 1);
  assert.ok(r1.streamer.tiles.has(r1.events.added[0]));
  // Repeating the same step from the same input gives identical data.
  const r1b = stepStreamer(s0, 0, 0);
  assert.deepEqual(r1b.events.added, r1.events.added);
  assert.deepEqual([...r1b.streamer.tiles.keys()], [...r1.streamer.tiles.keys()]);
  // Fill the 2 x 2 window.
  let s = r1.streamer;
  for (let i = 0; i < 3; i++) s = stepStreamer(s, 0, 0).streamer;
  assert.equal(s.tiles.size, 4);
  assert.equal(s.pending.length, 0);
  assert.equal(s.cache.size, 0, 'no budget left for prefetch while the window filled');
  // Moving one tile retires the leaving tiles and adds the entering ones.
  const far = s.tileMetres;
  const moved1 = stepStreamer(s, far, 0);
  assert.equal(moved1.events.added.length, 1);
  assert.equal(moved1.events.removed.length, 2);
  assert.equal(moved1.streamer.tiles.size, 3);
  assert.ok(moved1.events.removed.every(k => !moved1.streamer.tiles.has(k)));
  assert.ok(moved1.events.added.every(k => moved1.streamer.tiles.has(k)));
  assert.equal(moved1.streamer.center.x, far);
  assert.equal(moved1.streamer.cache.size, 2, 'retired tiles went into the reuse cache');
  assert.equal(s.tiles.size, 4, 'the old window record is unchanged');
  assert.equal(s.center.x, 0);
  const moved2 = stepStreamer(moved1.streamer, far, 0);
  assert.equal(moved2.events.added.length, 1);
  assert.equal(moved2.events.removed.length, 0);
  assert.equal(moved2.streamer.tiles.size, 4);
  assert.equal(moved2.streamer.pending.length, 0);
  // Bad input throws.
  assert.throws(() => stepStreamer({}, 0, 0), TypeError);
  assert.throws(() => stepStreamer(s, NaN, 0), TypeError);
});
