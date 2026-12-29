/**
 * MixelRenderer — draws Mixels as solid-colour boxes in WebGL2.
 *
 * A Mixel is one box with its address, x, y, z extents and one PBR colour.
 * The renderer draws it as one box of that colour with simple light and sky
 * shading. There is no albedo texture and no triangle surface per Mixel.
 */
import { PLANCK_METRES } from '../core/constants.js';

const VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;

uniform mat4 uViewProjection;
uniform vec3 uOffset;
uniform vec3 uSize;

out vec3 vNormal;

void main() {
  vNormal = aNormal;
  gl_Position = uViewProjection * vec4(uOffset + aPosition * uSize, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec3 vNormal;

uniform vec3 uLightDirection;
uniform vec3 uColour;

out vec4 outColor;

void main() {
  vec3 normal = normalize(vNormal);
  float diffuse = max(dot(normal, uLightDirection), 0.0);
  float sky = 0.5 + 0.5 * normal.y;
  vec3 lit = uColour * (0.35 + 0.25 * sky + 0.60 * diffuse);
  outColor = vec4(lit, 1.0);
}`;

export class MixelRenderer {
  constructor(gl) {
    this.gl = gl;
    this.program = this.#createProgram(VERTEX_SHADER, FRAGMENT_SHADER);
    this.viewProjectionLocation = gl.getUniformLocation(this.program, 'uViewProjection');
    this.lightDirectionLocation = gl.getUniformLocation(this.program, 'uLightDirection');
    this.offsetLocation = gl.getUniformLocation(this.program, 'uOffset');
    this.sizeLocation = gl.getUniformLocation(this.program, 'uSize');
    this.colourLocation = gl.getUniformLocation(this.program, 'uColour');
    this.vao = gl.createVertexArray();
    this.cubeBuffer = gl.createBuffer();
    this.terrainTiles = new Map();
    this.dynamicEntries = [];
    this.#setupGeometry();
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

  #setupGeometry() {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cubeBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, MixelRenderer.#cubeGeometry(), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 6 * 4, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 6 * 4, 3 * 4);
    gl.bindVertexArray(null);
  }

  #createEntry(mixel) {
    return {
      offset: [mixel.minX * PLANCK_METRES, mixel.minY * PLANCK_METRES, mixel.minZ * PLANCK_METRES],
      size: [mixel.width * PLANCK_METRES, mixel.height * PLANCK_METRES, mixel.length * PLANCK_METRES],
      colour: [
        ((mixel.colour >> 16) & 0xff) / 255,
        ((mixel.colour >> 8) & 0xff) / 255,
        (mixel.colour & 0xff) / 255
      ]
    };
  }

  /** Replace the draw entries of one terrain tile; other tiles stay uploaded. */
  setTerrainTile(key, mixels) {
    if (mixels.length === 0) {
      this.terrainTiles.delete(key);
      return;
    }
    const entries = [];
    for (const mixel of mixels) entries.push(this.#createEntry(mixel));
    this.terrainTiles.set(key, entries);
  }

  /** Drop the draw entries of an unloaded terrain tile. */
  removeTerrainTile(key) {
    this.terrainTiles.delete(key);
  }

  /** Drop every terrain tile entry. */
  clearTerrainTiles() {
    this.terrainTiles.clear();
  }

  /** Upload every terrain Mixel to draw as a single group. */
  setMixels(mixels) {
    this.clearTerrainTiles();
    if (mixels.length === 0) return;
    const entries = [];
    for (const mixel of mixels) entries.push(this.#createEntry(mixel));
    this.terrainTiles.set('*', entries);
  }

  /** Upload every moving actor Mixel to draw. */
  setDynamicMixels(mixels) {
    this.dynamicEntries.length = 0;
    for (const mixel of mixels) this.dynamicEntries.push(this.#createEntry(mixel));
  }

  #drawEntries(entries) {
    const gl = this.gl;
    for (const entry of entries) {
      gl.uniform3fv(this.offsetLocation, entry.offset);
      gl.uniform3fv(this.sizeLocation, entry.size);
      gl.uniform3fv(this.colourLocation, entry.colour);
      gl.drawArrays(gl.TRIANGLES, 0, 36);
    }
  }

  /** Draw one frame for the camera and viewport. */
  render(camera, viewport) {
    const gl = this.gl;
    gl.clearColor(0.028, 0.042, 0.078, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (this.terrainTiles.size === 0 && this.dynamicEntries.length === 0) return;

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.uniformMatrix4fv(this.viewProjectionLocation, false, camera.viewProjection(viewport.aspect));
    gl.uniform3f(this.lightDirectionLocation, 0.46, 0.81, 0.36);
    for (const entries of this.terrainTiles.values()) this.#drawEntries(entries);
    this.#drawEntries(this.dynamicEntries);
    gl.bindVertexArray(null);
  }

  /** 36 vertices of a unit cube from (0,0,0) to (1,1,1), with outward normals. */
  static #cubeGeometry() {
    const faces = [
      { normal: [1, 0, 0], corners: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
      { normal: [-1, 0, 0], corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
      { normal: [0, 1, 0], corners: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },
      { normal: [0, -1, 0], corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
      { normal: [0, 0, 1], corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
      { normal: [0, 0, -1], corners: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] }
    ];
    const data = new Float32Array(36 * 6);
    let offset = 0;
    const push = (corner, normal) => {
      data[offset++] = corner[0];
      data[offset++] = corner[1];
      data[offset++] = corner[2];
      data[offset++] = normal[0];
      data[offset++] = normal[1];
      data[offset++] = normal[2];
    };
    for (const face of faces) {
      const [a, b, c, d] = face.corners;
      push(a, face.normal);
      push(b, face.normal);
      push(c, face.normal);
      push(a, face.normal);
      push(c, face.normal);
      push(d, face.normal);
    }
    return data;
  }
}
