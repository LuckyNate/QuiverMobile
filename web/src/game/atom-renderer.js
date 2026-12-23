/**
 * AtomRenderer — draws the AtomWorld with one voxel DDA ray per screen pixel.
 *
 * The whole world lives in one WebGL2 3D texture (`R8UI`, one material byte per
 * Planck). Ring texels are fixed to world residues (texel X = mod(worldX,
 * RING_X), texel Z = mod(worldZ, RING_Z), Y = worldY - RING_Y0), while
 * `uOrigin` carries the current ring window so the ray box follows the player. The vertex shader is a single fullscreen triangle; the fragment
 * shader builds a camera ray per pixel, walks the atom volume with a voxel DDA
 * and shades the first solid atom by its material and face normal. Rays that
 * leave the atom ring continue over the analytic height field out to 90 m, so
 * the world reads as an open landscape around the detailed atom bubble.
 *
 * There are no meshes, no instance buffers and no per-Planck CPU work during
 * rendering: an edit uploads one texel (`setVoxel`) or one slice (ring shift),
 * and the next frame shows it.
 */
import {
  ATOM_METRES, RING_X, RING_Y, RING_Z, RING_Y0
} from '../engine/atom/atom-world.js';

const FOV_Y = 68 * Math.PI / 180;
const MAX_PIXELS = 700000;

const VERTEX = `#version 300 es
void main(){
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler3D;

uniform usampler3D uVolume;
uniform ivec3 uOrigin;
uniform ivec3 uSize;
uniform vec3 uCam;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uFwd;
uniform vec2 uTan;
uniform vec2 uRes;

out vec4 outColor;

const float ATOM = ${ATOM_METRES.toFixed(4)};
const int AIR = 0;
const int SOIL = 1;
const int GRASS = 2;
const int STONE = 3;
const vec3 HAZE = vec3(0.77, 0.89, 0.93);

int wrapi(int a, int n) {
  int r = a % n;
  return r < 0 ? r + n : r;
}

// Same formula as heightAt in atom-world.js.
float terrainHeight(vec2 p) {
  return 0.50 + 0.22 * sin(0.55 * p.x) + 0.15 * cos(0.47 * p.y + 0.7)
    + 0.10 * sin(0.31 * (p.x + p.y) + 1.3);
}

vec3 atomColour(int m, vec3 n, vec3 wp) {
  vec3 c = vec3(0.5);
  if (m == GRASS) c = vec3(0.19, 0.47, 0.16);
  else if (m == SOIL) c = vec3(0.39, 0.25, 0.14);
  else if (m == STONE) c = vec3(0.44, 0.45, 0.47);
  vec3 cell = floor(wp / ATOM + 0.001);
  float tint = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  c *= 0.93 + 0.14 * tint;
  vec3 sun = normalize(vec3(-0.45, 0.82, 0.36));
  // The base terrain is a smooth field cut into 2 cm atoms, so its one-atom
  // steps must not read as dark lines. Light side faces like top faces; the
  // per-atom tint and the material colour carry the look.
  float light = 0.42 + 0.62 * (abs(n.y) < 0.5 ? sun.y : max(dot(n, sun), 0.0));
  return c * light;
}

vec3 skyColour(vec3 dir) {
  float t = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
  return mix(HAZE, vec3(0.24, 0.46, 0.78), smoothstep(0.45, 0.95, t));
}

void main() {
  vec2 ndc = gl_FragCoord.xy / uRes * 2.0 - 1.0;
  vec3 dir = normalize(uFwd + uRight * ndc.x * uTan.x + uUp * ndc.y * uTan.y);
  vec3 roV = uCam / ATOM;
  vec3 bmin = vec3(uOrigin);
  vec3 bmax = vec3(uOrigin + uSize);
  vec3 inv = 1.0 / mix(dir, vec3(1e-6), lessThan(abs(dir), vec3(1e-6)));
  vec3 t0 = (bmin - roV) * inv;
  vec3 t1 = (bmax - roV) * inv;
  vec3 tlo = min(t0, t1), thi = max(t0, t1);
  float tEnter = max(max(tlo.x, tlo.y), tlo.z);
  float tExit = min(min(thi.x, thi.y), thi.z);
  float farStart = 0.0;

  if (tEnter < tExit && tExit > 0.0) {
    farStart = max(tExit, 0.0);
    // Face normal of the ring box entry: the cut wall of the atom bubble.
    vec3 n = vec3(0.0);
    if (tEnter > 0.0) {
      if (tlo.x >= tlo.y && tlo.x >= tlo.z) n = vec3(-sign(dir.x), 0.0, 0.0);
      else if (tlo.y >= tlo.z) n = vec3(0.0, -sign(dir.y), 0.0);
      else n = vec3(0.0, 0.0, -sign(dir.z));
    }
    float t = max(tEnter, 0.0) + 0.001;
    vec3 q = roV + dir * t;
    ivec3 cell = ivec3(floor(q));
    ivec3 stp = ivec3(sign(dir));
    vec3 tDelta = abs(1.0 / mix(dir, vec3(1e-6), lessThan(abs(dir), vec3(1e-6))));
    vec3 tMax;
    tMax.x = stp.x > 0 ? (float(cell.x + 1) - q.x) / dir.x : (stp.x < 0 ? (float(cell.x) - q.x) / dir.x : 1e9);
    tMax.y = stp.y > 0 ? (float(cell.y + 1) - q.y) / dir.y : (stp.y < 0 ? (float(cell.y) - q.y) / dir.y : 1e9);
    tMax.z = stp.z > 0 ? (float(cell.z + 1) - q.z) / dir.z : (stp.z < 0 ? (float(cell.z) - q.z) / dir.z : 1e9);
    bool first = true;
    for (int i = 0; i < 700; i++) {
      if (t > tExit) break;
      // Leave the atom volume as soon as the ray steps outside the ring
      // window; wrapping such a cell would sample the far side of the world.
      if (cell.x < uOrigin.x || cell.x >= uOrigin.x + uSize.x ||
          cell.y < uOrigin.y || cell.y >= uOrigin.y + uSize.y ||
          cell.z < uOrigin.z || cell.z >= uOrigin.z + uSize.z) break;
      // Ring texels are fixed to world residues; Y has a fixed world origin.
      ivec3 ic = ivec3(wrapi(cell.x, uSize.x), cell.y - uOrigin.y, wrapi(cell.z, uSize.z));
      int m = int(texelFetch(uVolume, ic, 0).r);
      if (m != AIR) {
        // A solid atom met right at the side wall is the ring's cut face:
        // skip it and let the far terrain continue seamlessly there.
        if (first && tEnter > 0.0) break;
        vec3 c = atomColour(m, n, vec3(cell) * ATOM);
        c = mix(c, HAZE, smoothstep(18.0, 70.0, t * ATOM));
        outColor = vec4(c, 1.0);
        return;
      }
      first = false;
      if (tMax.x < tMax.y && tMax.x < tMax.z) {
        cell.x += stp.x; t = tMax.x; tMax.x += tDelta.x; n = vec3(-float(stp.x), 0.0, 0.0);
      } else if (tMax.y < tMax.z) {
        cell.y += stp.y; t = tMax.y; tMax.y += tDelta.y; n = vec3(0.0, -float(stp.y), 0.0);
      } else {
        cell.z += stp.z; t = tMax.z; tMax.z += tDelta.z; n = vec3(0.0, 0.0, -float(stp.z));
      }
    }
  }

  // Far terrain beyond the atom ring: march the analytic height field.
  float t = farStart * ATOM + 0.02;
  float prevT = t;
  bool hit = false;
  vec3 hitPos = vec3(0.0);
  for (int i = 0; i < 160; i++) {
    if (t > 90.0) break;
    vec3 p = uCam + dir * t;
    if (p.y <= terrainHeight(p.xz)) {
      float a = prevT, b = t;
      for (int j = 0; j < 6; j++) {
        float mid = (a + b) * 0.5;
        vec3 pm = uCam + dir * mid;
        if (pm.y <= terrainHeight(pm.xz)) b = mid; else a = mid;
      }
      t = b;
      hitPos = uCam + dir * t;
      hit = true;
      break;
    }
    prevT = t;
    t += 0.12 + t * 0.025;
  }
  if (hit) {
    float eps = 0.08;
    float hx = terrainHeight(hitPos.xz + vec2(eps, 0.0)) - terrainHeight(hitPos.xz - vec2(eps, 0.0));
    float hz = terrainHeight(hitPos.xz + vec2(0.0, eps)) - terrainHeight(hitPos.xz - vec2(0.0, eps));
    vec3 n = normalize(vec3(-hx, 2.0 * eps, -hz));
    // Grass hills match the atom ring tops; steep faces show stone.
    int m = n.y > 0.82 ? GRASS : STONE;
    vec3 c = atomColour(m, n, hitPos);
    c = mix(c, HAZE, smoothstep(20.0, 80.0, t));
    outColor = vec4(c, 1.0);
    return;
  }
  outColor = vec4(skyColour(dir), 1.0);
}`;

function compile(gl, type, source, name) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Atom shader ${name} failed: ${log}`);
  }
  return shader;
}

export class AtomRenderer {
  /**
   * @param {object} options
   * @param {HTMLCanvasElement} options.canvas canvas to draw on
   * @param {AtomWorld} options.world atom world with voxels and updates
   */
  constructor({canvas, world}) {
    if (!canvas) throw new TypeError('AtomRenderer needs a canvas');
    if (!world || !(world.voxels instanceof Uint8Array))
      throw new TypeError('AtomRenderer needs an AtomWorld');
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: false,
      powerPreference: 'high-performance'
    });
    if (!gl) throw new Error('WebGL2 is not available for the atom renderer');
    this.canvas = canvas;
    this.world = world;
    this.gl = gl;

    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX, 'vertex');
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT, 'fragment');
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error('Atom shader link failed: ' + gl.getProgramInfoLog(program));
    this.program = program;
    const u = name => gl.getUniformLocation(program, name);
    this.u = {
      volume: u('uVolume'), origin: u('uOrigin'), size: u('uSize'),
      cam: u('uCam'), right: u('uRight'), up: u('uUp'), fwd: u('uFwd'),
      tan: u('uTan'), res: u('uRes')
    };

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.DITHER);

    this.texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, this.texture);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R8UI, RING_X, RING_Y, RING_Z);
    // X slices are one texel wide (one byte per row). The default 4-byte row
    // alignment makes texSubImage3D reject them with INVALID_OPERATION, so
    // those slices would keep stale atoms after the ring shifts.
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    this.sliceX = new Uint8Array(RING_Y * RING_Z);
    this.sliceZ = new Uint8Array(RING_X * RING_Y);
    this.cell = new Uint8Array(1);
    this.width = 0;
    this.height = 0;
    this.uploadAll();
    world.drainUpdates();
  }

  /** Upload the whole ring mirror to the 3D texture. */
  uploadAll() {
    const {gl, world} = this;
    gl.bindTexture(gl.TEXTURE_3D, this.texture);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, RING_X, RING_Y, RING_Z,
      gl.RED_INTEGER, gl.UNSIGNED_BYTE, world.voxels);
  }

  /** Upload one X slice of the ring (texture X `tx`). */
  uploadSliceX(tx) {
    const {gl, world} = this;
    const out = this.sliceX, v = world.voxels;
    for (let tz = 0; tz < RING_Z; tz++) {
      for (let ty = 0; ty < RING_Y; ty++) {
        out[ty + RING_Y * tz] = v[tx + RING_X * (ty + RING_Y * tz)];
      }
    }
    gl.bindTexture(gl.TEXTURE_3D, this.texture);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, tx, 0, 0, 1, RING_Y, RING_Z,
      gl.RED_INTEGER, gl.UNSIGNED_BYTE, out);
  }

  /** Upload one Z slice of the ring (texture Z `tz`). */
  uploadSliceZ(tz) {
    const {gl, world} = this;
    const out = this.sliceZ, v = world.voxels;
    for (let ty = 0; ty < RING_Y; ty++) {
      for (let tx = 0; tx < RING_X; tx++) {
        out[tx + RING_X * ty] = v[tx + RING_X * (ty + RING_Y * tz)];
      }
    }
    gl.bindTexture(gl.TEXTURE_3D, this.texture);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, tz, RING_X, RING_Y, 1,
      gl.RED_INTEGER, gl.UNSIGNED_BYTE, out);
  }

  /** Upload one edited voxel. */
  uploadCell(tx, ty, tz) {
    const {gl, world} = this;
    this.cell[0] = world.voxels[tx + RING_X * (ty + RING_Y * tz)];
    gl.bindTexture(gl.TEXTURE_3D, this.texture);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, tx, ty, tz, 1, 1, 1,
      gl.RED_INTEGER, gl.UNSIGNED_BYTE, this.cell);
  }

  /** Apply every update the world queued since the last call. */
  flush() {
    for (const op of this.world.drainUpdates()) {
      if (op.type === 'full') this.uploadAll();
      else if (op.type === 'x') this.uploadSliceX(op.index);
      else if (op.type === 'z') this.uploadSliceZ(op.index);
      else if (op.type === 'cell') this.uploadCell(op.tx, op.ty, op.tz);
    }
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

  /**
   * Draw one frame from a camera pose in metres (position x, y, z; yaw and
   * pitch in radians). Returns the drawn pixels.
   */
  render({x, y, z, yaw, pitch}) {
    const {gl} = this;
    this.resize();
    const w = this.width, h = this.height;
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, this.texture);
    gl.uniform1i(this.u.volume, 0);
    gl.uniform3i(this.u.origin, this.world.rx, RING_Y0, this.world.rz);
    gl.uniform3i(this.u.size, RING_X, RING_Y, RING_Z);
    gl.uniform3f(this.u.cam, x, y, z);

    const cp = Math.cos(pitch), sy = Math.sin(yaw), cy = Math.cos(yaw);
    const fx = -sy * cp, fy = Math.sin(pitch), fz = -cy * cp;
    let rx = -fz, rz = fx;
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl; rz /= rl;
    // up = right x forward
    const ux = 0 * fz - rz * fy;
    const uy = rz * fx - rx * fz;
    const uz = rx * fy - 0 * fx;
    gl.uniform3f(this.u.fwd, fx, fy, fz);
    gl.uniform3f(this.u.right, rx, 0, rz);
    gl.uniform3f(this.u.up, ux, uy, uz);
    const tanY = Math.tan(FOV_Y / 2);
    gl.uniform2f(this.u.tan, tanY * (w / h), tanY);
    gl.uniform2f(this.u.res, w, h);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return w * h;
  }
}
