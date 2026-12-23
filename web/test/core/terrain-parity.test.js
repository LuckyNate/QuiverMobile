import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../../src/engine/core/world.js';
import {ElevationField} from '../../src/engine/core/elevation-field.js';
import {TerrainChunkBuilder, chunkCells, ringCells, CELLS, CLEAR_RADIUS, LOAD_RADIUS, LOAD_MARGIN} from '../../src/engine/core/terrain-chunk.js';
import {TerrainChunkGpu} from '../../src/engine/core/terrain-chunk-gpu.js';
import {TerrainStreamer} from '../../src/engine/core/terrain-streamer.js';
import {CHUNK, CHUNK_SIDE, LIMIT, PERIOD, PER_METER, wrap} from '../../src/engine/core/planck.js';
import {EARTH as LEGACY_EARTH, PER_METER as LEGACY_PER_METER, CHUNK as LEGACY_CHUNK} from '../../src/engine/space/mixel.js';
import {elevation as legacyElevation, SIDE as LEGACY_SIDE} from '../../src/engine/space/sandbox.js';

// Parity gate against the shipped 10 cm sandbox. The core Planck is also
// 10 cm, so the new field samples the same world at the same Planck
// coordinates: one legacy Planck is one new Planck. Full-resolution 10 m
// terrain chunks (100 PL, 10 cm columns) are checked against that field for
// exact height, greedy Mixel coverage, full support down to -LIMIT and the
// shared earth material. The load circle is 10 m around the player, with a
// 5 m clear circle.

const SCALE = PER_METER / LEGACY_PER_METER;

test('ElevationField matches the legacy elevation over the same world points', () => {
  assert.equal(SCALE, 1);
  const field = new ElevationField();
  let maxDiff = 0, samples = 0;
  const legacyPeriod = LEGACY_SIDE * LEGACY_CHUNK;
  for (let z = 0; z < legacyPeriod; z += 449) for (let x = 0; x < legacyPeriod; x += 557) {
    const expected = legacyElevation(x, z) * SCALE;
    const diff = Math.abs(field.height(x * SCALE, z * SCALE) - expected);
    if (diff > maxDiff) maxDiff = diff;
    assert.ok(diff <= 6, `elevation at (${x}, ${z})`);
    samples++;
  }
  assert.equal(maxDiff, 0, 'new and legacy elevation agree exactly over the whole period');
  assert.equal(field.height(-1, -1), field.height(PERIOD - 1, PERIOD - 1), 'the field is periodic over 1000 m');
  assert.ok(samples > 300);
});

test('the load circle keeps a full-resolution 10 m chunk under every point of the clear circle', () => {
  assert.equal(CHUNK, 100);
  assert.equal(CELLS, CHUNK);
  const reach = (LOAD_RADIUS + LOAD_MARGIN) * PER_METER;
  assert.ok(LOAD_RADIUS - LOAD_MARGIN > CLEAR_RADIUS, 'the clear circle stays inside the mist and the loaded terrain');
  for (const [px, pz] of [[51000, 51000], [0, 0], [PERIOD - 1, 3], [CHUNK, CHUNK - 1]]) {
    const cells = chunkCells(px, pz);
    assert.equal(new Set(cells.map(c => c.id)).size, cells.length, 'unique chunk ids');
    const qx = Math.floor(px / CHUNK), qz = Math.floor(pz / CHUNK);
    const wanted = new Set();
    for (let dz = -5; dz <= 5; dz++) for (let dx = -5; dx <= 5; dx++) {
      const ix = qx + dx, iz = qz + dz;
      const x = ix * CHUNK, z = iz * CHUNK;
      const ddx = Math.max(x - px, 0, px - (x + CHUNK));
      const ddz = Math.max(z - pz, 0, pz - (z + CHUNK));
      if (Math.hypot(ddx, ddz) <= reach)
        wanted.add(wrap(ix, CHUNK_SIDE) + CHUNK_SIDE * wrap(iz, CHUNK_SIDE));
    }
    assert.deepEqual(new Set(cells.map(c => c.id)), wanted, 'every chunk that touches the load circle is wanted');
    assert.ok(cells.length >= 4, 'the load circle holds the player chunk and its neighbours');
    for (const c of cells) {
      assert.equal(c.edge, CHUNK);
      assert.equal(c.x, c.cx * CHUNK);
      assert.equal(c.z, c.cz * CHUNK);
      assert.ok(c.distance >= 0 && c.distance <= reach);
    }
    // Nearest-first order; the player's own chunk is always at distance 0.
    const own = cells.find(c => c.cx === wrap(qx, CHUNK_SIDE) && c.cz === wrap(qz, CHUNK_SIDE));
    assert.ok(own);
    assert.equal(own.distance, 0);
    for (let i = 1; i < cells.length; i++) assert.ok(cells[i].distance >= cells[i - 1].distance);

    // Every point of the clear circle sits inside a loaded chunk.
    const loaded = new Set(cells.map(c => c.cx + CHUNK_SIDE * c.cz));
    const clear = CLEAR_RADIUS * PER_METER;
    for (let a = 0; a < 32; a++) for (const r of [0, clear * .5, clear]) {
      const sx = px + Math.cos(a * Math.PI / 16) * r;
      const sz = pz + Math.sin(a * Math.PI / 16) * r;
      const cx = wrap(Math.floor(sx / CHUNK), CHUNK_SIDE), cz = wrap(Math.floor(sz / CHUNK), CHUNK_SIDE);
      assert.ok(loaded.has(cx + CHUNK_SIDE * cz), `clear circle point ${a} is loaded`);
    }

    // The prefetch ring sits outside the load circle, nearest first.
    const ring = ringCells(px, pz);
    assert.ok(ring.length > 0, 'prefetch ring exists');
    const loadedIds = new Set(cells.map(c => c.id));
    assert.equal(ring.some(c => loadedIds.has(c.id)), false, 'ring does not overlap the load circle');
    for (let i = 1; i < ring.length; i++) assert.ok(ring[i].distance >= ring[i - 1].distance);
  }
  assert.throws(() => chunkCells(NaN, 0), TypeError);
  assert.throws(() => ringCells(0, NaN), TypeError);
});

test('full-resolution 10 m chunks match the field and greedy Mixels cover every solid Planck exactly once', () => {
  const field = new ElevationField();
  const world = new World();
  const earth = world.materials.get('earth');
  assert.equal(earth.color, LEGACY_EARTH.color);
  assert.equal(earth.roughness, LEGACY_EARTH.roughness);
  assert.equal(earth.metalness, LEGACY_EARTH.metalness);
  const builder = new TerrainChunkBuilder({field, material: earth});
  const chunk = builder.buildChunk(0, 0);

  assert.equal(chunk.heights.length, CHUNK * CHUNK);
  assert.equal(chunk.edge, CHUNK);
  assert.equal(chunk.layers[0].cy, -LIMIT / CHUNK, 'support starts at the world bottom');
  assert.equal(chunk.base, -LIMIT);
  assert.equal(chunk.layers[0].mixels.length, 1);
  assert.equal(chunk.layers[0].full, true);
  assert.equal(chunk.layers[0].mixels[0].volume, CHUNK ** 3);

  // Exact full-resolution heights at sampled columns (strides coprime to 100).
  let sampled = 0;
  for (let lz = 0; lz < CHUNK; lz += 7) for (let lx = 0; lx < CHUNK; lx += 9) {
    const col = lx + CHUNK * lz;
    assert.equal(chunk.heights[col], field.height(lx, lz), `height at ${lx},${lz}`);
    sampled++;
  }
  assert.ok(sampled > 80);
  assert.equal(new Set(chunk.heights).size > 8, true, 'full 10 cm heights, not coarse cells');

  // Greedy Mixel volume equals the exact solid volume of the chunk.
  let mixelVolume = 0;
  for (const m of chunk.mixels) {
    assert.equal(m.occupant, earth);
    assert.ok(Number.isInteger(m.x) && Number.isInteger(m.y) && Number.isInteger(m.z));
    assert.ok(m.w > 0 && m.h > 0 && m.l > 0);
    assert.ok(m.y >= -LIMIT && m.maxY <= LIMIT);
    mixelVolume += m.volume;
  }
  let solidVolume = 0;
  for (let col = 0; col < chunk.heights.length; col++) solidVolume += chunk.heights[col] + LIMIT;
  assert.equal(mixelVolume, solidVolume, 'greedy Mixels cover the solid volume exactly');
  assert.ok(chunk.mixels.length < 30000, `greedy Mixel count stays low: ${chunk.mixels.length}`);

  world.installTerrain(chunk);
  assert.equal(world.terrainChunkCount, 1);
  assert.equal(world.mixels.size, chunk.mixels.length);
  for (let lz = 0; lz < CHUNK; lz += 37) for (let lx = 0; lx < CHUNK; lx += 41) {
    const col = lx + CHUNK * lz, h = chunk.heights[col];
    assert.equal(world.occupiedAt(lx, h - 1, lz), true);
    assert.equal(world.materialAt(lx, h - 1, lz), earth, 'top solid Planck is earth');
    assert.equal(world.occupiedAt(lx, h, lz), false, 'air above the surface');
    assert.equal(world.materialAt(lx, h, lz), null);
    assert.equal(world.occupiedAt(lx, -LIMIT, lz), true, 'full support reaches the bottom');
    assert.equal(world.occupiedAt(lx, -LIMIT - 1, lz), false, 'below the world is empty');
    assert.equal(world.topSolidAt(lx, lz), h - 1, 'column top matches the height');
    const mixel = world.mixelAt(lx, h - 1, lz);
    assert.ok(mixel && mixel.occupant === earth, 'owning Mixel resolves from the World');
    assert.equal(mixel.contains({x: lx, y: h - 1, z: lz}), true);
  }
  world.removeTerrain(chunk);
  assert.equal(world.terrainChunkCount, 0);
  assert.equal(world.mixels.size, 0);
  assert.equal(world.occupiedAt(10, 900, 10), false);
});

test('two adjacent 10 m chunks meet with no gap and no overlap in the shared World', () => {
  const field = new ElevationField();
  const world = new World();
  const builder = new TerrainChunkBuilder({field, material: world.materials.get('earth')});
  const a = builder.buildChunk(5, 7), b = builder.buildChunk(6, 7);
  world.installTerrain(a);
  world.installTerrain(b);
  assert.equal(a.x + a.edge, b.x);
  const keys = new Set();
  for (const m of [...a.mixels, ...b.mixels]) {
    const k = `${m.x},${m.y},${m.z},${m.w},${m.h},${m.l}`;
    assert.equal(keys.has(k), false, 'no duplicate Mixel record');
    keys.add(k);
  }
  const volume = [...a.mixels, ...b.mixels].reduce((n, m) => n + m.volume, 0);
  let solid = 0;
  for (const c of [a, b]) for (const h of c.heights) solid += h + LIMIT;
  assert.equal(volume, solid, 'adjacent chunks cover disjoint solid volumes');
  // Border columns stay watertight.
  for (let y = -LIMIT; y < Math.min(a.high, b.high); y += 997) {
    assert.equal(world.occupiedAt(a.x + CHUNK - 1, y, a.z), y < a.heights[CHUNK - 1]);
    assert.equal(world.occupiedAt(b.x, y, b.z), y < b.heights[0]);
  }
  // Rays from above report the same surface Planck as the column height.
  for (const [x, z, c] of [[a.x + 37, a.z + 41, a], [b.x + 43, b.z + 59, b]]) {
    const h = c.heights[(x - c.x) + CHUNK * (z - c.z)];
    const hit = world.raycast({x: x + 0.5, y: h + 900.5, z: z + 0.5}, {x: 0, y: -1, z: 0}, {reach: 2000});
    assert.ok(hit, 'ray hits terrain');
    assert.equal(hit.material, world.materials.get('earth'));
    assert.deepEqual([hit.x, hit.y, hit.z], [x, h - 1, z]);
    assert.ok(hit.mixel.contains(hit));
  }
});

test('the GPU chunk builder returns null without WebGL2 and the streamer accepts a builder', () => {
  const field = new ElevationField();
  const world = new World();
  const earth = world.materials.get('earth');
  assert.equal(TerrainChunkGpu.create({field, material: earth}), null, 'Node has no WebGL2 canvas');
  assert.throws(() => TerrainChunkGpu.create({field, material: null}), TypeError);
  assert.throws(() => new TerrainStreamer({world, field, builder: {}}), TypeError);

  const cpu = new TerrainChunkBuilder({field, material: earth});
  let calls = 0;
  const builder = {buildChunk(cx, cz) { calls++; return cpu.buildChunk(cx, cz); }};
  const streamer = new TerrainStreamer({world, field, budget: 4, builder});
  for (let n = 0; n < 60 && (n === 0 || streamer.pendingCount); n++) streamer.update(51000, 51000);
  assert.ok(calls > 0, 'the streamer builds chunks through the injected builder');
  assert.equal(world.terrainChunkCount, streamer.chunks.size);
  assert.ok(streamer.chunkAt(51000, 51000));
  // Every injected chunk is a real full-resolution chunk from the shared field.
  for (const chunk of streamer.chunks.values()) {
    assert.equal(chunk.edge, CHUNK);
    assert.equal(chunk.heights.length, CELLS * CELLS);
    assert.ok(chunk.mixels.length > 0);
  }
});

test('TerrainStreamer reuses built chunks from its cache and drops the oldest first', () => {
  const field = new ElevationField();
  const world = new World();
  const earth = world.materials.get('earth');
  const cpu = new TerrainChunkBuilder({field, material: earth});
  let calls = 0;
  const builder = {
    buildChunk(cx, cz) {
      const record = cpu.buildChunk(cx, cz);
      record.gen = ++calls;
      return record;
    }
  };
  // Both points sit at the same offset inside a chunk, so both load circles
  // hold the same number of chunks.
  const A = {x: 51050, z: 51050};
  const B = {x: 50, z: 50};
  const cellsA = chunkCells(A.x, A.z), cellsB = chunkCells(B.x, B.z);
  assert.equal(cellsA.length, cellsB.length);
  const CACHE = 4;
  const streamer = new TerrainStreamer({
    world, field, budget: cellsA.length, builder, cacheLimit: CACHE
  });
  assert.throws(() => new TerrainStreamer({world, field, cacheLimit: -1}), RangeError);

  streamer.update(A.x, A.z);
  assert.equal(streamer.pendingCount, 0);
  assert.deepEqual(new Set(streamer.chunks.keys()), new Set(cellsA.map(c => c.id)));
  assert.equal(streamer.cache.size, 0, 'loaded chunks are not in the reuse cache');
  const beforeA = new Map(streamer.chunks);
  const keysA = [...beforeA.keys()];
  const builtAtA = calls;

  // Move far away: A retires into the cache in order; the oldest records drop.
  streamer.update(B.x, B.z);
  assert.equal(streamer.pendingCount, 0);
  assert.deepEqual(new Set(streamer.chunks.keys()), new Set(cellsB.map(c => c.id)));
  assert.equal(calls, builtAtA + cellsB.length, 'only the new load circle is built');
  assert.equal(streamer.cache.size, CACHE, 'cache holds its full limit');
  assert.deepEqual([...streamer.cache.keys()], keysA.slice(-CACHE), 'oldest cached records are dropped first');
  const kept = new Map([...streamer.cache]);

  // Return to A: the cached chunks install again without a new build; the
  // dropped ones are built again from the field.
  streamer.update(A.x, A.z);
  assert.equal(streamer.pendingCount, 0);
  assert.deepEqual(new Set(streamer.chunks.keys()), new Set(cellsA.map(c => c.id)));
  for (const [id, record] of kept) {
    assert.equal(streamer.chunks.get(id), record, `cached chunk ${id} is reused`);
    assert.equal(record.gen <= builtAtA, true);
  }
  for (const id of keysA) {
    if (kept.has(id)) continue;
    assert.notEqual(streamer.chunks.get(id), beforeA.get(id), `dropped chunk ${id} is built again`);
  }
  assert.ok(streamer.cache.size <= CACHE, 'cache stays within its limit');

  // A record put in the cache again moves to the newest position.
  const fifo = new TerrainStreamer({world: new World(), field, budget: 1, builder, cacheLimit: 3});
  fifo.cachePut({key: 1});
  fifo.cachePut({key: 2});
  fifo.cachePut({key: 3});
  fifo.cachePut({key: 2});
  fifo.cachePut({key: 4});
  assert.deepEqual([...fifo.cache.keys()], [3, 2, 4], 'oldest cached chunk is dropped first');
});
