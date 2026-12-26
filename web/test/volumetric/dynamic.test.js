import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MATERIAL_STONE, MATERIAL_SOIL, MATERIAL_MOSS, MATERIAL_SAND, MATERIAL_WATER,
  OBJECT, PLAYER, SPATIAL, SIMULATION
} from '../../src/engine/volumetric/constants.js';
import {WorldStore} from '../../src/engine/volumetric/world-store.js';
import {Mixel} from '../../src/engine/volumetric/mixel.js';
import {SpatialQuery} from '../../src/engine/volumetric/spatial-query.js';
import {ObjectOccupancy} from '../../src/engine/volumetric/object-occupancy.js';
import {WorldTransaction} from '../../src/engine/volumetric/world-transaction.js';
import {Player} from '../../src/engine/volumetric/player.js';

function floorStore() {
  const store = new WorldStore();
  store.add(new Mixel(-400, -20, -1000, 800, 20, 2000, MATERIAL_STONE)); // top y = 0
  store.add(new Mixel(100, 0, -1000, 20, 200, 2000, MATERIAL_STONE)); // wall x 100..120
  return store;
}

function boxesOverlap(a, b) {
  return a.min.x < b.max.x && b.min.x < a.max.x &&
    a.min.y < b.max.y && b.min.y < a.max.y &&
    a.min.z < b.max.z && b.min.z < a.max.z;
}

test('SpatialQuery answers exact occupancy over the store', () => {
  const store = floorStore();
  const query = new SpatialQuery(store);
  assert.equal(query.materialAt(0, 100, 0), 0);
  assert.equal(query.materialAt(0, -1, 0), MATERIAL_STONE);
  assert.equal(query.materialAt(110, 50, 0), MATERIAL_STONE);
  assert.equal(query.occupiedAt(110, 50, 0), true);
  assert.equal(query.groundBelow(0, 0, 50), 0);
  assert.equal(query.groundBelow(110, 0, 50), 50);
  assert.equal(query.groundBelow(110, 0, 300), 200);
  assert.equal(query.groundBelow(150, 0, 50), 0);
  assert.equal(query.ceilingAbove(0, 0, 10), null);
  assert.equal(query.ceilingAbove(110, 0, 0), 0);
  assert.equal(query.isFree({min: {x: -10, y: 0, z: -10}, max: {x: 10, y: 20, z: 10}}), true);
  assert.equal(query.isFree({min: {x: -10, y: -5, z: -10}, max: {x: 10, y: 5, z: 10}}), false);
  assert.ok(query.firstHit({min: {x: 90, y: 0, z: 0}, max: {x: 130, y: 10, z: 10}}));
  assert.equal(query.extentsIn({min: {x: 110, y: 10, z: -5}, max: {x: 111, y: 11, z: -4}}).size, 1);
  const hist = query.materialHistogram({min: {x: 0, y: -20, z: 0}, max: {x: 1, y: 0, z: 1}});
  assert.equal(hist.get(MATERIAL_STONE), 20);
});

test('ObjectOccupancy preserves volume, materials and state across quarter turns', () => {
  const occ = new ObjectOccupancy({owner: 'scout'});
  assert.equal(occ.parts.length, OBJECT.OBJECT_CHARACTER_PARTS.length);
  const pose = {x: 0, y: 0, z: 0, yaw: 0};
  const mixels0 = occ.mixelsAt(pose);
  const bounds0 = occ.boundsAt(pose);
  assert.equal(mixels0.length, occ.parts.length);
  const volume = occ.volumeAt(pose);
  assert.ok(volume > 0);
  for (let yaw = 0; yaw < 4; yaw++) {
    const posed = {x: 100, y: 200, z: 300, yaw};
    const mixels = occ.mixelsAt(posed);
    const bounds = occ.boundsAt(posed);
    assert.equal(occ.volumeAt(posed), volume);
    assert.equal(mixels.length, occ.parts.length);
    let total = 0;
    for (let i = 0; i < mixels.length; i++) {
      const m = mixels[i];
      assert.equal(m.material, occ.parts[i].material);
      assert.equal(m.state.owner, 'scout');
      assert.equal(m.state.index, i);
      assert.equal(m.state, occ.states[i]);
      assert.ok(Number.isInteger(m.x) && Number.isInteger(m.y) && Number.isInteger(m.z));
      assert.ok(m.x >= bounds.min.x && m.x + m.w <= bounds.max.x);
      assert.ok(m.y >= bounds.min.y && m.y + m.h <= bounds.max.y);
      assert.ok(m.z >= bounds.min.z && m.z + m.l <= bounds.max.z);
      for (let j = i + 1; j < mixels.length; j++)
        assert.equal(boxesOverlap(m.bounds, mixels[j].bounds), false);
      total += m.w * m.h * m.l;
    }
    assert.equal(total, volume);
  }
  const rotated = occ.partsAt({x: 0, y: 0, z: 0, yaw: 1});
  for (let i = 0; i < rotated.length; i++)
    assert.equal(rotated[i].state, occ.states[i]);
  assert.notDeepEqual(occ.boundsAt({x: 0, y: 0, z: 0, yaw: 1}), bounds0);
  assert.throws(() => new ObjectOccupancy({owner: 'bad', parts: [
    {part: 'a', x: 0, y: 0, z: 0, w: 1, h: 1, l: 1, material: MATERIAL_STONE},
    {part: 'b', x: 0.5, y: 0, z: 0, w: 1, h: 1, l: 1, material: MATERIAL_STONE}
  ]}), /overlap/i);
  assert.throws(() => occ.partsAt({x: 0.5, y: 0, z: 0}), /integer/i);
});

test('WorldTransaction spawns, moves, rotates and removes objects atomically', () => {
  const store = floorStore();
  const tx = new WorldTransaction({store});
  const occ = new ObjectOccupancy({owner: 'scout'});
  const startRevision = store.revision;
  const record = tx.spawnObject(occ, {x: 0, y: 0, z: 0, yaw: 0});
  assert.equal(record.ids.length, occ.parts.length);
  assert.ok(store.revision > startRevision);
  assert.ok(store.mixelAt(0, 80, 0), 'torso occupies its Planck');
  assert.equal(store.mixelAt(0, 80, 0).state.owner, 'scout');

  // Blocked spawn must not change the store.
  const blocker = new ObjectOccupancy({owner: 'blocker'});
  const revBefore = store.revision;
  const countBefore = store.mixelCount;
  assert.throws(() => tx.spawnObject(blocker, {x: 0, y: 0, z: 0, yaw: 0}), /blocked/i);
  assert.equal(store.revision, revBefore);
  assert.equal(store.mixelCount, countBefore);

  // Move to a free spot: old addresses vacate, new ones claim in one revision.
  const afterSpawnRev = store.revision;
  const moved = tx.moveObject('scout', {x: 50, y: 0, z: 0, yaw: 1});
  assert.equal(store.revision, afterSpawnRev + 1);
  assert.equal(store.mixelAt(0, 80, 0), null);
  assert.equal(store.mixelAt(50, 80, 0).state.owner, 'scout');
  assert.equal(store.mixelAt(50, 80, 0).state.index, 2);
  assert.equal(store.mixelAt(50, 80, 0).material, MATERIAL_MOSS);
  assert.equal(moved.pose.yaw, 1);
  assert.equal(moved.ids.length, occ.parts.length);

  // Add a wall ahead at x = 150..170; a swept move into it fails atomically.
  store.add(new Mixel(150, 0, -100, 20, 200, 200, MATERIAL_STONE));
  const rev = store.revision;
  const idsBefore = [...tx.objectRecord('scout').ids];
  const attempt = tx.tryMoveObject('scout', {x: 150, y: 0, z: 0, yaw: 1}, {returnHits: true});
  assert.equal(attempt.ok, false);
  assert.ok(attempt.hits.length > 0);
  assert.equal(store.revision, rev);
  assert.deepEqual(tx.objectRecord('scout').ids, idsBefore);
  assert.throws(() => tx.moveObject('scout', {x: 150, y: 0, z: 0, yaw: 1}), /blocked/i);
  assert.equal(store.revision, rev);
  assert.equal(store.mixelAt(50, 80, 0).state.owner, 'scout');

  const removed = tx.removeObject('scout');
  assert.equal(removed.owner, 'scout');
  assert.equal(store.mixelAt(50, 80, 0), null);
  assert.equal(tx.objectRecord('scout'), null);
  assert.throws(() => tx.removeObject('scout'), /Unknown/);
});

test('Player walks, collides, jumps, flies and falls on exact occupancy', () => {
  const store = floorStore();
  const query = new SpatialQuery(store);
  const player = new Player({query, position: {x: 0, y: 0, z: 0}, yaw: 0});
  // Settle onto the floor.
  let state = player.update(1 / 60, {});
  assert.equal(state.onGround, true);
  assert.equal(state.py, 0);

  // Walking forward (yaw 0 => -z) moves on the floor.
  const startZ = state.pz;
  for (let i = 0; i < 30; i++) state = player.update(1 / 60, {moveZ: 1});
  assert.ok(state.pz < startZ - 100, 'player should walk forward');
  assert.equal(state.py, 0);
  assert.equal(state.onGround, true);

  // HUGE walk: a wall at x = 100..120 blocks the player (radius 25 Plancks).
  player.teleport({x: 0.2, y: 0, z: 0}, {yaw: -Math.PI / 2});
  for (let i = 0; i < 120; i++) state = player.update(1 / 60, {moveZ: 1});
  assert.ok(state.px + player.halfWidth <= 100);
  assert.ok(state.px + player.halfWidth >= 98, 'player should stand against the wall');
  assert.equal(state.onGround, true);

  // Jump leaves the ground and lands again.
  player.teleport({x: 0, y: 0, z: 0}, {yaw: 0});
  player.update(1 / 60, {});
  let peak = 0;
  state = player.update(1 / 60, {jump: true});
  for (let i = 0; i < 90; i++) {
    state = player.update(1 / 60, {});
    if (state.py > peak) peak = state.py;
  }
  assert.ok(peak > 20, `jump peak ${peak} should rise above 20 Plancks`);
  assert.equal(state.py, 0);
  assert.equal(state.onGround, true);

  // Fly mode rises without support and lands when disabled.
  player.setFlying(true);
  const startEye = player.eyePosition().y;
  for (let i = 0; i < 30; i++) state = player.update(1 / 60, {up: true});
  assert.ok(player.eyePosition().y > startEye + 0.5);
  player.setFlying(false);
  for (let i = 0; i < 240; i++) state = player.update(1 / 60, {});
  assert.equal(state.py, 0);

  // Water slows fall / supports swimming: put a water box over the floor.
  store.add(new Mixel(-100, 0, -100, 100, 80, 100, MATERIAL_WATER));
  player.teleport({x: -0.5, y: 0.2, z: -0.5});
  for (let i = 0; i < 20; i++) state = player.update(1 / 60, {});
  assert.equal(state.inWater, true);
  const yBefore = state.py;
  let swimPeak = yBefore;
  for (let i = 0; i < 40; i++) {
    state = player.update(1 / 60, {jump: true});
    if (state.py > swimPeak) swimPeak = state.py;
  }
  assert.ok(swimPeak > yBefore + 10, 'swimming up in water should rise');
  assert.ok(swimPeak <= 140, 'player does not launch far above the water box');

  // Eye height matches the constant.
  const st = player.state();
  assert.ok(Math.abs((st.eye.y - st.position.y) - PLAYER.PLAYER_EYE_METRES) < 1e-9);
  assert.equal(player.halfWidth, Math.round(PLAYER.PLAYER_FOOT_RADIUS_METRES / SPATIAL.PLANCK_METRES));
  assert.ok(SIMULATION.SIM_FIXED_STEP > 0);
});
