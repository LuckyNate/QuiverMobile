/**
 * BoxelRenderer — draws boxels as colored point splats in WebGL2.
 *
 * A boxel is a 3D pixel: address, colour, brightness. It is not a mesh, so
 * the renderer draws points, not boxes.
 *
 * Terrain comes from two places, both from the same endless heightfield:
 *
 *  - Live chunks: the 9 streamed 8 m chunks around the player. Each chunk
 *    has an xy quadtree of averaged splat nodes. The renderer walks the tree
 *    from the chunk root and stops when a node fits lodSize on screen; a leaf
 *    column emits its top and side boxels. While a level draws, the next
 *    finer level is queued and built in the background.
 *
 *  - Far field: everything outside the live chunks out to the visibility
 *    range (64 m). Coarse averaged nodes are sampled straight from the
 *    heightfield, with no chunks and no physics. They grow larger and softer
 *    with distance (continuous splat blur) and fade into the aerial haze.
 *
 * All splats go into one buffer sorted far to near. The moving avatar is a
 * second dynamic splat list. All look knobs live in SplatLook.js.
 */
import { BOXEL_METRES } from '../base/constants.js';
import { splatLook } from './SplatLook.js';
import {
  CHUNK_CELLS,
  GROUND_DEPTH,
  EARTH_R,
  EARTH_G,
  EARTH_B,
  FAR_SAMPLE_LIMIT,
  sampleFarNode
} from '../world/StreamingWorld.js';

const FLOATS = 9;
const HAZE = [0.56, 0.68, 0.77];
const FAR_ROOT_LEVEL = 9;
const FAR_ROOT_SIZE = 1 << FAR_ROOT_LEVEL;

/** Six clip planes (a, b, c, d) from a column-major view-projection matrix. */
function frustumPlanes(m) {
  const out = new Float32Array(24);
  const row = (r, c) => m[c * 4 + r];
  const plane = (i, r, c, sign) => {
    const a = row(3, 0) + sign * row(r, 0);
    const b = row(3, 1) + sign * row(r, 1);
    const c2 = row(3, 2) + sign * row(r, 2);
    const d = row(3, 3) + sign * row(r, 3);
    const length = Math.hypot(a, b, c2) || 1;
    out[i] = a / length;
    out[i + 1] = b / length;
    out[i + 2] = c2 / length;
    out[i + 3] = d / length;
  };
  plane(0, 0, 0, 1);   // left
  plane(4, 0, 0, -1);  // right
  plane(8, 1, 0, 1);   // bottom
  plane(12, 1, 0, -1); // top
  plane(16, 2, 0, 1);  // near
  plane(20, 2, 0, -1); // far
  return out;
}

/** True when the box lies fully outside at least one clip plane. */
function boxOutside(planes, minX, minY, minZ, maxX, maxY, maxZ) {
  for (let i = 0; i < 24; i += 4) {
    const nx = planes[i];
    const ny = planes[i + 1];
    const nz = planes[i + 2];
    const d = planes[i + 3];
    const x = nx >= 0 ? maxX : minX;
    const y = ny >= 0 ? maxY : minY;
    const z = nz >= 0 ? maxZ : minZ;
    if (nx * x + ny * y + nz * z + d < 0) return true;
  }
  return false;
}

const VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aColour;
layout(location = 2) in float aBrightness;
layout(location = 3) in float aSize;
layout(location = 4) in float aBlur;

uniform mat4 uViewProjection;
uniform float uPixelScale;
uniform float uBoxel;
uniform float uFixedSize;
uniform float uMinPoint;
uniform float uMaxPoint;
uniform float uMode;      // 0 = fixed px, 1 = projected size
uniform float uSpread;
uniform vec3 uEye;
uniform float uFace;      // -1 = single dot, 0/1/2 = x/y/z face dot
uniform float uFogNear;
uniform float uFogFar;

out vec3 vColour;
out float vBrightness;
out float vFog;
out float vBlur;

void main() {
  // aSize is the splat footprint in boxels: a leaf column is 1, an averaged
  // quadtree node is its width in columns, an avatar 1 cm dot is 0.5.
  float cellSize = uBoxel * max(aSize, 0.25);
  vec3 pos = aPosition;
  float shade = 1.0;
  if (uFace > -0.5) {
    // Three face dots per splat: move this dot to a face centre, toward the eye.
    if (uFace < 0.5) {
      pos.x += (uEye.x > pos.x ? 0.5 : -0.5) * cellSize;
      shade = 0.78;
    } else if (uFace < 1.5) {
      bool above = uEye.y > pos.y;
      pos.y += (above ? 0.5 : -0.5) * cellSize;
      shade = above ? 1.0 : 0.62;
    } else {
      pos.z += (uEye.z > pos.z ? 0.5 : -0.5) * cellSize;
      shade = 0.78;
    }
  }

  vec4 clip = uViewProjection * vec4(pos, 1.0);
  float dist = max(clip.w, 0.01);
  gl_Position = clip;
  // Far splats draw a little tighter (not bigger) so the blurred field does
  // not cover the screen many times over; their size comes from the node.
  float spread = mix(uSpread, uSpread * 0.9, clamp(aBlur, 0.0, 1.0));
  gl_PointSize = clamp(
    uMode < 0.5 ? uFixedSize : uPixelScale * cellSize * spread / dist,
    uMinPoint,
    uMaxPoint
  );
  vColour = aColour;
  vBrightness = aBrightness * shade;
  vFog = clamp((dist - uFogNear) / (uFogFar - uFogNear), 0.0, 1.0);
  vBlur = clamp(aBlur, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec3 vColour;
in float vBrightness;
in float vFog;
in float vBlur;

uniform vec3 uHaze;
uniform float uFalloff;   // 0 = bell, 1 = fade, 2 = flat
uniform float uSoftness;  // 0 = hard edge, 1 = full falloff
uniform float uBlurAmount;

out vec4 outColor;

void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  float density = 1.0;
  if (uFalloff < 0.5) {
    // Spherical probability cloud: dense centre, smooth fade to the rim.
    float edge = 0.01831564;
    density = clamp((exp(-4.0 * r2) - edge) / (1.0 - edge), 0.0, 1.0);
  } else if (uFalloff < 1.5) {
    density = 1.0 - r2;
  }
  density = mix(1.0, density, uSoftness);
  // More opaque splats: keep the solid core out to a wider rim so grazing
  // views cannot see between dots.
  density = clamp(density * 1.35, 0.0, 1.0);
  // Continuous splat blur: far splats blend a little more (lower alpha) so
  // they merge into a smooth colour field instead of hard dots.
  density *= 1.0 - uBlurAmount * vBlur;
  vec3 lit = vColour * vBrightness;
  // Aerial haze: distance fades the colour toward the haze (sky) colour.
  lit = mix(lit, uHaze, vFog);
  outColor = vec4(lit, density);
}`;

const FALLOFF_INDEX = { bell: 0, fade: 1, flat: 2 };

export class BoxelRenderer {
  constructor(gl) {
    this.gl = gl;
    this.program = this.#createProgram(VERTEX_SHADER, FRAGMENT_SHADER);
    this.uniforms = {
      viewProjection: gl.getUniformLocation(this.program, 'uViewProjection'),
      pixelScale: gl.getUniformLocation(this.program, 'uPixelScale'),
      boxel: gl.getUniformLocation(this.program, 'uBoxel'),
      fixedSize: gl.getUniformLocation(this.program, 'uFixedSize'),
      minPoint: gl.getUniformLocation(this.program, 'uMinPoint'),
      maxPoint: gl.getUniformLocation(this.program, 'uMaxPoint'),
      mode: gl.getUniformLocation(this.program, 'uMode'),
      spread: gl.getUniformLocation(this.program, 'uSpread'),
      eye: gl.getUniformLocation(this.program, 'uEye'),
      face: gl.getUniformLocation(this.program, 'uFace'),
      fogNear: gl.getUniformLocation(this.program, 'uFogNear'),
      fogFar: gl.getUniformLocation(this.program, 'uFogFar'),
      haze: gl.getUniformLocation(this.program, 'uHaze'),
      falloff: gl.getUniformLocation(this.program, 'uFalloff'),
      softness: gl.getUniformLocation(this.program, 'uSoftness'),
      blurAmount: gl.getUniformLocation(this.program, 'uBlurAmount')
    };
    this.lodBuffer = gl.createBuffer();
    this.dynamicBuffer = gl.createBuffer();
    this.lodVao = this.#createVao(this.lodBuffer);
    this.dynamicVao = this.#createVao(this.dynamicBuffer);
    this.world = null;
    // The point the blur and detail falloff radiate from: the avatar.
    this.focus = [0, 0, 0];
    this.lodData = new Float32Array(FLOATS * 65536);
    this.lodCount = 0;
    this.dynamicCount = 0;
    this.drawnStatic = 0;
    this.drawnBlocks = 0;
    this.drawnFar = 0;
    this.dynamicData = new Float32Array(FLOATS * 8192);
    this.dynamicSorted = new Float32Array(FLOATS * 8192);
    this.sortOrder = new Int32Array(0);
    this.sortKeys = new Float32Array(0);
    // Far node sample cache: one Map per quadtree level, numeric keys.
    this.farCaches = [];
    this.farSamples = 0;
    this.itemPool = [];
    this.itemCount = 0;
  }

  #compile(type, source) {
    const gl = this.gl;
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error(`Shader compile failed: ${gl.getShaderInfoLog(shader)}`);
    return shader;
  }

  #createProgram(vertexSource, fragmentSource) {
    const gl = this.gl;
    const program = gl.createProgram();
    gl.attachShader(program, this.#compile(gl.VERTEX_SHADER, vertexSource));
    gl.attachShader(program, this.#compile(gl.FRAGMENT_SHADER, fragmentSource));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error(`Program link failed: ${gl.getProgramInfoLog(program)}`);
    return program;
  }

  #createVao(buffer) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const stride = FLOATS * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 3 * 4);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 6 * 4);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 7 * 4);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 8 * 4);
    gl.bindVertexArray(null);
    return vao;
  }

  /** Set the blurred-from point (avatar position in metres). */
  setFocus(x, y, z) {
    this.focus[0] = x;
    this.focus[1] = y;
    this.focus[2] = z;
  }

  /** Give the renderer the streaming world (live chunks and heightfield). */
  setWorld(world) {
    this.world = world;
    this.farCaches = [];
    this.farSamples = 0;
  }

  /**
   * Replace the moving boxel list (avatar). Coordinates are in 1 cm cells;
   * cellSize is 1 (1 cm splat) or 2 (2 cm core boxel spanning two cells).
   */
  setDynamicBoxels(boxels) {
    const count = boxels.length;
    if (this.dynamicData.length < count * FLOATS) {
      this.dynamicData = new Float32Array(Math.max(count * FLOATS, this.dynamicData.length * 2));
    }
    const data = this.dynamicData;
    const halfBoxel = BOXEL_METRES / 2;
    for (let i = 0; i < count; i++) {
      const boxel = boxels[i];
      const at = i * FLOATS;
      const cell = boxel.cellSize || 1;
      data[at] = (boxel.x + cell * 0.5) * halfBoxel;
      data[at + 1] = (boxel.y + cell * 0.5) * halfBoxel;
      data[at + 2] = (boxel.z + cell * 0.5) * halfBoxel;
      data[at + 3] = ((boxel.colour >> 16) & 255) / 255;
      data[at + 4] = ((boxel.colour >> 8) & 255) / 255;
      data[at + 5] = (boxel.colour & 255) / 255;
      data[at + 6] = boxel.brightness;
      data[at + 7] = cell * 0.5;
      data[at + 8] = 0;
    }
    this.dynamicCount = count;
  }

  /** Copy the dynamic points sorted farthest first for the current eye. */
  #sortedDynamic(eye) {
    const count = this.dynamicCount;
    const data = this.dynamicData;
    if (this.sortOrder.length < count) {
      this.sortOrder = new Int32Array(count);
      this.sortKeys = new Float32Array(count);
    }
    if (this.dynamicSorted.length < count * FLOATS) {
      this.dynamicSorted = new Float32Array(Math.max(count * FLOATS, this.dynamicSorted.length * 2));
    }
    const order = this.sortOrder;
    const keys = this.sortKeys;
    for (let i = 0; i < count; i++) {
      const at = i * FLOATS;
      const dx = data[at] - eye[0];
      const dy = data[at + 1] - eye[1];
      const dz = data[at + 2] - eye[2];
      keys[i] = dx * dx + dy * dy + dz * dz;
      order[i] = i;
    }
    order.subarray(0, count).sort((a, b) => keys[b] - keys[a]);
    const out = this.dynamicSorted;
    for (let j = 0; j < count; j++) {
      const src = order[j] * FLOATS;
      const dst = j * FLOATS;
      for (let k = 0; k < FLOATS; k++) out[dst + k] = data[src + k];
    }
    return out;
  }

  /** One reusable draw item: kind 0 chunk node, 1 chunk leaf, 2 far node. */
  #nextItem() {
    let item = this.itemPool[this.itemCount];
    if (!item) {
      item = { kind: 0, d2: 0, dist: 0, blur: 0, cx: 0, cy: 0, cz: 0, node: null, chunk: null, sample: null };
      this.itemPool.push(item);
    }
    this.itemCount++;
    return item;
  }

  /** Walk one live chunk's quadtree and pick nodes that fit the target. */
  #collectChunk(chunk, planes, eye, focus, pixelScale, targetNearPx, farBlur, blurEnd, active) {
    const lod = chunk.lod;
    const stack = [lod.root];
    const ox = chunk.ox;
    const oz = chunk.oz;
    while (stack.length > 0) {
      const node = stack.pop();
      if (node.count === 0) continue;
      const xMin = (ox + node.x0) * BOXEL_METRES;
      const xMax = (ox + node.x0 + node.size) * BOXEL_METRES;
      const zMin = (oz + node.z0) * BOXEL_METRES;
      const zMax = (oz + node.z0 + node.size) * BOXEL_METRES;
      const yMin = (node.minTop - GROUND_DEPTH) * BOXEL_METRES;
      const yMax = node.maxTop * BOXEL_METRES;
      if (boxOutside(planes, xMin, yMin, zMin, xMax, yMax, zMax)) continue;

      const cx = (xMin + xMax) * 0.5;
      const cz = (zMin + zMax) * 0.5;
      const cy = (node.top - 0.5) * BOXEL_METRES;
      const dx = cx - eye[0];
      const dy = cy - eye[1];
      const dz = cz - eye[2];
      const dist = Math.hypot(dx, dy, dz);
      if (node.level > 0) {
        // Detail falls off from the avatar: small sharp splats near, larger
        // averaged splats farther out.
        const adist = Math.hypot(cx - focus[0], cy - focus[1], cz - focus[2]);
        const targetPx = targetNearPx * (1 + farBlur * Math.min(1, adist / blurEnd));
        const half = (xMax - xMin) * 0.5;
        const edgeDist = Math.max(0.2, dist - half * 0.75);
        const projected = pixelScale * node.size * BOXEL_METRES / edgeDist;
        if (projected > targetPx && node.children) {
          for (const child of node.children) stack.push(child);
          continue;
        }
        // Preload the next level finer while this level is still drawn.
        if (projected > targetPx * 0.5) lod.requestChildren(node);
      }
      const item = this.#nextItem();
      item.kind = node.level === 0 ? 1 : 0;
      item.node = node;
      item.chunk = chunk;
      item.cx = cx;
      item.cy = cy;
      item.cz = cz;
      item.dist = dist;
      item.d2 = dx * dx + dy * dy + dz * dz;
      active.push(item);
    }
  }

  /** Cached coarse sample of a far node from the heightfield. */
  #farSample(x0, z0, size, level) {
    const tx = x0 / size;
    const tz = z0 / size;
    const key = tx * 131072 + tz;
    let map = this.farCaches[level];
    if (!map) {
      map = new Map();
      this.farCaches[level] = map;
    }
    let sample = map.get(key);
    if (!sample) {
      sample = sampleFarNode(x0, z0, size);
      map.set(key, sample);
      this.farSamples++;
      if (this.farSamples > FAR_SAMPLE_LIMIT) {
        this.farCaches = [];
        this.farSamples = 1;
        this.farCaches[level] = map;
        map.clear();
        map.set(key, sample);
      }
    }
    return sample;
  }

  /**
   * Coarse far terrain outside the live chunk square, out to the haze.
   * Nodes grow bigger and softer with distance (continuous splat blur).
   */
  #collectFar(world, planes, eye, focus, pixelScale, live, targetNearPx, look, active) {
    const hazeFar = Math.max(1, look.hazeFar);
    const blurEnd = Math.max(1, look.blurEnd);
    const reach = Math.ceil(hazeFar / BOXEL_METRES) + FAR_ROOT_SIZE;
    const eyeCx = Math.floor(eye[0] / BOXEL_METRES);
    const eyeCz = Math.floor(eye[2] / BOXEL_METRES);
    const minTx = Math.floor((eyeCx - reach) / FAR_ROOT_SIZE);
    const maxTx = Math.floor((eyeCx + reach) / FAR_ROOT_SIZE);
    const minTz = Math.floor((eyeCz - reach) / FAR_ROOT_SIZE);
    const maxTz = Math.floor((eyeCz + reach) / FAR_ROOT_SIZE);
    const stack = [];
    const x0 = live.x0;
    const x1 = live.x1;
    const z0 = live.z0;
    const z1 = live.z1;
    for (let tz = minTz; tz <= maxTz; tz++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        stack.push(tx * FAR_ROOT_SIZE, tz * FAR_ROOT_SIZE, FAR_ROOT_LEVEL);
      }
    }
    while (stack.length > 0) {
      const level = stack.pop();
      const nz = stack.pop();
      const nx = stack.pop();
      const size = 1 << level;
      const inLive = nx >= x0 && nx + size <= x1 && nz >= z0 && nz + size <= z1;
      if (inLive) {
        // Inside the live square only a loaded live chunk draws. Until a
        // chunk finishes loading, its area shows one coarse placeholder splat
        // per 16-cell node instead of a costly fine subdivision.
        if (level > 4) {
          const half = size >> 1;
          const child = level - 1;
          stack.push(nx, nz, child, nx + half, nz, child, nx, nz + half, child, nx + half, nz + half, child);
          continue;
        }
        if (world.hasChunkAtCell(nx + (size >> 1), nz + (size >> 1))) continue;
      }
      const sample = this.#farSample(nx, nz, size, level);
      const xMin = nx * BOXEL_METRES;
      const xMax = (nx + size) * BOXEL_METRES;
      const zMin = nz * BOXEL_METRES;
      const zMax = (nz + size) * BOXEL_METRES;
      const yMin = (sample.minTop - GROUND_DEPTH) * BOXEL_METRES;
      const yMax = sample.maxTop * BOXEL_METRES;
      if (boxOutside(planes, xMin, yMin, zMin, xMax, yMax, zMax)) continue;
      const cx = (xMin + xMax) * 0.5;
      const cz = (zMin + zMax) * 0.5;
      const cy = (sample.top - 0.5) * BOXEL_METRES;
      const dx = cx - eye[0];
      const dy = cy - eye[1];
      const dz = cz - eye[2];
      const dist = Math.hypot(dx, dy, dz);
      const edgeDist = Math.max(0.2, dist - size * BOXEL_METRES * 0.4);
      const overlaps = nx < x1 && nx + size > x0 && nz < z1 && nz + size > z0;
      const projected = pixelScale * size * BOXEL_METRES / edgeDist;
      const adist = Math.hypot(cx - focus[0], cy - focus[1], cz - focus[2]);
      const target = targetNearPx * (1 + look.farBlur * Math.min(1, adist / blurEnd));
      if (level > 0 && !inLive && (projected > target || overlaps)) {
        const half = size >> 1;
        const child = level - 1;
        stack.push(nx, nz, child, nx + half, nz, child, nx, nz + half, child, nx + half, nz + half, child);
        continue;
      }
      if (!inLive && edgeDist > hazeFar) continue;
      const item = this.#nextItem();
      item.kind = 2;
      item.sample = sample;
      item.cx = cx;
      item.cy = cy;
      item.cz = cz;
      item.dist = dist;
      item.d2 = dx * dx + dy * dy + dz * dz;
      item.size = size;
      active.push(item);
    }
  }

  /** Write one splat (9 floats) into the lod draw buffer. */
  #pushSplat(x, y, z, r, g, b, brightness, size, blur) {
    if (this.lodCount * FLOATS + FLOATS > this.lodData.length) {
      const next = new Float32Array(Math.max(this.lodData.length * 2, this.lodCount * FLOATS + FLOATS));
      next.set(this.lodData.subarray(0, this.lodCount * FLOATS));
      this.lodData = next;
    }
    const d = this.lodData;
    const at = this.lodCount * FLOATS;
    d[at] = x;
    d[at + 1] = y;
    d[at + 2] = z;
    d[at + 3] = r;
    d[at + 4] = g;
    d[at + 5] = b;
    d[at + 6] = brightness;
    d[at + 7] = size;
    d[at + 8] = blur;
    this.lodCount++;
  }

  /** Emit a leaf column: its top surface splat plus exposed side boxels. */
  #emitLeaf(world, chunk, node, blur) {
    const lx = node.x0;
    const lz = node.z0;
    const idx = lz * CHUNK_CELLS + lx;
    const top = chunk.height[idx];
    if (top <= 0) return;
    const ix = chunk.ox + lx;
    const iz = chunk.oz + lz;
    const x = (ix + 0.5) * BOXEL_METRES;
    const z = (iz + 0.5) * BOXEL_METRES;
    this.#pushSplat(
      x, (top - 0.5) * BOXEL_METRES, z,
      chunk.colourR[idx] / 255,
      chunk.colourG[idx] / 255,
      chunk.colourB[idx] / 255,
      chunk.brightness[idx] / 255,
      1, blur
    );
    const h = world.heightfield;
    const west = ix > chunk.ox ? chunk.height[idx - 1] : h.heightAt(ix - 1, iz);
    const east = ix < chunk.ox + CHUNK_CELLS - 1 ? chunk.height[idx + 1] : h.heightAt(ix + 1, iz);
    const north = lz > 0 ? chunk.height[idx - CHUNK_CELLS] : h.heightAt(ix, iz - 1);
    const south = lz < CHUNK_CELLS - 1 ? chunk.height[idx + CHUNK_CELLS] : h.heightAt(ix, iz + 1);
    const neighbours = [west, east, north, south];
    for (const neighbour of neighbours) {
      const from = Math.max(top - GROUND_DEPTH, neighbour);
      for (let y = from; y <= top - 2; y++) {
        this.#pushSplat(x, (y + 0.5) * BOXEL_METRES, z, EARTH_R, EARTH_G, EARTH_B, 1, 1, blur);
      }
    }
  }

  /** Draw one frame for the camera and viewport. */
  render(camera, viewport) {
    const gl = this.gl;
    const canvas = viewport.canvas;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(HAZE[0], HAZE[1], HAZE[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const world = this.world;
    if (!world && this.dynamicCount === 0) return;

    const look = splatLook;
    const matrix = camera.viewProjection(viewport.aspect);
    const eye = camera.eye || [0, 0, 0];
    const screenScale = viewport.pixelRatio * viewport.renderScale;
    const pixelScale = canvas.height / (2 * Math.tan(camera.fovY / 2));
    const targetNearPx = Math.max(1, look.lodSize) * screenScale;
    const focus = this.focus;
    const hazeNear = Math.min(look.hazeNear, look.hazeFar - 1);
    // Continuous splat blur radiates from the avatar outward.
    const blurStart = Math.min(look.blurStart, look.blurEnd - 1);
    const blurSpan = Math.max(1, look.blurEnd - blurStart);
    const blurFor = adist => Math.min(1, Math.max(0, (adist - blurStart) / blurSpan));

    this.drawnStatic = 0;
    this.drawnBlocks = 0;
    this.drawnFar = 0;
    this.itemCount = 0;
    this.lodCount = 0;
    const active = [];
    if (world) {
      const planes = frustumPlanes(matrix);
      const live = world.liveBoundsCells();
      for (const chunk of world.chunks.values()) {
        this.#collectChunk(chunk, planes, eye, focus, pixelScale, targetNearPx, look.farBlur, Math.max(1, look.blurEnd), active);
      }
      this.#collectFar(world, planes, eye, focus, pixelScale, live, targetNearPx, look, active);
      active.sort((a, b) => b.d2 - a.d2);
      for (const item of active) {
        const adist = Math.hypot(item.cx - focus[0], item.cy - focus[1], item.cz - focus[2]);
        const blur = blurFor(adist);
        if (item.kind === 0) {
          const node = item.node;
          this.#pushSplat(item.cx, item.cy, item.cz, node.r, node.g, node.b, node.bright, node.size, blur);
        } else if (item.kind === 1) {
          this.#emitLeaf(world, item.chunk, item.node, blur);
        } else {
          const s = item.sample;
          this.#pushSplat(item.cx, item.cy, item.cz, s.r, s.g, s.b, s.bright, item.size, blur);
          this.drawnFar++;
        }
      }
      this.drawnStatic = this.lodCount;
      this.drawnBlocks = active.length;
    }

    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    // Soft splats blend with what is behind them. They do not write depth, so
    // one soft rim never cuts hard into a neighbour behind it.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, look.blend === 'add' ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);

    gl.useProgram(this.program);
    const u = this.uniforms;
    gl.uniformMatrix4fv(u.viewProjection, false, matrix);
    gl.uniform1f(u.pixelScale, pixelScale);
    gl.uniform1f(u.boxel, BOXEL_METRES);
    gl.uniform1f(u.fixedSize, look.size * screenScale);
    gl.uniform1f(u.minPoint, look.minSize * screenScale);
    gl.uniform1f(u.maxPoint, look.maxSize * screenScale);
    gl.uniform1f(u.mode, look.mode === 'fixed' ? 0 : 1);
    gl.uniform1f(u.spread, look.spread);
    gl.uniform3f(u.eye, eye[0], eye[1], eye[2]);
    gl.uniform1f(u.fogNear, hazeNear);
    gl.uniform1f(u.fogFar, look.hazeFar);
    gl.uniform3f(u.haze, HAZE[0], HAZE[1], HAZE[2]);
    gl.uniform1f(u.falloff, FALLOFF_INDEX[look.falloff] ?? 0);
    gl.uniform1f(u.softness, Math.max(0, Math.min(1, look.softness)));
    gl.uniform1f(u.blurAmount, 0.25 * Math.max(0, Math.min(1, look.blur)));

    gl.bindVertexArray(null);
    if (this.lodCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lodBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, this.lodData.subarray(0, this.lodCount * FLOATS), gl.DYNAMIC_DRAW);
    }
    if (this.dynamicCount > 0) {
      const dynamic = look.sort ? this.#sortedDynamic(eye) : this.dynamicData;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dynamicBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, dynamic.subarray(0, this.dynamicCount * FLOATS), gl.DYNAMIC_DRAW);
    }

    const faces = look.dots === 3 ? 3 : 1;
    for (let f = 0; f < faces; f++) {
      gl.uniform1f(u.face, faces === 3 ? f : -1);
      if (this.lodCount > 0) {
        gl.bindVertexArray(this.lodVao);
        gl.drawArrays(gl.POINTS, 0, this.lodCount);
      }
      if (this.dynamicCount > 0) {
        gl.bindVertexArray(this.dynamicVao);
        gl.drawArrays(gl.POINTS, 0, this.dynamicCount);
      }
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }
}
