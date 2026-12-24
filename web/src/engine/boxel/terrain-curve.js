/**
 * TerrainCurve — the curve that defines solidity.
 *
 * Whatever lies below the curve is solid. For a column (wx, wz) of fine cubic
 * pixels (Plancks) the curve height in metres fixes how many boxels are solid:
 *
 *   heightBoxels(wx, wz) = floor(heightMetres(column centre) / P + 0.5)
 *   boxel (wx, wy, wz) is solid  <=>  wy < heightBoxels(wx, wz)
 *
 * Any curve works: subclass TerrainCurve and give `heightMetres(x, z)` for the
 * CPU mirror and a matching `glsl()` that defines `float terrainHeight(vec2 p)`
 * for the GPU renderer. `slopeBound` is an upper bound of the horizontal
 * gradient |grad height| in metres per metre; the ray marcher uses it to pick
 * safe step sizes (`marchSlope` is the tighter slope estimate it steps with).
 *
 * SeededCurve is the default curve: seeded value noise with smooth
 * interpolation, a few big octaves for landforms and hills, and a ridged
 * octave (1 - |noise|) for sharp mountain ridges. One text seed always gives
 * the same landscape on the CPU and on the GPU. `tone(x, z)` is a second
 * seeded noise for grass colour patches.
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

export class TerrainCurve {
  /** True when the curve's GLSL also defines `float curveTone(vec2 p)`. */
  hasTone = false;

  /** Curve height in metres at world metres (x, z). */
  heightMetres(x, z) {
    throw new Error('TerrainCurve.heightMetres must be implemented by a subclass');
  }

  /** Upper bound of |grad height| in metres per metre. */
  get slopeBound() { return NaN; }

  /** Slope estimate the ray marcher steps with; defaults to the upper bound. */
  get marchSlope() { return this.slopeBound; }

  /** GLSL that defines `float terrainHeight(vec2 p)` with the same curve. */
  glsl() {
    throw new Error('TerrainCurve.glsl must be implemented by a subclass');
  }
}

export class SeededCurve extends TerrainCurve {
  hasTone = true;

  /**
   * @param {object} [options]
   * @param {string} [options.seed] any text; the same seed gives the same world
   * @param {{frequency: number, amplitude: number}[]} [options.octaves]
   * @param {{frequency: number, amplitude: number, offsetX?: number, offsetZ?: number}[]} [options.ridges]
   * @param {number} [options.base] mean height in metres
   * @param {number} [options.toneFrequency] grass-tone noise frequency
   * @param {number} [options.toneOffsetX]
   * @param {number} [options.toneOffsetZ]
   */
  constructor({
    seed = TERRAIN_SEED, octaves = CURVE_OCTAVES, ridges = CURVE_RIDGES,
    base = CURVE_BASE_METRES, toneFrequency = CURVE_TONE_FREQUENCY,
    toneOffsetX = CURVE_TONE_OFFSET_X, toneOffsetZ = CURVE_TONE_OFFSET_Z
  } = {}) {
    super();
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
    this.seed = String(seed);
    this.hash = seedHash(this.seed);
    this.octaves = octaves;
    this.ridges = ridges.map(r => ({
      frequency: r.frequency, amplitude: r.amplitude,
      offsetX: Number.isFinite(r.offsetX) ? r.offsetX : 0,
      offsetZ: Number.isFinite(r.offsetZ) ? r.offsetZ : 0
    }));
    this.base = base;
    this.toneFrequency = toneFrequency;
    this.toneOffsetX = toneOffsetX;
    this.toneOffsetZ = toneOffsetZ;
    // Value noise changes by at most 2 per cell and smoothstep has slope <= 1.5
    // along each axis, so |d noise / dx| <= 3 per octave; a ridge 1 - |noise|
    // has the same gradient bound. Sum with sqrt(2).
    const reach = octaves.reduce((sum, o) => sum + o.amplitude * o.frequency, 0) +
      this.ridges.reduce((sum, r) => sum + r.amplitude * r.frequency, 0);
    this._slopeBound = 3 * Math.SQRT2 * reach * 1.02 + 0.002;
  }

  get slopeBound() { return this._slopeBound; }

  /**
   * Slope estimate for ray step sizing: the proven bound is worst case, and
   * seeded value noise stays below about 0.4 of it (1.04 measured against
   * 2.68 over a 400 m square), so half the bound leaves a wide margin.
   */
  get marchSlope() { return this._slopeBound * 0.5; }

  /** Seeded integer lattice value in [-1, 1) at integer point (ix, iz). */
  lattice(ix, iz) {
    let h = this.hash;
    h = Math.imul(h ^ (ix | 0), 0x85ebca6b);
    h = Math.imul(h ^ (iz | 0), 0xc2b2ae35);
    h = Math.imul(h ^ (h >>> 16), 0x7feb352);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1;
  }

  /** Smooth value noise at curve coordinates (x, z). */
  noise(x, z) {
    const ix = Math.floor(x), iz = Math.floor(z);
    const fx = x - ix, fz = z - iz;
    const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
    const a = this.lattice(ix, iz), b = this.lattice(ix + 1, iz);
    const c = this.lattice(ix, iz + 1), d = this.lattice(ix + 1, iz + 1);
    const ab = a + (b - a) * u, cd = c + (d - c) * u;
    return ab + (cd - ab) * v;
  }

  heightMetres(x, z) {
    let y = this.base;
    for (const o of this.octaves) y += o.amplitude * this.noise(x * o.frequency, z * o.frequency);
    for (const r of this.ridges)
      y += r.amplitude * (1 - Math.abs(this.noise(x * r.frequency + r.offsetX, z * r.frequency + r.offsetZ)));
    return y;
  }

  /** Grass-tone noise in [-1, 1]: positive is drier, negative is lusher. */
  tone(x, z) {
    return this.noise(x * this.toneFrequency + this.toneOffsetX, z * this.toneFrequency + this.toneOffsetZ);
  }

  /** GLSL twin of lattice, noise, heightMetres and tone (uint hash, same seed). */
  glsl() {
    const terms = this.octaves
      .map(o => `  h += ${glFloat(o.amplitude)} * curveNoise(p * ${glFloat(o.frequency)});`)
      .concat(this.ridges.map(r =>
        `  h += ${glFloat(r.amplitude)} * (1.0 - abs(curveNoise(p * ${glFloat(r.frequency)} + vec2(${glFloat(r.offsetX)}, ${glFloat(r.offsetZ)}))));`))
      .join('\n');
    return `
float curveLattice(ivec2 p) {
  uint h = ${this.hash}u;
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
  float h = ${glFloat(this.base)};
${terms}
  return h;
}

float curveTone(vec2 p) {
  return curveNoise(p * ${glFloat(this.toneFrequency)} + vec2(${glFloat(this.toneOffsetX)}, ${glFloat(this.toneOffsetZ)}));
}`;
  }
}

/** Curve used when no other curve is given. */
export const DEFAULT_CURVE = new SeededCurve();
