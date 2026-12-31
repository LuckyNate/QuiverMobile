/**
 * Base layer numbers.
 *
 * One boxel is a 2 cm cube. Integer cell coordinates count boxels from the
 * world origin. The octree has MAX_LEVEL levels: each level adds one bit per
 * axis, so a cell address is 3 * MAX_LEVEL bits and 2^MAX_LEVEL cells span
 * one axis of the world.
 */
export const BOXEL_METRES = 0.02;
export const CELLS_PER_METRE = 1 / BOXEL_METRES;
export const MAX_LEVEL = 16;
/** Cell coordinates live in [-COORD_LIMIT, COORD_LIMIT). */
export const COORD_LIMIT = 2 ** (MAX_LEVEL - 1);
