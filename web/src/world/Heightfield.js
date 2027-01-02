/**
 * Heightfield — the seeded toroidal terrain that the streaming world samples.
 *
 * Every function takes integer boxel cell coordinates (ix, iz) in world
 * space. The world is a torus 6 km x 6 km (see WorldGrid.js), so every
 * lookup wraps to the wrapped cell first; both edges wrap straight across.
 * The same inputs always give the same value, so any chunk or any far splat
 * can be built on its own and seams cannot appear, even across the wrap.
 *
 * The land is one 3 km x 3 km continent, split into a 3 x 3 grid of 1 km
 * biomes; open ocean is on every side. Land heights blend from one biome
 * recipe to the next within a band on each side of a biome border, and every
 * land biome ramps down to the ocean height within a band along the coast.
 * So the terrain has no cliffs at biome borders or at the shore, and any
 * point can still be sampled on its own. Open water colour follows the
 * distance from the shore: light cyan at the coast to blue-black far out.
 *
 * Heights are in boxels (2 cm each), between the biome's minHeight and
 * maxHeight. The surface kind of a column (grass, sand, rock, flower dots,
 * soft patch fields and so on) comes from the biome's ordered surface
 * rules; each kind has its colour in the biome palette. Top-surface boxels
 * vary in grain brightness over the biome's grain range.
 */
import { BOXEL_METRES } from '../base/constants.js';
import { DEFAULT_BIOME, LAND_BIOMES, OCEAN_BIOME } from './Biomes.js';
import {
  WORLD_WIDTH_CELLS,
  WORLD_DEPTH_CELLS,
  LAND_WIDTH_CELLS,
  LAND_DEPTH_CELLS,
  LAND_ORIGIN_X_CELLS,
  LAND_ORIGIN_Z_CELLS,
  BIOME_CELLS,
  LAND_BIOMES_PER_SIDE,
  isLandCell,
  shoreDistanceAt,
  wrapCell
} from './WorldGrid.js';

export const SEED = DEFAULT_BIOME.seed;
export const MAX_HEIGHT = DEFAULT_BIOME.maxHeight;
export const MIN_HEIGHT = DEFAULT_BIOME.minHeight;
export const EARTH_COLOUR = DEFAULT_BIOME.earthColour;

/** Blend band on each side of a biome border, in cells (80 m). */
export const BLEND_CELLS = 4000;
/** Ramp from ocean height up to land height along the coast, in cells (80 m). */
export const COAST_CELLS = 4000;
/** Default patch noise frequency per cell: about 20 m patches. */
const PATCH_FREQUENCY = 0.001;
/** Seed adder for the patch noise so it differs from the height noise. */
const PATCH_SEED = 0x5bd1e995;

const smooth = t => t * t * (3 - 2 * t);
const clamp01 = value => (value < 0 ? 0 : value > 1 ? 1 : value);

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
 * Raw height noise in boxels of one biome recipe at a world cell: no wrap, no
 * rounding, no biome blend. The noise tiles on its own lattice, so a chunk
 * build can sample it on a coarse grid that runs a little past the wrapped
 * edge.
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

// Reusable scratch space for the two-axis biome blend weights.
const colIndex = [0, 0, 0];
const colWeight = [0, 0, 0];
const rowIndex = [0, 0, 0];
const rowWeight = [0, 0, 0];

/**
 * Fill the blend weights along one land axis: the biome that holds the
 * coordinate, plus a fading share for a neighbour inside the blend band.
 * At a border the two sides share the weight equally, so the blended height
 * is the same from both sides. Returns how many entries were written.
 */
function fillAxis(value, index, weight) {
  const column = Math.max(0, Math.min(LAND_BIOMES_PER_SIDE - 1, Math.floor(value / BIOME_CELLS)));
  const t = (value - column * BIOME_CELLS) / BIOME_CELLS;
  const band = BLEND_CELLS / BIOME_CELLS;
  const prev = 0.5 * smooth(clamp01(1 - t / band));
  const next = 0.5 * smooth(clamp01(1 - (1 - t) / band));
  const own = 1 - prev - next;
  let count = 0;
  if (prev > 0 && column > 0) {
    index[count] = column - 1;
    weight[count] = prev;
    count++;
  }
  index[count] = column;
  weight[count] = own;
  count++;
  if (next > 0 && column < LAND_BIOMES_PER_SIDE - 1) {
    index[count] = column + 1;
    weight[count] = next;
    count++;
  }
  return count;
}

/** Blended raw land height at canonical land cell (wx, wz), before coast ramp. */
function landNoiseHeight(wx, wz) {
  const cols = fillAxis(wx - LAND_ORIGIN_X_CELLS, colIndex, colWeight);
  const rows = fillAxis(wz - LAND_ORIGIN_Z_CELLS, rowIndex, rowWeight);
  if (cols === 1 && rows === 1) {
    return noiseHeight(wx, wz, LAND_BIOMES[rowIndex[0] * LAND_BIOMES_PER_SIDE + colIndex[0]]);
  }
  let total = 0;
  let height = 0;
  for (let r = 0; r < rows; r++) {
    const rowBase = rowIndex[r] * LAND_BIOMES_PER_SIDE;
    for (let c = 0; c < cols; c++) {
      const w = rowWeight[r] * colWeight[c];
      total += w;
      height += w * noiseHeight(wx, wz, LAND_BIOMES[rowBase + colIndex[c]]);
    }
  }
  return height / total;
}

/** 0 at the coast edge, 1 from the inland end of the coast ramp onward. */
function coastFactor(wx, wz) {
  const lx = wx - LAND_ORIGIN_X_CELLS;
  const lz = wz - LAND_ORIGIN_Z_CELLS;
  const edge = Math.min(lx, LAND_WIDTH_CELLS - lx, lz, LAND_DEPTH_CELLS - lz);
  if (edge >= COAST_CELLS) return 1;
  return smooth(clamp01(edge / COAST_CELLS));
}

/**
 * Raw terrain noise in boxels at canonical wrapped world cells (no rounding).
 * Used by chunk builds on a coarse grid that can run past a land edge.
 * Ocean cells give the flat ocean height; land cells blend the biome recipes
 * across biome borders and ramp down to the ocean height at the coast.
 */
export function terrainNoiseAt(wx, wz) {
  const oceanHeight = OCEAN_BIOME.baseHeight;
  if (!isLandCell(wx, wz)) return oceanHeight;
  const lx = wx - LAND_ORIGIN_X_CELLS;
  const lz = wz - LAND_ORIGIN_Z_CELLS;
  const bx = Math.floor(lx / BIOME_CELLS);
  const bz = Math.floor(lz / BIOME_CELLS);
  let raw;
  const dx = Math.min(lx - bx * BIOME_CELLS, (bx + 1) * BIOME_CELLS - lx);
  const dz = Math.min(lz - bz * BIOME_CELLS, (bz + 1) * BIOME_CELLS - lz);
  if (dx >= BLEND_CELLS && dz >= BLEND_CELLS) {
    // Well inside one biome: no blend, no weight scratch space.
    raw = noiseHeight(wx, wz, LAND_BIOMES[bz * LAND_BIOMES_PER_SIDE + bx]);
  } else {
    raw = landNoiseHeight(wx, wz);
  }
  const coast = coastFactor(wx, wz);
  if (coast >= 1) return raw;
  return oceanHeight + (raw - oceanHeight) * coast;
}

/** Top ground height in boxels at a world cell column (wrapped on the torus). */
export function heightAt(ix, iz) {
  const { x: wx, z: wz } = wrapCell(ix, iz);
  if (!isLandCell(wx, wz)) return OCEAN_BIOME.baseHeight;
  return clampHeight(terrainNoiseAt(wx, wz), DEFAULT_BIOME);
}

/**
 * Surface kind of a column: the first matching rule in the biome's
 * surfaceRules. A rule can limit the top height (minHeight, maxHeight), the
 * column hash (minHash, maxHash) for single-cell dots, and the patch noise
 * (minPatch, maxPatch, optional patchFrequency) for soft fields. The hash
 * is uniform in [0, 1) and depends only on the column and the biome seed;
 * the patch noise is smooth over the wrapped world.
 */
export function surfaceAt(ix, iz, top, biome = DEFAULT_BIOME) {
  const { x: wx, z: wz } = wrapCell(ix, iz);
  const hash = hash2(wx * 3 + 11, wz * 5 + 7, biome.seed);
  // One or two patch frequencies per biome; keep them in local slots so a
  // surface lookup allocates nothing.
  let freqA = -1;
  let valueA = 0;
  let freqB = -1;
  let valueB = 0;
  for (const rule of biome.surfaceRules) {
    if (rule.minHeight !== undefined && top < rule.minHeight) continue;
    if (rule.maxHeight !== undefined && top > rule.maxHeight) continue;
    if (rule.minHash !== undefined && hash <= rule.minHash) continue;
    if (rule.maxHash !== undefined && hash >= rule.maxHash) continue;
    if (rule.minPatch !== undefined || rule.maxPatch !== undefined) {
      const frequency = rule.patchFrequency ?? PATCH_FREQUENCY;
      let patch;
      if (frequency === freqA) {
        patch = valueA;
      } else if (frequency === freqB) {
        patch = valueB;
      } else {
        patch = valueNoise(wx * frequency, wz * frequency, biome.seed ^ PATCH_SEED,
          frequency * WORLD_WIDTH_CELLS, frequency * WORLD_DEPTH_CELLS);
        if (freqA < 0) {
          freqA = frequency;
          valueA = patch;
        } else {
          freqB = frequency;
          valueB = patch;
        }
      }
      if (rule.minPatch !== undefined && patch <= rule.minPatch) continue;
      if (rule.maxPatch !== undefined && patch >= rule.maxPatch) continue;
    }
    return rule.surface;
  }
  return biome.defaultSurface;
}

/**
 * Water colour at a distance from the nearest land, in metres: follows the
 * water ramp from light cyan at the shore to blue-black far out.
 */
export function waterColourAt(distance, ramp = OCEAN_BIOME.waterRamp) {
  let i = 1;
  while (i < ramp.length - 1 && distance >= ramp[i].at) i++;
  const a = ramp[i - 1];
  const b = ramp[i];
  const span = b.at - a.at;
  const t = span > 0 ? clamp01((distance - a.at) / span) : 0;
  const red = ((a.colour >> 16) & 255) + ((((b.colour >> 16) & 255) - ((a.colour >> 16) & 255)) * t);
  const green = ((a.colour >> 8) & 255) + ((((b.colour >> 8) & 255) - ((a.colour >> 8) & 255)) * t);
  const blue = (a.colour & 255) + (((b.colour & 255) - (a.colour & 255)) * t);
  return (Math.round(red) << 16) | (Math.round(green) << 8) | Math.round(blue);
}

/**
 * Flat palette colour of the surface boxel: no lighting, no shadow. Open
 * water takes its colour from the distance to the nearest shore.
 */
export function surfaceColourAt(ix, iz, top, biome = DEFAULT_BIOME) {
  if (biome.waterRamp) {
    return waterColourAt(shoreDistanceAt(ix, iz) * BOXEL_METRES, biome.waterRamp);
  }
  return biome.surfaces[surfaceAt(ix, iz, top, biome)];
}

/** Grain brightness of the surface boxel (0..255 scale). */
export function brightnessAt(ix, iz, biome = DEFAULT_BIOME) {
  const { x: wx, z: wz } = wrapCell(ix, iz);
  return biome.grainMin
    + Math.floor(hash2(wx * 17 + 5, wz * 13 + 3, biome.seed) * biome.grainLevels);
}
