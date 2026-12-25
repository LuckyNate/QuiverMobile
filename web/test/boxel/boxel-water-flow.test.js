import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLANCK_METRES, STONE_COLOR, WATER_FIXED_STEP, WATER_MAX_SUBSTEPS, WATER_MIN_HEAD
} from '../../src/engine/boxel/boxel-spec.js';
import {createTerrainField} from '../../src/engine/boxel/terrain-field.js';
import {BoxelWorld} from '../../src/engine/boxel/boxel-world.js';
import {BoxelWater} from '../../src/engine/boxel/boxel-water.js';

/** Flat 1 m high test terrain: solid up to boxel 99, air from y = 100. */
const flatCurve = {
  slopeBound: 0,
  heightMetres: () => 1,
  glsl: () => 'float terrainHeight(vec2 p) { return 1.0; }'
};
const flatWorld = () => new BoxelWorld({field: createTerrainField(PLANCK_METRES, flatCurve)});
/** First air boxel row of the flat 1 m terrain, from the world planck. */
const P = PLANCK_METRES;
const AIR_Y = Math.round(1 / P);
/** Whole boxels for a physical size in metres. */
const toBoxels = metres => Math.max(1, Math.round(metres / P));
/** Whole fixed steps for a physical time in seconds. */
const stepsFor = seconds => Math.max(1, Math.ceil(seconds / WATER_FIXED_STEP));

/** Run fixed steps until no transfer happens for `quiet` steps in a row. */
function settle(water, quiet = 20, maxSteps = 5000) {
  let steps = 0;
  while (steps < maxSteps && !water.asleep) {
    const ev = water.step(WATER_FIXED_STEP);
    steps++;
    if (ev.asleep) break;
  }
  return steps;
}

/** Sorted snapshot of all wet cells as "x,y,z" strings, with the exact unit count. */
function occupancy(water) {
  const cells = [];
  for (const b of water.boxes.values()) {
    for (let y = b.y; y < b.y + b.h; y++) for (let z = b.z; z < b.z + b.l; z++) for (let x = b.x; x < b.x + b.w; x++)
      cells.push(x + ',' + y + ',' + z);
  }
  cells.sort();
  return cells;
}

test('W2 constants and step validation: fixed step, head threshold and dt rules', () => {
  assert.equal(WATER_FIXED_STEP, 1 / 60);
  assert.equal(WATER_MAX_SUBSTEPS, 4);
  assert.equal(WATER_MIN_HEAD, 2);
  const water = new BoxelWater({world: flatWorld()});
  assert.throws(() => water.step(-1), RangeError);
  assert.throws(() => water.step(NaN), RangeError);
  const ev = water.step(0);
  assert.equal(ev.steps, 0);
  assert.equal(ev.changed, false);
  assert.equal(water.step(0.05).steps, 3, '0.05 s runs three fixed steps');
  const big = water.step(1);
  assert.equal(big.steps, WATER_MAX_SUBSTEPS, 'a long dt is capped per call');
  assert.ok(water.remainder > 0, 'unstepped time stays in the remainder');
  let count = 0;
  while (water.remainder >= WATER_FIXED_STEP - 1e-9 && count < 100) { water.step(0); count++; }
  assert.ok(water.remainder < WATER_FIXED_STEP, 'the remainder catches up without dropping time');
});

test('sub-Planck fall residual accumulates and releases exactly one Planck', () => {
  const world = flatWorld();
  const water = new BoxelWater({world});
  const stepRes = 9.81 * WATER_FIXED_STEP * WATER_FIXED_STEP / P;
  const y0 = AIR_Y + toBoxels(0.5);
  water.addBox({x: 0, y: y0, z: 0, w: 1, h: 1, l: 1});
  assert.equal(water.units, 1);
  let total = 0, releaseStep = -1;
  const maxSteps = Math.ceil((-1 + Math.sqrt(1 + 8 / stepRes)) / 2) + 2;
  for (let i = 1; i <= maxSteps; i++) {
    const ev = water.step(WATER_FIXED_STEP);
    total += i * stepRes;
    const moved = Math.floor(total + 1e-9);
    if (i === 1) {
      assert.equal(ev.steps, 1);
      assert.equal(ev.transfers, 0, 'first step: sub-Planck motion only');
      assert.equal(ev.unitsMoved, 0);
      assert.equal(water.boxes.get(1).y, y0);
      assert.ok(Math.abs(water.fallResidualAt(0, 0) - stepRes) < 1e-9, 'residual after one step');
    }
    if (ev.transfers > 0) {
      releaseStep = i;
      assert.equal(ev.transfers, moved, 'exactly the accumulated whole Plancks move');
      assert.equal(ev.unitsMoved, moved);
      assert.equal(water.units, 1, 'the count stays exact');
      const box = [...water.boxes.values()][0];
      assert.equal(box.y, y0 - moved);
      const expected = total - moved;
      assert.ok(Math.abs(water.fallResidualAt(0, 0) - expected) < 1e-9, 'residual keeps the fraction');
      break;
    } else {
      assert.equal(water.boxes.get(1).y, y0, 'no move before a whole Planck accumulates');
      assert.ok(Math.abs(water.fallResidualAt(0, 0) - total) < 1e-9, 'sub-Planck residual accumulates');
    }
  }
  assert.ok(releaseStep > 1, 'a transfer needs several sub-Planck steps');
});

test('a released water block falls onto terrain and spreads with an exact count', () => {
  const world = flatWorld();
  const water = new BoxelWater({world});
  const W = toBoxels(0.08), H = toBoxels(0.04), D = toBoxels(0.08);
  const DROP_Y = AIR_Y + toBoxels(0.1);
  water.addBox({x: 0, y: DROP_Y, z: 0, w: W, h: H, l: D});
  const START = W * H * D;
  assert.equal(water.units, START);
  let fell = false, sawTransfer = false, prevY = DROP_Y;
  const settleSteps = stepsFor(8);
  for (let i = 0; i < settleSteps; i++) {
    const ev = water.step(WATER_FIXED_STEP);
    assert.equal(water.units, START, 'exact count at every step');
    assert.equal(ev.units, START);
    if (ev.transfers > 0) sawTransfer = true;
    // No pair of boxes overlaps, and no water sits inside terrain.
    const boxes = [...water.boxes.values()];
    for (let a = 0; a < boxes.length; a++) {
      for (let b = a + 1; b < boxes.length; b++) {
        const p = boxes[a], q = boxes[b];
        assert.ok(!(p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h &&
          p.z < q.z + q.l && q.z < p.z + p.l), 'boxes never overlap');
      }
      assert.ok(boxes[a].y >= AIR_Y, 'water never enters the ground');
    }
    const minY = Math.min(...boxes.map(b => b.y));
    if (minY < prevY) fell = true;
    prevY = minY;
  }
  assert.ok(sawTransfer, 'the block moved');
  assert.ok(fell, 'the block fell');
  // The block has settled into a stable mound on the flat ground: the footprint
  // grew, every cell rests on ground or water, and the pile is only a few
  // Plancks tall (a one-Planck head step does not flow under WATER_MIN_HEAD).
  const cells = occupancy(water);
  const pileRows = H;
  assert.equal(cells.length, START);
  for (const c of cells) {
    const [x, y, z] = c.split(',').map(Number);
    assert.ok(y >= AIR_Y && y < AIR_Y + pileRows, 'the pile is no taller than the dropped block');
    assert.ok(y === AIR_Y || water.waterAt(x, y - 1, z), 'no cell floats: each rests on ground or water');
  }
  const xs = cells.map(c => +c.split(',')[0]), zs = cells.map(c => +c.split(',')[2]);
  const spanX = Math.max(...xs) - Math.min(...xs) + 1, spanZ = Math.max(...zs) - Math.min(...zs) + 1;
  assert.ok(spanX > W || spanZ > D, 'the water spread wider than the dropped block');
  // More steps do not move it again.
  for (let i = 0; i < 30; i++) assert.equal(water.step(WATER_FIXED_STEP).transfers, 0, 'settled water stays still');
  assert.equal(water.units, START);
});

test('a pool in a walled basin settles and stays still for 10,000 steps', () => {
  const world = flatWorld();
  const BASIN = toBoxels(0.04), WALL = toBoxels(0.05);
  const COL = toBoxels(0.02), COL_H = toBoxels(0.03);
  // Stone walls around the basin interior, taller than the water.
  for (let x = -1; x <= BASIN; x++) for (let z = -1; z <= BASIN; z++) {
    if (x >= 0 && x < BASIN && z >= 0 && z < BASIN) continue;
    for (let y = AIR_Y; y < AIR_Y + WALL; y++) world.setVoxel(x, y, z, STONE_COLOR);
  }
  const water = new BoxelWater({world, cellBoxels: 4});
  // A tall corner column that must find its level inside the basin.
  water.addBox({x: 0, y: AIR_Y, z: 0, w: COL, h: COL_H, l: COL});
  const UNITS = COL * COL * COL_H;
  assert.equal(water.units, UNITS);
  assert.throws(() => water.addBox({x: 0, y: AIR_Y + COL_H - 1, z: 0, w: 1, h: 1, l: 1}), /overlaps water/);
  settle(water);
  assert.equal(water.units, UNITS);
  const settled = occupancy(water);
  assert.ok(settled.every(c => {
    const [x, y, z] = c.split(',').map(Number);
    return x >= 0 && x < BASIN && z >= 0 && z < BASIN && y >= AIR_Y && y < AIR_Y + BASIN;
  }), 'all water stays inside the basin');
  const revision = water.revision;
  for (let i = 0; i < 10000; i++) {
    const ev = water.step(WATER_FIXED_STEP);
    assert.equal(ev.transfers, 0, 'settled pool: no transfer in 10,000 steps');
  }
  assert.equal(water.units, UNITS);
  assert.equal(water.revision, revision);
  assert.deepEqual(occupancy(water), settled, 'no cell loses or gains water');
});

test('a full closed container rejects more water and impossible transfers', () => {
  const world = flatWorld();
  const CAVITY = toBoxels(0.2), CAV_H = toBoxels(0.15);
  const X0 = toBoxels(2.5), CY = AIR_Y - toBoxels(1);
  // A sealed cavity fully inside the solid ground (flat top is AIR_Y - 1).
  for (let y = CY; y < CY + CAV_H; y++) for (let z = X0; z < X0 + CAVITY; z++) for (let x = X0; x < X0 + CAVITY; x++)
    world.setVoxel(x, y, z, 0);
  const water = new BoxelWater({world, cellBoxels: 4});
  const id = water.addBox({x: X0, y: CY, z: X0, w: CAVITY, h: CAV_H, l: CAVITY});
  const UNITS = CAVITY * CAV_H * CAVITY;
  assert.equal(id, 1);
  assert.equal(water.units, UNITS);
  // The cavity is full: no more water fits anywhere inside it.
  assert.throws(() => water.addBox({x: X0, y: CY, z: X0, w: 1, h: 1, l: 1}), /overlaps water/);
  assert.throws(() => water.addBox({x: X0, y: CY + 1, z: X0 + CAVITY - 1, w: 1, h: 1, l: 1}), /overlaps water/);
  // Solid cells outside the cavity reject water too.
  assert.throws(() => water.addBox({x: X0 + CAVITY, y: CY + 1, z: X0, w: 1, h: 1, l: 1}), /overlaps solid/);
  // Nothing moves: the cavity is sealed on every side and has no air space.
  const sealedSteps = stepsFor(10);
  for (let i = 0; i < sealedSteps; i++) assert.equal(water.step(WATER_FIXED_STEP).transfers, 0);
  assert.equal(water.units, UNITS);
  assert.equal(water.boxes.size, 1);
  assert.equal(water.boxes.get(1).x, X0);
  // An impossible displacement (move water into solid or into occupied water) is rejected
  // and leaves the store unchanged.
  const revision = water.revision;
  assert.equal(water.transfer({x: X0, y: CY, z: X0, w: 1, h: 1, l: 1}, {x: X0 + CAVITY, y: CY + 1, z: X0, w: 1, h: 1, l: 1}), false,
    'transfer into solid is rejected');
  assert.equal(water.transfer({x: X0, y: CY, z: X0, w: 1, h: 1, l: 1}, {x: X0 + 1, y: CY + 1, z: X0 + 1, w: 1, h: 1, l: 1}), false,
    'transfer into occupied water is rejected');
  assert.equal(water.transfer({x: X0, y: CY, z: X0, w: 1, h: 1, l: 1}, {x: X0 + 1, y: CY, z: X0, w: 1, h: 1, l: 1}), false,
    'transfer with no air destination is rejected');
  assert.equal(water.units, UNITS);
  assert.equal(water.revision, revision);
  assert.throws(() => water.transfer({x: X0, y: CY, z: X0, w: 1, h: 1, l: 1}, {x: X0 + CAVITY, y: CY + 1, z: X0, w: 2, h: 1, l: 1}),
    RangeError, 'a transfer must move equal volumes');
});

test('a one-Planck film on flat ground is stable; a two-layer column spreads to one', () => {
  const world = flatWorld();
  const water = new BoxelWater({world});
  // One film cell on flat ground: head difference 1 Planck is below WATER_MIN_HEAD.
  water.addBox({x: 0, y: AIR_Y, z: 0, w: 1, h: 1, l: 1});
  const filmSteps = stepsFor(2);
  for (let i = 0; i < filmSteps; i++) assert.equal(water.step(WATER_FIXED_STEP).transfers, 0, 'a film cell does not spread');
  assert.equal(water.units, 1);
  // A two-layer column beside it: the head of 2 drives the top cell sideways in W3
  // (pressure flow in every direction), then it falls to the ground.
  const COLUMN_Z = toBoxels(0.15);
  water.addBox({x: 0, y: AIR_Y, z: COLUMN_Z, w: 1, h: 2, l: 1});
  settle(water);
  assert.equal(water.units, 3);
  assert.equal(water.waterAt(0, AIR_Y, 0), true);
  assert.equal(water.waterAt(0, AIR_Y, COLUMN_Z), true, 'lower layer stays');
  const sides = [[-1, AIR_Y, COLUMN_Z], [1, AIR_Y, COLUMN_Z], [0, AIR_Y, COLUMN_Z - 1], [0, AIR_Y, COLUMN_Z + 1]];
  assert.equal(sides.filter(c => water.waterAt(c[0], c[1], c[2])).length, 1, 'top layer moved one cell sideways and landed');
  assert.equal(water.waterAt(0, AIR_Y + 1, COLUMN_Z), false, 'no water floats');
  assert.equal(water.boxes.size, 2, 'the moved cell merged with the lower layer into one box');
  for (let i = 0; i < stepsFor(1); i++) assert.equal(water.step(WATER_FIXED_STEP).transfers, 0, 'level water stays still');
});
