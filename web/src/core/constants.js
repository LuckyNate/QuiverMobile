/**
 * Core numbers of the Planck volume grid.
 *
 * A Planck is the atomic cubic volume of the world, 1 cm on an edge:
 * 100 Plancks fit in one metre. SPAN_BITS octree subdivisions connect one
 * Span to its single-Planck leaves, so one Span holds SPAN_PLANCKS^3
 * theoretical Plancks and stays implicit where empty.
 */
export const PLANCKS_PER_METRE = 100;
export const PLANCK_METRES = 1 / PLANCKS_PER_METRE;
export const PLANCK_VOLUME_M3 = PLANCK_METRES ** 3;
export const SPAN_BITS = 10;
export const SPAN_PLANCKS = 1 << SPAN_BITS;
export const SPAN_METRES = SPAN_PLANCKS * PLANCK_METRES;
export const OCTREE_CHILDREN = 8;
