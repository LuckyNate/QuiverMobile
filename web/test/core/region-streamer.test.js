import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../../src/engine/core/world.js';
import {TerrainSource} from '../../src/engine/core/terrain-source.js';
import {RegionStreamer} from '../../src/engine/core/region-streamer.js';
import {WIDTH, ROOT, PERIOD, LIMIT, SIDE, tileHash} from '../../src/engine/core/planck.js';

const chunkCountOf = tile => tile.layers.reduce(
  (n, l) => n + (l.roots[0] !== false ? 1 : 0) + (l.roots[1] !== false ? 1 : 0), 0);

function fakeSource() {
  const source = {
    world: null,
    built: [], installed: [], removed: [],
    buildTile(i, k) {
      const tile = {i, k, x: i * WIDTH, z: k * ROOT, layers: [], mixels: []};
      source.built.push(tile);
      return tile;
    },
    install(tile) { source.installed.push(tile); },
    remove(tile) { source.removed.push(tile); }
  };
  return source;
}

test('RegionStreamer validates its source, reach and budget', () => {
  assert.throws(() => new RegionStreamer({}), TypeError);
  assert.throws(() => new RegionStreamer({source: {}}), TypeError);
  assert.throws(() => new RegionStreamer({source: fakeSource(), reach: -1}), RangeError);
  assert.throws(() => new RegionStreamer({source: fakeSource(), budget: 0}), RangeError);
  assert.throws(() => new RegionStreamer({source: fakeSource(), budget: 1.5}), RangeError);
  const a = new World(), b = new World();
  const source = fakeSource();
  source.world = a;
  assert.throws(() => new RegionStreamer({world: b, source}), /source world/);
  const streamer = new RegionStreamer({world: a, source});
  assert.equal(streamer.world, a);
  assert.equal(streamer.tiles.size, 0);
  assert.equal(streamer.version, 0);
  assert.throws(() => streamer.update(NaN, 0), TypeError);
});

test('RegionStreamer loads the tile under a position, skips reloads and retires old tiles', () => {
  const source = fakeSource();
  const streamer = new RegionStreamer({source, reach: 0, budget: 4});

  assert.equal(streamer.update(10, 5), true);
  assert.equal(source.built.length, 1);
  assert.deepEqual([source.built[0].i, source.built[0].k], [0, 0]);
  assert.deepEqual(source.installed, source.built);
  assert.equal(streamer.version, 1);
  assert.equal(streamer.changes.length, 1);
  assert.equal(streamer.changes[0].type, 'add');
  assert.equal(streamer.changes[0].tile, source.built[0]);
  assert.equal(streamer.tiles.size, 1);
  assert.equal(streamer.tileAt(10, 5), source.built[0]);
  assert.equal(streamer.pendingCount, 0);
  assert.deepEqual([...streamer.wanted], [tileHash(0, 0)]);

  assert.equal(streamer.update(10, 5), false, 'same tile does not rebuild');
  assert.equal(streamer.version, 1);
  assert.equal(streamer.changes.length, 0);
  assert.equal(source.built.length, 1);
  assert.equal(source.removed.length, 0);

  const movedX = WIDTH + 10;
  assert.equal(streamer.update(movedX, 5), true);
  assert.equal(source.built.length, 2);
  assert.deepEqual([source.built[1].i, source.built[1].k], [1, 0]);
  assert.equal(source.removed.length, 1);
  assert.equal(source.removed[0].i, 0, 'old tile retired from the World');
  assert.deepEqual(streamer.changes.map(c => c.type), ['add', 'remove']);
  assert.equal(streamer.tiles.size, 1);
  assert.equal(streamer.tileAt(movedX, 5).i, 1);
  assert.equal(streamer.version, 2);
  assert.equal(streamer.tileAt(10, 5), null);
});

test('RegionStreamer builds nearest-first, respects budget and keeps old tiles until covered', () => {
  const source = fakeSource();
  const streamer = new RegionStreamer({source, reach: 50, budget: 1});

  const WANTED = 112; // 8 x 14 tiles of 16 x 8 Plancks cover reach 50
  streamer.update(0, 0);
  assert.equal(streamer.wanted.size, WANTED, 'reach 50 touches 8 x 14 tiles');
  assert.equal(source.built.length, 1);
  assert.equal(streamer.pendingCount, WANTED - 1);
  for (let n = 1; n < streamer.pending.length; n++)
    assert.ok(streamer.pending[n - 1].distance <= streamer.pending[n].distance, 'pending is nearest-first');
  assert.equal(source.installed.length, 1);

  for (let n = 0; n < WANTED - 1; n++) streamer.update(0, 0);
  assert.equal(source.built.length, WANTED);
  assert.equal(source.installed.length, WANTED);
  assert.equal(streamer.pendingCount, 0);
  assert.equal(streamer.tiles.size, WANTED);
  assert.equal(source.removed.length, 0);

  // Jump to the far side of the periodic world. Old tiles stay until the new
  // ring is complete, then every old tile retires.
  const farX = Math.floor(PERIOD / WIDTH / 2) * WIDTH, farZ = PERIOD / 2;
  assert.equal(streamer.update(farX, farZ), true);
  assert.equal(source.built.length, WANTED + 1);
  assert.equal(source.removed.length, 0, 'old support is kept while new tiles are missing');
  assert.equal(streamer.tiles.size, WANTED + 1);
  assert.equal(streamer.pendingCount, WANTED - 1);

  let guard = 0;
  while (streamer.pendingCount && guard++ < 140) streamer.update(farX, farZ);
  assert.equal(streamer.pendingCount, 0);
  assert.equal(streamer.tiles.size, WANTED);
  assert.equal(source.removed.length, WANTED, 'all old tiles retired after coverage');
  assert.equal(source.built.length, 2 * WANTED);
  assert.equal(streamer.changes.some(c => c.type === 'remove'), true);
  for (const [id, tile] of streamer.tiles) {
    assert.equal(streamer.wanted.has(id), true);
    assert.equal(tile.x, (id % (PERIOD / WIDTH)) * WIDTH);
  }
});

test('RegionStreamer wraps tile indices across the period seam', () => {
  const source = fakeSource();
  const streamer = new RegionStreamer({source, reach: 0, budget: 4});
  assert.equal(streamer.update(-1, -1), true);
  assert.equal(source.built.length, 1);
  assert.equal(source.built[0].i, PERIOD / WIDTH - 1);
  assert.equal(source.built[0].k, SIDE - 1);
  assert.equal(streamer.tileAt(PERIOD - 1, PERIOD - 1), source.built[0]);
  assert.equal(streamer.tileAt(-1, -1), source.built[0]);
  assert.equal(streamer.tileAt(0, 0), null);
  const key = tileHash(PERIOD / WIDTH - 1, SIDE - 1);
  assert.equal(streamer.tiles.has(key), true);
});

test('RegionStreamer streams real terrain through the shared World', () => {
  const world = new World();
  const source = new TerrainSource({world});
  const streamer = new RegionStreamer({world, source, reach: 0, budget: 1});
  const earth = world.materials.get('earth');

  assert.equal(streamer.update(10, 5), true);
  assert.equal(streamer.tiles.size, 1);
  const tile = streamer.tileAt(10, 5);
  assert.equal(tile.i, 0);
  assert.equal(tile.k, 0);
  assert.equal(streamer.changes[0].type, 'add');
  assert.equal(world.mixelCount, tile.mixels.length);
  assert.equal(world.chunkCount, chunkCountOf(tile));

  const h = tile.heights[10 + WIDTH * 5];
  assert.equal(world.occupiedAt(10, h - 1, 5), true);
  assert.equal(world.occupiedAt(10, h, 5), false);
  assert.equal(world.occupiedAt(10, -LIMIT, 5), true, 'full support reaches the world bottom');
  assert.equal(world.occupiedAt(10, -LIMIT - 1, 5), false);
  assert.equal(world.materialAt(10, h - 1, 5), earth);
  assert.equal(world.materialAt(10, h, 5), null);

  // Step into the next tile on X: the new tile installs, then the old retires.
  const movedX = WIDTH + 10;
  assert.equal(streamer.update(movedX, 5), true);
  const next = streamer.tileAt(movedX, 5);
  assert.equal(next.i, 1);
  assert.equal(next.k, 0);
  assert.deepEqual(streamer.changes.map(c => c.type).sort().join(','), 'add,remove');
  assert.equal(streamer.tiles.size, 1);
  assert.equal(world.mixelCount, next.mixels.length);
  assert.equal(world.chunkCount, chunkCountOf(next));
  assert.equal(world.occupiedAt(10, h - 1, 5), false, 'old tile records are gone from the World');
  assert.equal(world.chunk(0, 0, 0), null);
  assert.equal(world.chunk(1, 0, 0), null);
  const h2 = next.heights[10 + WIDTH * 5];
  assert.equal(world.occupiedAt(movedX, h2 - 1, 5), true);
  assert.equal(world.occupiedAt(movedX, -LIMIT, 5), true);
  assert.equal(world.materialAt(movedX, h2 - 1, 5), earth);
});
