/**
 * MixelRenderer — draws Mixels as solid-colour boxes in WebGL2.
 *
 * A Mixel is one box with its address, x, y, z extents and one PBR colour.
 * The renderer draws it as one box of that colour with simple light and sky
 * shading. There is no albedo texture and no triangle surface per Mixel.
 *
 * Every Mixel is one instance: its offset, size and colour live in an
 * instance buffer, and the whole terrain is one instanced draw call. The
 * moving actors are a second instanced draw call.
 */
import { PLANCK_METRES } from '../core/constants.js';

const VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aOffset;
layout(location = 3) in vec3 aSize;
layout(location = 4) in vec3 aColour;

uniform mat4 uViewProjection;

out vec3 vNormal;
out vec3 vColour;

void main() {
  vNormal = aNormal;
  vColour = aColour;
  gl_Position = uViewProjection * vec4(aOffset + aPosition * aSize, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec3 vNormal;
in vec3 vColour;

uniform vec3 uLightDirection;

out vec4 outColor;

void main() {
  vec3 normal = normalize(vNormal);
  float diffuse = max(dot(normal, uLightDirection), 0.0);
  float sky = 0.5 + 0.5 * normal.y;
  vec3 lit = vColour * (0.35 + 0.25 * sky + 0.60 * diffuse);
  outColor = vec4(lit, 1.0);
}`;

/** Floats per Mixel instance: offset xyz, size xyz, colour rgb. */
const INSTANCE_FLOATS = 9;

export class MixelRenderer {
  constructor(gl) {
    this.gl = gl;
    this.program = this.#createProgram(VERTEX_SHADER, FRAGMENT_SHADER);
    this.viewProjectionLocation = gl.getUniformLocation(this.program, 'uViewProjection');
    this.lightDirectionLocation = gl.getUniformLocation(this.program, 'uLightDirection');
    this.terrainTiles = new Map();
    this.terrainDirty = true;
    this.terrainData = new Float32Array(0);
    this.terrainCount = 0;
    this.dynamicData = new Float32Array(0);
    this.dynamicCount = 0;
    this.cubeBuffer = gl.createBuffer();
    this.indexBuffer = gl.createBuffer();
    this.terrainInstanceBuffer = gl.createBuffer();
    this.dynamicInstanceBuffer = gl.createBuffer();
    this.#uploadCubeGeometry();
    this.terrainVao = this.#createVao(this.terrainInstanceBuffer);
    this.dynamicVao = this.#createVao(this.dynamicInstanceBuffer);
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

  #createVao(instanceBuffer) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cubeBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 6 * 4, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 6 * 4, 3 * 4);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
    const stride = INSTANCE_FLOATS * 4;
    for (let attribute = 0; attribute < 3; attribute++) {
      const location = 2 + attribute;
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 3, gl.FLOAT, false, stride, attribute * 3 * 4);
      gl.vertexAttribDivisor(location, 1);
    }
    gl.bindVertexArray(null);
    return vao;
  }

  #uploadCubeGeometry() {
    const gl = this.gl;
    const { vertices, indices } = MixelRenderer.#cubeGeometry();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cubeBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  }

  /** Write one Mixel into an instance array at float index `at`. */
  static #writeInstance(data, at, mixel) {
    data[at] = mixel.minX * PLANCK_METRES;
    data[at + 1] = mixel.minY * PLANCK_METRES;
    data[at + 2] = mixel.minZ * PLANCK_METRES;
    data[at + 3] = mixel.width * PLANCK_METRES;
    data[at + 4] = mixel.height * PLANCK_METRES;
    data[at + 5] = mixel.length * PLANCK_METRES;
    data[at + 6] = ((mixel.colour >> 16) & 0xff) / 255;
    data[at + 7] = ((mixel.colour >> 8) & 0xff) / 255;
    data[at + 8] = (mixel.colour & 0xff) / 255;
  }

  static #instanceArray(mixels) {
    const data = new Float32Array(mixels.length * INSTANCE_FLOATS);
    for (let i = 0; i < mixels.length; i++) {
      MixelRenderer.#writeInstance(data, i * INSTANCE_FLOATS, mixels[i]);
    }
    return data;
  }

  /** Replace the draw entries of one terrain tile; other tiles stay uploaded. */
  setTerrainTile(key, mixels) {
    if (mixels.length === 0) {
      this.terrainTiles.delete(key);
      this.terrainDirty = true;
      return;
    }
    this.terrainTiles.set(key, MixelRenderer.#instanceArray(mixels));
    this.terrainDirty = true;
  }

  /** Drop the draw entries of an unloaded terrain tile. */
  removeTerrainTile(key) {
    if (this.terrainTiles.delete(key)) this.terrainDirty = true;
  }

  /** Drop every terrain tile entry. */
  clearTerrainTiles() {
    this.terrainTiles.clear();
    this.terrainDirty = true;
  }

  /** Upload every terrain Mixel to draw as a single group. */
  setMixels(mixels) {
    this.clearTerrainTiles();
    if (mixels.length === 0) return;
    this.terrainTiles.set('*', MixelRenderer.#instanceArray(mixels));
  }

  /** Upload every moving actor Mixel to draw. */
  setDynamicMixels(mixels) {
    if (mixels.length === 0) {
      this.dynamicCount = 0;
      return;
    }
    if (this.dynamicData.length < mixels.length * INSTANCE_FLOATS) {
      this.dynamicData = new Float32Array(mixels.length * INSTANCE_FLOATS);
    }
    const data = this.dynamicData;
    for (let i = 0; i < mixels.length; i++) {
      MixelRenderer.#writeInstance(data, i * INSTANCE_FLOATS, mixels[i]);
    }
    this.dynamicCount = mixels.length;
  }

  /** Combine every terrain tile into one instance array and upload it. */
  #uploadTerrain() {
    this.terrainDirty = false;
    const gl = this.gl;
    let total = 0;
    for (const data of this.terrainTiles.values()) total += data.length;
    if (this.terrainData.length < total) this.terrainData = new Float32Array(total);
    const target = this.terrainData;
    let at = 0;
    for (const data of this.terrainTiles.values()) {
      target.set(data, at);
      at += data.length;
    }
    this.terrainCount = total / INSTANCE_FLOATS;
    if (this.terrainCount === 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.terrainInstanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, target.subarray(0, total), gl.DYNAMIC_DRAW);
  }

  /** Draw one frame for the camera and viewport. */
  render(camera, viewport) {
    const gl = this.gl;
    gl.clearColor(0.028, 0.042, 0.078, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (this.terrainDirty) this.#uploadTerrain();
    if (this.terrainCount === 0 && this.dynamicCount === 0) return;

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.viewProjectionLocation, false, camera.viewProjection(viewport.aspect));
    gl.uniform3f(this.lightDirectionLocation, 0.46, 0.81, 0.36);

    if (this.terrainCount > 0) {
      gl.bindVertexArray(this.terrainVao);
      gl.drawElementsInstanced(gl.TRIANGLES, 36, gl.UNSIGNED_SHORT, 0, this.terrainCount);
    }
    if (this.dynamicCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dynamicInstanceBuffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        this.dynamicData.subarray(0, this.dynamicCount * INSTANCE_FLOATS),
        gl.DYNAMIC_DRAW
      );
      gl.bindVertexArray(this.dynamicVao);
      gl.drawElementsInstanced(gl.TRIANGLES, 36, gl.UNSIGNED_SHORT, 0, this.dynamicCount);
    }
    gl.bindVertexArray(null);
  }

  /** 24 vertices and 36 indices of a unit cube from (0,0,0) to (1,1,1). */
  static #cubeGeometry() {
    const faces = [
      { normal: [1, 0, 0], corners: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
      { normal: [-1, 0, 0], corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
      { normal: [0, 1, 0], corners: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },
      { normal: [0, -1, 0], corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
      { normal: [0, 0, 1], corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
      { normal: [0, 0, -1], corners: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] }
    ];
    const vertices = new Float32Array(24 * 6);
    const indices = new Uint16Array(36);
    let v = 0;
    let i = 0;
    for (let face = 0; face < faces.length; face++) {
      const { normal, corners } = faces[face];
      const base = face * 4;
      for (const corner of corners) {
        vertices[v++] = corner[0];
        vertices[v++] = corner[1];
        vertices[v++] = corner[2];
        vertices[v++] = normal[0];
        vertices[v++] = normal[1];
        vertices[v++] = normal[2];
      }
      indices[i++] = base;
      indices[i++] = base + 1;
      indices[i++] = base + 2;
      indices[i++] = base;
      indices[i++] = base + 2;
      indices[i++] = base + 3;
    }
    return { vertices, indices };
  }
}
