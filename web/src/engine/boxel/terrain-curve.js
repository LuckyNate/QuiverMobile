/**
 * TerrainCurve — stage 1 of the boxel data pipeline: the curve that defines
 * solidity.
 *
 * Data goes one way: spec -> curve -> field -> tile -> streamer -> consumers.
 * This module imports only the spec. It is data-oriented: a curve is a data
 * record, and every calculation is a pure function of that record.
 *
 * Whatever lies below the curve is solid. For a column (wx, wz) of fine cubic
 * pixels (Plancks) the curve height in metres fixes how many boxels are solid:
 *
 *   heightBoxels(wx, wz) = floor(heightMetres(column centre) / P + 0.5)
 *   boxel (wx, wy, wz) is solid  <=>  wy < heightBoxels(wx, wz)
 *
 * A curve record has this interface:
 *
 *   heightMetres(x, z)  curve height in metres at world metres (x, z)
 *   tone(x, z)          grass-tone noise in [-1, 1] (optional)
 *   glsl()              GLSL that defines `float terrainHeight(vec2 p)` and,
 *                       when the curve has a tone, `float curveTone(vec2 p)`
 *   slopeBound          upper bound of |grad height| in metres per metre
 *   marchSlope          slope estimate the ray marcher steps with (optional;
 *                       defaults to slopeBound)
 *   hasTone             true when tone(x, z) exists
 *
 * SeededCurve data is the default curve: seeded value noise with smooth
 * interpolation, four octaves for landforms and hills, and a ridged octave
 * (1 - |noise|) for sharp mountain ridges. One text seed always gives the same
 * landscape on the CPU and on the GPU. `curveLattice`, `curveNoise`,
 * `curveHeightMetres`, `curveTone` and `curveGlsl` are the pure functions that
 * read a seeded curve record; `createSeededCurve` returns the frozen record
 * with those functions bound as its interface methods. A custom curve can be
 * any plain record with `heightMetres`, `glsl` and `slopeBound`.
 */
import {TERRAIN_SEED} from './boxel-spec.js';

/** Mean height of the seeded curve in metres. */
export const CURVE_BASE_METRES = 7.22;
/**
 * Seeded noise octaves: frequency in cycles per metre, amplitude in metres.
 * The octaves make 70 m landforms, 28 m hills, 10 m hills and 4 m bumps, so
 * the world has valleys, rolling hills and high ground of about 18 m.
 */
export const CURVE_OCTAVES = Object.freeze([
  Object.freeze({frequency: 0.014, amplitude: 5.6}),
  Object.freeze({frequency: 0.036, amplitude: 3.2}),
  Object.freeze({frequency: 0.095, amplitude: 1.6}),
  Object.freeze({frequency: 0.26, amplitude: 0.5})
]);
/**
 * Ridged octaves: `amplitude * (1 - |noise(p * frequency + offset)|)` raises
 * sharp ridge lines 25 m apart (3.6 m tall) out of the rolling hills.
 */
export const CURVE_RIDGES = Object.freeze([
  Object.freeze({frequency: 0.04, amplitude: 3.6, offsetX: 13.7, offsetZ: 5.1})
]);
/** Grass-tone noise frequency (cycles per metre, about 12 m patches) and offset. */
export const CURVE_TONE_FREQUENCY = 0.085;
export const CURVE_TONE_OFFSET_X = 31.4;
export const CURVE_TONE_OFFSET_Z = -17.2;

/** FNV-1a hash of a seed text as an unsigned 32-bit integer. */
export function seedHash(text) {
  let h = 2166136261;
  for (const byte of new TextEncoder().encode(String(text))) h = Math.imul(h ^ byte, 16777619);
  return h >>> 0;
}

const glFloat = value => {
  const s = String(value);
  return /[.eE]/.test(s) ? s : s + '.0';
};

/**
 * Seeded lattice value in [-1, 1) at integer point (ix, iz). Pure function of
 * the curve record's `hash`.
 */
export function curveLattice(curve, ix, iz) {
  let h = curve.hash;
  h = Math.imul(h ^ (ix | 0), 0x85ebca6b);
  h = Math.imul(h ^ (iz | 0), 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1;
}

/** Smooth seeded value noise at curve coordinates (x, z). Pure. */
export function curveNoise(curve, x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = curveLattice(curve, ix, iz), b = curveLattice(curve, ix + 1, iz);
  const c = curveLattice(curve, ix, iz + 1), d = curveLattice(curve, ix + 1, iz + 1);
  const ab = a + (b - a) * u, cd = c + (d - c) * u;
  return ab + (cd - ab) * v;
}

/** Seeded curve height in metres at world metres (x, z). Pure. */
export function curveHeightMetres(curve, x, z) {
  let y = curve.base;
  for (const o of curve.octaves) y += o.amplitude * curveNoise(curve, x * o.frequency, z * o.frequency);
  for (const r of curve.ridges)
    y += r.amplitude * (1 - Math.abs(curveNoise(curve, x * r.frequency + r.offsetX, z * r.frequency + r.offsetZ)));
  return y;
}

/** Seeded grass-tone noise in [-1, 1]: positive is drier, negative is lusher. Pure. */
export function curveTone(curve, x, z) {
  return curveNoise(curve, x * curve.toneFrequency + curve.toneOffsetX, z * curve.toneFrequency + curve.toneOffsetZ);
}

/** GLSL twin of a seeded curve record: `terrainHeight` and `curveTone`. Pure. */
export function curveGlsl(curve) {
  const terms = curve.octaves
    .map(o => `  h += ${glFloat(o.amplitude)} * curveNoise(p * ${glFloat(o.frequency)});`)
    .concat(curve.ridges.map(r =>
      `  h += ${glFloat(r.amplitude)} * (1.0 - abs(curveNoise(p * ${glFloat(r.frequency)} + vec2(${glFloat(r.offsetX)}, ${glFloat(r.offsetZ)}))));`))
    .join('\n');
  return `
float curveLattice(ivec2 p) {
  uint h = ${curve.hash}u;
  h = (h ^ uint(p.x)) * 0x85ebca6bu;
  h = (h ^ uint(p.y)) * 0xc2b2ae35u;
  h = (h ^ (h >> 16u)) * 0x7feb352u;
  h = (h ^ (h >> 15u)) * 0x846ca68bu;
  return float(h ^ (h >> 16u)) / 2147483648.0 - 1.0;
}

float curveNoise(vec2 p) {
  vec2 f0 = floor(p);
  vec2 f = p - f0;
  vec2 u = f * f * (3.0 - 2.0 * f);
  ivec2 c = ivec2(f0);
  float a = curveLattice(c);
  float b = curveLattice(c + ivec2(1, 0));
  float d = curveLattice(c + ivec2(0, 1));
  float e = curveLattice(c + ivec2(1, 1));
  float ab = a + (b - a) * u.x;
  float de = d + (e - d) * u.x;
  return ab + (de - ab) * u.y;
}

float terrainHeight(vec2 p) {
  float h = ${glFloat(curve.base)};
${terms}
  return h;
}

float curveTone(vec2 p) {
  return curveNoise(p * ${glFloat(curve.toneFrequency)} + vec2(${glFloat(curve.toneOffsetX)}, ${glFloat(curve.toneOffsetZ)}));
}`;
}

/** True when a curve record defines a grass-tone function. */
export function curveHasTone(curve) {
  return typeof curve?.tone === 'function';
}

/** Slope estimate the ray marcher steps with: `marchSlope`, or `slopeBound`. */
export function curveMarchSlope(curve) {
  return Number.isFinite(curve?.marchSlope) ? curve.marchSlope : curve?.slopeBound;
}

/**
 * Validate a curve record and return it unchanged. Any record with
 * `heightMetres(x, z)`, `glsl()` and a finite `slopeBound` is a valid curve.
 */
export function normalizeCurve(curve) {
  if (!curve || typeof curve.heightMetres !== 'function' || typeof curve.glsl !== 'function' ||
      !Number.isFinite(curve.slopeBound) || curve.slopeBound < 0)
    throw new TypeError('TerrainCurve needs heightMetres(), glsl() and a finite slopeBound');
  return curve;
}

/**
 * Build a frozen seeded-curve record.
 * @param {object} [options]
 * @param {string} [options.seed] any text; the same seed gives the same world
 * @param {{frequency: number, amplitude: number}[]} [options.octaves]
 * @param {{frequency: number, amplitude: number, offsetX?: number, offsetZ?: number}[]} [options.ridges]
 * @param {number} [options.base] mean height in metres
 * @param {number} [options.toneFrequency] grass-tone noise frequency
 * @param {number} [options.toneOffsetX]
 * @param {number} [options.toneOffsetZ]
 * @returns {Readonly<object>} curve record with heightMetres, tone, lattice,
 *   noise and glsl bound to the pure functions above
 */
export function createSeededCurve({
  seed = TERRAIN_SEED, octaves = CURVE_OCTAVES, ridges = CURVE_RIDGES,
  base = CURVE_BASE_METRES, toneFrequency = CURVE_TONE_FREQUENCY,
  toneOffsetX = CURVE_TONE_OFFSET_X, toneOffsetZ = CURVE_TONE_OFFSET_Z
} = {}) {
  if (!Array.isArray(octaves) || !octaves.length)
    throw new TypeError('SeededCurve needs at least one octave');
  for (const o of octaves) {
    if (!(o.frequency > 0) || !(o.amplitude >= 0))
      throw new RangeError('SeededCurve octaves need frequency > 0 and amplitude >= 0');
  }
  if (!Array.isArray(ridges))
    throw new TypeError('SeededCurve ridges must be an array');
  for (const r of ridges) {
    if (!(r.frequency > 0) || !(r.amplitude >= 0))
      throw new RangeError('SeededCurve ridges need frequency > 0 and amplitude >= 0');
  }
  if (!(toneFrequency > 0))
    throw new RangeError('SeededCurve toneFrequency must be > 0');

  const seedText = String(seed);
  const octaveData = Object.freeze(octaves.map(o => Object.freeze({
    frequency: o.frequency, amplitude: o.amplitude
  })));
  const ridgeData = Object.freeze(ridges.map(r => Object.freeze({
    frequency: r.frequency, amplitude: r.amplitude,
    offsetX: Number.isFinite(r.offsetX) ? r.offsetX : 0,
    offsetZ: Number.isFinite(r.offsetZ) ? r.offsetZ : 0
  })));
  // Value noise changes by at most 2 per cell and smoothstep has slope <= 1.5
  // along each axis, so |d noise / dx| <= 3 per octave; a ridge 1 - |noise|
  // has the same gradient bound. Sum with sqrt(2).
  const reach = octaveData.reduce((sum, o) => sum + o.amplitude * o.frequency, 0) +
    ridgeData.reduce((sum, r) => sum + r.amplitude * r.frequency, 0);
  const slopeBound = 3 * Math.SQRT2 * reach * 1.02 + 0.002;

  // Pure data: numbers and frozen term lists only. Every curve function below
  // reads this record and nothing else.
  const data = Object.freeze({
    kind: 'seeded-curve',
    seed: seedText,
    hash: seedHash(seedText),
    octaves: octaveData,
    ridges: ridgeData,
    base,
    toneFrequency,
    toneOffsetX,
    toneOffsetZ,
    slopeBound,
    /**
     * Slope estimate for ray step sizing: the proven bound is worst case, and
     * seeded value noise stays below about 0.4 of it (1.04 measured against
     * 2.68 over a 400 m square), so half the bound leaves a wide margin.
     */
    marchSlope: slopeBound * 0.5,
    hasTone: true
  });

  return Object.freeze({
    ...data,
    heightMetres: (x, z) => curveHeightMetres(data, x, z),
    tone: (x, z) => curveTone(data, x, z),
    lattice: (ix, iz) => curveLattice(data, ix, iz),
    noise: (x, z) => curveNoise(data, x, z),
    glsl: () => curveGlsl(data)
  });
}

/** Curve used when no other curve is given. */
export const DEFAULT_CURVE = createSeededCurve();
