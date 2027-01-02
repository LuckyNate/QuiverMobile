/**
 * WorldGrid — the toroidal world layout and its biome lookup.
 *
 * The world is a flat torus 6 km wide and 3 km deep, made of two 3 km
 * squares side by side: the west square is land, split into a 3 x 3 grid
 * of 1 km biomes; the east square is open ocean. Every edge of the land
 * leads to open ocean, and every edge of the ocean leads back to land.
 *
 * The west and east edges wrap straight across. The north and south edges
 * also shift x by 3 km (half the world width): going north or south off
 * the land puts you in the ocean, and going north or south off the ocean
 * puts you back on the land.
 *
 * Ground is 2 cm boxels, so the world is 300,000 x 150,000 cells and one
 * biome is 50,000 cells square.
 */
import { BOXEL_METRES } from '../base/constants.js';
import { LAND_BIOMES, OCEAN_BIOME } from './Biomes.js';

export const WORLD_WIDTH_M = 6000;
export const WORLD_DEPTH_M = 3000;
export const LAND_WIDTH_M = 3000;
/** The sea floor is one 8 m chunk below the sea surface; only the surface is drawn. */
export const OCEAN_DEPTH_M = 8;
/** Width of the north/south edge shift: half the world width (3 km). */
export const HALF_WIDTH_M = WORLD_WIDTH_M / 2;
export const BIOME_METRES = 1000;
export const LAND_BIOMES_PER_SIDE = LAND_WIDTH_M / BIOME_METRES;
export const WORLD_WIDTH_CELLS = Math.round(WORLD_WIDTH_M / BOXEL_METRES);
export const WORLD_DEPTH_CELLS = Math.round(WORLD_DEPTH_M / BOXEL_METRES);
export const LAND_WIDTH_CELLS = Math.round(LAND_WIDTH_M / BOXEL_METRES);
export const HALF_WIDTH_CELLS = WORLD_WIDTH_CELLS / 2;
export const BIOME_CELLS = Math.round(BIOME_METRES / BOXEL_METRES);
/** Centre cell of the middle land biome: where the spawn search starts. */
export const SPAWN_CELL_X = LAND_WIDTH_CELLS / 2;
export const SPAWN_CELL_Z = WORLD_DEPTH_CELLS / 2;

export const wrapValue = (value, period) => ((value % period) + period) % period;

/**
 * World cell (ix, iz) wrapped onto the torus: x in [0, WORLD_WIDTH_CELLS),
 * z in [0, WORLD_DEPTH_CELLS). Every wrap in z also shifts x by half the
 * world width, so the north and south edges of the land meet ocean and
 * the north and south edges of the ocean meet land.
 */
export function wrapCell(ix, iz) {
  const turns = Math.floor(iz / WORLD_DEPTH_CELLS);
  return {
    x: wrapValue(ix + turns * HALF_WIDTH_CELLS, WORLD_WIDTH_CELLS),
    z: iz - turns * WORLD_DEPTH_CELLS
  };
}

/** World position (x, z) in metres wrapped onto the torus, same as wrapCell. */
export function wrapMetres(x, z) {
  const turns = Math.floor(z / WORLD_DEPTH_M);
  return {
    x: wrapValue(x + turns * HALF_WIDTH_M, WORLD_WIDTH_M),
    z: z - turns * WORLD_DEPTH_M
  };
}

/** Land biome index 0..8 at a world cell, or -1 on the ocean. */
export function biomeIndexAt(ix, iz) {
  const { x: wx, z: wz } = wrapCell(ix, iz);
  if (wx >= LAND_WIDTH_CELLS) return -1;
  const bx = Math.floor(wx / BIOME_CELLS);
  const bz = Math.floor(wz / BIOME_CELLS);
  return bz * LAND_BIOMES_PER_SIDE + bx;
}

/** Biome recipe at a world cell: one of the nine land biomes or the ocean. */
export function biomeAt(ix, iz) {
  const index = biomeIndexAt(ix, iz);
  return index < 0 ? OCEAN_BIOME : LAND_BIOMES[index];
}
