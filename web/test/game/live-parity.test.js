import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveSession} from '../../src/game/live-session.js';
import {PER_METER, PERIOD, LIMIT, WIDTH, CHUNK} from '../../src/engine/core/planck.js';
import {EYE, SIZE} from '../../src/engine/play/player.js';
import {Water as LegacyWater, elevation} from '../../src/engine/space/sandbox.js';

// Parity gate for the live passive path before the legacy sandbox shell is
// retired. The new LiveSession streams core tiles into the shared World,
// publishes passive water Mixels, and grounds the Player on solid World
// columns. Compare it with the working legacy elevation/water baseline and
// the legacy floor footprint at sampled positions.

class FakeWorker {
  constructor() { this.posted = []; this.onmessage = null; this.onerror = null; }
  postMessage(data) { this.posted.push(data); }
}

const clamp = (n, a, b) => Math.max(a, Math.min(n, b));
const radius = .25;

function legacyFloor(x, z) {
  let top = -LIMIT;
  for (let i = Math.floor((x - radius) * PER_METER); i <= Math.floor((x + radius) * PER_METER); i++)
    for (let j = Math.floor((z - radius) * PER_METER); j <= Math.floor((z + radius) * PER_METER); j++) {
      const dx = x - clamp(x, i / PER_METER, (i + 1) / PER_METER);
      const dz = z - clamp(z, j / PER_METER, (j + 1) / PER_METER);
      if (dx * dx + dz * dz <= radius * radius) top = Math.max(top, elevation(i, j));
    }
  return top / PER_METER;
}

const LOW_I = 65, LOW_K = 140;
const lowCenter = {
  x: (LOW_I * WIDTH + WIDTH / 2) / PER_METER,
  z: (LOW_K * CHUNK + CHUNK / 2) / PER_METER
};

test('LiveSession starts grounded at home on the shared World and queues its tile changes', () => {
  const session = new LiveSession();
  session.home();
  const changes = session.takeChanges();
  assert.ok(changes.some(change => change.type === 'add'), 'home tile is streamed');
  assert.equal(session.takeChanges().length, 0, 'takeChanges drains the queue');
  const homePx = Math.floor((SIZE - 3) * PER_METER);
  assert.ok(session.streamer.tileAt(homePx, homePx), 'tile under home is loaded');
  assert.equal(session.publisher.published.size, session.streamer.tiles.size);
  assert.ok(session.publisher.published.size >= 1);

  const player = session.player;
  assert.equal(player.grounded, true);
  assert.ok(Math.abs(player.y - (player.floor(player.x, player.z) + EYE)) < 1e-9);
  assert.equal(player.floor(player.x, player.z), legacyFloor(player.x, player.z), 'home ground matches legacy');
  assert.ok(player.y > 0, 'home player is above the old terrain floor');
  assert.equal(session.world.mixelCount,
    [...session.streamer.tiles.values()].reduce((n, tile) => n + tile.mixels.length, 0) +
    session.publisher.mixelCount, 'World holds every terrain and water Mixel');

  assert.throws(() => new LiveSession({settings: {}}), TypeError);
  assert.throws(() => new LiveSession({reach: -1}), RangeError);
});

test('LiveSession streams, publishes and retires passive ocean matching legacy Water on a low tile', () => {
  const session = new LiveSession({reach: 0, budget: 1});
  session.update(lowCenter.x, lowCenter.z);
  const changes = session.takeChanges();
  assert.deepEqual(changes.map(change => change.type), ['add']);
  const tile = session.streamer.tileAt(
    Math.floor(lowCenter.x * PER_METER), Math.floor(lowCenter.z * PER_METER)
  );
  assert.ok(tile);
  assert.deepEqual([tile.i, tile.k], [LOW_I, LOW_K]);
  const earth = session.world.materials.get('earth');
  const water = session.world.materials.get('water');
  const legacy = new LegacyWater((x, z) => elevation(x, z), new FakeWorker());
  let wet = 0, dry = 0;

  for (let lz = 2; lz < CHUNK; lz += 7) for (let lx = 3; lx < WIDTH; lx += 13) {
    const x = tile.x + lx, z = tile.z + lz;
    const bed = tile.heights[lx + WIDTH * lz];
    assert.equal(session.volume.floor(x, z), bed);
    assert.equal(session.volume.surface(x, z), 0);
    assert.equal(session.world.topSolidAt(x, z), bed - 1, 'ground is the bed under water');
    assert.equal(session.world.topOccupiedAt(x, z), -1, 'water top is one Planck below sea level');
    for (let y = bed - 2; y <= 2; y++) {
      const expected = legacy.occupied(x, y, z);
      assert.equal(session.volume.occupied(x, y, z), expected, `occupied ${x},${y},${z}`);
      assert.equal(session.volume.amount(x, y, z), legacy.amount(x, y, z));
      if (y < bed) {
        assert.equal(session.world.materialAt(x, y, z), earth);
      } else if (expected) {
        assert.equal(session.world.materialAt(x, y, z), water);
        assert.equal(session.world.occupiedAt(x, y, z), true);
        wet++;
      } else {
        assert.equal(session.world.materialAt(x, y, z), null);
        assert.equal(session.world.occupiedAt(x, y, z), false);
        dry++;
      }
    }
  }
  assert.ok(wet > 1000 && dry > 50, 'samples cover wet ocean and dry bed/air');
  assert.equal(session.player.floor(lowCenter.x, lowCenter.z), legacyFloor(lowCenter.x, lowCenter.z),
    'player stands on the ocean bed, not the water surface');

  // Recenter on a high tile: old water Mixels retire with the old tile.
  const high = { x: (WIDTH / 2) / PER_METER, z: (CHUNK / 2) / PER_METER };
  session.update(high.x, high.z);
  const recentered = session.takeChanges();
  assert.deepEqual(recentered.map(change => change.type).sort(), ['add', 'remove']);
  const oldX = Math.floor(lowCenter.x * PER_METER), oldZ = Math.floor(lowCenter.z * PER_METER);
  assert.equal(session.streamer.tileAt(oldX, oldZ), null);
  assert.equal(session.world.materialAt(oldX, -1, oldZ), null, 'retired water Mixels are gone');
  assert.equal(session.world.topOccupiedAt(oldX, oldZ), null);
  assert.equal(session.world.topSolidAt(oldX, oldZ), null);
  const terrainMixels = [...session.streamer.tiles.values()]
    .reduce((n, loaded) => n + loaded.mixels.length, 0);
  assert.equal(session.world.mixelCount, terrainMixels + session.publisher.mixelCount);
});

test('LiveSession farWater matches the legacy ocean baseline over loaded and unloaded columns', () => {
  const session = new LiveSession({reach: 0});
  session.update(lowCenter.x, lowCenter.z);
  session.takeChanges();
  const legacy = new LegacyWater((x, z) => elevation(x, z), new FakeWorker());
  let wet = 0, dry = 0;

  for (let i = 0; i < PERIOD / WIDTH; i += 9)
    for (let k = 0; k < PERIOD / CHUNK; k += 17) {
      const x = i * WIDTH + 37, z = k * CHUNK + 29;
      for (const y of [-200, -120, -1, 0, 5, 150]) {
        const expected = legacy.occupied(x, y, z);
        assert.equal(session.farWater.occupied(x, y, z), expected,
          `farWater ${x},${y},${z} vs legacy baseline`);
        if (expected) wet++; else dry++;
      }
    }
  assert.ok(wet > 10 && dry > 100, 'samples cover ocean and land columns');
  assert.equal(session.farWater.dirty, session.volume.dirty);
});
