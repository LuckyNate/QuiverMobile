/**
 * Noise2D — seeded gradient noise on a 2D integer lattice.
 *
 * sample(x, z) gives smooth noise in about [-1, 1]; fractal() sums several
 * octaves for terrain-like variation. The output depends only on the seed
 * and the coordinates, so any chunk can be generated on its own. Gradient
 * directions come from a fixed table so a height lookup stays cheap.
 */
import { hashIntegers } from '../core/SeededRandom.js';

const fade = t => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a, b, t) => a + (b - a) * t;

const GRADIENT_COUNT = 256;
const GRADIENT_X = new Float64Array(GRADIENT_COUNT);
const GRADIENT_Z = new Float64Array(GRADIENT_COUNT);
for (let index = 0; index < GRADIENT_COUNT; index++) {
  const angle = (index / GRADIENT_COUNT) * Math.PI * 2;
  GRADIENT_X[index] = Math.cos(angle);
  GRADIENT_Z[index] = Math.sin(angle);
}

export class Noise2D {
  constructor(seed = 0) {
    if (!Number.isInteger(seed)) throw new TypeError('Noise seed must be an integer');
    this.seed = seed | 0;
  }

  /** Gradient noise at (x, z), in about [-1, 1]. */
  sample(x, z) {
    const x0 = Math.floor(x);
    const z0 = Math.floor(z);
    const tx = x - x0;
    const tz = z - z0;
    const u = fade(tx);
    const v = fade(tz);
    const n00 = this.#dot(x0, z0, tx, tz);
    const n10 = this.#dot(x0 + 1, z0, tx - 1, tz);
    const n01 = this.#dot(x0, z0 + 1, tx, tz - 1);
    const n11 = this.#dot(x0 + 1, z0 + 1, tx - 1, tz - 1);
    return lerp(lerp(n00, n10, u), lerp(n01, n11, u), v) * Math.SQRT2;
  }

  /** Sum of octaves, normalised back to about [-1, 1]. */
  fractal(x, z, { octaves = 3, persistence = 0.5, lacunarity = 2 } = {}) {
    let amplitude = 1;
    let frequency = 1;
    let sum = 0;
    let total = 0;
    for (let octave = 0; octave < octaves; octave++) {
      sum += amplitude * this.sample(x * frequency, z * frequency);
      total += amplitude;
      amplitude *= persistence;
      frequency *= lacunarity;
    }
    return total > 0 ? sum / total : 0;
  }

  #dot(ix, iz, dx, dz) {
    const index = hashIntegers(this.seed, ix, iz) & (GRADIENT_COUNT - 1);
    return GRADIENT_X[index] * dx + GRADIENT_Z[index] * dz;
  }
}
