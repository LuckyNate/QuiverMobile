import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AtomWorld, AtomPlayer, heightAt, ATOM_METRES as A,
  RING_X, RING_Y, RING_Z, RING_Y0, AIR, SOIL, GRASS, STONE, PLACE_MATERIAL
} from '../../src/engine/atom/atom-world.js';

const mod = (a, n) => ((a % n) + n) % n;
const atomIndex = (w, wx, wy, wz) =>
  mod(wx, RING_X) + RING_X * ((wy - RING_Y0) + RING_Y * mod(wz, RING_Z));

test('atom ring dimensions stay within WebGL2 minimum 3D texture limits', () => {
  assert.ok(A > 0 && A < 0.1, 'one atom is well under 10 cm');
  assert.equal(RING_X, 256);
  assert.equal(RING_Y, 256);
  assert.equal(RING_Z, 256);
  assert.ok(RING_X <= 256 && RING_Y <= 256 && RING_Z <= 256);
  assert.equal(RING_Y0, -40);
  assert.ok(heightAt(0, 0) > 0 && heightAt(0, 0) < 1);
  for (let i = 0; i < 400; i++) {
    const h = heightAt(i * 0.37 - 40, i * 0.53 - 60);
    assert.ok(h > 0 && h < 1.1, `terrain height stays near the surface: ${h}`);
  }
});

test('new AtomWorld fills the ring from the terrain with grass, soil and stone layers', () => {
  const w = new AtomWorld();
  assert.equal(w.voxels.length, RING_X * RING_Y * RING_Z);
  assert.equal(w.rx, -(RING_X >> 1));
  assert.equal(w.rz, -(RING_Z >> 1));
  assert.deepEqual(w.drainUpdates(), [{type: 'full'}]);
  assert.deepEqual(w.drainUpdates(), []);

  for (const [wx, wz] of [[0, 0], [-37, 82], [120, -110], [w.rx + 1, w.rz + 200]]) {
    const hVox = Math.floor(heightAt(wx * A, wz * A) / A);
    const top = w.columnTopY(wx, wz);
    assert.equal(top, hVox - 1, `column top at ${wx},${wz}`);
    assert.equal(w.columnTopMetres(wx, wz), hVox * A);
    assert.equal(w.materialAt(wx, top, wz), GRASS);
    assert.equal(w.materialAt(wx, top - 1, wz), SOIL);
    assert.equal(w.materialAt(wx, top - 2, wz), SOIL);
    assert.equal(w.materialAt(wx, top - 3, wz), STONE);
    assert.equal(w.materialAt(wx, top - 40, wz), STONE);
    assert.equal(w.materialAt(wx, top + 1, wz), AIR);
    assert.equal(w.solidAt(wx, top, wz), true);
    assert.equal(w.solidAt(wx, top + 1, wz), false);
    // The CPU mirror holds the same byte as materialAt.
    assert.equal(w.voxels[atomIndex(w, wx, top, wz)], GRASS);
  }
  // Columns outside the ring answer the terrain function only.
  const far = w.rx - 5000;
  const topFar = w.columnTopY(far, 0);
  assert.equal(topFar, Math.floor(heightAt(far * A, 0) / A) - 1);
  assert.equal(w.materialAt(far, topFar, 0), GRASS);
});

test('follow shifts the ring by slices and keeps the world content in place', () => {
  const w = new AtomWorld();
  w.drainUpdates();
  const probe = [];
  for (let wz = w.rz; wz < w.rz + RING_Z; wz += 17)
    probe.push([20, w.columnTopY(20, wz), wz, w.materialAt(20, w.columnTopY(20, wz), wz)]);
  const oldRx = w.rx;
  // One atom step to the right: one X slice refills, the rest is reused.
  w.follow(A, 0);
  assert.equal(w.rx, oldRx + 1);
  assert.equal(w.rz, -(RING_Z >> 1));
  const newWx = w.rx + RING_X - 1;
  assert.deepEqual(w.drainUpdates(), [{type: 'x', index: mod(newWx, RING_X)}]);
  for (const [wx, wy, wz, mat] of probe) {
    assert.equal(w.materialAt(wx, wy, wz), mat, 'overlapping atom data is carried along');
  }
  assert.equal(w.columnTopY(newWx, w.rz + 5), Math.floor(heightAt(newWx * A, (w.rz + 5) * A) / A) - 1);
  assert.equal(w.voxels[atomIndex(w, newWx, w.columnTopY(newWx, w.rz + 5), w.rz + 5)], GRASS,
    'new X slice texel matches the terrain');

  // One atom step backwards in Z: one Z slice refills at texel mod(newWz).
  const rx2 = w.rx;
  w.follow(A, -A);
  assert.equal(w.rz, -(RING_Z >> 1) - 1);
  assert.equal(w.rx, rx2);
  const newWz = w.rz;
  assert.deepEqual(w.drainUpdates(), [{type: 'z', index: mod(newWz, RING_Z)}]);
  assert.equal(w.materialAt(0, w.columnTopY(0, newWz), newWz), GRASS);
  assert.equal(w.voxels[atomIndex(w, 0, w.columnTopY(0, newWz), newWz)], GRASS,
    'new Z slice texel matches world x = 0');

  // Several slices in one call queue one update per crossed voxel, in order.
  w.follow(A * 4, -A * 2);
  const expected = [];
  for (let wx = rx2 + 1; wx <= rx2 + 3; wx++) expected.push({type: 'x', index: mod(wx + RING_X - 1, RING_X)});
  const targetRz = -2 - (RING_Z >> 1);
  for (let wz = newWz - 1; wz >= targetRz; wz--) expected.push({type: 'z', index: mod(wz, RING_Z)});
  assert.deepEqual(w.drainUpdates(), expected);
  assert.equal(w.rx, oldRx + 4);
  assert.equal(w.rz, -(RING_Z >> 1) - 2);

  // A big jump rebuilds the whole ring and queues a full upload.
  w.follow(100, -50);
  assert.deepEqual(w.drainUpdates(), [{type: 'full'}]);
  assert.equal(w.rx, Math.floor(100 / A) - (RING_X >> 1));
  assert.equal(w.rz, Math.floor(-50 / A) - (RING_Z >> 1));
  assert.equal(w.columnTopY(Math.floor(100 / A), Math.floor(-50 / A)),
    Math.floor(heightAt(Math.floor(100 / A) * A, Math.floor(-50 / A) * A) / A) - 1);
});

test('setVoxel digs and places one atom, writes the mirror and keeps edits across ring shifts', () => {
  const w = new AtomWorld();
  w.drainUpdates();
  const wx = 12, wz = -9;
  const top = w.columnTopY(wx, wz);
  const dig = w.voxels[atomIndex(w, wx, top, wz)];
  assert.equal(dig, GRASS);

  // Dig the top grass atom: it becomes air, the column top drops one atom.
  assert.equal(w.setVoxel(wx, top, wz, AIR), true);
  assert.equal(w.materialAt(wx, top, wz), AIR);
  assert.equal(w.columnTopY(wx, wz), top - 1);
  assert.equal(w.materialAt(wx, top - 1, wz), SOIL);
  assert.equal(w.editCount, 1);
  assert.deepEqual(w.drainUpdates(), [{
    type: 'cell', tx: mod(wx, RING_X), ty: top - RING_Y0, tz: mod(wz, RING_Z)
  }]);

  // Place a stone atom on the new top: one more edit, column top restored + 1.
  assert.equal(w.setVoxel(wx, top, wz, PLACE_MATERIAL), true);
  assert.equal(w.materialAt(wx, top, wz), STONE);
  assert.equal(w.columnTopY(wx, wz), top);
  assert.equal(w.columnTopMetres(wx, wz), (top + 1) * A);
  assert.equal(w.editCount, 1, 'changing the same atom replaces its edit');
  w.drainUpdates();

  // Place an atom in the air above the column.
  assert.equal(w.setVoxel(wx, top + 4, wz, STONE), true);
  assert.equal(w.columnTopY(wx, wz), top + 4);
  assert.equal(w.materialAt(wx, top + 1, wz), AIR);
  assert.equal(w.editCount, 2);
  w.drainUpdates();

  // Walk the ring a few atoms forward and back: the edits stay in the world.
  for (let k = 1; k <= 4; k++) w.follow(A * k, 0);
  assert.equal(w.materialAt(wx, top, wz), STONE);
  assert.equal(w.materialAt(wx, top + 4, wz), STONE);
  assert.equal(w.columnTopY(wx, wz), top + 4);
  for (let k = 3; k >= 0; k--) w.follow(A * k, 0);
  w.drainUpdates();
  assert.equal(w.materialAt(wx, top, wz), STONE);
  assert.equal(w.materialAt(wx, top + 4, wz), STONE);

  // Jump far away and back: outside the ring the terrain function answers,
  // and the rebuild at the origin restores the edited atoms from the edit map.
  w.follow(80, 40);
  assert.equal(w.materialAt(wx, top, wz), GRASS, 'far from the ring the plain terrain answers');
  w.follow(0, 0);
  assert.equal(w.materialAt(wx, top, wz), STONE);
  assert.equal(w.materialAt(wx, top + 4, wz), STONE);
  w.drainUpdates();

  // Setting an atom back to its terrain material removes the edit.
  const hVox = Math.floor(heightAt(wx * A, wz * A) / A);
  assert.equal(w.setVoxel(wx, top, wz, GRASS), true);
  assert.equal(w.materialAt(wx, top, wz), GRASS);
  assert.equal(w.columnTopY(wx, wz), top + 4);
  assert.equal(w.editCount, 1);
  assert.equal(w.setVoxel(wx, top + 4, wz, AIR), true);
  assert.equal(w.editCount, 0);
  assert.equal(w.columnTopY(wx, wz), hVox - 1);
  assert.equal(w.editColumns.size, 0);

  // Out-of-ring and invalid coordinates are rejected.
  assert.equal(w.setVoxel(w.rx - 1, top, wz, AIR), false);
  assert.equal(w.setVoxel(wx, RING_Y0 + RING_Y, wz, AIR), false);
  assert.throws(() => w.setVoxel(0.5, top, wz, AIR), TypeError);
  assert.throws(() => w.setVoxel(wx, top, wz, 9), RangeError);
  assert.equal(w.editCount, 0);
});

test('raycast walks the ring DDA and reports the hit atom, face normal and distance', () => {
  const w = new AtomWorld();
  const wx = -5, wz = 7;
  const x = (wx + 0.5) * A, z = (wz + 0.5) * A;
  const top = w.columnTopY(wx, wz);
  const topY = (top + 1) * A;

  // Straight down from above: hits the top grass atom on its +Y face.
  let hit = w.raycast({x, y: 3, z}, {x: 0, y: -1, z: 0}, 10);
  assert.ok(hit);
  assert.deepEqual([hit.wx, hit.wy, hit.wz], [wx, top, wz]);
  assert.equal(hit.material, GRASS);
  assert.deepEqual([hit.nx, hit.ny, hit.nz], [0, 1, 0]);
  assert.ok(Math.abs(hit.distance - (3 - topY)) < 1e-6);

  // Dig the grass atom: the same ray hits the soil atom below.
  w.setVoxel(wx, top, wz, AIR);
  hit = w.raycast({x, y: 3, z}, {x: 0, y: -1, z: 0}, 10);
  assert.ok(hit);
  assert.deepEqual([hit.wx, hit.wy, hit.wz], [wx, top - 1, wz]);
  assert.equal(hit.material, SOIL);
  assert.deepEqual([hit.nx, hit.ny, hit.nz], [0, 1, 0]);
  assert.ok(Math.abs(hit.distance - (3 - top * A)) < 1e-6);

  // Place a floating stone atom and shoot it from the side: -X face normal.
  const fy = top + 6;
  assert.equal(w.setVoxel(wx, fy, wz, STONE), true);
  const y = (fy + 0.5) * A;
  const hit2 = w.raycast({x: (wx - 6 + 0.5) * A, y, z}, {x: 1, y: 0, z: 0}, 10);
  assert.ok(hit2);
  assert.deepEqual([hit2.wx, hit2.wy, hit2.wz], [wx, fy, wz]);
  assert.equal(hit2.material, STONE);
  assert.deepEqual([hit2.nx, hit2.ny, hit2.nz], [-1, 0, 0]);
  assert.ok(Math.abs(hit2.distance - 5.5 * A) < 1e-6);

  // Ray into the sky misses; a short reach stops before the ground.
  assert.equal(w.raycast({x, y: 3, z}, {x: 0, y: 1, z: 0}, 10), null);
  w.setVoxel(wx, fy, wz, AIR);
  const above = w.raycast({x, y: 3, z}, {x: 0, y: -1, z: 0}, 10);
  assert.ok(above);
  assert.equal(w.raycast({x, y: 3, z}, {x: 0, y: -1, z: 0}, 0.05), null);
  assert.equal(w.raycast({x, y: 3, z}, {x: 0, y: 0, z: 0}, 10), null);
});

test('AtomPlayer stands on atom tops, jumps, falls, flies and is blocked by walls', () => {
  const w = new AtomWorld();
  const p = new AtomPlayer({world: w});
  assert.equal(p.x, 0);
  assert.equal(p.z, 0);
  assert.equal(p.grounded, true);
  assert.equal(p.feet, p.floor(0, 0));
  assert.equal(p.y, p.feet + 1.65);
  assert.equal(p.flying, false);

  // Standing still keeps the player on the ground.
  p.advance(0.1, {});
  assert.equal(p.grounded, true);
  assert.ok(Math.abs(p.feet - p.floor(0, 0)) < 1e-9);

  // Jump leaves the ground, then gravity returns to the same floor.
  const ground = p.feet;
  p.jump();
  p.advance(0.2, {});
  assert.ok(p.feet > ground, 'jump lifts the feet');
  assert.equal(p.grounded, false);
  p.advance(2, {});
  assert.equal(p.grounded, true);
  assert.ok(Math.abs(p.feet - p.floor(p.x, p.z)) < 1e-9);

  // Digging the ground under the feet lowers the player; placing raises it.
  const floor0 = p.floor(0, 0);
  const top0 = w.columnTopY(0, 0);
  const floorVox = Math.ceil(floor0 / A);
  for (let wy = top0 + 1; wy <= floorVox + 1; wy++) w.setVoxel(0, wy, 0, STONE);
  p.advance(0.5, {});
  assert.ok(Math.abs(p.feet - p.floor(0, 0)) < 1e-9);
  assert.ok(p.feet > floor0, 'placing atoms under the player raises it a full atom at a time');
  for (let wy = top0 + 1; wy <= floorVox + 1; wy++) w.setVoxel(0, wy, 0, AIR);
  p.advance(1, {});
  assert.ok(Math.abs(p.feet - floor0) < 1e-9, 'digging the placed atoms drops the player back');

  // A wall higher than the step-up limit stops walking in its direction.
  p.yaw = -Math.PI / 2;
  p.advance(0.5, {advance: -1});
  const freeX = p.x;
  assert.ok(freeX > 1, 'walks freely when no wall is in the way');
  const startX = 0;
  const baseY = Math.floor(p.floor(startX, 0) / A);
  for (let wx = 20; wx <= 25; wx++) {
    for (let wz = -13; wz <= 13; wz++) {
      for (let dy = 0; dy < 50; dy++) w.setVoxel(wx, baseY + dy, wz, STONE);
    }
  }
  p.x = 0;
  p.z = 0;
  p.feet = p.floor(p.x, p.z);
  p.vy = 0;
  p.grounded = true;
  p.advance(1, {advance: -1});
  assert.ok(p.x < 20 * A, `the wall blocks walking (x = ${p.x})`);

  // Flying moves up and down over the wall and is clamped to the ring.
  p.flight(true);
  p.advance(0.5, {rise: 1, advance: 0});
  assert.ok(p.feet > p.floor(p.x, p.z) + 0.5, 'flight rises above the ground');
  p.advance(20, {rise: 1});
  assert.ok(p.feet <= p.maxFeet + 1e-9, 'flight stays inside the ring');
  p.flight(false);
  p.advance(3, {});
  assert.equal(p.grounded, true);
  assert.equal(p.flying, false);

  // Home returns to the origin with the ground under the feet.
  p.x = 37;
  p.z = -12;
  p.home();
  assert.equal(p.x, 0);
  assert.equal(p.z, 0);
  assert.equal(p.feet, p.floor(0, 0));
  assert.equal(p.grounded, true);
});
