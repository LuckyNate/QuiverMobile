/**
 * TerrainChunkGpu — builds one full-resolution 5 cm terrain chunk on the GPU.
 *
 * The chunk builder runs on the Android (and desktop) GPU through a small
 * WebGL2 fragment-shader pipeline in an offscreen canvas. It produces the
 * same chunk record as the CPU `TerrainChunkBuilder`: the 100 x 100 column
 * heights in Plancks, the full-support layer Mixels and the surface layer
 * Mixels. Nothing is drawn and no mesh is built: the GPU writes integer
 * textures and the record is read back into the shared World.
 *
 * Pipeline for one 5 m chunk (100 x 100 Plancks at 5 cm):
 *
 *   1. Height pass. One fragment per 5 cm column evaluates the shared
 *      `ElevationField` height function in Plancks (integer lattice hash,
 *      smooth noise and the periodic sine terms) and writes the height to a
 *      100 x 100 RGBA32UI texture. The heights are read back into the chunk's
 *      `heights` array. GPU float math can round a height one Planck (5 cm)
 *      away from the CPU double-precision field on rare columns.
 *   2. Surface layer pass A (one pass for every layer that crosses the
 *      surface). Every column finds the horizontal runs it starts at each
 *      level of the layer; a run that repeats the run above is not a new
 *      Mixel. The pass writes a per-column anchor bitmask (levels 0..99 in
 *      four 32-bit words) and the anchor count of the column. The counts are
 *      read back and a prefix sum gives every surface Mixel a flat slot.
 *   3. Surface layer pass B. One fragment per slot finds its column from the
 *      prefix sum, reads the level from the anchor mask and measures the
 *      Mixel: the run length along X and the number of rows along Z that
 *      repeat the same run. The Mixel records are read back as
 *      (x, z, y, w, l) integer words and packed into `Mixel` objects.
 *
 * The surface Mixels are disjoint full prisms that cover every solid Planck
 * of the layer exactly once. Full-support layers below the lowest column are
 * one full-chunk Mixel each, made on the CPU from the same heights. The
 * builder checks the total Mixel volume against the solid volume of the
 * heights and falls back to the CPU builder for that chunk if anything is off
 * (context loss, capacity, shader error or a custom height field).
 */
import {CHUNK, CHUNK_SIDE, LIMIT, PER_METER, chunkId, wrap} from './planck.js';
import {Mixel} from './mixel.js';
import {ElevationField} from './elevation-field.js';
import {TerrainChunkBuilder} from './terrain-chunk.js';

const SIZE = CHUNK; // 100 columns per chunk edge
const HEIGHT_BIAS = 4096; // heights (Plancks) fit in [-LIMIT, LIMIT)
/** Flat slot texture for one layer of Mixels: 128 x 64 = 8192 slots. */
const SLOT_W = 128;
const SLOT_H = 64;
const SLOT_CAPACITY = SLOT_W * SLOT_H;

const VERTEX = `#version 300 es
void main(){
 vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 gl_Position=vec4(p*2.-1.,0.,1.);
}`;

// One 5 cm column of the shared ElevationField: same lattice hash, noise
// octaves, periodic sine terms and Planck rounding as elevation-field.js.
const HEIGHT = `#version 300 es
precision highp float;
precision highp int;
uniform int uOriginX;
uniform int uOriginZ;
uniform int uPeriod;
layout(location=0) out uint value;
const float PI=3.14159265358979323846;
float lattice(int x,int z){
 uint h=(uint(x+11)*374761393u)^(uint(z+83)*668265263u);
 h=(h^(h>>13u))*1274126177u;
 return float(h^(h>>16u))/2147483648.0-1.0;
}
float vnoise(float x,float z,int n,float period){
 float a=x*float(n)/period,b=z*float(n)/period;
 float fa=floor(a),fb=floor(b);
 int i=int(fa),k=int(fb);
 float u=a-fa,v=b-fb;
 u=u*u*(3.0-2.0*u);v=v*v*(3.0-2.0*v);
 int j=(i+1)%n,l=(k+1)%n;
 return (lattice(i,k)*(1.0-u)+lattice(j,k)*u)*(1.0-v)
       +(lattice(i,l)*(1.0-u)+lattice(j,l)*u)*v;
}
void main(){
 float period=float(uPeriod);
 float px=float(uOriginX+int(gl_FragCoord.x)),pz=float(uOriginZ+int(gl_FragCoord.y));
 float x=px-period*floor(px/period)+0.5;
 float z=pz-period*floor(pz/period)+0.5;
 float a=x*2.0*PI/period,b=z*2.0*PI/period;
 float h=3.0+6.0*cos(a*2.0+b)+4.0*sin(b*3.0-a)
        +7.0*vnoise(x,z,5,period)+2.7*vnoise(x,z,11,period)+0.9*vnoise(x,z,23,period)
        +0.21*vnoise(x,z,59,period)+0.065*vnoise(x,z,131,period);
 int height=int(floor(h*20.0+0.5));
 value=uint(height+${HEIGHT_BIAS});
}`;

const COMMON = `
precision highp float;
precision highp int;
precision highp usampler2D;
uniform int uBase;
const int SIZE=${SIZE};
const int BIAS=${HEIGHT_BIAS};
int level(usampler2D heights,int x,int z){
 int h=int(texelFetch(heights,ivec2(x,z),0).r)-BIAS-uBase;
 return h<0?0:(h>SIZE?SIZE:h);
}
`;

// Anchor pass: for every column, mark the layer levels where a Mixel starts.
const LAYER = `#version 300 es
${COMMON}
uniform usampler2D uHeights;
layout(location=0) out uvec4 maskOut;
layout(location=1) out uint countOut;
void main(){
 int x0=int(gl_FragCoord.x),z0=int(gl_FragCoord.y);
 int h0=level(uHeights,x0,z0);
 int hl=x0>0?level(uHeights,x0-1,z0):0;
 uint w0=0u,w1=0u,w2=0u,w3=0u;
 uint count=0u;
 for(int y=hl;y<h0;y++){
  int b=x0+1;
  while(b<SIZE&&level(uHeights,b,z0)>y)b++;
  bool anchor=true;
  if(z0>0&&level(uHeights,x0,z0-1)>y&&(x0==0||level(uHeights,x0-1,z0-1)<=y)
     &&(b==SIZE||level(uHeights,b,z0-1)<=y)){
   bool same=true;
   for(int x=x0+1;x<b;x++)if(level(uHeights,x,z0-1)<=y){same=false;break;}
   anchor=!same;
  }
  if(anchor){
   count++;
   if(y<32)w0|=1u<<uint(y);
   else if(y<64)w1|=1u<<uint(y-32);
   else if(y<96)w2|=1u<<uint(y-64);
   else w3|=1u<<uint(y-96);
  }
 }
 maskOut=uvec4(w0,w1,w2,w3);
 countOut=count;
}`;

// Record pass: one fragment per Mixel slot measures the Mixel of its anchor.
const RECORD = `#version 300 es
${COMMON}
uniform usampler2D uHeights;
uniform usampler2D uMasks;
uniform usampler2D uPrefix;
uniform int uTotal;
layout(location=0) out uvec2 value;
uint prefixAt(int c){return texelFetch(uPrefix,ivec2(c%SIZE,c/SIZE),0).r;}
void main(){
 int s=int(gl_FragCoord.x)+${SLOT_W}*int(gl_FragCoord.y);
 if(s>=uTotal){value=uvec2(0u,0u);return;}
 int lo=0,hi=SIZE*SIZE;
 while(lo+1<hi){
  int mid=(lo+hi)>>1;
  if(prefixAt(mid)<=uint(s))lo=mid;else hi=mid;
 }
 int c=lo,x0=c%SIZE,z0=c/SIZE;
 int r=s-int(prefixAt(c));
 uvec4 mask=texelFetch(uMasks,ivec2(x0,z0),0);
 int y=-1,seen=0;
 for(int i=0;i<SIZE;i++){
  uint word=i<32?mask.x:(i<64?mask.y:(i<96?mask.z:mask.w));
  if(((word>>uint(i&31))&1u)!=0u){
   if(seen==r){y=i;break;}
   seen++;
  }
 }
 if(y<0){value=uvec2(0u,0u);return;}
 int b=x0+1;
 while(b<SIZE&&level(uHeights,b,z0)>y)b++;
 int l=1;
 while(z0+l<SIZE){
  int zz=z0+l;
  if(level(uHeights,x0,zz)<=y)break;
  if(x0>0&&level(uHeights,x0-1,zz)>y)break;
  int bb=x0+1;
  while(bb<SIZE&&level(uHeights,bb,zz)>y)bb++;
  if(bb!=b)break;
  l++;
 }
 int w=b-x0;
 value=uvec2(uint(x0|(z0<<8)|(y<<16)|(w<<24)),uint(l));
}`;

/** Compile one shader stage and throw with the GLSL log on failure. */
function compile(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Terrain GPU could not create a shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'unknown error';
    gl.deleteShader(shader);
    throw new Error('Terrain GPU shader compile failed: ' + log);
  }
  return shader;
}

/** Link a fragment program to the shared fullscreen vertex shader. */
function link(gl, vertex, source) {
  const fragment = compile(gl, gl.FRAGMENT_SHADER, source);
  const program = gl.createProgram();
  if (!program) throw new Error('Terrain GPU could not create a program');
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? 'unknown error';
    gl.deleteProgram(program);
    throw new Error('Terrain GPU program link failed: ' + log);
  }
  return program;
}

/** Upload a fixed-size integer texture with NEAREST sampling. */
function storage(gl, internal, format, type, width, height) {
  const tex = gl.createTexture();
  if (!tex) throw new Error('Terrain GPU could not create a texture');
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texStorage2D(gl.TEXTURE_2D, 1, internal, width, height);
  return {tex, format, type, width, height};
}

export class TerrainChunkGpu {
  /**
   * Create a GPU chunk builder when the platform has a WebGL2 offscreen
   * canvas and the field is the standard ElevationField. Returns null when
   * GPU building is not available, so the caller can use the CPU builder.
   *
   * @param {object} options
   * @param {ElevationField} options.field shared height field
   * @param {*} options.material terrain material occupant
   * @returns {TerrainChunkGpu|null}
   */
  static create({field = new ElevationField(), material = null} = {}) {
    if (!field || typeof field.height !== 'function')
      throw new TypeError('TerrainChunkGpu.create needs an ElevationField');
    if (material == null)
      throw new TypeError('TerrainChunkGpu.create needs a terrain material');
    // Only the standard field formula is ported to the shader.
    if (!(field instanceof ElevationField) || field.constructor !== ElevationField) return null;
    if (typeof OffscreenCanvas === 'undefined' &&
        (typeof document === 'undefined' || typeof document.createElement !== 'function')) return null;
    let canvas = null, gl = null;
    try {
      if (typeof OffscreenCanvas !== 'undefined') {
        canvas = new OffscreenCanvas(1, 1);
        gl = canvas.getContext('webgl2', {
          alpha: false, antialias: false, depth: false, stencil: false,
          premultipliedAlpha: false, preserveDrawingBuffer: false,
          powerPreference: 'high-performance'
        });
      }
      if (!gl && typeof document !== 'undefined' && typeof document.createElement === 'function') {
        canvas = document.createElement('canvas');
        gl = canvas.getContext('webgl2', {
          alpha: false, antialias: false, depth: false, stencil: false,
          premultipliedAlpha: false, preserveDrawingBuffer: false,
          powerPreference: 'high-performance'
        });
      }
    } catch {
      return null;
    }
    if (!gl) return null;
    try {
      return new TerrainChunkGpu({gl, canvas, field, material});
    } catch {
      return null;
    }
  }

  constructor({gl, canvas = null, field, material}) {
    if (!gl) throw new TypeError('TerrainChunkGpu needs a WebGL2 context');
    if (!field || typeof field.height !== 'function')
      throw new TypeError('TerrainChunkGpu needs an ElevationField');
    if (material == null) throw new TypeError('TerrainChunkGpu needs a terrain material');
    this.gl = gl;
    this.canvas = canvas;
    this.field = field;
    this.material = material;
    /** CPU builder for fallback chunks. */
    this.cpu = new TerrainChunkBuilder({field, material});
    /** True when the GPU path can no longer be used. */
    this.disabled = false;
    /** Number of chunks built by the CPU fallback. */
    this.fallbacks = 0;
    /** Last GPU error that forced a fallback, or null. */
    this.lastError = null;

    const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const maxDraw = gl.getParameter(gl.MAX_DRAW_BUFFERS);
    const maxAttach = gl.getParameter(gl.MAX_COLOR_ATTACHMENTS);
    if (!(maxTexture >= SLOT_W) || !(maxDraw >= 2) || !(maxAttach >= 2))
      throw new Error('Terrain GPU needs at least two render targets');

    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.DITHER);
    gl.colorMask(true, true, true, true);

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);

    this.heightTex = storage(gl, gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, SIZE, SIZE);
    this.maskTex = storage(gl, gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT, SIZE, SIZE);
    this.countTex = storage(gl, gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, SIZE, SIZE);
    this.prefixTex = storage(gl, gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, SIZE, SIZE);
    this.recordTex = storage(gl, gl.RG32UI, gl.RG_INTEGER, gl.UNSIGNED_INT, SLOT_W, SLOT_H);

    this.fbHeight = this.makeFramebuffer([this.heightTex]);
    this.fbLayer = this.makeFramebuffer([this.maskTex, this.countTex]);
    this.fbRecords = this.makeFramebuffer([this.recordTex]);

    const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
    try {
      this.heightProgram = link(gl, vertex, HEIGHT);
      this.layerProgram = link(gl, vertex, LAYER);
      this.recordProgram = link(gl, vertex, RECORD);
    } finally {
      gl.deleteShader(vertex);
    }
    this.heightOriginX = gl.getUniformLocation(this.heightProgram, 'uOriginX');
    this.heightOriginZ = gl.getUniformLocation(this.heightProgram, 'uOriginZ');
    this.heightPeriod = gl.getUniformLocation(this.heightProgram, 'uPeriod');
    this.layerBase = gl.getUniformLocation(this.layerProgram, 'uBase');
    this.recordBase = gl.getUniformLocation(this.recordProgram, 'uBase');
    this.recordTotal = gl.getUniformLocation(this.recordProgram, 'uTotal');
    gl.useProgram(this.layerProgram);
    gl.uniform1i(gl.getUniformLocation(this.layerProgram, 'uHeights'), 0);
    gl.useProgram(this.recordProgram);
    gl.uniform1i(gl.getUniformLocation(this.recordProgram, 'uHeights'), 0);
    gl.uniform1i(gl.getUniformLocation(this.recordProgram, 'uMasks'), 1);
    gl.uniform1i(gl.getUniformLocation(this.recordProgram, 'uPrefix'), 2);
    gl.useProgram(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this.heightWords = new Uint32Array(SIZE * SIZE);
    this.countWords = new Uint32Array(SIZE * SIZE);
    this.recordWords = new Uint32Array(SLOT_W * SLOT_H * 2);
    this.prefix = new Uint32Array(SIZE * SIZE);

    this.onLost = event => {
      event?.preventDefault?.();
      this.disabled = true;
    };
    canvas?.addEventListener?.('webglcontextlost', this.onLost);
  }

  /** Build one framebuffer that renders into the given integer textures. */
  makeFramebuffer(textures) {
    const gl = this.gl;
    const fb = gl.createFramebuffer();
    if (!fb) throw new Error('Terrain GPU could not create a framebuffer');
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    textures.forEach((entry, i) => {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, entry.tex, 0);
    });
    if (textures.length > 1) {
      gl.drawBuffers(textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    }
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw new Error('Terrain GPU framebuffer is incomplete');
    return fb;
  }

  /**
   * Build one 5 m terrain chunk (100 x 100 Plancks at 5 cm) on the GPU.
   * Returns the same record shape as `TerrainChunkBuilder.buildChunk`, with
   * the CPU builder taking over if the GPU path fails on this chunk.
   *
   * @param {number} cx horizontal chunk coordinate (wraps on CHUNK_SIDE)
   * @param {number} cz horizontal chunk coordinate (wraps on CHUNK_SIDE)
   * @returns {object} chunk record
   */
  buildChunk(cx, cz) {
    if (!Number.isInteger(cx) || !Number.isInteger(cz))
      throw new TypeError('Chunk coordinates must be integers');
    const wcx = wrap(cx, CHUNK_SIDE), wcz = wrap(cz, CHUNK_SIDE);
    if (this.disabled) return this.fallback(wcx, wcz);
    try {
      const record = this.gpuBuild(wcx, wcz);
      return record ?? this.fallback(wcx, wcz);
    } catch (error) {
      this.disabled = true;
      this.lastError = error;
      return this.fallback(wcx, wcz);
    }
  }

  /** Build one chunk with the CPU builder and count the fallback. */
  fallback(wcx, wcz) {
    this.fallbacks++;
    return this.cpu.buildChunk(wcx, wcz);
  }

  /** GPU build of one chunk; returns null when the layer needs the CPU. */
  gpuBuild(wcx, wcz) {
    const gl = this.gl;
    const x = wcx * CHUNK, z = wcz * CHUNK;

    // 1. Heights: one fragment per 5 cm column.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbHeight);
    gl.viewport(0, 0, SIZE, SIZE);
    gl.useProgram(this.heightProgram);
    gl.uniform1i(this.heightOriginX, x);
    gl.uniform1i(this.heightOriginZ, z);
    gl.uniform1i(this.heightPeriod, this.field.period);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels(0, 0, SIZE, SIZE, gl.RED_INTEGER, gl.UNSIGNED_INT, this.heightWords);
    this.checkError();

    const heights = new Int32Array(SIZE * SIZE);
    let low = Infinity, high = -Infinity, solid = 0;
    for (let n = 0; n < heights.length; n++) {
      const h = this.heightWords[n] - HEIGHT_BIAS;
      heights[n] = h;
      if (h < low) low = h;
      if (h > high) high = h;
      solid += h + LIMIT;
    }

    const cyLow = -Math.floor(LIMIT / CHUNK);
    const cyHigh = Math.min(Math.floor(LIMIT / CHUNK) - 1, Math.floor((high - 1) / CHUNK));
    const layers = [], mixels = [];
    let volume = 0;
    for (let cy = cyLow; cy <= cyHigh; cy++) {
      const base = cy * CHUNK;
      if (base + CHUNK <= low) {
        const mixel = new Mixel(x, base, z, CHUNK, CHUNK, CHUNK, this.material);
        layers.push({cy, base, full: true, mixels: [mixel]});
        mixels.push(mixel);
        volume += mixel.volume;
        continue;
      }
      const layerMixels = this.packLayer(base, x, z);
      if (layerMixels === null) return null;
      if (!layerMixels.length) continue;
      layers.push({cy, base, full: false, mixels: layerMixels});
      for (const mixel of layerMixels) {
        mixels.push(mixel);
        volume += mixel.volume;
      }
    }
    if (volume !== solid)
      throw new Error(`Terrain GPU volume mismatch: ${volume} != ${solid}`);
    return {
      key: chunkId(wcx, wcz), cx: wcx, cz: wcz, edge: CHUNK, x, z, heights,
      low, high,
      base: cyLow * CHUNK,
      layers, mixels
    };
  }

  /**
   * Pack one surface layer on the GPU: anchor pass, prefix sum, record pass.
   * Returns Mixel records, an empty array for an empty layer, or null when
   * the layer has more Mixels than the slot texture holds.
   */
  packLayer(base, x, z) {
    const gl = this.gl;

    // Pass A: per-column anchor mask and count.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbLayer);
    gl.viewport(0, 0, SIZE, SIZE);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.useProgram(this.layerProgram);
    gl.uniform1i(this.layerBase, base);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.heightTex.tex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readBuffer(gl.COLOR_ATTACHMENT1);
    gl.readPixels(0, 0, SIZE, SIZE, gl.RED_INTEGER, gl.UNSIGNED_INT, this.countWords);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);

    // CPU prefix sum gives every anchor a flat slot.
    const prefix = this.prefix;
    let total = 0;
    for (let c = 0; c < SIZE * SIZE; c++) {
      prefix[c] = total;
      total += this.countWords[c];
    }
    if (total === 0) return [];
    if (total > SLOT_CAPACITY) return null;

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.prefixTex.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SIZE, SIZE, gl.RED_INTEGER, gl.UNSIGNED_INT, prefix);

    // Pass B: one fragment per slot measures its Mixel.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbRecords);
    gl.viewport(0, 0, SLOT_W, SLOT_H);
    gl.useProgram(this.recordProgram);
    gl.uniform1i(this.recordBase, base);
    gl.uniform1i(this.recordTotal, total);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.heightTex.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex.tex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.prefixTex.tex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const rows = Math.ceil(total / SLOT_W);
    gl.readPixels(0, 0, SLOT_W, rows, gl.RG_INTEGER, gl.UNSIGNED_INT, this.recordWords);
    this.checkError();

    const out = [];
    for (let n = 0; n < total; n++) {
      const a = this.recordWords[n * 2], l = this.recordWords[n * 2 + 1];
      const x0 = a & 255, z0 = (a >>> 8) & 255;
      const y = (a >>> 16) & 255, w = (a >>> 24) & 255;
      if (x0 + w > SIZE || z0 + l > SIZE || w < 1 || l < 1 || y >= SIZE)
        throw new Error('Terrain GPU produced an invalid Mixel record');
      out.push(new Mixel(x + x0, base + y, z + z0, w, 1, l, this.material));
    }
    return out;
  }

  /** Throw when the GL context reports an error after a pass. */
  checkError() {
    const error = this.gl.getError();
    if (error !== this.gl.NO_ERROR) throw new Error('Terrain GPU error ' + error);
  }

  /** Release the GPU context objects and stop using the GPU path. */
  dispose() {
    this.disabled = true;
    const gl = this.gl;
    this.canvas?.removeEventListener?.('webglcontextlost', this.onLost);
    for (const fb of [this.fbHeight, this.fbLayer, this.fbRecords]) gl.deleteFramebuffer(fb);
    for (const entry of [this.heightTex, this.maskTex, this.countTex, this.prefixTex, this.recordTex])
      gl.deleteTexture(entry.tex);
    for (const program of [this.heightProgram, this.layerProgram, this.recordProgram])
      gl.deleteProgram(program);
    gl.deleteVertexArray(this.vao);
  }
}
