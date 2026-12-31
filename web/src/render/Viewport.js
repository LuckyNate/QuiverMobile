/**
 * Viewport — the WebGL2 canvas surface and its pixel size.
 *
 * The drawing buffer is RENDER_SCALE times the CSS size (times the device
 * pixel ratio); CSS stretches the canvas back to full size. Fewer buffer
 * pixels means fewer pixels for the splat shader to shade each frame.
 */
const RENDER_SCALE = 0.65;

export class Viewport {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext('webgl2', { antialias: true });
    if (!this.gl) throw new Error('WebGL2 is not available in this browser');
    this.pixelRatio = Math.min(globalThis.devicePixelRatio || 1, 2);
    this.resize();
  }

  /** Match the drawing buffer to the CSS size of the canvas, at render scale. */
  resize() {
    const width = Math.max(1, Math.round(this.canvas.clientWidth * this.pixelRatio * RENDER_SCALE));
    const height = Math.max(1, Math.round(this.canvas.clientHeight * this.pixelRatio * RENDER_SCALE));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.gl.viewport(0, 0, width, height);
  }

  get aspect() { return this.canvas.width / this.canvas.height; }
  get renderScale() { return RENDER_SCALE; }
}
