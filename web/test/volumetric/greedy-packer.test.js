import test from 'node:test';
import assert from 'node:assert/strict';
import {Mixel} from '../../src/engine/volumetric/mixel.js';
import {packMask, packExtents} from '../../src/engine/volumetric/greedy-packer.js';
import {SPATIAL} from '../../src/engine/volumetric/constants.js';

function sameOccupantValue(m, occ) {
  return m.material === occ.material && Object.is(m.state, occ.state === undefined ? null : occ.state);
}

function checkPacking({x = 0, y = 0, z = 0, w, h, l, labels, occupants}, mixels) {
  const cover = new Int8Array(w * h * l);
  let coveredVolume = 0n;
  let occupied = 0n;
  for (let i = 0; i < labels.length; i++) if (labels[i]) occupied += 1n;
  for (const m of mixels) {
    assert.ok(m instanceof Mixel);
    assert.ok(Object.isFrozen(m));
    let label = 0;
    for (let k = 0; k < occupants.length; k++)
      if (sameOccupantValue(m, occupants[k])) { label = k + 1; break; }
    assert.ok(label > 0, 'occupant is preserved');
    assert.ok(m.x >= x && m.maxX <= x + w, 'inside X domain');
    assert.ok(m.y >= y && m.maxY <= y + h, 'inside Y domain');
    assert.ok(m.z >= z && m.maxZ <= z + l, 'inside Z domain');
    coveredVolume += m.volumePL;
    for (let yy = m.y; yy < m.maxY; yy++) for (let zz = m.z; zz < m.maxZ; zz++)
      for (let xx = m.x; xx < m.maxX; xx++) {
        const i = (xx - x) + w * ((zz - z) + l * (yy - y));
        assert.equal(cover[i], 0, 'Mixels do not overlap');
        assert.equal(labels[i], label, 'Mixels keep the cell occupant');
        cover[i] = label;
      }
  }
  for (let i = 0; i < cover.length; i++)
    assert.equal(cover[i], labels[i] || 0, 'coverage matches the mask');
  assert.equal(coveredVolume, occupied, 'total volume equals occupied Plancks');
}

test('packMask validates its domain, labels and occupants', () => {
  const occ = [{material: 1}];
  assert.throws(() => packMask({w: 0, h: 1, l: 1, labels: new Uint8Array(1), occupants: occ}), RangeError);
  assert.throws(() => packMask({x: 0.5, w: 1, h: 1, l: 1, labels: new Uint8Array(1), occupants: occ}), TypeError);
  assert.throws(() => packMask({w: 2, h: 2, l: 2, labels: new Uint8Array(7), occupants: occ}), TypeError);
  assert.throws(() => packMask({w: 2, h: 1, l: 1, labels: new Int8Array([2, 0]), occupants: occ}), RangeError);
  assert.throws(() => packMask({w: 1, h: 1, l: 1, labels: new Int8Array([1]), occupants: [{}]}), TypeError);
  assert.throws(() => packMask({w: 1, h: 1, l: 1, labels: new Int8Array([1]), occupants: 'bad'}), TypeError);
  assert.deepEqual(packMask({w: 2, h: 2, l: 2, labels: new Uint8Array(8), occupants: []}), []);
});

test('packMask packs a full uniform domain to one Mixel without enumerating prisms', () => {
  const state = {kind: 'stone'};
  const occupants = [{material: 9, state}];
  const labels = new Uint8Array(3 * 2 * 4).fill(1);
  const full = packMask({x: 5, y: -2, z: 7, w: 3, h: 2, l: 4, labels, occupants});
  assert.equal(full.length, 1);
  assert.deepEqual([full[0].x, full[0].y, full[0].z, full[0].w, full[0].h, full[0].l],
    [5, -2, 7, 3, 2, 4]);
  assert.equal(full[0].material, 9);
  assert.equal(full[0].state, state);
  checkPacking({x: 5, y: -2, z: 7, w: 3, h: 2, l: 4, labels, occupants}, full);
});

test('packMask greedy packing chooses the largest volume first', () => {
  const w = 4, h = 1, l = 4;
  const labels = new Int8Array(w * h * l);
  for (let z = 0; z < 3; z++) for (let x = 0; x < 3; x++) labels[x + w * (z + l * 0)] = 1;
  labels[3 + w * (3 + l * 0)] = 1;
  const domain = {w, h, l, labels, occupants: [{material: 1}]};
  const result = packMask(domain);
  checkPacking(domain, result);
  assert.equal(result.length, 2);
  assert.equal(result[0].volumePL, 9n, '3 x 1 x 3 block wins');
  assert.deepEqual([result[0].x, result[0].y, result[0].z, result[0].w, result[0].h, result[0].l],
    [0, 0, 0, 3, 1, 3]);
  assert.equal(result[1].volumePL, 1n);
  assert.deepEqual([result[1].x, result[1].y, result[1].z], [3, 0, 3]);
});

test('packMask packs stepped, hollow and mixed labels losslessly and deterministically', () => {
  const occupants = [
    {material: 1, state: null},
    {material: 2, state: {kind: 'stone'}},
    {material: 3, state: {kind: 'moving'}}
  ];
  const stepped = new Int8Array(8 * 5 * 6);
  for (let z = 0; z < 6; z++) for (let x = 0; x < 8; x++) {
    const top = (x * 7 + z * 5 + (x * z) % 4) % 6;
    for (let y = 0; y < top; y++) stepped[x + 8 * (z + 6 * y)] = 1 + ((x + y + z) % 3);
  }
  const domain = {x: -3, y: 10, z: 20, w: 8, h: 5, l: 6, labels: stepped, occupants};
  const result = packMask(domain);
  assert.ok(result.length > 1);
  checkPacking(domain, result);
  assert.deepEqual(packMask(domain), result, 'packing is deterministic');

  let state = 7;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state;
  };
  for (let round = 0; round < 8; round++) {
    const w = 4 + next() % 3;
    const h = 3 + next() % 3;
    const l = 3 + next() % 3;
    const labels = new Int8Array(w * h * l);
    for (let i = 0; i < labels.length; i++) labels[i] = next() % (occupants.length + 1);
    const randomDomain = {
      x: -2 + next() % 5, y: 1 + next() % 4, z: -1 + next() % 4,
      w, h, l, labels, occupants
    };
    const packed = packMask(randomDomain);
    checkPacking(randomDomain, packed);
    assert.deepEqual(packMask(randomDomain), packed);
    for (const m of packed) assert.ok(m.volumePL > 0n);
  }
});

test('packExtents merges disjoint compatible extents greedily without interiors', () => {
  const state = {owner: 'soil'};
  const cells = [];
  for (let x = 0; x < 2; x++) for (let z = 0; z < 2; z++)
    cells.push(new Mixel(x, 0, z, 1, 1, 1, 1, state));
  const merged = packExtents(cells);
  assert.equal(merged.length, 1);
  assert.deepEqual([merged[0].x, merged[0].y, merged[0].z, merged[0].w, merged[0].h, merged[0].l],
    [0, 0, 0, 2, 1, 2]);
  assert.equal(merged[0].volumePL, 4n);
  assert.equal(merged[0].state, state);

  const mixed = [
    new Mixel(0, 0, 0, 1, 1, 1, 1, state),
    new Mixel(1, 0, 0, 1, 1, 1, 2, state),
    new Mixel(1, 1, 0, 1, 1, 1, 1, state)
  ];
  const kept = packExtents(mixed);
  assert.equal(kept.length, 3, 'different materials and edge contact do not merge');
  assert.equal(sameOccupantValue(kept[0], {material: 1, state}), true);

  const lShape = [
    new Mixel(0, 0, 0, 2, 1, 1, 1),
    new Mixel(0, 0, 1, 1, 1, 1, 1),
    new Mixel(1, 0, 1, 1, 1, 1, 1)
  ];
  const packedL = packExtents(lShape);
  assert.equal(packedL.length, 1, 'L cells merge after the first pair becomes a 2x1x1 bar');
  assert.deepEqual([packedL[0].w, packedL[0].h, packedL[0].l], [2, 1, 2]);

  const permuted = packExtents([...lShape].reverse());
  assert.deepEqual(permuted.map(m => [m.x, m.y, m.z, m.w, m.h, m.l]),
    packedL.map(m => [m.x, m.y, m.z, m.w, m.h, m.l]), 'packing is independent of input order');
  assert.deepEqual(packExtents([]), []);
  assert.throws(() => packExtents([new Mixel(0, 0, 0, 2, 1, 1, 1), new Mixel(1, 0, 0, 1, 1, 1, 1)]), RangeError);
  assert.throws(() => packExtents([{x: 0}]), TypeError);
});

test('packExtents handles a single huge uniform extent without dense arrays', () => {
  const edge = SPATIAL.GIGAPLANCK_PLANCKS;
  const huge = new Mixel(-edge, 0, 0, edge, edge, edge, 'stone');
  const result = packExtents([huge]);
  assert.equal(result.length, 1);
  assert.equal(result[0], huge, 'unchanged extent keeps its record');
  assert.equal(result[0].volumePL, SPATIAL.GIGAPLANCK_PLANCK_CAPACITY);
});
