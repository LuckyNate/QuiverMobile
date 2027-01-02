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
 * A surface rule can test the column height (minHeight, maxHeight), the
 * column hash (minHash, maxHash) for single-cell dots, and the patch noise
 * (minPatch, maxPatch, optional patchFrequency) for soft fields of one
 * surface kind that span several metres. The first matching rule gives the
 * surface kind, and the colour of that kind in `surfaces` is the boxel
 * colour. When no rule matches, defaultSurface is the kind.
 *
 * The world has nine land biomes in a 3 x 3 grid (each 1 km square, see
 * WorldGrid.js) and one ocean recipe. The ocean recipe also holds the
 * water colour ramp: light cyan near the shore to blue-black far out. Every land biome shares the same
 * height limits (6 to 96 boxels), so the clamp is the same everywhere;
 * their shapes differ through the base height and the noise layers:
 * Pine Rise is high and rugged with snow caps, Sage Flats is nearly flat
 * with stone patches, Straw Hills has soft dunes, Teal Moss has marsh
 * pools, and so on. Heights blend across the borders between biomes, and
 * every land biome ramps down to the ocean height at the coast, so biomes
 * meet in soft slopes instead of cliffs.
 *
 * Every frequency is a whole number of lattice steps over the world width
 * (frequency * 300,000 cells is an even integer), so every noise octave
 * tiles the 6 km x 6 km world exactly.
 */

const layer = (amplitude, frequency, offsetX = 0, offsetZ = 0) =>
  Object.freeze({ amplitude, frequency, offsetX, offsetZ });
const rule = (surface, test = {}) => Object.freeze({ surface, ...test });
const surfaces = kinds => Object.freeze({ ...kinds });

/** Shared land defaults: every land biome has the same height limits. */
const landBiome = recipe => Object.freeze({
  minHeight: 6,
  maxHeight: 96,
  octaves: 3,
  persistence: 0.5,
  lacunarity: 2,
  /** Ground heights in cells that the spawn search prefers. */
  spawnMinHeight: 18,
  spawnMaxHeight: 40,
  grainMin: 200,
  grainLevels: 56,
  ...recipe,
  surfaces: surfaces(recipe.surfaces),
  surfaceRules: Object.freeze(recipe.surfaceRules)
});

/**
 * The nine land biomes in the 3 x 3 grid, row by row from low z to high z
 * and west to east. Each has its own shape, surface palette, detail rules
 * and grain.
 */
export const LAND_BIOMES = Object.freeze([
  // 0: Straw Hills — dry golden dunes with warm sand and sandstone tops.
  landBiome({
    name: 'Straw Hills',
    seed: 0x51ed270b,
    baseHeight: 24,
    broad: layer(30, 0.002),
    hills: layer(4, 0.006, 12.4, 8.8),
    fine: layer(2, 0.06, 5.3, 9.1),
    surfaces: {
      grass: 0xb3b24a,
      sand: 0xdcc47a,
      rock: 0xa8905e,
      flowerPale: 0xf5e9a6,
      flowerGold: 0xe4b74c
    },
    defaultSurface: 'grass',
    surfaceRules: [
      rule('rock', { minHeight: 34 }),
      rule('sand', { maxHeight: 19 }),
      rule('flowerPale', { patchFrequency: 0.0008, minPatch: 0.78 }),
      rule('flowerGold', { maxHash: 0.012 })
    ],
    earthColour: 0x9c7f4e,
    grainMin: 198,
    grainLevels: 60
  }),
  // 1: Lime Downs — tall rolling downs with pale chalk tops and white blooms.
  landBiome({
    name: 'Lime Downs',
    seed: 0x6b1f3c27,
    baseHeight: 38,
    broad: layer(48, 0.0032),
    hills: layer(12, 0.012, -21.7, 14.3),
    fine: layer(2, 0.06, 9.7, 4.2),
    surfaces: {
      grass: 0x8fbf4d,
      chalk: 0xe8e4cc,
      sand: 0xd6d09a,
      flowerWhite: 0xf7f7e6,
      flowerYellow: 0xeee36a
    },
    defaultSurface: 'grass',
    surfaceRules: [
      rule('chalk', { minHeight: 44 }),
      rule('sand', { maxHeight: 27 }),
      rule('flowerWhite', { patchFrequency: 0.0009, minPatch: 0.78 }),
      rule('flowerYellow', { maxHash: 0.014 })
    ],
    earthColour: 0xc9c5b4,
    grainMin: 205,
    grainLevels: 48
  }),
  // 2: Fern Bank — dark fern clumps and mossy hollows on rolling ground.
  landBiome({
    name: 'Fern Bank',
    seed: 0x2f8a6d15,
    baseHeight: 30,
    broad: layer(42, 0.003, 18.5, -6.4),
    hills: layer(14, 0.014, -7.9, 23.1),
    fine: layer(3, 0.06, 3.4, 8.7),
    persistence: 0.52,
    surfaces: {
      grass: 0x4e9b47,
      fern: 0x2c7a3a,
      moss: 0x7db35a,
      rock: 0x76806e,
      sand: 0xb8a87e,
      flowerCream: 0xeff0c4
    },
    defaultSurface: 'grass',
    surfaceRules: [
      rule('rock', { minHeight: 38 }),
      rule('sand', { maxHeight: 20 }),
      rule('fern', { patchFrequency: 0.0012, minPatch: 0.74 }),
      rule('moss', { patchFrequency: 0.0008, minPatch: 0.78 }),
      rule('flowerCream', { maxHash: 0.01 })
    ],
    earthColour: 0x4a3d2c,
    grainMin: 190,
    grainLevels: 62
  }),
  // 3: Sage Flats — nearly flat plains with gravel and stone patches.
  landBiome({
    name: 'Sage Flats',
    seed: 0x3d7a1e59,
    baseHeight: 14,
    broad: layer(6, 0.0016, -11.2, 6.5),
    hills: layer(1.5, 0.006, 4.8, -15.3),
    fine: layer(0.8, 0.06, 7.1, 2.6),
    octaves: 2,
    persistence: 0.4,
    surfaces: {
      grass: 0x8fa86a,
      gravel: 0xaaa892,
      stone: 0x9aa39a,
      sand: 0xcbc2a0,
      flowerLilac: 0xc9b9e0
    },
    defaultSurface: 'grass',
    surfaceRules: [
      rule('stone', { patchFrequency: 0.0014, minPatch: 0.76 }),
      rule('gravel', { patchFrequency: 0.0011, minPatch: 0.8 }),
      rule('sand', { maxHeight: 11 }),
      rule('flowerLilac', { maxHash: 0.01 })
    ],
    earthColour: 0x8f8a70,
    grainMin: 206,
    grainLevels: 42
  }),
  // 4: Meadow Hills — the default biome: rolling grass with flower fields.
  landBiome({
    name: 'Meadow Hills',
    seed: 0x51ed270b,
    baseHeight: 28,
    broad: layer(44, 0.0028),
    hills: layer(14, 0.011, 37.1, -19.7),
    fine: layer(3, 0.06, 5.3, 9.1),
    surfaces: {
      grass: 0x5c9444,
      rock: 0x8a9098,
      sand: 0xd2c193,
      flowerPale: 0xf3e79a,
      flowerPink: 0xe78fb2
    },
    defaultSurface: 'grass',
    surfaceRules: [
      rule('rock', { minHeight: 44 }),
      rule('sand', { maxHeight: 16 }),
      rule('flowerPale', { patchFrequency: 0.0008, minPatch: 0.8 }),
      rule('flowerPink', { patchFrequency: 0.0011, minPatch: 0.8 }),
      rule('flowerPale', { maxHash: 0.012 }),
      rule('flowerPink', { minHash: 1 - 0.012 })
    ],
    earthColour: 0x5b4636,
    grainMin: 200,
    grainLevels: 56
  }),
  // 5: Pine Rise — tall rugged mountains with rock faces and snow caps.
  landBiome({
    name: 'Pine Rise',
    seed: 0x7c2d9e41,
    baseHeight: 56,
    broad: layer(96, 0.0036, -14.6, 9.2),
    hills: layer(26, 0.014, 26.8, -4.7),
    fine: layer(3, 0.06, 1.9, 12.4),
    octaves: 4,
    persistence: 0.52,
    surfaces: {
      grass: 0x2f7d4f,
      rock: 0x767c85,
      snow: 0xeef2f5,
      scree: 0x5c6654,
      sand: 0xbfb69a,
      flowerWhite: 0xdbe9dc
    },
    defaultSurface: 'grass',
    surfaceRules: [
      rule('snow', { minHeight: 68 }),
      rule('rock', { minHeight: 50 }),
      rule('sand', { maxHeight: 28 }),
      rule('scree', { patchFrequency: 0.0012, minPatch: 0.76 }),
      rule('flowerWhite', { maxHash: 0.008 })
    ],
    earthColour: 0x4b4d52,
    grainMin: 180,
    grainLevels: 66
  }),
  // 6: Olive Dale — low olive valleys with dry grass and wildflower fields.
  landBiome({
    name: 'Olive Dale',
    seed: 0x1e6b4a83,
    baseHeight: 22,
    broad: layer(36, 0.0024, 7.6, 16.1),
    hills: layer(8, 0.009, -12.3, 5.4),
    fine: layer(2.5, 0.06, 11.2, 3.8),
    surfaces: {
      grass: 0x7e8c3a,
      dryGrass: 0xb1a75c,
      rock: 0x8c8a78,
      sand: 0xc8bb89,
      flowerYellow: 0xe8d45a,
      flowerPurple: 0x9b7fc4
    },
    defaultSurface: 'grass',
    surfaceRules: [
      rule('rock', { minHeight: 31 }),
      rule('sand', { maxHeight: 15 }),
      rule('flowerYellow', { patchFrequency: 0.0009, minPatch: 0.78 }),
      rule('dryGrass', { patchFrequency: 0.0013, minPatch: 0.74 }),
      rule('flowerPurple', { maxHash: 0.012 })
    ],
    earthColour: 0x7a6a45,
    grainMin: 198,
    grainLevels: 54
  }),
  // 7: Mint Verge — pale coastal lowlands with beach sand and pebbles.
  landBiome({
    name: 'Mint Verge',
    seed: 0x5a3f8c67,
    baseHeight: 16,
    broad: layer(26, 0.003, -9.4, 12.7),
    hills: layer(7, 0.011, 15.2, -3.6),
    fine: layer(1.5, 0.06, 6.7, 14.2),
    surfaces: {
      grass: 0x6fbf8f,
      sand: 0xe2dcbe,
      pebble: 0xa7b2ab,
      rock: 0x93a697,
      tide: 0x8fd4bd,
      flowerWhite: 0xf2fbf4
    },
    defaultSurface: 'grass',
    surfaceRules: [
      rule('rock', { minHeight: 22 }),
      rule('tide', { maxHeight: 9 }),
      rule('sand', { maxHeight: 14 }),
      rule('pebble', { patchFrequency: 0.0014, minPatch: 0.78 }),
      rule('flowerWhite', { maxHash: 0.012 })
    ],
    earthColour: 0x8a9a8a,
    grainMin: 204,
    grainLevels: 50
  }),
  // 8: Teal Moss — marshy lowlands with pools, moss hummocks and reed dots.
  landBiome({
    name: 'Teal Moss',
    seed: 0x2a8f7b35,
    baseHeight: 13,
    broad: layer(18, 0.0026, 5.3, -10.8),
    hills: layer(5, 0.012, -8.4, 17.9),
    fine: layer(2, 0.06, 13.1, 6.4),
    surfaces: {
      grass: 0x3f8f8a,
      pool: 0x2c7f96,
      moss: 0x5aa886,
      rock: 0x6b7e7c,
      sand: 0xb6c2ad,
      flowerPale: 0xd8f0e2
    },
    defaultSurface: 'grass',
    surfaceRules: [
      rule('pool', { maxHeight: 9 }),
      rule('sand', { maxHeight: 11 }),
      rule('rock', { minHeight: 17 }),
      rule('moss', { patchFrequency: 0.0012, minPatch: 0.74 }),
      rule('flowerPale', { maxHash: 0.012 })
    ],
    earthColour: 0x3d4c48,
    grainMin: 192,
    grainLevels: 58
  })
]);

/**
 * Water colour by distance from the nearest land, in metres: light cyan at
 * the shore, through blue, to blue-black at the farthest ocean point.
 */
export const WATER_RAMP = Object.freeze([
  Object.freeze({ at: 0, colour: 0xa8fff0 }),
  Object.freeze({ at: 250, colour: 0x63eee4 }),
  Object.freeze({ at: 550, colour: 0x28c8d6 }),
  Object.freeze({ at: 900, colour: 0x148fc0 }),
  Object.freeze({ at: 1300, colour: 0x0d5f9e }),
  Object.freeze({ at: 1750, colour: 0x073169 }),
  Object.freeze({ at: 2150, colour: 0x020814 })
]);

/** Open Ocean: flat water, 8 cm above the lowest cell, coloured by the water ramp. */
export const OCEAN_BIOME = Object.freeze({
  name: 'Open Ocean',
  seed: 0x51ed270b,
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
  waterRamp: WATER_RAMP,
  defaultSurface: 'water',
  surfaceRules: Object.freeze([]),
  earthColour: 0x234b6b,
  spawnMinHeight: 4,
  spawnMaxHeight: 4,
  grainMin: 190,
  grainLevels: 30
});

/** The default biome: the middle land biome, used as the height clamp default. */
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
