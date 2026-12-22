import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {World} from '../../src/engine/core/world.js';
import {ElevationField} from '../../src/engine/core/elevation-field.js';
import {TerrainSource} from '../../src/engine/core/terrain-source.js';
import {WIDTH, CHUNK, tileHash} from '../../src/engine/core/planck.js';
import {Water as LegacyWater, elevation} from '../../src/engine/space/sandbox.js';
import {WaterVolume} from '../../src/engine/water/water-volume.js';
import {WetPlanckPublisher} from '../../src/engine/water/wet-plancks.js';
import {TerrainView} from '../../src/engine/view/terrain-view.js';
import {OverlayView} from '../../src/engine/view/overlay-view.js';
import {WaterView} from '../../src/engine/view/water-view.js';
import {HAZE, RANGE} from '../../src/engine/view/scene-rig.js';

class FakeWorker {
  constructor() { this.posted = []; this.onmessage = null; this.onerror = null; }
  postMessage(data) { this.posted.push(data); }
}

// Tile (65, 140) is deep ocean: every column in it lies about 108-110 Plancks
// below sea level, so the passive 1-Planck column surface fills the full tile.
const LOW_I = 65, LOW_K = 140;

function lowTile(source) {
  const tile = source.buildTile(LOW_I, LOW_K);
  assert.ok(Math.max(...tile.heights) < -50, 'test tile is below sea level');
  assert.ok(Math.min(...tile.heights) > -120, 'test tile has a deep ocean bed');
  return tile;
}

test('WaterVolume matches the legacy passive ocean on every sampled column of a low tile', () => {
  const world = new World();
  const source = new TerrainSource({world});
  const tile = lowTile(source);
  source.install(tile);

  const volume = new WaterVolume({world});
  const legacy = new LegacyWater((x, z) => elevation(x, z), new FakeWorker());
  assert.equal(legacy.changes.size, 0);
  assert.equal(volume.changes.size, 0);

  let wetSamples = 0, drySamples = 0;
  for (let lz = 2; lz < CHUNK; lz += 7) for (let lx = 3; lx < WIDTH; lx += 13) {
    const x = tile.x + lx, z = tile.z + lz;
    const bed = tile.heights[lx + WIDTH * lz];
    assert.equal(volume.floor(x, z), bed, 'World solid floor equals the terrain height');
    assert.equal(legacy.floor(x, z), elevation(x, z));
    assert.equal(volume.surface(x, z), 0);
    assert.equal(legacy.baseline(x, -1, z), 1);
    assert.equal(legacy.baseline(x, 0, z), 0);
    for (let y = bed - 2; y <= 2; y++) {
      const expected = legacy.occupied(x, y, z);
      assert.equal(volume.occupied(x, y, z), expected, `occupied ${x},${y},${z}`);
      assert.equal(volume.amount(x, y, z), legacy.amount(x, y, z), `amount ${x},${y},${z}`);
      if (expected) wetSamples++; else drySamples++;
    }
  }
  assert.ok(wetSamples > 1000 && drySamples > 50, 'samples cover wet ocean and dry bed/air');
});

test('WetPlanckPublisher reproduces the legacy ocean in the shared World for a low tile', () => {
  const world = new World();
  const earth = world.materials.get('earth');
  const water = world.materials.get('water');
  const source = new TerrainSource({world});
  const tile = lowTile(source);
  source.install(tile);
  const terrainMixels = world.mixelCount;
  const terrainChunks = world.chunkCount;

  const volume = new WaterVolume({world});
  const legacy = new LegacyWater((x, z) => elevation(x, z), new FakeWorker());
  const publisher = new WetPlanckPublisher({world, volume});
  const mixels = publisher.publish(tile);
  assert.ok(mixels.length > 0);
  assert.equal(publisher.mixelCount, mixels.length);
  assert.equal(world.mixelCount, terrainMixels + mixels.length);
  assert.ok(mixels.length >= 2, 'full and surface layers pack into greedy Mixels');
  assert.equal(volume.dirty.has(tileHash(tile.i, tile.k)), true);

  let wetSamples = 0, drySamples = 0;
  for (let lz = 2; lz < CHUNK; lz += 7) for (let lx = 3; lx < WIDTH; lx += 13) {
    const x = tile.x + lx, z = tile.z + lz;
    const bed = tile.heights[lx + WIDTH * lz];
    for (let y = bed - 2; y <= 2; y++) {
      const legacyWet = legacy.occupied(x, y, z);
      assert.equal(volume.occupied(x, y, z), legacyWet);
      if (y < bed) {
        assert.equal(world.materialAt(x, y, z), earth, `solid bed ${x},${y},${z}`);
      } else if (legacyWet) {
        assert.equal(world.occupiedAt(x, y, z), true, `water occupancy ${x},${y},${z}`);
        assert.equal(world.materialAt(x, y, z), water, `water material ${x},${y},${z}`);
        assert.equal(world.occupantAt(x, y, z), water);
        wetSamples++;
      } else {
        assert.equal(world.occupiedAt(x, y, z), false, `air ${x},${y},${z}`);
        assert.equal(world.materialAt(x, y, z), null);
        drySamples++;
      }
    }
    assert.equal(world.topSolidAt(x, z), bed - 1, 'solid ground is the bed, not the water top');
    assert.equal(world.topOccupiedAt(x, z), -1, 'water top is one Planck below sea level');
  }
  assert.ok(wetSamples > 1000 && drySamples > 50);

  // The whole tile top layer is water at sea level, above the bed.
  for (const [lx, lz] of [[0, 0], [WIDTH - 1, 0], [0, CHUNK - 1], [WIDTH - 1, CHUNK - 1], [64, 32]]) {
    const x = tile.x + lx, z = tile.z + lz;
    assert.equal(world.materialAt(x, -1, z), water);
    assert.equal(world.materialAt(x, 0, z), null);
    assert.equal(world.materialAt(x, tile.heights[lx + WIDTH * lz] - 1, z), earth);
  }

  volume.dirty.clear();
  assert.equal(publisher.remove(tile), true);
  assert.equal(world.mixelCount, terrainMixels);
  assert.equal(world.topOccupiedAt(tile.x + 64, tile.z + 32), tile.heights[64 + WIDTH * 32] - 1);
  assert.equal(world.materialAt(tile.x + 64, -1, tile.z + 32), null);
  assert.equal(volume.dirty.has(tileHash(tile.i, tile.k)), true);
  assert.ok(terrainChunks > 0);
});

test('WaterView draws the passive volume on the shared terrain batch and refreshes on its dirty hash', () => {
  const world = new World();
  const scene = new T.Scene();
  scene.fog = new T.Fog(0xc4e2ed, HAZE, RANGE);
  const overlay = new OverlayView({scene, field: new ElevationField()});
  const source = new TerrainSource({world});
  const tile = lowTile(source);
  source.install(tile);
  const terrain = new TerrainView({scene, world, overlay});
  const batch = terrain.install(tile);
  const volume = new WaterVolume({world});
  const publisher = new WetPlanckPublisher({world, volume});
  const view = new WaterView({terrain, water: volume});

  assert.equal(volume.dirty.size, 0);
  assert.equal(view.refresh(), 0, 'nothing dirty before publication');
  publisher.publish(tile);
  assert.equal(volume.dirty.has(tileHash(tile.i, tile.k)), true);
  assert.equal(view.refresh(), 1, 'dirty tile reattaches its water surface');
  assert.ok(batch.surface, 'passive volume attaches to the terrain batch');
  assert.equal(batch.mesh.children.includes(batch.surface), true);
  const position = batch.surface.geometry.getAttribute('position');
  const normal = batch.surface.geometry.getAttribute('normal');
  assert.ok(position.count > 0);
  let maxY = -Infinity, topFaces = 0;
  for (let i = 0; i < position.count; i++) {
    maxY = Math.max(maxY, position.getY(i));
    if (normal.getY(i) > 0.9) topFaces++;
  }
  assert.ok(maxY <= 1e-5, 'water top is at sea level 0 m');
  assert.ok(topFaces > 0, 'top faces are drawn');
  assert.equal(batch.surface.geometry.index.count % 3, 0);

  assert.equal(view.remove(tileHash(tile.i, tile.k)), true);
  assert.equal(batch.surface, null);
  assert.equal(batch.mesh.children.length, 0);
});
