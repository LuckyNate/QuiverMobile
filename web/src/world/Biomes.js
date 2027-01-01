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
 * DEFAULT_BIOME is the Meadow Hills biome of the 0.1.0 MVP: rolling grass
 * hills, sand in the lowest hollows, rock on the high ground, and rare pale
 * and pink flower dots.
 */

const layer = (amplitude, frequency, offsetX = 0, offsetZ = 0) =>
  Object.freeze({ amplitude, frequency, offsetX, offsetZ });
const rule = (surface, test = {}) => Object.freeze({ surface, ...test });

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

/** Every biome recipe the world can use. */
export const BIOMES = Object.freeze([DEFAULT_BIOME]);

/** Look up a biome recipe by name; no name gives the default biome. */
export function biomeByName(name) {
  if (name == null) return DEFAULT_BIOME;
  const found = BIOMES.find(biome => biome.name === name);
  if (!found) throw new RangeError(`Unknown biome: ${name}`);
  return found;
}
