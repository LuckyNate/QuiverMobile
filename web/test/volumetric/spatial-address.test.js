import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SpatialAddress, decomposeWorld, composeWorld, mortonFromLocal, localFromMorton,
  spanOfAxis, localOfAxis, floorDiv, alignDownToSpan, alignUpToSpan, isSpanAligned,
  spanBounds, exactBounds, exactVolume, exactVolumeBigInt
} from '../../src/engine/volumetric/spatial-address.js';
import {SPATIAL} from '../../src/engine/volumetric/constants.js';

const {
  SPAN_PLANCKS, SPAN_BITS, SPAN_MORTON_LIMIT, SPAN_PLANCK_CAPACITY,
  OCTREE_CHILDREN, MEGAPLANCK_PLANCKS, MEGAPLANCK_PLANCK_CAPACITY,
  GIGAPLANCK_PLANCKS, GIGAPLANCK_PLANCK_CAPACITY
} = SPATIAL;

test('signed world addresses decompose with floor division into Span and local coordinates', () => {
  const cases = [
    [0, 0, 0],
    [1, 0, 1],
    [SPAN_PLANCKS - 1, 0, SPAN_PLANCKS - 1],
    [SPAN_PLANCKS, 1, 0],
    [-1, -1, SPAN_PLANCKS - 1],
    [-SPAN_PLANCKS, -1, 0],
    [-SPAN_PLANCKS - 1, -2, SPAN_PLANCKS - 1]
  ];
  for (const [address, span, local] of cases) {
    assert.equal(spanOfAxis(address), span);
    assert.equal(localOfAxis(address), local);
    assert.equal(floorDiv(address, SPAN_PLANCKS), span);
    assert.equal(span * SPAN_PLANCKS + local, address);
  }
  const d = decomposeWorld(-1, -SPAN_PLANCKS, SPAN_PLANCKS);
  assert.deepEqual(d.span, {x: -1, y: -1, z: 1});
  assert.deepEqual(d.local, {x: SPAN_PLANCKS - 1, y: 0, z: 0});
  assert.ok(Object.isFrozen(d) && Object.isFrozen(d.span) && Object.isFrozen(d.local));
});

test('Morton digits follow bit(x,i) + 2*bit(y,i) + 4*bit(z,i) in every bit position', () => {
  assert.equal(mortonFromLocal(1, 0, 0), 1);
  assert.equal(mortonFromLocal(0, 1, 0), 2);
  assert.equal(mortonFromLocal(0, 0, 1), 4);
  assert.equal(mortonFromLocal(1, 1, 1), 7);
  for (let i = 0; i < SPAN_BITS; i++) {
    const bit = 2 ** i;
    const weight = OCTREE_CHILDREN ** i;
    assert.equal(mortonFromLocal(bit, 0, 0), weight);
    assert.equal(mortonFromLocal(0, bit, 0), 2 * weight);
    assert.equal(mortonFromLocal(0, 0, bit), 4 * weight);
    assert.equal(mortonFromLocal(bit, bit, bit), 7 * weight);
  }
  const maxLocal = SPAN_PLANCKS - 1;
  const maxMorton = mortonFromLocal(maxLocal, maxLocal, maxLocal);
  assert.equal(maxMorton, SPAN_MORTON_LIMIT - 1);
  assert.equal(maxMorton, SPAN_PLANCK_CAPACITY - 1);
  assert.ok(Number.isSafeInteger(maxMorton) && maxMorton > 0, 'Morton code is not 32-bit wrapped');
  assert.deepEqual(localFromMorton(maxMorton), {x: maxLocal, y: maxLocal, z: maxLocal});
});

test('signed world, Span and Morton addresses round-trip', () => {
  const corners = [];
  for (const lx of [0, SPAN_PLANCKS - 1])
    for (const ly of [0, SPAN_PLANCKS - 1])
      for (const lz of [0, SPAN_PLANCKS - 1]) corners.push([lx, ly, lz]);
  corners.push([1, 0, 0], [0, 1, 0], [0, 0, 1], [SPAN_PLANCKS - 1, 1, SPAN_PLANCKS - 1]);
  for (const sx of [-2, -1, 0, 1, 2])
    for (const sy of [-1, 0, 1])
      for (const sz of [-2, -1, 0, 1, 2])
        for (const [lx, ly, lz] of corners) {
          const x = sx * SPAN_PLANCKS + lx;
          const y = sy * SPAN_PLANCKS + ly;
          const z = sz * SPAN_PLANCKS + lz;
          const d = decomposeWorld(x, y, z);
          assert.deepEqual(d.span, {x: sx, y: sy, z: sz});
          assert.deepEqual(d.local, {x: lx, y: ly, z: lz});
          const morton = mortonFromLocal(lx, ly, lz);
          assert.equal(d.morton, morton);
          assert.deepEqual(localFromMorton(morton), {x: lx, y: ly, z: lz});
          const back = composeWorld(sx, sy, sz, morton);
          assert.deepEqual([back.x, back.y, back.z], [x, y, z]);
          assert.equal(mortonFromLocal(d.local.x, d.local.y, d.local.z), d.morton);
        }
});

test('Morton codes are unique and round-trip for a deterministic local sample', () => {
  let state = 1;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  const seen = new Set();
  for (let n = 0; n < 512; n++) {
    const lx = Math.floor(next() * SPAN_PLANCKS);
    const ly = Math.floor(next() * SPAN_PLANCKS);
    const lz = Math.floor(next() * SPAN_PLANCKS);
    const morton = mortonFromLocal(lx, ly, lz);
    assert.equal(seen.has(morton), false, 'Morton code collision');
    seen.add(morton);
    const local = localFromMorton(morton);
    assert.deepEqual([local.x, local.y, local.z], [lx, ly, lz]);
  }
});

test('addresses beyond 32-bit range keep exact signed round-trips without bit truncation', () => {
  const values = [
    2 ** 31, 2 ** 32 + 7, 2 ** 33 - SPAN_PLANCKS, 2 ** 40 + 12345,
    -(2 ** 31), -(2 ** 32) - 7, -(2 ** 40) - 12345,
    2 ** 43 - 1, -(2 ** 43)
  ];
  for (const x of values) {
    const d = decomposeWorld(x, x === 0 ? 0 : -1, x);
    const expectedSpan = Math.floor(x / SPAN_PLANCKS);
    const expectedLocal = x - expectedSpan * SPAN_PLANCKS;
    assert.equal(d.span.x, expectedSpan);
    assert.equal(d.local.x, expectedLocal);
    assert.equal(d.span.z, expectedSpan);
    assert.equal(d.local.z, expectedLocal);
    const back = composeWorld(d.span.x, d.span.y, d.span.z, d.morton);
    assert.equal(back.x, x);
    assert.equal(back.z, x);
    assert.equal(back.y, -1);
    const local = localFromMorton(d.morton);
    assert.equal(mortonFromLocal(local.x, local.y, local.z), d.morton);
  }
});

test('Span alignment uses floor and ceiling on signed addresses', () => {
  assert.equal(alignDownToSpan(0), 0);
  assert.equal(alignUpToSpan(0), 0);
  assert.equal(alignDownToSpan(1), 0);
  assert.equal(alignUpToSpan(1), SPAN_PLANCKS);
  assert.equal(alignDownToSpan(SPAN_PLANCKS), SPAN_PLANCKS);
  assert.equal(alignUpToSpan(SPAN_PLANCKS), SPAN_PLANCKS);
  assert.equal(alignDownToSpan(-1), -SPAN_PLANCKS);
  assert.equal(alignUpToSpan(-1), 0);
  assert.equal(alignDownToSpan(-SPAN_PLANCKS), -SPAN_PLANCKS);
  assert.equal(alignUpToSpan(-SPAN_PLANCKS), -SPAN_PLANCKS);
  assert.equal(alignDownToSpan(-SPAN_PLANCKS - 1), -2 * SPAN_PLANCKS);
  assert.equal(alignUpToSpan(-SPAN_PLANCKS - 1), -SPAN_PLANCKS);
  assert.equal(isSpanAligned(0), true);
  assert.equal(isSpanAligned(SPAN_PLANCKS * 3), true);
  assert.equal(isSpanAligned(-SPAN_PLANCKS * 2), true);
  assert.equal(isSpanAligned(SPAN_PLANCKS - 1), false);
  assert.equal(isSpanAligned(-1), false);
  assert.throws(() => alignDownToSpan(Number.MIN_SAFE_INTEGER), RangeError);
  assert.throws(() => alignUpToSpan(Number.MAX_SAFE_INTEGER), RangeError);
});

test('exact half-open bounds validate extents and reject coordinate overflow', () => {
  const b = exactBounds(-SPAN_PLANCKS, 0, SPAN_PLANCKS, SPAN_PLANCKS, 1, 2);
  assert.deepEqual(b.min, {x: -SPAN_PLANCKS, y: 0, z: SPAN_PLANCKS});
  assert.deepEqual(b.max, {x: 0, y: 1, z: SPAN_PLANCKS + 2});
  assert.equal(b.max.x - b.min.x, SPAN_PLANCKS);
  assert.ok(Object.isFrozen(b) && Object.isFrozen(b.min) && Object.isFrozen(b.max));

  const s = spanBounds(-1, 0, 2);
  assert.deepEqual(s.min, {x: -SPAN_PLANCKS, y: 0, z: 2 * SPAN_PLANCKS});
  assert.deepEqual(s.max, {x: 0, y: SPAN_PLANCKS, z: 3 * SPAN_PLANCKS});
  assert.deepEqual(
    exactBounds(s.min.x, s.min.y, s.min.z, SPAN_PLANCKS, SPAN_PLANCKS, SPAN_PLANCKS),
    s,
    'a Span extent has the same exact bounds as spanBounds'
  );

  for (const bad of [0, -1, 1.5, NaN, Infinity, '2'])
    assert.throws(() => exactBounds(0, 0, 0, bad, 1, 1));
  assert.throws(() => exactBounds(0.5, 0, 0, 1, 1, 1), TypeError);
  assert.throws(() => exactBounds(Number.MAX_SAFE_INTEGER, 0, 0, 1, 1, 1), RangeError);
  assert.equal(exactBounds(Number.MAX_SAFE_INTEGER - 1, 0, 0, 1, 1, 1).max.x, Number.MAX_SAFE_INTEGER);
  const maxSpan = Math.floor(Number.MAX_SAFE_INTEGER / SPAN_PLANCKS);
  assert.throws(() => spanBounds(maxSpan, 0, 0), RangeError);
  assert.throws(() => spanBounds(0.5, 0, 0), TypeError);
});

test('volume counts stay exact and use BigInt where safe integers overflow', () => {
  const spanVolume = exactVolume(SPAN_PLANCKS, SPAN_PLANCKS, SPAN_PLANCKS);
  assert.equal(spanVolume, SPAN_PLANCK_CAPACITY);
  assert.equal(exactVolumeBigInt(SPAN_PLANCKS, SPAN_PLANCKS, SPAN_PLANCKS),
    BigInt(SPAN_PLANCK_CAPACITY));
  assert.equal(
    exactVolumeBigInt(MEGAPLANCK_PLANCKS, MEGAPLANCK_PLANCKS, MEGAPLANCK_PLANCKS),
    MEGAPLANCK_PLANCK_CAPACITY
  );
  assert.equal(
    exactVolumeBigInt(GIGAPLANCK_PLANCKS, GIGAPLANCK_PLANCKS, GIGAPLANCK_PLANCKS),
    GIGAPLANCK_PLANCK_CAPACITY
  );
  assert.throws(() => exactVolume(MEGAPLANCK_PLANCKS, MEGAPLANCK_PLANCKS, MEGAPLANCK_PLANCKS), RangeError);
  assert.equal(exactVolume(1, 1, Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  assert.throws(() => exactVolume(2, 1, Number.MAX_SAFE_INTEGER), RangeError);
  for (const bad of [0, -1, 1.5, NaN, Infinity, '2']) {
    assert.throws(() => exactVolume(bad, 1, 1));
    assert.throws(() => exactVolumeBigInt(bad, 1, 1));
  }
});

test('SpatialAddress is an immutable Planck address with exact decomposition and offsets', () => {
  const a = new SpatialAddress(-1, SPAN_PLANCKS, -SPAN_PLANCKS - 1);
  assert.ok(Object.isFrozen(a));
  assert.equal(a.x, -1);
  assert.equal(a.y, SPAN_PLANCKS);
  assert.equal(a.z, -SPAN_PLANCKS - 1);
  const d = a.decompose();
  assert.deepEqual(d.span, {x: -1, y: 1, z: -2});
  assert.deepEqual(d.local, {x: SPAN_PLANCKS - 1, y: 0, z: SPAN_PLANCKS - 1});
  assert.equal(a.morton(), d.morton);
  assert.deepEqual(a.span(), d.span);
  assert.deepEqual(a.local(), d.local);
  assert.equal(a.equals(new SpatialAddress(-1, SPAN_PLANCKS, -SPAN_PLANCKS - 1)), true);
  assert.equal(a.equals(new SpatialAddress(0, SPAN_PLANCKS, -SPAN_PLANCKS - 1)), false);
  assert.equal(a.toString(), `SA(-1, ${SPAN_PLANCKS}, ${-SPAN_PLANCKS - 1})`);
  const fromSpan = SpatialAddress.fromSpanMorton(d.span.x, d.span.y, d.span.z, d.morton);
  assert.equal(a.equals(fromSpan), true);
  assert.equal(a.offset(1, -SPAN_PLANCKS, SPAN_PLANCKS + 1).equals(new SpatialAddress(0, 0, 0)), true);
  assert.throws(() => new SpatialAddress(0.5, 0, 0), TypeError);
  assert.throws(() => new SpatialAddress(2 ** 53, 0, 0), RangeError);
  const nearMax = new SpatialAddress(Number.MAX_SAFE_INTEGER, 0, 0);
  assert.throws(() => nearMax.offset(1, 0, 0), RangeError);
  const nearMin = new SpatialAddress(Number.MIN_SAFE_INTEGER, 0, 0);
  assert.throws(() => nearMin.offset(-1, 0, 0), RangeError);
  assert.throws(() => composeWorld(0, 0, 0, SPAN_MORTON_LIMIT), RangeError);
  assert.throws(() => composeWorld(0.5, 0, 0, 0), TypeError);
  assert.throws(() => mortonFromLocal(-1, 0, 0), RangeError);
  assert.throws(() => mortonFromLocal(SPAN_PLANCKS, 0, 0), RangeError);
  assert.throws(() => mortonFromLocal(0.5, 0, 0), TypeError);
  assert.throws(() => localFromMorton(-1), RangeError);
  assert.throws(() => localFromMorton(SPAN_MORTON_LIMIT), RangeError);
  assert.throws(() => localFromMorton(1.5), TypeError);
  assert.throws(() => decomposeWorld(1.5, 0, 0), TypeError);
  assert.throws(() => decomposeWorld(2 ** 53, 0, 0), RangeError);
});
