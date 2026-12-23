import test from 'node:test';
import assert from 'node:assert/strict';
import {Mixel} from '../../src/engine/core/mixel.js';
import {Planck, PER_METER} from '../../src/engine/core/planck.js';

test('Mixel validates integer address and positive integer extents', () => {
  const m = new Mixel(1, 2, 3, 4, 5, 6);
  assert.equal(m.x, 1); assert.equal(m.y, 2); assert.equal(m.z, 3);
  assert.equal(m.w, 4); assert.equal(m.h, 5); assert.equal(m.l, 6);
  assert.equal(m.occupant, null);
  assert.ok(Object.isFrozen(m));
  assert.throws(() => new Mixel(0.5, 0, 0, 1, 1, 1), TypeError);
  assert.throws(() => new Mixel(0, 0, 0, 0, 1, 1), RangeError);
  assert.throws(() => new Mixel(0, 0, 0, 1, -2, 1), RangeError);
  assert.throws(() => new Mixel(0, 0, 0, 1, 1, 1.5), RangeError);
});

test('Mixel bounds are half-open with an exclusive maximum corner', () => {
  const m = new Mixel(1, 2, 3, 4, 5, 6);
  assert.deepEqual([m.maxX, m.maxY, m.maxZ], [5, 7, 9]);
  assert.equal(m.volume, 120);
  assert.deepEqual(m.meters, {x: 4 / PER_METER, y: 5 / PER_METER, z: 6 / PER_METER}, 'one Planck is 10 cm');
  for (const pl of [new Planck(1, 2, 3), new Planck(4, 6, 8), {x: 4, y: 6, z: 8}])
    assert.equal(m.contains(pl), true);
  for (const pl of [new Planck(5, 2, 3), new Planck(1, 7, 3), new Planck(1, 2, 9), new Planck(0, 2, 3), null])
    assert.equal(m.contains(pl), false);
  assert.equal(m.toString(), 'MIXEL(1, 2, 3 | 4x5x6)');
});

test('Mixel occupant query returns the occupant only inside its bounds', () => {
  const water = Object.freeze({kind: 'water', density: 1000});
  const m = new Mixel(10, -5, 20, 3, 2, 4, water);
  assert.equal(m.occupantAt(new Planck(12, -4, 23)), water);
  assert.equal(m.occupantAt(new Planck(13, -4, 23)), null);
  assert.equal(m.contains(new Planck(12, -4, 23)), true);
});

test('Mixels touching at a face, edge or corner do not intersect', () => {
  const a = new Mixel(0, 0, 0, 2, 2, 2);
  assert.equal(a.intersects(new Mixel(2, 0, 0, 2, 2, 2)), false, 'face contact');
  assert.equal(a.intersects(new Mixel(1, 0, 0, 2, 2, 2)), true);
  assert.equal(a.intersects(new Mixel(0, 0, 0, 1, 1, 1)), true, 'contained Mixel');
  assert.equal(a.intersects(new Mixel(0, 0, 0, 2, 2, 2)), true, 'same bounds');
  assert.equal(a.intersects(new Mixel(2, 2, 2, 1, 1, 1)), false, 'corner contact');
  assert.equal(a.intersects(new Mixel(5, 5, 5, 1, 1, 1)), false, 'disjoint');
  assert.equal(a.intersects(null), false);
});

test('a Mixel can span chunk boundaries and cover all of its Plancks', () => {
  const m = new Mixel(62, 2, 9, 4, 4, 4, {kind: 'stone'});
  assert.equal(m.contains(new Planck(62, 2, 9)), true);
  assert.equal(m.contains(new Planck(65, 5, 12)), true);
  assert.equal(m.contains(new Planck(66, 5, 12)), false);
  assert.equal(m.volume, 64);
  assert.equal(m.occupantAt(new Planck(65, 5, 12)).kind, 'stone');
});
