import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Planck, decompose, addressFrom, wrap, chunkCoord, localCoord, tileHash,
  terrainChunkCoord, chunkId, PER_METER, ROOT, CHUNK, CHUNK_SIDE, DEPTH, SIDE, PERIOD, LIMIT, WIDTH
} from '../../src/engine/core/planck.js';

test('sandbox addressing constants match 1 cm Plancks, 400 PL chunks and 1024 m period', () => {
  assert.equal(PER_METER, 100);
  assert.equal(ROOT, 64, 'fixed octree root cube edge in Plancks');
  assert.equal(ROOT, 2 ** DEPTH, 'pure binary octree reaches one Planck leaf');
  assert.equal(DEPTH, 6);
  assert.equal(CHUNK, 400, 'streamed terrain chunk edge is 400 Plancks = 4 m');
  assert.equal(CHUNK_SIDE, 256, '256 chunks of 4 m across the 1024 m period');
  assert.equal(SIDE, 1600, '1600 octree roots across 1024 m');
  assert.equal(PERIOD, 102400);
  assert.equal(LIMIT, 6400, '64 m vertical half-extent in Plancks');
  assert.equal(WIDTH, 128);
  assert.equal(PERIOD / PER_METER, 1024);
  assert.equal(CHUNK / PER_METER, 4, 'a terrain chunk is 4 m wide');
  assert.equal(ROOT / PER_METER, 0.64, 'an octree root is 64 cm wide');
  assert.equal(SIDE * ROOT / PER_METER, 1024);
  assert.equal(CHUNK_SIDE * CHUNK, PERIOD);
  assert.equal(LIMIT % CHUNK, 0, 'vertical chunk layers tile the world box');
  assert.equal(LIMIT % ROOT, 0, 'vertical octree root layers tile the world box');
});

test('terrain chunk coordinates and ids wrap on the chunk grid', () => {
  assert.equal(terrainChunkCoord(0), 0);
  assert.equal(terrainChunkCoord(CHUNK - 1), 0);
  assert.equal(terrainChunkCoord(CHUNK), 1);
  assert.equal(terrainChunkCoord(-1), -1);
  assert.equal(chunkId(0, 0), 0);
  assert.equal(chunkId(CHUNK_SIDE, 0), chunkId(0, 0), 'X wraps at 128 chunks');
  assert.equal(chunkId(0, -1), chunkId(0, CHUNK_SIDE - 1), 'Z wraps');
  assert.equal(chunkId(-1, 0), CHUNK_SIDE - 1);
  const ids = new Set();
  for (let cz = 0; cz < CHUNK_SIDE; cz++) for (let cx = 0; cx < CHUNK_SIDE; cx++) ids.add(chunkId(cx, cz));
  assert.equal(ids.size, CHUNK_SIDE * CHUNK_SIDE, 'every chunk has a unique id');
  assert.throws(() => chunkId(0.5, 0), TypeError);
});

test('Planck is an immutable integer address', () => {
  const pl = new Planck(3, -4, 5);
  assert.equal(pl.x, 3);
  assert.equal(pl.y, -4);
  assert.equal(pl.z, 5);
  assert.ok(Object.isFrozen(pl));
  assert.throws(() => new Planck(1.5, 0, 0), TypeError);
  assert.throws(() => new Planck(0, NaN, 0), TypeError);
  assert.equal(pl.equals(new Planck(3, -4, 5)), true);
  assert.equal(pl.equals(new Planck(3, -4, 6)), false);
  assert.equal(pl.toString(), 'PL(3, -4, 5)');
});

test('horizontal wrap uses Euclidean remainder and negative coordinates keep floor division', () => {
  assert.equal(wrap(0), 0);
  assert.equal(wrap(-1), PERIOD - 1);
  assert.equal(wrap(PERIOD), 0);
  assert.equal(wrap(PERIOD + 7), 7);
  assert.equal(chunkCoord(-1), -1);
  assert.equal(localCoord(-1), ROOT - 1);
  assert.equal(chunkCoord(-ROOT), -1);
  assert.equal(localCoord(-ROOT), 0);
  assert.equal(chunkCoord(ROOT + 1), 1);
  assert.equal(localCoord(ROOT + 1), 1);
});

test('fractal decomposition matches the addressing worked example', () => {
  const d = decompose(75, 16, 27);
  assert.deepEqual(d.chunk, {x: 1, y: 0, z: 0});
  assert.deepEqual(d.local, {x: 11, y: 16, z: 27});
  assert.deepEqual(d.path, [0, 6, 5, 0, 5, 5]);
  assert.equal(d.morton, 27181);
  assert.deepEqual(addressFrom(1, 0, 0, 27181), new Planck(75, 16, 27));
});

test('negative addresses decompose with floor division and round-trip', () => {
  const d = decompose(-1, -1, -1);
  assert.deepEqual(d.chunk, {x: -1, y: -1, z: -1});
  assert.deepEqual(d.local, {x: 63, y: 63, z: 63});
  assert.deepEqual(d.path, [7, 7, 7, 7, 7, 7]);
  assert.equal(d.morton, 8 ** DEPTH - 1);
  assert.deepEqual(addressFrom(-1, -1, -1, d.morton), new Planck(-1, -1, -1));
});

test('every Planck in a chunk has a unique Morton leaf address', () => {
  const seen = new Set();
  for (let y = 0; y < ROOT; y++) for (let z = 0; z < ROOT; z++) for (let x = 0; x < ROOT; x++) {
    const d = decompose(x, y, z);
    assert.equal(d.morton >= 0 && d.morton < 8 ** DEPTH, true);
    assert.equal(seen.has(d.morton), false, 'duplicate address decomposition');
    seen.add(d.morton);
    const back = addressFrom(0, 0, 0, d.morton);
    assert.deepEqual([back.x, back.y, back.z], [x, y, z]);
  }
  assert.equal(seen.size, ROOT ** 3);
});

test('inverse address map rejects invalid Morton codes and chunk coordinates', () => {
  assert.throws(() => addressFrom(0, 0, 0, -1), RangeError);
  assert.throws(() => addressFrom(0, 0, 0, 8 ** DEPTH), RangeError);
  assert.throws(() => addressFrom(0, 0, 0, 1.5), RangeError);
  assert.throws(() => addressFrom(0.5, 0, 0, 0), TypeError);
});

test('Planck reads boolean occupancy and occupant material from its partition', () => {
  const air = Object.freeze({name: 'air', density: 1.2});
  const stone = Object.freeze({name: 'stone', hardness: 6});
  const cells = new Map([[75 + ',' + 16 + ',' + 27, stone]]);
  const partition = {
    occupiedAt(x, y, z) { return cells.has(x + ',' + y + ',' + z); },
    occupantAt(x, y, z) { return cells.get(x + ',' + y + ',' + z); }
  };
  const solid = new Planck(75, 16, 27, partition);
  assert.equal(solid.occupied, true);
  assert.equal(solid.occupant(), stone);
  const empty = new Planck(0, 0, 0, partition);
  assert.equal(empty.occupied, false);
  assert.equal(empty.occupant(), null, 'empty space has no material even if the partition stores one');
  const unbound = new Planck(75, 16, 27);
  assert.equal(unbound.occupied, false);
  assert.equal(unbound.occupant(), null);
  const rebound = solid.withPartition({occupiedAt: () => true});
  assert.equal(rebound.occupied, true);
  assert.equal(rebound.occupant(), null);
  assert.equal(solid.equals(rebound), true, 'partition does not change address identity');
  assert.equal(air.name, 'air');
});

test('tile hash uses the fixed horizontal chunk-pair location', () => {
  assert.equal(tileHash(0, 0), 0);
  assert.equal(tileHash(799, 0), 799);
  assert.equal(tileHash(800, 0), 0, 'i wraps at PERIOD / WIDTH = 800');
  assert.equal(tileHash(0, 1600), 0, 'k wraps at SIDE = 1600');
  assert.equal(tileHash(1, 2), 1 + 800 * 2);
  assert.equal(tileHash(-1, 0), 799);
});
