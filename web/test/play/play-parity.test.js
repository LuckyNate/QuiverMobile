import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../../src/engine/core/world.js';
import {TerrainSource} from '../../src/engine/core/terrain-source.js';
import {Player, EYE} from '../../src/engine/play/player.js';
import {Controls} from '../../src/engine/play/controls.js';
import {
  elevation as legacyElevation, wrap as legacyWrap, SIZE as LEGACY_SIZE,
  LIMIT as LEGACY_LIMIT
} from '../../src/engine/space/sandbox.js';
import {PER_METER as LEGACY_PER_METER} from '../../src/engine/space/mixel.js';

// Parity gate before the legacy player, controls and HUD in game/sandbox.js
// are replaced. The new Player reads ground solidity from the shared World
// (installed from the new terrain tiles); the legacy floor mirror uses the
// working elevation function. Walking, turning, jumping, flying, falling and
// the water body must agree step for step.

const clamp = (n, a, b) => Math.max(a, Math.min(n, b));
const legacyEye = 1.65, legacyHead = .15, legacyRadius = .25;
const legacyCeiling = LEGACY_LIMIT / LEGACY_PER_METER;

function legacyColumn(x, z) { return legacyElevation(x, z); }

function legacyFloor(x, z) {
  let top = -LEGACY_LIMIT;
  for (let i = Math.floor((x - legacyRadius) * LEGACY_PER_METER);
       i <= Math.floor((x + legacyRadius) * LEGACY_PER_METER); i++)
    for (let j = Math.floor((z - legacyRadius) * LEGACY_PER_METER);
         j <= Math.floor((z + legacyRadius) * LEGACY_PER_METER); j++) {
      const dx = x - clamp(x, i / LEGACY_PER_METER, (i + 1) / LEGACY_PER_METER);
      const dz = z - clamp(z, j / LEGACY_PER_METER, (j + 1) / LEGACY_PER_METER);
      if (dx * dx + dz * dz <= legacyRadius * legacyRadius)
        top = Math.max(top, legacyColumn(i, j));
    }
  return top / LEGACY_PER_METER;
}

test('Player floor matches the working legacy elevation floor on a new terrain tile', () => {
  const world = new World();
  const source = new TerrainSource({world});
  const tile = source.buildTile(0, 0);
  source.install(tile);
  const player = new Player({world});

  let samples = 0;
  for (const x of [.5, 1.7, 3.1, 4.9, 6.2, 7.5, 8.8, 10.1, 11.4, 12]) {
    for (const z of [.5, 1.3, 2.2, 3.4, 4.1, 5.0, 5.8]) {
      assert.equal(player.floor(x, z), legacyFloor(x, z), `floor at (${x}, ${z})`);
      samples++;
    }
  }
  assert.ok(samples > 50);
  const h = tile.heights[40 + 128 * 20];
  assert.equal(player.column(40, 20), h, 'column surface is the terrain height in Plancks');
});

test('Player advance matches the working legacy movement step for step', () => {
  const world = new World();
  const source = new TerrainSource({world});
  source.install(source.buildTile(0, 0));
  const player = new Player({world});
  // Start inside the loaded tile, standing on the terrain.
  player.x = 4; player.z = 5; player.yaw = 0; player.pitch = 0;
  player.vy = 0; player.flying = false; player.grounded = true;
  player.y = player.floor(player.x, player.z) + EYE;
  player.waterBody = null;

  // Legacy mirror of the working game step on legacy elevation columns.
  const legacy = {
    x: player.x, y: player.y, z: player.z, yaw: 0, pitch: 0,
    vy: 0, flying: false, grounded: true, waterBody: null
  };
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
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) * LEGACY_PER_METER));
    for (let i = 0; i < n; i++) {
      const limit = legacy.y - legacyEye + (!legacy.flying && legacy.grounded ? .41 : .001);
      if (legacyFloor(legacy.x + dx / n, legacy.z) <= limit) legacy.x = legacyWrap(legacy.x + dx / n);
      if (legacyFloor(legacy.x, legacy.z + dz / n) <= limit) legacy.z = legacyWrap(legacy.z + dz / n);
    }
    const seam = [
      Math.abs(beforeX - legacy.x) > LEGACY_SIZE / 2 ? 'X' : '',
      Math.abs(beforeZ - legacy.z) > LEGACY_SIZE / 2 ? 'Z' : ''
    ].filter(Boolean);
    if (legacy.flying) legacy.vy = 10 * (input.rise ?? 0);
    else legacy.vy -= 9.81 * dt;
    const floor = legacyFloor(legacy.x, legacy.z) + legacyEye;
    legacy.y = clamp(legacy.y + legacy.vy * dt, floor, legacyCeiling - legacyHead);
    legacy.grounded = legacy.y <= floor + .00001;
    if (legacy.grounded || legacy.y >= legacyCeiling - legacyHead) legacy.vy = 0;
    legacy.waterBody = {
      x: Math.floor(legacy.x * LEGACY_PER_METER), z: Math.floor(legacy.z * LEGACY_PER_METER),
      feet: (legacy.y - legacyEye) * LEGACY_PER_METER, radius: legacyRadius * LEGACY_PER_METER,
      vx: (legacyWrap(legacy.x - beforeX + LEGACY_SIZE / 2) - LEGACY_SIZE / 2) * LEGACY_PER_METER / dt,
      vz: (legacyWrap(legacy.z - beforeZ + LEGACY_SIZE / 2) - LEGACY_SIZE / 2) * LEGACY_PER_METER / dt,
      vy: (legacy.y - beforeY) * LEGACY_PER_METER / dt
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
  for (let i = 0; i < 20; i++) advance(frames, {advance: -1}, `walk ${i}`);
  for (let i = 0; i < 15; i++) advance(frames, {turn: 1}, `turn ${i}`);
  for (let i = 0; i < 15; i++) advance(frames, {advance: -1, strafe: .5}, `diagonal ${i}`);
  player.jump(); legacyJump();
  for (let i = 0; i < 40; i++) advance(1 / 30, {}, `jump ${i}`);
  for (let i = 0; i < 10; i++) advance(frames, {strafe: 1}, `strafe ${i}`);
  player.flight(true); legacyFlight(true);
  for (let i = 0; i < 15; i++) advance(frames, {rise: 1}, `rise ${i}`);
  for (let i = 0; i < 5; i++) advance(frames, {moveX: 1}, `fly ${i}`);
  player.flight(false); legacyFlight(false);
  for (let i = 0; i < 60; i++) advance(frames, {}, `fall ${i}`);
  assert.ok(player.x > 0 && player.x < 12.8 && player.z > 0 && player.z < 6.4, 'stayed inside the loaded tile');
  assert.equal(player.grounded, true, 'landed after the fall');
  assert.ok(player.waterBody.feet > 0, 'water body reaches the solver');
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
  // Exercise each key on its own, then combinations, and compare the input
  // snapshot with the expressions the working game/sandbox.js uses.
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
