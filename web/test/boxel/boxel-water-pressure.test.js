import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLANCK_METRES, STONE_COLOR, WATER_FIXED_STEP, WATER_DENSITY, WATER_PRESSURE_LAYER_BOXELS,
  WATER_PRESSURE_MAX_ITERATIONS, WATER_PRESSURE_TOLERANCE, WATER_REST_SPEED, WATER_SLEEP_STEPS,
  WATER_VISCOSITY, WATER_WALL_FRICTION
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
/** First air boxel row of the flat 1 m terrain, from the world planck. */
const AIR_Y = Math.round(1 / PLANCK_METRES);
/** Row at height n above the old 1 cm datum (y = 100), scaled by world.planck. */
const R = n => AIR_Y + (n - 100);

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

/** Max difference between exact momentum and the gravity + boundary ledger. */
function ledgerError(water) {
  const m = water.momentum(), l = water.ledger;
  return Math.max(...m.map((v, j) => Math.abs(v - (l.gravity[j] + l.boundary[j]))));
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
  assert.equal(WATER_PRESSURE_LAYER_BOXELS, 20);
  assert.equal(WATER_PRESSURE_MAX_ITERATIONS, 200);
  assert.equal(WATER_PRESSURE_TOLERANCE, 1e-7);
  assert.equal(WATER_REST_SPEED, 1e-3);
  assert.equal(WATER_SLEEP_STEPS, 2);
  assert.equal(WATER_VISCOSITY, 0.2);
  assert.equal(WATER_WALL_FRICTION, 20);

  const world = flatWorld();
  addWalls(world, 6, 6, 7);
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 0, y: AIR_Y, z: 0, w: 6, h: 3, l: 6});
  assert.equal(water.units, 108);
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
  for (let i = 0; i < 10000; i++) {
    const ev = water.step(WATER_FIXED_STEP);
    assert.equal(ev.transfers, 0, 'no transfer in 10,000 steps');
    assert.equal(ev.meanSpeed, 0);
    assert.equal(ev.maxSpeed, 0);
  }
  assert.equal(water.units, 108);
  assert.equal(water.revision, revision);
  assert.equal(water.asleep, true);
  assert.ok(water.momentum().every(v => Math.abs(v) < 1e-12), 'no numerical current at rest');
  const cells = occupancy(water);
  assert.equal(cells.length, 108);
  assert.ok(cells.every(c => +c.split(',')[1] >= AIR_Y && +c.split(',')[1] <= AIR_Y + 2), 'the pool surface stays level');
  assert.equal(water.boxes.size, 1);
});

test('layered pressure splits a tall box into 20-Planck layers and holds it at rest', () => {
  const world = flatWorld();
  addWalls(world, 2, 2, 55);
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 0, y: AIR_Y, z: 0, w: 2, h: 45, l: 2});
  assert.equal(water.units, 180);
  const ev = water.step(WATER_FIXED_STEP);
  assert.equal(ev.transfers, 0);
  assert.equal(water.pressureInfo.nodes, 3, '45 Plancks make layers of 20, 20 and 5');
  assert.equal(water.pressureInfo.faces, 2, 'two faces join three layers');
  assert.equal(water.pressureInfo.open, 3);
  assert.ok(ev.iterations >= 2);
  assert.ok(ev.pressureResidual <= WATER_PRESSURE_TOLERANCE);
  assert.equal(ev.maxSpeed, 0);
  runUntilAsleep(water);
  assert.equal(water.asleep, true);
  assert.equal(water.units, 180);
  assert.equal(water.boxes.size, 1);
  assert.ok(water.momentum().every(v => Math.abs(v) < 1e-12));
});

test('a released block forms a dam-break wave that travels across a tank and reflects', () => {
  const L = 30, H = 14, UNITS = 6 * 8;
  const world = flatWorld();
  for (let x = -1; x <= L; x++) for (let z = -1; z <= 1; z++) for (let y = AIR_Y; y < AIR_Y + H; y++) {
    const inside = x >= 0 && x < L && z === 0;
    if (!inside) world.setVoxel(x, y, z, STONE_COLOR);
  }
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 0, y: AIR_Y, z: 0, w: 6, h: 8, l: 1});
  assert.equal(water.units, UNITS);
  let frontArrival = -1;          // first step with water at x >= 20
  let wallArrival = -1;           // first step with water at x = L - 2
  let nearAtWall = 0, nearVolAtWall = 0, sawNotFlat = false;
  let farMax = 0, farDrop = false, farPeak = 0;
  let nearVolMin = 99, nearVolRebound = 0, nearRebound = false;
  const TIME = PLANCK_METRES / 0.01;
  for (let i = 0; i < 700 * TIME; i++) {
    const ev = water.step(WATER_FIXED_STEP);
    assert.equal(water.units, UNITS, 'exact count at every step');
    assert.ok(ledgerError(water) < 1e-9, 'momentum ledger stays exact');
    const h = tankHeights(water, L);
    const front = h.reduce((m, v, x) => (v > 0 ? x : m), -1);
    const nearVol = h.slice(0, 6).reduce((a, b) => a + b, 0);
    const farVol = h.slice(24, 30).reduce((a, b) => a + b, 0);
    if (frontArrival < 0 && front >= 20) frontArrival = i;
    if (wallArrival < 0 && h[L - 2] > 0) {
      wallArrival = i;
      nearAtWall = h[1];
      nearVolAtWall = nearVol;
      // The wave reached the far end while the dam side still holds depth.
      if (h[1] >= 1 && nearVol >= 8) sawNotFlat = true;
    }
    if (wallArrival >= 0) {
      farMax = Math.max(farMax, farVol);
      if (farMax >= 10 && farVol <= farMax - 4) farDrop = true;
      if (farVol > farPeak) farPeak = farVol;
      if (nearVol < nearVolMin) { nearVolMin = nearVol; nearRebound = false; }
      if (nearVol >= 12 && nearVolMin <= 10) nearRebound = true;
      if (nearRebound) nearVolRebound = Math.max(nearVolRebound, nearVol);
    }
  }
  assert.ok(frontArrival > 0 && frontArrival < 300 * TIME, 'the wave front travels past x = 20');
  assert.ok(wallArrival > frontArrival && wallArrival < 600 * TIME, 'the wave reaches the far wall later');
  assert.ok(sawNotFlat, 'the dam side still holds water when the wave arrives: no instant flattening');
  assert.ok(nearVolAtWall >= 8, 'most of the dam is still on the dam side at arrival');
  assert.ok(farPeak >= 10, 'water piles up against the far wall');
  assert.ok(farDrop, 'the pile at the far wall drains back');
  assert.ok(nearRebound && nearVolRebound >= 12, 'the reflected wave returns to the dam side');
  assert.ok(nearAtWall >= 1);
  for (let i = 0; i < 3; i++) assert.ok(Number.isFinite(water.step(WATER_FIXED_STEP).iterations));
});

test('momentum ledger: exact momentum equals gravity plus boundary impulses', () => {
  const world = flatWorld();
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 0, y: R(110), z: 0, w: 8, h: 4, l: 8});
  const P = PLANCK_METRES;
  const unit = WATER_DENSITY * P * P * P;
  let sawBoundary = false, activeSteps = 0;
  for (let i = 0; i < 400; i++) {
    const ev = water.step(WATER_FIXED_STEP);
    activeSteps += ev.steps;
    assert.equal(water.units, 256);
    assert.ok(ledgerError(water) < 1e-9, 'ledger invariant at every step');
    if (Math.abs(water.ledger.boundary[1]) > 1e-4) sawBoundary = true;
    assert.ok(water.ledger.gravity[1] <= 0, 'gravity impulse points down');
    if (ev.asleep) break;
  }
  assert.ok(sawBoundary, 'the ground reaction is recorded in the boundary ledger');
  assert.equal(water.asleep, true, 'the dropped block settles within 400 steps');
  assert.ok(water.momentum().every(v => Math.abs(v) < 1e-9), 'settled water has no momentum left');
  // Total gravity impulse equals minus the weight of the water times g and active time.
  const g = 9.81;
  const expected = -(256 * unit) * g * (activeSteps * WATER_FIXED_STEP);
  assert.ok(Math.abs(water.ledger.gravity[1] - expected) < 1e-9 * Math.abs(expected), 'gravity ledger matches m g t');
  assert.ok(water.ledger.boundary[1] > 0, 'the ground pushes up');
  assert.ok(Math.abs(ledgerError(water)) < 1e-9);
  // Sleeping water does not add gravity impulse.
  const frozen = water.ledger.gravity[1];
  water.step(WATER_FIXED_STEP);
  assert.equal(water.ledger.gravity[1], frozen);
});

test('a scripted stone displaces exactly the water it enters, with valid occupancy elsewhere', () => {
  const world = flatWorld();
  addWalls(world, 6, 6, 7);
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 0, y: AIR_Y, z: 0, w: 6, h: 2, l: 6});
  const before = occupancy(water);
  assert.equal(before.length, 72);
  const move = {
    from: {x: -1, y: R(103), z: 0, w: 1, h: 4, l: 6},
    to: {x: 0, y: AIR_Y, z: 0, w: 2, h: 2, l: 6}
  };
  const ev = water.step(WATER_FIXED_STEP, {solidMoves: [move]});
  assert.deepEqual(ev.solidMoves, {applied: 1, rejected: 0});
  assert.equal(ev.changed, true);
  assert.equal(water.units, 72, 'the displaced water is exactly the water that moved');
  for (let z = 0; z < 6; z++) for (let y = R(103); y < R(107); y++) assert.equal(world.colorAt(-1, y, z), 0, 'the stone left its old cells');
  for (let z = 0; z < 6; z++) for (let y = AIR_Y; y < AIR_Y + 2; y++) for (let x = 0; x < 2; x++) {
    assert.equal(world.colorAt(x, y, z), STONE_COLOR, 'the stone fills its new cells');
    assert.equal(water.waterAt(x, y, z), false, 'no water inside the stone');
  }
  const after = occupancy(water);
  assert.equal(after.length, 72);
  const beforeSet = new Set(before);
  const moved = after.filter(c => !beforeSet.has(c));
  assert.equal(moved.length, 24, 'exactly the 24 displaced addresses are requested again');
  for (const c of moved) {
    const [x, y, z] = c.split(',').map(Number);
    assert.ok(world.colorAt(x, y, z) === 0, 'new water sits in air');
    assert.ok(x >= 0 && x <= 5 && z >= 0 && z <= 5 && y >= AIR_Y && y <= R(105), 'new water stays inside the basin');
    const touches = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
      .some(([dx, dy, dz]) => beforeSet.has((x + dx) + ',' + (y + dy) + ',' + (z + dz)));
    assert.ok(touches, 'new water touches the water body it came from');
  }
  for (const c of after) {
    const [x, y, z] = c.split(',').map(Number);
    assert.equal(world.colorAt(x, y, z), 0, 'water never overlaps the stone');
  }
  for (let i = 0; i < 300; i++) {
    const e = water.step(WATER_FIXED_STEP);
    assert.equal(water.units, 72);
    assert.deepEqual(e.solidMoves, {applied: 0, rejected: 0});
  }
  for (const c of occupancy(water)) {
    const [x, y, z] = c.split(',').map(Number);
    assert.equal(world.colorAt(x, y, z), 0, 'water never overlaps the stone after settling');
  }
});

test('a fully sealed full container rejects impossible displacement and malformed moves throw', () => {
  const world = flatWorld();
  for (let y = R(80); y <= R(82); y++) for (let z = 50; z <= 53; z++) for (let x = 50; x <= 53; x++) world.setVoxel(x, y, z, 0);
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 50, y: R(80), z: 50, w: 4, h: 3, l: 4});
  const before = occupancy(water);
  const revision = water.revision;
  const impossible = {
    from: {x: 50, y: R(85), z: 50, w: 2, h: 2, l: 2},
    to: {x: 50, y: R(80), z: 50, w: 2, h: 2, l: 2}
  };
  const ev = water.step(WATER_FIXED_STEP, {solidMoves: [impossible]});
  assert.deepEqual(ev.solidMoves, {applied: 0, rejected: 1});
  assert.equal(ev.changed, false);
  assert.equal(water.units, 48);
  assert.equal(water.revision, revision);
  assert.deepEqual(occupancy(water), before, 'no water disappears or moves');
  assert.equal(world.colorAt(50, R(80), 50), 0, 'the sealed cavity stays open inside');
  assert.notEqual(world.colorAt(50, R(85), 50), 0, 'the stone stays in the solid ground');
  // A move from air into the sealed cavity is infeasible too.
  const fromAir = {
    from: {x: 0, y: R(105), z: 0, w: 1, h: 1, l: 1},
    to: {x: 51, y: R(82), z: 51, w: 1, h: 1, l: 1}
  };
  const ev2 = water.step(WATER_FIXED_STEP, {solidMoves: [fromAir]});
  assert.deepEqual(ev2.solidMoves, {applied: 0, rejected: 1});
  assert.equal(water.units, 48);
  // Malformed input throws before any change.
  assert.throws(() => water.step(WATER_FIXED_STEP, {solidMoves: 'stone'}), TypeError);
  assert.throws(() => water.step(WATER_FIXED_STEP, {solidMoves: [null]}), TypeError);
  assert.throws(() => water.step(WATER_FIXED_STEP, {solidMoves: [{
    from: {x: 50, y: R(85), z: 50, w: 0.5, h: 2, l: 2}, to: {x: 50, y: R(80), z: 50, w: 2, h: 2, l: 2}
  }]}), RangeError);
  assert.throws(() => water.step(WATER_FIXED_STEP, {solidMoves: [{
    from: {x: 50, y: R(85), z: 50, w: 2, h: 2, l: 2}, to: {x: 50, y: R(80), z: 50, w: 2, h: 1, l: 2}
  }]}), RangeError);
  assert.throws(() => water.step(WATER_FIXED_STEP, {solidMoves: [{
    from: {x: 50, y: R(85), z: 50, w: 2, h: 2, l: 2}, to: {x: 51, y: R(86), z: 50, w: 2, h: 2, l: 2}
  }]}), RangeError);
  assert.equal(water.units, 48);
  assert.equal(water.revision, revision);
});

test('water flows under an obstacle through a gap, around a pillar, and stays in a submerged cavity', () => {
  // A tank with a wall at x = 6 and a two-Planck gap under it at AIR_Y..AIR_Y+1.
  const L = 14, H = 12, UNITS = 4 * 5;
  const world = flatWorld();
  for (let x = -1; x <= L; x++) for (let z = -1; z <= 1; z++) for (let y = AIR_Y; y < AIR_Y + H; y++) {
    const inside = x >= 0 && x < L && z === 0;
    if (!inside) world.setVoxel(x, y, z, STONE_COLOR);
  }
  for (let y = AIR_Y + 2; y < AIR_Y + H; y++) world.setVoxel(6, y, 0, STONE_COLOR);
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 0, y: AIR_Y, z: 0, w: 4, h: 5, l: 1});
  let rightStep = -1;
  for (let i = 0; i < 500; i++) {
    const ev = water.step(WATER_FIXED_STEP);
    assert.equal(water.units, UNITS, 'exact count at every step');
    if (i % 50 === 0) {
      for (const c of occupancy(water)) {
        const [x, y, z] = c.split(',').map(Number);
        assert.equal(world.colorAt(x, y, z), 0, 'water never enters the wall');
      }
    }
    if (rightStep < 0 && (water.waterAt(8, AIR_Y, 0) || water.waterAt(8, AIR_Y + 1, 0) || water.waterAt(9, AIR_Y, 0))) rightStep = i;
    if (rightStep >= 0 && i > rightStep + 150) break;
  }
  assert.ok(rightStep >= 0 && rightStep < 400, 'water passes through the gap under the wall');
  const right = occupancy(water).filter(c => +c.split(',')[0] > 6);
  assert.ok(right.length >= 4, 'a body of water collects on the far side');

  // A pillar in the middle of a walled basin: water flows around it and fills both sides.
  const w2 = flatWorld();
  addWalls(w2, 11, 5, 9);
  for (let y = AIR_Y; y <= AIR_Y + 4; y++) for (let z = 1; z <= 3; z++) w2.setVoxel(5, y, z, STONE_COLOR);
  const p2 = new BoxelWater({world: w2, cellBoxels: 4});
  p2.addBox({x: 0, y: AIR_Y, z: 0, w: 4, h: 5, l: 5});
  let behindStep = -1;
  for (let i = 0; i < 500; i++) {
    p2.step(WATER_FIXED_STEP);
    if (behindStep < 0 && p2.waterAt(8, AIR_Y, 0) && p2.waterAt(8, AIR_Y, 4)) behindStep = i;
  }
  assert.ok(behindStep >= 0, 'water flows around the pillar on both sides');
  assert.equal(p2.units, 100);

  // A submerged cavity with an air pocket keeps its water: no leak, no sink.
  const w3 = flatWorld();
  for (let y = R(80); y <= R(82); y++) for (let z = 50; z <= 53; z++) for (let x = 50; x <= 53; x++) w3.setVoxel(x, y, z, 0);
  const c3 = new BoxelWater({world: w3, cellBoxels: 4});
  c3.addBox({x: 50, y: R(80), z: 50, w: 4, h: 2, l: 4});
  for (let i = 0; i < 200; i++) {
    const ev = c3.step(WATER_FIXED_STEP);
    assert.equal(ev.transfers, 0);
    assert.equal(c3.units, 32);
  }
  assert.equal(c3.asleep, true);
  assert.equal(c3.waterAt(50, R(80), 50), true);
  assert.equal(c3.waterAt(50, R(81), 50), true);
  assert.equal(c3.waterAt(50, R(82), 50), false, 'the air pocket stays air');
  assert.equal(c3.boxes.size, 1);
});

test('detached water falls, lands and stays represented with an exact count', () => {
  const world = flatWorld();
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 0, y: R(120), z: 0, w: 2, h: 2, l: 2});
  let sawFloating = false;
  for (let i = 0; i < 400; i++) {
    const ev = water.step(WATER_FIXED_STEP);
    assert.equal(water.units, 8, 'exact count at every step');
    if (water.boxes.size > 0 && Math.max(...[...water.boxes.values()].map(b => b.y)) > AIR_Y) sawFloating = true;
    if (ev.asleep) break;
  }
  assert.ok(sawFloating, 'the drop started in the air');
  assert.equal(water.units, 8);
  assert.equal(water.asleep, true, 'the landed drop sleeps');
  const cells = occupancy(water);
  assert.equal(cells.length, 8);
  assert.ok(cells.every(c => +c.split(',')[1] === AIR_Y || water.waterAt(...c.split(',').map(Number))), 'all cells rest on ground or water');
  for (const c of cells) {
    const [x, y, z] = c.split(',').map(Number);
    assert.ok(y === AIR_Y || water.waterAt(x, y - 1, z), 'no cell floats');
  }
  assert.ok(water.boxes.size < 8, 'touching cells merged into larger boxes');
});

test('equal scenes on both sides of a coarse-cell and streamer-window boundary give equal results', () => {
  const run = (ox, oz) => {
    const world = flatWorld();
    const water = new BoxelWater({world, cellBoxels: 4});
    water.addBox({x: ox, y: R(104), z: oz, w: 5, h: 3, l: 4});
    let transfers = 0, iterations = 0;
    for (let i = 0; i < 200; i++) {
      const ev = water.step(WATER_FIXED_STEP);
      transfers += ev.transfers;
      iterations += ev.iterations;
    }
    const rel = occupancy(water).map(c => {
      const [x, y, z] = c.split(',').map(Number);
      return (x - ox) + ',' + (y - R(104)) + ',' + (z - oz);
    }).sort();
    return {rel, units: water.units, transfers, iterations, boxes: water.boxes.size, revision: water.revision};
  };
  // Scene A sits inside coarse cells 0..1 and the first 64-Planck streamer tile.
  // Scene B starts at x = 61: it crosses the x = 64 streamer-window edge and coarse-cell edges.
  const a = run(1, 2);
  const b = run(61, 1);
  assert.equal(a.units, 60);
  assert.deepEqual(b, a, 'translation across cell and window edges gives the same result');
});

test('the step is deterministic and records solver, velocity and sleep fields', () => {
  const run = () => {
    const world = flatWorld();
    const water = new BoxelWater({world, cellBoxels: 4});
    water.addBox({x: 0, y: R(106), z: 0, w: 4, h: 3, l: 4});
    const events = [];
    for (let i = 0; i < 120; i++) events.push(water.step(WATER_FIXED_STEP));
    return {cells: occupancy(water), units: water.units, events};
  };
  const a = run(), b = run();
  assert.deepEqual(a.cells, b.cells, 'two identical runs give identical occupancy');
  assert.equal(a.units, 48);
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
