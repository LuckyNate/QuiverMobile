import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveSession} from '../../src/game/live-session.js';
import {chunkCells, CLEAR_RADIUS, TerrainChunkBuilder} from '../../src/engine/core/terrain-chunk.js';
import {PER_METER, PERIOD, LIMIT, CHUNK, CHUNK_SIDE, wrap} from '../../src/engine/core/planck.js';
import {EYE, SIZE} from '../../src/engine/play/player.js';
import {elevation as legacyElevation} from '../../src/engine/space/sandbox.js';

// Parity gate for the live passive path on the 5 cm Planck and full-resolution
// 5 m chunks. LiveSession streams the load circle of 100 PL chunks around the
// player into the shared World, publishes passive water Mixels at full 5 cm
// resolution, and grounds the Player on solid World columns. The ocean
// baseline is compared with the working legacy elevation/water baseline.

// Legacy elevation works on 10 cm Plancks: one legacy Planck is 2 new Plancks.
const LEGACY_SCALE = PER_METER / 10;
const legacyWet = (x, y, z) => y < 0 &&
  legacyElevation(Math.floor(x / LEGACY_SCALE), Math.floor(z / LEGACY_SCALE)) * LEGACY_SCALE <= y;

// Deep ocean world point: the terrain bed is about 11 m below sea level.
const lowCenter = {x: 838.4, z: 899.2};
const lowPx = Math.floor(lowCenter.x * PER_METER), lowPz = Math.floor(lowCenter.z * PER_METER);

test('LiveSession starts grounded at home on the shared World and queues its chunk changes', () => {
  const session = new LiveSession();
  session.home();
  const changes = session.takeChanges();
  assert.ok(changes.some(change => change.type === 'add'), 'home chunks are streamed');
  assert.equal(session.takeChanges().length, 0, 'takeChanges drains the queue');
  const homePx = Math.floor((SIZE - 3) * PER_METER);
  const homeChunk = session.streamer.chunkAt(homePx, homePx);
  assert.ok(homeChunk, 'chunk under home is loaded');
  assert.equal(homeChunk.edge, CHUNK, 'chunks are 100 Plancks = 5 m');
  const homeCells = chunkCells(homePx, homePx);
  assert.equal(session.streamer.chunks.size, homeCells.length, 'the load circle is loaded');
  assert.ok(homeCells.length > 9, 'the load circle holds more chunks than the old 3 x 3 court');
  assert.equal(homeChunk.key, wrap(Math.floor(homePx / CHUNK), CHUNK_SIDE) + CHUNK_SIDE * wrap(Math.floor(homePx / CHUNK), CHUNK_SIDE));
  assert.equal(session.publisher.published.size, session.streamer.chunks.size);
  assert.equal(session.publisher.published.size, homeCells.length);

  const player = session.player;
  assert.equal(player.grounded, true);
  assert.ok(Math.abs(player.y - (player.floor(player.x, player.z) + EYE)) < 1e-9);
  assert.ok(player.y > 0, 'home player is above sea level');
  const under = player.column(Math.floor(player.x * PER_METER), Math.floor(player.z * PER_METER)) / PER_METER;
  assert.ok(player.floor(player.x, player.z) >= under - 1e-9);
  assert.ok(player.floor(player.x, player.z) - under <= .06);
  assert.equal(session.world.mixelCount,
    [...session.streamer.chunks.values()].reduce((n, chunk) => n + chunk.mixels.length, 0) +
    session.publisher.mixelCount, 'World holds every terrain and water Mixel');
  assert.equal(session.world.terrainChunkCount, homeCells.length);
  assert.ok(session.world.terrainHeight(homePx, homePx) === homeChunk.heights[(homePx - homeChunk.x) + CHUNK * (homePx - homeChunk.z)]);

  assert.throws(() => new LiveSession({settings: {}}), TypeError);
  assert.throws(() => new LiveSession({budget: 0}), RangeError);
});

test('LiveSession loads a circle of chunks around the player with a clear inner circle', () => {
  const session = new LiveSession({budget: 4});
  const x = 102.5, z = 102.5;
  const px = x * PER_METER, pz = z * PER_METER;
  for (let n = 0; n < 60 && (n === 0 || session.streamer.pendingCount); n++)
    session.update(x, z);
  const cells = chunkCells(px, pz);
  assert.equal(session.streamer.chunks.size, cells.length, 'every chunk that touches the load circle is loaded');
  assert.deepEqual(new Set(session.streamer.chunks.keys()), new Set(cells.map(c => c.id)), 'loaded chunks match the load circle');
  const qx = Math.floor(px / CHUNK), qz = Math.floor(pz / CHUNK);
  const id = (dx, dz) => wrap(qx + dx, CHUNK_SIDE) + CHUNK_SIDE * wrap(qz + dz, CHUNK_SIDE);
  assert.equal(session.streamer.chunks.has(id(0, 0)), true, 'player chunk is loaded');
  assert.equal(session.streamer.chunks.has(id(2, 2)), true, 'diagonal chunk inside the circle is loaded');
  assert.equal(session.streamer.chunks.has(id(3, 3)), false, 'chunk beyond the load circle stays out');
  assert.equal(session.streamer.chunks.has(id(3, 0)), false, 'chunk past the load circle along an axis stays out');
  // The circle is centred on the player: a chunk and its opposite load together.
  for (const [dx, dz] of [[2, 0], [0, 2], [2, 2], [2, 1], [1, 2], [-2, 1]])
    assert.equal(session.streamer.chunks.has(id(dx, dz)), session.streamer.chunks.has(id(-dx, -dz)),
      `circle is symmetric at ${dx},${dz}`);
  // Every point of the clear circle sits in a loaded chunk.
  for (let a = 0; a < 16; a++) {
    const r = CLEAR_RADIUS * PER_METER;
    const sx = px + Math.round(Math.cos(a * Math.PI / 8) * r);
    const sz = pz + Math.round(Math.sin(a * Math.PI / 8) * r);
    assert.ok(session.streamer.chunkAt(sx, sz), `clear circle point ${a} is loaded`);
  }
  session.takeChanges();
  assert.equal(session.update(x, z).length, 0, 'standing still does not rebuild the circle');
});

test('LiveSession streams, publishes and retires passive ocean matching the legacy baseline on low ground', () => {
  const session = new LiveSession({budget: 4});
  for (let n = 0; n < 200 && (n === 0 || session.streamer.pendingCount); n++)
    session.update(lowCenter.x, lowCenter.z);
  session.takeChanges();
  const chunk = session.streamer.chunkAt(lowPx, lowPz);
  assert.ok(chunk);
  assert.equal(chunk.edge, CHUNK);
  assert.equal(session.streamer.chunks.size, chunkCells(lowPx, lowPz).length);
  const record = session.publisher.published.get(chunk.key);
  assert.ok(record, 'the 5 m chunk publishes its water');
  assert.ok(record.mixels.length > 0, 'deep ocean publishes water Mixels');
  const earth = session.world.materials.get('earth');
  const water = session.world.materials.get('water');
  let wet = 0, dry = 0;

  // Every sampled 5 cm column matches the legacy ocean baseline in the same
  // world (legacy samples one column per 10 cm).
  for (let lz = 3; lz < CHUNK; lz += 7) for (let lx = 4; lx < CHUNK; lx += 9) {
    const x = chunk.x + lx, z = chunk.z + lz;
    const bed = chunk.heights[lx + CHUNK * lz];
    assert.ok(bed < -50, 'sample column is deep ocean');
    assert.equal(session.volume.floor(x, z), bed);
    assert.equal(session.volume.surface(x, z), 0);
    assert.equal(session.world.topSolidAt(x, z), bed - 1, 'ground is the bed under water');
    assert.equal(session.world.topOccupiedAt(x, z), -1, 'water top is one Planck below sea level');
    for (const y of [bed - 2, bed - 1, -200, -1, 0, 5]) {
      const wetLegacy = legacyWet(x, y, z);
      assert.equal(session.volume.occupied(x, y, z), y >= bed && y < 0, `volume at ${x},${y},${z}`);
      if (y < bed) {
        assert.equal(session.world.materialAt(x, y, z), earth);
        if (bed - y > 24) assert.equal(wetLegacy, true, 'legacy also sees solid ocean bed');
      } else if (y < 0) {
        assert.equal(session.world.materialAt(x, y, z), water);
        assert.equal(session.world.occupiedAt(x, y, z), true);
        assert.equal(wetLegacy, true, 'legacy ocean is wet at the same depth');
        wet++;
      } else {
        assert.equal(session.world.materialAt(x, y, z), null);
        assert.equal(session.world.occupiedAt(x, y, z), false);
        assert.equal(wetLegacy, false, 'legacy sea level is dry at the same height');
        dry++;
      }
    }
  }
  assert.ok(wet > 50 && dry > 50, 'samples cover wet ocean and dry air');
  assert.ok(session.player.floor(lowCenter.x, lowCenter.z) < 0 &&
    session.player.floor(lowCenter.x, lowCenter.z) >= session.player.column(lowPx, lowPz) / PER_METER - 1e-9,
    'player stands on the ocean bed, not the water');

  // Every water Mixel in every loaded chunk is a full-resolution 5 cm prism
  // of water, disjoint from the terrain Mixels.
  const terrainKeys = new Set();
  for (const loaded of session.streamer.chunks.values())
    for (const m of loaded.mixels) terrainKeys.add(`${m.x},${m.y},${m.z},${m.w},${m.h},${m.l}`);
  for (const rec of session.publisher.published.values()) {
    assert.ok(rec.mixels.length > 0, 'every loaded chunk over ocean publishes water');
    for (const m of rec.mixels) {
      assert.equal(m.occupant, water);
      assert.ok(Number.isInteger(m.x) && Number.isInteger(m.y) && Number.isInteger(m.z));
      assert.equal(terrainKeys.has(`${m.x},${m.y},${m.z},${m.w},${m.h},${m.l}`), false, 'water never overlaps terrain');
      assert.equal(session.world.materialAt(m.x, m.y, m.z), water);
    }
  }

  // Recenter on high ground: old water Mixels retire with the old chunks.
  const high = {x: 6.4, z: 3.2};
  for (let n = 0; n < 200 && (n === 0 || session.streamer.pendingCount); n++)
    session.update(high.x, high.z);
  const recentered = session.takeChanges();
  const highWanted = chunkCells(Math.floor(high.x * PER_METER), Math.floor(high.z * PER_METER)).length;
  assert.ok(recentered.some(change => change.type === 'remove'), 'old chunks retired');
  assert.equal(session.streamer.chunkAt(lowPx, lowPz), null);
  assert.equal(session.publisher.published.has(chunk.key), false);
  assert.equal(session.world.materialAt(lowPx, -1, lowPz), null, 'retired water Mixels are gone');
  assert.equal(session.world.topOccupiedAt(lowPx, lowPz), null);
  assert.equal(session.world.topSolidAt(lowPx, lowPz), null);
  assert.equal(session.world.terrainChunkCount, highWanted);
  assert.equal(session.world.waterChunks.size, highWanted);
  const terrainMixels = [...session.streamer.chunks.values()]
    .reduce((n, loaded) => n + loaded.mixels.length, 0);
  assert.equal(session.world.mixelCount, terrainMixels + session.publisher.mixelCount);
});

test('LiveSession farWater matches the legacy ocean baseline over loaded and unloaded columns', () => {
  const session = new LiveSession({budget: 8});
  session.update(lowCenter.x, lowCenter.z);
  session.takeChanges();
  let wet = 0, dry = 0;
  for (let i = 0; i < PERIOD; i += 449)
    for (let k = 0; k < PERIOD; k += 557) {
      const x = i + 37, z = k + 29;
      for (const y of [-2000, -1200, -150, 0, 50, 1500]) {
        const actual = session.farWater.occupied(x, y, z);
        assert.equal(actual, y < 0 && session.field.height(x, z) <= y, `farWater ${x},${y},${z}`);
        if (Math.abs(session.field.height(x, z) - y) > 24) {
          const expected = legacyWet(x, y, z);
          assert.equal(actual, expected, `farWater ${x},${y},${z} vs legacy baseline`);
        }
        if (actual) wet++; else dry++;
      }
    }
  assert.ok(wet > 50 && dry > 1000, 'samples cover ocean and land columns');
  assert.equal(session.farWater.dirty, session.volume.dirty);
});

test('LiveSession asks for GPU chunks and falls back to the CPU builder without WebGL2', () => {
  const session = new LiveSession({gpu: true});
  assert.ok(session.streamer.builder instanceof TerrainChunkBuilder, 'Node has no WebGL2, so the CPU builder is used');
  session.update(102.5, 102.5);
  const px = Math.floor(102.5 * PER_METER), pz = px;
  const chunk = session.streamer.chunkAt(px, pz);
  assert.ok(chunk, 'the player chunk is loaded');
  const ref = new TerrainChunkBuilder({field: session.field, material: session.world.materials.get('earth')})
    .buildChunk(Math.floor(px / CHUNK), Math.floor(pz / CHUNK));
  assert.equal(chunk.key, ref.key);
  assert.deepEqual(chunk.heights, ref.heights);
  assert.equal(chunk.low, ref.low);
  assert.equal(chunk.high, ref.high);
  assert.equal(chunk.mixels.length, ref.mixels.length);
});
