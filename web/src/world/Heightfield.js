/**
 * Heightfield — the seeded toroidal terrain that the streaming world samples.
 *
 * Every function takes integer boxel cell coordinates (ix, iz) in world
 * space and an optional biome recipe (see Biomes.js; the default biome is
 * used when it is left out). The world is a torus 6 km x 3 km (see
 * WorldGrid.js), so every lookup wraps to the wrapped cell first; the
 * wrap shifts x by 3 km on the north and south edges. The same inputs
 * always give the same value, so any chunk or any far splat can be built
 * on its own and seams cannot appear, even across the wrap.
 *
 * Heights are in boxels (2 cm each), between the biome's minHeight and
 * maxHeight. The surface kind of a column (grass, sand, rock, flower dots)
 * comes from the biome's ordered surface rules; each kind has its colour in
 * the biome palette. Top-surface boxels vary in grain brightness over the
 * biome's grain range.
 */
import { DEFAULT_BIOME } from './Biomes.js';
import {
  WORLD_WIDTH_CELLS,
  WORLD_DEPTH_CELLS,
  wrapCell
} from './WorldGrid.js';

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

/** Lattice index wrapped to an integer period, or unchanged without one. */
function latticeIndex(value, period) {
  if (!(period > 0)) return value;
  const wrapped = Math.round(period);
  return ((value % wrapped) + wrapped) % wrapped;
}

function valueNoise(x, z, seed, periodX = 0, periodZ = 0) {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const fx = smooth(x - x0);
  const fz = smooth(z - z0);
  const ix0 = latticeIndex(x0, periodX);
  const ix1 = latticeIndex(x0 + 1, periodX);
  const iz0 = latticeIndex(z0, periodZ);
  const iz1 = latticeIndex(z0 + 1, periodZ);
  const a = hash2(ix0, iz0, seed);
  const b = hash2(ix1, iz0, seed);
  const c = hash2(ix0, iz1, seed);
  const d = hash2(ix1, iz1, seed);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

function fbm(x, z, biome, periodX = 0, periodZ = 0) {
  let value = 0;
  let amplitude = 0.55;
  let frequency = 1;
  let norm = 0;
  for (let octave = 0; octave < biome.octaves; octave++) {
    value += amplitude * valueNoise(x * frequency, z * frequency, biome.seed,
      periodX * frequency, periodZ * frequency);
    norm += amplitude;
    amplitude *= biome.persistence;
    frequency *= biome.lacunarity;
  }
  return value / norm;
}

/**
 * Raw height noise in boxels at a world cell: no wrap, no rounding. The
 * noise tiles on its own lattice, so a chunk build can sample it on a
 * coarse grid that runs a little past the wrapped edge.
 */
export function noiseHeight(wx, wz, biome = DEFAULT_BIOME) {
  const broad = fbm(wx * biome.broad.frequency, wz * biome.broad.frequency, biome,
    biome.broad.frequency * WORLD_WIDTH_CELLS, biome.broad.frequency * WORLD_DEPTH_CELLS);
  const hills = fbm(wx * biome.hills.frequency + biome.hills.offsetX,
    wz * biome.hills.frequency + biome.hills.offsetZ, biome,
    biome.hills.frequency * WORLD_WIDTH_CELLS, biome.hills.frequency * WORLD_DEPTH_CELLS);
  const fine = valueNoise(wx * biome.fine.frequency + biome.fine.offsetX,
    wz * biome.fine.frequency + biome.fine.offsetZ, biome.seed,
    biome.fine.frequency * WORLD_WIDTH_CELLS, biome.fine.frequency * WORLD_DEPTH_CELLS);
  return biome.baseHeight
    + biome.broad.amplitude * (broad - 0.5)
    + biome.hills.amplitude * (hills - 0.5)
    + biome.fine.amplitude * (fine - 0.5);
}

/** Round a raw height to whole boxels and clamp it to the biome's range. */
export function clampHeight(h, biome = DEFAULT_BIOME) {
  return Math.max(biome.minHeight, Math.min(biome.maxHeight, Math.round(h)));
}

/** Top ground height in boxels at a world cell column (wrapped on the torus). */
export function heightAt(ix, iz, biome = DEFAULT_BIOME) {
  const { x: wx, z: wz } = wrapCell(ix, iz);
  return clampHeight(noiseHeight(wx, wz, biome), biome);
}

/**
 * Surface kind of a column: the first matching rule in the biome's
 * surfaceRules. A rule can limit the top height (minHeight, maxHeight) and
 * the column hash (minHash, maxHash). The hash is uniform in [0, 1) and
 * depends only on the column and the biome seed.
 */
export function surfaceAt(ix, iz, top, biome = DEFAULT_BIOME) {
  const { x: wx, z: wz } = wrapCell(ix, iz);
  const hash = hash2(wx * 3 + 11, wz * 5 + 7, biome.seed);
  for (const rule of biome.surfaceRules) {
    if (rule.minHeight !== undefined && top < rule.minHeight) continue;
    if (rule.maxHeight !== undefined && top > rule.maxHeight) continue;
    if (rule.minHash !== undefined && hash <= rule.minHash) continue;
    if (rule.maxHash !== undefined && hash >= rule.maxHash) continue;
    return rule.surface;
  }
  return biome.defaultSurface;
}

/** Flat palette colour of the surface boxel: no lighting, no shadow. */
export function surfaceColourAt(ix, iz, top, biome = DEFAULT_BIOME) {
  return biome.surfaces[surfaceAt(ix, iz, top, biome)];
}

/** Grain brightness of the surface boxel (0..255 scale). */
export function brightnessAt(ix, iz, biome = DEFAULT_BIOME) {
  const { x: wx, z: wz } = wrapCell(ix, iz);
  return biome.grainMin
    + Math.floor(hash2(wx * 17 + 5, wz * 13 + 3, biome.seed) * biome.grainLevels);
}
