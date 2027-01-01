/**
 * Game — the app shell: builds the streaming terrain world, drives the
 * third-person avatar and camera, steps the physics and renders the splat
 * field in a fixed 30 fps loop.
 *
 * requestAnimationFrame is only the clock. An accumulator runs one fixed
 * 1/30 s tick when its time is up and never catches up, so every frame has
 * the full 33 ms. The tick steps the simulation, streams chunks with the
 * time the rest of the frame leaves, and draws once.
 */
import { PhysicsWorld } from '../base/PhysicsWorld.js';
import { AvatarPicker } from '../avatar/AvatarPicker.js';
import { PerspectiveCamera } from '../render/Camera.js';
import { Viewport } from '../render/Viewport.js';
import { BoxelRenderer } from '../render/BoxelRenderer.js';
import { StreamingWorld } from '../world/StreamingWorld.js';
import { loadGlbObjects } from '../world/GlbObjects.js';
import { Player } from './Player.js';
import { WorldMap } from './WorldMap.js';

const INITIAL_YAW = 0.55;
const INITIAL_PITCH = 0.42;
const INITIAL_DISTANCE = 5.2;
const CAMERA_TARGET_HEIGHT = 1.3;
const AVATAR_HIDE_DISTANCE = 0.85;
/** Fixed simulation step: 30 ticks per second. */
const TICK_SECONDS = 1 / 30;
const TICK_MS = 1000 / 30;
/** A gap longer than this means the tab was hidden or the phone stalled. */
const MAX_ELAPSED_MS = 250;
/** Slack so a slightly late vsync still runs the tick. */
const TICK_SLACK_MS = 1;
/** Time kept back from the tick deadline for the end of the frame. */
const FRAME_RESERVE_MS = 2;
/** Far grid work inside one draw. */
const FAR_SLICE_MS = 2;
/** A jump tap this many ticks before landing still jumps on touchdown. */
const JUMP_BUFFER_TICKS = 5;
/** HUD refresh in ticks (5 times a second). */
const HUD_TICKS = 6;

const wrapAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

export class Game {
  constructor(root) {
    if (!(root instanceof HTMLElement)) throw new TypeError('Game root must be an HTML element');
    this.root = root;

    // Base layer: terrain world, walking physics, player body.
    this.world = new StreamingWorld();
    this.store = this.world.store;
    this.physics = new PhysicsWorld(this.store);
    this.player = new Player(this.physics);
    this.spawnPoint = this.world.spawn;
    this.player.spawn(
      this.spawnPoint.x,
      this.spawnPoint.y,
      this.spawnPoint.z,
      wrapAngle(INITIAL_YAW + Math.PI)
    );

    this.canvas = document.createElement('canvas');
    this.root.replaceChildren(this.canvas);
    this.viewport = new Viewport(this.canvas);
    this.renderer = new BoxelRenderer(this.viewport.gl);
    this.renderer.setWorld(this.world);
    // Static model objects (GLB files listed in models/objects.json).
    this.objects = [];
    loadGlbObjects(this.world).then(volumes => {
      this.objects = volumes;
      this.renderer.setObjects(volumes);
    }).catch(() => {});

    this.camera = new PerspectiveCamera({
      target: this.#cameraTarget(),
      yaw: INITIAL_YAW,
      pitch: INITIAL_PITCH,
      distance: INITIAL_DISTANCE,
      fovY: Math.PI / 3,
      near: 0.05,
      far: 72
    });
    this.cameraBlocked = (x, y, z) => this.world.terrainSolidAt(x, y, z);
    this.camera.update(this.#cameraTarget(), 0, this.cameraBlocked);

    this.avatar = null;
    this.inputEnabled = false;
    this.jumpBufferTicks = 0;
    this.keys = new Set();
    this.stickPointer = null;
    this.stickX = 0;
    this.stickY = 0;
    this.lookPointer = null;
    this.lastLookX = 0;
    this.lastLookY = 0;
    this.stepMs = 0;
    // First guesses for the streaming budget; the averages update every tick.
    this.simMs = 3;
    this.drawMs = 6;
    this.hits = 0;
    this.fps = 0;
    this.hudTicks = 0;
    this.lastTickAt = 0;
    this.lastFrameTime = 0;
    this.pendingMs = 0;
    this.hud = document.getElementById('hud');
    this.hint = document.getElementById('hint');
    this.hintDismissed = false;

    this.avatarButton = document.getElementById('avatarButton');
    this.#bindInput();
    this.picker = new AvatarPicker({
      root: document.getElementById('avatarPicker'),
      getCurrent: () => this.avatar,
      onSelect: avatar => this.#selectAvatar(avatar),
      onOpen: () => this.#onPickerOpen(),
      onEnter: () => this.#onPickerEnter()
    });
    this.map = new WorldMap({
      root: document.getElementById('worldMap'),
      canvas: document.getElementById('mapCanvas'),
      closeButton: document.getElementById('mapClose')
    });
    this.mapButton = document.getElementById('mapButton');
    this.mapButton.addEventListener('click', () => this.#toggleMap());
    this.map.closeButton.addEventListener('click', () => this.#setMapOpen(false));

    this.frame = time => this.#frame(time);
    this.picker.open();
  }

  start() {
    requestAnimationFrame(this.frame);
    return this;
  }

  #cameraTarget() {
    return [this.player.x, this.player.y + CAMERA_TARGET_HEIGHT, this.player.z];
  }

  #selectAvatar(avatar) {
    const previous = this.avatar;
    this.avatar = avatar;
    if (previous) previous.dispose();
  }

  #onPickerOpen() {
    this.inputEnabled = false;
    this.#clearInput();
    this.avatarButton.hidden = true;
    this.mapButton.hidden = true;
    this.#setMapOpen(false);
    if (this.hud) this.hud.hidden = true;
    if (this.hint) this.hint.hidden = true;
  }

  #onPickerEnter() {
    this.inputEnabled = true;
    this.avatarButton.hidden = false;
    this.mapButton.hidden = false;
    if (this.hud) this.hud.hidden = false;
    // The controls label stays until the character is first controlled.
    if (this.hint) this.hint.hidden = this.hintDismissed;
  }

  #toggleMap() {
    this.#setMapOpen(!this.map.isOpen);
  }

  #setMapOpen(open) {
    this.map.setOpen(open);
    if (open) this.map.render(this.player.x, this.player.z);
  }

  /** requestAnimationFrame clock: run one fixed tick when its 1/30 s is up. */
  #frame(now) {
    requestAnimationFrame(this.frame);
    if (this.lastFrameTime === 0) {
      // First frame after start or tab return: tick at once.
      this.lastFrameTime = now;
      this.pendingMs = TICK_MS;
    } else {
      let elapsed = now - this.lastFrameTime;
      this.lastFrameTime = now;
      if (elapsed > 0) {
        if (elapsed > MAX_ELAPSED_MS) elapsed = TICK_MS;
        this.pendingMs += elapsed;
      }
    }
    if (this.pendingMs + TICK_SLACK_MS < TICK_MS) return;
    // One tick at most: a slow frame slows the game instead of catching up.
    this.pendingMs = Math.min(this.pendingMs - TICK_MS, TICK_MS);
    this.#tick();
  }

  /** One fixed 1/30 s step: simulation, leftover-time streaming, then draw. */
  #tick() {
    const tickStart = performance.now();
    if (this.lastTickAt !== 0) {
      const interval = tickStart - this.lastTickAt;
      if (interval > 0) {
        const instant = 1000 / interval;
        this.fps = this.fps === 0 ? instant : this.fps * 0.9 + instant * 0.1;
      }
    }
    this.lastTickAt = tickStart;
    this.viewport.resize();
    const deadline = tickStart + TICK_MS - FRAME_RESERVE_MS;
    if (!this.inputEnabled) {
      // Keep building the drawing window behind the picker, and pre-bake the
      // avatar poses with part of the frame.
      const warmReserve = this.avatar ? 12 : 0;
      this.world.update(this.player.x, this.player.z, Math.max(0, deadline - performance.now() - warmReserve));
      if (this.avatar) this.avatar.warm(Math.max(0, Math.min(12, deadline - performance.now())));
      return;
    }

    const simStarted = performance.now();
    const input = this.#readInput();
    if (!this.hintDismissed && (input.x !== 0 || input.z !== 0 || input.jump)) {
      this.hintDismissed = true;
      if (this.hint) this.hint.hidden = true;
    }
    const jumped = this.player.control(TICK_SECONDS, input);
    this.jumpBufferTicks = jumped ? 0 : Math.max(0, this.jumpBufferTicks - 1);

    // Walking physics runs only on the chunks the avatar box intersects.
    const body = this.player.body;
    const moveX = Math.abs(body.vx) * TICK_SECONDS;
    const moveZ = Math.abs(body.vz) * TICK_SECONDS;
    this.world.setPhysicsBox(
      body.x - body.hx - moveX, body.z - body.hz - moveZ,
      body.x + body.hx + moveX, body.z + body.hz + moveZ
    );

    const stepStarted = performance.now();
    const events = this.physics.step(TICK_SECONDS);
    const stepElapsed = performance.now() - stepStarted;
    this.stepMs = this.stepMs === 0 ? stepElapsed : this.stepMs * 0.9 + stepElapsed * 0.1;
    this.hits = events.length;

    this.player.afterStep(TICK_SECONDS);

    if (this.player.y < -2) {
      this.player.spawn(
        this.spawnPoint.x,
        this.spawnPoint.y,
        this.spawnPoint.z,
        wrapAngle(this.camera.yaw + Math.PI)
      );
    }

    const simElapsed = performance.now() - simStarted;
    this.simMs = this.simMs === 0 ? simElapsed : this.simMs * 0.9 + simElapsed * 0.1;

    // Stream the live chunk grid around where the avatar is now, with the
    // time the rest of the frame leaves. Planning after the physics step
    // keeps the drawn chunks and the next physics step on the avatar's own
    // chunk: no one-frame fall back to the blurred far grid at the avatar.
    const streamBudget = Math.max(0, deadline - performance.now() - this.simMs - this.drawMs);
    this.world.update(this.player.x, this.player.z, streamBudget);

    this.camera.update(this.#cameraTarget(), TICK_SECONDS, this.cameraBlocked);
    if (this.avatar) this.avatar.update(TICK_SECONDS, this.player);
    const showAvatar = Boolean(this.avatar) && this.camera.clearDistance >= AVATAR_HIDE_DISTANCE;
    // Detail and blur radiate from the avatar; the avatar always keeps its
    // full 1 cm resolution and stays sharp.
    this.renderer.setFocus(this.player.x, this.player.y + 0.9, this.player.z);
    this.renderer.setAvatarVolume(
      showAvatar ? this.avatar.volume : null,
      this.player.x, this.player.y, this.player.z, this.player.facing
    );
    const farBudget = Math.max(0, Math.min(FAR_SLICE_MS, deadline - performance.now()));
    const drawStarted = performance.now();
    this.renderer.render(this.camera, this.viewport, farBudget);
    const drawElapsed = performance.now() - drawStarted;
    this.drawMs = this.drawMs === 0 ? drawElapsed : this.drawMs * 0.9 + drawElapsed * 0.1;
    // Pre-bake the remaining avatar poses while the player stands still, so
    // a bake never competes with a moving frame.
    if (this.avatar && this.player.speed < 0.08) {
      this.avatar.warm(Math.max(0, Math.min(4, deadline - performance.now())));
    }

    if (this.map.isOpen) this.map.render(this.player.x, this.player.z);
    if (++this.hudTicks >= HUD_TICKS) {
      this.hudTicks = 0;
      this.#updateHud(showAvatar);
    }
  }

  #updateHud(showAvatar) {
    if (!this.hud) return;
    this.hud.textContent = `chunks ${this.world.loadedCount}/${this.world.windowChunkCount} · ${this.world.physicsChunks.size} physics · ${this.world.pendingChunkCount} loading`
      + `\n${showAvatar ? this.avatar.splatCount.toLocaleString() : 0} avatar 1 cm splats · ${this.drawMs.toFixed(1)} ms draw`
      + `\nstep ${this.stepMs.toFixed(3)} ms · hits ${this.hits}`
      + `\n${Math.round(this.fps)} fps`;
  }

  #readInput() {
    let moveX = this.stickX;
    let moveZ = this.stickY;
    const keys = this.keys;
    if (keys.has('KeyW') || keys.has('ArrowUp')) moveZ += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) moveZ -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) moveX += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) moveX -= 1;
    let worldX = 0;
    let worldZ = 0;
    const magnitude = Math.hypot(moveX, moveZ);
    if (magnitude > 0.05) {
      const scale = Math.max(1, magnitude);
      moveX /= scale;
      moveZ /= scale;
      const cos = Math.cos(this.camera.yaw);
      const sin = Math.sin(this.camera.yaw);
      worldX = moveX * cos - moveZ * sin;
      worldZ = -moveX * sin - moveZ * cos;
    }
    return {
      x: worldX,
      z: worldZ,
      run: keys.has('ShiftLeft') || keys.has('ShiftRight'),
      jump: this.jumpBufferTicks > 0
    };
  }

  #clearInput() {
    this.jumpBufferTicks = 0;
    this.keys.clear();
    this.#resetStick();
    this.lookPointer = null;
  }

  #resetStick() {
    this.stickPointer = null;
    this.stickX = 0;
    this.stickY = 0;
    const knob = document.getElementById('knob');
    if (knob) knob.style.transform = 'translate(0px, 0px)';
  }

  #updateStick(event) {
    const stick = document.getElementById('stick');
    const knob = document.getElementById('knob');
    const rect = stick.getBoundingClientRect();
    const radius = rect.width * 0.34;
    let x = event.clientX - rect.left - rect.width / 2;
    let y = event.clientY - rect.top - rect.height / 2;
    const distance = Math.max(radius, Math.hypot(x, y));
    x /= distance;
    y /= distance;
    this.stickX = x;
    this.stickY = -y;
    knob.style.transform = `translate(${x * radius}px, ${y * radius}px)`;
  }

  #bindInput() {
    window.addEventListener('blur', () => this.#clearInput());
    // A hidden tab pauses animation frames; restart the clock on return so
    // missed time never turns into a catch-up burst.
    document.addEventListener('visibilitychange', () => {
      this.lastFrameTime = 0;
      this.pendingMs = 0;
      if (document.hidden) this.#clearInput();
    });

    window.addEventListener('keydown', event => {
      if (!this.inputEnabled) return;
      this.keys.add(event.code);
      if (event.code === 'Space') {
        if (!event.repeat) this.jumpBufferTicks = JUMP_BUFFER_TICKS;
        event.preventDefault();
      }
      if (event.code === 'KeyM') {
        if (!event.repeat) this.#toggleMap();
        event.preventDefault();
      }
      if (event.code === 'Escape') this.#setMapOpen(false);
      if (event.code.startsWith('Arrow')) event.preventDefault();
    });
    window.addEventListener('keyup', event => this.keys.delete(event.code));

    const stick = document.getElementById('stick');
    stick.addEventListener('pointerdown', event => {
      if (!this.inputEnabled || this.stickPointer !== null) return;
      event.preventDefault();
      this.stickPointer = event.pointerId;
      try { stick.setPointerCapture(event.pointerId); } catch { /* synthetic pointer */ }
      this.#updateStick(event);
    });
    stick.addEventListener('pointermove', event => {
      if (event.pointerId !== this.stickPointer) return;
      this.#updateStick(event);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      stick.addEventListener(type, event => {
        if (event.pointerId === this.stickPointer) this.#resetStick();
      });
    }

    const jump = document.getElementById('jump');
    jump.addEventListener('pointerdown', event => {
      if (!this.inputEnabled) return;
      event.preventDefault();
      try { jump.setPointerCapture(event.pointerId); } catch { /* synthetic pointer */ }
      this.jumpBufferTicks = JUMP_BUFFER_TICKS;
    });

    const canvas = this.canvas;
    canvas.addEventListener('pointerdown', event => {
      if (!this.inputEnabled || this.lookPointer !== null) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      this.lookPointer = event.pointerId;
      this.lastLookX = event.clientX;
      this.lastLookY = event.clientY;
      try { canvas.setPointerCapture(event.pointerId); } catch { /* synthetic pointer */ }
      event.preventDefault();
    });
    canvas.addEventListener('pointermove', event => {
      if (event.pointerId !== this.lookPointer) return;
      const deltaX = event.clientX - this.lastLookX;
      const deltaY = event.clientY - this.lastLookY;
      this.camera.orbit(-deltaX * 0.006, deltaY * 0.0045);
      this.lastLookX = event.clientX;
      this.lastLookY = event.clientY;
    });
    const stopLook = event => {
      if (canvas.hasPointerCapture?.(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      if (event.pointerId === this.lookPointer) this.lookPointer = null;
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      canvas.addEventListener(type, stopLook);
    }
    // Safety net: if a release is missed on an element (or capture failed),
    // free that pointer so the other hand is never blocked.
    const releasePointer = event => {
      if (event.pointerId === this.stickPointer) this.#resetStick();
      if (event.pointerId === this.lookPointer) this.lookPointer = null;
    };
    window.addEventListener('pointerup', releasePointer);
    window.addEventListener('pointercancel', releasePointer);
    canvas.addEventListener('wheel', event => {
      if (!this.inputEnabled) return;
      event.preventDefault();
      this.camera.dolly(event.deltaY > 0 ? 1.08 : 0.92);
    }, { passive: false });

    this.avatarButton.addEventListener('click', () => {
      if (!this.picker.isOpen) this.picker.open();
    });
  }
}
