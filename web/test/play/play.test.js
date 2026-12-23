import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../../src/engine/core/world.js';
import {Mixel} from '../../src/engine/core/mixel.js';
import {CHUNK, LIMIT, PER_METER} from '../../src/engine/core/planck.js';
import {Player, EYE, RADIUS, SIZE} from '../../src/engine/play/player.js';
import {Controls} from '../../src/engine/play/controls.js';
import {Hud} from '../../src/engine/play/hud.js';

function fakeTarget() {
  return {
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); },
    emit(type, event = {}) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
    },
    listenerCount(type) { return this.listeners.get(type)?.size ?? 0; }
  };
}

function fakeStick(rect = {left: 0, top: 0, width: 110, height: 110}) {
  const stick = fakeTarget();
  stick.getBoundingClientRect = () => rect;
  stick.firstElementChild = {style: {transform: ''}};
  return stick;
}

function fakeNode() {
  const node = {textContent: '', hidden: false, active: null, style: {}};
  node.classList = {toggle(name, on) { if (name === 'active') node.active = !!on; }};
  return node;
}

function fakeApp() {
  const nodes = new Map();
  return {
    innerHTML: '',
    nodes,
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, fakeNode());
      return nodes.get(selector);
    }
  };
}

test('Player reads ground solidity from the World, moves, blocks, jumps and flies', () => {
  assert.throws(() => new Player({}), TypeError);
  assert.throws(() => new Player({world: {occupiedAt() {}}}), TypeError);

  const world = new World();
  const earth = world.materials.get('earth');
  // One Planck is 5 cm: a 5 m x 0.5 m x 5 m slab fills x/z [0, 100) PL.
  world.addMixel(new Mixel(0, 0, 0, CHUNK, 10, CHUNK, earth));
  const player = new Player({world});

  assert.equal(player.x, SIZE - 3);
  assert.equal(player.z, SIZE - 3);
  assert.equal(player.yaw, -3 * Math.PI / 4);
  assert.equal(player.pitch, -.24);
  assert.equal(player.flying, false);
  assert.equal(player.grounded, true);
  assert.equal(player.floor(player.x, player.z), -LIMIT / PER_METER, 'empty home ground in metres');

  player.x = 1; player.z = 1;
  player.y = player.floor(1, 1) + EYE;
  assert.equal(player.floor(1, 1), .5, 'Mixel top at 10 PL = 0.5 m');
  assert.equal(player.y, .5 + EYE);
  assert.equal(player.column(5, 5), 10);
  assert.equal(player.column(800, 800), -LIMIT, 'empty column');

  // Matter added through the shared World under the 0.25 m footprint changes
  // support immediately.
  world.addMixel(new Mixel(15, 10, 15, 30, 5, 30, earth));
  assert.equal(player.column(35, 35), 15);
  assert.equal(player.floor(1, 1), 15 / PER_METER, 'footprint samples the raised column');

  // Look deltas use the working sensitivity and pitch clamp.
  const beforeYaw = player.yaw, beforePitch = player.pitch;
  player.look(10, 20);
  assert.ok(Math.abs(player.yaw - (beforeYaw - .05)) < 1e-12);
  assert.ok(Math.abs(player.pitch - (beforePitch - .1)) < 1e-12);
  player.look(0, -1e6);
  assert.equal(player.pitch, 1.56);
  player.look(0, 1e6);
  assert.equal(player.pitch, -1.56);

  // Jump leaves the ground and returns under gravity.
  player.yaw = 0; player.pitch = 0; player.grounded = true; player.flying = false;
  player.y = player.floor(player.x, player.z) + EYE;
  assert.equal(player.vy, 0);
  player.jump();
  assert.equal(player.vy, 5.2);
  assert.equal(player.grounded, false);
  player.step(.05, {});
  assert.ok(player.y > player.floor(player.x, player.z) + EYE);

  // Flight rises while input.rise is positive and falls when turned off.
  player.flight(true);
  player.step(.1, {rise: 1});
  assert.equal(player.vy, 10);
  const flewUp = player.y;
  player.step(.1, {rise: 1});
  assert.ok(player.y > flewUp);
  player.flight(false);
  assert.equal(player.flying, false);
  assert.equal(player.vy, 0);
  player.step(.1, {});
  assert.ok(player.vy < 0);

  // A tall wall column blocks horizontal movement on the new World: a 5 m
  // slab with a wall at x = 1.5 m.
  const wallWorld = new World();
  wallWorld.addMixel(new Mixel(0, 0, 0, CHUNK, 10, CHUNK, earth));
  wallWorld.addMixel(new Mixel(30, 10, 0, 5, 40, CHUNK, earth));
  const walker = new Player({world: wallWorld});
  walker.x = 1; walker.z = 1; walker.yaw = 0; walker.pitch = 0;
  walker.flying = false; walker.grounded = true;
  walker.y = walker.floor(walker.x, walker.z) + EYE;
  assert.equal(walker.floor(1, 1), .5);
  walker.step(.1, {strafe: 1});
  assert.ok(walker.x > 1 && walker.x < 1.4, `wall stops the walker at x=${walker.x}`);

  // Walking across the seam wraps X and reports it; the water body follows.
  const flat = {occupiedAt: () => true, topOccupiedAt: () => 9, topSolidAt: () => 9};
  const seam = new Player({world: flat});
  seam.x = SIZE - .1; seam.z = 1; seam.yaw = 0; seam.pitch = 0;
  seam.flying = false; seam.grounded = true;
  seam.y = seam.floor(seam.x, seam.z) + EYE;
  const wrapped = seam.step(.1, {strafe: 1});
  assert.deepEqual(wrapped, ['X']);
  assert.ok(seam.x < 1, 'wrapped to the start of the world');
  assert.equal(seam.y, 10 / PER_METER + EYE, 'flat ground stays flat');
  assert.equal(seam.waterBody.radius, RADIUS * PER_METER);
  assert.ok(Math.abs(seam.waterBody.feet - 10) < 1e-9);
  assert.ok(Math.abs(seam.waterBody.vx - 6 * PER_METER) < 1e-9, 'wrapped velocity uses the short arc (Plancks per second)');

  // advance() splits a frame into 1/60 s substeps and returns a seam list.
  const frameSeam = seam.advance(1 / 30, {});
  assert.ok(Array.isArray(frameSeam));
  assert.equal(seam.grounded, true, 'flat ground still holds after the frame');
});

test('Controls map keys, drag look, tap, joystick and buttons', () => {
  assert.throws(() => new Controls({}), TypeError);
  assert.throws(() => new Controls({canvas: fakeTarget()}), TypeError);

  const canvas = fakeTarget();
  const stick = fakeStick();
  const target = fakeTarget();
  const buttons = {};
  for (const id of ['up', 'down', 'home', 'fly', 'grid', 'volume']) buttons[id] = fakeTarget();
  const calls = {look: [], tap: [], jump: 0, fly: 0, home: 0, grid: 0, volume: 0};
  const controls = new Controls({
    canvas, stick, buttons, target,
    onLook: (dx, dy) => calls.look.push([dx, dy]),
    onTap: (x, y) => calls.tap.push([x, y]),
    onJump: () => calls.jump++,
    onFly: () => calls.fly++,
    onHome: () => calls.home++,
    onGrid: () => calls.grid++,
    onVolume: () => calls.volume++
  });

  // Keyboard map: W/A/S/D, arrows, rise keys.
  target.emit('keydown', {code: 'KeyW'});
  assert.equal(controls.input().advance, -1);
  assert.equal(controls.input().strafe, 0);
  target.emit('keydown', {code: 'KeyD'});
  target.emit('keydown', {code: 'ArrowLeft'});
  target.emit('keydown', {code: 'ArrowUp'});
  target.emit('keydown', {code: 'KeyE'});
  assert.deepEqual(controls.input(), {
    moveX: 0, moveZ: 0, strafe: 1, advance: -1, turn: 1, tilt: 1, rise: 1
  });
  target.emit('keydown', {code: 'ShiftLeft'});
  assert.equal(controls.input().rise, 0, 'rise and descend cancel');
  target.emit('keyup', {code: 'ShiftLeft'});
  assert.equal(controls.input().rise, 1);
  target.emit('keyup', {code: 'KeyD'});
  assert.equal(controls.input().strafe, 0);
  target.emit('keyup', {code: 'KeyW'});
  target.emit('keyup', {code: 'KeyE'});
  assert.equal(controls.input().advance, 0);
  assert.equal(controls.input().rise, 0);

  // Space jumps on press only, prevents default, and raises rise while held.
  let prevented = 0;
  target.emit('keydown', {code: 'Space', repeat: false, preventDefault() { prevented++; }});
  target.emit('keydown', {code: 'Space', repeat: true, preventDefault() { prevented++; }});
  assert.equal(calls.jump, 1);
  assert.equal(prevented, 2);
  assert.equal(controls.input().rise, 1);
  target.emit('keyup', {code: 'Space'});
  assert.equal(controls.input().rise, 0);

  // KeyF and the Fly button toggle flight once and clear the held up/down keys.
  buttons.down.emit('pointerdown', {pointerId: 1});
  buttons.up.emit('pointerdown', {pointerId: 2});
  assert.equal(controls.pressed('down'), 1);
  assert.equal(controls.pressed('up'), 1);
  assert.equal(calls.jump, 2, 'Up button jumps on press');
  target.emit('keydown', {code: 'KeyF', repeat: false});
  target.emit('keydown', {code: 'KeyF', repeat: true});
  assert.equal(calls.fly, 1);
  assert.equal(controls.pressed('down'), 0);
  assert.equal(controls.pressed('up'), 0);
  buttons.fly.emit('click');
  assert.equal(calls.fly, 2);
  buttons.up.emit('lostpointercapture');
  buttons.down.emit('lostpointercapture');
  assert.equal(controls.pressed('up'), 0);

  // Home, Grid and Volume buttons call their callbacks; Home clears held keys.
  buttons.down.emit('pointerdown', {pointerId: 3});
  buttons.home.emit('click');
  buttons.grid.emit('click');
  buttons.volume.emit('click');
  assert.deepEqual([calls.home, calls.grid, calls.volume], [1, 1, 1]);
  assert.equal(controls.pressed('down'), 0);

  // Pointer drag looks and a short press taps; a long drag does not tap.
  canvas.emit('pointerdown', {pointerId: 10, clientX: 100, clientY: 100});
  canvas.emit('pointermove', {pointerId: 10, clientX: 110, clientY: 90});
  assert.deepEqual(calls.look, [[10, -10]]);
  canvas.emit('pointerup', {pointerId: 10, clientX: 110, clientY: 90});
  assert.equal(calls.tap.length, 0, 'long drag does not tap');
  canvas.emit('lostpointercapture', {pointerId: 10});
  canvas.emit('pointerdown', {pointerId: 11, clientX: 50, clientY: 50});
  canvas.emit('pointerup', {pointerId: 11, clientX: 52, clientY: 51});
  assert.deepEqual(calls.tap, [[52, 51]]);
  canvas.emit('lostpointercapture', {pointerId: 11});

  // Joystick steering matches the working formula and knob offset.
  stick.emit('pointerdown', {pointerId: 20, clientX: 80, clientY: 55});
  assert.equal(controls.stickId, 20);
  const expectedX = 25 / 34.1;
  assert.ok(Math.abs(controls.moveX - expectedX) < 1e-12);
  assert.equal(controls.moveZ, 0);
  assert.equal(stick.firstElementChild.style.transform,
    'translate(' + expectedX * 34 + 'px,' + (0) * 34 + 'px)');
  stick.emit('pointermove', {pointerId: 20, clientX: 55, clientY: 90});
  assert.equal(controls.moveX, 0);
  assert.equal(controls.moveZ, 1, 'full deflection clamps at one');
  stick.emit('pointerdown', {pointerId: 21, clientX: 0, clientY: 0});
  assert.equal(controls.stickId, 20, 'a second pointer does not take the stick');
  stick.emit('lostpointercapture', {pointerId: 21});
  assert.equal(controls.stickId, 20);
  stick.emit('lostpointercapture', {pointerId: 20});
  assert.equal(controls.stickId, null);
  assert.equal(controls.moveX, 0);
  assert.equal(controls.moveZ, 0);
  assert.equal(stick.firstElementChild.style.transform, '');

  // Blur releases the stick, keys and drag.
  stick.emit('pointerdown', {pointerId: 30, clientX: 80, clientY: 55});
  target.emit('keydown', {code: 'KeyD'});
  canvas.emit('pointerdown', {pointerId: 31, clientX: 10, clientY: 10});
  target.emit('blur');
  assert.equal(controls.moveX, 0);
  assert.equal(controls.moveZ, 0);
  assert.equal(controls.look, null);
  assert.equal(controls.keys.size, 0);

  // dispose removes every listener.
  const before = canvas.listenerCount('pointerdown');
  assert.ok(before > 0);
  controls.dispose();
  assert.equal(canvas.listenerCount('pointerdown'), 0);
  assert.equal(target.listenerCount('keydown'), 0);
  const keysBefore = controls.keys.size;
  target.emit('keydown', {code: 'KeyD'});
  assert.equal(controls.keys.size, keysBefore);
});

test('Hud builds the sandbox markup and renders the working text formats', () => {
  assert.throws(() => new Hud(), TypeError);
  const empty = {querySelector: () => null};
  assert.throws(() => new Hud(empty), /missing/);

  const app = fakeApp();
  const hud = new Hud(app);
  for (const text of [
    '<canvas>', 'QUIVER <em>1250³</em>', 'id="pos"', 'id="chunks"', 'id="stats"',
    'id="grid">Grid<', 'id="volume">Volume<', 'id="home">Home<', 'id="target">+<',
    'id="hint"', 'id="stick"', 'aria-label="Movement joystick"',
    'id="fly">Fly<', 'id="down" hidden>↓<', 'id="up">Jump<'
  ]) assert.ok(app.innerHTML.includes(text), `markup has ${text}`);
  assert.equal(hud.canvas, app.querySelector('canvas'));
  assert.equal(hud.buttons.grid, hud.grid);
  assert.equal(hud.buttons.up, hud.up);

  // Hint line shows for its duration and then hides.
  assert.equal(hud.hint.hidden, false);
  hud.message('Hello', 1000, 500);
  assert.equal(hud.hint.textContent, 'Hello');
  assert.equal(hud.hint.hidden, false);
  assert.equal(hud.until, 1500);
  hud.expire(1500);
  assert.equal(hud.hint.hidden, false, 'still visible at the deadline');
  hud.expire(1501);
  assert.equal(hud.hint.hidden, true);

  // Stats plate keeps the working format with the fixed core chunk size.
  hud.update({x: 3.14159, y: 10.06, z: 1021.04, count: 1234, fps: 60});
  assert.equal(hud.pos.textContent, 'XYZ 3.1 10.1 1021.0');
  assert.equal(hud.chunks.textContent, 'Chunk 0 · 14 · 204', 'chunk edge is 500 Plancks = 5 m');
  assert.equal(hud.stats.textContent, Number(1234).toLocaleString() + ' MIXELs · 60 fps');
  hud.update({x: 6.4, y: 0, z: 12.8, count: 1, fps: 1});
  assert.equal(hud.chunks.textContent, 'Chunk 1 · 12 · 2');

  // Walk/fly button state mirrors the working sandbox.
  hud.setFlight(true);
  assert.equal(hud.fly.textContent, 'Walk');
  assert.equal(hud.fly.active, true);
  assert.equal(hud.down.hidden, false);
  assert.equal(hud.up.textContent, '↑');
  hud.setFlight(false);
  assert.equal(hud.fly.textContent, 'Fly');
  assert.equal(hud.fly.active, false);
  assert.equal(hud.down.hidden, true);
  assert.equal(hud.up.textContent, 'Jump');

  // Display mode buttons show their hint when switched on.
  hud.setMode('grid', true, 1000);
  assert.equal(hud.grid.active, true);
  assert.equal(hud.hint.textContent, '5 m chunks · Orange marks the wrap');
  assert.equal(hud.hint.hidden, false);
  hud.setMode('grid', false, 1000);
  assert.equal(hud.grid.active, false);
  assert.equal(hud.hint.textContent, '5 m chunks · Orange marks the wrap');
  hud.setMode('volume', true, 2000);
  assert.equal(hud.volume.active, true);
  assert.equal(hud.hint.textContent, 'MIXEL volume · Small blue to large orange');
  assert.throws(() => hud.setMode('other', true), RangeError);
});
