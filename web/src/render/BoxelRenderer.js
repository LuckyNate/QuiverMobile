/**
 * BoxelRenderer — draws every boxel as one colored point (a splat) in WebGL2.
 *
 * A boxel is a 3D pixel: address, colour, brightness. It is not a mesh, so
 * the renderer draws points, not boxes: one 2 cm point per boxel, round and
 * soft-edged, sized by its distance so it reads as a cube-sized dot. The
 * The whole island is one static draw call from one flat list; the moving
 * avatar is a second dynamic draw call. The static list is split into blocks;
 * each frame only the blocks inside the camera view are drawn. There are no
 * mixels, no LOD and no per-box objects.
 */
import { BOXEL_METRES } from '../base/constants.js';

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
uniform float uMaxPoint;
uniform float uFogNear;
uniform float uFogFar;

out vec3 vColour;
out float vBrightness;
out float vFog;

void main() {
  vec4 clip = uViewProjection * vec4(aPosition, 1.0);
  gl_Position = clip;
  float dist = max(clip.w, 0.01);
  gl_PointSize = clamp(uPixelScale * uBoxel * 3.0 / dist, 3.0, uMaxPoint);
  vColour = aColour;
  vBrightness = aBrightness;
  vFog = clamp((dist - uFogNear) / (uFogFar - uFogNear), 0.0, 0.7);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec3 vColour;
in float vBrightness;
in float vFog;

uniform vec3 uSky;

out vec4 outColor;

void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  vec3 lit = vColour * vBrightness;
  lit = mix(lit, uSky, vFog);
  // Spherical probability cloud: dense centre, smooth fade to zero at the rim.
  float edge = 0.01831564;
  float density = clamp((exp(-4.0 * r2) - edge) / (1.0 - edge), 0.0, 1.0);
  outColor = vec4(lit, density);
}`;

export class BoxelRenderer {
  constructor(gl) {
    this.gl = gl;
    this.program = this.#createProgram(VERTEX_SHADER, FRAGMENT_SHADER);
    this.uniforms = {
      viewProjection: gl.getUniformLocation(this.program, 'uViewProjection'),
      pixelScale: gl.getUniformLocation(this.program, 'uPixelScale'),
      boxel: gl.getUniformLocation(this.program, 'uBoxel'),
      maxPoint: gl.getUniformLocation(this.program, 'uMaxPoint'),
      fogNear: gl.getUniformLocation(this.program, 'uFogNear'),
      fogFar: gl.getUniformLocation(this.program, 'uFogFar'),
      sky: gl.getUniformLocation(this.program, 'uSky')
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

  /** Draw one frame for the camera and viewport. */
  render(camera, viewport) {
    const gl = this.gl;
    const canvas = viewport.canvas;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(SKY[0], SKY[1], SKY[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (this.staticCount === 0 && this.dynamicCount === 0) return;

    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    // Soft splats blend with what is behind them. They do not write depth, so
    // one soft rim never cuts hard into a neighbour behind it.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);

    gl.useProgram(this.program);
    const u = this.uniforms;
    const matrix = camera.viewProjection(viewport.aspect);
    gl.uniformMatrix4fv(u.viewProjection, false, matrix);
    gl.uniform1f(u.pixelScale, canvas.height / (2 * Math.tan(camera.fovY / 2)));
    gl.uniform1f(u.boxel, BOXEL_METRES);
    // Point sizes are in buffer pixels; keep the on-screen cap at 36 px.
    gl.uniform1f(u.maxPoint, 36 * viewport.pixelRatio * viewport.renderScale);
    gl.uniform1f(u.fogNear, 11);
    gl.uniform1f(u.fogFar, 25);
    gl.uniform3f(u.sky, SKY[0], SKY[1], SKY[2]);

    if (this.dynamicCount > 0) {
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dynamicBuffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        this.dynamicData.subarray(0, this.dynamicCount * FLOATS),
        gl.DYNAMIC_DRAW
      );
    }

    this.drawnStatic = 0;
    this.drawnBlocks = 0;
    if (this.staticCount > 0) {
      gl.bindVertexArray(this.staticVao);
      if (this.staticChunks) {
        const planes = frustumPlanes(matrix);
        const margin = CULL_MARGIN;
        for (const chunk of this.staticChunks) {
          if (boxOutside(
            planes,
            chunk.minX - margin, chunk.minY - margin, chunk.minZ - margin,
            chunk.maxX + margin, chunk.maxY + margin, chunk.maxZ + margin
          )) continue;
          gl.drawArrays(gl.POINTS, chunk.first, chunk.count);
          this.drawnStatic += chunk.count;
          this.drawnBlocks++;
        }
      } else {
        gl.drawArrays(gl.POINTS, 0, this.staticCount);
        this.drawnStatic = this.staticCount;
        this.drawnBlocks = 1;
      }
    }
    if (this.dynamicCount > 0) {
      gl.bindVertexArray(this.dynamicVao);
      gl.drawArrays(gl.POINTS, 0, this.dynamicCount);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }
}
