import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Mixel, Boxel, sameOccupant, canMerge, cutMixel, boundsIntersect
} from '../../src/engine/volumetric/mixel.js';
import {SPATIAL} from '../../src/engine/volumetric/constants.js';

test('Mixel is an immutable exact extent with exact bounds and volumes', () => {
  const m = new Mixel(1, 2, 3, 4, 5, 6, 42, {tag: 'solid'});
  assert.ok(Object.isFrozen(m));
  assert.deepEqual(m.bounds, {min: {x: 1, y: 2, z: 3}, max: {x: 5, y: 7, z: 9}});
  assert.equal(m.maxX, 5);
  assert.equal(m.maxY, 7);
  assert.equal(m.maxZ, 9);
  assert.equal(m.volumePL, 120n);
  assert.equal(m.volumeM3, Number(120n) * SPATIAL.PLANCK_VOLUME_M3);
  assert.equal(m.contains(1, 2, 3), true);
  assert.equal(m.contains(4, 6, 8), true);
  assert.equal(m.contains(5, 2, 3), false, 'max X bound is exclusive');
  assert.equal(m.contains(0, 2, 3), false);
  assert.equal(m.intersects(new Mixel(5, 2, 3, 1, 1, 1, 7)), false, 'face contact is disjoint');
  assert.equal(m.intersects(new Mixel(4, 2, 3, 1, 1, 1, 7)), true);
  assert.equal(m.intersects({x: 5, y: 2, z: 3, w: 2, h: 1, l: 1}), false);
  assert.equal(m.intersects({x: 0, y: 2, z: 3, w: 2, h: 1, l: 1}), true);
  assert.equal(m.toString(), 'MIXEL(1, 2, 3 | 4x5x6)');
  assert.equal(m.state.tag, 'solid');
});

test('Mixel validates materials, extents and coordinate overflow', () => {
  assert.throws(() => new Mixel(0, 0, 0, 1, 1, 1), TypeError);
  assert.throws(() => new Mixel(0, 0, 0, 1, 1, 1, null), TypeError);
  assert.throws(() => new Mixel(0.5, 0, 0, 1, 1, 1, 1), TypeError);
  assert.throws(() => new Mixel(0, 0, 0, 0, 1, 1, 1), RangeError);
  assert.throws(() => new Mixel(0, 0, 0, 1, -2, 1, 1), RangeError);
  assert.throws(() => new Mixel(0, 0, 0, 1, 1, 1.5, 1), TypeError);
  assert.throws(() => new Mixel(Number.MAX_SAFE_INTEGER, 0, 0, 2, 1, 1, 1), RangeError);
  const huge = new Mixel(0, 0, 0,
    SPATIAL.MEGAPLANCK_PLANCKS, SPATIAL.MEGAPLANCK_PLANCKS, SPATIAL.MEGAPLANCK_PLANCKS, 3);
  assert.equal(huge.volumePL, SPATIAL.MEGAPLANCK_PLANCK_CAPACITY);
});

test('Boxel is a cubic Mixel', () => {
  const b = new Boxel(-2, 3, 4, 5, 'stone', {moving: false});
  assert.ok(b instanceof Mixel);
  assert.ok(b instanceof Boxel);
  assert.ok(Object.isFrozen(b));
  assert.equal(b.edge, 5);
  assert.deepEqual([b.w, b.h, b.l], [5, 5, 5]);
  assert.equal(b.volumePL, 125n);
  assert.deepEqual(b.bounds, {min: {x: -2, y: 3, z: 4}, max: {x: 3, y: 8, z: 9}});
  assert.throws(() => new Boxel(0, 0, 0, 0, 1), RangeError);
  assert.throws(() => new Boxel(0, 0, 0, 1.5, 1), TypeError);
});

test('occupant compatibility and merging preserve material and state', () => {
  const state = {owner: 'movable'};
  const a = new Mixel(0, 0, 0, 2, 1, 1, 1, state);
  const b = new Mixel(2, 0, 0, 1, 1, 1, 1, state);
  assert.equal(sameOccupant(a, b), true);
  assert.equal(sameOccupant(a, new Mixel(0, 0, 0, 1, 1, 1, 1, {owner: 'movable'})), false,
    'independently moving occupants are not compatible');
  assert.equal(sameOccupant(a, new Mixel(0, 0, 0, 1, 1, 1, 2, state)), false);
  const union = canMerge(a, b);
  assert.ok(union instanceof Mixel);
  assert.deepEqual([union.x, union.y, union.z, union.w, union.h, union.l], [0, 0, 0, 3, 1, 1]);
  assert.equal(union.material, 1);
  assert.equal(union.state, state);
  assert.equal(canMerge(a, new Mixel(2, 0, 0, 1, 1, 1, 1, {owner: 'movable'})), null);
  assert.equal(canMerge(a, new Mixel(3, 0, 0, 1, 1, 1, 1, state)), null, 'gap prevents merge');
  assert.equal(canMerge(a, new Mixel(2, 1, 1, 1, 1, 1, 1, state)), null, 'edge contact prevents merge');
  assert.equal(canMerge(a, new Mixel(2, 0, 0, 1, 2, 1, 1, state)), null, 'different cross section prevents merge');
  const yA = new Mixel(0, 0, 0, 2, 1, 2, 1);
  const yB = new Mixel(0, 1, 0, 2, 1, 2, 1);
  const yUnion = canMerge(yA, yB);
  assert.deepEqual([yUnion.y, yUnion.h], [0, 2]);
  const zA = new Mixel(0, 0, 0, 2, 2, 1, 1);
  const zB = new Mixel(0, 0, 1, 2, 2, 1, 1);
  const zUnion = canMerge(zA, zB);
  assert.deepEqual([zUnion.z, zUnion.l], [0, 2]);
});

test('cutMixel subtracts a prism by exact orthogonal cuts with no interior work', () => {
  const material = 5;
  const state = {kind: 'soil'};
  const original = new Mixel(0, 0, 0, 4, 4, 4, material, state);
  const prism = {x: 1, y: 1, z: 1, w: 2, h: 2, l: 2};
  const parts = cutMixel(original, prism);
  assert.equal(parts.length, 6);
  let volume = 0n;
  for (const part of parts) {
    assert.ok(part instanceof Mixel);
    assert.ok(Object.isFrozen(part));
    assert.equal(part.material, material);
    assert.equal(part.state, state);
    assert.equal(part.intersects(prism), false);
    volume += part.volumePL;
  }
  assert.equal(volume, original.volumePL - 8n);

  // Exact dense check of the small volume: remainders plus prism equal the box.
  const cover = new Int8Array(4 * 4 * 4);
  for (const part of [...parts, new Mixel(prism.x, prism.y, prism.z, prism.w, prism.h, prism.l, material, state)]) {
    for (let y = part.y; y < part.maxY; y++) for (let z = part.z; z < part.maxZ; z++) for (let x = part.x; x < part.maxX; x++) {
      const i = x + 4 * (z + 4 * y);
      assert.equal(cover[i], 0, 'cut pieces do not overlap');
      cover[i] = 1;
    }
  }
  for (const c of cover) assert.equal(c, 1);

  const corner = cutMixel(original, {x: 0, y: 0, z: 0, w: 1, h: 1, l: 1});
  assert.equal(corner.length, 3);
  assert.equal(corner.reduce((sum, part) => sum + part.volumePL, 0n), 63n);
  assert.equal(cutMixel(original, prism).every(part => boundsIntersect(part.bounds, original.bounds)), true);
  assert.equal(cutMixel(original, {x: 9, y: 9, z: 9, w: 1, h: 1, l: 1}).length, 1);
  assert.equal(cutMixel(original, {x: 0, y: 0, z: 0, w: 4, h: 4, l: 4}).length, 0);
  assert.throws(() => cutMixel(original, {x: 0, y: 0, z: 0, w: 0, h: 1, l: 1}), RangeError);
  assert.throws(() => cutMixel({x: 0}, prism), TypeError);
});
