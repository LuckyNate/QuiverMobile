/**
 * Game — the app shell: builds the partition and scene, then renders each frame.
 */
import { PLANCK_METRES } from '../core/constants.js';
import { PlanckPartition } from '../core/PlanckPartition.js';
import { PerspectiveCamera } from '../render/Camera.js';
import { Viewport } from '../render/Viewport.js';
import { VoxelRenderer } from '../render/VoxelRenderer.js';
import { DemoScene } from './DemoScene.js';

export class Game {
  constructor(root) {
    if (!(root instanceof HTMLElement)) throw new TypeError('Game root must be an HTML element');
    this.root = root;
    this.partition = new PlanckPartition();
    this.scene = new DemoScene(this.partition).build();
    this.canvas = document.createElement('canvas');
    this.root.replaceChildren(this.canvas);
    this.viewport = new Viewport(this.canvas);
    this.renderer = new VoxelRenderer(this.viewport.gl);
    this.renderer.setMixels(this.scene.mixels());
    // Frame the 512-Planck-wide diorama; near and far scale with the Planck size.
    this.camera = new PerspectiveCamera({
      target: this.scene.centre,
      yaw: 0.7,
      pitch: 0.42,
      distance: 2.25 * 512 * PLANCK_METRES,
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
