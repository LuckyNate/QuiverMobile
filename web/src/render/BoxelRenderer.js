/**
 * BoxelRenderer — draws every boxel as one colored point (a splat) in WebGL2.
 *
 * A boxel is a 3D pixel: address, colour, brightness. It is not a mesh, so
 * the renderer draws points, not boxes: one 2 cm point per boxel, round and
 * soft-edged, sized by its distance so it reads as a cube-sized dot. The
 * whole island is one static draw call from one flat list; the moving avatar
 * is a second dynamic draw call. There are no mixels, no LOD and no per-box
 * objects.
 */
import { BOXEL_METRES } from '../base/constants.js';

const FLOATS = 7;
const SKY = [0.036, 0.058, 0.102];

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
  gl_PointSize = clamp(uPixelScale * uBoxel * 3.0 / dist, 4.0, uMaxPoint);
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
  if (dot(p, p) > 0.9) discard;
  vec3 lit = vColour * vBrightness;
  lit = mix(lit, uSky, vFog);
  outColor = vec4(lit, 1.0);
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

  /** Upload the whole static point list once. */
  setStaticParticles({ data, count }) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.staticBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    this.staticCount = count;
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
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);

    gl.useProgram(this.program);
    const u = this.uniforms;
    gl.uniformMatrix4fv(u.viewProjection, false, camera.viewProjection(viewport.aspect));
    gl.uniform1f(u.pixelScale, canvas.height / (2 * Math.tan(camera.fovY / 2)));
    gl.uniform1f(u.boxel, BOXEL_METRES);
    gl.uniform1f(u.maxPoint, 36 * viewport.pixelRatio);
    gl.uniform1f(u.fogNear, 11);
    gl.uniform1f(u.fogFar, 25);
    gl.uniform3f(u.sky, SKY[0], SKY[1], SKY[2]);

    if (this.staticCount > 0) {
      gl.bindVertexArray(this.staticVao);
      gl.drawArrays(gl.POINTS, 0, this.staticCount);
    }
    if (this.dynamicCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dynamicBuffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        this.dynamicData.subarray(0, this.dynamicCount * FLOATS),
        gl.DYNAMIC_DRAW
      );
      gl.bindVertexArray(this.dynamicVao);
      gl.drawArrays(gl.POINTS, 0, this.dynamicCount);
    }
    gl.bindVertexArray(null);
  }
}
