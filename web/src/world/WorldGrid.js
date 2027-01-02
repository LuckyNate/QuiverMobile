/**
 * WorldGrid — the toroidal world layout and its biome lookup.
 *
 * The world is a flat torus 6 km x 6 km, made of 6 x 6 tiles of 1 km:
 *
 *   O O O O O O
 *   O C C C O O
 *   O C C C O O
 *   O C C C O O
 *   O O O O O O
 *   O O O O O O
 *
 * C is the land: one 3 km x 3 km continent split into a 3 x 3 grid of
 * 1 km biomes. O is open ocean. The land starts 1 km in from the west edge
 * and 1 km in from the north edge, so 1 km of ocean lies on its west and
 * north sides and 2 km on its east and south sides. Across the wrap that
 * makes 3 km of open ocean between the land and itself in both directions.
 * Every edge wraps straight across, with no shift.
 *
 * Ground is 2 cm boxels, so the world is 300,000 x 300,000 cells and one
 * biome is 50,000 cells square.
 */
import { BOXEL_METRES } from '../base/constants.js';
import { LAND_BIOMES, OCEAN_BIOME } from './Biomes.js';

export const WORLD_WIDTH_M = 6000;
export const WORLD_DEPTH_M = 6000;
export const LAND_WIDTH_M = 3000;
export const LAND_DEPTH_M = 3000;
/** West edge of the land: 1 km of ocean lies to its west. */
export const LAND_ORIGIN_X_M = 1000;
/** North edge of the land: 1 km of ocean lies to its north. */
export const LAND_ORIGIN_Z_M = 1000;
/** The sea floor is one 8 m chunk below the sea surface; only the surface is drawn. */
export const OCEAN_DEPTH_M = 8;
export const BIOME_METRES = 1000;
export const LAND_BIOMES_PER_SIDE = LAND_WIDTH_M / BIOME_METRES;
export const WORLD_WIDTH_CELLS = Math.round(WORLD_WIDTH_M / BOXEL_METRES);
export const WORLD_DEPTH_CELLS = Math.round(WORLD_DEPTH_M / BOXEL_METRES);
export const LAND_WIDTH_CELLS = Math.round(LAND_WIDTH_M / BOXEL_METRES);
export const LAND_DEPTH_CELLS = Math.round(LAND_DEPTH_M / BOXEL_METRES);
export const LAND_ORIGIN_X_CELLS = Math.round(LAND_ORIGIN_X_M / BOXEL_METRES);
export const LAND_ORIGIN_Z_CELLS = Math.round(LAND_ORIGIN_Z_M / BOXEL_METRES);
export const BIOME_CELLS = Math.round(BIOME_METRES / BOXEL_METRES);
/** Inland distance of the spawn search centre from the north coast, in metres. */
export const SHORE_SPAWN_INSET_M = 90;
/** Middle of the north shore search band: where the spawn search starts. */
export const SPAWN_CELL_X = LAND_ORIGIN_X_CELLS + LAND_WIDTH_CELLS / 2;
export const SPAWN_CELL_Z = LAND_ORIGIN_Z_CELLS + Math.round(SHORE_SPAWN_INSET_M / BOXEL_METRES);

export const wrapValue = (value, period) => ((value % period) + period) % period;

/**
 * World cell (ix, iz) wrapped onto the torus: x in [0, WORLD_WIDTH_CELLS),
 * z in [0, WORLD_DEPTH_CELLS). Both edges wrap straight across.
 */
export function wrapCell(ix, iz) {
  return {
    x: wrapValue(ix, WORLD_WIDTH_CELLS),
    z: wrapValue(iz, WORLD_DEPTH_CELLS)
  };
}

/** World position (x, z) in metres wrapped onto the torus, same as wrapCell. */
export function wrapMetres(x, z) {
  return {
    x: wrapValue(x, WORLD_WIDTH_M),
    z: wrapValue(z, WORLD_DEPTH_M)
  };
}

const LAND_CENTRE_X_M = LAND_ORIGIN_X_M + LAND_WIDTH_M / 2;
const LAND_CENTRE_Z_M = LAND_ORIGIN_Z_M + LAND_DEPTH_M / 2;
const LAND_CENTRE_X_CELLS = LAND_ORIGIN_X_CELLS + LAND_WIDTH_CELLS / 2;
const LAND_CENTRE_Z_CELLS = LAND_ORIGIN_Z_CELLS + LAND_DEPTH_CELLS / 2;

/** Wrapped distance from value to centre on one axis, in [0, period / 2]. */
function torusDistance(value, centre, period) {
  const d = wrapValue(value - centre, period);
  return d > period / 2 ? period - d : d;
}

/** Distance in metres from a world position to the nearest land, 0 on the land. */
export function shoreDistanceMetres(x, z) {
  const dx = Math.max(0, torusDistance(x, LAND_CENTRE_X_M, WORLD_WIDTH_M) - LAND_WIDTH_M / 2);
  const dz = Math.max(0, torusDistance(z, LAND_CENTRE_Z_M, WORLD_DEPTH_M) - LAND_DEPTH_M / 2);
  return Math.hypot(dx, dz);
}

/** Distance in cells from a world cell to the nearest land, 0 on the land. */
export function shoreDistanceAt(ix, iz) {
  const wx = wrapValue(ix, WORLD_WIDTH_CELLS);
  const wz = wrapValue(iz, WORLD_DEPTH_CELLS);
  const dx = Math.max(0, torusDistance(wx, LAND_CENTRE_X_CELLS, WORLD_WIDTH_CELLS) - LAND_WIDTH_CELLS / 2);
  const dz = Math.max(0, torusDistance(wz, LAND_CENTRE_Z_CELLS, WORLD_DEPTH_CELLS) - LAND_DEPTH_CELLS / 2);
  return Math.hypot(dx, dz);
}

/** True when a wrapped world cell (wx, wz) is on the land. */
export function isLandCell(wx, wz) {
  return wx >= LAND_ORIGIN_X_CELLS && wx < LAND_ORIGIN_X_CELLS + LAND_WIDTH_CELLS
    && wz >= LAND_ORIGIN_Z_CELLS && wz < LAND_ORIGIN_Z_CELLS + LAND_DEPTH_CELLS;
}

/** Land biome index 0..8 at a world cell, or -1 on the ocean. */
export function biomeIndexAt(ix, iz) {
  const { x: wx, z: wz } = wrapCell(ix, iz);
  if (!isLandCell(wx, wz)) return -1;
  const bx = Math.floor((wx - LAND_ORIGIN_X_CELLS) / BIOME_CELLS);
  const bz = Math.floor((wz - LAND_ORIGIN_Z_CELLS) / BIOME_CELLS);
  return bz * LAND_BIOMES_PER_SIDE + bx;
}

/** Biome recipe at a world cell: one of the nine land biomes or the ocean. */
export function biomeAt(ix, iz) {
  const index = biomeIndexAt(ix, iz);
  return index < 0 ? OCEAN_BIOME : LAND_BIOMES[index];
}
