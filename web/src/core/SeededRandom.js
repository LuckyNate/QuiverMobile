/**
 * SeededRandom — deterministic pseudo random numbers from one integer seed.
 *
 * hashIntegers mixes a seed and any integer coordinates into one 32-bit
 * unsigned integer, so noise and other lookups need no shared state.
 * SeededRandom steps a Mulberry32 generator for a repeatable stream of
 * values in [0, 1).
 */

const mix = h => {
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
};

/** Well-mixed 32-bit unsigned hash of one seed and integer values. */
export function hashIntegers(seed, ...values) {
  if (!Number.isInteger(seed)) throw new TypeError('Seed must be an integer');
  let h = mix(seed | 0);
  for (const value of values) {
    if (!Number.isInteger(value)) throw new TypeError('Hashed values must be integers');
    h = mix(h ^ (value | 0));
  }
  return h;
}

export class SeededRandom {
  constructor(seed = 0) {
    if (!Number.isInteger(seed)) throw new TypeError('Seed must be an integer');
    this.seed = seed | 0;
    this.state = this.seed >>> 0;
  }

  /** Next value in [0, 1). */
  next() {
    let t = (this.state = (this.state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Next floating point value in [min, max). */
  range(min, max) {
    return min + this.next() * (max - min);
  }

  /** Next integer in [min, max], both included. */
  integer(min, max) {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** Return to the start of the sequence. */
  reset() {
    this.state = this.seed >>> 0;
    return this;
  }
}
