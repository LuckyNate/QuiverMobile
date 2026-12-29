/**
 * VoxelRenderer — draws Mixels as textured boxes in WebGL2.
 *
 * A Mixel is one box with its material colour and a 3D texture of the
 * underlying Boxel brightness, one texel per underlying cell. The fragment
 * shader samples that brightness for the Planck it draws and adds the
 * boxel face look: one tile per boxel face, with a groove on each tile
 * border and a soft sheen. The texture scales to the boxel faces, so a
 * large Mixel reads as a field of 3D pixels.
 */
import { PLANCK_METRES } from '../core/constants.js';

const VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;

uniform mat4 uViewProjection;
uniform vec3 uOffset;
uniform vec3 uSize;

out vec3 vLocal;
out vec3 vNormal;

void main() {
  vLocal = aPosition * uSize;
  vNormal = aNormal;
  gl_Position = uViewProjection * vec4(uOffset + vLocal, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp sampler3D;

in vec3 vLocal;
in vec3 vNormal;

uniform vec3 uLightDirection;
uniform vec3 uColour;
uniform vec3 uSizePlancks;
uniform float uCellSize;
uniform sampler3D uBrightness;

out vec4 outColor;

const float PLANCK_METRES = ${PLANCK_METRES};

void main() {
  vec3 normal = normalize(vNormal);
  vec3 absNormal = abs(normal);

  // Integer Planck inside the Mixel, clamped to the prism on the far faces.
  vec3 planck = clamp(floor(vLocal / PLANCK_METRES), vec3(0.0), uSizePlancks - 1.0);

  // Brightness of the underlying Boxel that fills this Planck.
  ivec3 cellDims = textureSize(uBrightness, 0);
  ivec3 cell = ivec3(clamp(floor(planck / uCellSize), vec3(0.0), vec3(cellDims - ivec3(1))));
  float brightness = texelFetch(uBrightness, cell, 0).r;

  // Coordinates of this fragment on its boxel face, in Plancks.
  vec2 faceMetres;
  if (absNormal.x >= absNormal.y && absNormal.x >= absNormal.z) faceMetres = vLocal.zy;
  else if (absNormal.y >= absNormal.z) faceMetres = vLocal.xz;
  else faceMetres = vLocal.xy;
  vec2 uv = fract(faceMetres / (PLANCK_METRES * uCellSize));

  // Boxel face look: a groove at the boxel border and a soft sheen.
  float border = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  float groove = smoothstep(0.0, 0.14, border);
  float sheen = 0.94 + 0.06 * (0.5 * (uv.x + 1.0 - uv.y));
  float faceShade = mix(0.76, 1.0, groove) * sheen;

  float diffuse = max(dot(normal, uLightDirection), 0.0);
  float sky = 0.5 + 0.5 * normal.y;
  vec3 pixel = uColour * brightness * faceShade;
  vec3 lit = pixel * (0.30 + 0.24 * sky + 0.64 * diffuse);
  outColor = vec4(lit, 1.0);
}`;

export class VoxelRenderer {
  constructor(gl) {
    this.gl = gl;
    this.program = this.#createProgram(VERTEX_SHADER, FRAGMENT_SHADER);
    this.viewProjectionLocation = gl.getUniformLocation(this.program, 'uViewProjection');
    this.lightDirectionLocation = gl.getUniformLocation(this.program, 'uLightDirection');
    this.offsetLocation = gl.getUniformLocation(this.program, 'uOffset');
    this.sizeLocation = gl.getUniformLocation(this.program, 'uSize');
    this.sizePlancksLocation = gl.getUniformLocation(this.program, 'uSizePlancks');
    this.cellSizeLocation = gl.getUniformLocation(this.program, 'uCellSize');
    this.colourLocation = gl.getUniformLocation(this.program, 'uColour');
    this.brightnessLocation = gl.getUniformLocation(this.program, 'uBrightness');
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
    gl.bufferData(gl.ARRAY_BUFFER, VoxelRenderer.#cubeGeometry(), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 6 * 4, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 6 * 4, 3 * 4);
    gl.bindVertexArray(null);
  }

  #createEntry(mixel) {
    const gl = this.gl;
    const texture = gl.createTexture();
    const grid = mixel.texture;
    gl.bindTexture(gl.TEXTURE_3D, texture);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, grid.width, grid.height, grid.length, 0, gl.RED, gl.UNSIGNED_BYTE, grid.brightness);
    gl.bindTexture(gl.TEXTURE_3D, null);
    return {
      offset: [mixel.minX * PLANCK_METRES, mixel.minY * PLANCK_METRES, mixel.minZ * PLANCK_METRES],
      size: [mixel.width * PLANCK_METRES, mixel.height * PLANCK_METRES, mixel.length * PLANCK_METRES],
      sizePlancks: [mixel.width, mixel.height, mixel.length],
      cellSize: grid.cellSize,
      colour: [
        ((mixel.colour >> 16) & 0xff) / 255,
        ((mixel.colour >> 8) & 0xff) / 255,
        (mixel.colour & 0xff) / 255
      ],
      texture
    };
  }

  #replaceEntries(target, mixels) {
    const gl = this.gl;
    for (const entry of target) gl.deleteTexture(entry.texture);
    target.length = 0;
    for (const mixel of mixels) target.push(this.#createEntry(mixel));
  }

  /** Replace the draw entries of one terrain tile; other tiles stay uploaded. */
  setTerrainTile(key, mixels) {
    const gl = this.gl;
    const previous = this.terrainTiles.get(key);
    if (previous) for (const entry of previous) gl.deleteTexture(entry.texture);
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
    const previous = this.terrainTiles.get(key);
    if (!previous) return;
    for (const entry of previous) this.gl.deleteTexture(entry.texture);
    this.terrainTiles.delete(key);
  }

  /** Drop every terrain tile entry. */
  clearTerrainTiles() {
    for (const key of [...this.terrainTiles.keys()]) this.removeTerrainTile(key);
  }

  /** Upload one texture for every terrain Mixel to draw as a single group. */
  setMixels(mixels) {
    this.clearTerrainTiles();
    if (mixels.length === 0) return;
    const entries = [];
    for (const mixel of mixels) entries.push(this.#createEntry(mixel));
    this.terrainTiles.set('*', entries);
  }

  /** Upload one texture for every moving actor Mixel to draw. */
  setDynamicMixels(mixels) {
    this.#replaceEntries(this.dynamicEntries, mixels);
  }

  #drawEntries(entries) {
    const gl = this.gl;
    for (const entry of entries) {
      gl.uniform3fv(this.offsetLocation, entry.offset);
      gl.uniform3fv(this.sizeLocation, entry.size);
      gl.uniform3fv(this.sizePlancksLocation, entry.sizePlancks);
      gl.uniform1f(this.cellSizeLocation, entry.cellSize);
      gl.uniform3fv(this.colourLocation, entry.colour);
      gl.bindTexture(gl.TEXTURE_3D, entry.texture);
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
    gl.uniform1i(this.brightnessLocation, 0);
    gl.activeTexture(gl.TEXTURE0);
    for (const entries of this.terrainTiles.values()) this.#drawEntries(entries);
    this.#drawEntries(this.dynamicEntries);
    gl.bindTexture(gl.TEXTURE_3D, null);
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
