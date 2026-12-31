/**
 * Biomes — parameter recipes for the ground that Heightfield.js generates.
 *
 * A biome recipe holds every number the terrain generator uses: the height
 * range and the noise layers that shape it, the surface colours and the
 * ground heights where each one starts, the flower rates and the grain
 * range. Heightfield.js reads a recipe instead of hard-coded numbers, so a
 * new biome is a new object here (or a copy of an existing one with a few
 * keys changed) and the chunk streaming, the far grid and the splat shader
 * all pick it up without other changes.
 *
 * DEFAULT_BIOME is the Meadow Hills biome of the 0.1.0 MVP: rolling grass
 * hills, sand in the lowest hollows, rock on the high ground, and rare pale
 * and pink flower dots.
 */

const layer = (amplitude, frequency, offsetX = 0, offsetZ = 0) =>
  Object.freeze({ amplitude, frequency, offsetX, offsetZ });

export const DEFAULT_BIOME = Object.freeze({
  name: 'Meadow Hills',
  seed: 0x51ed270b,
  /** Ground height in 2 cm cells (boxels). */
  minHeight: 6,
  maxHeight: 96,
  /** Mean ground height in cells before the noise layers add their relief. */
  baseHeight: 28,
  /** Height layers: amplitude in cells, frequency per cell, noise offsets. */
  broad: layer(44, 0.0028),
  hills: layer(14, 0.011, 37.1, -19.7),
  fine: layer(3, 0.06, 5.3, 9.1),
  /** Fractal noise: octave count, falloff per octave and frequency growth. */
  octaves: 3,
  persistence: 0.5,
  lacunarity: 2.03,
  /** Surface colours (0xRRGGBB). */
  earthColour: 0x5b4636,        // cliff side walls
  grassColour: 0x5c9444,
  sandColour: 0xd2c193,
  rockColour: 0x8a9098,
  flowerPaleColour: 0xf3e79a,
  flowerPinkColour: 0xe78fb2,
  /** Ground height in cells: rock above rockAbove, sand at sandBelow or lower. */
  rockAbove: 44,
  sandBelow: 16,
  /** Share of grass cells that become a flower dot, 0..1. */
  flowerPaleRate: 0.012,
  flowerPinkRate: 0.012,
  /** Grain brightness of a top cell: grainMin plus 0..grainLevels-1 (scale 0..255). */
  grainMin: 200,
  grainLevels: 56
});

/** Every biome recipe the world can use. */
export const BIOMES = Object.freeze([DEFAULT_BIOME]);

/** Look up a biome recipe by name; no name gives the default biome. */
export function biomeByName(name) {
  if (name == null) return DEFAULT_BIOME;
  const found = BIOMES.find(biome => biome.name === name);
  if (!found) throw new RangeError(`Unknown biome: ${name}`);
  return found;
}
