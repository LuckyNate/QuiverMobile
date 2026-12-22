import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../../src/engine/core/world.js';
import {ElevationField} from '../../src/engine/core/elevation-field.js';
import {TerrainChunkBuilder, lodChunks, LOD_REACH, LOD_SPLIT} from '../../src/engine/core/lod-terrain.js';
import {LodTerrainStreamer} from '../../src/engine/core/lod-streamer.js';
import {chunkOccupied} from '../../src/engine/core/octree.js';
import {CHUNK, LIMIT, PERIOD, LODS, lodEdge, lodChunkId, wrap} from '../../src/engine/core/planck.js';

/** Chebyshev distance from a point to a wrapped chunk footprint, Plancks. */
function squareDistance(px, pz, x0, z0, edge) {
  const mx = Math.round(((x0 + edge / 2) - px) / PERIOD) * PERIOD;
  const mz = Math.round(((z0 + edge / 2) - pz) / PERIOD) * PERIOD;
  const dx = Math.max(0, Math.abs(px + mx - (x0 + edge / 2)) - edge / 2);
  const dz = Math.max(0, Math.abs(pz + mz - (z0 + edge / 2)) - edge / 2);
  return Math.max(dx, dz);
}

test('the LOD court is a square partition at 1, 2, 4 and 8 cm around the player', () => {
  for (const [px, pz] of [[0, 0], [51200, 51200], [102100, 102100], [PERIOD - 1, 3]]) {
    const leaves = lodChunks(px, pz);
    const counts = [0, 0, 0, 0];
    for (const leaf of leaves) {
      counts[leaf.lod]++;
      assert.equal(leaf.cell, LODS[leaf.lod]);
      assert.equal(leaf.edge, lodEdge(leaf.lod));
      assert.equal(leaf.edge, CHUNK * leaf.cell);
      assert.equal(leaf.id, lodChunkId(leaf.lod, leaf.cx, leaf.cz));
      assert.ok(squareDistance(px, pz, leaf.x, leaf.z, leaf.edge) < LOD_REACH + 1e-9, 'leaf is inside the court reach');
    }
    assert.equal(new Set(leaves.map(l => l.id)).size, leaves.length, 'no duplicate leaves');
    // The 1 cm level is always the 4 chunks of the 2 cm chunk holding the player.
    assert.equal(counts[0], 4);
    assert.ok(counts[1] > 0 && counts[2] > 0 && counts[3] > 0, '2, 4 and 8 cm rings are present');
    const at = leaves.filter(l => l.lod === 0);
    for (const leaf of at) assert.ok(squareDistance(px, pz, leaf.x, leaf.z, leaf.edge) < lodEdge(1), '1 cm chunk is within the 2 cm chunk of the player');
    const a = leaves[0];
    const inside = leaves.filter(l => {
      if (l === a) return false;
      const sx = Math.round(((a.x + a.edge / 2) - (l.x + l.edge / 2)) / PERIOD) * PERIOD;
      const sz = Math.round(((a.z + a.edge / 2) - (l.z + l.edge / 2)) / PERIOD) * PERIOD;
      return a.x < l.x + sx + l.edge && l.x + sx < a.x + a.edge && a.z < l.z + sz + l.edge && l.z + sz < a.z + a.edge;
    });
    assert.equal(inside.length, 0, 'leaves do not overlap');
    // Area of the leaves equals the area of the square court of 8 cm chunks.
    const topEdge = lodEdge(3);
    assert.equal(leaves.reduce((n, l) => n + l.edge * l.edge, 0) % (topEdge * topEdge), 0, 'leaves tile whole 8 cm chunks');
    // Every 8 cm chunk overlapping the court is covered: sample points.
    for (const [sx, sz] of [[px, pz], [px + 300, pz], [px - 500, pz - 500], [px + 700, pz + 200]]) {
      const wx = wrap(sx, PERIOD), wz = wrap(sz, PERIOD);
      const hits = leaves.filter(l => {
        const dx = wrap(wx - l.x, PERIOD), dz = wrap(wz - l.z, PERIOD);
        return dx < l.edge && dz < l.edge;
      });
      assert.equal(hits.length, 1, 'every point is covered by exactly one leaf');
    }
  }
  assert.deepEqual([...LOD_SPLIT], [0, 0, 128, 320]);
  assert.throws(() => lodChunks(NaN, 0), TypeError);
  assert.throws(() => lodChunks(0, 0, 0), RangeError);
});

test('LOD terrain chunks build aligned Mixels and matching octree roots at every level', () => {
  const field = new ElevationField();
  const world = new World();
  const earth = world.materials.get('earth');
  const builder = new TerrainChunkBuilder({field, material: earth});
  for (const lod of [0, 1, 2, 3]) {
    const cell = LODS[lod], edge = CHUNK * cell;
    const chunk = builder.buildChunk(0, 0, lod);
    assert.equal(chunk.lod, lod);
    assert.equal(chunk.cell, cell);
    assert.equal(chunk.edge, edge);
    assert.equal(chunk.key, lodChunkId(lod, 0, 0));
    assert.equal(chunk.layers[0].cy, -LIMIT / edge);
    assert.equal(chunk.base, -LIMIT);
    assert.ok(chunk.layers[0].root, 'bottom support layer is full');
    assert.equal(chunk.layers[0].mixels.length, 1);
    assert.equal(chunk.layers[0].mixels[0].volume, edge ** 3);

    // Check the prebuilt root against flattened cells at sampled corners.
    let volume = 0;
    for (const layer of chunk.layers) {
      const base = layer.cy * edge;
      let layerVolume = 0;
      for (const m of layer.mixels) {
        assert.equal(m.occupant, earth);
        assert.ok(m.x % cell === 0 && m.y % cell === 0 && m.z % cell === 0, 'Mixel origin on the cell grid');
        assert.ok(m.w % cell === 0 && m.h % cell === 0 && m.l % cell === 0, 'Mixel extents on the cell grid');
        assert.ok(m.y >= base && m.maxY <= base + edge, 'Mixel stays inside its layer');
        assert.ok(m.x >= chunk.x && m.maxX <= chunk.x + edge && m.z >= chunk.z && m.maxZ <= chunk.z + edge);
        layerVolume += m.volume / cell ** 3;
      }
      let solidCells = 0;
      for (let col = 0; col < CHUNK * CHUNK; col++) {
        const h = Math.max(0, Math.min(CHUNK, chunk.heights[col] / cell - layer.cy * CHUNK));
        solidCells += h;
      }
      assert.equal(layerVolume, solidCells, `layer ${layer.cy} Mixels cover every solid cell once`);
      volume += layerVolume;
      if (typeof layer.root !== 'boolean') {
        for (const [lx, ly, lz] of [[0, 0, 0], [CHUNK - 1, CHUNK - 1, CHUNK - 1], [13, 31, 47], [40, 5, 9], [63, 0, 0]]) {
          const h = chunk.heights[lx + CHUNK * lz];
          const solid = base + ly * cell < h;
          assert.equal(chunkOccupied(layer.root, lx, ly, lz), solid, `root at lod ${lod} ${lx},${ly},${lz}`);
        }
      }
    }
    assert.equal(chunk.mixels.length, chunk.layers.reduce((n, l) => n + l.mixels.length, 0));
    assert.equal(new Set(chunk.mixels).size, chunk.mixels.length, 'Mixel records are distinct');
    assert.ok(volume > 0);
  }
  // Indices wrap on the period and invalid inputs are rejected.
  const builder2 = new TerrainChunkBuilder({field, material: earth});
  assert.equal(builder2.buildChunk(1600, -1, 0).key, lodChunkId(0, 0, 1599));
  assert.throws(() => builder2.buildChunk(0.5, 0), TypeError);
  assert.throws(() => builder2.buildChunk(0, 0, 4), RangeError);
  assert.throws(() => new TerrainChunkBuilder({field: null}), TypeError);
  assert.throws(() => new TerrainChunkBuilder({field, material: null}), TypeError);
});

test('LodTerrainStreamer loads the court, retires old chunks and answers from the shared World', () => {
  const world = new World();
  const field = new ElevationField();
  const streamer = new LodTerrainStreamer({world, field, budget: 8});
  assert.equal(streamer.pendingCount, 0);
  assert.equal(streamer.update(51200, 51200), true);
  assert.ok(streamer.pendingCount > 0);
  let guard = 0, adds = streamer.changes.filter(c => c.type === 'add').length;
  while (streamer.pendingCount && guard++ < 100) {
    streamer.update(51200, 51200);
    adds += streamer.changes.filter(c => c.type === 'add').length;
  }
  const leaves = lodChunks(51200, 51200);
  assert.equal(streamer.chunks.size, leaves.length);
  assert.equal(adds, leaves.length, 'every leaf is built and added once');
  assert.equal(streamer.changes.some(c => c.type === 'remove'), false);
  const mixels = [...streamer.chunks.values()].reduce((n, c) => n + c.mixels.length, 0);
  assert.equal(world.mixelCount, mixels, 'every built terrain Mixel is stored');
  for (const leaf of leaves) {
    const record = streamer.chunkAt(leaf.x + leaf.edge / 2, leaf.z + leaf.edge / 2);
    assert.ok(record);
    assert.equal(record.lod, leaf.lod, 'chunkAt returns the finest loaded chunk');
  }
  // A ray from above hits the LOD 0 surface below.
  const h = field.height(51200 + 17, 51200 + 9);
  const hit = world.raycast({x: 51200 + 17.5, y: h + 900, z: 51200 + 9.5}, {x: 0, y: -1, z: 0}, {reach: 2000});
  assert.ok(hit);
  assert.equal(hit.material, world.materials.get('earth'));
  assert.equal(hit.y, streamer.chunkAt(51200 + 17, 51200 + 9).heights[17 + CHUNK * 9] - 1);

  // Move to the far side of the world: old chunks retire, new ones install.
  const px2 = 10200, pz2 = 20400;
  streamer.update(px2, pz2);
  let added = streamer.changes.filter(c => c.type === 'add').length;
  let removed = streamer.changes.filter(c => c.type === 'remove').length;
  assert.ok(added > 0);
  while (streamer.pendingCount && guard++ < 400) {
    streamer.update(px2, pz2);
    added += streamer.changes.filter(c => c.type === 'add').length;
    removed += streamer.changes.filter(c => c.type === 'remove').length;
  }
  assert.ok(removed > 0, 'old chunks are retired once covered');
  assert.equal(removed, leaves.length, 'every old chunk retires');
  assert.equal(streamer.chunks.size, lodChunks(px2, pz2).length);
  assert.equal(streamer.chunkAt(51200, 51200), null);
  assert.equal(world.topSolidAt(51200, 51200), null, 'retired terrain is gone from the World');
  assert.ok(world.topSolidAt(px2 + 5, pz2 + 5) !== null, 'new terrain is installed');
  assert.equal(world.mixelCount, [...streamer.chunks.values()].reduce((n, c) => n + c.mixels.length, 0));

  // Invalid updates and constructors are rejected.
  assert.throws(() => streamer.update(NaN, 0), TypeError);
  assert.throws(() => new LodTerrainStreamer({}), TypeError);
  assert.throws(() => new LodTerrainStreamer({world, reach: 0}), RangeError);
  assert.throws(() => new LodTerrainStreamer({world, budget: 0}), RangeError);
  assert.throws(() => new LodTerrainStreamer({world, materialId: 'unknown'}), /not registered/);
  streamer.clear();
  assert.equal(world.mixelCount, 0);
  assert.equal(streamer.chunks.size, 0);
});
