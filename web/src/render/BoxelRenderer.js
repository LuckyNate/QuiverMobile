/**
 * BoxelRenderer — draws every boxel as a colored point splat in WebGL2.
 *
 * A boxel is a 3D pixel: address, colour, brightness. It is not a mesh, so
 * the renderer draws points, not boxes. The whole island is one static list;
 * the moving avatar is a second dynamic list. The static list is split into
 * blocks; each frame only the blocks inside the camera view are drawn, far
 * to near. All look knobs live in SplatLook.js: dot size, falloff, softness,
 * blend, distance thinning, face dots and sort order.
 */
import { BOXEL_METRES } from '../base/constants.js';
import { splatLook } from './SplatLook.js';

const FLOATS = 7;
const SKY = [0.036, 0.058, 0.102];
const CULL_MARGIN = 0.06;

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

uniform mat4 uViewProjection;
uniform float uPixelScale;
uniform float uBoxel;
uniform float uFixedSize;
uniform float uMinPoint;
uniform float uMaxPoint;
uniform float uMode;      // 0 = fixed px, 1 = projected boxel size
uniform float uSpread;
uniform float uLodEnable;
uniform vec3 uLod;        // distance cuts for stride 2, 4, 8
uniform vec3 uEye;
uniform float uFace;      // -1 = single dot, 0/1/2 = x/y/z face dot
uniform float uFogNear;
uniform float uFogFar;

out vec3 vColour;
out float vBrightness;
out float vFog;

void main() {
  vec3 pos = aPosition;
  float shade = 1.0;
  if (uFace > -0.5) {
    // Three face dots per boxel: move this dot to a face centre, toward the eye.
    if (uFace < 0.5) {
      pos.x += (uEye.x > pos.x ? 0.5 : -0.5) * uBoxel;
      shade = 0.78;
    } else if (uFace < 1.5) {
      bool above = uEye.y > pos.y;
      pos.y += (above ? 0.5 : -0.5) * uBoxel;
      shade = above ? 1.0 : 0.62;
    } else {
      pos.z += (uEye.z > pos.z ? 0.5 : -0.5) * uBoxel;
      shade = 0.78;
    }
  }

  vec4 clip = uViewProjection * vec4(pos, 1.0);
  float dist = max(clip.w, 0.01);

  // Detail by distance: drop far boxel columns on a fixed grid.
  if (uLodEnable > 0.5) {
    float stride = 1.0;
    if (dist >= uLod.x) stride = 2.0;
    if (dist >= uLod.y) stride = 4.0;
    if (dist >= uLod.z) stride = 8.0;
    if (stride > 1.0) {
      vec2 cell = floor(aPosition.xz / uBoxel);
      if (mod(cell.x, stride) > 0.5 || mod(cell.y, stride) > 0.5) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        vColour = aColour;
        vBrightness = 0.0;
        vFog = 1.0;
        return;
      }
    }
  }

  gl_Position = clip;
  gl_PointSize = clamp(
    uMode < 0.5 ? uFixedSize : uPixelScale * uBoxel * uSpread / dist,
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
      lodEnable: gl.getUniformLocation(this.program, 'uLodEnable'),
      lod: gl.getUniformLocation(this.program, 'uLod'),
      eye: gl.getUniformLocation(this.program, 'uEye'),
      face: gl.getUniformLocation(this.program, 'uFace'),
      fogNear: gl.getUniformLocation(this.program, 'uFogNear'),
      fogFar: gl.getUniformLocation(this.program, 'uFogFar'),
      sky: gl.getUniformLocation(this.program, 'uSky'),
      falloff: gl.getUniformLocation(this.program, 'uFalloff'),
      softness: gl.getUniformLocation(this.program, 'uSoftness')
    };
    this.staticBuffer = gl.createBuffer();
    this.dynamicBuffer = gl.createBuffer();
    this.staticVao = this.#createVao(this.staticBuffer);
    this.dynamicVao = this.#createVao(this.dynamicBuffer);
    this.staticCount = 0;
    this.dynamicCount = 0;
    this.staticChunks = null;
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
    gl.bindVertexArray(null);
    return vao;
  }

  /** Upload the whole static point list once, with optional culling blocks. */
  setStaticParticles({ data, count, chunks = null }) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.staticBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    this.staticCount = count;
    this.staticChunks = chunks && chunks.length > 0 ? chunks : null;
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
      out[dst] = data[src];
      out[dst + 1] = data[src + 1];
      out[dst + 2] = data[src + 2];
      out[dst + 3] = data[src + 3];
      out[dst + 4] = data[src + 4];
      out[dst + 5] = data[src + 5];
      out[dst + 6] = data[src + 6];
    }
    return out;
  }

  /** Draw one frame for the camera and viewport. */
  render(camera, viewport) {
    const gl = this.gl;
    const canvas = viewport.canvas;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(SKY[0], SKY[1], SKY[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (this.staticCount === 0 && this.dynamicCount === 0) return;

    const look = splatLook;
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
    const matrix = camera.viewProjection(viewport.aspect);
    const eye = camera.eye || [0, 0, 0];
    const screenScale = viewport.pixelRatio * viewport.renderScale;
    const lod = look.lod || [];
    gl.uniformMatrix4fv(u.viewProjection, false, matrix);
    gl.uniform1f(u.pixelScale, canvas.height / (2 * Math.tan(camera.fovY / 2)));
    gl.uniform1f(u.boxel, BOXEL_METRES);
    gl.uniform1f(u.fixedSize, look.size * screenScale);
    gl.uniform1f(u.minPoint, look.minSize * screenScale);
    gl.uniform1f(u.maxPoint, look.maxSize * screenScale);
    gl.uniform1f(u.mode, look.mode === 'fixed' ? 0 : 1);
    gl.uniform1f(u.spread, look.spread);
    gl.uniform3f(u.lod, lod[0] ?? 1e9, lod[1] ?? 1e9, lod[2] ?? 1e9);
    gl.uniform3f(u.eye, eye[0], eye[1], eye[2]);
    gl.uniform1f(u.fogNear, 11);
    gl.uniform1f(u.fogFar, 25);
    gl.uniform3f(u.sky, SKY[0], SKY[1], SKY[2]);
    gl.uniform1f(u.falloff, FALLOFF_INDEX[look.falloff] ?? 0);
    gl.uniform1f(u.softness, Math.max(0, Math.min(1, look.softness)));

    if (this.dynamicCount > 0) {
      const dynamic = look.sort ? this.#sortedDynamic(eye) : this.dynamicData;
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dynamicBuffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        dynamic.subarray(0, this.dynamicCount * FLOATS),
        gl.DYNAMIC_DRAW
      );
    }

    let chunks = null;
    if (this.staticCount > 0 && this.staticChunks) {
      const planes = frustumPlanes(matrix);
      const margin = CULL_MARGIN;
      chunks = [];
      for (const chunk of this.staticChunks) {
        if (boxOutside(
          planes,
          chunk.minX - margin, chunk.minY - margin, chunk.minZ - margin,
          chunk.maxX + margin, chunk.maxY + margin, chunk.maxZ + margin
        )) continue;
        chunks.push(chunk);
      }
      if (look.sort) {
        const dist2 = chunk => {
          const cx = (chunk.minX + chunk.maxX) / 2 - eye[0];
          const cy = (chunk.minY + chunk.maxY) / 2 - eye[1];
          const cz = (chunk.minZ + chunk.maxZ) / 2 - eye[2];
          return cx * cx + cy * cy + cz * cz;
        };
        chunks.sort((a, b) => dist2(b) - dist2(a));
      }
    }

    const faces = look.dots === 3 ? 3 : 1;
    this.drawnStatic = 0;
    this.drawnBlocks = 0;
    for (let f = 0; f < faces; f++) {
      gl.uniform1f(u.face, faces === 3 ? f : -1);
      gl.uniform1f(u.lodEnable, 1);
      if (this.staticCount > 0) {
        gl.bindVertexArray(this.staticVao);
        if (this.staticChunks) {
          for (const chunk of chunks) {
            gl.drawArrays(gl.POINTS, chunk.first, chunk.count);
            if (f === 0) {
              this.drawnStatic += chunk.count;
              this.drawnBlocks++;
            }
          }
        } else {
          gl.drawArrays(gl.POINTS, 0, this.staticCount);
          if (f === 0) {
            this.drawnStatic = this.staticCount;
            this.drawnBlocks = 1;
          }
        }
      }
      gl.uniform1f(u.lodEnable, 0);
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
