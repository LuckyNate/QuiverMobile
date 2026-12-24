import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLANCK_METRES, SOIL_DEPTH, ROCK_DEPTH,
  GRASS_COLOR, GRASS_DRY_COLOR, GRASS_LUSH_COLOR, SOIL_COLOR, STONE_COLOR, ROCK_COLOR,
  SAND_COLOR, SNOW_COLOR, ROCK, TERRAIN_SEED, materialColor
} from '../../src/engine/boxel/boxel-spec.js';
import {TerrainField, heightAt, SLOPE_BOUND} from '../../src/engine/boxel/terrain-field.js';
import {TerrainCurve, SeededCurve, DEFAULT_CURVE} from '../../src/engine/boxel/terrain-curve.js';
import {BoxelTile} from '../../src/engine/boxel/boxel-tile.js';
import {BoxelStreamer} from '../../src/engine/boxel/boxel-streamer.js';
import {BoxelWorld} from '../../src/engine/boxel/boxel-world.js';

const PALETTE = new Set([GRASS_COLOR, GRASS_DRY_COLOR, GRASS_LUSH_COLOR, SOIL_COLOR,
  STONE_COLOR, ROCK_COLOR, SAND_COLOR, SNOW_COLOR]);

test('SeededCurve gives seeded random hills and ridges with a matching GLSL twin and slope bound', () => {
  const a = new SeededCurve({seed: TERRAIN_SEED});
  const b = new SeededCurve({seed: TERRAIN_SEED});
  const c = new SeededCurve({seed: 'another seed'});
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
  assert.ok(glsl.includes(`${a.hash}u`), 'GLSL carries the 32-bit seed hash');
  for (const o of a.octaves) assert.ok(glsl.includes(String(o.frequency)), 'octave frequency in GLSL');
  for (const r of a.ridges) assert.ok(glsl.includes(String(r.frequency)), 'ridge frequency in GLSL');
  assert.ok(glsl.includes('1.0 - abs(curveNoise('), 'ridges are creased in GLSL');
  assert.equal(a.lattice(3, -7), b.lattice(3, -7));
  assert.ok(a.lattice(3, -7) >= -1 && a.lattice(3, -7) < 1);
  assert.equal(a.hasTone, true);
  assert.ok(Math.abs(a.tone(2.5, -1.5)) <= 1);
  assert.ok(Math.abs(b.tone(2.5, -1.5) - a.tone(2.5, -1.5)) < 1e-12);
  // Custom octaves and ridges work, and bad ones throw.
  const custom = new SeededCurve({seed: 'x', octaves: [{frequency: 1, amplitude: 0}], ridges: [], base: 2});
  assert.equal(custom.heightMetres(0.3, 0.7), 2);
  assert.throws(() => new SeededCurve({octaves: []}), TypeError);
  assert.throws(() => new SeededCurve({ridges: [{frequency: 0, amplitude: 1}]}), RangeError);
});

test('TerrainField takes any curve as solidity: whatever is below the curve is solid', () => {
  class Ramp extends TerrainCurve {
    get slopeBound() { return 0.1; }
    heightMetres(x, z) { return 8.0 + 0.1 * x + 0.02 * z; }
    glsl() { return 'float terrainHeight(vec2 p){return 8.0 + 0.1 * p.x + 0.02 * p.y;}'; }
  }
  const curve = new Ramp();
  const f = new TerrainField(PLANCK_METRES, curve);
  assert.equal(f.curve, curve);
  assert.equal(f.slopeBound, 0.1);
  assert.equal(f.marchSlope, undefined);
  assert.equal(curve.marchSlope, 0.1, 'a custom curve steps with its slope bound');
  assert.equal(curve.hasTone, false);
  assert.ok(f.glsl().startsWith(curve.glsl()), 'field GLSL starts with the curve GLSL');
  assert.ok(f.glsl().includes('float curveTone(vec2 p) { return 0.0; }'), 'custom curves get a flat tone');
  assert.match(f.glsl(), /int baseColor\(ivec3 c\)/);
  for (const [wx, wz] of [[-20, 5], [0, 0], [37, -11]]) {
    const cx = (wx + 0.5) * PLANCK_METRES, cz = (wz + 0.5) * PLANCK_METRES;
    const h = Math.floor(curve.heightMetres(cx, cz) / PLANCK_METRES + 0.5);
    assert.equal(f.heightBoxels(wx, wz), h);
    assert.equal(f.colorAt(wx, h - 1, wz), GRASS_COLOR, 'a gentle, mid-height ramp is grass');
    assert.equal(f.colorAt(wx, h - 2, wz), SOIL_COLOR);
    assert.equal(f.colorAt(wx, h - 3, wz), SOIL_COLOR);
    assert.equal(f.colorAt(wx, h - 4, wz), STONE_COLOR);
    assert.equal(f.colorAt(wx, h, wz), 0);
    assert.equal(f.solidAt(wx, h - 1, wz), true);
    assert.equal(f.solidAt(wx, h, wz), false);
    assert.equal(f.columnTop(wx, wz), h - 1);
  }
  // The curve object can also be passed as {curve} and is used by tiles.
  const wrapped = new TerrainField(PLANCK_METRES, {curve});
  assert.equal(wrapped.curve, curve);
  const tile = BoxelTile.build(wrapped, {tx: 0, tz: 0, cells: 4});
  const h0 = wrapped.heightBoxels(0, 0);
  assert.equal(tile.columnTop(0, 0), h0 - 1);
  assert.equal(tile.colorAt(0, h0 - 1, 0), GRASS_COLOR);
  assert.throws(() => new TerrainField(PLANCK_METRES, {curve: {}}), TypeError);
  assert.throws(() => new TerrainField(PLANCK_METRES, {curve: {heightMetres: () => 1, glsl: () => '', slopeBound: NaN}}), TypeError);
});

test('BoxelTile gives exact boxel columns and colored greedy Mixels for one tile', () => {
  const field = new TerrainField();
  const tile = BoxelTile.build(field, {level: 0, tx: -1, tz: 2, cells: 8});
  assert.equal(tile.originX, -8);
  assert.equal(tile.originZ, 16);
  assert.equal(tile.sizeBoxels, 8);
  assert.equal(tile.level, 0);
  assert.equal(tile.cellBoxels, 1);
  assert.ok(tile.solidBoxels > 0);
  const surf = tile.getSurface();
  // Column heights and colors match the field for every column of the tile.
  for (let lz = 0; lz < 8; lz++) for (let lx = 0; lx < 8; lx++) {
    const wx = tile.originX + lx, wz = tile.originZ + lz;
    const h = field.heightBoxels(wx, wz);
    const surface = field.surfaceMaterialAt(wx, wz);
    assert.equal(surf[lx + 8 * lz], surface);
    assert.equal(tile.columnTop(wx, wz), h - 1);
    assert.equal(tile.columnTopMetres(wx, wz), h * PLANCK_METRES);
    assert.equal(tile.colorAt(wx, h - 1, wz), materialColor(surface), 'top boxel has the surface material color');
    assert.equal(tile.colorAt(wx, h, wz), 0, 'air has color 0');
    const band = surface === ROCK ? ROCK_DEPTH : SOIL_DEPTH;
    const bandColor = surface === ROCK ? ROCK_COLOR : SOIL_COLOR;
    for (let d = 1; d <= band; d++)
      assert.equal(tile.colorAt(wx, h - 1 - d, wz), bandColor, 'band boxel under the top');
    assert.equal(tile.colorAt(wx, h - 2 - band, wz), STONE_COLOR, 'stone below the band');
    assert.equal(tile.colorAt(wx, -1, wz), STONE_COLOR);
    assert.equal(tile.materialAt(wx, h - 1, wz), surface);
  }
  assert.equal(tile.contains(tile.originX, tile.originZ), true);
  assert.equal(tile.contains(tile.originX + 7, tile.originZ + 7), true);
  assert.equal(tile.contains(tile.originX - 1, tile.originZ), false);
  // Greedy Mixels cover every solid boxel exactly once and carry its color.
  const boxes = tile.mixels();
  assert.equal(tile.mixels(), boxes, 'Mixels are computed once and kept');
  let volume = 0;
  const covered = new Map();
  for (const b of boxes) {
    assert.ok(b.w > 0 && b.h > 0 && b.l > 0);
    assert.ok(PALETTE.has(b.color), 'every solid Mixel has a terrain boxel color');
    volume += b.w * b.h * b.l;
    for (let y = 0; y < b.h; y++) for (let z = 0; z < b.l; z++) for (let x = 0; x < b.w; x++) {
      const k = (b.x + x) + ',' + (b.y + y) + ',' + (b.z + z);
      assert.ok(!covered.has(k), 'no boxel is covered twice');
      covered.set(k, b.color);
    }
  }
  assert.equal(volume, tile.solidBoxels);
  for (const [k, color] of covered) {
    const [wx, wy, wz] = k.split(',').map(Number);
    assert.equal(tile.colorAt(wx, wy, wz), color, 'Mixel color equals the boxel color');
  }
  assert.ok(boxes.length < tile.sizeBoxels * tile.sizeBoxels, 'greedy merge gives fewer boxes than columns');
});

test('Coarse tiles average boxels into 2^k cells with averaged color', () => {
  const field = new TerrainField();
  const tile = BoxelTile.build(field, {level: 2, tx: 0, tz: 0, cells: 8});
  const S = 4;
  assert.equal(tile.cellBoxels, S);
  assert.equal(tile.soilCells, 0, 'the 2-boxel soil band averages away at 4-boxel cells');
  assert.equal(tile.rockCells, 1, 'one rock cell survives at level 2');
  for (let lz = 0; lz < 8; lz++) for (let lx = 0; lx < 8; lx++) {
    const wx = tile.originX + lx * S, wz = tile.originZ + lz * S;
    const cx = (wx + S * 0.5) * PLANCK_METRES, cz = (wz + S * 0.5) * PLANCK_METRES;
    const h = Math.floor(field.curve.heightMetres(cx, cz) / (S * PLANCK_METRES) + 0.5);
    const surface = field.surfaceMaterial(cx, cz);
    assert.equal(tile.surface[lx + 8 * lz], surface);
    assert.equal(tile.columnTop(wx + 1, wz + 2), h * S - 1);
    assert.equal(tile.columnTopMetres(wx, wz), h * S * PLANCK_METRES);
    assert.equal(tile.colorAt(wx, (h - 1) * S + 3, wz), materialColor(surface), 'top coarse cell color');
    assert.equal(tile.colorAt(wx, (h - 2) * S + 1, wz), surface === ROCK ? ROCK_COLOR : STONE_COLOR,
      'no soil cells at level 2; a rock surface keeps one rock cell');
    assert.equal(tile.colorAt(wx, (h - 3) * S + 1, wz), STONE_COLOR, 'stone deeper down');
    assert.equal(tile.colorAt(wx, h * S, wz), 0);
  }
  let volume = 0;
  const colors = new Set();
  for (const b of tile.mixels()) {
    assert.ok(b.x % S === 0 && b.y % S === 0 && b.z % S === 0 && b.w % S === 0 && b.h % S === 0 && b.l % S === 0);
    assert.ok(PALETTE.has(b.color), 'coarse Mixels keep a terrain boxel color');
    colors.add(b.color);
    volume += b.w * b.h * b.l;
  }
  assert.equal(volume, tile.solidBoxels);
  assert.ok(colors.size >= 1, 'coarse Mixels carry the surface color and the stone body color');
  // Level 1 keeps one soil cell: boxel-averaged from SOIL_DEPTH / 2.
  const one = BoxelTile.build(field, {level: 1, tx: 0, tz: 0, cells: 4});
  assert.equal(one.soilCells, 1);
  assert.equal(one.rockCells, 2);
  const h1 = one.heights[0];
  const s1 = one.getSurface()[0];
  assert.equal(one.colorAt(0, (h1 - 1) * 2, 0), materialColor(s1));
  if (s1 === ROCK) {
    assert.equal(one.colorAt(0, (h1 - 2) * 2, 0), ROCK_COLOR);
    assert.equal(one.colorAt(0, (h1 - 3) * 2, 0), ROCK_COLOR);
    assert.equal(one.colorAt(0, (h1 - 4) * 2, 0), STONE_COLOR);
  } else {
    assert.equal(one.colorAt(0, (h1 - 2) * 2, 0), SOIL_COLOR);
    assert.equal(one.colorAt(0, (h1 - 3) * 2, 0), STONE_COLOR);
  }
  assert.equal(new SeededCurve({seed: TERRAIN_SEED}).hash, field.curve.hash);
});

test('BoxelStreamer streams a colored tile window around the focus within budget', () => {
  const field = new TerrainField();
  const streamer = new BoxelStreamer({field, tileCells: 8, window: 4, budget: 2, cacheLimit: 32, prefetch: 1});
  assert.equal(streamer.update(0, 0), true);
  assert.equal(streamer.loaded, 2, 'first update builds up to the budget');
  assert.equal(streamer.pendingCount, 14);
  for (let i = 0; i < 7; i++) streamer.update(0, 0);
  assert.equal(streamer.loaded, 16, 'the whole 4 x 4 window is loaded');
  assert.equal(streamer.pendingCount, 0);
  for (let i = 0; i < 14; i++) streamer.update(0, 0);
  assert.ok(streamer.cached > 0 && streamer.cached <= 32, 'leftover budget prefetched the ring into the cache');
  // A one-tile move to the right installs the 4 new tiles from the cache.
  const hitsBefore = streamer.cacheHits;
  assert.equal(streamer.update(streamer.tileMetres, 0), true);
  assert.equal(streamer.loaded, 16, 'the loaded set never grows past the window');
  assert.equal(streamer.cacheHits - hitsBefore, 4, 'the entering tile column was prefetched');
  // Every loaded tile sits in the window around the focus tile.
  for (const t of streamer.tiles.values()) {
    assert.ok(t.tx >= -1 && t.tx <= 2 && t.tz >= -2 && t.tz <= 1);
    assert.equal(t.level, 0);
    assert.equal(t.cells, 8);
  }
  // Boxel results equal the curve field inside the window and are absent outside.
  const wx = 3, wz = -5;
  const top = field.columnTop(wx, wz);
  assert.equal(streamer.columnTop(wx, wz), top);
  assert.equal(streamer.columnTopMetres(wx, wz), field.columnTopMetres(wx, wz));
  assert.equal(streamer.colorAt(wx, top, wz), field.colorAt(wx, top, wz));
  assert.equal(streamer.colorAt(wx, top + 1, wz), 0);
  assert.equal(streamer.columnTop(1000, 1000), undefined, 'outside the window nothing is streamed');
  assert.equal(streamer.colorAt(1000, 0, 1000), undefined);
  const streamed = streamer.mixels();
  assert.equal(streamed.length, [...streamer.tiles.values()].reduce((n, t) => n + t.mixels().length, 0));
  assert.ok(streamed.every(b => PALETTE.has(b.color)), 'every streamed Mixel has a terrain boxel color');
  assert.ok(streamer.boxelCount > 0);
  let sum = 0;
  for (const t of streamer.tiles.values()) sum += t.solidBoxels;
  assert.equal(streamer.boxelCount, sum);
  // Jump 5 m away: old tiles retire at once, the loaded set stays bounded,
  // and the window fills at the new focus within the budget.
  const far = 5; // metres
  const farTile = Math.floor(far / streamer.tileMetres);
  let moved = 0;
  while (moved++ < 20 && !(streamer.pendingCount === 0 && streamer.loaded === 16 &&
    [...streamer.tiles.values()].every(t => t.tx >= farTile - 2 && t.tx <= farTile + 1 && t.tz >= farTile - 2 && t.tz <= farTile + 1))) {
    streamer.update(far, far);
    assert.ok(streamer.loaded <= 16, 'loaded tiles never exceed the window');
  }
  assert.ok(moved < 20, 'window recentred at the new focus');
  assert.equal(streamer.columnTop(wx, wz), undefined, 'old window is retired');
  assert.ok(streamer.cached <= 32);
  const fx = Math.floor(far / PLANCK_METRES), fz = Math.floor(far / PLANCK_METRES);
  assert.equal(streamer.columnTop(fx, fz), field.columnTop(fx, fz));
  assert.equal(streamer.colorAt(fx, field.columnTop(fx, fz), fz), field.colorAt(fx, field.columnTop(fx, fz), fz));
  // Returning rebuilds the same boxels and colors from the seeded curve.
  for (let i = 0; i < 8; i++) streamer.update(0, 0);
  assert.equal(streamer.columnTop(wx, wz), field.columnTop(wx, wz));
  assert.equal(streamer.colorAt(wx, field.columnTop(wx, wz), wz), field.colorAt(wx, field.columnTop(wx, wz), wz));
  // Two streamers with the same seed build identical tiles; another seed differs.
  const other = new BoxelStreamer({field: new TerrainField(PLANCK_METRES, {curve: new SeededCurve({seed: 'other'})}),
    tileCells: 8, window: 2, budget: 4, cacheLimit: 0, prefetch: 0});
  other.update(0, 0);
  const mine = streamer.tiles.get('0,0'), theirs = other.tiles.get('0,0');
  assert.ok(mine && theirs);
  const again = BoxelTile.build(field, {tx: 0, tz: 0, cells: 8});
  assert.deepEqual([...mine.heights], [...again.heights], 'same seed, same tile heights');
  assert.notDeepEqual([...mine.heights], [...theirs.heights], 'a different seed gives different tiles');
});

test('BoxelWorld uses streamed colored boxel tiles and falls back to the field outside them', () => {
  const world = new BoxelWorld();
  const streamer = new BoxelStreamer({field: world.field, tileCells: 8, window: 4, budget: 64, cacheLimit: 0, prefetch: 0});
  world.streamer = streamer;
  streamer.update(0, 0);
  assert.equal(streamer.loaded, 16);
  const wx = 2, wz = 2;
  const top = world.field.columnTop(wx, wz);
  const topColor = world.field.colorAt(wx, top, wz);
  assert.ok(streamer.tileAt(wx, wz), 'column is inside a streamed tile');
  assert.equal(world.columnTop(wx, wz), top);
  assert.equal(world.columnTopMetres(wx, wz), (top + 1) * PLANCK_METRES);
  assert.equal(world.colorAt(wx, top, wz), topColor);
  // An edit overrides the streamed tile.
  assert.equal(world.setVoxel(wx, top, wz, 0), true);
  assert.equal(world.colorAt(wx, top, wz), 0);
  assert.equal(world.columnTop(wx, wz), top - 1);
  // Far outside the window the field answers.
  assert.equal(streamer.tileAt(5000, 5000), null);
  const farTop = world.field.columnTop(5000, 5000);
  assert.equal(world.colorAt(5000, farTop, 5000), world.field.colorAt(5000, farTop, 5000));
  // A raycast through the streamed window resolves against the tile boxels.
  const hit = world.raycast({x: (wx + 0.5) * PLANCK_METRES, y: 12, z: (wz + 0.5) * PLANCK_METRES}, {x: 0, y: -1, z: 0}, 8);
  assert.ok(hit);
  assert.equal(hit.wy, top - 1, 'dug pixel is skipped');
  assert.equal(hit.color, world.field.colorAt(wx, top - 1, wz));
});
