/**
 * Heightfield — the seeded endless terrain that the streaming world samples.
 *
 * Every function takes integer boxel cell coordinates (ix, iz) in world
 * space and returns the same value every time, so any chunk or any far splat
 * can be built on its own and seams cannot appear.
 *
 * Heights are in boxels (2 cm each), between MIN_HEIGHT and MAX_HEIGHT.
 * The surface is rolling grass hills with rock on the high ground, sand in
 * the hollows and rare flower dots. Top-surface boxels vary in brightness
 * over 55 levels (200..255) for grain.
 */
export const SEED = 0x51ed270b;
export const MAX_HEIGHT = 96;
export const MIN_HEIGHT = 6;
export const EARTH_COLOUR = 0x5b4636;

const GRASS = 0x5c9444;
const SAND = 0xd2c193;
const ROCK = 0x8a9098;
const FLOWER_PALE = 0xf3e79a;
const FLOWER_PINK = 0xe78fb2;

const smooth = t => t * t * (3 - 2 * t);

function hash2(x, z) {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(z | 0, 0x165667b1) ^ SEED;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function valueNoise(x, z) {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const fx = smooth(x - x0);
  const fz = smooth(z - z0);
  const a = hash2(x0, z0);
  const b = hash2(x0 + 1, z0);
  const c = hash2(x0, z0 + 1);
  const d = hash2(x0 + 1, z0 + 1);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

function fbm(x, z) {
  let value = 0;
  let amplitude = 0.55;
  let frequency = 1;
  let norm = 0;
  for (let octave = 0; octave < 3; octave++) {
    value += amplitude * valueNoise(x * frequency, z * frequency);
    norm += amplitude;
    amplitude *= 0.5;
    frequency *= 2.03;
  }
  return value / norm;
}

/** Top ground height in boxels at a world cell column. */
export function heightAt(ix, iz) {
  const broad = fbm(ix * 0.0028, iz * 0.0028);
  const hills = fbm(ix * 0.011 + 37.1, iz * 0.011 - 19.7);
  const fine = valueNoise(ix * 0.06 + 5.3, iz * 0.06 + 9.1);
  const h = 28 + 44 * (broad - 0.5) + 14 * (hills - 0.5) + 3 * (fine - 0.5);
  return Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.round(h)));
}

/** Flat palette colour of the surface boxel: no lighting, no shadow. */
export function surfaceColourAt(ix, iz, top) {
  if (top >= 44) return ROCK;
  if (top <= 16) return SAND;
  const n = hash2(ix * 3 + 11, iz * 5 + 7);
  if (n < 0.012) return FLOWER_PALE;
  if (n > 0.988) return FLOWER_PINK;
  return GRASS;
}

/** Grain brightness of the surface boxel, 200..255. */
export function brightnessAt(ix, iz) {
  return 200 + Math.floor(hash2(ix * 17 + 5, iz * 13 + 3) * 56);
}
