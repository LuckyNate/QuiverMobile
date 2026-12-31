/**
 * Heightfield — the seeded endless terrain that the streaming world samples.
 *
 * Every function takes integer boxel cell coordinates (ix, iz) in world
 * space and an optional biome recipe (see Biomes.js; the default biome is
 * used when it is left out). The same inputs always give the same value, so
 * any chunk or any far splat can be built on its own and seams cannot
 * appear.
 *
 * Heights are in boxels (2 cm each), between the biome's minHeight and
 * maxHeight. The default Meadow Hills biome has rolling grass hills, rock on
 * the high ground, sand in the hollows and rare flower dots. Top-surface
 * boxels vary in grain brightness over the biome's grain range.
 */
import { DEFAULT_BIOME } from './Biomes.js';

export const SEED = DEFAULT_BIOME.seed;
export const MAX_HEIGHT = DEFAULT_BIOME.maxHeight;
export const MIN_HEIGHT = DEFAULT_BIOME.minHeight;
export const EARTH_COLOUR = DEFAULT_BIOME.earthColour;

const smooth = t => t * t * (3 - 2 * t);

function hash2(x, z, seed) {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(z | 0, 0x165667b1) ^ seed;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function valueNoise(x, z, seed) {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const fx = smooth(x - x0);
  const fz = smooth(z - z0);
  const a = hash2(x0, z0, seed);
  const b = hash2(x0 + 1, z0, seed);
  const c = hash2(x0, z0 + 1, seed);
  const d = hash2(x0 + 1, z0 + 1, seed);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

function fbm(x, z, biome) {
  let value = 0;
  let amplitude = 0.55;
  let frequency = 1;
  let norm = 0;
  for (let octave = 0; octave < biome.octaves; octave++) {
    value += amplitude * valueNoise(x * frequency, z * frequency, biome.seed);
    norm += amplitude;
    amplitude *= biome.persistence;
    frequency *= biome.lacunarity;
  }
  return value / norm;
}

/** Top ground height in boxels at a world cell column. */
export function heightAt(ix, iz, biome = DEFAULT_BIOME) {
  const broad = fbm(ix * biome.broad.frequency, iz * biome.broad.frequency, biome);
  const hills = fbm(ix * biome.hills.frequency + biome.hills.offsetX,
    iz * biome.hills.frequency + biome.hills.offsetZ, biome);
  const fine = valueNoise(ix * biome.fine.frequency + biome.fine.offsetX,
    iz * biome.fine.frequency + biome.fine.offsetZ, biome.seed);
  const h = biome.baseHeight
    + biome.broad.amplitude * (broad - 0.5)
    + biome.hills.amplitude * (hills - 0.5)
    + biome.fine.amplitude * (fine - 0.5);
  return Math.max(biome.minHeight, Math.min(biome.maxHeight, Math.round(h)));
}

/** Flat palette colour of the surface boxel: no lighting, no shadow. */
export function surfaceColourAt(ix, iz, top, biome = DEFAULT_BIOME) {
  if (top >= biome.rockAbove) return biome.rockColour;
  if (top <= biome.sandBelow) return biome.sandColour;
  const n = hash2(ix * 3 + 11, iz * 5 + 7, biome.seed);
  if (n < biome.flowerPaleRate) return biome.flowerPaleColour;
  if (n > 1 - biome.flowerPinkRate) return biome.flowerPinkColour;
  return biome.grassColour;
}

/** Grain brightness of the surface boxel (0..255 scale). */
export function brightnessAt(ix, iz, biome = DEFAULT_BIOME) {
  return biome.grainMin
    + Math.floor(hash2(ix * 17 + 5, iz * 13 + 3, biome.seed) * biome.grainLevels);
}
