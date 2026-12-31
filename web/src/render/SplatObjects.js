/**
 * SplatObjects — draws static model objects (voxel volumes made from .glb
 * files, see world/GlbVoxel.js) on top of the terrain.
 *
 * Each object owns a 3D texture of cells; the shader walks the volume per
 * screen pixel and draws the first occupied cell as a soft splat dot. The
 * object pass tests against the terrain depth (the terrain pass writes its
 * hit distance), so a hill in front of an object hides it. The avatar is
 * drawn after this pass and stays on top.
 */
import { AVATAR_VERTEX_SHADER } from './BoxelShaders.js';
import { OBJECT_FRAGMENT_SHADER } from './ObjectShaders.js';

const UNIFORM_NAMES = [
  'uRect', 'uInvViewProjection', 'uViewProjection', 'uEye', 'uResolution',
  'uPixelScale', 'uSpread', 'uMode', 'uFixedSize', 'uMinPoint', 'uMaxPoint',
  'uFalloff', 'uSoftness', 'uAvatar', 'uAvatarOrigin', 'uAvatarDims', 'uCellCm'
];

export class SplatObjects {
  constructor(gl) {
    this.gl = gl;
    this.program = this.#createProgram(AVATAR_VERTEX_SHADER, OBJECT_FRAGMENT_SHADER);
    this.uniforms = {};
    for (const name of UNIFORM_NAMES) this.uniforms[name] = gl.getUniformLocation(this.program, name);
    this.vao = gl.createVertexArray();
    this.entries = [];
  }

  #compile(type, source) {
    const gl = this.gl;
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(`Object shader compile failed: ${gl.getShaderInfoLog(shader)}`);
    }
    return shader;
  }

  #createProgram(vertexSource, fragmentSource) {
    const gl = this.gl;
    const program = gl.createProgram();
    gl.attachShader(program, this.#compile(gl.VERTEX_SHADER, vertexSource));
    gl.attachShader(program, this.#compile(gl.FRAGMENT_SHADER, fragmentSource));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Object program link failed: ${gl.getProgramInfoLog(program)}`);
    }
    return program;
  }

  /** Replace the drawn objects with these voxel volumes (static). */
  setVolumes(volumes = []) {
    const gl = this.gl;
    for (const entry of this.entries) gl.deleteTexture(entry.texture);
    this.entries = [];
    for (const volume of volumes) {
      if (!volume || !(volume.count > 0) || !(volume.nx > 0 && volume.ny > 0 && volume.nz > 0)) continue;
      const cellCm = Math.max(1, Math.round(volume.cellCm || 1));
      const bytes = volume.nx * volume.ny * volume.nz * 4;
      const data = volume.data.length === bytes ? volume.data : volume.data.subarray(0, bytes);
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_3D, texture);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, volume.nx, volume.ny, volume.nz, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      this.entries.push({ volume, texture, cellCm });
    }
  }

  /** Screen-space NDC rectangle around a volume, or null when off screen. */
  #rect(matrix, volume, cellCm) {
    const minX = volume.ox * 0.01, minY = volume.oy * 0.01, minZ = volume.oz * 0.01;
    const maxX = (volume.ox + volume.nx * cellCm) * 0.01;
    const maxY = (volume.oy + volume.ny * cellCm) * 0.01;
    const maxZ = (volume.oz + volume.nz * cellCm) * 0.01;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let c = 0; c < 8; c++) {
      const x = c & 1 ? maxX : minX;
      const y = c & 2 ? maxY : minY;
      const z = c & 4 ? maxZ : minZ;
      const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
      if (w <= 0.01) return null;
      const px = (matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) / w;
      const py = (matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) / w;
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
      if (py < y0) y0 = py;
      if (py > y1) y1 = py;
    }
    const margin = 0.04;
    x0 = Math.max(-1, x0 - margin);
    y0 = Math.max(-1, y0 - margin);
    x1 = Math.min(1, x1 + margin);
    y1 = Math.min(1, y1 + margin);
    if (x0 >= x1 || y0 >= y1) return null;
    return [x0, y0, x1, y1];
  }

  /** Draw every object. Call after the terrain, before the avatar. */
  draw(canvas, matrix, invMatrix, eye, pixelScale, screenScale, look) {
    if (this.entries.length === 0) return;
    const gl = this.gl;
    const u = this.uniforms;
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(u.uViewProjection, false, matrix);
    gl.uniformMatrix4fv(u.uInvViewProjection, false, invMatrix);
    gl.uniform3f(u.uEye, eye[0], eye[1], eye[2]);
    gl.uniform2f(u.uResolution, canvas.width, canvas.height);
    gl.uniform1f(u.uPixelScale, pixelScale);
    gl.uniform1f(u.uSpread, look.spread);
    gl.uniform1f(u.uMode, look.mode === 'fixed' ? 0 : 1);
    gl.uniform1f(u.uFixedSize, look.size * screenScale);
    gl.uniform1f(u.uMinPoint, look.minSize * screenScale);
    gl.uniform1f(u.uMaxPoint, look.maxSize * screenScale);
    gl.uniform1f(u.uFalloff, look.falloff === 'bell' ? 0 : look.falloff === 'fade' ? 1 : 2);
    gl.uniform1f(u.uSoftness, Math.max(0, Math.min(1, look.softness)));
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, look.blend === 'add' ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE4);
    gl.uniform1i(u.uAvatar, 4);
    for (const entry of this.entries) {
      const { volume, texture, cellCm } = entry;
      const rect = this.#rect(matrix, volume, cellCm);
      if (!rect) continue;
      gl.uniform4f(u.uRect, rect[0], rect[1], rect[2], rect[3]);
      gl.uniform3f(u.uAvatarOrigin, volume.ox, volume.oy, volume.oz);
      gl.uniform3f(u.uAvatarDims, volume.nx, volume.ny, volume.nz);
      gl.uniform1f(u.uCellCm, cellCm);
      gl.bindTexture(gl.TEXTURE_3D, texture);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.bindVertexArray(null);
  }
}
