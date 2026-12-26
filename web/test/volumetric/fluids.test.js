import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MATERIAL_STONE, MATERIAL_WATER, MATERIAL_SAND, MATERIAL_MUD, FLUIDS
} from '../../src/engine/volumetric/constants.js';
import {WorldStore} from '../../src/engine/volumetric/world-store.js';
import {Mixel} from '../../src/engine/volumetric/mixel.js';
import {MaterialSolvers} from '../../src/engine/volumetric/material-solvers.js';

function region(minX, minY, minZ, maxX, maxY, maxZ) {
  return {min: {x: minX, y: minY, z: minZ}, max: {x: maxX, y: maxY, z: maxZ}};
}

function materialVolume(store, material) {
  let volume = 0n;
  for (const mixel of store.mixels.values())
    if (mixel.material === material) volume += mixel.volumePL;
  return volume;
}

function settleUntilRest(solver, bounds, maxSteps = 120) {
  let result = null;
  for (let i = 0; i < maxSteps; i++) {
    result = solver.step(bounds, FLUIDS.WATER_FIXED_STEP);
    if (!result.changed) break;
  }
  return result;
}

test('Water falls, spreads and conserves its volume in a closed patch', () => {
  const store = new WorldStore();
  store.add(new Mixel(0, -1, 0, 16, 1, 16, MATERIAL_STONE)); // floor top y = 0
  store.add(new Mixel(3, 12, 3, 4, 4, 4, MATERIAL_WATER)); // floating 64-cell cube
  const volumeBefore = store.volumePL;
  const waterBefore = materialVolume(store, MATERIAL_WATER);
  assert.equal(waterBefore, 64n);
  const solver = new MaterialSolvers({store});
  const bounds = region(0, 0, 0, 16, 16, 16);
  const first = solver.step(bounds, FLUIDS.WATER_FIXED_STEP);
  assert.equal(first.changed, true);
  assert.ok(first.moves > 0);
  assert.equal(first.waterCells, 64);
  assert.equal(store.volumePL, volumeBefore);
  assert.equal(materialVolume(store, MATERIAL_WATER), waterBefore);

  let result = first;
  let steps = 0;
  while (!solver.isSleeping() && steps++ < 120) {
    result = solver.step(bounds, FLUIDS.WATER_FIXED_STEP);
    assert.equal(store.volumePL, volumeBefore);
    assert.equal(materialVolume(store, MATERIAL_WATER), waterBefore);
    assert.equal(result.waterCells, 64);
  }
  assert.equal(solver.isSleeping(), true);
  assert.equal(result.changed, false);
  // Resting water sits on the floor and spread wider than its old column.
  let minX = 16, maxX = -1, minY = 16, maxY = -1, minZ = 16, maxZ = -1, cells = 0;
  for (let y = 0; y < 16; y++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
    const mixel = store.mixelAt(x, y, z);
    if (!mixel || mixel.material !== MATERIAL_WATER) continue;
    cells++;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  assert.equal(cells, 64);
  assert.equal(minY, 0);
  assert.equal(maxY, 0, 'resting water should level into a single layer');
  assert.ok(maxX - minX + 1 >= 8, 'water should spread across the floor');
  assert.ok(maxZ - minZ + 1 >= 4);

  // Sleeping patch does no work until woken.
  const sleeping = solver.step(bounds, FLUIDS.WATER_FIXED_STEP);
  assert.equal(sleeping.changed, false);
  assert.equal(sleeping.moves, 0);
  solver.wake();
  assert.equal(solver.isSleeping(), false);
});

test('Sand falls through water by paired displacement and preserves both counts', () => {
  const store = new WorldStore();
  store.add(new Mixel(0, -1, 0, 12, 1, 12, MATERIAL_STONE));
  store.add(new Mixel(2, 0, 2, 8, 4, 8, MATERIAL_WATER)); // 256 water cells
  store.add(new Mixel(4, 4, 4, 2, 2, 2, MATERIAL_SAND)); // 8 sand cells above water
  const volumeBefore = store.volumePL;
  const waterBefore = materialVolume(store, MATERIAL_WATER);
  const sandBefore = materialVolume(store, MATERIAL_SAND);
  assert.equal(waterBefore, 256n);
  assert.equal(sandBefore, 8n);
  const solver = new MaterialSolvers({store});
  const bounds = region(0, 0, 0, 12, 12, 12);
  let sawSwap = false;
  for (let i = 0; i < 80; i++) {
    const result = solver.step(bounds, FLUIDS.WATER_FIXED_STEP);
    assert.equal(result.waterCells, 256);
    assert.equal(result.sandCells, 8);
    assert.equal(store.volumePL, volumeBefore);
    assert.equal(materialVolume(store, MATERIAL_WATER), waterBefore);
    assert.equal(materialVolume(store, MATERIAL_SAND), sandBefore);
    if (result.changed) sawSwap = true;
    if (!result.changed) break;
  }
  assert.equal(sawSwap, true);
  // All sand now rests at the container floor below the water surface.
  let sandAtFloor = 0, totalSand = 0;
  for (let y = 0; y < 12; y++) for (let z = 0; z < 12; z++) for (let x = 0; x < 12; x++) {
    const mixel = store.mixelAt(x, y, z);
    if (!mixel || mixel.material !== MATERIAL_SAND) continue;
    totalSand++;
    if (y === 0) sandAtFloor++;
  }
  assert.equal(totalSand, 8);
  assert.equal(sandAtFloor, 8, 'sand should sink to the floor through water');
});

test('Mud is cohesive and stays at rest; state sleeps and wakes', () => {
  const store = new WorldStore();
  store.add(new Mixel(0, -1, 0, 10, 1, 10, MATERIAL_STONE));
  const mud = new Mixel(4, 6, 4, 2, 2, 2, MATERIAL_MUD);
  const mudId = store.add(mud);
  const volumeBefore = store.volumePL;
  const solver = new MaterialSolvers({store});
  const bounds = region(0, 0, 0, 10, 10, 10);
  const first = solver.step(bounds, FLUIDS.WATER_FIXED_STEP);
  assert.equal(first.moves, 0);
  assert.equal(first.changed, false);
  assert.equal(store.volumePL, volumeBefore);
  assert.ok(store.mixels.has(mudId));
  assert.equal(store.mixelAt(4, 6, 4).material, MATERIAL_MUD);
  let sleeping = false;
  for (let i = 0; i < 6; i++) {
    const r = solver.step(bounds, FLUIDS.WATER_FIXED_STEP);
    if (r.sleeping) { sleeping = true; break; }
  }
  assert.equal(sleeping, true);
  assert.equal(solver.isSleeping(), true);
  solver.wake();
  assert.equal(solver.isSleeping(), false);
  const woken = solver.step(bounds, FLUIDS.WATER_FIXED_STEP);
  assert.equal(woken.changed, false);
});

test('Patch boundaries keep outside remainders exact', () => {
  const store = new WorldStore();
  // Region covers x 0..12 only; water extends to x 16.
  const water = new Mixel(10, 10, 2, 6, 2, 6, MATERIAL_WATER);
  store.add(water);
  const volumeBefore = store.volumePL;
  const solver = new MaterialSolvers({store});
  const bounds = region(0, 0, 0, 12, 16, 16);
  const result = solver.step(bounds, FLUIDS.WATER_FIXED_STEP);
  assert.equal(result.changed, true);
  assert.equal(result.waterCells, 24); // 2 x 2 x 6 cells inside the patch
  assert.equal(store.volumePL, volumeBefore);
  assert.equal(materialVolume(store, MATERIAL_WATER), 72n);
  // The outside remainder stays where it was.
  assert.equal(store.mixelAt(14, 10, 3).material, MATERIAL_WATER);
  assert.equal(store.mixelAt(15, 11, 7).material, MATERIAL_WATER);
  // Inside water moved down one layer in its first step within the patch.
  assert.equal(store.mixelAt(10, 11, 3), null);
  assert.equal(store.mixelAt(10, 9, 3).material, MATERIAL_WATER);
});

test('Oversized solver regions and bad inputs are rejected', () => {
  const store = new WorldStore();
  const solver = new MaterialSolvers({store});
  assert.throws(() => solver.step(region(0, 0, 0, 64, 64, 64)), /FLUID_SOLVER_MAX_VOLUME_PLANCKS/);
  assert.throws(() => solver.step(region(5, 0, 0, 5, 1, 1)), /positive size/i);
  assert.throws(() => solver.step(null), /bounds/i);
  assert.throws(() => solver.step(region(0, 0, 0, 1, 1, 1), -1), /non-negative/);
});
