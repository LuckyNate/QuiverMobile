/**
 * BoxelRenderer — draws the cubic-pixel world with one ray per screen pixel.
 *
 * The world is a boxel height field populated on demand on the GPU: for any
 * boxel the shader evaluates the field curve (any TerrainCurve supplies the
 * GLSL `terrainHeight` and its slope bound) and never reads a 3D array. Rays
 * march the smooth curve with clearance-sized steps, then snap the hit to the
 * exact boxel of its level of detail:
 *
 *   level k cell edge = PLANCK_METRES * 2^k
 *   level k is used while one cell covers at least SCREEN_PIXEL_SIZE pixels
 *
 * A Planck is the atomic volumetric spatial unit; level 0 hits are true 1x1x1
 * Plancks (top faces and side faces, one grain per boxel). Higher levels are
 * boxel-averaged cells: one cell holds the averaged color of the boxels it
 * covers and one grain per cell, so one lumped cell stays about
 * SCREEN_PIXEL_SIZE screen pixels wide.
 *
 * Solid boxels and Mixels carry a `color` property (sRGB hex `0xRRGGBB`); the
 * curve's GLSL `baseColor` gives the boxel color and the shader draws that
 * color directly. Near the camera (inside `CLEAR_METRES`) placed boxels and dug
 * walls are shaded as clear cube faces (bright top, darker sides, grain and a
 * dark seam per boxel cell); terrain boxels stay clean with a gentle grain and
 * only a slight top/side difference, so no dark contour rings appear. Out to
 * `BLUR_METRES` the view blends to smooth, soft hills (no steps, grain or
 * seams); haze takes over beyond. There is no albedo table.
 *
 * Edits (dig and place) are greedy-merged into Mixel boxes on the CPU and
 * packed into a small integer texture (x, y, z, color). The shader tests
 * those boxes: solid Mixels are ray-traced as boxes, dug Mixels (color 0)
 * carve the base field and a local fine boxel DDA resolves the hole.
 */
import {
  PLANCK_METRES, SCREEN_PIXEL_SIZE, LOD_LEVELS, VIEW_METRES,
  CLEAR_METRES, BLUR_METRES, SOIL_DEPTH, EDIT_BOX_CAPACITY
} from '../engine/boxel/boxel-spec.js';

const MAX_PIXELS = 700000;

const VERTEX = `#version 300 es
void main(){
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const fragmentSource = field => `#version 300 es
precision highp float;
precision highp int;

uniform vec3 uCam;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uFwd;
uniform vec2 uTan;
uniform vec2 uRes;
uniform highp isampler2D uEdits;
uniform ivec4 uEditMin;
uniform ivec4 uEditMax;

out vec4 outColor;

const float P = ${PLANCK_METRES.toPrecision(12)};
const float SPAN = ${SCREEN_PIXEL_SIZE.toFixed(4)};
const int LEVELS = ${LOD_LEVELS};
const float VIEW = ${VIEW_METRES.toFixed(1)};
const float CLEAR = ${CLEAR_METRES.toFixed(1)};
const float BLUR = ${BLUR_METRES.toFixed(1)};
const float SLOPE = ${field.slopeBound.toFixed(4)};
const vec3 HAZE = vec3(0.77, 0.89, 0.93);
const vec3 SUN = normalize(vec3(-0.45, 0.82, 0.36));
${field.glsl()}

struct Hit {
  bool got;
  float t;
  vec3 n;
  int color;
  ivec3 cell;
  int level;
  bool block;
};

float hashCell(ivec3 p, int level) {
  vec3 v = vec3(p) + vec3(float(level) * 31.7, float(level) * 17.3, float(level) * 11.1);
  return fract(sin(dot(v, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
}

// RGB of a boxel color int (0xRRGGBB).
vec3 colorRgb(int c) {
  return vec3(float((c >> 16) & 255), float((c >> 8) & 255), float(c & 255)) / 255.0;
}

// Boxel-averaged color at depth cells below the coarse column top: top cell
// grass, SOIL_DEPTH / 2^level cells soil (the soil band averages away at
// coarse levels), stone deeper.
int depthColor(int depth, int level) {
  if (depth <= 0) return GRASS_COLOR;
  if (depth <= ${SOIL_DEPTH} / (1 << level)) return SOIL_COLOR;
  return STONE_COLOR;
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

// Top surface height in metres of a coarse column (one boxel-averaged cell
// per coarse column) at detail level k with cell edge c.
float coarseTop(ivec2 col, float c) {
  vec2 ctr = (vec2(col) + 0.5) * c;
  return floor(terrainHeight(ctr) / c + 0.5) * c;
}

// Walk coarse boxel columns from t0 at cell edge c and return the first boxel
// hit (top face of a column or side face of a taller column). When the ray
// stays above the boxels in the checked window, h.got is false and h.t is the
// distance reached: the caller keeps marching from there.
Hit probeBoxels(vec3 ro, vec3 rd, float t0, float c) {
  Hit h;
  h.got = false; h.t = t0; h.n = vec3(0.0, 1.0, 0.0); h.color = 0;
  h.cell = ivec3(0); h.level = 0; h.block = false;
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
    int hc = int(floor(top / c + 0.5));
    if (q.y > top + c) break; // the ray is clear of the terrain here
    if (q.y < top) {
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
      int ly = clamp(int(floor(e.y / c)), 0, hc - 1);
      h.got = true; h.t = tHit; h.n = nHit;
      h.color = depthColor(hc - 1 - ly, k);
      h.cell = ivec3(col.x, ly, col.y); h.level = k;
      return h;
    }
    float tTop = (top - ro.y) * invRy;
    float tNext = min(tx, tz);
    if (tTop > tEnter && tTop <= tNext) {
      h.got = true; h.t = tTop; h.n = vec3(0.0, 1.0, 0.0); h.color = GRASS_COLOR;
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
  h.got = false; h.t = startT; h.n = vec3(0.0, 1.0, 0.0); h.color = 0;
  h.cell = ivec3(0); h.level = 0; h.block = false;
  if (rd.y >= -0.0005) return h;
  float t = startT;
  for (int i = 0; i < 128; i++) {
    vec3 p = ro + rd * t;
    float clear = p.y - terrainHeight(p.xz);
    float c = cellSize(lodLevel(t));
    if (clear <= c * 0.5) {
      Hit hh = probeBoxels(ro, rd, t, c);
      if (hh.got) return hh;
      t = max(hh.t, t + c * 0.5);
      if (t > VIEW) break;
      continue;
    }
    float s = clear / (SLOPE - rd.y);
    s = max(s, c * 0.5);
    t += s;
    if (t > VIEW) break;
  }
  return h;
}

// Ray against an axis-aligned box in metres; returns entry distance and face.
bool rayBox(vec3 ro, vec3 rd, vec3 bmin, vec3 bmax, out float tIn, out vec3 n) {
  vec3 d = mix(rd, vec3(1e-9), lessThan(abs(rd), vec3(1e-9)));
  vec3 inv = 1.0 / d;
  vec3 a = (bmin - ro) * inv;
  vec3 b = (bmax - ro) * inv;
  vec3 lo = min(a, b), hi = max(a, b);
  float t0 = max(max(lo.x, lo.y), lo.z);
  float t1 = min(min(hi.x, hi.y), hi.z);
  n = vec3(0.0);
  tIn = 0.0;
  if (t0 > t1 || t1 < 0.0) return false;
  if (lo.x >= lo.y && lo.x >= lo.z) n.x = -sign(rd.x);
  else if (lo.y >= lo.z) n.y = -sign(rd.y);
  else n.z = -sign(rd.z);
  tIn = max(t0, 0.0);
  return true;
}

// Color int (0 is air) of a fine boxel with every edit Mixel applied.
int editColorAt(ivec3 c, int count, out bool found) {
  found = false;
  for (int i = 0; i < count; i++) {
    ivec4 a = texelFetch(uEdits, ivec2(i, 0), 0);
    if (c.x >= a.x && c.y >= a.y && c.z >= a.z) {
      ivec4 b = texelFetch(uEdits, ivec2(i, 1), 0);
      if (c.x < a.x + b.x && c.y < a.y + b.y && c.z < a.z + b.z) {
        found = true;
        return a.w;
      }
    }
  }
  return 0;
}

// Fine 1x1x1 boxel DDA from t0: resolves dug holes and the faces of edited
// boxels. Inside the edit bounds edits apply; outside them (and past a dug
// cell) the base field applies, so the walk continues to the next solid boxel
// under the hole. When nothing solid is met, h.t is the exit distance.
Hit ddaEdits(vec3 ro, vec3 rd, float t0) {
  Hit h;
  h.got = false; h.t = t0; h.n = vec3(0.0, 1.0, 0.0); h.color = 0;
  h.cell = ivec3(0); h.level = 0; h.block = true;
  vec3 o = ro / P;
  vec3 d = mix(rd, vec3(1e-9), lessThan(abs(rd), vec3(1e-9)));
  float tV = t0 / P;
  vec3 q = o + d * tV;
  ivec3 cell = ivec3(floor(q));
  ivec3 stp = ivec3(sign(rd));
  vec3 tDelta = abs(1.0 / d);
  vec3 tMax;
  tMax.x = stp.x > 0 ? (float(cell.x + 1) - q.x) / d.x : (stp.x < 0 ? (float(cell.x) - q.x) / d.x : 1e9);
  tMax.y = stp.y > 0 ? (float(cell.y + 1) - q.y) / d.y : (stp.y < 0 ? (float(cell.y) - q.y) / d.y : 1e9);
  tMax.z = stp.z > 0 ? (float(cell.z + 1) - q.z) / d.z : (stp.z < 0 ? (float(cell.z) - q.z) / d.z : 1e9);
  vec3 n = vec3(0.0, 1.0, 0.0);
  int count = uEditMin.w;
  for (int i = 0; i < 1024; i++) {
    if (tV * P > VIEW) break;
    int col;
    if (all(greaterThanEqual(cell, uEditMin.xyz)) && all(lessThan(cell, uEditMax.xyz))) {
      bool found;
      int ec = editColorAt(cell, count, found);
      col = found ? ec : baseColor(cell);
    } else {
      col = baseColor(cell);
    }
    if (col != 0) {
      h.got = true; h.t = tV * P; h.n = n; h.color = col; h.cell = cell; h.level = 0;
      return h;
    }
    if (tMax.x < tMax.y && tMax.x < tMax.z) {
      cell.x += stp.x; tV = tMax.x; tMax.x += tDelta.x; n = vec3(-float(stp.x), 0.0, 0.0);
    } else if (tMax.y < tMax.z) {
      cell.y += stp.y; tV = tMax.y; tMax.y += tDelta.y; n = vec3(0.0, -float(stp.y), 0.0);
    } else {
      cell.z += stp.z; tV = tMax.z; tMax.z += tDelta.z; n = vec3(0.0, 0.0, -float(stp.z));
    }
  }
  if (!h.got) h.t = tV * P;
  return h;
}

vec3 skyColour(vec3 dir) {
  float t = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
  return mix(HAZE, vec3(0.24, 0.46, 0.78), smoothstep(0.45, 0.95, t));
}

// Shade one hit. Placed boxels and dug walls (block hits) are clear cubes:
// bright top, darker sides and bottom, a grain per boxel cell and a dark seam
// at the cell edges. Terrain hits stay clean and crisp: a gentle grain per
// boxel cell and only a slight top/side difference, so the height steps never
// draw dark contour rings or a seam pattern around the camera.
vec3 shade(int color, ivec3 cell, int level, vec3 wp, vec3 fn, bool block) {
  vec3 c = colorRgb(color);
  if (block) {
    c *= 0.86 + 0.28 * hashCell(cell, level);
    float lit = fn.y > 0.5 ? 1.0 : fn.y < -0.5 ? 0.48 :
      abs(fn.x) > 0.5 ? (fn.x > 0.0 ? 0.84 : 0.66) : (fn.z > 0.0 ? 0.76 : 0.58);
    c *= lit;
    vec3 q = fract(wp / cellSize(level));
    vec3 d = min(q, 1.0 - q);
    float edge = abs(fn.y) > 0.5 ? min(d.x, d.z)
      : abs(fn.x) > 0.5 ? min(d.y, d.z) : min(d.x, d.y);
    c *= mix(0.66, 1.0, smoothstep(0.0, 0.09, edge));
    return c;
  }
  c *= 0.94 + 0.12 * hashCell(cell, level);
  float lit = fn.y > 0.5 ? 1.0 : abs(fn.x) > 0.5 ? (fn.x > 0.0 ? 0.97 : 0.94) : (fn.z > 0.0 ? 0.95 : 0.92);
  return c * lit;
}

// Smooth far colour: soft green hills lit by the smooth heightfield normal.
// No boxel steps, grain or seams; the view blends to this with distance so
// the coarse levels never show a ring pattern.
vec3 softColour(vec3 wp) {
  float e = 0.12;
  float hx = terrainHeight(wp.xz + vec2(e, 0.0)) - terrainHeight(wp.xz - vec2(e, 0.0));
  float hz = terrainHeight(wp.xz + vec2(0.0, e)) - terrainHeight(wp.xz - vec2(0.0, e));
  vec3 n = normalize(vec3(-hx, 2.0 * e, -hz));
  float lit = 0.58 + 0.5 * max(dot(n, SUN), 0.0);
  return colorRgb(GRASS_COLOR) * lit;
}

void main() {
  vec2 ndc = gl_FragCoord.xy / uRes * 2.0 - 1.0;
  vec3 rd = normalize(uFwd + uRight * ndc.x * uTan.x + uUp * ndc.y * uTan.y);
  vec3 ro = uCam;
  Hit hit = marchBase(ro, rd, 0.0);
  int count = uEditMin.w;
  if (count > 0) {
    float tBest = hit.got ? hit.t : VIEW;
    int placedIdx = -1;
    vec3 placedN = vec3(0.0);
    int placedColor = 0;
    for (int i = 0; i < count; i++) {
      ivec4 a = texelFetch(uEdits, ivec2(i, 0), 0);
      if (a.w == 0) continue;
      ivec4 b = texelFetch(uEdits, ivec2(i, 1), 0);
      float tIn; vec3 n;
      if (rayBox(ro, rd, vec3(a.xyz) * P, vec3(a.xyz + b.xyz) * P, tIn, n) && tIn > 0.0 && tIn < tBest) {
        tBest = tIn; placedIdx = i; placedN = n; placedColor = a.w;
      }
    }
    if (placedIdx >= 0) {
      hit.got = true; hit.t = tBest; hit.n = placedN; hit.color = placedColor; hit.level = 0;
      hit.cell = ivec3(floor((ro + rd * tBest - placedN * (P * 0.01)) / P));
      hit.block = true;
    }
    for (int pass = 0; pass < 3; pass++) {
      if (!hit.got) break;
      vec3 hp = ro + rd * hit.t;
      ivec3 hb = ivec3(floor((hp - hit.n * (P * 0.5)) / P));
      bool dug = false;
      for (int i = 0; i < count; i++) {
        ivec4 a = texelFetch(uEdits, ivec2(i, 0), 0);
        if (a.w != 0) continue;
        ivec4 b = texelFetch(uEdits, ivec2(i, 1), 0);
        if (all(greaterThanEqual(hb, a.xyz)) && all(lessThan(hb, a.xyz + b.xyz))) { dug = true; break; }
      }
      if (!dug) break;
      float tE = hit.t;
      for (int i = 0; i < count; i++) {
        ivec4 a = texelFetch(uEdits, ivec2(i, 0), 0);
        if (a.w != 0) continue;
        ivec4 b = texelFetch(uEdits, ivec2(i, 1), 0);
        float tIn; vec3 n;
        if (rayBox(ro, rd, vec3(a.xyz) * P, vec3(a.xyz + b.xyz) * P, tIn, n) && tIn > 0.0 && tIn < tE) tE = tIn;
      }
      Hit local = ddaEdits(ro, rd, tE + P * 0.25);
      if (local.got) { hit = local; break; }
      Hit next = marchBase(ro, rd, local.t + P * 0.5);
      if (!next.got) { hit.got = false; break; }
      hit = next;
    }
  }
  if (hit.got) {
    vec3 wp = ro + rd * hit.t;
    vec3 c = shade(hit.color, hit.cell, hit.level, wp, hit.n, hit.block);
    c = mix(c, softColour(wp), smoothstep(CLEAR, BLUR, hit.t));
    c = mix(c, HAZE, smoothstep(18.0, 70.0, hit.t));
    outColor = vec4(c, 1.0);
    return;
  }
  outColor = vec4(skyColour(rd), 1.0);
}`;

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
   * @param {import('../engine/boxel/boxel-world.js').BoxelWorld} options.world world with edits
   */
  constructor({canvas, world}) {
    if (!canvas) throw new TypeError('BoxelRenderer needs a canvas');
    if (!world || !world.edits || !world.field) throw new TypeError('BoxelRenderer needs a BoxelWorld');
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: false,
      powerPreference: 'high-performance'
    });
    if (!gl) throw new Error('WebGL2 is not available for the boxel renderer');
    this.canvas = canvas;
    this.world = world;
    this.gl = gl;

    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX, 'vertex');
    const fs = compile(gl, gl.FRAGMENT_SHADER, fragmentSource(world.field), 'fragment');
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
      tan: u('uTan'), res: u('uRes'), edits: u('uEdits'),
      editMin: u('uEditMin'), editMax: u('uEditMax')
    };

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.DITHER);

    // Mixel boxes: integer 2D texture, row 0 = (x, y, z, color), row 1 = (w, h, l, 0).
    this.capacity = EDIT_BOX_CAPACITY;
    this.editTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.editTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32I, this.capacity, 2);
    gl.useProgram(program);
    gl.uniform1i(this.u.edits, 1);
    gl.uniform4i(this.u.editMin, 0, 0, 0, 0);
    gl.uniform4i(this.u.editMax, 0, 0, 0, 0);
    this.syncedRevision = -1;
    this.width = 0;
    this.height = 0;
  }

  /** Re-pack the greedy Mixels into the GPU texture when edits changed. */
  syncEdits() {
    const edits = this.world.edits;
    if (edits.revision === this.syncedRevision) return;
    const {data, count, min, max} = edits.pack();
    const {gl} = this;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.editTex);
    if (count > 0) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.capacity, 2,
        gl.RGBA_INTEGER, gl.INT, data);
    }
    gl.useProgram(this.program);
    gl.uniform4i(this.u.editMin, min[0], min[1], min[2], count);
    gl.uniform4i(this.u.editMax, max[0], max[1], max[2], 0);
    this.syncedRevision = edits.revision;
  }

  /** Size the canvas to the CSS box, capped so ray marching stays cheap. */
  resize() {
    const canvas = this.canvas;
    const cssW = Math.max(1, canvas.clientWidth || 640);
    const cssH = Math.max(1, canvas.clientHeight || 360);
    const k = Math.min(1, Math.sqrt(MAX_PIXELS / (cssW * cssH)));
    const w = Math.max(1, Math.round(cssW * k));
    const h = Math.max(1, Math.round(cssH * k));
    if (w === this.width && h === this.height) return false;
    this.width = w;
    this.height = h;
    canvas.width = w;
    canvas.height = h;
    return true;
  }

  /** Draw one frame from a camera pose in metres. */
  render({x, y, z, yaw, pitch}) {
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
    this.syncEdits();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.editTex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return w * h;
  }
}
