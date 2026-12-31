/**
 * BoxelRenderer — draws boxels as colored point splats in WebGL2.
 *
 * A boxel is a 3D pixel: address, colour, brightness. It is not a mesh, so
 * the renderer draws points, not boxes. The terrain comes from the xy
 * quadtree (IslandLod): each frame the renderer walks the tree from the root
 * and stops when a node is small enough on screen, emitting one averaged
 * splat for that node (a leaf column emits its top and side boxels). While a
 * level is drawn, the next finer level is queued and built in the background.
 * The moving avatar is a second dynamic splat list.
 *
 * All look knobs live in SplatLook.js.
 */
import { BOXEL_METRES } from '../base/constants.js';
import { splatLook } from './SplatLook.js';

const FLOATS = 8;
const SKY = [0.036, 0.058, 0.102];
const GROUND_DEPTH = 4;
const EARTH_R = 0x5b / 255;
const EARTH_G = 0x46 / 255;
const EARTH_B = 0x36 / 255;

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

void main() {
  // aSize is the splat footprint in boxels: a leaf column is 1, an averaged
  // quadtree node is its width in columns.
  float cellSize = uBoxel * max(aSize, 1.0);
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
  gl_PointSize = clamp(
    uMode < 0.5 ? uFixedSize : uPixelScale * cellSize * uSpread / dist,
    uMinPoint,
    uMaxPoint
  );
  vColour = aColour;
  vBrightness = aBrightness * shade;
  vFog = clamp((dist - uFogNear) / (uFogFar - uFogNear), 0.0, 0.7);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec3 vColour;
in float vBrightness;
in float vFog;

uniform vec3 uSky;
uniform float uFalloff;   // 0 = bell, 1 = fade, 2 = flat
uniform float uSoftness;  // 0 = hard edge, 1 = full falloff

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
  vec3 lit = vColour * vBrightness;
  lit = mix(lit, uSky, vFog);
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
      sky: gl.getUniformLocation(this.program, 'uSky'),
      falloff: gl.getUniformLocation(this.program, 'uFalloff'),
      softness: gl.getUniformLocation(this.program, 'uSoftness')
    };
    this.lodBuffer = gl.createBuffer();
    this.dynamicBuffer = gl.createBuffer();
    this.lodVao = this.#createVao(this.lodBuffer);
    this.dynamicVao = this.#createVao(this.dynamicBuffer);
    this.lodSource = null;
    this.lodData = new Float32Array(FLOATS * 65536);
    this.lodCount = 0;
    this.dynamicCount = 0;
    this.drawnStatic = 0;
    this.drawnBlocks = 0;
    this.dynamicData = new Float32Array(FLOATS * 8192);
    this.dynamicSorted = new Float32Array(FLOATS * 8192);
    this.sortOrder = new Int32Array(0);
    this.sortKeys = new Float32Array(0);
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
    gl.bindVertexArray(null);
    return vao;
  }

  /** Give the renderer the xy quadtree of averaged terrain splats. */
  setLodSource(source) {
    this.lodSource = source;
  }

  /** Replace the moving boxel list (avatar), in world cell coordinates. */
  setDynamicBoxels(boxels) {
    const count = boxels.length;
    if (this.dynamicData.length < count * FLOATS) {
      this.dynamicData = new Float32Array(Math.max(count * FLOATS, this.dynamicData.length * 2));
    }
    const data = this.dynamicData;
    for (let i = 0; i < count; i++) {
      const boxel = boxels[i];
      const at = i * FLOATS;
      data[at] = (boxel.x + 0.5) * BOXEL_METRES;
      data[at + 1] = (boxel.y + 0.5) * BOXEL_METRES;
      data[at + 2] = (boxel.z + 0.5) * BOXEL_METRES;
      data[at + 3] = ((boxel.colour >> 16) & 255) / 255;
      data[at + 4] = ((boxel.colour >> 8) & 255) / 255;
      data[at + 5] = (boxel.colour & 255) / 255;
      data[at + 6] = boxel.brightness;
      data[at + 7] = 1;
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

  /** Walk the quadtree and pick the nodes whose screen size fits targetPx. */
  #collectNodes(source, planes, eye, pixelScale, targetPx) {
    const selected = [];
    const stack = [source.root];
    while (stack.length > 0) {
      const node = stack.pop();
      if (node.count === 0) continue;
      const xMin = node.x0 * BOXEL_METRES;
      const xMax = (node.x0 + node.size) * BOXEL_METRES;
      const zMin = node.z0 * BOXEL_METRES;
      const zMax = (node.z0 + node.size) * BOXEL_METRES;
      const yMin = (node.minTop - GROUND_DEPTH) * BOXEL_METRES;
      const yMax = node.maxTop * BOXEL_METRES;
      if (boxOutside(planes, xMin, yMin, zMin, xMax, yMax, zMax)) continue;

      if (node.level > 0) {
        const half = (xMax - xMin) * 0.5;
        const dx = (xMin + xMax) * 0.5 - eye[0];
        const dy = (node.top - 0.5) * BOXEL_METRES - eye[1];
        const dz = (zMin + zMax) * 0.5 - eye[2];
        const dist = Math.max(0.2, Math.hypot(dx, dy, dz) - half * 0.75);
        const projected = pixelScale * node.size * BOXEL_METRES / dist;
        if (projected > targetPx && node.children) {
          for (const child of node.children) stack.push(child);
          continue;
        }
        // Preload the next level finer while this level is still drawn.
        if (projected > targetPx * 0.5) source.requestChildren(node);
      }
      selected.push(node);
    }
    const dist2 = node => {
      const cx = (node.x0 + node.size * 0.5) * BOXEL_METRES - eye[0];
      const cy = (node.top - 0.5) * BOXEL_METRES - eye[1];
      const cz = (node.z0 + node.size * 0.5) * BOXEL_METRES - eye[2];
      return cx * cx + cy * cy + cz * cz;
    };
    const keys = new Map();
    for (const node of selected) keys.set(node, dist2(node));
    selected.sort((a, b) => keys.get(b) - keys.get(a));
    return selected;
  }

  /** Write one splat (8 floats) into the lod draw buffer. */
  #pushSplat(x, y, z, r, g, b, brightness, size) {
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
    this.lodCount++;
  }

  /** Emit a leaf column: its top surface splat plus exposed side boxels. */
  #emitLeaf(source, node) {
    const ix = node.x0;
    const iz = node.z0;
    const top = source.heightAt(ix, iz);
    if (top <= 0) return;
    const idx = iz * source.cells + ix;
    const x = (ix + 0.5) * BOXEL_METRES;
    const z = (iz + 0.5) * BOXEL_METRES;
    this.#pushSplat(
      x, (top - 0.5) * BOXEL_METRES, z,
      source.colourR[idx] / 255,
      source.colourG[idx] / 255,
      source.colourB[idx] / 255,
      source.brightness[idx] / 255,
      1
    );
    const neighbours = [
      source.heightAt(ix - 1, iz),
      source.heightAt(ix + 1, iz),
      source.heightAt(ix, iz - 1),
      source.heightAt(ix, iz + 1)
    ];
    for (const neighbour of neighbours) {
      const from = Math.max(top - GROUND_DEPTH, neighbour);
      for (let y = from; y <= top - 2; y++) {
        this.#pushSplat(x, (y + 0.5) * BOXEL_METRES, z, EARTH_R, EARTH_G, EARTH_B, 1, 1);
      }
    }
  }

  /** Build this frame's static splat list from the selected quadtree nodes. */
  #buildLodSplats(source, nodes) {
    this.lodCount = 0;
    for (const node of nodes) {
      if (node.level === 0) {
        this.#emitLeaf(source, node);
      } else {
        const x = (node.x0 + node.size * 0.5) * BOXEL_METRES;
        const z = (node.z0 + node.size * 0.5) * BOXEL_METRES;
        this.#pushSplat(x, (node.top - 0.5) * BOXEL_METRES, z, node.r, node.g, node.b, node.bright, node.size);
      }
    }
  }

  /** Draw one frame for the camera and viewport. */
  render(camera, viewport) {
    const gl = this.gl;
    const canvas = viewport.canvas;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(SKY[0], SKY[1], SKY[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const source = this.lodSource;
    if (!source && this.dynamicCount === 0) return;

    const look = splatLook;
    // Background preload: build queued next-level nodes while this frame draws.
    if (source) source.pump(2);

    const matrix = camera.viewProjection(viewport.aspect);
    const eye = camera.eye || [0, 0, 0];
    const screenScale = viewport.pixelRatio * viewport.renderScale;
    const pixelScale = canvas.height / (2 * Math.tan(camera.fovY / 2));

    this.drawnStatic = 0;
    this.drawnBlocks = 0;
    if (source) {
      const planes = frustumPlanes(matrix);
      const targetPx = Math.max(1, look.lodSize) * screenScale;
      const nodes = this.#collectNodes(source, planes, eye, pixelScale, targetPx);
      this.#buildLodSplats(source, nodes);
      this.drawnStatic = this.lodCount;
      this.drawnBlocks = nodes.length;
    } else {
      this.lodCount = 0;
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
    gl.uniform1f(u.fogNear, 11);
    gl.uniform1f(u.fogFar, 25);
    gl.uniform3f(u.sky, SKY[0], SKY[1], SKY[2]);
    gl.uniform1f(u.falloff, FALLOFF_INDEX[look.falloff] ?? 0);
    gl.uniform1f(u.softness, Math.max(0, Math.min(1, look.softness)));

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
