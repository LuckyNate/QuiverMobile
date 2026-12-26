import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SPATIAL, WORLD, GENERATION,
  MATERIAL_AIR, MATERIAL_SOIL, MATERIAL_STONE, MATERIAL_ROCK
} from '../../src/engine/volumetric/constants.js';
import {WorldStore} from '../../src/engine/volumetric/world-store.js';
import {TerrainGenerator} from '../../src/engine/volumetric/terrain-generator.js';
import {RegionStreamer} from '../../src/engine/volumetric/region-streamer.js';
import {
  DEFAULT_FIELD, fieldHeightBoxels, fieldSurfaceMaterial, fieldMaterialAt
} from '../../src/engine/boxel/terrain-field.js';

const P = SPATIAL.PLANCK_METRES;
const S = GENERATION.REGION_PLANCKS;

function homeRegion(generator) {
  const wx = Math.floor(GENERATION.HOME_X / P);
  const wz = Math.floor(GENERATION.HOME_Z / P);
  const col = generator.columnAt(wx, wz);
  return {
    tx: Math.floor(wx / S),
    ty: Math.floor((col.topY - 1) / S),
    tz: Math.floor(wz / S)
  };
}

function regionCenter(region) {
  return {
    x: region.origin.x + region.size / 2,
    y: region.origin.y + region.size / 2,
    z: region.origin.z + region.size / 2
  };
}

function signature(mixels) {
  return mixels.map(m => [m.x, m.y, m.z, m.w, m.h, m.l, m.material, m.state]);
}

function materialInRegion(region, wx, wy, wz) {
  for (const m of region.mixels) {
    if (wx >= m.x && wx < m.x + m.w &&
        wy >= m.y && wy < m.y + m.h &&
        wz >= m.z && wz < m.z + m.l) return m.material;
  }
  return MATERIAL_AIR;
}

test('terrain rules match the established seeded landscape and strata reference', () => {
  const generator = new TerrainGenerator();
  assert.equal(generator.seed, GENERATION.TERRAIN_SEED);
  assert.equal(generator.regionLevel, GENERATION.REGION_LEVEL);
  assert.equal(generator.regionSize, S);
  const samples = [
    [GENERATION.HOME_X, GENERATION.HOME_Z],
    [-60, 30],
    [100, 100],
    [-200, 150],
    [0, 0]
  ];
  for (const [x, z] of samples) {
    const wx = Math.floor(x / P), wz = Math.floor(z / P);
    const col = generator.columnAt(wx, wz);
    assert.equal(col.heightPlancks, fieldHeightBoxels(DEFAULT_FIELD, wx, wz),
      'height rule matches reference at ' + x + ',' + z);
    assert.equal(col.surface,
      fieldSurfaceMaterial(DEFAULT_FIELD, (wx + 0.5) * P, (wz + 0.5) * P),
      'surface material matches reference at ' + x + ',' + z);
    assert.equal(col.topY, WORLD.WORLD_FLOOR_PLANCKS + col.heightPlancks);
    assert.equal(col.seaLevelPlancks, WORLD.SEA_LEVEL_PLANCKS);
    for (const depth of [0, 1, 2, 9, 10, 11, 20, 21, 100, 5000]) {
      const wy = col.topY - 1 - depth;
      const oldRow = wy - WORLD.WORLD_FLOOR_PLANCKS;
      assert.equal(generator.materialAt(wx, wy, wz),
        fieldMaterialAt(DEFAULT_FIELD, wx, oldRow, wz),
        'layer material matches reference at depth ' + depth);
    }
    assert.equal(generator.materialAt(wx, col.topY, wz), MATERIAL_AIR);
    assert.equal(generator.materialAt(wx, col.bottomY - 1, wz), MATERIAL_AIR);
  }
  // One column each for surface, soil and stone layers.
  const col = generator.columnAt(Math.floor(GENERATION.HOME_X / P), Math.floor(GENERATION.HOME_Z / P));
  assert.ok(col.layerDepth >= 1);
  assert.equal(generator.materialAt(Math.floor(GENERATION.HOME_X / P), col.topY - 1, Math.floor(GENERATION.HOME_Z / P)), col.surface);
  assert.equal(generator.materialAt(Math.floor(GENERATION.HOME_X / P), col.topY - 2, Math.floor(GENERATION.HOME_Z / P)), MATERIAL_SOIL);
  assert.equal(generator.materialAt(Math.floor(GENERATION.HOME_X / P), col.topY - 2 - col.layerDepth, Math.floor(GENERATION.HOME_Z / P)), MATERIAL_STONE);
});

test('generateRegion is deterministic, clipped, exact and matches materialAt', () => {
  const generator = new TerrainGenerator();
  const {tx, ty, tz} = homeRegion(generator);
  const first = generator.generateRegion(tx, ty, tz);
  const second = generator.generateRegion(tx, ty, tz);
  assert.equal(first.kind, 'terrain-region');
  assert.equal(first.key, `${tx},${ty},${tz}`);
  assert.equal(first.seaLevelPlancks, WORLD.SEA_LEVEL_PLANCKS);
  assert.equal(first.floorPlancks, WORLD.WORLD_FLOOR_PLANCKS);
  assert.deepEqual(signature(first.mixels), signature(second.mixels), 'same seed and region give same Mixels');
  assert.deepEqual(first.bounds, second.bounds);
  assert.equal(first.volumePL, second.volumePL);
  assert.equal(first.mixelCount, first.mixels.length);
  assert.ok(first.mixelCount > 0);

  let summed = 0n;
  for (const mixel of first.mixels) {
    summed += mixel.volumePL;
    assert.ok(mixel.x >= first.bounds.min.x && mixel.x + mixel.w <= first.bounds.max.x);
    assert.ok(mixel.y >= first.bounds.min.y && mixel.y + mixel.h <= first.bounds.max.y);
    assert.ok(mixel.z >= first.bounds.min.z && mixel.z + mixel.l <= first.bounds.max.z);
    assert.notEqual(mixel.material, MATERIAL_AIR);
  }
  assert.equal(summed, first.volumePL);

  let columnVolume = 0n;
  for (let lz = 0; lz < S; lz++) {
    for (let lx = 0; lx < S; lx++) {
      const col = generator.columnAt(first.origin.x + lx, first.origin.z + lz);
      const lo = Math.max(col.bottomY, first.bounds.min.y);
      const hi = Math.min(col.topY, first.bounds.max.y);
      if (hi > lo) columnVolume += BigInt(hi - lo);
    }
  }
  assert.equal(first.volumePL, columnVolume, 'region volume equals clipped column sum');

  for (let lz = 0; lz < S; lz += 13) {
    for (let lx = 0; lx < S; lx += 11) {
      const wx = first.origin.x + lx, wz = first.origin.z + lz;
      const col = generator.columnAt(wx, wz);
      const ys = [
        Math.max(first.origin.y, Math.min(first.origin.y + S - 1, col.topY - 1)),
        Math.max(first.origin.y, Math.min(first.origin.y + S - 1, col.topY - 1 - col.layerDepth)),
        Math.max(first.origin.y, Math.min(first.origin.y + S - 1, col.topY - 2)),
        first.origin.y,
        first.origin.y + S - 1
      ];
      for (const wy of ys) {
        assert.equal(materialInRegion(first, wx, wy, wz), generator.materialAt(wx, wy, wz),
          `cell ${wx},${wy},${wz}`);
      }
    }
  }

  const below = generator.generateRegion(tx, ty - 1, tz);
  assert.equal(below.mixelCount, 1, 'fully solid homogeneous region is one extent');
  assert.equal(below.mixels[0].material, MATERIAL_STONE);
  assert.equal(below.mixels[0].w, S);
  assert.equal(below.mixels[0].h, S);
  assert.equal(below.mixels[0].l, S);
  assert.equal(below.volumePL, BigInt(S) ** 3n);
});

test('neighboring regions meet without overlap or gap', () => {
  const generator = new TerrainGenerator();
  const {tx, ty, tz} = homeRegion(generator);
  const left = generator.generateRegion(tx, ty, tz);
  const right = generator.generateRegion(tx + 1, ty, tz);
  assert.equal(left.bounds.max.x, right.bounds.min.x, 'regions share the boundary plane');
  for (const a of left.mixels) {
    assert.ok(a.x + a.w <= left.bounds.max.x);
  }
  for (const b of right.mixels) {
    assert.ok(b.x >= right.bounds.min.x);
  }
  for (let lz = 0; lz < S; lz += 9) {
    const wz = left.origin.z + lz;
    const colL = generator.columnAt(left.bounds.max.x - 1, wz);
    const colR = generator.columnAt(right.bounds.min.x, wz);
    assert.equal(colL.topY, generator.columnAt(left.bounds.max.x - 1, wz).topY);
    assert.equal(colR.topY, generator.columnAt(right.bounds.min.x, wz).topY);
    for (const wy of [
      Math.min(left.bounds.max.y - 1, colL.topY - 1),
      Math.min(right.bounds.max.y - 1, colR.topY - 1),
      left.origin.y,
      left.bounds.max.y - 1
    ]) {
      assert.equal(materialInRegion(left, left.bounds.max.x - 1, wy, wz),
        generator.materialAt(left.bounds.max.x - 1, wy, wz));
      assert.equal(materialInRegion(right, right.bounds.min.x, wy, wz),
        generator.materialAt(right.bounds.min.x, wy, wz));
    }
  }
  const leftCol = generator.columnAt(left.bounds.max.x - 1, left.origin.z);
  const rightCol = generator.columnAt(right.bounds.min.x, left.origin.z);
  assert.ok(Math.abs(leftCol.heightMetres - rightCol.heightMetres) < 0.5);
});

test('RegionStreamer commits exact regions, publishes hierarchy and is stationary when complete', () => {
  const generator = new TerrainGenerator();
  const {tx, ty, tz} = homeRegion(generator);
  const region = generator.generateRegion(tx, ty, tz);
  const store = new WorldStore();
  const streamer = new RegionStreamer({
    store, generator, window: 1, budget: 1,
    cacheLimit: 4, leafLevel: GENERATION.REGION_LEAF_LEVEL
  });
  const focus = regionCenter(region);
  const events = streamer.step(focus);
  assert.equal(events.changed, true);
  assert.equal(events.built, 1);
  assert.equal(events.cacheHits, 0);
  assert.deepEqual(events.added, [region.key]);
  assert.equal(events.regions, 1);
  assert.equal(store.mixelCount, region.mixelCount);
  assert.equal(store.volumePL, region.volumePL);
  assert.deepEqual(streamer.activeKeys(), [region.key]);
  assert.equal(streamer.roots.length, 1);
  const root = streamer.roots[0];
  assert.equal(root.level, GENERATION.REGION_LEVEL);
  assert.equal(root.kind, 'mixed');
  assert.equal(root.occupiedCount, region.volumePL);
  assert.equal(root.capacity, BigInt(S) ** 3n);
  assert.ok(events.aggregatedNodes > 0);

  const revision = store.revision;
  const rootBefore = streamer.roots[0];
  const stationary = streamer.step(focus);
  assert.equal(stationary.changed, false);
  assert.equal(stationary.built, 0);
  assert.equal(stationary.cacheHits, 0);
  assert.equal(stationary.aggregatedNodes, 0);
  assert.deepEqual(stationary.added, []);
  assert.deepEqual(stationary.removed, []);
  assert.equal(store.revision, revision, 'stationary step does not commit world data');
  assert.equal(store.volumePL, region.volumePL);
  assert.equal(streamer.roots[0], rootBefore, 'stationary step keeps cached hierarchy root');

  // Exact queries agree with the generator inside the resident region.
  for (let lz = 0; lz < S; lz += 7) {
    for (let lx = 0; lx < S; lx += 5) {
      const wx = region.origin.x + lx, wz = region.origin.z + lz;
      const col = generator.columnAt(wx, wz);
      const ys = [
        Math.min(region.bounds.max.y - 1, col.topY - 1),
        Math.max(region.bounds.min.y, col.topY - 1 - col.layerDepth),
        region.origin.y,
        region.bounds.max.y - 1
      ];
      for (const wy of ys) {
        const expected = generator.materialAt(wx, wy, wz);
        const found = store.mixelAt(wx, wy, wz);
        assert.equal(found ? found.material : MATERIAL_AIR, expected,
          `store query ${wx},${wy},${wz}`);
      }
    }
  }
  const outside = store.mixelAt(region.origin.x + S + 2, region.origin.y + 2, region.origin.z + 2);
  assert.equal(outside, null, 'nonresident occupancy is not guessed');

  // Move one region away: home retires into the cache, neighbor commits.
  const neighborFocus = {
    x: focus.x + S,
    y: focus.y,
    z: focus.z
  };
  const moved = streamer.step(neighborFocus);
  assert.equal(moved.changed, true);
  assert.equal(moved.built, 1);
  assert.equal(moved.removed.length, 1);
  assert.equal(moved.removed[0], region.key);
  assert.equal(moved.added.length, 1);
  assert.equal(streamer.activeKeys().length, 1);
  assert.notEqual(streamer.activeKeys()[0], region.key);

  // Move back: the cached region restores without regeneration.
  const buildsBefore = streamer.builds;
  const restored = streamer.step(focus);
  assert.equal(restored.changed, true);
  assert.equal(restored.built, 0, 'cached region needs no generation');
  assert.equal(restored.cacheHits, 1);
  assert.deepEqual(restored.added, [region.key]);
  assert.equal(streamer.builds, buildsBefore);
  assert.equal(store.volumePL, region.volumePL);
  assert.equal(store.mixelCount, region.mixelCount);
  assert.equal(streamer.roots.length, 1);
  assert.equal(streamer.roots[0].occupiedCount, region.volumePL);
  streamer.dispose();
});

test('terrain generator and streamer validate inputs', () => {
  const generator = new TerrainGenerator();
  assert.throws(() => new TerrainGenerator({regionLevel: 0}), RangeError);
  assert.throws(() => generator.columnAt(0.5, 0), TypeError);
  assert.throws(() => generator.materialAt(0, 0.5, 0), TypeError);
  assert.throws(() => generator.generateRegion(0.5, 0, 0), TypeError);
  const store = new WorldStore();
  assert.throws(() => new RegionStreamer({store: null, generator}), TypeError);
  assert.throws(() => new RegionStreamer({store, generator: null}), TypeError);
  assert.throws(() => new RegionStreamer({store, generator, window: 0}), RangeError);
  assert.throws(() => new RegionStreamer({store, generator, budget: 0}), RangeError);
  assert.throws(() => new RegionStreamer({store, generator, leafLevel: -1}), RangeError);
  assert.throws(() => new RegionStreamer({store, generator, leafLevel: 99}), RangeError);
  const streamer = new RegionStreamer({store, generator, window: 1, budget: 1});
  assert.throws(() => streamer.step(null), TypeError);
  assert.throws(() => streamer.step({x: NaN, y: 0, z: 0}), RangeError);
  streamer.dispose();
  streamer.dispose();
  assert.throws(() => streamer.step({x: 0, y: 0, z: 0}), Error);
});
