/**
 * WorldGrid — the toroidal world layout and its biome lookup.
 *
 * The world is a torus 6 km wide and 3 km deep: walking past any edge
 * brings you back on the far side with the same terrain. The west half
 * (3 km x 3 km) is land, split into a 3 x 3 grid of 1 km biomes; the east
 * half (3 km x 3 km) is open ocean, so going east off the land crosses
 * 3 km of ocean before the west edge of the land comes back.
 *
 * Ground is 2 cm boxels, so the world is 300,000 x 150,000 cells and one
 * biome is 50,000 cells square.
 */
import { BOXEL_METRES } from '../base/constants.js';
import { LAND_BIOMES, OCEAN_BIOME } from './Biomes.js';

export const WORLD_WIDTH_M = 6000;
export const WORLD_DEPTH_M = 3000;
export const LAND_WIDTH_M = 3000;
export const BIOME_METRES = 1000;
export const LAND_BIOMES_PER_SIDE = LAND_WIDTH_M / BIOME_METRES;
export const WORLD_WIDTH_CELLS = Math.round(WORLD_WIDTH_M / BOXEL_METRES);
export const WORLD_DEPTH_CELLS = Math.round(WORLD_DEPTH_M / BOXEL_METRES);
export const LAND_WIDTH_CELLS = Math.round(LAND_WIDTH_M / BOXEL_METRES);
export const BIOME_CELLS = Math.round(BIOME_METRES / BOXEL_METRES);
/** Centre cell of the middle land biome: where the spawn search starts. */
export const SPAWN_CELL_X = LAND_WIDTH_CELLS / 2;
export const SPAWN_CELL_Z = WORLD_DEPTH_CELLS / 2;

export const wrapValue = (value, period) => ((value % period) + period) % period;

/** World cell x wrapped into [0, WORLD_WIDTH_CELLS). */
export const wrapCellX = ix => wrapValue(ix, WORLD_WIDTH_CELLS);
/** World cell z wrapped into [0, WORLD_DEPTH_CELLS). */
export const wrapCellZ = iz => wrapValue(iz, WORLD_DEPTH_CELLS);
/** World x in metres wrapped into [0, WORLD_WIDTH_M). */
export const wrapMetresX = x => wrapValue(x, WORLD_WIDTH_M);
/** World z in metres wrapped into [0, WORLD_DEPTH_M). */
export const wrapMetresZ = z => wrapValue(z, WORLD_DEPTH_M);

/** Land biome index 0..8 at a world cell, or -1 on the ocean. */
export function biomeIndexAt(ix, iz) {
  const wx = wrapCellX(ix);
  if (wx >= LAND_WIDTH_CELLS) return -1;
  const wz = wrapCellZ(iz);
  const bx = Math.floor(wx / BIOME_CELLS);
  const bz = Math.floor(wz / BIOME_CELLS);
  return bz * LAND_BIOMES_PER_SIDE + bx;
}

/** Biome recipe at a world cell: one of the nine land biomes or the ocean. */
export function biomeAt(ix, iz) {
  const index = biomeIndexAt(ix, iz);
  return index < 0 ? OCEAN_BIOME : LAND_BIOMES[index];
}
