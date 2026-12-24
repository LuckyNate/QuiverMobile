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
 * safe step sizes.
 *
 * SeededCurve is the default curve: seeded value noise with smooth
 * interpolation. One text seed always gives the same random-looking hills on
 * the CPU and on the GPU.
 */
import {TERRAIN_SEED} from './boxel-spec.js';

/** Mean height of the seeded curve in metres. */
export const CURVE_BASE_METRES = 1;
/**
 * Seeded noise octaves: frequency in cycles per metre, amplitude in metres.
 * The first octaves give real rolling hills (about 1 m high and 18 m wide);
 * the last two give 1 to 5 cube steps every few decimetres near the camera.
 */
export const CURVE_OCTAVES = Object.freeze([
  Object.freeze({frequency: 0.055, amplitude: 0.62}),
  Object.freeze({frequency: 0.14, amplitude: 0.26}),
  Object.freeze({frequency: 0.36, amplitude: 0.10}),
  Object.freeze({frequency: 0.85, amplitude: 0.036}),
  Object.freeze({frequency: 1.9, amplitude: 0.013})
]);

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
  /** Curve height in metres at world metres (x, z). */
  heightMetres(x, z) {
    throw new Error('TerrainCurve.heightMetres must be implemented by a subclass');
  }

  /** Upper bound of |grad height| in metres per metre. */
  get slopeBound() { return NaN; }

  /** GLSL that defines `float terrainHeight(vec2 p)` with the same curve. */
  glsl() {
    throw new Error('TerrainCurve.glsl must be implemented by a subclass');
  }
}

export class SeededCurve extends TerrainCurve {
  /**
   * @param {object} [options]
   * @param {string} [options.seed] any text; the same seed gives the same world
   * @param {{frequency: number, amplitude: number}[]} [options.octaves]
   * @param {number} [options.base] mean height in metres
   */
  constructor({seed = TERRAIN_SEED, octaves = CURVE_OCTAVES, base = CURVE_BASE_METRES} = {}) {
    super();
    if (!Array.isArray(octaves) || !octaves.length)
      throw new TypeError('SeededCurve needs at least one octave');
    for (const o of octaves) {
      if (!(o.frequency > 0) || !(o.amplitude >= 0))
        throw new RangeError('SeededCurve octaves need frequency > 0 and amplitude >= 0');
    }
    this.seed = String(seed);
    this.hash = seedHash(this.seed);
    this.octaves = octaves;
    this.base = base;
    // Value noise changes by at most 2 per cell and smoothstep has slope <= 1.5
    // along each axis, so |d noise / dx| <= 3 per octave; sum with sqrt(2).
    const reach = octaves.reduce((sum, o) => sum + o.amplitude * o.frequency, 0);
    this._slopeBound = 3 * Math.SQRT2 * reach * 1.02 + 0.002;
  }

  get slopeBound() { return this._slopeBound; }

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
    return y;
  }

  /** GLSL twin of lattice, noise and heightMetres (uint hash, same seed). */
  glsl() {
    const terms = this.octaves
      .map(o => `  h += ${glFloat(o.amplitude)} * curveNoise(p * ${glFloat(o.frequency)});`)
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
}`;
  }
}

/** Curve used when no other curve is given. */
export const DEFAULT_CURVE = new SeededCurve();
