/**
 * Game — the app shell: streams seeded terrain around the player, drives the
 * third-person avatar and camera, and renders each frame.
 */
import { PLANCK_METRES } from '../core/constants.js';
import { PlanckPartition } from '../core/PlanckPartition.js';
import { MixelPacker } from '../core/MixelPacker.js';
import { AvatarPicker } from '../avatar/AvatarPicker.js';
import { PerspectiveCamera } from '../render/Camera.js';
import { Viewport } from '../render/Viewport.js';
import { VoxelRenderer } from '../render/VoxelRenderer.js';
import { Biome } from '../terrain/Biome.js';
import { TerrainStreamer } from '../terrain/TerrainStreamer.js';
import { Player } from './Player.js';

const TERRAIN_SEED = 1337;
const CHUNK_SIZE = 1024;
const STREAM_RADIUS = 3;
const LOD_STEP = 128;
const TILE_SIZE = 512;
const TERRAIN_PACK_BUDGET_MS = 10;
const VIEW_DISTANCE = 64 / PLANCK_METRES;
const CHUNK_METRES = CHUNK_SIZE * PLANCK_METRES;
const START_X = 0.5;
const START_Z = 0.5;
const INITIAL_YAW = 0.55;
const INITIAL_PITCH = 0.42;
const INITIAL_DISTANCE = 5.2;
const CAMERA_TARGET_HEIGHT = 1.3;
const AVATAR_HIDE_DISTANCE = 0.85;

const wrapAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

export class Game {
  constructor(root) {
    if (!(root instanceof HTMLElement)) throw new TypeError('Game root must be an HTML element');
    this.root = root;
    this.partition = new PlanckPartition();
    this.biome = new Biome({
      name: 'Meadow',
      minHeight: 64,
      maxHeight: 160,
      elevation: 0.4,
      relief: 0.8,
      featureSize: 8192,
      octaves: 4,
      persistence: 0.5,
      lacunarity: 2,
      groundCoverDepth: 16,
      groundCoverColour: 0x4f7a3c,
      groundCoverBrightness: 240,
      undergroundColour: 0x5b4636,
      undergroundBrightness: 214,
      brightnessVariance: 6,
      brightnessSize: 32
    });
    this.streamer = new TerrainStreamer({
      partition: this.partition,
      biome: this.biome,
      seed: TERRAIN_SEED,
      chunkSize: CHUNK_SIZE,
      radius: STREAM_RADIUS,
      lodStep: LOD_STEP,
      viewDistance: VIEW_DISTANCE,
      tileSize: TILE_SIZE
    });

    this.player = new Player(this.partition);
    this.streamer.update(
      Math.floor(START_X / PLANCK_METRES),
      Math.floor(START_Z / PLANCK_METRES)
    );
    this.spawnPoint = this.#chooseSpawn();
    this.streamChunkX = Math.floor(this.spawnPoint.x / CHUNK_METRES);
    this.streamChunkZ = Math.floor(this.spawnPoint.z / CHUNK_METRES);
    this.streamLodX = Math.floor((this.spawnPoint.x / PLANCK_METRES) / LOD_STEP);
    this.streamLodZ = Math.floor((this.spawnPoint.z / PLANCK_METRES) / LOD_STEP);
    if (this.streamChunkX !== 0 || this.streamChunkZ !== 0) {
      this.streamer.update(
        Math.floor(this.spawnPoint.x / PLANCK_METRES),
        Math.floor(this.spawnPoint.z / PLANCK_METRES)
      );
      this.streamLodX = Math.floor((this.spawnPoint.x / PLANCK_METRES) / LOD_STEP);
      this.streamLodZ = Math.floor((this.spawnPoint.z / PLANCK_METRES) / LOD_STEP);
    }
    this.player.spawn(this.spawnPoint.x, this.spawnPoint.z, wrapAngle(INITIAL_YAW + Math.PI));

    this.canvas = document.createElement('canvas');
    this.root.replaceChildren(this.canvas);
    this.viewport = new Viewport(this.canvas);
    this.renderer = new VoxelRenderer(this.viewport.gl);
    this.pendingTerrainTiles = new Set(this.streamer.dirtyTiles);
    this.#processTerrainTiles(Infinity);

    this.camera = new PerspectiveCamera({
      target: this.#cameraTarget(),
      yaw: INITIAL_YAW,
      pitch: INITIAL_PITCH,
      distance: INITIAL_DISTANCE,
      fovY: Math.PI / 3,
      near: 0.05,
      far: 64
    });
    this.cameraBlocked = (x, y, z) => this.partition.isOccupied(
      Math.floor(x / PLANCK_METRES),
      Math.floor(y / PLANCK_METRES),
      Math.floor(z / PLANCK_METRES)
    );
    this.camera.update(this.#cameraTarget(), 0, this.cameraBlocked);

    this.avatar = null;
    this.inputEnabled = false;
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

  /** Nearest gentle heightmap point to the start position. */
  #chooseSpawn() {
    const noise = this.streamer.noise;
    const startX = Math.floor(START_X / PLANCK_METRES);
    const startZ = Math.floor(START_Z / PLANCK_METRES);
    const step = 64;
    const reach = 8;
    let best = { x: START_X, z: START_Z, score: Infinity };
    for (let dz = -reach; dz <= reach; dz++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const px = startX + dx * step;
        const pz = startZ + dz * step;
        const height = this.biome.heightAt(px, pz, noise);
        if (height <= 0) continue;
        let slope = 0;
        for (const [ox, oz] of [[step, 0], [-step, 0], [0, step], [0, -step]])
          slope += Math.abs(this.biome.heightAt(px + ox, pz + oz, noise) - height);
        const score = slope * 10 + Math.hypot(px - startX, pz - startZ) * 0.05;
        if (score < best.score)
          best = { x: (px + 0.5) * PLANCK_METRES, z: (pz + 0.5) * PLANCK_METRES, score };
      }
    }
    return { x: best.x, z: best.z };
  }

  /** Repack and upload only the terrain tiles whose leaves changed. */
  #processTerrainTiles(budgetMs) {
    if (this.pendingTerrainTiles.size === 0) return;
    const px = Math.floor(this.player.x / PLANCK_METRES);
    const pz = Math.floor(this.player.z / PLANCK_METRES);
    const start = performance.now();
    while (this.pendingTerrainTiles.size > 0) {
      let bestKey = null;
      let bestDistance = Infinity;
      for (const key of this.pendingTerrainTiles) {
        const [tx, tz] = key.split(',').map(Number);
        const dx = (tx + 0.5) * TILE_SIZE - px;
        const dz = (tz + 0.5) * TILE_SIZE - pz;
        const distance = dx * dx + dz * dz;
        if (distance < bestDistance) {
          bestDistance = distance;
          bestKey = key;
        }
      }
      const [tx, tz] = bestKey.split(',').map(Number);
      const minX = tx * TILE_SIZE;
      const minZ = tz * TILE_SIZE;
      const mixels = new MixelPacker(this.partition, {
        bounds: {
          minX, maxX: minX + TILE_SIZE,
          minY: 0, maxY: this.biome.maxHeight,
          minZ, maxZ: minZ + TILE_SIZE
        }
      }).pack();
      this.renderer.setTerrainTile(bestKey, mixels);
      this.pendingTerrainTiles.delete(bestKey);
      if (performance.now() - start >= budgetMs) break;
    }
  }

  /** Send the avatar's Mixels to the shared Mixel renderer. */
  #updateCharacterMixels() {
    const visible = Boolean(this.avatar) && this.camera.clearDistance >= AVATAR_HIDE_DISTANCE;
    this.renderer.setDynamicMixels(visible ? this.avatar.mixels : []);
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
    this.#processTerrainTiles(TERRAIN_PACK_BUDGET_MS);

    this.camera.update(this.#cameraTarget(), deltaSeconds, this.cameraBlocked);
    if (this.avatar) this.avatar.update(deltaSeconds, this.player);
    this.#updateCharacterMixels();
    this.renderer.render(this.camera, this.viewport);
    requestAnimationFrame(this.frame);
  }

  #updateStreaming() {
    const px = Math.floor(this.player.x / PLANCK_METRES);
    const pz = Math.floor(this.player.z / PLANCK_METRES);
    const chunkX = Math.floor(this.player.x / CHUNK_METRES);
    const chunkZ = Math.floor(this.player.z / CHUNK_METRES);
    const lodX = Math.floor(px / LOD_STEP);
    const lodZ = Math.floor(pz / LOD_STEP);
    if (chunkX === this.streamChunkX && chunkZ === this.streamChunkZ
      && lodX === this.streamLodX && lodZ === this.streamLodZ) return;
    this.streamer.update(px, pz);
    this.streamChunkX = chunkX;
    this.streamChunkZ = chunkZ;
    this.streamLodX = lodX;
    this.streamLodZ = lodZ;
    for (const key of this.streamer.removedTiles) {
      this.renderer.removeTerrainTile(key);
      this.pendingTerrainTiles.delete(key);
    }
    for (const key of this.streamer.dirtyTiles) this.pendingTerrainTiles.add(key);
  }

  #readInput() {
    let moveX = this.stickX;
    let moveZ = this.stickY;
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
      run: false,
      jump: this.jumpQueued
    };
  }

  #clearInput() {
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
    window.addEventListener('blur', () => this.#clearInput());

    const stick = document.getElementById('stick');
    stick.addEventListener('pointerdown', event => {
      if (!this.inputEnabled || event.pointerType !== 'touch') return;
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
      if (!this.inputEnabled || event.pointerType !== 'touch') return;
      event.preventDefault();
      this.jumpQueued = true;
    });

    const canvas = this.canvas;
    canvas.addEventListener('pointerdown', event => {
      if (!this.inputEnabled || this.lookPointer !== null || event.pointerType !== 'touch') return;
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

    this.avatarButton.addEventListener('click', () => {
      if (!this.picker.isOpen) this.picker.open();
    });
  }
}
