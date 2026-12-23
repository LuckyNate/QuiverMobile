/**
 * TerrainChunkGpu — builds one full-resolution 10 cm terrain chunk on the GPU.
 *
 * The chunk builder runs on the Android (and desktop) GPU through a WebGL2
 * fragment-shader pipeline in an offscreen canvas. It produces the exact same
 * chunk record as the CPU `TerrainChunkBuilder`: the 100 x 100 column heights
 * in Plancks, the full-support layer Mixels and the surface layer Mixels.
 * Nothing is drawn and no mesh is built: the GPU writes integer textures and
 * the record is read back into the shared World.
 *
 * Every piece of the pipeline is an object with one job:
 *
 *   GpuProgram        compiles and links one shader pair, caches uniforms
 *   GpuTexture        one NEAREST/CLAMP integer storage texture
 *   GpuFramebuffer    one framebuffer that renders into its textures (MRT)
 *   GpuPass           base class: bind target, viewport, use program, draw
 *   HeightFieldPass   evaluates the shared ElevationField for 100 x 100 columns
 *   HeightStatsPass   GPU reduction: lowest height, highest height, solid volume
 *   AnchorPass        per-column anchor mask (4 x 32 bits) + anchor count (MRT)
 *   PrefixScanPass    GPU parallel exclusive prefix sum over the anchor counts
 *   RecordPass        one fragment per Mixel slot measures its Mixel
 *   TerrainChunkGpu   owns the resources, runs the passes, checks and falls back
 *
 * Pipeline for one 10 m chunk (100 x 100 Plancks at 10 cm)
 * ------------------------------------------------------
 *   1. HeightFieldPass: one fragment per 10 cm column evaluates the shared
 *      ElevationField formula in GLSL (integer lattice hash, smooth noise,
 *      periodic waves, Planck rounding) and writes `height + HEIGHT_BIAS` to a
 *      100 x 100 R32UI texture. GPU float math can round a height one Planck
 *      (10 cm) away from the CPU double field on rare columns.
 *   2. HeightStatsPass (GPU reduction): one fragment per row folds the 100
 *      columns of that row into (min, max, solid volume); one fragment folds
 *      the 100 row results into the chunk totals. The CPU reads 3 words
 *      instead of scanning 10,000 heights.
 *   3. For each layer the surface crosses:
 *      a. AnchorPass: every column finds the horizontal runs it starts at
 *         each level of the layer; a run that repeats the run above is not a
 *         new Mixel. It writes a per-column anchor bitmask (levels 0..99 in
 *         four 32-bit words) and the anchor count of the column.
 *      b. PrefixScanPass (GPU parallel scan): one fragment per column writes
 *         the exclusive prefix of its row and the row total; one fragment per
 *         row writes the exclusive prefix of that row; one extra row (SIZE)
 *         writes the grand total. The CPU reads only the grand total (4 bytes).
 *      c. RecordPass: one fragment per Mixel slot finds its column from the
 *         prefix (binary search over the 2D prefix), reads the level from the
 *         bitmask and measures the Mixel: the run along X and the number of
 *         rows along Z that repeat the same run. Records come back as
 *         (x0 | z0<<8 | y<<16 | w<<24, l) and become `Mixel` objects.
 *   4. Full-support layers below the lowest column are one full-chunk Mixel
 *      each on the CPU from the same heights. The total Mixel volume must
 *      equal the solid volume the GPU computed from the heights; if anything
 *      is off (slot capacity, context loss, shader error, custom field, volume
 *      mismatch) the builder falls back to the CPU builder for that chunk.
 *
 * Parallel work stays on the GPU: the prefix sum, the height reduction and
 * the per-Mixel measurement all run as fragment shaders. Only the final
 * record list is packed into JavaScript `Mixel` objects on the CPU.
 *
 * All sizes, biases and texture layouts come from `terrain-spec.js`.
 */
import {CHUNK_SIDE, LIMIT, PER_METER, wrap} from './planck.js';
import {Mixel} from './mixel.js';
import {ElevationField} from './elevation-field.js';
import {TerrainChunkBuilder, createChunkRecord} from './terrain-chunk.js';
import {
  HEIGHT_BIAS, HEIGHT_FIELD, FIRST_LAYER, LAST_LAYER, CHUNK_PLANCKS,
  CHUNK_COLUMNS, CHUNK_COLUMN_COUNT,
  ANCHOR_WORDS, SLOT_TEXTURE_WIDTH, SLOT_TEXTURE_HEIGHT, SLOT_CAPACITY
} from './terrain-spec.js';

const SIZE = CHUNK_COLUMNS; // 100 columns and 100 layers per chunk edge

/** Format a JS number as a GLSL float literal (integer values get ".0"). */
const glf = value => Number.isInteger(value) ? `${value}.0` : String(value);

// ---------------------------------------------------------------------------
// Shader sources
// ---------------------------------------------------------------------------

/** Fullscreen triangle from gl_VertexID; no vertex buffer is needed. */
const FULLSCREEN_VERTEX = `#version 300 es
void main(){
 vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 gl_Position=vec4(p*2.-1.,0.,1.);
}`;

// Height field terms for the shared ElevationField formula, in the same order
// as elevation-field.js adds them.
const HEIGHT_WAVES = HEIGHT_FIELD.waves
  .map(w => `${glf(w.amplitude)}*${w.fn}(a*${glf(w.aScale)}+b*${glf(w.bScale)})`)
  .join('+');
const HEIGHT_OCTAVES = HEIGHT_FIELD.octaves
  .map(o => `${glf(o.amplitude)}*vnoise(x,z,${o.cells},period)`)
  .join('+');

// One 10 cm column of the shared ElevationField: same lattice hash, noise
// octaves, periodic waves and Planck rounding as elevation-field.js.
const HEIGHT_FRAGMENT = `#version 300 es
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
 float h=${glf(HEIGHT_FIELD.base)}+${HEIGHT_WAVES}+${HEIGHT_OCTAVES};
 int height=int(floor(h*${glf(PER_METER)}+0.5));
 value=uint(height+${HEIGHT_BIAS});
}`;

// Height stats: fold each row of the height texture into (min, max, solid).
const ROW_STATS_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uHeights;
const int SIZE=${SIZE};
const int BIAS=${HEIGHT_BIAS};
const int LOWEST=${-LIMIT};
layout(location=0) out uvec4 row;
void main(){
 int z=int(gl_FragCoord.x);
 int lo=0x7fffffff,hi=-0x7fffffff;
 uint solid=0u;
 for(int x=0;x<SIZE;x++){
  int h=int(texelFetch(uHeights,ivec2(x,z),0).r)-BIAS;
  if(h<lo)lo=h;
  if(h>hi)hi=h;
  solid+=uint(h-LOWEST);
 }
 row=uvec4(uint(lo+BIAS),uint(hi+BIAS),solid,0u);
}`;

// Height stats: fold the row results into the chunk totals.
const TOTAL_STATS_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uRows;
const int SIZE=${SIZE};
layout(location=0) out uvec4 total;
void main(){
 int lo=0x7fffffff,hi=-0x7fffffff;
 uint solid=0u;
 for(int z=0;z<SIZE;z++){
  uvec4 r=texelFetch(uRows,ivec2(z,0),0);
  int a=int(r.r),b=int(r.g);
  if(a<lo)lo=a;
  if(b>hi)hi=b;
  solid+=r.b;
 }
 total=uvec4(uint(lo),uint(hi),solid,0u);
}`;

// Shared by the chunk passes: reads layer-local column levels from the height
// texture, clamped to [0, SIZE].
const CHUNK_COMMON = `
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

// Anchor bitmask lines: level y sets bit (y - word*32) in word `word`.
const ANCHOR_BITS = Array.from({length: ANCHOR_WORDS}, (_, i) => {
  const low = i * 32, high = low + 32;
  if (i === 0) return `if(y<${high})w0|=1u<<uint(y);`;
  if (i === ANCHOR_WORDS - 1) return `else w${i}|=1u<<uint(y-${low});`;
  return `else if(y<${high})w${i}|=1u<<uint(y-${low});`;
}).join('\n   ');

// Anchor pass: for every column, mark the layer levels where a Mixel starts.
const ANCHOR_FRAGMENT = `#version 300 es
${CHUNK_COMMON}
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
   ${ANCHOR_BITS}
  }
 }
 maskOut=uvec4(w0,w1,w2,w3);
 countOut=count;
}`;

// Row scan: exclusive prefix of the anchor counts within one row (fixed z)
// and the row total, written to two render targets.
const ROW_SCAN_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uCounts;
const int SIZE=${SIZE};
layout(location=0) out uint prefixOut;
layout(location=1) out uint rowSumOut;
void main(){
 int x=int(gl_FragCoord.x),z=int(gl_FragCoord.y);
 uint before=0u,total=0u;
 for(int i=0;i<SIZE;i++){
  uint c=texelFetch(uCounts,ivec2(i,z),0).r;
  if(i<x)before+=c;
  total+=c;
 }
 prefixOut=before;
 rowSumOut=total;
}`;

// Row offsets: exclusive prefix of the row totals. Viewport is 1 x (SIZE + 1):
// row z < SIZE holds the offset of row z, row SIZE holds the grand total.
const ROW_OFFSET_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uRowSums;
const int SIZE=${SIZE};
layout(location=0) out uint value;
void main(){
 int z=int(gl_FragCoord.y);
 int end=z<SIZE?z:SIZE;
 uint sum=0u;
 for(int k=0;k<end;k++)sum+=texelFetch(uRowSums,ivec2(0,k),0).r;
 value=sum;
}`;

// Select the 32-bit anchor word that holds level `i`.
const MASK_WORD = (() => {
  const names = ['x', 'y', 'z', 'w'];
  let expr = `mask.${names[ANCHOR_WORDS - 1]}`;
  for (let i = ANCHOR_WORDS - 2; i >= 0; i--)
    expr = `i<${(i + 1) * 32}?mask.${names[i]}:(${expr})`;
  return expr;
})();

// Record pass: one fragment per Mixel slot measures the Mixel of its anchor.
const RECORD_FRAGMENT = `#version 300 es
${CHUNK_COMMON}
uniform usampler2D uHeights;
uniform usampler2D uMasks;
uniform usampler2D uPrefixRow;
uniform usampler2D uRowOffset;
uniform int uTotal;
layout(location=0) out uvec2 value;
uint globalPrefix(int c){
 int x=c%SIZE,z=c/SIZE;
 return texelFetch(uRowOffset,ivec2(0,z),0).r+texelFetch(uPrefixRow,ivec2(x,z),0).r;
}
void main(){
 int s=int(gl_FragCoord.x)+${SLOT_TEXTURE_WIDTH}*int(gl_FragCoord.y);
 if(s>=uTotal){value=uvec2(0u,0u);return;}
 int lo=0,hi=SIZE*SIZE;
 while(lo+1<hi){
  int mid=(lo+hi)>>1;
  if(globalPrefix(mid)<=uint(s))lo=mid;else hi=mid;
 }
 int c=lo,x0=c%SIZE,z0=c/SIZE;
 int r=s-int(globalPrefix(c));
 uvec4 mask=texelFetch(uMasks,ivec2(x0,z0),0);
 int y=-1,seen=0;
 for(int i=0;i<SIZE;i++){
  uint word=${MASK_WORD};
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
 value=uvec2(uint(x0)|(uint(z0)<<8)|(uint(y)<<16)|(uint(w)<<24),uint(l));
}`;

// ---------------------------------------------------------------------------
// GPU resource wrappers
// ---------------------------------------------------------------------------

/** Compile one shader stage and throw with a labelled GLSL log on failure. */
function compileShader(gl, type, source, label) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error(`${label}: could not create a shader`);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'unknown error';
    gl.deleteShader(shader);
    throw new Error(`${label} shader compile failed: ${log}`);
  }
  return shader;
}

/** One linked GLSL program with lazy uniform lookup. */
class GpuProgram {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {WebGLShader} vertex precompiled fullscreen vertex shader
   * @param {string} source fragment shader source
   * @param {string} label name used in error messages
   */
  constructor(gl, vertex, source, label) {
    this.gl = gl;
    this.label = label;
    const fragment = compileShader(gl, gl.FRAGMENT_SHADER, source, label);
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(fragment);
      throw new Error(`${label}: could not create a program`);
    }
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? 'unknown error';
      gl.deleteProgram(program);
      throw new Error(`${label} program link failed: ${log}`);
    }
    this.program = program;
    this.locations = new Map();
  }

  /** Uniform location by name (cached). */
  uniform(name) {
    if (!this.locations.has(name))
      this.locations.set(name, this.gl.getUniformLocation(this.program, name));
    return this.locations.get(name);
  }

  /** Make this program the current one. */
  use() { this.gl.useProgram(this.program); }

  /** Set one integer uniform (the program must be current). */
  setInt(name, value) { this.gl.uniform1i(this.uniform(name), value); }

  dispose() { this.gl.deleteProgram(this.program); }
}

/** One integer storage texture with NEAREST sampling and clamped edges. */
class GpuTexture {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {object} layout {internalFormat, format, type, width, height, name}
   */
  constructor(gl, {internalFormat, format, type, width, height, name}) {
    this.gl = gl;
    this.name = name;
    this.width = width;
    this.height = height;
    const tex = gl.createTexture();
    if (!tex) throw new Error(`Terrain GPU could not create texture ${name}`);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, width, height);
    this.tex = tex;
  }

  /** Bind this texture to a sampler unit. */
  bind(unit) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
  }

  dispose() { this.gl.deleteTexture(this.tex); }
}

/** One framebuffer rendering into one texture or a set of MRT textures. */
class GpuFramebuffer {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {GpuTexture[]} textures colour attachments in location order
   * @param {string} name name used in error messages
   */
  constructor(gl, textures, name) {
    this.gl = gl;
    this.name = name;
    const fb = gl.createFramebuffer();
    if (!fb) throw new Error(`Terrain GPU could not create framebuffer ${name}`);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    textures.forEach((texture, i) =>
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, texture.tex, 0));
    if (textures.length > 1)
      gl.drawBuffers(textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteFramebuffer(fb);
      throw new Error(`Terrain GPU framebuffer ${name} is incomplete`);
    }
    this.fb = fb;
  }

  bind() { this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, this.fb); }

  /** Select which colour attachment `readPixels` reads. */
  readBuffer(index = 0) { this.gl.readBuffer(this.gl.COLOR_ATTACHMENT0 + index); }

  dispose() { this.gl.deleteFramebuffer(this.fb); }
}

/** Base class for a fullscreen fragment pass with one shader program. */
class GpuPass {
  constructor(gl, vertex, fragment, label) {
    this.gl = gl;
    this.label = label;
    this.program = new GpuProgram(gl, vertex, fragment, label);
  }

  /** Bind the render target, set the viewport and make the program current. */
  begin(target, width, height) {
    const gl = this.gl;
    target.bind();
    gl.viewport(0, 0, width, height);
    this.program.use();
  }

  /** Bind a sampler uniform to a texture unit and bind the texture there. */
  sample(unit, name, texture) {
    this.program.setInt(name, unit);
    texture.bind(unit);
  }

  /** Draw the fullscreen triangle. */
  render() { this.gl.drawArrays(this.gl.TRIANGLES, 0, 3); }

  dispose() { this.program.dispose(); }
}

// ---------------------------------------------------------------------------
// Fragment passes
// ---------------------------------------------------------------------------

/** Height pass: one fragment per 10 cm column writes height + HEIGHT_BIAS. */
class HeightFieldPass extends GpuPass {
  constructor(gl, vertex) {
    super(gl, vertex, HEIGHT_FRAGMENT, 'HeightFieldPass');
    this.originX = this.program.uniform('uOriginX');
    this.originZ = this.program.uniform('uOriginZ');
    this.period = this.program.uniform('uPeriod');
  }

  run(target, x, z, period) {
    const gl = this.gl;
    this.begin(target, SIZE, SIZE);
    gl.uniform1i(this.originX, x);
    gl.uniform1i(this.originZ, z);
    gl.uniform1i(this.period, period);
    this.render();
  }
}

/** GPU reduction of the heights: low, high and solid volume in 3 words. */
class HeightStatsPass {
  constructor(gl, vertex) {
    this.gl = gl;
    this.rowProgram = new GpuProgram(gl, vertex, ROW_STATS_FRAGMENT, 'HeightRowStats');
    this.totalProgram = new GpuProgram(gl, vertex, TOTAL_STATS_FRAGMENT, 'HeightTotalStats');
    this.rowHeights = this.rowProgram.uniform('uHeights');
    this.totalRows = this.totalProgram.uniform('uRows');
    this.words = new Uint32Array(4);
  }

  /**
   * Fold the height texture row by row, then fold the rows into the chunk
   * totals, and read back {low, high, solid}.
   */
  run({rowTarget, totalTarget, heights, rows}) {
    const gl = this.gl;
    rowTarget.bind();
    gl.viewport(0, 0, SIZE, 1);
    this.rowProgram.use();
    gl.uniform1i(this.rowHeights, 0);
    heights.bind(0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    totalTarget.bind();
    gl.viewport(0, 0, 1, 1);
    this.totalProgram.use();
    gl.uniform1i(this.totalRows, 0);
    rows.bind(0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    totalTarget.readBuffer(0);
    gl.readPixels(0, 0, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, this.words);
    return {
      low: this.words[0] - HEIGHT_BIAS,
      high: this.words[1] - HEIGHT_BIAS,
      solid: this.words[2]
    };
  }

  dispose() {
    this.rowProgram.dispose();
    this.totalProgram.dispose();
  }
}

/** Anchor pass: per-column anchor bitmask (RT0) and anchor count (RT1). */
class AnchorPass extends GpuPass {
  constructor(gl, vertex) {
    super(gl, vertex, ANCHOR_FRAGMENT, 'AnchorPass');
    this.base = this.program.uniform('uBase');
    this.heights = this.program.uniform('uHeights');
  }

  run(target, heights, base) {
    const gl = this.gl;
    this.begin(target, SIZE, SIZE);
    gl.uniform1i(this.base, base);
    this.sample(0, 'uHeights', heights);
    this.render();
  }
}

/** GPU parallel exclusive prefix sum over the anchor counts of one layer. */
class PrefixScanPass {
  constructor(gl, vertex) {
    this.gl = gl;
    this.rowProgram = new GpuProgram(gl, vertex, ROW_SCAN_FRAGMENT, 'PrefixRowScan');
    this.offsetProgram = new GpuProgram(gl, vertex, ROW_OFFSET_FRAGMENT, 'PrefixRowOffset');
    this.rowCounts = this.rowProgram.uniform('uCounts');
    this.offsetSums = this.offsetProgram.uniform('uRowSums');
    this.totalWords = new Uint32Array(1);
  }

  /**
   * Scan the counts: row prefixes + row sums, then row offsets + grand total.
   * Reads back only the grand total (one 32-bit word).
   * @returns {number} total number of Mixel slots in this layer
   */
  run({scanTarget, offsetTarget, counts, rowSums}) {
    const gl = this.gl;
    scanTarget.bind();
    gl.viewport(0, 0, SIZE, SIZE);
    this.rowProgram.use();
    gl.uniform1i(this.rowCounts, 0);
    counts.bind(0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    offsetTarget.bind();
    gl.viewport(0, 0, 1, SIZE + 1);
    this.offsetProgram.use();
    gl.uniform1i(this.offsetSums, 0);
    rowSums.bind(0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    offsetTarget.readBuffer(0);
    gl.readPixels(0, SIZE, 1, 1, gl.RED_INTEGER, gl.UNSIGNED_INT, this.totalWords);
    return this.totalWords[0];
  }

  dispose() {
    this.rowProgram.dispose();
    this.offsetProgram.dispose();
  }
}

/** Record pass: one fragment per Mixel slot measures its Mixel. */
class RecordPass extends GpuPass {
  constructor(gl, vertex) {
    super(gl, vertex, RECORD_FRAGMENT, 'RecordPass');
    this.base = this.program.uniform('uBase');
    this.total = this.program.uniform('uTotal');
    this.heights = this.program.uniform('uHeights');
    this.masks = this.program.uniform('uMasks');
    this.prefixRow = this.program.uniform('uPrefixRow');
    this.rowOffset = this.program.uniform('uRowOffset');
  }

  /**
   * Measure `total` Mixels into the slot texture and read the used rows back
   * into `words` as (packed address and width, length) pairs.
   */
  run(target, textures, base, total, words) {
    const gl = this.gl;
    this.begin(target, SLOT_TEXTURE_WIDTH, SLOT_TEXTURE_HEIGHT);
    gl.uniform1i(this.base, base);
    gl.uniform1i(this.total, total);
    gl.uniform1i(this.heights, 0); textures.heights.bind(0);
    gl.uniform1i(this.masks, 1); textures.masks.bind(1);
    gl.uniform1i(this.prefixRow, 2); textures.prefixRow.bind(2);
    gl.uniform1i(this.rowOffset, 3); textures.rowOffset.bind(3);
    this.render();
    const rows = Math.max(1, Math.ceil(total / SLOT_TEXTURE_WIDTH));
    target.readBuffer(0);
    gl.readPixels(0, 0, SLOT_TEXTURE_WIDTH, rows, gl.RG_INTEGER, gl.UNSIGNED_INT, words);
    return rows;
  }
}

// ---------------------------------------------------------------------------
// TerrainChunkGpu
// ---------------------------------------------------------------------------

/** WebGL2 context attributes for the private offscreen builder context. */
const CONTEXT_ATTRIBUTES = Object.freeze({
  alpha: false, antialias: false, depth: false, stencil: false,
  premultipliedAlpha: false, preserveDrawingBuffer: false,
  powerPreference: 'high-performance'
});

/**
 * Open the WebGL2 context of the private builder canvas. Tries an
 * OffscreenCanvas first and falls back to a detached document canvas. Returns
 * null when the platform has no WebGL2 canvas.
 * @returns {{canvas: object, gl: WebGL2RenderingContext}|null}
 */
function openBuilderContext() {
  const candidates = [];
  try {
    if (typeof OffscreenCanvas !== 'undefined') candidates.push(new OffscreenCanvas(1, 1));
  } catch {
    // No OffscreenCanvas on this platform.
  }
  try {
    if (typeof document !== 'undefined' && typeof document.createElement === 'function')
      candidates.push(document.createElement('canvas'));
  } catch {
    // No document canvas on this platform.
  }
  for (const canvas of candidates) {
    let gl = null;
    try {
      gl = canvas.getContext('webgl2', CONTEXT_ATTRIBUTES);
    } catch {
      gl = null;
    }
    if (gl) return {canvas, gl};
  }
  return null;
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
    const context = openBuilderContext();
    if (!context) return null;
    try {
      return new TerrainChunkGpu({gl: context.gl, canvas: context.canvas, field, material});
    } catch {
      return null;
    }
  }

  /**
   * @param {object} options
   * @param {WebGL2RenderingContext} options.gl WebGL2 context
   * @param {object} [options.canvas] canvas that owns the context
   * @param {ElevationField} options.field shared height field
   * @param {*} options.material terrain material occupant
   */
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
    if (!(maxTexture >= SLOT_TEXTURE_WIDTH) || !(maxDraw >= 2) || !(maxAttach >= 2))
      throw new Error('Terrain GPU needs at least two render targets');
    if (ANCHOR_WORDS * 32 < SIZE || ANCHOR_WORDS !== 4)
      throw new Error('Terrain GPU anchor mask layout does not cover the chunk levels');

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

    // 1. Integer storage textures for every intermediate result.
    const texture = (internalFormat, format, type, width, height, name) =>
      new GpuTexture(gl, {internalFormat, format, type, width, height, name});
    this.heightTex = texture(gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, SIZE, SIZE, 'heights');
    this.rowStatsTex = texture(gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT, SIZE, 1, 'rowStats');
    this.totalStatsTex = texture(gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 1, 1, 'totalStats');
    this.maskTex = texture(gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT, SIZE, SIZE, 'anchorMasks');
    this.countTex = texture(gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, SIZE, SIZE, 'anchorCounts');
    this.prefixRowTex = texture(gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, SIZE, SIZE, 'prefixRow');
    this.rowSumTex = texture(gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, SIZE, SIZE, 'rowSums');
    this.rowOffsetTex = texture(gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, 1, SIZE + 1, 'rowOffsets');
    this.recordTex = texture(gl.RG32UI, gl.RG_INTEGER, gl.UNSIGNED_INT,
      SLOT_TEXTURE_WIDTH, SLOT_TEXTURE_HEIGHT, 'records');

    // 2. One framebuffer per render target (MRT where a pass writes two).
    this.fbHeights = new GpuFramebuffer(gl, [this.heightTex], 'heights');
    this.fbRows = new GpuFramebuffer(gl, [this.rowStatsTex], 'rowStats');
    this.fbTotal = new GpuFramebuffer(gl, [this.totalStatsTex], 'totalStats');
    this.fbAnchors = new GpuFramebuffer(gl, [this.maskTex, this.countTex], 'anchors');
    this.fbScan = new GpuFramebuffer(gl, [this.prefixRowTex, this.rowSumTex], 'prefixScan');
    this.fbOffsets = new GpuFramebuffer(gl, [this.rowOffsetTex], 'rowOffsets');
    this.fbRecords = new GpuFramebuffer(gl, [this.recordTex], 'records');

    // 3. The passes, all linked with the shared fullscreen vertex shader.
    const vertex = compileShader(gl, gl.VERTEX_SHADER, FULLSCREEN_VERTEX, 'Fullscreen vertex');
    try {
      this.heightPass = new HeightFieldPass(gl, vertex);
      this.statsPass = new HeightStatsPass(gl, vertex);
      this.anchorPass = new AnchorPass(gl, vertex);
      this.scanPass = new PrefixScanPass(gl, vertex);
      this.recordPass = new RecordPass(gl, vertex);
    } finally {
      gl.deleteShader(vertex);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this.heightWords = new Uint32Array(CHUNK_COLUMN_COUNT);
    this.recordWords = new Uint32Array(SLOT_CAPACITY * 2);

    this.onLost = event => {
      event?.preventDefault?.();
      this.disabled = true;
    };
    canvas?.addEventListener?.('webglcontextlost', this.onLost);
  }

  /**
   * Build one 10 m terrain chunk (100 x 100 Plancks at 10 cm) on the GPU.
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

  /** GPU build of one chunk; returns null when a layer needs the CPU. */
  gpuBuild(wcx, wcz) {
    const gl = this.gl;
    const x = wcx * CHUNK_PLANCKS, z = wcz * CHUNK_PLANCKS;

    // 1. Heights on the GPU, then the GPU reduction of low, high and solid.
    this.heightPass.run(this.fbHeights, x, z, this.field.period);
    const {low, high, solid} = this.statsPass.run({
      rowTarget: this.fbRows, totalTarget: this.fbTotal,
      heights: this.heightTex, rows: this.rowStatsTex
    });
    this.fbHeights.bind();
    this.fbHeights.readBuffer(0);
    gl.readPixels(0, 0, SIZE, SIZE, gl.RED_INTEGER, gl.UNSIGNED_INT, this.heightWords);
    this.checkError();
    const heights = new Int32Array(CHUNK_COLUMN_COUNT);
    for (let n = 0; n < heights.length; n++) heights[n] = this.heightWords[n] - HEIGHT_BIAS;

    // 2. Layers from the world bottom up to the last layer that holds solid.
    const lastLayer = Math.min(LAST_LAYER, Math.floor((high - 1) / CHUNK_PLANCKS));
    const layers = [], mixels = [];
    let volume = 0;
    for (let cy = FIRST_LAYER; cy <= lastLayer; cy++) {
      const base = cy * CHUNK_PLANCKS;
      if (base + CHUNK_PLANCKS <= low) {
        // Every column is solid through the whole layer: one full-chunk prism.
        const mixel = new Mixel(x, base, z, CHUNK_PLANCKS, CHUNK_PLANCKS, CHUNK_PLANCKS, this.material);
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
    return createChunkRecord({wcx, wcz, heights, low, high, layers, mixels});
  }

  /**
   * Pack one surface layer on the GPU: anchor pass, GPU prefix scan, record
   * pass. Returns Mixel records, an empty array for an empty layer, or null
   * when the layer has more Mixels than the slot texture holds.
   */
  packLayer(base, x, z) {
    const gl = this.gl;
    this.anchorPass.run(this.fbAnchors, this.heightTex, base);
    const total = this.scanPass.run({
      scanTarget: this.fbScan, offsetTarget: this.fbOffsets,
      counts: this.countTex, rowSums: this.rowSumTex
    });
    if (total === 0) return [];
    if (total > SLOT_CAPACITY) return null;
    this.recordPass.run(this.fbRecords, {
      heights: this.heightTex, masks: this.maskTex,
      prefixRow: this.prefixRowTex, rowOffset: this.rowOffsetTex
    }, base, total, this.recordWords);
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
    for (const pass of [this.heightPass, this.statsPass, this.anchorPass, this.scanPass, this.recordPass])
      pass?.dispose?.();
    for (const fb of [this.fbHeights, this.fbRows, this.fbTotal, this.fbAnchors,
      this.fbScan, this.fbOffsets, this.fbRecords])
      fb?.dispose?.();
    for (const tex of [this.heightTex, this.rowStatsTex, this.totalStatsTex, this.maskTex,
      this.countTex, this.prefixRowTex, this.rowSumTex, this.rowOffsetTex, this.recordTex])
      tex?.dispose?.();
    gl.deleteVertexArray(this.vao);
  }
}
