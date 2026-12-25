/**
 * BoxelRenderer — OOP consumer of the boxel data pipeline: draws the
 * cubic-pixel terrain with one ray per sampling pixel.
 *
 * The generator is a one-way data pipeline (stage 1 curve -> stage 2 field ->
 * stage 3 tile -> stage 4 streamer). This class owns the WebGL program and
 * reads the frozen field record (stage 2); it never changes the field or asks
 * the streamer for tiles. The shader is built from the field's GLSL twin
 * (`fieldGlsl`), so the GPU and the CPU mirror evaluate the same curve and
 * material numbers. `render(pose, water)` also reads one frozen water render
 * snapshot (docs/WATER.md): up to `WATER_RENDER_BOXES` water boxes, tested
 * with a slab test in the same shader before the terrain hit. The same
 * snapshot also carries sand boxes (`kind: 'sand'`, their own `color`), drawn
 * as opaque coloured boxes; the sea is a set of anchored coarse boxel-water
 * boxes in the same snapshot (`sea: true`),
 * built around the camera by `BoxelWater.rebuildSea`: each sea box runs from
 * the world floor up to sea level, and a sea hit is tinted by the water depth
 * above the terrain. When the snapshot says the camera is underwater (inside
 * a water box or the sea volume), the shader skips the sea boxes and filters
 * the view blue-green, so the sea floor shows with its boxel grain.
 *
 * The world is a boxel height field populated on demand: a terrain curve
 * supplies the height (and optional tone) and nothing stores a 3D array. The
 * renderer bakes that curve into a square camera height map (`HEIGHT_MAP_*
 * constants`: `HEIGHT_MAP_TEXELS` RGBA8 texels, each two bytes of 16-bit
 * height at `HEIGHT_MAP_TEXEL_METRES` metres, re-centred on a
 * `HEIGHT_MAP_REBAKE_METRES` grid when the camera travels), then the shader
 * samples the map (`heightAt`) on every ray step, boxel column and gradient
 * instead of evaluating the noise per step. The map uses plain RGBA8 texels
 * and `texelFetch`, so every WebGL2 device can render and read it. The
 * analytic curve GLSL (`terrainHeight` from `fieldGlsl(field)`) bakes the map
 * and stays as the outside-map fallback, and the renderer checks every bake
 * against the CPU curve: a bad map is dropped and the analytic curve runs
 * instead. Rays march
 * the height with clearance-sized steps, then snap the hit to the exact boxel
 * of its level of detail:
 *
 *   level k cell edge = PLANCK_METRES * 2^k
 *   level k covers distance band k * LOD_LEVEL_METRES .. (k + 1) * LOD_LEVEL_METRES
 *
 * A Planck is the atomic volumetric spatial unit: one `PLANCK_METRES` cube. Level 0 hits
 * are true 1x1x1 Plancks for the first `LOD_LEVEL_METRES` metres. With
 * `LOD_LEVELS` 4 and `LOD_LEVEL_METRES` 15 the view is 60 m: level 1 is
 * 15..30 m, level 2 is 30..45 m and level 3 is 45..60 m (cells of 16, 32 and
 * 64 cm). From `BLUR_METRES` a distance blur fades the per-boxel grain out in
 * the same single pass; at `VIEW_METRES` the blur is complete. Aerial haze is a
 * normalized lerp from `HAZE_START_METRES` to `HAZE_METRES`, which completes
 * before the view edge. The ray march draws into one 2:1 sampling buffer and a
 * linear blit copies it to the 2:1 canvas; there is no screen-space blur pass.
 *
 * Solid boxels carry a `color` property (sRGB hex `0xRRGGBB`); the terrain
 * color rule in the field GLSL (`biomeMaterial`, `surfaceMaterial`,
 * `layerColor`) gives the boxel color and the shader draws that color
 * directly. There is no albedo table. The terrain is a patchwork of biome
 * cells about 1 km² each: grass in three tones (with small tone patches),
 * gravel, mud, moss, sand, snow or rock, plus a swamp basin of swamp mud and
 * swamp moss about sea level, with soil and stone layers below. Smooth hill
 * lighting from the curve gradient gives the hills form.
 *
 * Every hit keeps its boxel look: one material base colour per boxel and one
 * random brightness per boxel, with no dark contour seams. Distance blur
 * grows from `BLUR_METRES` and is complete at `VIEW_METRES`; at the far edge
 * the view uses the coarsest level with no grain, drawn in one pass. Aerial
 * haze is a normalized lerp from `HAZE_START_METRES` to `HAZE_METRES`.
 *
 * The sky follows `BoxelDayNight`: one real clock hour is one game day, with
 * midnight at the top of each hour and noon at half past. The renderer takes
 * the sun direction from the sky state (`uSun`), draws the sun and the moon
 * (opposite points on one orbit) as discs in the sky, and lights terrain,
 * water and sand from the sun by day and the moon by night; the haze colour
 * darkens with the night.
 *
 * Particle weather follows the terrain: `BoxelWeather` picks rain in the swamp
 * basin and snow on high snow ground; the renderer receives its state as
 * `weather` (`{rain, snow, time}`) in `render(pose, water, sky, weather)` and
 * the shader draws the streaks and flakes in the same single pass.
 *
 * Display and sampling are direct 2:1 settings (`DISPLAY_ASPECT` = long side :
 * short side) and the frame turns with the screen orientation: 2:1 wide in
 * landscape, 1:2 tall in portrait. The canvas is the chosen `SCREEN_SIZES`
 * long side and the ray march draws into an offscreen buffer of the chosen
 * `SAMPLING_SIZES` long side (short side is long / aspect), then one linear
 * blit copies it to the screen. The HUD buttons cycle both settings; there is
 * no automatic quality adaptation.
 */
import {
  PLANCK_METRES, LOD_LEVELS, LOD_LEVEL_METRES, VIEW_METRES,
  BLUR_METRES, HAZE_START_METRES, HAZE_METRES, WATER_COLOR, WATER_RENDER_BOXES,
  HEIGHT_MAP_TEXELS, HEIGHT_MAP_METRES, HEIGHT_MAP_REBAKE_METRES,
  HEIGHT_MAP_LOW_METRES, HEIGHT_MAP_SPAN_METRES, HEIGHT_MAP_CHECK_TOLERANCE_METRES,
  SUN_DISC_RADIANS, MOON_DISC_RADIANS, DISC_CORE_FACTOR,
  DAY_SUN_MIN, DAY_SUN_FULL, HAZE_COLOR, HAZE_NIGHT_COLOR,
  SKY_HORIZON_NIGHT, SKY_HORIZON_DAY, SKY_ZENITH_NIGHT, SKY_ZENITH_DAY,
  SKY_HORIZON_BLEND, SKY_ZENITH_BLEND_MIN, SKY_ZENITH_BLEND_MAX,
  SUNSET_GLOW_COLOR, SUNSET_GLOW_SUN_HEIGHT, SUNSET_GLOW_BAND, SUNSET_GLOW_STRENGTH,
  SUNSET_GLOW_SIDE_MIN, SUNSET_GLOW_SIDE_MAX, SUN_COLOR, MOON_COLOR,
  MOON_DISC_STRENGTH, MOON_GLOW_POWER, MOON_GLOW_STRENGTH, DISC_HORIZON_MIN, DISC_HORIZON_MAX,
  HILL_LIGHT_NIGHT_BASE, HILL_LIGHT_NIGHT_SUN, HILL_LIGHT_DAY_BASE, HILL_LIGHT_DAY_SUN,
  SEA_SHALLOW_COLOR, SEA_DEPTH_METRES, SEA_LIGHT_NIGHT_BASE, SEA_LIGHT_DAY_BASE,
  SEA_LIGHT_NIGHT_DIR, SEA_LIGHT_DAY_DIR,
  SAND_LIGHT_NIGHT_BASE, SAND_LIGHT_DAY_BASE, SAND_LIGHT_NIGHT_DIR, SAND_LIGHT_DAY_DIR,
  WATER_BOX_LIGHT_NIGHT_BASE, WATER_BOX_LIGHT_DAY_BASE, WATER_BOX_LIGHT_NIGHT_DIR, WATER_BOX_LIGHT_DAY_DIR,
  UNDERWATER_TINT, GRAIN_BRIGHTNESS, ROCK_BLOTCH_BASE, ROCK_BLOTCH_SWING, ROCK_BLOTCH_FREQUENCY,
  WEATHER_LIGHT_NIGHT, WEATHER_LIGHT_DAY,
  RAIN_LAYER_METRES, RAIN_CELL_METRES, RAIN_STREAK_METRES, RAIN_FALL_METRES_PER_SECOND,
  RAIN_WIND_METRES_PER_SECOND, RAIN_WIDTH, RAIN_TIP, RAIN_OPACITY, WEATHER_RAIN_COLOR,
  SNOW_LAYER_METRES, SNOW_CELL_METRES, SNOW_FALL_SPAN_METRES, SNOW_FALL_METRES_PER_SECOND, SNOW_DRIFT_METRES,
  SNOW_DRIFT_SPEED, SNOW_RADIUS, SNOW_OPACITY, WEATHER_SNOW_COLOR,
  ROCK_BLOTCH_SHIFT_X, ROCK_BLOTCH_SHIFT_Z,
  MARCH_STEPS, PROBE_STEPS, PROBE_CLEARANCE_CELLS, PROBE_STEP_CELLS,
  CAMERA_FOV_DEGREES, DISPLAY_ASPECT, SCREEN_SIZES, SAMPLING_SIZES,
  SCREEN_SIZE_DEFAULT, SAMPLING_SIZE_DEFAULT
} from '../engine/boxel/boxel-spec.js';
import {isTerrainField, fieldGlsl} from '../engine/boxel/terrain-field.js';
import {BoxelDayNight} from '../engine/boxel/boxel-day-night.js';
import {
  BoxelHeightSource, BoxelMarchSource, BoxelWaterSource, BoxelWeatherSource, BoxelMainSource
} from './boxel-shader-parts.js';

/** Sun used when the caller gives no sky state: noon, the highest sun. */
const NOON_SUN = new BoxelDayNight().sun(0.5);
const sunCos = Math.cos(SUN_DISC_RADIANS * DISC_CORE_FACTOR).toFixed(4);
const sunEdge = Math.cos(SUN_DISC_RADIANS).toFixed(4);
const moonCos = Math.cos(MOON_DISC_RADIANS * DISC_CORE_FACTOR).toFixed(4);
const moonEdge = Math.cos(MOON_DISC_RADIANS).toFixed(4);
/** GLSL float text for a spec number. */
const glslNum = (v, digits = 3) => Number(v).toFixed(digits);
/** GLSL vec3 text for a spec colour array. */
const glslVec3 = (c, digits = 3) => `vec3(${c.map(v => glslNum(v, digits)).join(', ')})`;
/** One GLSL const declaration per [type, name, value] entry. */
const glslConsts = entries => entries.map(([type, name, value]) =>
  `const ${type} ${name} = ${type === 'vec3' ? glslVec3(value) : type === 'vec2' ? `vec2(${value.map(v => glslNum(v)).join(', ')})` : type === 'int' ? value : glslNum(value)};`).join('\n');

const VERTEX = `#version 300 es
void main(){
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/** Linear blit from the sampling buffer to the screen buffer. */
const BLIT_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uRes;
out vec4 outColor;
void main(){
  outColor = vec4(texture(uTex, gl_FragCoord.xy / uRes).rgb, 1.0);
}`;

export const boxelFragmentSource = (field, planck = PLANCK_METRES) => {
  const slope = field.marchSlope;
  return `#version 300 es
precision highp float;
precision highp int;

uniform vec3 uCam;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uFwd;
uniform vec2 uTan;
uniform vec2 uRes;
uniform vec3 uSun;
uniform vec4 uWeather;
uniform highp sampler2D uHeightMap;
uniform vec2 uMapOrigin;
uniform float uMapMetres;
uniform int uMapReady;

out vec4 outColor;

const float P = ${planck.toPrecision(12)};
const int LEVELS = ${LOD_LEVELS};
const float LOD_STEP = ${LOD_LEVEL_METRES.toFixed(2)};
const float VIEW = ${VIEW_METRES.toFixed(1)};
const float BLUR = ${BLUR_METRES.toFixed(1)};
const float HAZE_START = ${HAZE_START_METRES.toFixed(1)};
const float HAZE_END = ${HAZE_METRES.toFixed(1)};
const float SLOPE = ${Number(slope).toFixed(4)};
const float SUN_EDGE = ${sunEdge};
const float SUN_CORE = ${sunCos};
const float MOON_EDGE = ${moonEdge};
const float MOON_CORE = ${moonCos};
${glslConsts([
  ['float', 'DAY_SUN_MIN', DAY_SUN_MIN], ['float', 'DAY_SUN_FULL', DAY_SUN_FULL],
  ['vec3', 'HAZE', HAZE_COLOR], ['vec3', 'HAZE_NIGHT', HAZE_NIGHT_COLOR],
  ['vec3', 'SKY_HORIZON_NIGHT', SKY_HORIZON_NIGHT], ['vec3', 'SKY_HORIZON_DAY', SKY_HORIZON_DAY],
  ['vec3', 'SKY_ZENITH_NIGHT', SKY_ZENITH_NIGHT], ['vec3', 'SKY_ZENITH_DAY', SKY_ZENITH_DAY],
  ['float', 'SKY_HORIZON_BLEND', SKY_HORIZON_BLEND],
  ['float', 'SKY_ZENITH_BLEND_MIN', SKY_ZENITH_BLEND_MIN], ['float', 'SKY_ZENITH_BLEND_MAX', SKY_ZENITH_BLEND_MAX],
  ['vec3', 'SUNSET_GLOW', SUNSET_GLOW_COLOR],
  ['float', 'SUNSET_GLOW_SUN_HEIGHT', SUNSET_GLOW_SUN_HEIGHT], ['float', 'SUNSET_GLOW_BAND', SUNSET_GLOW_BAND],
  ['float', 'SUNSET_GLOW_STRENGTH', SUNSET_GLOW_STRENGTH],
  ['float', 'SUNSET_GLOW_SIDE_MIN', SUNSET_GLOW_SIDE_MIN], ['float', 'SUNSET_GLOW_SIDE_MAX', SUNSET_GLOW_SIDE_MAX],
  ['vec3', 'SUN_COLOR', SUN_COLOR], ['vec3', 'MOON_COLOR', MOON_COLOR],
  ['float', 'MOON_DISC_STRENGTH', MOON_DISC_STRENGTH], ['float', 'MOON_GLOW_POWER', MOON_GLOW_POWER],
  ['float', 'MOON_GLOW_STRENGTH', MOON_GLOW_STRENGTH],
  ['float', 'DISC_HORIZON_MIN', DISC_HORIZON_MIN], ['float', 'DISC_HORIZON_MAX', DISC_HORIZON_MAX],
  ['float', 'HILL_LIGHT_NIGHT_BASE', HILL_LIGHT_NIGHT_BASE], ['float', 'HILL_LIGHT_NIGHT_SUN', HILL_LIGHT_NIGHT_SUN],
  ['float', 'HILL_LIGHT_DAY_BASE', HILL_LIGHT_DAY_BASE], ['float', 'HILL_LIGHT_DAY_SUN', HILL_LIGHT_DAY_SUN],
  ['vec3', 'SEA_SHALLOW_COLOR', SEA_SHALLOW_COLOR], ['float', 'SEA_DEPTH_METRES', SEA_DEPTH_METRES],
  ['float', 'SEA_LIGHT_NIGHT_BASE', SEA_LIGHT_NIGHT_BASE], ['float', 'SEA_LIGHT_DAY_BASE', SEA_LIGHT_DAY_BASE],
  ['float', 'SEA_LIGHT_NIGHT_DIR', SEA_LIGHT_NIGHT_DIR], ['float', 'SEA_LIGHT_DAY_DIR', SEA_LIGHT_DAY_DIR],
  ['float', 'SAND_LIGHT_NIGHT_BASE', SAND_LIGHT_NIGHT_BASE], ['float', 'SAND_LIGHT_DAY_BASE', SAND_LIGHT_DAY_BASE],
  ['float', 'SAND_LIGHT_NIGHT_DIR', SAND_LIGHT_NIGHT_DIR], ['float', 'SAND_LIGHT_DAY_DIR', SAND_LIGHT_DAY_DIR],
  ['float', 'WATER_BOX_LIGHT_NIGHT_BASE', WATER_BOX_LIGHT_NIGHT_BASE], ['float', 'WATER_BOX_LIGHT_DAY_BASE', WATER_BOX_LIGHT_DAY_BASE],
  ['float', 'WATER_BOX_LIGHT_NIGHT_DIR', WATER_BOX_LIGHT_NIGHT_DIR], ['float', 'WATER_BOX_LIGHT_DAY_DIR', WATER_BOX_LIGHT_DAY_DIR],
  ['vec3', 'UNDERWATER_TINT', UNDERWATER_TINT], ['float', 'GRAIN_BRIGHTNESS', GRAIN_BRIGHTNESS],
  ['float', 'ROCK_BLOTCH_BASE', ROCK_BLOTCH_BASE], ['float', 'ROCK_BLOTCH_SWING', ROCK_BLOTCH_SWING],
  ['float', 'ROCK_BLOTCH_FREQUENCY', ROCK_BLOTCH_FREQUENCY],
  ['vec2', 'ROCK_BLOTCH_SHIFT', [ROCK_BLOTCH_SHIFT_X, ROCK_BLOTCH_SHIFT_Z]],
  ['int', 'MARCH_STEPS', MARCH_STEPS], ['int', 'PROBE_STEPS', PROBE_STEPS],
  ['float', 'PROBE_CLEARANCE', PROBE_CLEARANCE_CELLS], ['float', 'PROBE_MIN_STEP', PROBE_STEP_CELLS],
  ['float', 'WEATHER_LIGHT_NIGHT', WEATHER_LIGHT_NIGHT], ['float', 'WEATHER_LIGHT_DAY', WEATHER_LIGHT_DAY],
  ['vec3', 'WEATHER_RAIN_COLOR', WEATHER_RAIN_COLOR], ['vec3', 'WEATHER_SNOW_COLOR', WEATHER_SNOW_COLOR],
  ['vec2', 'RAIN_WIND', RAIN_WIND_METRES_PER_SECOND],
  ['float', 'RAIN_LAYER', RAIN_LAYER_METRES], ['float', 'RAIN_CELL', RAIN_CELL_METRES],
  ['float', 'RAIN_STREAK', RAIN_STREAK_METRES], ['float', 'RAIN_FALL', RAIN_FALL_METRES_PER_SECOND],
  ['float', 'RAIN_WIDTH', RAIN_WIDTH], ['float', 'RAIN_TIP', RAIN_TIP], ['float', 'RAIN_OPACITY', RAIN_OPACITY],
  ['float', 'SNOW_LAYER', SNOW_LAYER_METRES], ['float', 'SNOW_CELL', SNOW_CELL_METRES],
  ['float', 'SNOW_SPAN', SNOW_FALL_SPAN_METRES],
  ['float', 'SNOW_FALL', SNOW_FALL_METRES_PER_SECOND], ['float', 'SNOW_DRIFT', SNOW_DRIFT_METRES],
  ['float', 'SNOW_DRIFT_SPEED', SNOW_DRIFT_SPEED], ['float', 'SNOW_RADIUS', SNOW_RADIUS],
  ['float', 'SNOW_OPACITY', SNOW_OPACITY]
])}
${fieldGlsl(field)}
const int WATER_BOXES = ${WATER_RENDER_BOXES};
const int WATER_COLOR = ${WATER_COLOR};
uniform int uWaterCount;
uniform int uUnderwater;
uniform vec4 uWaterMin[WATER_BOXES];
uniform vec4 uWaterMax[WATER_BOXES];
${new BoxelHeightSource().glsl()}${new BoxelMarchSource().glsl()}${new BoxelWaterSource().glsl()}${new BoxelWeatherSource().glsl()}${new BoxelMainSource().glsl()}`;
};

/** Bake pass: write the curve height at every height map texel centre as a 16-bit RGBA8 pair. */
export const boxelHeightBakeSource = field => `#version 300 es
precision highp float;
uniform vec2 uMapOrigin;
uniform float uMapMetres;
out vec4 outColor;
${field.curve.glsl()}
void main() {
  vec2 p = uMapOrigin + gl_FragCoord.xy / ${HEIGHT_MAP_TEXELS.toFixed(1)} * uMapMetres;
  float t = clamp((terrainHeight(p) - ${Number(HEIGHT_MAP_LOW_METRES).toFixed(2)}) / ${Number(HEIGHT_MAP_SPAN_METRES).toFixed(2)}, 0.0, 1.0);
  float n = floor(t * 65535.0 + 0.5);
  float hi = floor(n / 256.0);
  outColor = vec4(hi / 255.0, (n - hi * 256.0) / 255.0, 0.0, 1.0);
}`;

function compile(gl, type, source, name) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Boxel shader ${name} failed: ${log}`);
  }
  return shader;
}

export class BoxelRenderer {
  /**
   * @param {object} options
   * @param {HTMLCanvasElement} options.canvas canvas to draw on
   * @param {import('../engine/boxel/boxel-world.js').BoxelWorld|object} options.world
   *   world with a terrain field record, or the field record itself
   */
  constructor({canvas, world}) {
    if (!canvas) throw new TypeError('BoxelRenderer needs a canvas');
    const field = isTerrainField(world) ? world : world?.field;
    if (!isTerrainField(field))
      throw new TypeError('BoxelRenderer needs a BoxelWorld or a TerrainField');
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: false,
      powerPreference: 'high-performance'
    });
    if (!gl) throw new Error('WebGL2 is not available for the boxel renderer');
    this.canvas = canvas;
    this.field = field;
    this.planck = world.planck;
    /** The world's one boxel store; the render snapshot it is handed reads from it. */
    this.store = world.store ?? null;
    this.gl = gl;

    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX, 'vertex');
    const fs = compile(gl, gl.FRAGMENT_SHADER, boxelFragmentSource(field, this.planck), 'fragment');
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error('Boxel shader link failed: ' + gl.getProgramInfoLog(program));
    this.program = program;
    const bvs = compile(gl, gl.VERTEX_SHADER, VERTEX, 'blit vertex');
    const bfs = compile(gl, gl.FRAGMENT_SHADER, BLIT_FRAGMENT, 'blit fragment');
    const blit = gl.createProgram();
    gl.attachShader(blit, bvs);
    gl.attachShader(blit, bfs);
    gl.linkProgram(blit);
    gl.deleteShader(bvs);
    gl.deleteShader(bfs);
    if (!gl.getProgramParameter(blit, gl.LINK_STATUS))
      throw new Error('Boxel blit shader link failed: ' + gl.getProgramInfoLog(blit));
    this.blitProgram = blit;
    this.blitU = {tex: gl.getUniformLocation(blit, 'uTex'), res: gl.getUniformLocation(blit, 'uRes')};
    const u = name => gl.getUniformLocation(program, name);
    this.u = {
      cam: u('uCam'), right: u('uRight'), up: u('uUp'), fwd: u('uFwd'),
      tan: u('uTan'), res: u('uRes'),
      waterCount: u('uWaterCount'), underwater: u('uUnderwater'),
      waterMin: u('uWaterMin'), waterMax: u('uWaterMax'),
      heightMap: u('uHeightMap'), mapOrigin: u('uMapOrigin'),
      mapMetres: u('uMapMetres'), mapReady: u('uMapReady'), sun: u('uSun'), weather: u('uWeather')
    };
    /** Float32 uniform staging for the water snapshot (min/max per box). */
    this.waterMin = new Float32Array(WATER_RENDER_BOXES * 4);
    this.waterMax = new Float32Array(WATER_RENDER_BOXES * 4);

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.DITHER);
    gl.useProgram(program);
    /** Canvas buffer (screen) and ray-march buffer (sampling) sizes in pixels. */
    this.width = 0;
    this.height = 0;
    this.sampleWidth = 0;
    this.sampleHeight = 0;
    /** Chosen indices in SCREEN_SIZES and SAMPLING_SIZES. */
    this.screenIndex = SCREEN_SIZE_DEFAULT;
    this.samplingIndex = SAMPLING_SIZE_DEFAULT;
    /** True when the screen is taller than it is wide (the 2:1 frame turns). */
    this.portrait = false;
    this.sampleTex = null;
    this.sampleFbo = null;
    this.heightMap = null;
    this.bakeProgram = null;
    this.bakeU = null;
    this.mapCentreX = NaN;
    this.mapCentreZ = NaN;
    this.mapOriginX = 0;
    this.mapOriginZ = 0;
    this.mapValid = false;
    this.mapBroken = false;
    this.bakeCheck = new Uint8Array(4);
    this._createHeightMap();
    this._createSampleTarget();
  }

  /**
   * Create the baked camera height map and its bake program. The map is a
   * plain RGBA8 square texture filled with 16-bit packed heights from the
   * curve GLSL, so it needs no float render target or float filtering.
   */
  _createHeightMap() {
    const gl = this.gl, n = HEIGHT_MAP_TEXELS;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (!complete) {
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      return;
    }
    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX, 'height map vertex');
    const fs = compile(gl, gl.FRAGMENT_SHADER, boxelHeightBakeSource(this.field), 'height map fragment');
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      return;
    }
    this.heightMap = {tex, fbo};
    this.bakeProgram = program;
    const bu = name => gl.getUniformLocation(program, name);
    this.bakeU = {origin: bu('uMapOrigin'), metres: bu('uMapMetres')};
  }

  /** Bake the curve height into the camera height map centred on (cx, cz) metres. */
  _bakeHeightMap(cx, cz) {
    const gl = this.gl, n = HEIGHT_MAP_TEXELS;
    this.mapCentreX = cx;
    this.mapCentreZ = cz;
    this.mapOriginX = cx - HEIGHT_MAP_METRES / 2;
    this.mapOriginZ = cz - HEIGHT_MAP_METRES / 2;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.heightMap.fbo);
    gl.viewport(0, 0, n, n);
    gl.useProgram(this.bakeProgram);
    gl.uniform2f(this.bakeU.origin, this.mapOriginX, this.mapOriginZ);
    gl.uniform1f(this.bakeU.metres, HEIGHT_MAP_METRES);
    gl.bindVertexArray(this.vao);
    for (let i = 0; i < 16 && gl.getError() !== gl.NO_ERROR; i++) {}
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.mapValid = this._heightMapMatches();
    if (!this.mapValid) this.mapBroken = true;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /**
   * Check five baked texels against the CPU curve. A baked map that does not
   * match the curve (wrong bytes, GL error or a height outside the encoding
   * range) marks the map broken so the shader uses the analytic curve.
   */
  _heightMapMatches() {
    const gl = this.gl, n = HEIGHT_MAP_TEXELS, px = this.bakeCheck;
    if (gl.getError() !== gl.NO_ERROR) return false;
    const pts = [[n >> 1, n >> 1], [n >> 2, n >> 2], [(3 * n) >> 2, n >> 2],
      [n >> 2, (3 * n) >> 2], [(3 * n) >> 2, (3 * n) >> 2]];
    for (const [tx, ty] of pts) {
      gl.readPixels(tx, ty, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      if (gl.getError() !== gl.NO_ERROR) return false;
      const baked = HEIGHT_MAP_LOW_METRES + (px[0] * 256 + px[1]) / 65535 * HEIGHT_MAP_SPAN_METRES;
      const wx = this.mapOriginX + (tx + 0.5) / n * HEIGHT_MAP_METRES;
      const wz = this.mapOriginZ + (ty + 0.5) / n * HEIGHT_MAP_METRES;
      const exact = this.field.curve.heightMetres(wx, wz);
      if (!Number.isFinite(exact) || Math.abs(baked - exact) > HEIGHT_MAP_CHECK_TOLERANCE_METRES) return false;
    }
    return true;
  }

  /** Create the RGBA8 sampling target for the ray march; absent if incomplete. */
  _createSampleTarget() {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (!complete) {
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      return;
    }
    this.sampleFbo = fbo;
    this.sampleTex = tex;
  }

  /** Resize the sampling texture; without a target the ray march draws direct. */
  _sizeSampleTarget(w, h) {
    if (!this.sampleFbo) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.sampleTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /**
   * Apply the chosen screen (canvas) and sampling (ray march) resolutions.
   * The long side is the preset width and the short side is long /
   * DISPLAY_ASPECT; width and height swap with the screen orientation.
   */
  resize() {
    const portrait = Number(globalThis.innerHeight) > Number(globalThis.innerWidth);
    this.portrait = portrait;
    const sw = SCREEN_SIZES[this.screenIndex];
    const sh = sw / DISPLAY_ASPECT;
    const pw = SAMPLING_SIZES[this.samplingIndex];
    const ph = pw / DISPLAY_ASPECT;
    const cw = portrait ? sh : sw, ch = portrait ? sw : sh;
    const bw = portrait ? ph : pw, bh = portrait ? pw : ph;
    let changed = false;
    if (this.width !== cw || this.height !== ch) {
      this.width = cw;
      this.height = ch;
      this.canvas.width = cw;
      this.canvas.height = ch;
      changed = true;
    }
    if (this.sampleWidth !== bw || this.sampleHeight !== bh) {
      this.sampleWidth = bw;
      this.sampleHeight = bh;
      this._sizeSampleTarget(bw, bh);
      changed = true;
    }
    return changed;
  }

  /** Pick a screen resolution preset by index; returns its label. */
  setScreen(index) {
    if (!Number.isInteger(index) || index < 0 || index >= SCREEN_SIZES.length)
      throw new RangeError('Screen resolution index is out of range');
    this.screenIndex = index;
    this.resize();
    return this.screenLabel;
  }

  /** Pick a sampling resolution preset by index; returns its label. */
  setSampling(index) {
    if (!Number.isInteger(index) || index < 0 || index >= SAMPLING_SIZES.length)
      throw new RangeError('Sampling resolution index is out of range');
    this.samplingIndex = index;
    this.resize();
    return this.sampleLabel;
  }

  /** Step the screen resolution to the next preset; returns its label. */
  cycleScreen() {
    return this.setScreen((this.screenIndex + 1) % SCREEN_SIZES.length);
  }

  /** Step the sampling resolution to the next preset; returns its label. */
  cycleSampling() {
    return this.setSampling((this.samplingIndex + 1) % SAMPLING_SIZES.length);
  }

  /** Label for a long-side preset as "W×H" in the current orientation. */
  _label(longSide) {
    const shortSide = longSide / DISPLAY_ASPECT;
    return this.portrait ? `${shortSide}×${longSide}` : `${longSide}×${shortSide}`;
  }

  /** Current screen resolution as "W×H" in the current orientation. */
  get screenLabel() {
    return this._label(SCREEN_SIZES[this.screenIndex]);
  }

  /** Current sampling resolution as "W×H" in the current orientation. */
  get sampleLabel() {
    return this._label(SAMPLING_SIZES[this.samplingIndex]);
  }

  /**
   * Draw one frame from a camera pose in metres. `water` is an optional
   * frozen render snapshot from `BoxelWater.renderSnapshot`; with no snapshot
   * the shader skips the water test and draws terrain and sky as before. `sky`
   * is an optional `BoxelDayNight.sky()` state; with no sky state the shader
   * uses a noon sun. `weather` is an optional frozen `BoxelWeather` state
   * (`{rain, snow, time}`); with no weather state the shader draws no
   * particles.
   */
  render({x, y, z, yaw, pitch}, water = null, sky = null, weather = null) {
    const {gl} = this;
    this.resize();
    // The ray march draws at the sampling resolution, then one linear blit
    // copies it to the canvas at the screen resolution; without a sampling
    // target the ray march draws straight to the canvas.
    const w = this.sampleFbo ? this.sampleWidth : this.width;
    const h = this.sampleFbo ? this.sampleHeight : this.height;
    if (this.heightMap && !this.mapBroken) {
      const step = HEIGHT_MAP_REBAKE_METRES;
      const cx = Math.round(x / step) * step, cz = Math.round(z / step) * step;
      if (cx !== this.mapCentreX || cz !== this.mapCentreZ) this._bakeHeightMap(cx, cz);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sampleFbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.uniform3f(this.u.cam, x, y, z);
    const cp = Math.cos(pitch), sy = Math.sin(yaw), cy = Math.cos(yaw);
    const fx = -sy * cp, fy = Math.sin(pitch), fz = -cy * cp;
    let rx = -fz, rz = fx;
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl; rz /= rl;
    const ux = 0 * fz - rz * fy;
    const uy = rz * fx - rx * fz;
    const uz = rx * fy - 0 * fx;
    gl.uniform3f(this.u.fwd, fx, fy, fz);
    gl.uniform3f(this.u.right, rx, 0, rz);
    gl.uniform3f(this.u.up, ux, uy, uz);
    // CAMERA_FOV_DEGREES spans the short side, so the wide side sees more in
    // both orientations (2:1 landscape and 1:2 portrait).
    const tanS = Math.tan(CAMERA_FOV_DEGREES * Math.PI / 180 / 2);
    const aspect = w / h;
    gl.uniform2f(this.u.tan,
      aspect >= 1 ? tanS * aspect : tanS,
      aspect >= 1 ? tanS : tanS / aspect);
    gl.uniform2f(this.u.res, w, h);
    const sun = sky && Array.isArray(sky.sun) ? sky.sun : NOON_SUN;
    const sunLen = Math.hypot(sun[0], sun[1], sun[2]) || 1;
    gl.uniform3f(this.u.sun, sun[0] / sunLen, sun[1] / sunLen, sun[2] / sunLen);
    gl.uniform4f(this.u.weather,
      Math.min(1, Math.max(0, Number(weather?.rain) || 0)),
      Math.min(1, Math.max(0, Number(weather?.snow) || 0)),
      Number(weather?.time) || 0, 0);
    if (this.heightMap) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.heightMap.tex);
      gl.uniform1i(this.u.heightMap, 0);
      gl.uniform2f(this.u.mapOrigin, this.mapOriginX, this.mapOriginZ);
      gl.uniform1f(this.u.mapMetres, HEIGHT_MAP_METRES);
      gl.uniform1i(this.u.mapReady, this.mapValid ? 1 : 0);
    } else {
      gl.uniform1i(this.u.mapReady, 0);
    }
    const waterBoxes = water && Array.isArray(water.boxes) ? water.boxes : [];
    const waterCount = Math.min(waterBoxes.length, WATER_RENDER_BOXES);
    gl.uniform1i(this.u.waterCount, waterCount);
    gl.uniform1i(this.u.underwater, water && water.underwater ? 1 : 0);
    if (waterCount > 0) {
      const min = this.waterMin, max = this.waterMax, P = this.planck;
      const F = this.field.floorMetres ?? 0;
      for (let i = 0; i < waterCount; i++) {
        const b = waterBoxes[i], o = i * 4;
        min[o] = b.x * P; min[o + 1] = b.y * P + F; min[o + 2] = b.z * P; min[o + 3] = b.sea ? 1 : 0;
        max[o] = (b.x + b.w) * P; max[o + 1] = (b.y + b.h) * P + F; max[o + 2] = (b.z + b.l) * P;
        // uWaterMax.w carries a sand boxel's own colour (0 for water and sea).
        max[o + 3] = b.kind === 'sand' ? b.color : 0;
      }
      gl.uniform4fv(this.u.waterMin, min);
      gl.uniform4fv(this.u.waterMax, max);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (this.sampleFbo) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.width, this.height);
      gl.useProgram(this.blitProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.sampleTex);
      gl.uniform1i(this.blitU.tex, 0);
      gl.uniform2f(this.blitU.res, this.width, this.height);
      gl.bindVertexArray(this.vao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    return this.width * this.height;
  }
}
