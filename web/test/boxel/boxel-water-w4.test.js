import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLANCK_METRES, STONE_COLOR, WATER_FIXED_STEP, WATER_DENSITY,
  WATER_DROP_MAX_UNITS, WATER_DROP_COHESION_SPEED, WATER_COHESION_SPEED,
  WATER_COHESION_GAIN, WATER_COHESION_MAX_UNITS, WATER_SPLASH_SPEED,
  WATER_SPLASH_RESTITUTION, WATER_SPLASH_CELLS, WATER_SPLASH_MIN_ROWS, WATER_SLEEP_STEPS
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
const toBoxels = metres => Math.max(1, Math.round(metres / P));
/** Row at a height above the flat 1 m floor, converted from metres with the planck. */
const R = metres => AIR_Y + toBoxels(metres);

const UNIT_MASS = WATER_DENSITY * P ** 3;
const MOMENTUM_EPS = 1e-8 * UNIT_MASS;
const G = 9.81;
const DT = WATER_FIXED_STEP;
/** Whole fixed steps for a physical time in seconds. */
const stepsFor = seconds => Math.max(1, Math.ceil(seconds / DT));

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

/** Max difference between exact momentum and the gravity + boundary + external ledger. */
function ledgerError(water) {
  const m = water.momentum(), l = water.ledger;
  return Math.max(...m.map((v, j) => Math.abs(v - (l.gravity[j] + l.boundary[j] + l.external[j]))));
}

/** Surface energy: water-air neighbour pairs over the 26-neighbour stencil. */
function surfaceEnergy(water, world) {
  const set = new Set(occupancy(water));
  let e = 0;
  for (const c of set) {
    const [x, y, z] = c.split(',').map(Number);
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy && !dz) continue;
      if (set.has((x + dx) + ',' + (y + dy) + ',' + (z + dz))) continue;
      if (world.colorAt(x + dx, y + dy, z + dz) === 0) e++;
    }
  }
  return e;
}

/** Centered squared-distance sum C = T - |S|^2 / N of a cell list. */
function compactness(cells) {
  const n = cells.length;
  let sx = 0, sy = 0, sz = 0, t = 0;
  for (const c of cells) {
    const [x, y, z] = c.split(',').map(Number);
    sx += x; sy += y; sz += z; t += x * x + y * y + z * z;
  }
  return t - (sx * sx + sy * sy + sz * sz) / n;
}

/** Span of an axis-aligned cell list ("x,y,z" strings). */
function span(cells, axis) {
  const v = cells.map(c => +c.split(',')[axis]);
  return Math.max(...v) - Math.min(...v) + 1;
}

/** Build a flat-floored stone tank around interior x 0..w-1, z 0..l-1 from AIR_Y up. */
function addWalls(world, w, l, height) {
  for (let x = -1; x <= w; x++) for (let z = -1; z <= l; z++) {
    if (x >= 0 && x < w && z >= 0 && z < l) continue;
    for (let y = AIR_Y; y < AIR_Y + height; y++) world.setVoxel(x, y, z, STONE_COLOR);
  }
}

/** Per-column water height above the AIR_Y floor, max over z. */
function columnHeights(water, length) {
  const h = new Array(length).fill(0);
  for (const b of water.boxes.values()) {
    for (let x = b.x; x < b.x + b.w; x++) if (x >= 0 && x < length) h[x] = Math.max(h[x], b.y + b.h - AIR_Y);
  }
  return h;
}

test('W4 constants: drop, cohesion and splash limits are fixed', () => {
  assert.equal(WATER_DROP_MAX_UNITS, 64);
  assert.equal(WATER_DROP_COHESION_SPEED, 0.15);
  assert.equal(WATER_COHESION_SPEED, 0.15);
  assert.equal(WATER_COHESION_GAIN, 0.5);
  assert.equal(WATER_COHESION_MAX_UNITS, 4096);
  assert.equal(WATER_SPLASH_SPEED, 1.0);
  assert.equal(WATER_SPLASH_RESTITUTION, 0.5);
  assert.equal(WATER_SPLASH_CELLS, 2);
});

test('a detached drop in zero gravity moves ballistically and keeps exact momentum', () => {
  const water = new BoxelWater({world: flatWorld(), gravity: 0});
  const box = {x: 0, y: R(0.5), z: 0, w: 2, h: 2, l: 2};
  water.addBox(box, {vx: 1, vy: 0.5, vz: -0.3});
  assert.equal(water.units, 8);
  const m = 8 * UNIT_MASS;
  const p0 = water.momentum();
  const expectP = [m * 1, m * 0.5, m * -0.3];
  assert.ok(p0.every((v, j) => Math.abs(v - expectP[j]) < 1e-12), 'initial drop momentum');
  assert.ok(Math.abs(water.ledger.external[0] - m * 1) < 1e-12, 'the launch impulse is recorded in the external ledger');
  assert.ok(ledgerError(water) < MOMENTUM_EPS);
  for (let i = 0; i < 60; i++) {
    const ev = water.step(DT);
    assert.equal(water.units, 8, 'exact matter at every step');
    assert.ok(ledgerError(water) < MOMENTUM_EPS, 'ledger stays exact in free flight');
    assert.ok(ev.transfers >= 0, 'sub-Planck motion stores velocity in the residual');
  }
  // One second at (1, 0.5, -0.3) m/s moves trunc(v / planck) whole Plancks and
  // keeps the sub-Planck part in the residual, with no drift.
  const b = [...water.boxes.values()][0];
  assert.deepEqual([b.x, b.y, b.z],
    [Math.trunc(1 / P), R(0.5) + Math.trunc(0.5 / P), Math.trunc(-0.3 / P)],
    'exact whole-Planck displacement after one second');
  assert.deepEqual([b.w, b.h, b.l], [2, 2, 2]);
  const v = water.motion.get(b.id);
  assert.ok(Math.abs(v.vx - 1) < 1e-12 && Math.abs(v.vy - 0.5) < 1e-12 && Math.abs(v.vz + 0.3) < 1e-12,
    'free-flight velocity is constant');
  const p1 = water.momentum();
  assert.ok(p1.every((val, j) => Math.abs(val - p0[j]) < 1e-12), 'momentum is exact');
  assert.equal(water.boxes.size, 1, 'the drop stays one box');
});

test('a drop falls ballistically; a strong impact throws detached splash boxes that rejoin', () => {
  const L = toBoxels(1.2), W = toBoxels(3 * PLANCK_METRES), H = toBoxels(1.5);
  const POOL_H = toBoxels(0.15);
  const DROP_W = toBoxels(2 * PLANCK_METRES), DROP_H = DROP_W, DROP_L = toBoxels(PLANCK_METRES);
  const DROP_X = toBoxels(PLANCK_METRES), DROP_Z = toBoxels(PLANCK_METRES);
  const DROP_Y = R(1.2);
  const DROP_UNITS = DROP_W * DROP_H * DROP_L;
  const POOL_UNITS = L * POOL_H * W;
  const world = flatWorld();
  addWalls(world, L, W, H);
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 0, y: AIR_Y, z: 0, w: L, h: POOL_H, l: W});
  assert.equal(water.units, POOL_UNITS);
  for (let i = 0; i < stepsFor(1); i++) water.step(DT);
  assert.equal(water.asleep, true, 'the level pool settles before the drop arrives');
  assert.equal(water.boxes.size, 1);
  water.addBox({x: DROP_X, y: DROP_Y, z: DROP_Z, w: DROP_W, h: DROP_H, l: DROP_L});
  assert.equal(water.units, POOL_UNITS + DROP_UNITS);

  const poolTopRow = AIR_Y + POOL_H - 1;
  const surfaceRow = AIR_Y + POOL_H;
  const splashMinRow = poolTopRow + WATER_SPLASH_MIN_ROWS;
  const splashTopRow = surfaceRow + WATER_SPLASH_MIN_ROWS;
  let splashStep = -1, splashUnits = 0, splashTop = 0, splashVy = 0, rejoinStep = -1;
  const MAX_STEPS = stepsFor(3);
  for (let i = 0; i < MAX_STEPS; i++) {
    const before = occupancy(water);
    water.step(DT);
    assert.equal(water.units, POOL_UNITS + DROP_UNITS, 'exact matter at every step');
    assert.ok(ledgerError(water) < MOMENTUM_EPS, 'ledger stays exact through the impact');
    if (i === 0) {
      const v = water.motion.get(water._findDrops()[0].ids[0]);
      assert.ok(Math.abs(v.vy + G * DT) < 1e-9, 'the drop starts in free fall under gravity');
    }
    if (i >= 0 && i <= 5) {
      const drops = water._findDrops();
      assert.equal(drops.length, 1, 'the falling drop is one detached body above the pool');
      const v = water.motion.get(drops[0].ids[0]);
      assert.ok(Math.abs(v.vy + G * DT * (i + 1)) < 1e-9, 'gravity adds g dt each step');
    }
    const drops = water._findDrops();
    const small = drops.filter(d => d.units < DROP_UNITS);
    if (small.length && splashStep < 0) {
      splashStep = i;
      splashUnits = small.reduce((s, d) => s + d.units, 0);
      splashTop = Math.max(...small.flatMap(d => d.boxes.map(b => b.y + b.h)));
      splashVy = water.motion.get(small[0].ids[0]).vy;
      const after = occupancy(water);
      const added = after.filter(c => !before.includes(c));
      assert.ok(added.length >= 1, 'the impact creates new occupied water cells');
      for (const c of added) assert.ok(+c.split(',')[1] > poolTopRow, 'new water cells appear above the pool top row');
      for (const d of small) {
        for (const b of d.boxes) assert.ok(b.y >= splashMinRow, 'splash boxes sit above the pool top row');
      }
      assert.ok(splashUnits >= 1 && splashUnits <= WATER_SPLASH_CELLS, 'splash count is capped');
      assert.ok(splashVy > 0.2, 'the splash boxes leave upward');
      const fallMetres = (DROP_Y - surfaceRow) * P;
      const impactSpeed = Math.sqrt(2 * G * fallMetres) + G * DT;
      assert.ok(splashVy <= Math.abs(WATER_SPLASH_RESTITUTION * impactSpeed) + 1e-9, 'splash speed follows the restitution');
    }
    if (splashStep >= 0 && i > splashStep && small.length === 0) { rejoinStep = i; break; }
  }
  const fallMetres = (DROP_Y - surfaceRow) * P;
  const fallSteps = Math.ceil(Math.sqrt(2 * fallMetres / G) / DT);
  assert.ok(splashStep >= 0 && splashStep < fallSteps + 15, 'the strong impact happens and makes detached splash boxes');
  assert.ok(splashTop >= splashTopRow, 'splash boxes sit well above the surface');
  assert.ok(rejoinStep > splashStep, 'the splash boxes fall back and rejoin the pool');
  assert.equal(water._findDrops().filter(d => d.units < DROP_UNITS).length, 0, 'no detached splash box remains after rejoin');
  assert.equal(water.units, POOL_UNITS + DROP_UNITS, 'matter is exact after rejoin');
});

test('two detached drops collide, rejoin as one box and share momentum exactly', () => {
  const W1 = toBoxels(PLANCK_METRES), W2 = 2 * W1, H = toBoxels(PLANCK_METRES), D = H;
  const X2 = toBoxels(0.7);
  const UNITS1 = W1 * H * D, UNITS2 = W2 * H * D, UNITS = UNITS1 + UNITS2;
  const water = new BoxelWater({world: flatWorld(), gravity: 0});
  water.addBox({x: 0, y: R(0.5), z: 0, w: W1, h: H, l: D}, {vx: 0.95, vy: 0, vz: 0});
  water.addBox({x: X2, y: R(0.5), z: 0, w: W2, h: H, l: D}, {vx: -0.2, vy: 0, vz: 0});
  assert.equal(water.units, UNITS);
  const p0 = water.momentum();
  assert.ok(Math.abs(p0[0] - (UNITS1 * 0.95 - UNITS2 * 0.2) * UNIT_MASS) < MOMENTUM_EPS);
  assert.ok(Math.abs(p0[1]) < MOMENTUM_EPS && Math.abs(p0[2]) < MOMENTUM_EPS);
  const vc = (UNITS1 * 0.95 - UNITS2 * 0.2) / UNITS;
  let mergedAt = -1;
  const MEET_STEPS = Math.ceil((X2 - W1) * P / (0.95 + 0.2) / DT) + stepsFor(0.5);
  for (let i = 0; i < MEET_STEPS; i++) {
    water.step(DT);
    assert.equal(water.units, UNITS, 'matter is exact at every step');
    assert.ok(ledgerError(water) < MOMENTUM_EPS, 'ledger stays exact');
    const p = water.momentum();
    assert.ok(p.every((v, j) => Math.abs(v - p0[j]) < MOMENTUM_EPS), 'momentum is transferred, not lost');
    if (mergedAt < 0 && water.boxes.size === 1) mergedAt = i;
  }
  assert.ok(mergedAt > 0 && mergedAt <= MEET_STEPS - 1, 'the drops meet, collide and rejoin');
  const boxes = [...water.boxes.values()];
  assert.equal(boxes.length, 1, 'the rejoined body is one box');
  const b = boxes[0];
  assert.deepEqual([b.y, b.z, b.w, b.h, b.l], [R(0.5), 0, W1 + W2, H, D], 'the union of the two drops is one box');
  assert.ok(b.x > 0, 'the merged box is ahead of the launch point');
  const v = water.motion.get(b.id);
  assert.ok(Math.abs(v.vx - vc) < 1e-12, 'the merged velocity is the mass-weighted mean');
  assert.ok(Math.abs(v.vy) < 1e-12 && Math.abs(v.vz) < 1e-12);
  // The merged body keeps its shape and velocity in free flight.
  for (let i = 0; i < stepsFor(P / Math.abs(vc)); i++) water.step(DT);
  assert.equal(water.boxes.size, 1, 'the merged box stays one box');
  const after = [...water.boxes.values()][0];
  assert.deepEqual([after.y, after.z, after.w, after.h, after.l], [R(0.5), 0, W1 + W2, H, D]);
  assert.ok(after.x > b.x, 'the merged box moves as one rigid body');
  assert.ok(Math.abs(water.motion.get(after.id).vx - vc) < 1e-12);
  assert.ok(water.momentum().every((val, j) => Math.abs(val - p0[j]) < MOMENTUM_EPS));
});

test('a slow detached drop in zero gravity relaxes toward a cube in every axis orientation', () => {
  const orientations = [
    {x: 5, y: R(0.5), z: 0, w: 4, h: 2, l: 1},
    {x: 5, y: R(0.5), z: 0, w: 2, h: 4, l: 1},
    {x: 5, y: R(0.5), z: 0, w: 2, h: 1, l: 4}
  ];
  const histories = [];
  for (const box of orientations) {
    const water = new BoxelWater({world: flatWorld(), gravity: 0});
    water.addBox(box);
    assert.equal(water.units, 8);
    const history = [compactness(occupancy(water))];
    assert.ok(Math.abs(history[0] - 12) < 1e-9, 'a 4 x 2 x 1 slab starts at C = 12');
    let moves = 0;
    for (let i = 0; i < 20; i++) {
      const ev = water.step(DT);
      assert.equal(water.units, 8, 'exact matter during relaxation');
      assert.ok(ledgerError(water) < MOMENTUM_EPS, 'no momentum is created');
      if (ev.transfers > 0) {
        moves += ev.transfers;
        const c = compactness(occupancy(water));
        assert.ok(c < history[history.length - 1] - 1e-9, 'each compactness exchange strictly lowers C');
        history.push(c);
      }
      if (water.asleep) break;
    }
    const cells = occupancy(water);
    const finalC = compactness(cells);
    assert.ok(Math.abs(finalC - 6) < 1e-9, 'the 2 x 2 x 2 cube is the compact end state (C = 6)');
    assert.equal(span(cells, 0), 2, 'final x span is 2');
    assert.equal(span(cells, 1), 2, 'final y span is 2');
    assert.equal(span(cells, 2), 2, 'final z span is 2');
    assert.equal(moves, 4, 'the slab needs four unit exchanges');
    assert.equal(water.asleep, true, 'the drop sleeps after it compacts');
    assert.ok(water.momentum().every(v => Math.abs(v) < 1e-12));
    histories.push(history.map(c => +c.toFixed(9)));
  }
  for (let k = 1; k < histories.length; k++) {
    assert.deepEqual(histories[k], histories[0], 'all three orientations follow the same compactness path');
  }
});

test('a disturbance makes a wave that travels to the far wall and reflects', () => {
  const L = toBoxels(0.24), H = toBoxels(0.12), W = toBoxels(PLANCK_METRES);
  const POOL_H = toBoxels(0.03);
  const DROP_W = toBoxels(2 * PLANCK_METRES), DROP_H = DROP_W, DROP_L = toBoxels(PLANCK_METRES);
  const DROP_X = toBoxels(2 * PLANCK_METRES), DROP_Y = R(0.14);
  const DROP_UNITS = DROP_W * DROP_H * DROP_L;
  const UNITS = L * POOL_H * W + DROP_UNITS;
  const world = flatWorld();
  addWalls(world, L, W, H);
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 0, y: AIR_Y, z: 0, w: L, h: POOL_H, l: W});
  assert.equal(water.units, L * POOL_H * W);
  for (let i = 0; i < stepsFor(1); i++) water.step(DT);
  assert.equal(water.asleep, true, 'the level pool settles first');
  water.addBox({x: DROP_X, y: DROP_Y, z: 0, w: DROP_W, h: DROP_H, l: DROP_L});
  assert.equal(water.units, UNITS);

  const RUN = stepsFor(3);
  const EARLY_STEP = Math.round(0.33 / DT);
  const PEAK_MIN_STEP = Math.round(0.67 / DT);
  const RETURN_DELAY = Math.ceil(0.08 / DT);
  let early = null, peakX = 0, peakI = -1, minAfter = Infinity, returnI = -1;
  for (let i = 0; i < RUN; i++) {
    water.step(DT);
    assert.equal(water.units, UNITS, 'exact matter at every step');
    assert.ok(ledgerError(water) < MOMENTUM_EPS, 'ledger stays exact through the wave');
    const h = columnHeights(water, L);
    let num = 0, den = 0;
    for (let x = 0; x < L; x++) {
      const e = Math.max(0, h[x] - POOL_H);
      num += x * e; den += e;
    }
    const cx = den > 0 ? num / den : -1;
    if (i === EARLY_STEP) early = cx;
    if (i > EARLY_STEP && cx > peakX) { peakX = cx; peakI = i; minAfter = Infinity; }
    if (peakI >= 0 && i > peakI && cx >= 0 && cx < minAfter) { minAfter = cx; returnI = i; }
  }
  assert.ok(early !== null && early <= L / 3, 'just after the impact the crest is on the near side');
  assert.ok(peakX >= L * 0.75, 'the crest travels across the tank to the far wall');
  assert.ok(peakI > PEAK_MIN_STEP, 'the crest arrives later than the impact');
  assert.ok(minAfter <= L * 5 / 12, 'after the wall hit the crest returns to the near side (reflection)');
  assert.ok(returnI > peakI + RETURN_DELAY, 'the reflected crest returns well after the first arrival');
});

test('surface cohesion smooths a spike on a still pool and leaves a flat pool alone', () => {
  const TANK = toBoxels(0.06), WALL_H = toBoxels(0.07), POOL_H = toBoxels(0.03);
  const SPIKE_X = toBoxels(0.02), SPIKE_Z = toBoxels(0.02);
  const SPIKE_Y = AIR_Y + POOL_H;
  const POOL_UNITS = TANK * TANK * POOL_H;
  // Flat pool: no surface exchange, it just sleeps.
  const flat = flatWorld();
  addWalls(flat, TANK, TANK, WALL_H);
  const quiet = new BoxelWater({world: flat, cellBoxels: 4});
  quiet.addBox({x: 0, y: AIR_Y, z: 0, w: TANK, h: POOL_H, l: TANK});
  const rev = quiet.revision;
  for (let i = 0; i < 10; i++) assert.equal(quiet.step(DT).transfers, 0, 'flat water makes no cohesion move');
  assert.equal(quiet.asleep, true);
  assert.equal(quiet.boxes.size, 1);
  assert.equal(quiet.revision, rev);
  assert.equal(quiet.units, POOL_UNITS);
  const flatEnergy = surfaceEnergy(quiet, flat);

  // Pool with one sharp spike cell on top.
  const world = flatWorld();
  addWalls(world, TANK, TANK, WALL_H);
  const water = new BoxelWater({world, cellBoxels: 4});
  water.addBox({x: 0, y: AIR_Y, z: 0, w: TANK, h: POOL_H, l: TANK});
  water.addBox({x: SPIKE_X, y: SPIKE_Y, z: SPIKE_Z, w: 1, h: 1, l: 1});
  assert.equal(water.units, POOL_UNITS + 1);
  const e0 = surfaceEnergy(water, world);
  assert.ok(e0 > flatEnergy, 'a sharp protrusion has more surface energy than level water');
  assert.equal(water.step(DT).transfers, 0, 'cohesion waits for the first idle substep');
  assert.equal(surfaceEnergy(water, world), e0);
  const ev = water.step(DT);
  assert.equal(ev.transfers, 1, 'one cohesion exchange runs on the next idle substep');
  const e1 = surfaceEnergy(water, world);
  assert.ok(e1 <= e0 - WATER_COHESION_GAIN, 'the exchange lowers the 13-direction surface energy');
  assert.equal(water.units, POOL_UNITS + 1, 'exact matter');
  assert.equal(water.waterAt(SPIKE_X, SPIKE_Y, SPIKE_Z), false, 'the spike cell is gone');
  const h = new Array(TANK * TANK).fill(0);
  for (const b of water.boxes.values()) for (let z = b.z; z < b.z + b.l; z++) for (let x = b.x; x < b.x + b.w; x++)
    h[z * TANK + x] = Math.max(h[z * TANK + x], b.y + b.h - AIR_Y);
  assert.ok(h.every(v => v === POOL_H || v === POOL_H + 1), 'the spike is absorbed into the surface layer');
  assert.equal(h[SPIKE_Z * TANK + SPIKE_X], POOL_H, 'the spike column returns to the level height');
  assert.equal(h.filter(v => v === POOL_H + 1).length, 1, 'the extra unit sits in the surface layer');
  assert.equal(WATER_SLEEP_STEPS, 2);
});
