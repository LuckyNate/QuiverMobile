import test from 'node:test';
import assert from 'node:assert/strict';
import {Mixel} from '../../src/engine/core/mixel.js';
import {packMixels} from '../../src/engine/core/packer.js';
import {CHUNK} from '../../src/engine/core/planck.js';

function checkPacking({x = 0, y = 0, z = 0, w, h, l, solid, occupant = null}, mixels) {
  const cover = new Uint8Array(w * h * l);
  let coveredVolume = 0, solidCount = 0;
  for (let i = 0; i < solid.length; i++) if (solid[i]) solidCount++;
  let previousVolume = Infinity;
  for (const m of mixels) {
    assert.ok(m instanceof Mixel);
    assert.ok(Object.isFrozen(m));
    assert.equal(m.occupant, occupant);
    assert.ok(m.w > 0 && m.h > 0 && m.l > 0);
    assert.ok(m.x >= x && m.maxX <= x + w, 'inside X domain');
    assert.ok(m.y >= y && m.maxY <= y + h, 'inside Y domain');
    assert.ok(m.z >= z && m.maxZ <= z + l, 'inside Z domain');
    assert.ok(m.volume <= previousVolume, 'greedy order is non-increasing in volume');
    previousVolume = m.volume;
    coveredVolume += m.volume;
    for (let yy = m.y; yy < m.maxY; yy++) for (let zz = m.z; zz < m.maxZ; zz++) for (let xx = m.x; xx < m.maxX; xx++) {
      const i = (xx - x) + w * ((zz - z) + l * (yy - y));
      assert.equal(cover[i], 0, 'Mixels do not overlap');
      assert.equal(solid[i] ? 1 : 0, 1, 'Mixels cover no empty Planck');
      cover[i] = 1;
    }
  }
  assert.equal(coveredVolume, solidCount, 'total volume equals occupied Plancks');
  for (let i = 0; i < cover.length; i++) assert.equal(cover[i], solid[i] ? 1 : 0, 'coverage matches the mask');
}

test('packMixels validates its domain', () => {
  assert.throws(() => packMixels({w: 0, h: 1, l: 1, solid: new Uint8Array(0)}), RangeError);
  assert.throws(() => packMixels({w: 1.5, h: 1, l: 1, solid: new Uint8Array(2)}), RangeError);
  assert.throws(() => packMixels({x: 0.5, w: 1, h: 1, l: 1, solid: new Uint8Array(1)}), TypeError);
  assert.throws(() => packMixels({w: 2, h: 2, l: 2, solid: new Uint8Array(7)}), TypeError);
  assert.throws(() => packMixels({w: 2, h: 2, l: 2}), TypeError);
});

test('empty domain packs to nothing and a full domain packs to one Mixel', () => {
  assert.deepEqual(packMixels({w: 3, h: 2, l: 4, solid: new Uint8Array(24)}), []);
  const stone = {kind: 'stone'};
  const full = new Uint8Array(3 * 2 * 4).fill(1);
  const result = packMixels({x: 5, y: -2, z: 7, w: 3, h: 2, l: 4, solid: full, occupant: stone});
  assert.equal(result.length, 1);
  assert.deepEqual(result[0], new Mixel(5, -2, 7, 3, 2, 4, stone));
  assert.equal(result[0].volume, 24);
});

test('a full chunk-sized domain is one Mixel without enumerating smaller prisms', () => {
  const result = packMixels({w: CHUNK, h: CHUNK, l: CHUNK, solid: new Uint8Array(CHUNK ** 3).fill(1)});
  assert.equal(result.length, 1);
  assert.equal(result[0].volume, CHUNK ** 3);
  assert.deepEqual(result[0].meters, {x: 0.64, y: 0.64, z: 0.64}, '64 Plancks at 1 cm');
});

test('greedy packing chooses the largest volume first', () => {
  const w = 4, h = 1, l = 4;
  const solid = new Uint8Array(w * h * l);
  for (let z = 0; z < 3; z++) for (let x = 0; x < 3; x++) solid[x + w * (z + l * 0)] = 1;
  solid[3 + w * (3 + l * 0)] = 1;
  const domain = {w, h, l, solid};
  const result = packMixels(domain);
  checkPacking(domain, result);
  assert.equal(result.length, 2);
  assert.equal(result[0].volume, 9, '3 x 1 x 3 block');
  assert.deepEqual([result[0].x, result[0].y, result[0].z, result[0].w, result[0].h, result[0].l], [0, 0, 0, 3, 1, 3]);
  assert.equal(result[1].volume, 1);
  assert.deepEqual([result[1].x, result[1].y, result[1].z], [3, 0, 3]);
});

test('stepped height field packs with exact coverage and no overlaps', () => {
  const w = 12, h = 6, l = 10;
  const solid = new Uint8Array(w * h * l);
  for (let z = 0; z < l; z++) for (let x = 0; x < w; x++) {
    const top = (x * 7 + z * 5 + (x * z) % 4) % (h + 1);
    for (let y = 0; y < top; y++) solid[x + w * (z + l * y)] = 1;
  }
  const domain = {x: -3, y: 10, z: 20, w, h, l, solid, occupant: {kind: 'dirt'}};
  const result = packMixels(domain);
  assert.ok(result.length > 1);
  checkPacking(domain, result);
});

test('sparse and hollow volumes pack exactly', () => {
  const cases = [];
  {
    const w = 5, h = 5, l = 5, solid = new Uint8Array(w * h * l).fill(1);
    for (let y = 1; y < 4; y++) for (let z = 1; z < 4; z++) for (let x = 1; x < 4; x++)
      solid[x + w * (z + l * y)] = 0;
    cases.push({w, h, l, solid});
  }
  {
    const w = 7, h = 3, l = 5, solid = new Uint8Array(w * h * l);
    for (let y = 0; y < h; y++) for (let z = 0; z < l; z++) for (let x = 0; x < w; x++)
      solid[x + w * (z + l * y)] = (x + 2 * y + 3 * z) % 3 === 0 ? 1 : 0;
    cases.push({w, h, l, solid});
  }
  for (const domain of cases) {
    const result = packMixels(domain);
    assert.ok(result.length >= 1);
    checkPacking(domain, result);
  }
});

test('packing a 2 x 1 x 1 pair across a chunk boundary keeps world extents', () => {
  const w = 2, h = 1, l = 1, solid = Uint8Array.of(1, 1);
  const result = packMixels({x: CHUNK - 1, y: 1, z: 2, w, h, l, solid});
  checkPacking({x: CHUNK - 1, y: 1, z: 2, w, h, l, solid}, result);
  assert.equal(result.length, 1);
  assert.deepEqual([result[0].x, result[0].w], [CHUNK - 1, 2]);
});
