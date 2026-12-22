import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {World} from '../../src/engine/core/world.js';
import {ElevationField} from '../../src/engine/core/elevation-field.js';
import {TerrainChunkBuilder} from '../../src/engine/core/lod-terrain.js';
import {CHUNK, LIMIT, PER_METER, lodChunkId} from '../../src/engine/core/planck.js';
import {Water as LegacyWater, elevation, elevation as legacyElevation} from '../../src/engine/space/sandbox.js';
import {WaterVolume} from '../../src/engine/water/water-volume.js';
import {WetChunkPublisher, wetCellRange} from '../../src/engine/water/wet-chunks.js';
import {TerrainView} from '../../src/engine/view/terrain-view.js';
import {OverlayView} from '../../src/engine/view/overlay-view.js';
import {WaterView} from '../../src/engine/view/water-view.js';
import {HAZE, RANGE} from '../../src/engine/view/scene-rig.js';

class FakeWorker {
  constructor() { this.posted = []; this.onmessage = null; this.onerror = null; }
  postMessage(data) { this.posted.push(data); }
}

// Deep ocean world point: the terrain bed is about 11 m below sea level.
const LOW_X = 838.4, LOW_Z = 899.2;
const LOW_PX = Math.floor(LOW_X * PER_METER), LOW_PZ = Math.floor(LOW_Z * PER_METER);

function lowChunk(builder, lod = 0) {
  const edge = CHUNK * [1, 2, 4, 8][lod];
  const cx = Math.floor(LOW_PX / edge), cz = Math.floor(LOW_PZ / edge);
  const chunk = builder.buildChunk(cx, cz, lod);
  assert.ok(Math.max(...chunk.heights) < -500, 'test chunk bed is below sea level');
  assert.ok(Math.min(...chunk.heights) > -1300, 'test chunk has a deep ocean bed');
  return chunk;
}

function installChunk(world, chunk) {
  return world.install({
    chunks: chunk.layers.map(l => ({cx: chunk.cx, cy: l.cy, cz: chunk.cz, lod: chunk.lod, root: l.root})),
    mixels: chunk.mixels
  });
}

test('WaterVolume matches the legacy passive ocean on every sampled column of a low chunk', () => {
  const world = new World();
  const field = new ElevationField();
  const builder = new TerrainChunkBuilder({field, material: world.materials.get('earth')});
  const chunk = lowChunk(builder, 0);
  installChunk(world, chunk);

  const volume = new WaterVolume({world});
  const legacy = new LegacyWater((x, z) => elevation(x, z), new FakeWorker());
  assert.equal(legacy.changes.size, 0);
  assert.equal(volume.changes.size, 0);

  let wetSamples = 0, drySamples = 0;
  for (let lz = 3; lz < CHUNK; lz += 9) for (let lx = 4; lx < CHUNK; lx += 11) {
    const x = chunk.x + lx, z = chunk.z + lz;
    const bed = chunk.heights[lx + CHUNK * lz];
    assert.equal(volume.floor(x, z), bed, 'World solid floor equals the terrain height');
    assert.equal(volume.surface(x, z), 0);
    assert.equal(legacy.baseline(Math.floor(x / 10), -1, Math.floor(z / 10)), 1);
    assert.equal(legacy.baseline(Math.floor(x / 10), 0, Math.floor(z / 10)), 0);
    for (const y of [bed - 2, bed - 1, -500, -1, 0, 5]) {
      const expected = y >= bed && y < 0;
      assert.equal(volume.occupied(x, y, z), expected, `occupied ${x},${y},${z}`);
      assert.equal(volume.amount(x, y, z), Number(expected), `amount ${x},${y},${z}`);
      const legacyWet = y < 0 && legacyElevation(Math.floor(x / 10), Math.floor(z / 10)) * 10 <= y;
      if (y !== bed - 2 && y !== bed - 1 && y !== -1)
        assert.equal(expected, legacyWet, `legacy baseline agrees at ${x},${y},${z}`);
      if (expected) wetSamples++; else drySamples++;
    }
  }
  assert.ok(wetSamples > 80 && drySamples > 100, 'samples cover wet ocean and dry bed/air');
});

test('WetChunkPublisher reproduces the ocean in the shared World for a low chunk at every LOD', () => {
  for (const lod of [0, 2, 3]) {
    const world = new World();
    const field = new ElevationField();
    const earth = world.materials.get('earth');
    const water = world.materials.get('water');
    const builder = new TerrainChunkBuilder({field, material: earth});
    const chunk = lowChunk(builder, lod);
    installChunk(world, chunk);
    const terrainMixels = world.mixelCount;
    const terrainChunks = world.chunkCount;
    const cell = chunk.cell;

    const volume = new WaterVolume({world});
    const publisher = new WetChunkPublisher({world, volume});
    const mixels = publisher.publish(chunk);
    assert.ok(mixels.length > 0);
    assert.equal(publisher.mixelCount, mixels.length);
    assert.equal(world.mixelCount, terrainMixels + mixels.length);
    assert.ok(mixels.length >= 2, 'full and surface layers pack into greedy Mixels');
    assert.equal(volume.dirty.has(chunk.key), true);
    for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]])
      assert.equal(volume.dirty.has(lodChunkId(lod, chunk.cx + dx, chunk.cz + dz)), true, `neighbour ${dx},${dz} dirty`);

    let wetSamples = 0, drySamples = 0;
    for (let lz = 3; lz < CHUNK; lz += 9) for (let lx = 4; lx < CHUNK; lx += 11) {
      const x = chunk.x + lx * cell, z = chunk.z + lz * cell;
      const bed = chunk.heights[lx + CHUNK * lz];
      for (const y of [bed - cell - 1, bed - 1, bed, -cell, -1, 0, cell]) {
        if (y < -LIMIT || y >= LIMIT) continue;
        const wet = y >= Math.ceil(bed / cell) * cell && y < 0;
        if (y < bed) {
          assert.equal(world.materialAt(x, y, z), earth, `solid bed ${x},${y},${z}`);
          assert.equal(world.occupiedAt(x, y, z), true);
        } else if (wet) {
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
      const range = wetCellRange(bed, 0, cell);
      assert.ok(range && range.lo >= bed && range.hi === 0, 'wet cells cover [cell-aligned bed, 0)');
    }
    assert.ok(wetSamples > 20 && drySamples > 20);

    // Full ocean water layer at sea level, above the bed.
    const x = chunk.x, z = chunk.z;
    assert.equal(world.materialAt(x, -1, z), water);
    assert.equal(world.materialAt(x, 0, z), null);
    assert.equal(world.materialAt(x, chunk.heights[0] - 1, z), earth);

    volume.dirty.clear();
    assert.equal(publisher.remove(chunk), true);
    assert.equal(world.mixelCount, terrainMixels);
    assert.equal(world.topOccupiedAt(x + cell, z + cell), chunk.heights[1 + CHUNK] - 1);
    assert.equal(world.materialAt(x + cell, -1, z + cell), null);
    assert.equal(volume.dirty.has(chunk.key), true);
    assert.ok(terrainChunks > 0);
  }
});

test('WaterView draws chunk water on the terrain batch and refreshes on the dirty chunk id', () => {
  const world = new World();
  const scene = new T.Scene();
  scene.fog = new T.Fog(0xc4e2ed, HAZE, RANGE);
  const overlay = new OverlayView({scene, field: new ElevationField()});
  const builder = new TerrainChunkBuilder({field: new ElevationField(), material: world.materials.get('earth')});
  const chunk = lowChunk(builder, 0);
  installChunk(world, chunk);
  const terrain = new TerrainView({scene, world, overlay});
  const batch = terrain.install(chunk);
  assert.ok(batch);
  assert.equal(terrain.batch(chunk.key), batch);
  const volume = new WaterVolume({world});
  const publisher = new WetChunkPublisher({world, volume});
  const view = new WaterView({terrain, water: volume});

  assert.equal(volume.dirty.size, 0);
  assert.equal(view.refresh(), 0, 'nothing dirty before publication');
  publisher.publish(chunk);
  assert.equal(volume.dirty.has(chunk.key), true);
  assert.equal(view.refresh(), 1, 'dirty chunk reattaches its water surface');
  assert.ok(batch.surface, 'water attaches to the terrain batch');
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
  // Only top faces: a full 1 cm chunk of ocean below sea level has no side walls.
  assert.equal(topFaces, position.count, 'no inner faces or walls at the streaming edge');
  assert.equal(normal.count, position.count);

  assert.equal(view.remove(chunk.key), true);
  assert.equal(batch.surface, null);
  assert.equal(batch.mesh.children.length, 0);
});
