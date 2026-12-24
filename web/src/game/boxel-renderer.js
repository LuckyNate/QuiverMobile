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
 * with a slab test in the same shader before the terrain hit. The sea is a
 * set of anchored coarse boxel-water boxes in the same snapshot (`sea: true`),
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
 *   level k is used while one cell covers at least SCREEN_PIXEL_SIZE pixels
 *
 * A Planck is the atomic volumetric spatial unit: one 1 cm cube. Level 0 hits
 * are true 1x1x1 Plancks; higher levels are boxel-averaged cells: one cell
 * holds the averaged color of the boxels it covers and one grain per cell, so
 * one lumped cell stays about SCREEN_PIXEL_SIZE screen pixels wide.
 *
 * Solid boxels carry a `color` property (sRGB hex `0xRRGGBB`); the terrain
 * color rule in the field GLSL (`terrainGrad`, `surfaceMaterial`,
 * `layerColor`) gives the boxel color and the shader draws that color
 * directly. There is no albedo table. The terrain is a landscape of grass
 * (three tones), rock on steep slopes, snow on high gentle ground and sand in
 * low valleys, with soil and stone layers below. Smooth hill lighting from the
 * curve gradient gives the hills form.
 *
 * Every hit keeps its boxel look to the view edge: a gentle grain per cell
 * (one Planck near, one level cell farther out), the layer color on side
 * faces and no dark contour seams, so the terrain stays a mosaic of cubes at
 * every level of detail. Haze fades the view from `BLUR_METRES` to
 * `HAZE_METRES`.
 *
 * The internal resolution adapts to the frame rate (quality 0.5..1) so the
 * view stays usable on slow GPUs.
 */
import {
  PLANCK_METRES, SCREEN_PIXEL_SIZE, LOD_LEVELS, VIEW_METRES,
  BLUR_METRES, HAZE_METRES, WATER_COLOR, WATER_RENDER_BOXES
} from '../engine/boxel/boxel-spec.js';
import {isTerrainField, fieldGlsl} from '../engine/boxel/terrain-field.js';

const MAX_PIXELS = 700000;
const MIN_QUALITY = 0.5;

const VERTEX = `#version 300 es
void main(){
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const boxelFragmentSource = field => {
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

const float P = ${PLANCK_METRES.toPrecision(12)};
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

struct Hit {
  bool got;
  float t;
  vec3 n;
  ivec3 cell;
  int level;
};

// Per-cell grain in [0, 1). A 32-bit integer hash: no sin() and no float
// precision dependence, so mobile GPUs keep the grain at large world
// coordinates just like desktop.
float hashCell(ivec3 p, int level) {
  uint h = 0x9e3779b9u;
  h = (h ^ uint(p.x)) * 0x85ebca6bu;
  h = (h ^ uint(p.y)) * 0xc2b2ae35u;
  h = (h ^ uint(p.z)) * 0x7feb352du;
  h = (h ^ uint(level)) * 0x846ca68bu;
  h = (h ^ (h >> 16u)) * 0x7feb352du;
  h = (h ^ (h >> 15u)) * 0x846ca68bu;
  h = h ^ (h >> 16u);
  return float(h & 0xffffu) / 65536.0;
}

// RGB of a boxel color int (0xRRGGBB).
vec3 colorRgb(int c) {
  return vec3(float((c >> 16) & 255), float((c >> 8) & 255), float(c & 255)) / 255.0;
}

// Level of detail for a distance in metres: the finest cell that still
// covers at least SPAN screen pixels at that distance.
int lodLevel(float t) {
  float d0 = P * uRes.y / (2.0 * uTan.y * SPAN);
  float r = t / d0;
  if (r <= 1.0) return 0;
  return min(int(ceil(log2(r))), LEVELS - 1);
}

float cellSize(int k) {
  return P * exp2(float(k));
}

// Top surface elevation in metres of a coarse column (one boxel-averaged cell
// per coarse column) at detail level k with cell edge c. FLOOR is the
// elevation of boxel row 0, so boxel columns reach this far up.
float coarseTop(ivec2 col, float c) {
  vec2 ctr = (vec2(col) + 0.5) * c;
  return floor((terrainHeight(ctr) - FLOOR) / c + 0.5) * c + FLOOR;
}

// Walk coarse boxel columns from t0 at cell edge c and return the first boxel
// hit (top face of a column or side face of a taller column). A column the
// ray is above is stepped over (the ray may descend onto its top or reach a
// taller column ahead): stopping at the first such column made grazing rays
// crawl half a cell per march step and run out of steps before the terrain.
// When the ray hits nothing in the 24-column window, h.got is false and h.t
// is the distance reached: the caller keeps marching from there.
Hit probeBoxels(vec3 ro, vec3 rd, float t0, float c) {
  Hit h;
  h.got = false; h.t = t0; h.n = vec3(0.0, 1.0, 0.0);
  h.cell = ivec3(0); h.level = 0;
  int k = lodLevel(t0);
  vec3 q = ro + rd * t0;
  ivec2 col = ivec2(floor(q.xz / c));
  float invRy = 1.0 / rd.y;
  float ax = abs(rd.x) > 1e-7 ? 1.0 / abs(rd.x) : 1e9;
  float az = abs(rd.z) > 1e-7 ? 1.0 / abs(rd.z) : 1e9;
  float tx = ax > 1e8 ? 1e9 : (((float(col.x) + (rd.x > 0.0 ? 1.0 : 0.0)) * c) - ro.x) / rd.x;
  float tz = az > 1e8 ? 1e9 : (((float(col.y) + (rd.z > 0.0 ? 1.0 : 0.0)) * c) - ro.z) / rd.z;
  float tEnter = t0;
  vec3 nEnter = vec3(0.0, 1.0, 0.0);
  for (int i = 0; i < 24; i++) {
    float top = coarseTop(col, c);
    int hc = int(floor((top - FLOOR) / c + 0.5));
    if (hc > 0 && q.y < top) {
      float tHit = tEnter;
      vec3 nHit = nEnter;
      if (i == 0) {
        // Already below the top: the hit is on the boundary behind t0.
        vec2 f = fract(q.xz / c);
        float bx = abs(rd.x) > 1e-7 ? (rd.x > 0.0 ? f.x : 1.0 - f.x) * c / abs(rd.x) : 1e9;
        float bz = abs(rd.z) > 1e-7 ? (rd.z > 0.0 ? f.y : 1.0 - f.y) * c / abs(rd.z) : 1e9;
        float db = min(bx, bz);
        if (db < 1e8) {
          tHit = max(tEnter - db, 0.0);
          nHit = bx <= bz ? vec3(rd.x > 0.0 ? -1.0 : 1.0, 0.0, 0.0)
                          : vec3(0.0, 0.0, rd.z > 0.0 ? -1.0 : 1.0);
        }
      }
      vec3 e = ro + rd * tHit;
      int ly = clamp(int(floor((e.y - FLOOR) / c)), 0, max(hc - 1, 0));
      h.got = true; h.t = tHit; h.n = nHit;
      h.cell = ivec3(col.x, ly, col.y); h.level = k;
      return h;
    }
    float tTop = (top - ro.y) * invRy;
    float tNext = min(tx, tz);
    if (hc > 0 && tTop > tEnter && tTop <= tNext) {
      h.got = true; h.t = tTop; h.n = vec3(0.0, 1.0, 0.0);
      h.cell = ivec3(col.x, hc - 1, col.y); h.level = k;
      return h;
    }
    if (tx <= tz) {
      col.x += rd.x > 0.0 ? 1 : -1;
      tEnter = tx; tx += c * ax;
      nEnter = vec3(rd.x > 0.0 ? -1.0 : 1.0, 0.0, 0.0);
    } else {
      col.y += rd.z > 0.0 ? 1 : -1;
      tEnter = tz; tz += c * az;
      nEnter = vec3(0.0, 0.0, rd.z > 0.0 ? -1.0 : 1.0);
    }
    q = ro + rd * tEnter;
  }
  h.t = max(tEnter, t0 + c * 0.5);
  return h;
}

// March the smooth height field from startT with clearance-sized steps. When
// the ray comes within one level cell of the surface, probe the boxel columns
// of that level until a boxel is hit or the ray is clear of the terrain again.
Hit marchBase(vec3 ro, vec3 rd, float startT) {
  Hit h;
  h.got = false; h.t = startT; h.n = vec3(0.0, 1.0, 0.0);
  h.cell = ivec3(0); h.level = 0;
  // A ray that rises steeper than the step slope always stays above the
  // terrain; any other ray can meet a hill that stands above the camera.
  if (rd.y >= SLOPE) return h;
  float t = startT;
  float nearT = -1.0;
  float nearClear = 1e9;
  for (int i = 0; i < 320; i++) {
    vec3 p = ro + rd * t;
    float clear = p.y - terrainHeight(p.xz);
    float c = cellSize(lodLevel(t));
    if (clear < nearClear) { nearClear = clear; nearT = t; }
    // Probe as soon as the ray is within 3 cells of the smooth surface: on a
    // steep slope a coarse column top (curve height at the column centre) can
    // stand up to slope * 0.71 + 0.5 cells above the smooth curve under the
    // ray, about 2.9 cells with the slope bound. A ray that comes this close
    // probes the boxels below it instead of passing through a raised column
    // and showing a see-through pixel on a steep slope.
    if (clear <= c * 3.0) {
      Hit hh = probeBoxels(ro, rd, t, c);
      if (hh.got) return hh;
      t = max(hh.t, t + c * 0.5);
      if (t > VIEW) break;
      continue;
    }
    // Aim the step at the edge of the probe band (3 cells), not at the
    // smooth curve: the next sample then lands inside the band where the
    // probe checks the boxel columns, so a crest or thin boxel top that
    // stands above the curve cannot pass between two samples and show sky.
    // Relaxed 4x step: SLOPE is a worst-case bound far above the local slope,
    // so grazing rays took ~1 cm steps and ran out of steps before the hill
    // ahead. Clearance steps are safe to stretch; a stretched step that
    // lands in or near the terrain is caught by the probe at the next sample.
    float s = (clear - c * 3.0) * 4.0 / (SLOPE - rd.y);
    s = max(s, c * 0.5);
    t += s;
    if (t > VIEW) break;
  }
  // Catch-all for a ray that skimmed a crest or a hillside and found no boxel
  // hit (it ran out of steps, or it left the view above the lower ground
  // behind): when its closest point is still within the boxel band of the
  // smooth surface, hit the hill there instead of showing a seam of sky.
  if (nearT >= 0.0) {
    float cn = cellSize(lodLevel(nearT));
    if (nearClear <= cn * 4.0) {
      vec3 qn = ro + rd * nearT;
      ivec2 coln = ivec2(floor(qn.xz / cn));
      float topn = coarseTop(coln, cn);
      int hcn = int(floor((topn - FLOOR) / cn + 0.5));
      if (hcn > 0) {
        h.got = true; h.t = nearT; h.n = vec3(0.0, 1.0, 0.0);
        h.cell = ivec3(coln.x, hcn - 1, coln.y); h.level = lodLevel(nearT);
        return h;
      }
    }
  }
  return h;
}

vec3 skyColour(vec3 dir) {
  float t = clamp(dir.y, 0.0, 1.0);
  vec3 low = mix(HAZE, vec3(0.88, 0.94, 0.97), smoothstep(0.0, 0.16, t));
  return mix(low, vec3(0.24, 0.47, 0.80), smoothstep(0.05, 0.65, t));
}

// Smooth hill lighting from the terrain gradient at the hit column: slopes
// that face the sun are bright, slopes that face away are in soft shade.
float hillLight(vec2 grad) {
  vec3 n = normalize(vec3(-grad.x, 1.0, -grad.y));
  return 0.58 + 0.5 * max(dot(n, SUN), 0.0);
}

// Nearest water box from the snapshot list in front of tLimit. The snapshot
// boxes are disjoint. A box with the camera inside it (entry behind the near
// plane) is skipped, so the underwater camera sees the terrain. uWaterMin.w
// is 1 for an anchored sea box and 0 for a dynamic box; topY returns the
// box top elevation in metres for the sea depth tint. Underwater, sea boxes
// are skipped so the sea volume never shows a wall in front of the seabed.
bool waterHit(vec3 ro, vec3 rd, float tLimit, out float tHit, out vec3 nHit, out bool seaBox, out float topY) {
  bool got = false;
  tHit = tLimit;
  nHit = vec3(0.0, 1.0, 0.0);
  seaBox = false;
  topY = 0.0;
  vec3 d = rd;
  if (abs(d.x) < 1e-9) d.x = 1e-9;
  if (abs(d.y) < 1e-9) d.y = 1e-9;
  if (abs(d.z) < 1e-9) d.z = 1e-9;
  vec3 inv = 1.0 / d;
  for (int i = 0; i < WATER_BOXES; i++) {
    if (i >= uWaterCount) break;
    if (uWaterMin[i].w > 0.5 && uUnderwater == 1) continue;
    vec3 t0 = (uWaterMin[i].xyz - ro) * inv;
    vec3 t1 = (uWaterMax[i].xyz - ro) * inv;
    vec3 tmin = min(t0, t1);
    vec3 tmax = max(t0, t1);
    float tNear = max(max(tmin.x, tmin.y), tmin.z);
    float tFar = min(min(tmax.x, tmax.y), tmax.z);
    if (tFar < 0.0 || tNear > tFar || tNear <= 0.0 || tNear >= tHit) continue;
    tHit = tNear;
    got = true;
    seaBox = uWaterMin[i].w > 0.5;
    topY = uWaterMax[i].y;
    if (tmin.x >= tmin.y && tmin.x >= tmin.z) nHit = vec3(rd.x > 0.0 ? -1.0 : 1.0, 0.0, 0.0);
    else if (tmin.y >= tmin.z) nHit = vec3(0.0, rd.y > 0.0 ? -1.0 : 1.0, 0.0);
    else nHit = vec3(0.0, 0.0, rd.z > 0.0 ? -1.0 : 1.0);
  }
  return got;
}

void main() {
  vec2 ndc = gl_FragCoord.xy / uRes * 2.0 - 1.0;
  vec3 rd = normalize(uFwd + uRight * ndc.x * uTan.x + uUp * ndc.y * uTan.y);
  vec3 ro = uCam;
  Hit hit = marchBase(ro, rd, 0.0);
  vec3 c;
  if (hit.got) {
    float cw = cellSize(hit.level);
    vec2 ctr = (vec2(hit.cell.xz) + 0.5) * cw;
    float hm = terrainHeight(ctr);
    vec2 grad = terrainGrad(ctr, hm);
    float slope = length(grad);
    float lit = hillLight(grad);
    int surf = surfaceMaterial(ctr, hm, slope);
    int hc = int(floor((hm - FLOOR) / cw + 0.5));
    int depth = hc - 1 - hit.cell.y;
    // The hit boxel (or coarse cell) keeps its material and layer color, a
    // gentle grain per cell and no dark seams at every distance, so the terrain
    // stays a mosaic of cubes and never smooths out around the camera.
    int col = layerColor(surf, depth, hit.level);
    vec3 cellCol = colorRgb(col) * lit;
    // Rock and stone get blotchy tone patches a few metres wide so an outcrop
    // is not one flat grey sheet.
    if (col == ROCK_COLOR || col == STONE_COLOR)
      cellCol *= 0.86 + 0.24 * curveTone(ctr * 5.0 + vec2(12.0, -7.0));
    cellCol *= 0.92 + 0.16 * hashCell(hit.cell, hit.level);
    c = cellCol;
    c = mix(c, HAZE, smoothstep(BLUR, HAZE_END, hit.t));
  } else {
    c = skyColour(rd);
  }
  float tW = hit.got ? hit.t : VIEW;
  float tBox;
  vec3 nW;
  bool wSea;
  float wTop;
  if (uWaterCount > 0 && waterHit(ro, rd, tW, tBox, nW, wSea, wTop)) {
    vec3 wc;
    if (wSea) {
      // Anchored sea box: water from sea level down to the terrain, so the
      // depth at the hit point sets the colour from shallow teal to deep blue.
      vec3 p = ro + rd * tBox;
      float seaDepth = max(0.0, wTop - terrainHeight(p.xz));
      float litSea = 0.70 + 0.38 * max(SUN.y, 0.0);
      vec3 deep = colorRgb(WATER_COLOR);
      vec3 shallow = vec3(0.33, 0.70, 0.70);
      wc = mix(shallow, deep, smoothstep(0.0, 14.0, seaDepth)) * litSea;
    } else {
      float litW = 0.66 + 0.42 * max(dot(nW, SUN), 0.0);
      wc = colorRgb(WATER_COLOR) * litW;
    }
    c = mix(wc, HAZE, smoothstep(BLUR, HAZE_END, tBox));
  }
  // Inside water (a water box or the sea volume below sea level): filter the
  // view blue-green. Multiply instead of mixing to a flat colour, so the boxel
  // grain and the material colours keep their contrast and never smooth out.
  if (uUnderwater == 1) c *= vec3(0.30, 0.62, 0.78);
  outColor = vec4(c, 1.0);
}`;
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
    this.gl = gl;

    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX, 'vertex');
    const fs = compile(gl, gl.FRAGMENT_SHADER, boxelFragmentSource(field), 'fragment');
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
    /** Internal resolution scale, 0.5..1, adapted to the frame rate. */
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
    if (gap > 0 && gap < 1200) {
      if (gap > 110) {
        this.slowFrames++;
        this.fastFrames = 0;
      } else if (gap < 45) {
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
      const min = this.waterMin, max = this.waterMax, P = PLANCK_METRES;
      const F = this.field.floorMetres ?? 0;
      for (let i = 0; i < waterCount; i++) {
        const b = waterBoxes[i], o = i * 4;
        min[o] = b.x * P; min[o + 1] = b.y * P + F; min[o + 2] = b.z * P; min[o + 3] = b.sea ? 1 : 0;
        max[o] = (b.x + b.w) * P; max[o + 1] = (b.y + b.h) * P + F; max[o + 2] = (b.z + b.l) * P; max[o + 3] = 0;
      }
      gl.uniform4fv(this.u.waterMin, min);
      gl.uniform4fv(this.u.waterMax, max);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return w * h;
  }
}
