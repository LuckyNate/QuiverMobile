/**
 * Game — the app shell: streams seeded terrain into the partition, frames
 * it with the camera and renders each frame.
 */
import { PLANCK_METRES } from '../core/constants.js';
import { PlanckPartition } from '../core/PlanckPartition.js';
import { MixelPacker } from '../core/MixelPacker.js';
import { PerspectiveCamera } from '../render/Camera.js';
import { Viewport } from '../render/Viewport.js';
import { VoxelRenderer } from '../render/VoxelRenderer.js';
import { Biome } from '../terrain/Biome.js';
import { TerrainStreamer } from '../terrain/TerrainStreamer.js';

const TERRAIN_SEED = 1337;
const CHUNK_SIZE = 64;
const STREAM_RADIUS = 2;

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
    this.streamer.update(0, 0);
    this.canvas = document.createElement('canvas');
    this.root.replaceChildren(this.canvas);
    this.viewport = new Viewport(this.canvas);
    this.renderer = new VoxelRenderer(this.viewport.gl);
    this.renderer.setMixels(new MixelPacker(this.partition).pack());
    const bounds = this.streamer.bounds;
    this.camera = new PerspectiveCamera({
      target: [
        ((bounds.minX + bounds.maxX) / 2) * PLANCK_METRES,
        ((bounds.minY + bounds.maxY) / 2) * PLANCK_METRES,
        ((bounds.minZ + bounds.maxZ) / 2) * PLANCK_METRES
      ],
      yaw: 0.7,
      pitch: 0.42,
      distance: 1.15 * (bounds.maxX - bounds.minX) * PLANCK_METRES,
      fovY: 0.95,
      near: 5 * PLANCK_METRES,
      far: 20000 * PLANCK_METRES
    });
    this.lastTime = 0;
    this.frame = time => this.#tick(time);
    this.#bindInput();
  }

  start() {
    requestAnimationFrame(time => {
      this.lastTime = time;
      requestAnimationFrame(this.frame);
    });
    return this;
  }

  #tick(time) {
    const deltaSeconds = Math.min((time - this.lastTime) / 1000, 0.1);
    this.lastTime = time;
    this.camera.yaw += deltaSeconds * 0.15;
    this.viewport.resize();
    this.renderer.render(this.camera, this.viewport);
    requestAnimationFrame(this.frame);
  }

  #bindInput() {
    const canvas = this.canvas;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    canvas.addEventListener('pointerdown', event => {
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', event => {
      if (!dragging) return;
      this.camera.orbit((event.clientX - lastX) * 0.006, (event.clientY - lastY) * 0.006);
      lastX = event.clientX;
      lastY = event.clientY;
    });
    const stopDrag = event => {
      dragging = false;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    };
    canvas.addEventListener('pointerup', stopDrag);
    canvas.addEventListener('pointercancel', stopDrag);
    canvas.addEventListener('wheel', event => {
      event.preventDefault();
      this.camera.dolly(Math.exp(event.deltaY * 0.001));
    }, { passive: false });
  }
}
