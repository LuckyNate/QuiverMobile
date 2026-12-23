import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../../src/engine/core/world.js';
import {ElevationField} from '../../src/engine/core/elevation-field.js';
import {TerrainStreamer} from '../../src/engine/core/terrain-streamer.js';
import {Player, EYE, SIZE, CEILING, RADIUS, HEAD} from '../../src/engine/play/player.js';
import {Controls} from '../../src/engine/play/controls.js';
import {PER_METER, LIMIT} from '../../src/engine/core/planck.js';

// Parity gate for the Player and Controls on the 10 cm Planck. The new Player
// reads ground solidity from the shared World (installed from full-resolution
// 10 m terrain chunks around the origin); the reference floor samples the same
// elevation field over the footprint circle at the same 10 cm stride. Movement constants,
// wrapping, jumping, flying, falling and the Planck-unit water body keep the
// working sandbox values.

const clamp = (n, a, b) => Math.max(a, Math.min(n, b));
const STRIDE = Math.max(1, Math.round(PER_METER / 10));
const field = new ElevationField();

function referenceFloor(x, z, world = null) {
  let top = -LIMIT;
  const height = world
    ? (i, j) => { const h = world.topSolidAt(i, j); return h === null ? -LIMIT : h + 1; }
    : (i, j) => field.height(i, j);
  const i0 = Math.floor((x - RADIUS) * PER_METER), i1 = Math.floor((x + RADIUS) * PER_METER);
  const j0 = Math.floor((z - RADIUS) * PER_METER), j1 = Math.floor((z + RADIUS) * PER_METER);
  const sample = (i, j) => {
    const dx = x - clamp(x, i / PER_METER, (i + 1) / PER_METER);
    const dz = z - clamp(z, j / PER_METER, (j + 1) / PER_METER);
    if (dx * dx + dz * dz <= RADIUS * RADIUS) top = Math.max(top, height(i, j));
  };
  for (let i = i0; i <= i1; i += STRIDE) {
    for (let j = j0; j < j1; j += STRIDE) sample(i, j);
    sample(i, j1);
  }
  if ((i1 - i0) % STRIDE) for (let j = j0; j <= j1; j += STRIDE) sample(i1, j);
  return top / PER_METER;
}

/** Exact footprint floor: every Planck cell is sampled (no stride). */
function exactFloor(x, z) {
  let top = -LIMIT;
  for (let i = Math.floor((x - RADIUS) * PER_METER); i <= Math.floor((x + RADIUS) * PER_METER); i++)
    for (let j = Math.floor((z - RADIUS) * PER_METER); j <= Math.floor((z + RADIUS) * PER_METER); j++) {
      const dx = x - clamp(x, i / PER_METER, (i + 1) / PER_METER);
      const dz = z - clamp(z, j / PER_METER, (j + 1) / PER_METER);
      if (dx * dx + dz * dz <= RADIUS * RADIUS) top = Math.max(top, field.height(i, j));
    }
  return top / PER_METER;
}

function streamedWorld() {
  const world = new World();
  const streamer = new TerrainStreamer({world, field, budget: 1});
  streamer.update(0, 0);
  while (streamer.pendingCount) streamer.update(0, 0);
  return {world, streamer};
}

test('Player floor follows the terrain elevation field over the swept footprint', () => {
  const {world} = streamedWorld();
  const player = new Player({world});
  // Stay inside the first full-resolution 10 m chunk: the 0.25 m footprint
  // stays inside the loaded 10 cm region.
  let samples = 0;
  for (const x of [.32, .38, .44, .50, .56]) for (const z of [.32, .38, .44, .50, .56]) {
    const floor = player.floor(x, z);
    const exact = exactFloor(x, z);
    assert.equal(floor, referenceFloor(x, z), `floor matches the footprint sample at (${x}, ${z})`);
    assert.ok(floor <= exact + 1e-12, 'stride floor never exceeds the exact footprint floor');
    assert.ok(exact - floor <= .06, 'stride floor stays within a few centimetres of the exact floor');
    samples++;
  }
  assert.ok(samples > 20);
  // Across the loaded chunks the floor stays the sampled World column height.
  for (const x of [.05, 1.3, 1.9]) for (const z of [.22, .8, 2.2])
    assert.equal(player.floor(x, z), referenceFloor(x, z, world), `floor matches World columns at (${x}, ${z})`);
  assert.equal(player.column(10, 20), field.height(10, 20), 'column surface is the field height in Plancks');
  assert.equal(player.floor(500, 500), -LIMIT / PER_METER, 'unloaded ground is empty');
});

test('Player advance matches the reference movement step for step', () => {
  const {world} = streamedWorld();
  const player = new Player({world});
  // Start inside the loaded circle, standing on the terrain.
  player.x = .32; player.z = .32; player.yaw = 0; player.pitch = 0;
  player.vy = 0; player.flying = false; player.grounded = true;
  player.y = player.floor(player.x, player.z) + EYE;
  player.waterBody = null;

  const legacy = {
    x: player.x, y: player.y, z: player.z, yaw: 0, pitch: 0,
    vy: 0, flying: false, grounded: true, waterBody: null
  };
  const wrapSize = v => v - SIZE * Math.floor(v / SIZE);
  function legacyJump() {
    if (!legacy.flying && legacy.grounded) {
      legacy.vy = 5.2;
      legacy.grounded = false;
    }
  }
  function legacyFlight(on) {
    legacy.flying = on;
    legacy.vy = 0;
  }
  function legacyStep(dt, input = {}) {
    const moveX = input.moveX ?? 0, moveZ = input.moveZ ?? 0;
    legacy.yaw += (input.turn ?? 0) * dt * 1.8;
    legacy.pitch = clamp(legacy.pitch + (input.tilt ?? 0) * dt * 1.5, -1.56, 1.56);
    const ax = moveX + (input.strafe ?? 0), az = moveZ + (input.advance ?? 0);
    const speed = (legacy.flying ? 14 : 6) * dt / Math.max(1, Math.hypot(ax, az));
    const dx = (ax * Math.cos(legacy.yaw) + az * Math.sin(legacy.yaw)) * speed;
    const dz = (az * Math.cos(legacy.yaw) - ax * Math.sin(legacy.yaw)) * speed;
    const beforeX = legacy.x, beforeZ = legacy.z, beforeY = legacy.y;
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) * PER_METER));
    for (let i = 0; i < n; i++) {
      const limit = legacy.y - EYE + (!legacy.flying && legacy.grounded ? .41 : .001);
      if (referenceFloor(legacy.x + dx / n, legacy.z, world) <= limit) legacy.x = wrapSize(legacy.x + dx / n);
      if (referenceFloor(legacy.x, legacy.z + dz / n, world) <= limit) legacy.z = wrapSize(legacy.z + dz / n);
    }
    const seam = [
      Math.abs(beforeX - legacy.x) > SIZE / 2 ? 'X' : '',
      Math.abs(beforeZ - legacy.z) > SIZE / 2 ? 'Z' : ''
    ].filter(Boolean);
    if (legacy.flying) legacy.vy = 10 * (input.rise ?? 0);
    else legacy.vy -= 9.81 * dt;
    const floor = referenceFloor(legacy.x, legacy.z, world) + EYE;
    legacy.y = clamp(legacy.y + legacy.vy * dt, floor, CEILING - HEAD);
    legacy.grounded = legacy.y <= floor + .00001;
    if (legacy.grounded || legacy.y >= CEILING - HEAD) legacy.vy = 0;
    legacy.waterBody = {
      x: Math.floor(legacy.x * PER_METER), z: Math.floor(legacy.z * PER_METER),
      feet: (legacy.y - EYE) * PER_METER, radius: RADIUS * PER_METER,
      vx: (wrapSize(legacy.x - beforeX + SIZE / 2) - SIZE / 2) * PER_METER / dt,
      vz: (wrapSize(legacy.z - beforeZ + SIZE / 2) - SIZE / 2) * PER_METER / dt,
      vy: (legacy.y - beforeY) * PER_METER / dt
    };
    return seam;
  }
  function legacyAdvance(dt, input = {}) {
    const n = Math.ceil(dt * 60);
    let seam = [];
    for (let i = 0; i < n; i++) seam = legacyStep(dt / n, input);
    return seam;
  }

  function close(a, b, label) {
    assert.ok(Math.abs(a - b) < 1e-9, `${label}: ${a} !== ${b}`);
  }
  function compare(label) {
    for (const key of ['x', 'y', 'z', 'yaw', 'pitch', 'vy'])
      close(player[key], legacy[key], `${label} ${key}`);
    assert.equal(player.grounded, legacy.grounded, `${label} grounded`);
    assert.equal(player.flying, legacy.flying, `${label} flying`);
    if (legacy.waterBody === null) {
      assert.equal(player.waterBody, null, `${label} waterBody`);
    } else {
      for (const key of ['x', 'z', 'feet', 'radius', 'vx', 'vz', 'vy'])
        close(player.waterBody[key], legacy.waterBody[key], `${label} waterBody.${key}`);
    }
  }
  function advance(dt, input, label) {
    const seam = player.advance(dt, input);
    const legacySeam = legacyAdvance(dt, input);
    assert.deepEqual(seam, legacySeam, `${label} seam`);
    compare(label);
  }

  const frames = 1 / 60;
  for (let i = 0; i < 6; i++) advance(frames, {advance: -1}, `walk ${i}`);
  for (let i = 0; i < 15; i++) advance(frames, {turn: 1}, `turn ${i}`);
  for (let i = 0; i < 6; i++) advance(frames, {advance: -1, strafe: .5}, `diagonal ${i}`);
  player.jump(); legacyJump();
  for (let i = 0; i < 40; i++) advance(1 / 30, {}, `jump ${i}`);
  for (let i = 0; i < 4; i++) advance(frames, {strafe: 1}, `strafe ${i}`);
  player.flight(true); legacyFlight(true);
  for (let i = 0; i < 10; i++) advance(frames, {rise: 1}, `rise ${i}`);
  for (let i = 0; i < 4; i++) advance(frames, {moveX: 1}, `fly ${i}`);
  player.flight(false); legacyFlight(false);
  for (let i = 0; i < 60; i++) advance(frames, {}, `fall ${i}`);
  assert.ok(player.grounded, 'landed after the fall');
  assert.ok(player.waterBody.feet > 0, 'water body reaches the solver in Plancks');
});

test('Controls input mapping matches the working sandbox pressed() expressions', () => {
  const canvas = {addEventListener() {}, removeEventListener() {}};
  const stick = {
    addEventListener() {}, removeEventListener() {},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 110, height: 110}),
    firstElementChild: {style: {}}
  };
  const target = {
    handlers: new Map(),
    addEventListener(type, fn) { this.handlers.set(type, fn); },
    removeEventListener() {}
  };
  const controls = new Controls({canvas, stick, target});
  const pressed = (...names) => Number(names.some(name => controls.keys.has(name)));
  const codes = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowLeft', 'ArrowRight',
    'ArrowUp', 'ArrowDown', 'Space', 'KeyE', 'ShiftLeft', 'KeyQ', 'up', 'down'];
  const sets = codes.map(code => [code]);
  sets.push([], ['KeyW', 'KeyD'], ['ArrowLeft', 'ArrowUp', 'Space'],
    ['KeyE', 'ShiftLeft'], ['KeyS', 'KeyA', 'ArrowRight', 'ArrowDown'],
    ['up', 'KeyQ'], codes.slice());
  for (const held of sets) {
    controls.keys = new Set(held);
    controls.moveX = held.includes('KeyD') ? .25 : -.4;
    controls.moveZ = held.includes('KeyW') ? .5 : .75;
    const input = controls.input();
    assert.equal(input.strafe, pressed('KeyD') - pressed('KeyA'));
    assert.equal(input.advance, pressed('KeyS') - pressed('KeyW'));
    assert.equal(input.turn, pressed('ArrowLeft') - pressed('ArrowRight'));
    assert.equal(input.tilt, pressed('ArrowUp') - pressed('ArrowDown'));
    assert.equal(input.rise, pressed('up', 'Space', 'KeyE') - pressed('down', 'ShiftLeft', 'KeyQ'));
    assert.equal(input.moveX, controls.moveX);
    assert.equal(input.moveZ, controls.moveZ);
  }
  controls.dispose();
});
