/**
 * Biomes — parameter recipes for the ground that Heightfield.js generates.
 *
 * A biome recipe holds every number the terrain generator uses: the height
 * range and the noise layers that shape it, the named surface kinds and the
 * ordered rules that pick one for a column, the spawn height band, the grain
 * range and the colour of the cliff walls. Heightfield.js reads a recipe
 * instead of hard-coded numbers, so a new biome is a new object here (or a
 * copy of an existing one with a few keys changed) and the chunk streaming
 * and the far grid both pick it up without other changes.
 *
 * A surface rule can test the column height (minHeight, maxHeight) and the
 * column hash (minHash, maxHash). The hash is uniform in [0, 1) and depends
 * only on the column and the biome seed. The first matching rule gives the
 * surface kind, and the colour of that kind in `surfaces` is the boxel
 * colour. When no rule matches, defaultSurface is the kind.
 *
 * The world has nine land biomes in a 3 x 3 grid (each 1 km square, see
 * WorldGrid.js) and one ocean recipe. All nine land biomes share the meadow
 * height shape, so their borders have no cliffs; at this first pass they
 * differ only in grass colour. The ocean is flat water.
 *
 * The octave growth (lacunarity) is 2 so every noise octave tiles the
 * 6 km x 3 km world exactly.
 */

const layer = (amplitude, frequency, offsetX = 0, offsetZ = 0) =>
  Object.freeze({ amplitude, frequency, offsetX, offsetZ });
const rule = (surface, test = {}) => Object.freeze({ surface, ...test });

/** Meadow Hills: the shared height shape of every land biome. */
const MEADOW = Object.freeze({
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
  lacunarity: 2,
  /** Surface kinds (0xRRGGBB): flat colour of the top boxel of a column. */
  surfaces: Object.freeze({
    grass: 0x5c9444,
    rock: 0x8a9098,
    sand: 0xd2c193,
    flowerPale: 0xf3e79a,
    flowerPink: 0xe78fb2
  }),
  /** Surface kind of a column when no rule matches. */
  defaultSurface: 'grass',
  /** Ordered rules (first match wins): rock high, sand low, then flower dots. */
  surfaceRules: Object.freeze([
    rule('rock', { minHeight: 44 }),
    rule('sand', { maxHeight: 16 }),
    rule('flowerPale', { maxHash: 0.012 }),
    rule('flowerPink', { minHash: 1 - 0.012 })
  ]),
  /** Cliff side wall colour (0xRRGGBB). */
  earthColour: 0x5b4636,
  /** Ground heights in cells that the spawn search prefers. */
  spawnMinHeight: 18,
  spawnMaxHeight: 40,
  /** Grain brightness of a top cell: grainMin plus 0..grainLevels-1 (scale 0..255). */
  grainMin: 200,
  grainLevels: 56
});

/** A land biome: the meadow shape with its own name and grass colour. */
const landBiome = (name, grass) => Object.freeze({
  ...MEADOW,
  name,
  surfaces: Object.freeze({ ...MEADOW.surfaces, grass })
});

/**
 * The nine land biomes in the 3 x 3 grid, row by row from low z to high z
 * and west to east. First pass: only the grass colour differs.
 */
export const LAND_BIOMES = Object.freeze([
  landBiome('Straw Hills', 0xb3b24a),
  landBiome('Lime Downs', 0x8fbf4d),
  landBiome('Fern Bank', 0x4e9b47),
  landBiome('Sage Flats', 0x8fa86a),
  landBiome('Meadow Hills', 0x5c9444),
  landBiome('Pine Rise', 0x2f7d4f),
  landBiome('Olive Dale', 0x7e8c3a),
  landBiome('Mint Verge', 0x6fbf8f),
  landBiome('Teal Moss', 0x3f8f8a)
]);

/** Open Ocean: flat water, 8 cm above the lowest cell. */
export const OCEAN_BIOME = Object.freeze({
  name: 'Open Ocean',
  seed: MEADOW.seed,
  minHeight: 4,
  maxHeight: 4,
  baseHeight: 4,
  broad: layer(0, 0.0028),
  hills: layer(0, 0.011, 37.1, -19.7),
  fine: layer(0, 0.06, 5.3, 9.1),
  octaves: 1,
  persistence: 0.5,
  lacunarity: 2,
  surfaces: Object.freeze({ water: 0x2a6b9e }),
  defaultSurface: 'water',
  surfaceRules: Object.freeze([]),
  earthColour: 0x234b6b,
  spawnMinHeight: 4,
  spawnMaxHeight: 4,
  grainMin: 190,
  grainLevels: 30
});

/** The default biome: the middle land biome, where the player spawns. */
export const DEFAULT_BIOME = LAND_BIOMES[4];

/** Every biome recipe the world can use. */
export const BIOMES = Object.freeze([...LAND_BIOMES, OCEAN_BIOME]);

/** Look up a biome recipe by name; no name gives the default biome. */
export function biomeByName(name) {
  if (name == null) return DEFAULT_BIOME;
  const found = BIOMES.find(biome => biome.name === name);
  if (!found) throw new RangeError(`Unknown biome: ${name}`);
  return found;
}
