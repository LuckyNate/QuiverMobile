import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Planck, decompose, addressFrom, wrap, chunkCoord, localCoord, tileHash,
  PER_METER, BRICK, CHUNK, DEPTH, SIDE, PERIOD, LIMIT, WIDTH
} from '../../src/engine/core/planck.js';

test('sandbox addressing constants match 10 cm Plancks and 1024 m period', () => {
  assert.equal(PER_METER, 10);
  assert.equal(BRICK, 5);
  assert.equal(CHUNK, 40);
  assert.equal(CHUNK, BRICK * 2 ** DEPTH);
  assert.equal(SIDE, 256);
  assert.equal(PERIOD, 10240);
  assert.equal(LIMIT, 5120);
  assert.equal(WIDTH, 80);
  assert.equal(PERIOD / PER_METER, 1024);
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
  assert.equal(localCoord(-1), 39);
  assert.equal(chunkCoord(-40), -1);
  assert.equal(localCoord(-40), 0);
  assert.equal(chunkCoord(41), 1);
  assert.equal(localCoord(41), 1);
});

test('fractal decomposition matches the DESIGN.md worked example', () => {
  const d = decompose(53, 16, 27);
  assert.deepEqual(d.chunk, {x: 1, y: 0, z: 0});
  assert.deepEqual(d.local, {x: 13, y: 16, z: 27});
  assert.deepEqual(d.brick, {x: 2, y: 3, z: 5});
  assert.deepEqual(d.remainder, {x: 3, y: 1, z: 2});
  assert.deepEqual(d.path, [4, 3, 6]);
  assert.equal(d.morton, 286);
  assert.equal(d.bit, 38);
  assert.equal(d.word, 1);
  assert.equal(d.mask, 1 << 6);
  assert.deepEqual(addressFrom(1, 0, 0, 286, 38), new Planck(53, 16, 27));
});

test('negative addresses decompose with floor division and round-trip', () => {
  const d = decompose(-1, -1, -1);
  assert.deepEqual(d.chunk, {x: -1, y: -1, z: -1});
  assert.deepEqual(d.local, {x: 39, y: 39, z: 39});
  assert.deepEqual(d.brick, {x: 7, y: 7, z: 7});
  assert.deepEqual(d.remainder, {x: 4, y: 4, z: 4});
  assert.deepEqual(d.path, [7, 7, 7]);
  assert.equal(d.morton, 511);
  assert.equal(d.bit, 124);
  assert.equal(d.word, 3);
  assert.equal(d.mask, 1 << 28);
  assert.deepEqual(addressFrom(-1, -1, -1, d.morton, d.bit), new Planck(-1, -1, -1));
});

test('every Planck in a chunk has a unique Morton path and brick bit', () => {
  const seen = new Set();
  for (let y = 0; y < CHUNK; y++) for (let z = 0; z < CHUNK; z++) for (let x = 0; x < CHUNK; x++) {
    const d = decompose(x, y, z);
    assert.equal(d.morton >= 0 && d.morton < 512, true);
    assert.equal(d.bit >= 0 && d.bit < 125, true);
    assert.equal(d.word >= 0 && d.word < 4, true);
    const key = d.morton * 125 + d.bit;
    assert.equal(seen.has(key), false, 'duplicate address decomposition');
    seen.add(key);
    const back = addressFrom(0, 0, 0, d.morton, d.bit);
    assert.deepEqual([back.x, back.y, back.z], [x, y, z]);
  }
  assert.equal(seen.size, CHUNK ** 3);
});

test('inverse address map rejects invalid Morton codes and brick bits', () => {
  assert.throws(() => addressFrom(0, 0, 0, -1, 0), RangeError);
  assert.throws(() => addressFrom(0, 0, 0, 512, 0), RangeError);
  assert.throws(() => addressFrom(0, 0, 0, 0, 125), RangeError);
  assert.throws(() => addressFrom(0.5, 0, 0, 0, 0), TypeError);
});

test('Planck reads boolean occupancy and occupant material from its partition', () => {
  const air = Object.freeze({name: 'air', density: 1.2});
  const stone = Object.freeze({name: 'stone', hardness: 6});
  const cells = new Map([[53 + ',' + 16 + ',' + 27, stone]]);
  const partition = {
    occupiedAt(x, y, z) { return cells.has(x + ',' + y + ',' + z); },
    occupantAt(x, y, z) { return cells.get(x + ',' + y + ',' + z); }
  };
  const solid = new Planck(53, 16, 27, partition);
  assert.equal(solid.occupied, true);
  assert.equal(solid.occupant(), stone);
  const empty = new Planck(0, 0, 0, partition);
  assert.equal(empty.occupied, false);
  assert.equal(empty.occupant(), null, 'empty space has no material even if the partition stores one');
  const unbound = new Planck(53, 16, 27);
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
  assert.equal(tileHash(127, 0), 127);
  assert.equal(tileHash(128, 0), 0, 'i wraps at PERIOD / WIDTH = 128');
  assert.equal(tileHash(0, 256), 0, 'k wraps at SIDE = 256');
  assert.equal(tileHash(1, 2), 1 + 128 * 2);
  assert.equal(tileHash(-1, 0), 127);
});
