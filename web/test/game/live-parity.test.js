import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveSession} from '../../src/game/live-session.js';
import {PER_METER, PERIOD, LIMIT, CHUNK, wrap} from '../../src/engine/core/planck.js';
import {EYE, SIZE} from '../../src/engine/play/player.js';
import {elevation as legacyElevation} from '../../src/engine/space/sandbox.js';

// Parity gate for the live passive path on the 1 cm Planck and square LOD
// chunks. LiveSession streams LOD terrain chunks (1, 2, 4 and 8 cm cells
// around the player) into the shared World, publishes passive water Mixels
// at each chunk's cell size, and grounds the Player on solid World columns.
// The ocean baseline is compared with the working legacy elevation/water
// baseline in the same world.

class FakeWorker {
  constructor() { this.posted = []; this.onmessage = null; this.onerror = null; }
  postMessage(data) { this.posted.push(data); }
}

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
  assert.ok(session.streamer.chunkAt(homePx, homePx), 'chunk under home is loaded');
  assert.equal(session.streamer.chunks.get(session.streamer.chunkAt(homePx, homePx).key).lod, 0,
    'the chunk under the player is the 1 cm LOD');
  assert.equal(session.publisher.published.size, session.streamer.chunks.size);
  assert.ok(session.publisher.published.size >= 4);

  const player = session.player;
  assert.equal(player.grounded, true);
  assert.ok(Math.abs(player.y - (player.floor(player.x, player.z) + EYE)) < 1e-9);
  assert.ok(player.y > 0, 'home player is above sea level');
  // The footprint floor is the highest sampled column around the player and
  // stays within a few centimetres of the column under the player.
  const under = player.column(Math.floor(player.x * PER_METER), Math.floor(player.z * PER_METER)) / PER_METER;
  assert.ok(player.floor(player.x, player.z) >= under - 1e-9);
  assert.ok(player.floor(player.x, player.z) - under <= .06);
  assert.equal(session.world.mixelCount,
    [...session.streamer.chunks.values()].reduce((n, chunk) => n + chunk.mixels.length, 0) +
    session.publisher.mixelCount, 'World holds every terrain and water Mixel');

  assert.throws(() => new LiveSession({settings: {}}), TypeError);
  assert.throws(() => new LiveSession({reach: -1}), RangeError);
});

test('LiveSession streams, publishes and retires passive ocean matching the legacy baseline on low ground', () => {
  const session = new LiveSession({budget: 4});
  for (let n = 0; n < 200 && (n === 0 || session.streamer.pendingCount); n++)
    session.update(lowCenter.x, lowCenter.z);
  session.takeChanges();
  const chunk = session.streamer.chunkAt(lowPx, lowPz);
  assert.ok(chunk);
  assert.equal(chunk.lod, 0, 'the chunk under the player is 1 cm');
  const record = session.publisher.published.get(chunk.key);
  assert.ok(record, 'the 1 cm chunk publishes its water');
  assert.ok(record.mixels.length > 0, 'deep ocean publishes water Mixels');
  const earth = session.world.materials.get('earth');
  const water = session.world.materials.get('water');
  let wet = 0, dry = 0;

  // Every water cell of the 1 cm chunk matches the legacy ocean baseline in
  // the same world (legacy samples one column per 10 cm).
  for (let lz = 3; lz < CHUNK; lz += 9) for (let lx = 4; lx < CHUNK; lx += 11) {
    const x = chunk.x + lx, z = chunk.z + lz;
    const bed = chunk.heights[lx + CHUNK * lz];
    assert.ok(bed < -50, 'sample column is deep ocean');
    assert.equal(session.volume.floor(x, z), bed);
    assert.equal(session.volume.surface(x, z), 0);
    assert.equal(session.world.topSolidAt(x, z), bed - 1, 'ground is the bed under water');
    assert.equal(session.world.topOccupiedAt(x, z), -1, 'water top is one Planck below sea level');
    for (const y of [bed - 2, bed - 1, -200, -1, 0, 5]) {
      const lx10 = Math.floor(x / 10), lz10 = Math.floor(z / 10), ly10 = Math.floor(y / 10);
      const legacyWet = y < 0 && legacyElevation(lx10, lz10) * 10 <= y;
      assert.equal(session.volume.occupied(x, y, z), y >= bed && y < 0, `volume at ${x},${y},${z}`);
      if (y < bed) {
        assert.equal(session.world.materialAt(x, y, z), earth);
        assert.equal(legacyWet, true, 'legacy also sees solid ocean bed');
      } else if (y < 0) {
        assert.equal(session.world.materialAt(x, y, z), water);
        assert.equal(session.world.occupiedAt(x, y, z), true);
        assert.equal(legacyWet, true, 'legacy ocean is wet at the same depth');
        wet++;
      } else {
        assert.equal(session.world.materialAt(x, y, z), null);
        assert.equal(session.world.occupiedAt(x, y, z), false);
        assert.equal(legacyWet, false, 'legacy sea level is dry at the same height');
        dry++;
      }
    }
  }
  assert.ok(wet > 50 && dry > 50, 'samples cover wet ocean and dry air');
  assert.ok(session.player.floor(lowCenter.x, lowCenter.z) < 0 &&
    session.player.floor(lowCenter.x, lowCenter.z) >= session.player.column(lowPx, lowPz) / PER_METER - 1e-9,
    'player stands on the ocean bed, not the water');

  // Coarser LOD chunks around the 1 cm square publish quantized water cells.
  const coarse = [...session.streamer.chunks.values()].find(c => c.lod === 3);
  assert.ok(coarse, 'an 8 cm chunk is in the court');
  const coarseRecord = session.publisher.published.get(coarse.key);
  assert.ok(coarseRecord, 'the 8 cm chunk publishes its water');
  for (const m of coarseRecord.mixels) {
    assert.equal(m.occupant, water);
    assert.ok(m.x % coarse.cell === 0 && m.y % coarse.cell === 0 && m.z % coarse.cell === 0, 'coarse water cells follow the LOD grid');
    assert.ok(m.w % coarse.cell === 0 && m.h % coarse.cell === 0 && m.l % coarse.cell === 0);
  }
  if (coarseRecord.mixels.length) {
    const m = coarseRecord.mixels[0];
    assert.equal(session.world.materialAt(m.x, m.y, m.z), water);
  }

  // Recenter on high ground: old water Mixels retire with the old chunks.
  const high = {x: 6.4, z: 3.2};
  for (let n = 0; n < 200 && (n === 0 || session.streamer.pendingCount); n++)
    session.update(high.x, high.z);
  const recentered = session.takeChanges();
  assert.ok(recentered.some(change => change.type === 'remove'), 'old chunks retired');
  assert.equal(session.streamer.chunkAt(lowPx, lowPz), null);
  assert.equal(session.publisher.published.has(chunk.key), false);
  assert.equal(session.world.materialAt(lowPx, -1, lowPz), null, 'retired water Mixels are gone');
  assert.equal(session.world.topOccupiedAt(lowPx, lowPz), null);
  assert.equal(session.world.topSolidAt(lowPx, lowPz), null);
  const terrainMixels = [...session.streamer.chunks.values()]
    .reduce((n, loaded) => n + loaded.mixels.length, 0);
  assert.equal(session.world.mixelCount, terrainMixels + session.publisher.mixelCount);
});

test('LiveSession farWater matches the legacy ocean baseline over loaded and unloaded columns', () => {
  const session = new LiveSession({budget: 8});
  session.update(lowCenter.x, lowCenter.z);
  session.takeChanges();
  // The far-water query combines the loaded volume with the shared field,
  // so every sampled column agrees with the legacy ocean rule y < 0 and the
  // terrain below y.
  let wet = 0, dry = 0;
  for (let i = 0; i < PERIOD; i += 3773)
    for (let k = 0; k < PERIOD; k += 2917) {
      const x = i + 37, z = k + 29;
      for (const y of [-2000, -1200, -150, 0, 50, 1500]) {
        const actual = session.farWater.occupied(x, y, z);
        assert.equal(actual, y < 0 && session.field.height(x, z) <= y, `farWater ${x},${y},${z}`);
        // Legacy samples one column per 10 cm; columns within 12 cm of the
        // query height can round to the other side of the legacy bed.
        if (Math.abs(session.field.height(x, z) - y) > 12) {
          const expected = y < 0 && legacyElevation(Math.floor(x / 10), Math.floor(z / 10)) * 10 <= y;
          assert.equal(actual, expected, `farWater ${x},${y},${z} vs legacy baseline`);
        }
        if (actual) wet++; else dry++;
      }
    }
  assert.ok(wet > 10 && dry > 100, 'samples cover ocean and land columns');
  assert.equal(session.farWater.dirty, session.volume.dirty);
});
