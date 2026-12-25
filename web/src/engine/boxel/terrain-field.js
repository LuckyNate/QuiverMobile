/**
 * TerrainField — stage 2 of the boxel data pipeline: the cubic-pixel height
 * field that fills Plancks with colored solid boxels.
 *
 * Data goes one way: spec -> curve -> field -> tile -> streamer -> consumers.
 * This module imports only the spec and the curve stage. A field is a frozen
 * data record:
 *
 *   {
 *     kind: 'terrain-field',
  *   planck,              edge of one Planck in metres
 *     curve,               the curve record that defines solidity
 *     floorMetres,         elevation in metres of boxel row 0
 *     slopeBound,          upper bound of |grad height| in metres per metre
 *     marchSlope,          slope the ray marcher steps with
 *     hasTone              true when the curve has a grass-tone noise
 *     hasBiome             true when the curve has a biome noise
 *   }
 *
 * Elevation is in metres with sea level at 0. Boxel row `wy` covers
 * elevations `[floorMetres + wy * planck, floorMetres + (wy + 1) * planck)`,
 * so a column of `heightBoxels` rows rises to elevation
 * `floorMetres + heightBoxels * planck`. The seeded curve floor is -100 m;
 * custom curves without a `floorMetres` field use 0.
 *
 * The sea is water below sea level: `fieldSeaAt` is true for every boxel row
 * from the terrain top up to the row below `SEA_LEVEL_METRES` in columns whose
 * terrain is below sea level, and false on land. These pure queries describe
 * the sea volume; the renderer draws it as anchored coarse boxel-water boxes
 * (`BoxelWater.rebuildSea`, docs/WATER.md).
 *
 * The field holds no boxels and no caches. Every query is a pure function of
 * the record:
 *
 *   fieldHeightMetres(field, wx, wz)    curve height at a Planck column centre
 *   fieldHeightBoxels(field, wx, wz)    solid boxels stacked in that column
 *   fieldColumnTop(field, wx, wz)       highest solid boxel index, or -1
 *   fieldColumnTopMetres(field, wx, wz) top surface elevation in metres
 *   fieldSeaLevelBoxels(field)          first boxel row above sea level
 *   fieldSeaAt(field, wx, wy, wz)       true when the boxel is sea water
 *   fieldSeaDepthMetres(field, wx, wz)  sea water depth in metres, 0 on land
 *   fieldGradient(field, x, z, h0)      (d height / dx, d height / dz)
 *   fieldSurfaceMaterial(field, x, z)   top material id from the surface rule
 *   fieldSurfaceAt(field, wx, wz)       surface material of a Planck column
 *   fieldMaterialAt(field, wx, wy, wz)  material id of a boxel
 *   fieldColorAt(field, wx, wy, wz)     boxel color 0xRRGGBB; 0 is air
 *   fieldSolidAt(field, wx, wy, wz)     true when the boxel is solid
 *   fieldGlsl(field)                    GLSL twin of the whole field
 *
 * A Planck is the atomic volumetric spatial unit: one 1 x 1 x 1 fine cell.
 * The base world is a curve: any curve gives a height in metres for each
 * Planck column (wx, wz), and whatever lies below the curve is solid. Solid
 * boxels stack from y = 0 and each has a `color` property (sRGB hex
 * `0xRRGGBB`):
 *
 *   boxel (wx, wy, wz) is solid  <=>  wy < heightBoxels(wx, wz)
 *
 * The material of the top boxel of a column comes from its centre height h,
 * its slope, the curve's biome noise and its grass-tone noise:
 *
 *   in swamp, h <= SWAMP_MUD_HEIGHT -> swamp mud (almost black brown)
 *   in swamp                     -> swamp moss (dark green)
 *   slope >= ROCK_SLOPE          -> rock (steep faces and ridges)
 *   h >= SNOW_HEIGHT             -> snow (high gentle ground)
 *   h <= SAND_HEIGHT             -> sand (low valley floors)
 *   biome >= BIOME_GRAVEL        -> gravel (large gravel barrens)
 *   biome <= BIOME_DAMP,
 *     h <= BIOME_MUD_HEIGHT      -> mud (low damp biome ground)
 *   biome <= BIOME_DAMP          -> moss (high damp biome ground)
 *   tone > TONE_DRY              -> dry grass
 *   tone < TONE_LUSH             -> lush grass
 *   else                         -> grass
 *
 * Below the top boxel: depth 1..SOIL_DEPTH is soil, then stone; under a rock
 * top: depth 1..ROCK_DEPTH is rock, then stone. Air has color 0.
 *
 * That rule populates every Planck in O(1) from one curve sample, so no 3D
 * array is ever filled: the GPU evaluates the field's GLSL twin inside the
 * ray shader (`baseColor` answers the boxel color), and the CPU mirror,
 * streamed tiles and edits read the same numbers through the functions above.
 */

import {
  PLANCK_METRES, SEA_LEVEL_METRES, SOIL_DEPTH, ROCK_DEPTH, AIR, SOIL, GRASS, STONE, ROCK, SAND, SNOW,
  GRASS_DRY, GRASS_LUSH, GRAVEL, MUD, MOSS, SWAMP_MUD, SWAMP_MOSS,
  GRASS_COLOR, GRASS_DRY_COLOR, GRASS_LUSH_COLOR, SOIL_COLOR,
  STONE_COLOR, ROCK_COLOR, SAND_COLOR, SNOW_COLOR, GRAVEL_COLOR, MUD_COLOR, MOSS_COLOR,
  SWAMP_MUD_COLOR, SWAMP_MOSS_COLOR,
  SLOPE_SAMPLE_METRES, ROCK_SLOPE, ROCK_EDGE_AMOUNT, ROCK_EDGE_SCALE, ROCK_EDGE_SHIFT_X,
  ROCK_EDGE_SHIFT_Z, SAND_HEIGHT, SNOW_HEIGHT, BIOME_GRAVEL, BIOME_DAMP, BIOME_MUD_HEIGHT,
  TONE_DRY, TONE_LUSH, SWAMP_MUD_HEIGHT, materialColor
} from './boxel-spec.js';
import {
  DEFAULT_CURVE, curveHasTone, curveHasBiome, curveMarchSlope, normalizeCurve
} from './terrain-curve.js';

/** Terrain height in metres at world metres (x, z) for the default curve. */
export function heightAt(x, z) {
  return DEFAULT_CURVE.heightMetres(x, z);
}

/** Largest possible slope of the default curve (metres per metre). */
export const SLOPE_BOUND = DEFAULT_CURVE.slopeBound;

/**
 * Surface material of a column at world metres (x, z) from its height,
 * slope and the curve's grass-tone noise. Pure.
 */
export function surfaceMaterialFor(curve, h, slope, x, z) {
  const swamp = curve?.swamp;
  if (swamp && Math.hypot(x - swamp.x, z - swamp.z) <= swamp.radius + swamp.edge)
    return h <= SWAMP_MUD_HEIGHT ? SWAMP_MUD : SWAMP_MOSS;
  const hasTone = curveHasTone(curve);
  // Rock edges are broken up with the tone noise at a higher frequency.
  const rough = hasTone ?
    curve.tone(x * ROCK_EDGE_SCALE + ROCK_EDGE_SHIFT_X, z * ROCK_EDGE_SCALE + ROCK_EDGE_SHIFT_Z) : 0;
  if (slope + ROCK_EDGE_AMOUNT * rough >= ROCK_SLOPE) return ROCK;
  if (h >= SNOW_HEIGHT) return SNOW;
  if (h <= SAND_HEIGHT) return SAND;
  const biome = curveHasBiome(curve) ? curve.biome(x, z) : 0;
  if (biome >= BIOME_GRAVEL) return GRAVEL;
  if (biome <= BIOME_DAMP) return h <= BIOME_MUD_HEIGHT ? MUD : MOSS;
  const tone = hasTone ? curve.tone(x, z) : 0;
  if (tone > TONE_DRY) return GRASS_DRY;
  if (tone < TONE_LUSH) return GRASS_LUSH;
  return GRASS;
}

/**
 * Material of a boxel `depth` cells below the top of a column with surface
 * material `surface`, at detail level `level` (level 0 = fine boxels).
 * The soil and rock bands average away at coarse levels (SOIL_DEPTH >> level).
 * Pure.
 */
export function layerMaterial(surface, depth, level = 0) {
  if (depth <= 0) return surface;
  if (surface === ROCK) return depth <= (ROCK_DEPTH >> level) ? ROCK : STONE;
  return depth <= (SOIL_DEPTH >> level) ? SOIL : STONE;
}

/** GLSL float literal of a number (12 -> 12.0). */
const glFloat = value => {
  const s = String(value);
  return /[.eE]/.test(s) ? s : s + '.0';
};

/** True when `value` is a terrain field record. */
export function isTerrainField(value) {
  return Boolean(value && value.kind === 'terrain-field');
}

/**
 * Build a frozen terrain field record.
 * @param {number} [planck] edge of one Planck in metres
 * @param {object} [curve] any curve record that defines solidity; default is
 *   the seeded curve
 * @returns {Readonly<object>} field record
 */
export function createTerrainField(planck = PLANCK_METRES, curve = DEFAULT_CURVE) {
  if (!(planck > 0)) throw new RangeError('TerrainField needs a positive Planck size');
  const chosen = normalizeCurve(curve);
  return Object.freeze({
    kind: 'terrain-field',
    planck,
    curve: chosen,
    floorMetres: Number.isFinite(chosen.floorMetres) ? chosen.floorMetres : 0,
    slopeBound: chosen.slopeBound,
    marchSlope: curveMarchSlope(chosen),
    hasTone: curveHasTone(chosen),
    hasBiome: curveHasBiome(chosen)
  });
}

/** Terrain field record with the default Planck edge and the seeded curve. */
export const DEFAULT_FIELD = createTerrainField();

/** Terrain height in metres at Planck column centre (wx, wz). Pure. */
export function fieldHeightMetres(field, wx, wz) {
  return field.curve.heightMetres((wx + 0.5) * field.planck, (wz + 0.5) * field.planck);
}

/** Number of solid boxels stacked from boxel row 0 in a Planck column. Pure. */
export function fieldHeightBoxels(field, wx, wz) {
  const floor = field.floorMetres ?? 0;
  return Math.max(0, Math.floor((fieldHeightMetres(field, wx, wz) - floor) / field.planck + 0.5));
}

/** Highest solid boxel index of a column (heightBoxels - 1), or -1 if empty. Pure. */
export function fieldColumnTop(field, wx, wz) {
  return fieldHeightBoxels(field, wx, wz) - 1;
}

/** Top surface elevation in metres of a column. Pure. */
export function fieldColumnTopMetres(field, wx, wz) {
  return fieldHeightBoxels(field, wx, wz) * field.planck + (field.floorMetres ?? 0);
}

/** Boxel row of the sea surface: the first row above sea level. Pure. */
export function fieldSeaLevelBoxels(field) {
  return Math.max(0, Math.round((SEA_LEVEL_METRES - (field.floorMetres ?? 0)) / field.planck));
}

/**
 * True when boxel (wx, wy, wz) is sea water: below sea level and above the
 * terrain. Pure; edits are not read.
 */
export function fieldSeaAt(field, wx, wy, wz) {
  if (wy < 0 || wy >= fieldSeaLevelBoxels(field)) return false;
  return wy >= fieldHeightBoxels(field, wx, wz);
}

/** Sea water depth in metres at Planck column (wx, wz); 0 on land. Pure. */
export function fieldSeaDepthMetres(field, wx, wz) {
  return Math.max(0, SEA_LEVEL_METRES - fieldColumnTopMetres(field, wx, wz));
}

/**
 * Terrain gradient (d height / dx, d height / dz) in metres per metre at
 * world metres (x, z), as forward differences over `SLOPE_SAMPLE_METRES`.
 * Pass `h0` when the caller already has the height at (x, z). Pure.
 */
export function fieldGradient(field, x, z, h0 = field.curve.heightMetres(x, z)) {
  const e = SLOPE_SAMPLE_METRES, c = field.curve;
  return [(c.heightMetres(x + e, z) - h0) / e, (c.heightMetres(x, z + e) - h0) / e];
}

/** Surface material of the column at world metres (x, z). Pure. */
export function fieldSurfaceMaterial(field, x, z) {
  const h = field.curve.heightMetres(x, z);
  const [gx, gz] = fieldGradient(field, x, z, h);
  return surfaceMaterialFor(field.curve, h, Math.hypot(gx, gz), x, z);
}

/** Surface material of Planck column (wx, wz). Pure. */
export function fieldSurfaceAt(field, wx, wz) {
  return fieldSurfaceMaterial(field, (wx + 0.5) * field.planck, (wz + 0.5) * field.planck);
}

/** Terrain material of the boxel at world boxel (wx, wy, wz). Pure. */
export function fieldMaterialAt(field, wx, wy, wz) {
  const depth = fieldColumnTop(field, wx, wz) - wy;
  if (depth < 0) return AIR;
  const surface = fieldSurfaceAt(field, wx, wz);
  return depth === 0 ? surface : layerMaterial(surface, depth, 0);
}

/** Color (`0xRRGGBB`) of the boxel at world boxel (wx, wy, wz); 0 for air. Pure. */
export function fieldColorAt(field, wx, wy, wz) {
  return materialColor(fieldMaterialAt(field, wx, wy, wz));
}

/** True when the boxel holds solid matter. Pure. */
export function fieldSolidAt(field, wx, wy, wz) {
  return fieldColorAt(field, wx, wy, wz) !== 0;
}

/**
 * GLSL twin of a field: the curve's `float terrainHeight(vec2 p)`, the boxel
 * color constants, the slope and surface material rule, `layerColor` and
 * `int baseColor(ivec3 c)` (`0` is air). `P` must already be defined in the
 * shader. Pure.
 */
export function fieldGlsl(field) {
  const tone = curveHasTone(field.curve) ? '' : '\nfloat curveTone(vec2 p) { return 0.0; }\n';
  const biome = curveHasBiome(field.curve) ? '' : '\nfloat curveBiome(vec2 p) { return 0.0; }\n';
  const swamp = field.curve.swamp;
  const swampRule = swamp ? `  if (distance(p, vec2(${glFloat(swamp.x)}, ${glFloat(swamp.z)})) <= ${glFloat(swamp.radius + swamp.edge)}) {\n    if (h <= ${glFloat(SWAMP_MUD_HEIGHT)}) return ${SWAMP_MUD};\n    return ${SWAMP_MOSS};\n  }\n` : '';
  return `${field.curve.glsl()}
${tone}${biome}
const int GRASS_COLOR = ${GRASS_COLOR};
const int GRASS_DRY_COLOR = ${GRASS_DRY_COLOR};
const int GRASS_LUSH_COLOR = ${GRASS_LUSH_COLOR};
const int SOIL_COLOR = ${SOIL_COLOR};
const int STONE_COLOR = ${STONE_COLOR};
const int ROCK_COLOR = ${ROCK_COLOR};
const int SAND_COLOR = ${SAND_COLOR};
const int SNOW_COLOR = ${SNOW_COLOR};
const int GRAVEL_COLOR = ${GRAVEL_COLOR};
const int MUD_COLOR = ${MUD_COLOR};
const int MOSS_COLOR = ${MOSS_COLOR};
const int SWAMP_MUD_COLOR = ${SWAMP_MUD_COLOR};
const int SWAMP_MOSS_COLOR = ${SWAMP_MOSS_COLOR};
const int SOIL_DEPTH = ${SOIL_DEPTH};
const int ROCK_DEPTH = ${ROCK_DEPTH};
const float FLOOR = ${glFloat(field.floorMetres ?? 0)}; // elevation of boxel row 0

// Gradient of the smooth curve at p (metres per metre), forward differences.
// h0 is terrainHeight(p) when the caller already has it.
vec2 terrainGrad(vec2 p, float h0) {
  float e = ${glFloat(SLOPE_SAMPLE_METRES)};
  return vec2(terrainHeight(p + vec2(e, 0.0)) - h0, terrainHeight(p + vec2(0.0, e)) - h0) / e;
}

// Surface material id of a column centred at p from height (metres), slope
// (metres per metre) and the grass-tone noise.
int surfaceMaterial(vec2 p, float h, float slope) {
${swampRule}  float rough = curveTone(p * ${glFloat(ROCK_EDGE_SCALE)} + vec2(${glFloat(ROCK_EDGE_SHIFT_X)}, ${glFloat(ROCK_EDGE_SHIFT_Z)}));
  if (slope + ${glFloat(ROCK_EDGE_AMOUNT)} * rough >= ${glFloat(ROCK_SLOPE)}) return ${ROCK};
  if (h >= ${glFloat(SNOW_HEIGHT)}) return ${SNOW};
  if (h <= ${glFloat(SAND_HEIGHT)}) return ${SAND};
  float biome = curveBiome(p);
  if (biome >= ${glFloat(BIOME_GRAVEL)}) return ${GRAVEL};
  if (biome <= ${glFloat(BIOME_DAMP)}) {
    if (h <= ${glFloat(BIOME_MUD_HEIGHT)}) return ${MUD};
    return ${MOSS};
  }
  float tone = curveTone(p);
  if (tone > ${glFloat(TONE_DRY)}) return ${GRASS_DRY};
  if (tone < ${glFloat(TONE_LUSH)}) return ${GRASS_LUSH};
  return ${GRASS};
}

// Color (0xRRGGBB) of a terrain boxel at depth cells below the column top
// of detail level; 0 is air.
int layerColor(int surface, int depth, int level) {
  if (depth < 0) return 0;
  if (depth == 0) {
    if (surface == ${GRASS}) return GRASS_COLOR;
    if (surface == ${GRASS_DRY}) return GRASS_DRY_COLOR;
    if (surface == ${GRASS_LUSH}) return GRASS_LUSH_COLOR;
    if (surface == ${SOIL}) return SOIL_COLOR;
    if (surface == ${STONE}) return STONE_COLOR;
    if (surface == ${ROCK}) return ROCK_COLOR;
    if (surface == ${SAND}) return SAND_COLOR;
    if (surface == ${SNOW}) return SNOW_COLOR;
    if (surface == ${GRAVEL}) return GRAVEL_COLOR;
    if (surface == ${MUD}) return MUD_COLOR;
    if (surface == ${MOSS}) return MOSS_COLOR;
    if (surface == ${SWAMP_MUD}) return SWAMP_MUD_COLOR;
    if (surface == ${SWAMP_MOSS}) return SWAMP_MOSS_COLOR;
    return GRASS_COLOR;
  }
  if (surface == ${ROCK}) return depth <= (ROCK_DEPTH >> level) ? ROCK_COLOR : STONE_COLOR;
  return depth <= (SOIL_DEPTH >> level) ? SOIL_COLOR : STONE_COLOR;
}

// Color (0xRRGGBB) of a fine boxel at elevation FLOOR + c.y * P; 0 is air.
int baseColor(ivec3 c) {
  if (c.y < 0) return STONE_COLOR;
  vec2 ctr = (vec2(c.xz) + 0.5) * P;
  float hm = terrainHeight(ctr);
  int h = int(floor((hm - FLOOR) / P + 0.5));
  int depth = h - 1 - c.y;
  if (depth < 0) return 0;
  vec2 grad = terrainGrad(ctr, hm);
  int surf = surfaceMaterial(ctr, hm, length(grad));
  return layerColor(surf, depth, 0);
}`;
}
