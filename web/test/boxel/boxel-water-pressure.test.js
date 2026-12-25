import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLANCK_METRES, STONE_COLOR, WATER_FIXED_STEP, WATER_DENSITY, WATER_PRESSURE_LAYER_METRES, WATER_PRESSURE_LAYER_BOXELS,
  WATER_PRESSURE_MAX_ITERATIONS, WATER_PRESSURE_TOLERANCE, WATER_REST_SPEED, WATER_SLEEP_STEPS,
  WATER_VISCOSITY, WATER_WALL_FRICTION, WATER_MIN_HEAD, TILE_CELLS
} from '../../src/engine/boxel/boxel-spec.js';
import {createTerrainField} from '../../src/engine/boxel/terrain-field.js';
import {BoxelWorld} from '../../src/engine/boxel/boxel-world.js';
import {BoxelWater} from '../../src/engine/boxel/boxel-water.js';

/** Flat 1 m high test terrain: solid up to AIR_Y - 1, air from AIR_Y. */
const flatCurve = {
  slopeBound: 0,
  heightMetres: () => 1,
  glsl: () => 'float terrainHeight(vec2 p) { return 1.0; }'
};
const flatWorld = () => new BoxelWorld({field: createTerrainField(PLANCK_METRES, flatCurve)});
/** Boxel edge from the boxel definition; all test lengths are physical metres. */
const P = PLANCK_METRES;
/** First air boxel row of the flat 1 m terrain, from the world planck. */
const AIR_Y = Math.round(1 / P);
/** Whole boxels for a physical size in metres. */
const toBoxels = metres => Math.round(metres / P);
/** Row at a height above the flat 1 m floor, converted from metres with the planck. */
const R = metres => AIR_Y + toBoxels(metres);
/** Momentum tolerance from one water boxel mass. */
const MOMENTUM_EPS = 1e-8 * WATER_DENSITY * P ** 3;
/** Whole fixed steps for a physical time in seconds. */
const stepsFor = seconds => Math.max(1, Math.ceil(seconds / WATER_FIXED_STEP));

/** Sorted snapshot of all wet cells as "x,y,z" strings; exact unit count. */
function occupancy(water) {
  const cells = [];
  for (const b of water.boxes.values()) {
    for (let y = b.y; y < b.y + b.h; y++) for (let z = b.z; z < b.z + b.l; z++) for (let x = b.x; x < b.x + b.w; x++)
      cells.push(x + ',' + y + ',' + z);
  }
  cells.sort();
  return cells;
}

/** Run fixed steps until the water sleeps; returns the step count. */
function runUntilAsleep(water, maxSteps = 5000) {
  for (let i = 0; i < maxSteps; i++) {
    const ev = water.step(WATER_FIXED_STEP);
    if (ev.asleep) return i + 1;
  }
  return maxSteps;
}

/** Build stone walls around the interior x 0..w-1, z 0..l-1 from AIR_Y up. */
function addWalls(world, w, l, height) {
  for (let x = -1; x <= w; x++) for (let z = -1; z <= l; z++) {
    if (x >= 0 && x < w && z >= 0 && z < l) continue;
    for (let y = AIR_Y; y < AIR_Y + height; y++) world.setVoxel(x, y, z, STONE_COLOR);
  }
}

/** Max difference between exact momentum and the gravity + boundary + external ledger. */
function ledgerError(water) {
  const m = water.momentum(), l = water.ledger;
  return Math.max(...m.map((v, j) => Math.abs(v - (l.gravity[j] + l.boundary[j] + l.external[j]))));
}

/** Momentum tolerance from one boxel mass plus a relative part of the momentum. */
function ledgerTolerance(water) {
  return MOMENTUM_EPS + 1e-12 * Math.max(...water.momentum().map(Math.abs));
}

/** Height of water above the AIR_Y floor in each column of a 1-cell-wide tank. */
function tankHeights(water, length) {
  const h = new Array(length).fill(0);
  for (const b of water.boxes.values()) {
    for (let x = b.x; x < b.x + b.w; x++) if (x >= 0 && x < length) h[x] = Math.max(h[x], b.y + b.h - AIR_Y);
  }
  return h;
}

test('W3 constants and solver record: a level pool stays level at rest with no drift', () => {
  assert.equal(WATER_DENSITY, 1000);
  assert.equal(WATER_PRESSURE_LAYER_BOXELS, Math.max(1, Math.round(WATER_PRESSURE_LAYER_METRES / PLANCK_METRES)));
  assert.equal(WATER_PRESSURE_MAX_ITERATIONS, 200);
  assert.equal(WATER_PRESSURE_TOLERANCE, 1e-7);
  assert.equal(WATER_REST_SPEED, 1e-3);
  assert.equal(WATER_SLEEP_STEPS, 2);
  assert.equal(WATER_VISCOSITY, 0.2);
  assert.equal(WATER_WALL_FRICTION, 20);

  const world = flatWorld();
  const POOL_W = toBoxels(0.3), POOL_D = toBoxels(0.3), POOL_H = toBoxels(0.15);
  const UNITS = POOL_W * POOL_D * POOL_H;
  addWalls(world, POOL_W, POOL_D, toBoxels(0.35));
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 0, y: AIR_Y, z: 0, w: POOL_W, h: POOL_H, l: POOL_D});
  assert.equal(water.units, UNITS);
  const first = water.step(WATER_FIXED_STEP);
  assert.equal(first.steps, 1);
  assert.equal(first.transfers, 0);
  assert.ok(first.iterations >= 1, 'the pressure solver runs on the open pool');
  assert.ok(Number.isFinite(first.pressureResidual) && first.pressureResidual <= WATER_PRESSURE_TOLERANCE,
    'relative pressure residual within tolerance');
  assert.equal(first.meanSpeed, 0);
  assert.equal(first.maxSpeed, 0);
  assert.equal(first.solidMoves.applied, 0);
  assert.equal(first.solidMoves.rejected, 0);
  assert.deepEqual(water.pressureInfo, {
    residual: first.pressureResidual, iterations: first.iterations, nodes: 1, faces: 0, open: 1
  });
  const revision = water.revision;
  for (let i = 0; i < stepsFor(120); i++) {
    const ev = water.step(WATER_FIXED_STEP);
    assert.equal(ev.transfers, 0, 'no transfer during a long rest');
    assert.equal(ev.meanSpeed, 0);
    assert.equal(ev.maxSpeed, 0);
  }
  assert.equal(water.units, UNITS);
  assert.equal(water.revision, revision);
  assert.equal(water.asleep, true);
  assert.ok(water.momentum().every(v => Math.abs(v) < 1e-12), 'no numerical current at rest');
  const cells = occupancy(water);
  assert.equal(cells.length, UNITS);
  assert.ok(cells.every(c => +c.split(',')[1] >= AIR_Y && +c.split(',')[1] <= AIR_Y + POOL_H - 1), 'the pool surface stays level');
  assert.equal(water.boxes.size, 1);
});

test('layered pressure splits a tall box into pressure layers and holds it at rest', () => {
  const world = flatWorld();
  const W = toBoxels(0.1), H = toBoxels(2.25);
  const UNITS = W * W * H;
  const NODES = Math.ceil(H / WATER_PRESSURE_LAYER_BOXELS);
  addWalls(world, W, W, toBoxels(2.75));
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 0, y: AIR_Y, z: 0, w: W, h: H, l: W});
  assert.equal(water.units, UNITS);
  const ev = water.step(WATER_FIXED_STEP);
  assert.equal(ev.transfers, 0);
  assert.equal(water.pressureInfo.nodes, NODES, 'the tall box splits into pressure layers');
  assert.equal(water.pressureInfo.faces, NODES - 1, 'faces join the layers');
  assert.equal(water.pressureInfo.open, NODES);
  assert.ok(ev.iterations >= 2);
  assert.ok(ev.pressureResidual <= WATER_PRESSURE_TOLERANCE);
  assert.equal(ev.maxSpeed, 0);
  runUntilAsleep(water);
  assert.equal(water.asleep, true);
  assert.equal(water.units, UNITS);
  assert.equal(water.boxes.size, 1);
  assert.ok(water.momentum().every(v => Math.abs(v) < 1e-12));
});

test('a released block forms a dam-break wave that travels across a tank and reflects', () => {
  const L = toBoxels(0.3), H = toBoxels(0.14);
  const DAM_W = toBoxels(0.06), DAM_H = toBoxels(0.08);
  const NEAR_W = toBoxels(0.06), FAR_W = toBoxels(0.06);
  const FRONT_X = toBoxels(0.2), WALL_X = L - toBoxels(0.02);
  const UNITS = DAM_W * DAM_H;
  const HOLD = UNITS / 12, PILE = UNITS / 5, DRAIN = UNITS / 12;
  const REBOUND = UNITS / 4, REBOUND_LOW = UNITS * 5 / 24;
  const FRONT_LIMIT = stepsFor(5), WALL_LIMIT = stepsFor(10), RUN = stepsFor(12);
  const world = flatWorld();
  for (let x = -1; x <= L; x++) for (let z = -1; z <= 1; z++) for (let y = AIR_Y; y < AIR_Y + H; y++) {
    const inside = x >= 0 && x < L && z === 0;
    if (!inside) world.setVoxel(x, y, z, STONE_COLOR);
  }
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 0, y: AIR_Y, z: 0, w: DAM_W, h: DAM_H, l: 1});
  assert.equal(water.units, UNITS);
  let frontArrival = -1;          // first step with water at x >= FRONT_X
  let wallArrival = -1;           // first step with water at WALL_X
  let nearAtWall = 0, nearVolAtWall = 0, sawNotFlat = false;
  let farMax = 0, farDrop = false, farPeak = 0;
  let nearVolMin = Infinity, nearVolRebound = 0, nearRebound = false;
  for (let i = 0; i < RUN; i++) {
    const ev = water.step(WATER_FIXED_STEP);
    assert.equal(water.units, UNITS, 'exact count at every step');
    assert.ok(ledgerError(water) < ledgerTolerance(water), 'momentum ledger stays exact');
    const h = tankHeights(water, L);
    const front = h.reduce((m, v, x) => (v > 0 ? x : m), -1);
    const nearVol = h.slice(0, NEAR_W).reduce((a, b) => a + b, 0);
    const farVol = h.slice(L - FAR_W, L).reduce((a, b) => a + b, 0);
    if (frontArrival < 0 && front >= FRONT_X) frontArrival = i;
    if (wallArrival < 0 && h[WALL_X] > 0) {
      wallArrival = i;
      nearAtWall = h[1];
      nearVolAtWall = nearVol;
      // The wave reached the far end while the dam side still holds depth.
      if (h[1] >= 1 && nearVol >= HOLD) sawNotFlat = true;
    }
    if (wallArrival >= 0) {
      farMax = Math.max(farMax, farVol);
      if (farMax >= PILE && farVol <= farMax - DRAIN) farDrop = true;
      if (farVol > farPeak) farPeak = farVol;
      if (nearVol < nearVolMin) { nearVolMin = nearVol; nearRebound = false; }
      if (nearVol >= REBOUND && nearVolMin <= REBOUND_LOW) nearRebound = true;
      if (nearRebound) nearVolRebound = Math.max(nearVolRebound, nearVol);
    }
  }
  assert.ok(frontArrival > 0 && frontArrival < FRONT_LIMIT, 'the wave front travels across the tank');
  assert.ok(wallArrival > frontArrival && wallArrival < WALL_LIMIT, 'the wave reaches the far wall later');
  assert.ok(sawNotFlat, 'the dam side still holds water when the wave arrives: no instant flattening');
  assert.ok(nearVolAtWall >= HOLD, 'the dam side still holds water at arrival');
  assert.ok(farPeak >= PILE, 'water piles up against the far wall');
  assert.ok(farDrop, 'the pile at the far wall drains back');
  assert.ok(nearRebound && nearVolRebound >= REBOUND, 'the reflected wave returns to the dam side');
  assert.ok(nearAtWall >= 1);
  for (let i = 0; i < 3; i++) assert.ok(Number.isFinite(water.step(WATER_FIXED_STEP).iterations));
});

test('momentum ledger: exact momentum equals gravity plus boundary impulses', () => {
  const world = flatWorld();
  const water = new BoxelWater({world, cellBoxels: 4});
  const BW = toBoxels(0.08), BH = toBoxels(0.04), BD = toBoxels(0.08);
  const UNITS = BW * BH * BD;
  water.addBox({x: 0, y: R(0.1), z: 0, w: BW, h: BH, l: BD});
  const unit = WATER_DENSITY * P * P * P;
  let sawBoundary = false, activeSteps = 0;
  const settleSteps = stepsFor(10);
  for (let i = 0; i < settleSteps; i++) {
    const ev = water.step(WATER_FIXED_STEP);
    activeSteps += ev.steps;
    assert.equal(water.units, UNITS);
    assert.ok(ledgerError(water) < ledgerTolerance(water), 'ledger invariant at every step');
    if (Math.abs(water.ledger.boundary[1]) > WATER_DENSITY * P ** 3 * 0.05) sawBoundary = true;
    assert.ok(water.ledger.gravity[1] <= 0, 'gravity impulse points down');
    if (ev.asleep) break;
  }
  assert.ok(sawBoundary, 'the ground reaction is recorded in the boundary ledger');
  assert.equal(water.asleep, true, 'the dropped block settles within the physical step budget');
  assert.ok(water.momentum().every(v => Math.abs(v) < MOMENTUM_EPS), 'settled water has no momentum left');
  // Total gravity impulse equals minus the weight of the water times g and active time.
  const g = 9.81;
  const expected = -(UNITS * unit) * g * (activeSteps * WATER_FIXED_STEP);
  assert.ok(Math.abs(water.ledger.gravity[1] - expected) < 1e-9 * Math.abs(expected), 'gravity ledger matches m g t');
  assert.ok(water.ledger.boundary[1] > 0, 'the ground pushes up');
  assert.ok(Math.abs(ledgerError(water)) < ledgerTolerance(water));
  // Sleeping water does not add gravity impulse.
  const frozen = water.ledger.gravity[1];
  water.step(WATER_FIXED_STEP);
  assert.equal(water.ledger.gravity[1], frozen);
});

test('a scripted stone displaces exactly the water it enters, with valid occupancy elsewhere', () => {
  const TANK = toBoxels(0.06), WATER_H = toBoxels(0.02);
  const MOVE_W = WATER_H, STONE_W = 1, STONE_H = (MOVE_W * WATER_H) / STONE_W;
  const STONE_Y = AIR_Y + 3;
  const UNITS = TANK * TANK * WATER_H;
  const MOVED_UNITS = MOVE_W * WATER_H * TANK;
  const world = flatWorld();
  addWalls(world, TANK, TANK, STONE_H + 3);
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 0, y: AIR_Y, z: 0, w: TANK, h: WATER_H, l: TANK});
  const before = occupancy(water);
  assert.equal(before.length, UNITS);
  const move = {
    from: {x: -1, y: STONE_Y, z: 0, w: STONE_W, h: STONE_H, l: TANK},
    to: {x: 0, y: AIR_Y, z: 0, w: MOVE_W, h: WATER_H, l: TANK}
  };
  const ev = water.step(WATER_FIXED_STEP, {solidMoves: [move]});
  assert.deepEqual(ev.solidMoves, {applied: 1, rejected: 0});
  assert.equal(ev.changed, true);
  assert.equal(water.units, UNITS, 'the displaced water is exactly the water that moved');
  for (let z = 0; z < TANK; z++) for (let y = STONE_Y; y < STONE_Y + STONE_H; y++) assert.equal(world.colorAt(-1, y, z), 0, 'the stone left its old cells');
  for (let z = 0; z < TANK; z++) for (let y = AIR_Y; y < AIR_Y + WATER_H; y++) for (let x = 0; x < MOVE_W; x++) {
    assert.equal(world.colorAt(x, y, z), STONE_COLOR, 'the stone fills its new cells');
    assert.equal(water.waterAt(x, y, z), false, 'no water inside the stone');
  }
  const after = occupancy(water);
  assert.equal(after.length, UNITS);
  const beforeSet = new Set(before);
  const moved = after.filter(c => !beforeSet.has(c));
  assert.equal(moved.length, MOVED_UNITS, 'exactly the displaced addresses are requested again');
  for (const c of moved) {
    const [x, y, z] = c.split(',').map(Number);
    assert.ok(world.colorAt(x, y, z) === 0, 'new water sits in air');
    assert.ok(x >= 0 && x < TANK && z >= 0 && z < TANK && y >= AIR_Y && y < R(0.07), 'new water stays inside the basin');
    const touches = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
      .some(([dx, dy, dz]) => beforeSet.has((x + dx) + ',' + (y + dy) + ',' + (z + dz)));
    assert.ok(touches, 'new water touches the water body it came from');
  }
  for (const c of after) {
    const [x, y, z] = c.split(',').map(Number);
    assert.equal(world.colorAt(x, y, z), 0, 'water never overlaps the stone');
  }
  for (let i = 0; i < stepsFor(5); i++) {
    const e = water.step(WATER_FIXED_STEP);
    assert.equal(water.units, UNITS);
    assert.deepEqual(e.solidMoves, {applied: 0, rejected: 0});
  }
  for (const c of occupancy(water)) {
    const [x, y, z] = c.split(',').map(Number);
    assert.equal(world.colorAt(x, y, z), 0, 'water never overlaps the stone after settling');
  }
});

test('a fully sealed full container rejects impossible displacement and malformed moves throw', () => {
  const X0 = toBoxels(2.5), CAV = toBoxels(0.2), CAV_H = toBoxels(0.15);
  const BASE = R(-1.0);
  const UNITS = CAV * CAV * CAV_H;
  const world = flatWorld();
  for (let y = BASE; y < BASE + CAV_H; y++) for (let z = X0; z < X0 + CAV; z++) for (let x = X0; x < X0 + CAV; x++) world.setVoxel(x, y, z, 0);
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: X0, y: BASE, z: X0, w: CAV, h: CAV_H, l: CAV});
  const before = occupancy(water);
  const revision = water.revision;
  const impossible = {
    from: {x: X0, y: R(-0.75), z: X0, w: 2, h: 2, l: 2},
    to: {x: X0, y: BASE, z: X0, w: 2, h: 2, l: 2}
  };
  const ev = water.step(WATER_FIXED_STEP, {solidMoves: [impossible]});
  assert.deepEqual(ev.solidMoves, {applied: 0, rejected: 1});
  assert.equal(ev.changed, false);
  assert.equal(water.units, UNITS);
  assert.equal(water.revision, revision);
  assert.deepEqual(occupancy(water), before, 'no water disappears or moves');
  assert.equal(world.colorAt(X0, BASE, X0), 0, 'the sealed cavity stays open inside');
  assert.notEqual(world.colorAt(X0, R(-0.75), X0), 0, 'the stone stays in the solid ground');
  // A move from air into the sealed cavity is infeasible too.
  const fromAir = {
    from: {x: 0, y: R(0.25), z: 0, w: 1, h: 1, l: 1},
    to: {x: X0 + 1, y: R(-0.9), z: X0 + 1, w: 1, h: 1, l: 1}
  };
  const ev2 = water.step(WATER_FIXED_STEP, {solidMoves: [fromAir]});
  assert.deepEqual(ev2.solidMoves, {applied: 0, rejected: 1});
  assert.equal(water.units, UNITS);
  // Malformed input throws before any change.
  assert.throws(() => water.step(WATER_FIXED_STEP, {solidMoves: 'stone'}), TypeError);
  assert.throws(() => water.step(WATER_FIXED_STEP, {solidMoves: [null]}), TypeError);
  assert.throws(() => water.step(WATER_FIXED_STEP, {solidMoves: [{
    from: {x: X0, y: R(-0.75), z: X0, w: 0.5, h: 2, l: 2}, to: {x: X0, y: BASE, z: X0, w: 2, h: 2, l: 2}
  }]}), RangeError);
  assert.throws(() => water.step(WATER_FIXED_STEP, {solidMoves: [{
    from: {x: X0, y: R(-0.75), z: X0, w: 2, h: 2, l: 2}, to: {x: X0, y: BASE, z: X0, w: 2, h: 1, l: 2}
  }]}), RangeError);
  assert.throws(() => water.step(WATER_FIXED_STEP, {solidMoves: [{
    from: {x: X0, y: R(-0.75), z: X0, w: 2, h: 2, l: 2}, to: {x: X0 + 1, y: R(-0.75), z: X0, w: 2, h: 2, l: 2}
  }]}), RangeError);
  assert.equal(water.units, UNITS);
  assert.equal(water.revision, revision);
});

test('water flows under an obstacle through a gap, around a pillar, and stays in a submerged cavity', () => {
  // A tank with a wall and a gap under it.
  const L = toBoxels(0.7), H = toBoxels(0.6);
  const POOL_W = toBoxels(0.2), POOL_H = toBoxels(0.25);
  const WALL_X = toBoxels(0.3), GAP = Math.max(WATER_MIN_HEAD, toBoxels(0.1));
  const RIGHT_X = toBoxels(0.4), FAR_X = toBoxels(0.45);
  const UNITS = POOL_W * POOL_H;
  const world = flatWorld();
  for (let x = -1; x <= L; x++) for (let z = -1; z <= 1; z++) for (let y = AIR_Y; y < AIR_Y + H; y++) {
    const inside = x >= 0 && x < L && z === 0;
    if (!inside) world.setVoxel(x, y, z, STONE_COLOR);
  }
  for (let y = AIR_Y + GAP; y < AIR_Y + H; y++) world.setVoxel(WALL_X, y, 0, STONE_COLOR);
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 0, y: AIR_Y, z: 0, w: POOL_W, h: POOL_H, l: 1});
  let rightStep = -1;
  for (let i = 0; i < stepsFor(10); i++) {
    const ev = water.step(WATER_FIXED_STEP);
    assert.equal(water.units, UNITS, 'exact count at every step');
    if (i % 50 === 0) {
      for (const c of occupancy(water)) {
        const [x, y, z] = c.split(',').map(Number);
        assert.equal(world.colorAt(x, y, z), 0, 'water never enters the wall');
      }
    }
    if (rightStep < 0 && (water.waterAt(RIGHT_X, AIR_Y, 0) || water.waterAt(RIGHT_X, AIR_Y + 1, 0) || water.waterAt(FAR_X, AIR_Y, 0))) rightStep = i;
    if (rightStep >= 0 && i > rightStep + stepsFor(2.5)) break;
  }
  assert.ok(rightStep >= 0 && rightStep < stepsFor(8), 'water passes through the gap under the wall');
  const right = occupancy(water).filter(c => +c.split(',')[0] > WALL_X);
  assert.ok(right.length >= WATER_MIN_HEAD, 'a body of water collects on the far side');

  // A pillar in the middle of a walled basin: water flows around it and fills both sides.
  const w2 = flatWorld();
  const PILLAR_L = toBoxels(0.55), PILLAR_W = toBoxels(0.25), PILLAR_H = toBoxels(0.45);
  const PILLAR_X = toBoxels(0.25), PILLAR_Z0 = toBoxels(0.05), PILLAR_Z1 = toBoxels(0.15);
  const POOL_W2 = toBoxels(0.2), POOL_H2 = toBoxels(0.25), POOL_L2 = toBoxels(0.25);
  const PROBE_X = toBoxels(0.4);
  addWalls(w2, PILLAR_L, PILLAR_W, PILLAR_H);
  for (let y = AIR_Y; y < AIR_Y + POOL_H2; y++) for (let z = PILLAR_Z0; z <= PILLAR_Z1; z++) w2.setVoxel(PILLAR_X, y, z, STONE_COLOR);
  const p2 = new BoxelWater({world: w2, cellBoxels: 4});
  p2.addBox({x: 0, y: AIR_Y, z: 0, w: POOL_W2, h: POOL_H2, l: POOL_L2});
  let behindStep = -1;
  for (let i = 0; i < stepsFor(10); i++) {
    p2.step(WATER_FIXED_STEP);
    if (behindStep < 0 && p2.waterAt(PROBE_X, AIR_Y, 0) && p2.waterAt(PROBE_X, AIR_Y, POOL_L2 - 1)) behindStep = i;
  }
  assert.ok(behindStep >= 0, 'water flows around the pillar on both sides');
  assert.equal(p2.units, POOL_W2 * POOL_H2 * POOL_L2);

  // A submerged cavity with an air pocket keeps its water: no leak, no sink.
  const w3 = flatWorld();
  const X0 = toBoxels(2.5), CAV = toBoxels(0.2);
  const CAV_WATER = toBoxels(2 * PLANCK_METRES), CAV_H = CAV_WATER + toBoxels(PLANCK_METRES);
  const BASE = R(-1.0);
  for (let y = BASE; y < BASE + CAV_H; y++) for (let z = X0; z < X0 + CAV; z++) for (let x = X0; x < X0 + CAV; x++) w3.setVoxel(x, y, z, 0);
  const c3 = new BoxelWater({world: w3, cellBoxels: 4});
  c3.addBox({x: X0, y: BASE, z: X0, w: CAV, h: CAV_WATER, l: CAV});
  const CAV_UNITS = CAV * CAV * CAV_WATER;
  for (let i = 0; i < stepsFor(4); i++) {
    const ev = c3.step(WATER_FIXED_STEP);
    assert.equal(ev.transfers, 0);
    assert.equal(c3.units, CAV_UNITS);
  }
  assert.equal(c3.asleep, true);
  assert.equal(c3.waterAt(X0, BASE, X0), true);
  assert.equal(c3.waterAt(X0, BASE + 1, X0), true);
  assert.equal(c3.waterAt(X0, BASE + 2, X0), false, 'the air pocket stays air');
  assert.equal(c3.boxes.size, 1);
});

test('detached water falls, lands and stays represented with an exact count', () => {
  const world = flatWorld();
  const water = new BoxelWater({world, cellBoxels: 4});
  const DROP = toBoxels(2 * PLANCK_METRES), UNITS = DROP ** 3;
  water.addBox({x: 0, y: R(1.0), z: 0, w: DROP, h: DROP, l: DROP});
  let sawFloating = false;
  for (let i = 0; i < stepsFor(10); i++) {
    const ev = water.step(WATER_FIXED_STEP);
    assert.equal(water.units, UNITS, 'exact count at every step');
    if (water.boxes.size > 0 && Math.max(...[...water.boxes.values()].map(b => b.y)) > AIR_Y) sawFloating = true;
    if (ev.asleep) break;
  }
  assert.ok(sawFloating, 'the drop started in the air');
  assert.equal(water.units, UNITS);
  assert.equal(water.asleep, true, 'the landed drop sleeps');
  const cells = occupancy(water);
  assert.equal(cells.length, UNITS);
  assert.ok(cells.every(c => +c.split(',')[1] === AIR_Y || water.waterAt(...c.split(',').map(Number))), 'all cells rest on ground or water');
  for (const c of cells) {
    const [x, y, z] = c.split(',').map(Number);
    assert.ok(y === AIR_Y || water.waterAt(x, y - 1, z), 'no cell floats');
  }
  assert.ok(water.boxes.size < UNITS, 'touching cells merged into larger boxes');
});

test('equal scenes on both sides of a coarse-cell and streamer-window boundary give equal results', () => {
  const BOX_W = toBoxels(0.25), BOX_H = toBoxels(0.15), BOX_L = toBoxels(0.2);
  const UNITS = BOX_W * BOX_H * BOX_L;
  const run = (ox, oz) => {
    const world = flatWorld();
    const water = new BoxelWater({world, cellBoxels: 4});
    water.addBox({x: ox, y: R(0.2), z: oz, w: BOX_W, h: BOX_H, l: BOX_L});
    let transfers = 0, iterations = 0;
    for (let i = 0; i < stepsFor(4); i++) {
      const ev = water.step(WATER_FIXED_STEP);
      transfers += ev.transfers;
      iterations += ev.iterations;
    }
    const rel = occupancy(water).map(c => {
      const [x, y, z] = c.split(',').map(Number);
      return (x - ox) + ',' + (y - R(0.2)) + ',' + (z - oz);
    }).sort();
    return {rel, units: water.units, transfers, iterations, boxes: water.boxes.size, revision: water.revision};
  };
  // Scene A sits inside the first coarse cells and the first streamer tile.
  // Scene B crosses the streamer-window edge and coarse-cell edges.
  const TILE = TILE_CELLS;
  const a = run(toBoxels(0.05), toBoxels(0.1));
  const b = run(TILE - toBoxels(0.15), toBoxels(0.05));
  assert.equal(a.units, UNITS);
  assert.deepEqual(b, a, 'translation across cell and window edges gives the same result');
});

test('the step is deterministic and records solver, velocity and sleep fields', () => {
  const W = toBoxels(0.04), H = toBoxels(0.03), D = toBoxels(0.04), UNITS = W * H * D;
  const run = () => {
    const world = flatWorld();
    const water = new BoxelWater({world, cellBoxels: 4});
    water.addBox({x: 0, y: R(0.06), z: 0, w: W, h: H, l: D});
    const events = [];
    for (let i = 0; i < stepsFor(2); i++) events.push(water.step(WATER_FIXED_STEP));
    return {cells: occupancy(water), units: water.units, events};
  };
  const a = run(), b = run();
  assert.deepEqual(a.cells, b.cells, 'two identical runs give identical occupancy');
  assert.equal(a.units, UNITS);
  let sawSolve = false;
  for (const ev of a.events) {
    assert.equal(typeof ev.iterations, 'number');
    assert.equal(typeof ev.pressureResidual, 'number');
    assert.equal(typeof ev.meanSpeed, 'number');
    assert.equal(typeof ev.maxSpeed, 'number');
    assert.equal(typeof ev.asleep, 'boolean');
    assert.equal(typeof ev.solidMoves.applied, 'number');
    assert.equal(typeof ev.solidMoves.rejected, 'number');
    assert.ok(ev.pressureResidual >= 0 && ev.meanSpeed <= ev.maxSpeed);
    if (ev.iterations > 0) sawSolve = true;
  }
  assert.ok(sawSolve, 'the solver iteration count is recorded');
  assert.deepEqual(a.events.map(e => e.transfers), b.events.map(e => e.transfers));
});
