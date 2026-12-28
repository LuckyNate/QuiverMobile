/**
 * Game — the app shell: streams seeded terrain around the player, drives the
 * third-person avatar and camera, and renders each frame.
 */
import { PLANCK_METRES } from '../core/constants.js';
import { PlanckPartition } from '../core/PlanckPartition.js';
import { MixelPacker } from '../core/MixelPacker.js';
import { AvatarPicker } from '../avatar/AvatarPicker.js';
import { PerspectiveCamera } from '../render/Camera.js';
import { CharacterRenderer } from '../render/CharacterRenderer.js';
import { Viewport } from '../render/Viewport.js';
import { VoxelRenderer } from '../render/VoxelRenderer.js';
import { Biome } from '../terrain/Biome.js';
import { TerrainStreamer } from '../terrain/TerrainStreamer.js';
import { Player } from './Player.js';

const TERRAIN_SEED = 1337;
const CHUNK_SIZE = 64;
const STREAM_RADIUS = 2;
const CHUNK_METRES = CHUNK_SIZE * PLANCK_METRES;
const START_X = 0.5;
const START_Z = 0.5;
const INITIAL_YAW = 0.55;
const INITIAL_PITCH = 0.42;
const INITIAL_DISTANCE = 5.2;
const CAMERA_TARGET_HEIGHT = 1.3;
const AVATAR_HIDE_DISTANCE = 0.85;
const MOVEMENT_KEYS = new Set(['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' ']);

const wrapAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

export class Game {
  constructor(root) {
    if (!(root instanceof HTMLElement)) throw new TypeError('Game root must be an HTML element');
    this.root = root;
    this.partition = new PlanckPartition();
    this.biome = new Biome({
      name: 'Meadow',
      minHeight: 4,
      maxHeight: 28,
      elevation: 0.4,
      relief: 0.6,
      featureSize: 80,
      octaves: 3,
      persistence: 0.5,
      lacunarity: 2,
      heightStep: 4,
      columnSize: 4,
      groundCoverDepth: 4,
      groundCoverColour: 0x4f7a3c,
      groundCoverBrightness: 240,
      undergroundColour: 0x5b4636,
      undergroundBrightness: 214,
      brightnessVariance: 6
    });
    this.streamer = new TerrainStreamer({
      partition: this.partition,
      biome: this.biome,
      seed: TERRAIN_SEED,
      chunkSize: CHUNK_SIZE,
      radius: STREAM_RADIUS
    });

    this.player = new Player(this.partition);
    this.streamer.update(
      Math.floor(START_X / PLANCK_METRES),
      Math.floor(START_Z / PLANCK_METRES)
    );
    this.spawnPoint = this.#chooseSpawn();
    this.streamChunkX = Math.floor(this.spawnPoint.x / CHUNK_METRES);
    this.streamChunkZ = Math.floor(this.spawnPoint.z / CHUNK_METRES);
    if (this.streamChunkX !== 0 || this.streamChunkZ !== 0) {
      this.streamer.update(
        Math.floor(this.spawnPoint.x / PLANCK_METRES),
        Math.floor(this.spawnPoint.z / PLANCK_METRES)
      );
    }
    this.player.spawn(this.spawnPoint.x, this.spawnPoint.z, wrapAngle(INITIAL_YAW + Math.PI));

    this.canvas = document.createElement('canvas');
    this.root.replaceChildren(this.canvas);
    this.viewport = new Viewport(this.canvas);
    this.renderer = new VoxelRenderer(this.viewport.gl);
    this.characterRenderer = new CharacterRenderer(this.viewport.gl);
    this.#rebuildTerrain();

    this.camera = new PerspectiveCamera({
      target: this.#cameraTarget(),
      yaw: INITIAL_YAW,
      pitch: INITIAL_PITCH,
      distance: INITIAL_DISTANCE,
      fovY: Math.PI / 3,
      near: 0.05,
      far: 5000
    });
    this.cameraBlocked = (x, y, z) => this.partition.isOccupied(
      Math.floor(x / PLANCK_METRES),
      Math.floor(y / PLANCK_METRES),
      Math.floor(z / PLANCK_METRES)
    );
    this.camera.update(this.#cameraTarget(), 0, this.cameraBlocked);

    this.avatar = null;
    this.inputEnabled = false;
    this.keys = new Set();
    this.jumpQueued = false;
    this.stickPointer = null;
    this.stickX = 0;
    this.stickY = 0;
    this.lookPointer = null;
    this.lastLookX = 0;
    this.lastLookY = 0;

    this.avatarButton = document.getElementById('avatarButton');
    this.#bindInput();
    this.picker = new AvatarPicker({
      root: document.getElementById('avatarPicker'),
      getCurrent: () => this.avatar,
      onSelect: avatar => this.#selectAvatar(avatar),
      onOpen: () => this.#onPickerOpen(),
      onEnter: () => this.#onPickerEnter()
    });

    this.lastTime = 0;
    this.frame = time => this.#tick(time);
    this.picker.open();
  }

  start() {
    requestAnimationFrame(time => {
      this.lastTime = time;
      requestAnimationFrame(this.frame);
    });
    return this;
  }

  #cameraTarget() {
    return [this.player.x, this.player.y + CAMERA_TARGET_HEIGHT, this.player.z];
  }

  /** Nearest column centre with no higher neighbouring column walls. */
  #chooseSpawn() {
    const columnPlancks = this.biome.columnSize;
    const columnMetres = columnPlancks * PLANCK_METRES;
    const heightAt = (cx, cz) =>
      this.biome.heightAt(cx * columnPlancks, cz * columnPlancks, this.streamer.noise) * PLANCK_METRES;
    const radius = 8;
    let best = { cx: Math.round(START_X / columnMetres - 0.5), cz: Math.round(START_Z / columnMetres - 0.5), score: Infinity };
    for (let cz = -radius; cz <= radius; cz++) {
      for (let cx = -radius; cx <= radius; cx++) {
        const height = heightAt(cx, cz);
        if (height <= 0) continue;
        let higher = 0;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dz === 0) continue;
            if (heightAt(cx + dx, cz + dz) > height + 1e-4) higher++;
          }
        }
        const score = higher * 100 + Math.hypot((cx + 0.5) * columnMetres, (cz + 0.5) * columnMetres);
        if (score < best.score) best = { cx, cz, score };
      }
    }
    return { x: (best.cx + 0.5) * columnMetres, z: (best.cz + 0.5) * columnMetres };
  }

  #rebuildTerrain() {
    this.renderer.setMixels(new MixelPacker(this.partition).pack());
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
  }

  #onPickerEnter() {
    this.inputEnabled = true;
    this.avatarButton.hidden = false;
  }

  #tick(time) {
    const deltaSeconds = Math.min((time - this.lastTime) / 1000, 0.1);
    this.lastTime = time;
    this.viewport.resize();

    if (!this.inputEnabled) this.jumpQueued = false;
    const input = this.inputEnabled
      ? this.#readInput()
      : { x: 0, z: 0, run: false, jump: false };
    this.player.update(deltaSeconds, input);
    this.jumpQueued = false;

    if (this.player.y < -2) {
      this.player.spawn(this.spawnPoint.x, this.spawnPoint.z, wrapAngle(this.camera.yaw + Math.PI));
    }
    this.#updateStreaming();

    this.camera.update(this.#cameraTarget(), deltaSeconds, this.cameraBlocked);
    if (this.avatar) {
      this.avatar.update(deltaSeconds, this.player);
      this.renderer.render(this.camera, this.viewport);
      if (this.camera.clearDistance >= AVATAR_HIDE_DISTANCE) {
        this.characterRenderer.render(this.avatar, this.camera, this.viewport);
      }
    } else {
      this.renderer.render(this.camera, this.viewport);
    }
    requestAnimationFrame(this.frame);
  }

  #updateStreaming() {
    const chunkX = Math.floor(this.player.x / CHUNK_METRES);
    const chunkZ = Math.floor(this.player.z / CHUNK_METRES);
    if (chunkX === this.streamChunkX && chunkZ === this.streamChunkZ) return;
    const result = this.streamer.update(
      Math.floor(this.player.x / PLANCK_METRES),
      Math.floor(this.player.z / PLANCK_METRES)
    );
    this.streamChunkX = chunkX;
    this.streamChunkZ = chunkZ;
    if (result.changed) this.#rebuildTerrain();
  }

  #readInput() {
    const keys = this.keys;
    let moveX = this.stickX
      + ((keys.has('d') || keys.has('arrowright')) ? 1 : 0)
      - ((keys.has('a') || keys.has('arrowleft')) ? 1 : 0);
    let moveZ = this.stickY
      + ((keys.has('w') || keys.has('arrowup')) ? 1 : 0)
      - ((keys.has('s') || keys.has('arrowdown')) ? 1 : 0);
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
      run: keys.has('shift'),
      jump: this.jumpQueued
    };
  }

  #clearInput() {
    this.keys.clear();
    this.jumpQueued = false;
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
    window.addEventListener('keydown', event => {
      if (!this.inputEnabled) return;
      const key = event.key.toLowerCase();
      if (MOVEMENT_KEYS.has(key)) event.preventDefault();
      this.keys.add(key);
      if (key === ' ' && !event.repeat) this.jumpQueued = true;
    });
    window.addEventListener('keyup', event => this.keys.delete(event.key.toLowerCase()));
    window.addEventListener('blur', () => this.#clearInput());

    const touch = globalThis.matchMedia?.('(pointer: coarse)').matches
      || (globalThis.navigator?.maxTouchPoints ?? 0) > 0;
    if (touch) document.body.classList.add('touch');

    const stick = document.getElementById('stick');
    stick.addEventListener('pointerdown', event => {
      if (!this.inputEnabled) return;
      event.preventDefault();
      this.stickPointer = event.pointerId;
      stick.setPointerCapture(event.pointerId);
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

    document.getElementById('jump').addEventListener('pointerdown', event => {
      if (!this.inputEnabled) return;
      event.preventDefault();
      this.jumpQueued = true;
    });

    const canvas = this.canvas;
    canvas.addEventListener('pointerdown', event => {
      if (!this.inputEnabled || this.lookPointer !== null || event.button > 0) return;
      this.lookPointer = event.pointerId;
      this.lastLookX = event.clientX;
      this.lastLookY = event.clientY;
      canvas.setPointerCapture(event.pointerId);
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
    canvas.addEventListener('wheel', event => {
      if (!this.inputEnabled) return;
      event.preventDefault();
      this.camera.dolly(Math.exp(event.deltaY * 0.001));
    }, { passive: false });

    this.avatarButton.addEventListener('click', () => {
      if (!this.picker.isOpen) this.picker.open();
    });
  }
}
