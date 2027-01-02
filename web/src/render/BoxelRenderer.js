/**
 * BoxelRenderer — draws the whole splat field in pixel shaders.
 *
 * A boxel is a 3D pixel: address, colour, brightness. It is not a mesh, so
 * the look is a soft splat (a small cloud dot), never a triangle.
 *
 * Terrain is one full-screen triangle. The pixel shader casts a ray for
 * each pixel and computes the same splat field the point renderer used to
 * build on the CPU:
 *
 *  - Terrain: the ray marches over the heightfield. Inside the 25 live
 *    streamed chunks (5 x 5 window) the heights and colours come from the chunk atlas
 *    textures (exact cells, with mip levels for the splat size averages).
 *    Outside them a coarse far height and colour texture guides the march.
 *    Near the avatar the live detail is drawn; by distance from the avatar
 *    it fades into the blurred far grid, well inside the drawing window.
 *    At the hit the shader picks the quadtree splat size (lodSize, farBlur),
 *    draws the bell dot, and applies the blur radiating from the avatar and
 *    the aerial haze. No CPU splat list, no sorting, no point sprites.
 *
 *  - Avatar: the posed body is a small 1 cm voxel volume (R8 3D texture of
 *    material indices, coloured by a palette uniform). A second small
 *    shader draws a quad over the avatar's screen rectangle; its ray walks
 *    the volume cells (DDA) and the first occupied cell is the surface,
 *    drawn as a sharp full-resolution 1 cm splat at the centre of that
 *    cell, blended on top of the terrain. Model objects (glb volumes) are
 *    drawn the same way between terrain and avatar.
 *
 * All look knobs still live in SplatLook.js.
 */
import { BOXEL_METRES } from '../base/constants.js';
import { heightAt, surfaceColourAt, brightnessAt } from '../world/Heightfield.js';
import { biomeAt } from '../world/WorldGrid.js';
import { CHUNK_CELLS, AVATAR_RADIUS } from '../world/StreamingWorld.js';
import { splatLook } from './SplatLook.js';
import { SplatObjects } from './SplatObjects.js';

const HAZE = [0.56, 0.68, 0.77];
/** Live drawing chunks per side and total layers (one layer per chunk). */
const ATLAS_RING = 5;
const ATLAS_LAYERS = ATLAS_RING * ATLAS_RING;
/** Mip levels of one 400 x 400 chunk layer: 400, 200, 100, 50, 25, 12, 6, 3, 1. */
const ATLAS_MIP_LEVELS = 9;
const ATLAS_MIP_SIZES = [400, 200, 100, 50, 25, 12, 6, 3, 1];
const FAR_TEX = 128;
/** Far height texture: one texel per 2 m (100 world cells). */
const FAR_STEP_CELLS = 100;
/** Far texels this close to the focus average more samples (blur band). */
const FAR_NEAR_METRES = 24;
/** Default time budget for far grid work inside one draw. */
const FAR_SLICE_MS = 2;

import {
  VERTEX_SHADER, FRAGMENT_SHADER, AVATAR_VERTEX_SHADER, AVATAR_FRAGMENT_SHADER
} from './BoxelShaders.js';

/** Inverse of a column-major 4 x 4 matrix. */
function invert4(m) {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return new Float32Array(16);
  det = 1 / det;
  return new Float32Array([
    (a11 * b11 - a12 * b10 + a13 * b09) * det,
    (a02 * b10 - a01 * b11 - a03 * b09) * det,
    (a31 * b05 - a32 * b04 + a33 * b03) * det,
    (a22 * b04 - a21 * b05 - a23 * b03) * det,
    (a12 * b08 - a10 * b11 - a13 * b07) * det,
    (a00 * b11 - a02 * b08 + a03 * b07) * det,
    (a32 * b02 - a30 * b05 - a33 * b01) * det,
    (a20 * b05 - a22 * b02 + a23 * b01) * det,
    (a10 * b10 - a11 * b08 + a13 * b06) * det,
    (a01 * b08 - a00 * b10 - a03 * b06) * det,
    (a30 * b04 - a31 * b02 + a33 * b00) * det,
    (a21 * b02 - a20 * b04 - a23 * b00) * det,
    (a11 * b07 - a10 * b09 - a12 * b06) * det,
    (a00 * b09 - a01 * b07 + a02 * b06) * det,
    (a31 * b01 - a30 * b03 - a32 * b00) * det,
    (a20 * b03 - a21 * b01 + a22 * b00) * det
  ]);
}

const UNIFORM_NAMES = [
  'uInvViewProjection', 'uViewProjection', 'uEye', 'uFocus', 'uResolution',
  'uPixelScale', 'uBoxel', 'uHaze', 'uLiveRect', 'uAtlasHeight', 'uAtlasColour',
  'uFarHeight', 'uFarColour', 'uFarRect',
  'uTargetNear', 'uFarBlur', 'uBlurStart', 'uBlurEnd', 'uBlurAmount', 'uSpread',
  'uMode', 'uFixedSize', 'uMinPoint', 'uMaxPoint', 'uFalloff', 'uSoftness',
  'uHazeNear', 'uHazeFar', 'uAddBlend', 'uFocusNear', 'uFocusFar', 'uFocusSpread', 'uTime'
];

const AVATAR_UNIFORM_NAMES = [
  'uRect', 'uInvViewProjection', 'uViewProjection', 'uEye', 'uResolution',
  'uPixelScale', 'uSpread', 'uMode', 'uFixedSize', 'uMinPoint', 'uMaxPoint',
  'uFalloff', 'uSoftness', 'uAvatar', 'uAvatarPos', 'uAvatarMin', 'uAvatarDims',
  'uAvatarCos', 'uAvatarSin'
];

export class BoxelRenderer {
  constructor(gl) {
    this.gl = gl;
    this.program = this.#createProgram(VERTEX_SHADER, FRAGMENT_SHADER);
    this.uniforms = {};
    for (const name of UNIFORM_NAMES) this.uniforms[name] = gl.getUniformLocation(this.program, name);
    this.avatarProgram = this.#createProgram(AVATAR_VERTEX_SHADER, AVATAR_FRAGMENT_SHADER);
    this.avatarUniforms = {};
    for (const name of AVATAR_UNIFORM_NAMES) this.avatarUniforms[name] = gl.getUniformLocation(this.avatarProgram, name);
    // Array uniforms are looked up by their first element name.
    this.avatarUniforms.uAvatarPalette = gl.getUniformLocation(this.avatarProgram, 'uAvatarPalette[0]')
      ?? gl.getUniformLocation(this.avatarProgram, 'uAvatarPalette');
    this.objects = new SplatObjects(gl);
    this.vao = gl.createVertexArray();
    this.world = null;
    this.focus = [0, 0, 0];
    this.avatarVolume = null;
    this.avatarPose = { x: 0, y: 0, z: 0, cos: 1, sin: 0 };
    this.uploadedVolume = null;
    this.uploadedVersion = -1;

    // Live chunk atlas: 25 layers of 400 x 400 cells (5 x 5 chunks around
    // the player). Each chunk owns one layer, so a new chunk uploads only
    // its own layer and nothing moves or snaps when the window shifts.
    this.atlasHeight = this.#createTextureArray(gl.R8, ATLAS_MIP_LEVELS);
    this.atlasColour = this.#createTextureArray(gl.RGBA8, ATLAS_MIP_LEVELS);
    // Far height texture (coarse grid covering the view around the focus).
    this.farHeight = this.#createTexture2D(gl.R8, gl.RED, FAR_TEX, FAR_TEX, gl.LINEAR, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, this.farHeight);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, FAR_TEX, FAR_TEX, 0, gl.RED, gl.UNSIGNED_BYTE,
      new Uint8Array(FAR_TEX * FAR_TEX).fill(28));
    this.farColour = this.#createTexture2D(gl.RGBA8, gl.RGBA, FAR_TEX, FAR_TEX, gl.LINEAR, gl.CLAMP_TO_EDGE);
    this.farColourData = new Uint8Array(FAR_TEX * FAR_TEX * 4);
    // Avatar 1 cm voxel volume.
    this.avatarTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, this.avatarTexture);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    // Texture capacity in cells: grows in powers of two, never shrinks.
    this.avatarCapacity = [0, 0, 0];

    // Layer index -> chunk key currently stored in that layer ('' = empty).
    this.atlasLayers = new Array(ATLAS_LAYERS).fill('');
    this.chunkHeightStage = new Uint8Array(CHUNK_CELLS * CHUNK_CELLS);
    this.chunkColourStage = new Uint8Array(CHUNK_CELLS * CHUNK_CELLS * 4);
    this.atlasZeroHeight = ATLAS_MIP_SIZES.map(s => new Uint8Array(s * s));
    this.atlasZeroColour = ATLAS_MIP_SIZES.map(s => new Uint8Array(s * s * 4));
    this.atlasMipHeight = ATLAS_MIP_SIZES.map(s => new Uint8Array(s * s));
    this.atlasMipColour = ATLAS_MIP_SIZES.map(s => new Uint8Array(s * s * 4));

    this.farX0 = 0;
    this.farZ0 = 0;
    this.farCentreX = null;
    this.farCentreZ = null;
    this.farData = new Uint8Array(FAR_TEX * FAR_TEX);
    this.farJob = null;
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

  #createTexture2D(internalFormat, format, width, height, filter, wrap) {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    // One-byte alignment so R8 rows are packed without padding.
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, gl.UNSIGNED_BYTE, null);
    return texture;
  }

  /** One array texture layer per live chunk, with its own mip chain. */
  #createTextureArray(internalFormat, levels) {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, internalFormat, CHUNK_CELLS, CHUNK_CELLS, ATLAS_LAYERS);
    return texture;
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
    this.atlasLayers.fill('');
    this.farCentreX = null;
    this.farCentreZ = null;
  }

  /**
   * Set the avatar 1 cm voxel volume to draw and where it stands, or null to
   * hide it. The volume is in the avatar's own cells (straight ahead, feet
   * at local height 0.5 cm); the draw turns and moves it to (x, y, z) metres
   * with facing radians.
   */
  setAvatarVolume(volume, x = 0, y = 0, z = 0, facing = 0) {
    this.avatarVolume = volume && volume.count > 0 ? volume : null;
    const pose = this.avatarPose;
    pose.x = x;
    pose.y = y;
    pose.z = z;
    pose.cos = Math.cos(facing);
    pose.sin = Math.sin(facing);
  }

  /** Set the static model objects (GLB voxel volumes) drawn on the terrain. */
  setObjects(volumes = []) {
    this.objects.setVolumes(volumes);
  }

  /**
   * Upload the live chunks into the atlas. Every chunk in the 3 x 3 around
   * the avatar uploads at once, so the ground at the avatar is drawn sharp
   * on the draw it arrives. Beyond that, at most one pending chunk uploads
   * per draw, nearest to the focus first; a chunk waiting for its turn
   * keeps its layer cleared so the shader falls back to the far grid.
   */
  #uploadAtlas(world) {
    const live = world.liveBoundsCells();
    const cx0 = Math.floor(live.x0 / CHUNK_CELLS);
    const cz0 = Math.floor(live.z0 / CHUNK_CELLS);
    const focusX = this.focus[0] / BOXEL_METRES;
    const focusZ = this.focus[2] / BOXEL_METRES;
    const playerCx = Math.floor(focusX / CHUNK_CELLS);
    const playerCz = Math.floor(focusZ / CHUNK_CELLS);
    let chosen = null;
    let chosenKey = '';
    let chosenLayer = -1;
    let chosenDistance = Infinity;
    const pendingLayers = [];
    const avatarChunks = [];
    for (let dz = 0; dz < ATLAS_RING; dz++) {
      for (let dx = 0; dx < ATLAS_RING; dx++) {
        const cx = cx0 + dx;
        const cz = cz0 + dz;
        const layer = (((cz % ATLAS_RING) + ATLAS_RING) % ATLAS_RING) * ATLAS_RING
          + (((cx % ATLAS_RING) + ATLAS_RING) % ATLAS_RING);
        const key = `${cx},${cz}`;
        if (this.atlasLayers[layer] === key) continue;
        const chunk = world.chunks.get(key);
        if (!chunk) {
          pendingLayers.push(layer);
          continue;
        }
        if (Math.abs(cx - playerCx) <= AVATAR_RADIUS && Math.abs(cz - playerCz) <= AVATAR_RADIUS) {
          avatarChunks.push([chunk, key, layer]);
          continue;
        }
        const centreX = (cx + 0.5) * CHUNK_CELLS;
        const centreZ = (cz + 0.5) * CHUNK_CELLS;
        const distance = (centreX - focusX) ** 2 + (centreZ - focusZ) ** 2;
        if (distance < chosenDistance) {
          if (chosen) pendingLayers.push(chosenLayer);
          chosen = chunk;
          chosenKey = key;
          chosenLayer = layer;
          chosenDistance = distance;
        } else {
          pendingLayers.push(layer);
        }
      }
    }
    for (const layer of pendingLayers) {
      if (this.atlasLayers[layer] !== '') {
        this.#clearLayer(this.atlasHeight, this.atlasZeroHeight, this.gl.RED, layer);
        this.#clearLayer(this.atlasColour, this.atlasZeroColour, this.gl.RGBA, layer);
        this.atlasLayers[layer] = '';
      }
    }
    for (const [chunk, key, layer] of avatarChunks) {
      this.atlasLayers[layer] = key;
      this.#uploadChunkLayer(chunk, layer);
    }
    if (!chosen) return;
    this.atlasLayers[chosenLayer] = chosenKey;
    this.#uploadChunkLayer(chosen, chosenLayer);
  }

  /** Upload one chunk into one layer with its own box-filtered mip chain. */
  #uploadChunkLayer(chunk, layer) {
    const gl = this.gl;
    const area = CHUNK_CELLS * CHUNK_CELLS;
    const heightStage = this.chunkHeightStage;
    const colourStage = this.chunkColourStage;
    const height = chunk.height;
    const r = chunk.colourR, g = chunk.colourG, b = chunk.colourB, bright = chunk.brightness;
    for (let i = 0; i < area; i++) {
      heightStage[i] = height[i] > 0 ? (height[i] > 255 ? 255 : height[i]) : 0;
      const at = i * 4;
      colourStage[at] = r[i];
      colourStage[at + 1] = g[i];
      colourStage[at + 2] = b[i];
      colourStage[at + 3] = bright[i];
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlasHeight);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, CHUNK_CELLS, CHUNK_CELLS, 1, gl.RED, gl.UNSIGNED_BYTE, heightStage);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlasColour);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, CHUNK_CELLS, CHUNK_CELLS, 1, gl.RGBA, gl.UNSIGNED_BYTE, colourStage);
    // Mip levels give the K x K cell averages for the splat node sizes.
    let srcH = heightStage;
    let srcC = colourStage;
    let prevW = CHUNK_CELLS;
    let prevH = CHUNK_CELLS;
    for (let level = 1; level < ATLAS_MIP_LEVELS; level++) {
      const w = Math.max(1, prevW >> 1);
      const h = Math.max(1, prevH >> 1);
      const dstH = this.atlasMipHeight[level];
      const dstC = this.atlasMipColour[level];
      for (let y = 0; y < h; y++) {
        const y0 = Math.min(prevH - 1, y * 2);
        const y1 = Math.min(prevH - 1, y * 2 + 1);
        for (let x = 0; x < w; x++) {
          const x0 = Math.min(prevW - 1, x * 2);
          const x1 = Math.min(prevW - 1, x * 2 + 1);
          const i00 = y0 * prevW + x0;
          const i10 = y0 * prevW + x1;
          const i01 = y1 * prevW + x0;
          const i11 = y1 * prevW + x1;
          const o = y * w + x;
          dstH[o] = (srcH[i00] + srcH[i10] + srcH[i01] + srcH[i11] + 2) >> 2;
          for (let c = 0; c < 4; c++) {
            dstC[o * 4 + c] = (srcC[i00 * 4 + c] + srcC[i10 * 4 + c] + srcC[i01 * 4 + c] + srcC[i11 * 4 + c] + 2) >> 2;
          }
        }
      }
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlasHeight);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, layer, w, h, 1, gl.RED, gl.UNSIGNED_BYTE, dstH);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlasColour);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, layer, w, h, 1, gl.RGBA, gl.UNSIGNED_BYTE, dstC);
      srcH = dstH;
      srcC = dstC;
      prevW = w;
      prevH = h;
    }
  }

  /** Zero one layer at every mip level. */
  #clearLayer(texture, zeroLevels, format, layer) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    for (let level = 0; level < ATLAS_MIP_LEVELS; level++) {
      const s = ATLAS_MIP_SIZES[level];
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, layer, s, s, 1, format, gl.UNSIGNED_BYTE, zeroLevels[level]);
    }
  }

  /**
   * Keep the far grid near the focus. A grid covers 128 texels of 2 m and is
   * rebuilt when the focus is 32 m past its centre. The first grid builds at
   * once; each later rebuild spreads its rows across draws within budgetMs
   * while the old grid keeps drawing, then swaps in when every row is done.
   */
  #updateFarHeight(budgetMs) {
    const fx = this.focus[0];
    const fz = this.focus[2];
    const focusCellX = Math.round(fx / BOXEL_METRES);
    const focusCellZ = Math.round(fz / BOXEL_METRES);
    if (this.farJob === null) {
      if (this.farCentreX !== null
        && Math.abs(fx - this.farCentreX) < 32
        && Math.abs(fz - this.farCentreZ) < 32) return;
      const span = FAR_TEX * FAR_STEP_CELLS;
      // Align the grid to the step so heights stay put while walking.
      this.farJob = {
        x0: Math.round((focusCellX - span / 2) / FAR_STEP_CELLS) * FAR_STEP_CELLS,
        z0: Math.round((focusCellZ - span / 2) / FAR_STEP_CELLS) * FAR_STEP_CELLS,
        focusCellX,
        focusCellZ,
        centreX: fx,
        centreZ: fz,
        row: 0,
        immediate: this.farCentreX === null
      };
    }
    const job = this.farJob;
    const data = this.farData;
    const colours = this.farColourData;
    const nearCells = Math.round(FAR_NEAR_METRES / BOXEL_METRES);
    const started = performance.now();
    while (job.row < FAR_TEX) {
      const tz = job.row++;
      const cz = job.z0 + Math.floor((tz + 0.5) * FAR_STEP_CELLS);
      const row = tz * FAR_TEX;
      for (let tx = 0; tx < FAR_TEX; tx++) {
        const cx = job.x0 + Math.floor((tx + 0.5) * FAR_STEP_CELLS);
        // Average samples over the 2 m footprint: one flower cell or a
        // sharp sand edge blurs away instead of smearing as a 2 m block.
        // Texels near the focus use a finer grid.
        const near = Math.abs(cx - job.focusCellX) <= nearCells
          && Math.abs(cz - job.focusCellZ) <= nearCells;
        const k = near ? 4 : 2;
        let hSum = 0;
        let brSum = 0;
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        for (let sz = 0; sz < k; sz++) {
          const oz = Math.floor((sz + 0.5) * FAR_STEP_CELLS / k) - FAR_STEP_CELLS / 2;
          const iz = cz + oz;
          for (let sx = 0; sx < k; sx++) {
            const ox = Math.floor((sx + 0.5) * FAR_STEP_CELLS / k) - FAR_STEP_CELLS / 2;
            const ix = cx + ox;
            const biome = biomeAt(ix, iz);
            const h = heightAt(ix, iz);
            const bright = brightnessAt(ix, iz, biome);
            const surface = surfaceColourAt(ix, iz, h, biome);
            hSum += h;
            brSum += bright;
            rSum += ((surface >> 16) & 255) * bright;
            gSum += ((surface >> 8) & 255) * bright;
            bSum += (surface & 255) * bright;
          }
        }
        const n = k * k;
        data[row + tx] = Math.max(0, Math.min(255, Math.round(hSum / n)));
        const at = (row + tx) * 4;
        // Brightness-weighted mean colour times mean brightness keeps the
        // lit colour equal to the footprint average.
        const wSum = Math.max(1, brSum);
        colours[at] = Math.round(rSum / wSum);
        colours[at + 1] = Math.round(gSum / wSum);
        colours[at + 2] = Math.round(bSum / wSum);
        colours[at + 3] = Math.round(brSum / n);
      }
      if (!job.immediate && performance.now() - started >= budgetMs) break;
    }
    if (job.row < FAR_TEX) return;
    const gl = this.gl;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.bindTexture(gl.TEXTURE_2D, this.farHeight);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, FAR_TEX, FAR_TEX, 0, gl.RED, gl.UNSIGNED_BYTE, data);
    gl.bindTexture(gl.TEXTURE_2D, this.farColour);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, FAR_TEX, FAR_TEX, 0, gl.RGBA, gl.UNSIGNED_BYTE, colours);
    this.farX0 = job.x0;
    this.farZ0 = job.z0;
    this.farCentreX = job.centreX;
    this.farCentreZ = job.centreZ;
    this.farJob = null;
  }

  /**
   * Upload the avatar volume into its 3D texture. The volume is one byte
   * per cell (material index + 1), so a pose upload is a quarter of an RGBA
   * volume. The texture is sized to powers of two that hold the volume and
   * only grows when a pose needs more room. A pose that changes the volume
   * size from tick to tick then never reallocates the texture (which can
   * flicker on some GPUs); only the used corner gets new texels. The shader
   * reads just the volume dims.
   */
  #uploadAvatar(volume) {
    if (!volume) return;
    if (volume === this.uploadedVolume && volume.version === this.uploadedVersion) return;
    this.uploadedVolume = volume;
    this.uploadedVersion = volume.version;
    const gl = this.gl;
    const { nx, ny, nz, data } = volume;
    if (nx <= 0 || ny <= 0 || nz <= 0) return;
    gl.bindTexture(gl.TEXTURE_3D, this.avatarTexture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const cap = this.avatarCapacity;
    if (cap[0] < nx || cap[1] < ny || cap[2] < nz) {
      let growX = Math.max(16, cap[0]);
      let growY = Math.max(16, cap[1]);
      let growZ = Math.max(16, cap[2]);
      while (growX < nx) growX *= 2;
      while (growY < ny) growY *= 2;
      while (growZ < nz) growZ *= 2;
      cap[0] = growX;
      cap[1] = growY;
      cap[2] = growZ;
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, growX, growY, growZ, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    }
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, nx, ny, nz, gl.RED, gl.UNSIGNED_BYTE, data.subarray(0, nx * ny * nz));
  }

  /**
   * Do the queued GPU work for this frame before the draw: upload the live
   * chunk atlas, advance the far grid build within budgetMs, and upload the
   * avatar volume. Call this first, then render() for the draw calls.
   */
  prepare(farBudgetMs = FAR_SLICE_MS) {
    const world = this.world;
    if (world) {
      this.#uploadAtlas(world);
      this.#updateFarHeight(farBudgetMs);
    }
    const volume = this.avatarVolume;
    if (volume) this.#uploadAvatar(volume);
  }

  /** Issue the draw calls for this frame for the camera and viewport. */
  render(camera, viewport) {
    const gl = this.gl;
    const canvas = viewport.canvas;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    // The terrain writes its hit depth so model objects hide behind hills.
    gl.depthMask(true);
    gl.clearDepth(1.0);
    gl.clear(gl.DEPTH_BUFFER_BIT);

    const world = this.world;
    const volume = this.avatarVolume;
    const look = splatLook;
    const matrix = camera.viewProjection(viewport.aspect);
    const invMatrix = invert4(matrix);
    const eye = camera.eye || [0, 0, 0];
    const screenScale = viewport.pixelRatio * viewport.renderScale;
    const pixelScale = canvas.height / (2 * Math.tan(camera.fovY / 2));
    const hazeNear = Math.min(look.hazeNear, look.hazeFar - 1);
    const blurStart = Math.min(look.blurStart, look.blurEnd - 1);
    const live = world ? world.liveBoundsCells() : { x0: 0, z0: 0, x1: 0, z1: 0 };
    const farSpan = FAR_TEX * FAR_STEP_CELLS;

    gl.useProgram(this.program);
    const u = this.uniforms;
    gl.uniformMatrix4fv(u.uInvViewProjection, false, invMatrix);
    gl.uniformMatrix4fv(u.uViewProjection, false, matrix);
    gl.uniform3f(u.uEye, eye[0], eye[1], eye[2]);
    gl.uniform3f(u.uFocus, this.focus[0], this.focus[1], this.focus[2]);
    gl.uniform2f(u.uResolution, canvas.width, canvas.height);
    gl.uniform1f(u.uPixelScale, pixelScale);
    gl.uniform1f(u.uBoxel, BOXEL_METRES);
    gl.uniform3f(u.uHaze, HAZE[0], HAZE[1], HAZE[2]);
    gl.uniform4f(u.uLiveRect, live.x0, live.z0, live.x1, live.z1);
    gl.uniform4f(u.uFarRect, this.farX0, this.farZ0, farSpan, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlasHeight);
    gl.uniform1i(u.uAtlasHeight, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlasColour);
    gl.uniform1i(u.uAtlasColour, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.farHeight);
    gl.uniform1i(u.uFarHeight, 2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.farColour);
    gl.uniform1i(u.uFarColour, 3);

    gl.uniform1f(u.uTargetNear, Math.max(1, look.lodSize) * screenScale);
    gl.uniform1f(u.uFarBlur, look.farBlur);
    gl.uniform1f(u.uBlurStart, blurStart);
    gl.uniform1f(u.uBlurEnd, Math.max(1, look.blurEnd));
    gl.uniform1f(u.uBlurAmount, 0.25 * Math.max(0, Math.min(1, look.blur)));
    gl.uniform1f(u.uSpread, look.spread);
    gl.uniform1f(u.uMode, look.mode === 'fixed' ? 0 : 1);
    gl.uniform1f(u.uFixedSize, look.size * screenScale);
    gl.uniform1f(u.uMinPoint, look.minSize * screenScale);
    gl.uniform1f(u.uMaxPoint, look.maxSize * screenScale);
    gl.uniform1f(u.uFalloff, look.falloff === 'bell' ? 0 : look.falloff === 'fade' ? 1 : 2);
    gl.uniform1f(u.uSoftness, Math.max(0, Math.min(1, look.softness)));
    gl.uniform1f(u.uHazeNear, hazeNear);
    gl.uniform1f(u.uHazeFar, look.hazeFar);
    gl.uniform1f(u.uAddBlend, look.blend === 'add' ? 1 : 0);
    gl.uniform1f(u.uFocusNear, Math.max(0, Math.min(look.focusNear, look.focusFar - 0.5)));
    gl.uniform1f(u.uFocusFar, Math.max(1, look.focusFar));
    gl.uniform1f(u.uFocusSpread, Math.max(0, look.focusSpread));
    gl.uniform1f(u.uTime, (performance.now() / 1000) % 3600);

    // LEQUAL so the sky (depth 1.0) still draws over the cleared depth buffer.
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.DEPTH_TEST);

    this.objects.draw(canvas, matrix, invMatrix, eye, pixelScale, screenScale, look);

    if (volume) {
      const pose = this.avatarPose;
      const rect = this.#avatarRect(matrix, volume, pose);
      if (rect) {
        const a = this.avatarUniforms;
        gl.useProgram(this.avatarProgram);
        gl.uniform4f(a.uRect, rect[0], rect[1], rect[2], rect[3]);
        gl.uniformMatrix4fv(a.uInvViewProjection, false, invMatrix);
        gl.uniformMatrix4fv(a.uViewProjection, false, matrix);
        gl.uniform3f(a.uEye, eye[0], eye[1], eye[2]);
        gl.uniform2f(a.uResolution, canvas.width, canvas.height);
        gl.uniform1f(a.uPixelScale, pixelScale);
        gl.uniform1f(a.uSpread, look.spread);
        gl.uniform1f(a.uMode, look.mode === 'fixed' ? 0 : 1);
        gl.uniform1f(a.uFixedSize, look.size * screenScale);
        gl.uniform1f(a.uMinPoint, look.minSize * screenScale);
        gl.uniform1f(a.uMaxPoint, look.maxSize * screenScale);
        gl.uniform1f(a.uFalloff, look.falloff === 'bell' ? 0 : look.falloff === 'fade' ? 1 : 2);
        gl.uniform1f(a.uSoftness, Math.max(0, Math.min(1, look.softness)));
        gl.uniform3f(a.uAvatarPos, pose.x * 100, pose.y * 100, pose.z * 100);
        gl.uniform3f(a.uAvatarMin, volume.ox, volume.oy, volume.oz);
        gl.uniform3f(a.uAvatarDims, volume.nx, volume.ny, volume.nz);
        gl.uniform1f(a.uAvatarCos, pose.cos);
        gl.uniform1f(a.uAvatarSin, pose.sin);
        if (volume.palette) gl.uniform3fv(a.uAvatarPalette, volume.palette);
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_3D, this.avatarTexture);
        gl.uniform1i(a.uAvatar, 4);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, look.blend === 'add' ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.disable(gl.BLEND);
      }
    }
    gl.bindVertexArray(null);
  }

  /** Screen-space NDC rectangle around the turned avatar box, or null if off screen. */
  #avatarRect(matrix, volume, pose) {
    const cos = pose.cos, sin = pose.sin;
    const px = pose.x, py = pose.y, pz = pose.z;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let c = 0; c < 8; c++) {
      const lx = (c & 1 ? volume.ox + volume.nx : volume.ox) * 0.01;
      const ly = (c & 2 ? volume.oy + volume.ny : volume.oy) * 0.01;
      const lz = (c & 4 ? volume.oz + volume.nz : volume.oz) * 0.01;
      const x = px + cos * lx + sin * lz;
      const y = py + ly;
      const z = pz - sin * lx + cos * lz;
      const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
      if (w <= 0.01) return [-1, -1, 1, 1];
      const sx = (matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) / w;
      const sy = (matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) / w;
      if (sx < x0) x0 = sx;
      if (sx > x1) x1 = sx;
      if (sy < y0) y0 = sy;
      if (sy > y1) y1 = sy;
    }
    const margin = 0.04;
    x0 = Math.max(-1, x0 - margin);
    y0 = Math.max(-1, y0 - margin);
    x1 = Math.min(1, x1 + margin);
    y1 = Math.min(1, y1 + margin);
    if (x0 >= x1 || y0 >= y1) return null;
    return [x0, y0, x1, y1];
  }
}
