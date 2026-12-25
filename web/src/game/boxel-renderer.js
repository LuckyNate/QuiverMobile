/**
 * BoxelRenderer — OOP consumer of the boxel data pipeline: draws the
 * cubic-pixel terrain with one ray per screen pixel.
 *
 * The generator is a one-way data pipeline (stage 1 curve -> stage 2 field ->
 * stage 3 tile -> stage 4 streamer). This class owns the WebGL program and
 * reads the frozen field record (stage 2); it never changes the field or asks
 * the streamer for tiles. The shader is built from the field's GLSL twin
 * (`fieldGlsl`), so the GPU and the CPU mirror evaluate the same curve and
 * material numbers. `render(pose, water)` also reads one frozen water render
 * snapshot (docs/WATER.md): up to `WATER_RENDER_BOXES` water boxes, tested
 * with a slab test in the same shader before the terrain hit. The same
 * snapshot also carries sand boxes (`kind: 'sand'`, their own `color`), drawn
 * as opaque coloured boxes; the sea is a set of anchored coarse boxel-water
 * boxes in the same snapshot (`sea: true`),
 * built around the camera by `BoxelWater.rebuildSea`: each sea box runs from
 * the world floor up to sea level, and a sea hit is tinted by the water depth
 * above the terrain. When the snapshot says the camera is underwater (inside
 * a water box or the sea volume), the shader skips the sea boxes and filters
 * the view blue-green, so the sea floor shows with its boxel grain.
 *
 * The world is a boxel height field populated on demand on the GPU: for any
 * boxel the shader evaluates the field curve (any curve record supplies the
 * GLSL `terrainHeight`, its slope bound and optional tone) and never reads a
 * 3D array. Rays march the smooth curve with clearance-sized steps, then snap
 * the hit to the exact boxel of its level of detail:
 *
 *   level k cell edge = PLANCK_METRES * 2^k
 *   near the camera one cell covers at least SCREEN_PIXEL_SIZE pixels
 *
 * A Planck is the atomic volumetric spatial unit: one `PLANCK_METRES` cube. Level 0 hits
 * are true 1x1x1 Plancks. From `BLUR_METRES` a distance blur grows with
 * distance in the same single pass: one far probe cell is a boxel-averaged
 * column that covers up to `BLUR_CELL_SPAN` screen pixels (fewer probe
 * columns), the per-boxel grain fades out, and the hit colour blends into
 * haze. At `VIEW_METRES` the blur is complete, so the view edge is fully
 * blurred into haze. There is no offscreen target and no screen-space blur
 * pass: the whole frame is one draw call straight to the canvas.
 *
 * Solid boxels carry a `color` property (sRGB hex `0xRRGGBB`); the terrain
 * color rule in the field GLSL (`terrainGrad`, `surfaceMaterial`,
 * `layerColor`) gives the boxel color and the shader draws that color
 * directly. There is no albedo table. The terrain is a landscape of grass
 * (three tones), rock on steep slopes, snow on high gentle ground and sand in
 * low valleys, with soil and stone layers below. Smooth hill lighting from the
 * curve gradient gives the hills form.
 *
 * Every hit keeps its boxel look: one material base colour per boxel and one
 * random brightness per boxel, with no dark contour seams. Distance blur
 * grows from `BLUR_METRES` and is complete at `VIEW_METRES`; at the far edge
 * the view is soft, averaged and fully blended into haze, drawn in one pass.
 *
 * The internal resolution adapts to the frame rate (quality 0.4..1) so the
 * view stays usable on slow GPUs.
 */
import {
  PLANCK_METRES, SCREEN_PIXEL_SIZE, LOD_LEVELS, VIEW_METRES,
  BLUR_METRES, HAZE_METRES, WATER_COLOR, WATER_RENDER_BOXES
} from '../engine/boxel/boxel-spec.js';
import {isTerrainField, fieldGlsl} from '../engine/boxel/terrain-field.js';
import {BoxelMarchSource, BoxelWaterSource, BoxelMainSource} from './boxel-shader-parts.js';

const MAX_PIXELS = 480000;
const MIN_QUALITY = 0.4;

const VERTEX = `#version 300 es
void main(){
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const boxelFragmentSource = (field, planck = PLANCK_METRES) => {
  const slope = field.marchSlope;
  return `#version 300 es
precision highp float;
precision highp int;

uniform vec3 uCam;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uFwd;
uniform vec2 uTan;
uniform vec2 uRes;

out vec4 outColor;

const float P = ${planck.toPrecision(12)};
const float SPAN = ${SCREEN_PIXEL_SIZE.toFixed(4)};
const int LEVELS = ${LOD_LEVELS};
const float VIEW = ${VIEW_METRES.toFixed(1)};
const float BLUR = ${BLUR_METRES.toFixed(1)};
const float HAZE_END = ${HAZE_METRES.toFixed(1)};
const float SLOPE = ${Number(slope).toFixed(4)};
const vec3 HAZE = vec3(0.77, 0.89, 0.93);
const vec3 SUN = normalize(vec3(-0.45, 0.82, -0.36));
${fieldGlsl(field)}
const int WATER_BOXES = ${WATER_RENDER_BOXES};
const int WATER_COLOR = ${WATER_COLOR};
uniform int uWaterCount;
uniform int uUnderwater;
uniform vec4 uWaterMin[WATER_BOXES];
uniform vec4 uWaterMax[WATER_BOXES];
${new BoxelMarchSource().glsl()}${new BoxelWaterSource().glsl()}${new BoxelMainSource().glsl()}`;
};

function compile(gl, type, source, name) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Boxel shader ${name} failed: ${log}`);
  }
  return shader;
}

export class BoxelRenderer {
  /**
   * @param {object} options
   * @param {HTMLCanvasElement} options.canvas canvas to draw on
   * @param {import('../engine/boxel/boxel-world.js').BoxelWorld|object} options.world
   *   world with a terrain field record, or the field record itself
   */
  constructor({canvas, world}) {
    if (!canvas) throw new TypeError('BoxelRenderer needs a canvas');
    const field = isTerrainField(world) ? world : world?.field;
    if (!isTerrainField(field))
      throw new TypeError('BoxelRenderer needs a BoxelWorld or a TerrainField');
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: false,
      powerPreference: 'high-performance'
    });
    if (!gl) throw new Error('WebGL2 is not available for the boxel renderer');
    this.canvas = canvas;
    this.field = field;
    this.planck = world.planck;
    /** The world's one boxel store; the render snapshot it is handed reads from it. */
    this.store = world.store ?? null;
    this.gl = gl;

    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX, 'vertex');
    const fs = compile(gl, gl.FRAGMENT_SHADER, boxelFragmentSource(field, this.planck), 'fragment');
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error('Boxel shader link failed: ' + gl.getProgramInfoLog(program));
    this.program = program;
    const u = name => gl.getUniformLocation(program, name);
    this.u = {
      cam: u('uCam'), right: u('uRight'), up: u('uUp'), fwd: u('uFwd'),
      tan: u('uTan'), res: u('uRes'),
      waterCount: u('uWaterCount'), underwater: u('uUnderwater'),
      waterMin: u('uWaterMin'), waterMax: u('uWaterMax')
    };
    /** Float32 uniform staging for the water snapshot (min/max per box). */
    this.waterMin = new Float32Array(WATER_RENDER_BOXES * 4);
    this.waterMax = new Float32Array(WATER_RENDER_BOXES * 4);

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.DITHER);
    gl.useProgram(program);
    this.width = 0;
    this.height = 0;
    /** Internal resolution scale, 0.4..1, adapted to the frame rate. */
    this.quality = 1;
    this.lastFrame = 0;
    this.slowFrames = 0;
    this.fastFrames = 0;
  }

  /** Size the canvas to the CSS box, capped so ray marching stays cheap. */
  resize() {
    const canvas = this.canvas;
    const cssW = Math.max(1, canvas.clientWidth || 640);
    const cssH = Math.max(1, canvas.clientHeight || 360);
    const k = Math.min(1, Math.sqrt(MAX_PIXELS / (cssW * cssH))) * this.quality;
    const w = Math.max(1, Math.round(cssW * k));
    const h = Math.max(1, Math.round(cssH * k));
    if (w === this.width && h === this.height) return false;
    this.width = w;
    this.height = h;
    canvas.width = w;
    canvas.height = h;
    return true;
  }

  /**
   * Draw one frame from a camera pose in metres. `water` is an optional
   * frozen render snapshot from `BoxelWater.renderSnapshot`; with no snapshot
   * the shader skips the water test and draws terrain and sky as before.
   */
  render({x, y, z, yaw, pitch}, water = null) {
    // Lower the internal resolution when frames are slow, raise it again
    // when they are fast (with hysteresis so it does not oscillate).
    const now = performance.now();
    const gap = now - this.lastFrame;
    this.lastFrame = now;
    // A long gap (a slow frame or a tab resume) counts as slow, so a very
    // slow GPU lowers its resolution instead of staying stuck at full quality.
    if (gap > 0) {
      if (gap > 50) {
        this.slowFrames++;
        this.fastFrames = 0;
      } else if (gap < 40) {
        this.fastFrames++;
        this.slowFrames = 0;
      } else {
        this.slowFrames = 0;
        this.fastFrames = 0;
      }
      if (this.slowFrames >= 2 && this.quality > MIN_QUALITY) {
        this.slowFrames = 0;
        this.quality = Math.max(MIN_QUALITY, this.quality * 0.8);
      } else if (this.fastFrames >= 20 && this.quality < 1) {
        this.fastFrames = 0;
        this.quality = Math.min(1, this.quality * 1.05);
      }
    }
    const {gl} = this;
    this.resize();
    const w = this.width, h = this.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.uniform3f(this.u.cam, x, y, z);
    const cp = Math.cos(pitch), sy = Math.sin(yaw), cy = Math.cos(yaw);
    const fx = -sy * cp, fy = Math.sin(pitch), fz = -cy * cp;
    let rx = -fz, rz = fx;
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl; rz /= rl;
    const ux = 0 * fz - rz * fy;
    const uy = rz * fx - rx * fz;
    const uz = rx * fy - 0 * fx;
    gl.uniform3f(this.u.fwd, fx, fy, fz);
    gl.uniform3f(this.u.right, rx, 0, rz);
    gl.uniform3f(this.u.up, ux, uy, uz);
    const tanY = Math.tan(68 * Math.PI / 180 / 2);
    gl.uniform2f(this.u.tan, tanY * (w / h), tanY);
    gl.uniform2f(this.u.res, w, h);
    const waterBoxes = water && Array.isArray(water.boxes) ? water.boxes : [];
    const waterCount = Math.min(waterBoxes.length, WATER_RENDER_BOXES);
    gl.uniform1i(this.u.waterCount, waterCount);
    gl.uniform1i(this.u.underwater, water && water.underwater ? 1 : 0);
    if (waterCount > 0) {
      const min = this.waterMin, max = this.waterMax, P = this.planck;
      const F = this.field.floorMetres ?? 0;
      for (let i = 0; i < waterCount; i++) {
        const b = waterBoxes[i], o = i * 4;
        min[o] = b.x * P; min[o + 1] = b.y * P + F; min[o + 2] = b.z * P; min[o + 3] = b.sea ? 1 : 0;
        max[o] = (b.x + b.w) * P; max[o + 1] = (b.y + b.h) * P + F; max[o + 2] = (b.z + b.l) * P;
        // uWaterMax.w carries a sand boxel's own colour (0 for water and sea).
        max[o + 3] = b.kind === 'sand' ? b.color : 0;
      }
      gl.uniform4fv(this.u.waterMin, min);
      gl.uniform4fv(this.u.waterMax, max);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return w * h;
  }
}
