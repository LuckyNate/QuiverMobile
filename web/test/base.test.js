import test from 'node:test';
import assert from 'node:assert/strict';
import { BOXEL_METRES, CELLS_PER_METRE, MAX_LEVEL, COORD_LIMIT } from '../src/base/constants.js';
import { addressOf, ancestorAddress, cellOfMetres } from '../src/base/Address.js';
import { OccupancyStore } from '../src/base/OccupancyStore.js';
import { PhysicsWorld, createBody } from '../src/base/PhysicsWorld.js';

function slab(store, x0, y0, z0, x1, y1, z1, colour = 0x808080, brightness = 200) {
  for (let z = z0; z < z1; z++) {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) store.setFull(x, y, z, colour, brightness);
    }
  }
}

test('a boxel is a 2 cm cube and the address space has MAX_LEVEL octree levels', () => {
  assert.equal(BOXEL_METRES, 0.02);
  assert.equal(CELLS_PER_METRE, 50);
  assert.equal(MAX_LEVEL, 16);
  assert.equal(COORD_LIMIT, 32768);
});

test('cell address is fixed, unique and self-similar', () => {
  const origin = addressOf(0, 0, 0);
  assert.equal(origin, 7 * 8 ** 15);
  assert.equal(addressOf(1, 2, 3), addressOf(1, 2, 3));
  assert.notEqual(addressOf(1, 2, 3), addressOf(2, 1, 3));
  assert.notEqual(addressOf(1, 2, 3), addressOf(1, 2, 4));
  assert.notEqual(addressOf(-1, -1, -1), origin);
  assert.equal(Number.isSafeInteger(addressOf(COORD_LIMIT - 1, COORD_LIMIT - 1, COORD_LIMIT - 1)), true);

  // Dropping the fine octant digits gives the parent: descent is arithmetic.
  const key = addressOf(123, -456, 789);
  assert.equal(ancestorAddress(123, -456, 789, MAX_LEVEL), key);
  assert.equal(ancestorAddress(123, -456, 789, MAX_LEVEL - 1), Math.floor(key / 8));
  assert.equal(ancestorAddress(123, -456, 789, 0), Math.floor(key / 8 ** MAX_LEVEL));

  assert.throws(() => addressOf(0.5, 0, 0), TypeError);
  assert.throws(() => addressOf(COORD_LIMIT, 0, 0), RangeError);

  assert.equal(cellOfMetres(0.039), 1);
  assert.equal(cellOfMetres(-0.001), -1);
  assert.equal(cellOfMetres(0.06), 3);
});

test('occupancy is one bit per cell with colour, brightness and a flat fill list', () => {
  const store = new OccupancyStore();
  assert.equal(store.isFull(3, 4, 5), false);
  assert.equal(store.setFull(3, 4, 5, 0x4f7a3c, 180), true);
  assert.equal(store.setFull(3, 4, 5, 0x4f7a3c, 180), false);
  assert.equal(store.isFull(3, 4, 5), true);
  assert.equal(store.isFull(3, 4, 6), false);
  assert.equal(store.isFull(8, 4, 5), false);
  store.setFull(-1, -1, -1, 0xffffff, 255);
  assert.equal(store.fullCount, 2);
  assert.equal(store.pageCount, 2);

  const fill = store.fillList();
  assert.equal(fill.count, 2);
  const rows = [];
  for (let i = 0; i < fill.count; i++) {
    rows.push([fill.x[i], fill.y[i], fill.z[i], fill.colour[i], fill.brightness[i]]);
  }
  assert.deepEqual(rows, [
    [3, 4, 5, 0x4f7a3c, 180],
    [-1, -1, -1, 0xffffff, 255]
  ]);

  assert.equal(store.clear(3, 4, 5), true);
  assert.equal(store.clear(3, 4, 5), false);
  assert.equal(store.isFull(3, 4, 5), false);
  assert.equal(store.fillList().count, 1);
  assert.equal(store.isFull(COORD_LIMIT, 0, 0), false);

  assert.throws(() => store.setFull(0, 0, 0, -1, 255), RangeError);
  assert.throws(() => store.setFull(0, 0, 0, 0xffffff, 256), RangeError);
  assert.throws(() => store.setFull(COORD_LIMIT, 0, 0, 0xffffff, 255), RangeError);
});

test('linear motion falls onto the ground and reports the bump', () => {
  const store = new OccupancyStore();
  slab(store, -30, 0, -30, 30, 3, 30);
  const physics = new PhysicsWorld(store);
  const body = physics.addBody(createBody({ x: 0, y: 0.6, z: 0, hx: 0.3, hy: 0.4, hz: 0.3, vy: -1 }));
  let lastEvents = [];
  for (let i = 0; i < 120; i++) {
    body.vy -= 9.8 / 60;
    lastEvents = physics.step(1 / 60);
  }
  assert.equal(body.onGround, true);
  assert.ok(Math.abs(body.y - body.hy - 0.06) < 1e-6);
  assert.equal(body.vy, 0);
  assert.ok(lastEvents.some(event => event.axis === 'y' && event.cell[1] === 2));
});

test('collision needs a full neighbour the body moves toward, then box overlap', () => {
  const store = new OccupancyStore();
  slab(store, -30, 0, -30, 30, 3, 30);
  slab(store, 20, 3, -30, 23, 60, 30);
  const physics = new PhysicsWorld(store);
  const body = physics.addBody(createBody({ x: 0, y: 0.06 + 0.4 + 0.001, z: 0, hx: 0.3, hy: 0.4, hz: 0.3, vx: 8 }));
  let events = [];
  for (let i = 0; i < 10 && !events.some(event => event.axis === 'x'); i++) events = physics.step(1 / 60);
  assert.ok(events.some(event => event.axis === 'x' && event.cell[0] === 20));
  assert.equal(body.vx, 0);
  assert.ok(Math.abs(body.x + body.hx - 0.40) < 1e-6);
  assert.ok(physics.stats.coarse >= physics.stats.exact);
  assert.ok(physics.stats.exact >= 1);
  assert.ok(physics.stats.bumps >= 1);

  // Moving away from the wall: the converging filter skips it.
  body.vx = -2;
  const away = physics.step(1 / 60);
  assert.equal(away.some(event => event.axis === 'x'), false);
  assert.equal(physics.stats.bumps, 0);
});

test('a fast body cannot tunnel through a thin wall', () => {
  const store = new OccupancyStore();
  slab(store, -30, 0, -30, 30, 3, 30);
  slab(store, 20, 3, -30, 22, 80, 30);
  const physics = new PhysicsWorld(store);
  const body = physics.addBody(createBody({ x: 0, y: 0.06 + 0.4 + 0.001, z: 0, hx: 0.3, hy: 0.4, hz: 0.3, vx: 60 }));
  const events = physics.step(0.05);
  assert.ok(events.some(event => event.axis === 'x' && event.cell[0] === 20));
  assert.ok(body.x + body.hx <= 0.40 + 1e-6);
  assert.equal(body.vx, 0);
});

test('a grounded body steps up a small ledge and settles on it', () => {
  const store = new OccupancyStore();
  slab(store, -30, 0, -30, 10, 3, 30);
  slab(store, 10, 0, -30, 40, 5, 30);
  const physics = new PhysicsWorld(store);
  const body = physics.addBody(createBody({
    x: -0.15, y: 0.06 + 0.4, z: 0,
    hx: 0.3, hy: 0.4, hz: 0.3,
    vx: 1, stepHeight: 0.08
  }));
  body.onGround = true;
  for (let i = 0; i < 60; i++) {
    body.vx = 1;
    body.vy -= 9.8 / 60;
    physics.step(1 / 60);
  }
  assert.ok(body.x > 0.4, `body should cross the ledge, x=${body.x}`);
  assert.equal(body.onGround, true);
  assert.ok(Math.abs(body.y - body.hy - 0.10) < 1e-6);
});
