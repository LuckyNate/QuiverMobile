/**
 * TerrainField — the cubic-pixel height field that populates every 1x1x1 boxel.
 *
 * The base world is a height field. Column (wx, wz) covers the square
 * [wx, wx+1) x [wz, wz+1) of cubic pixels (Plancks) and holds
 * `heightBoxels(wx, wz)` solid boxels stacked from y = 0:
 *
 *   boxel (wx, wy, wz) is solid  <=>  wy < heightBoxels(wx, wz)
 *   material: grass on the top boxel, soil on the next SOIL_DEPTH boxels,
 *             stone below that, air above the top.
 *
 * That rule populates every 1x1x1 boxel in O(1) from one height sample, so
 * no 3D array is ever filled: the GPU evaluates the same formula inside the
 * ray shader for any boxel it needs, and the CPU mirror answers collision,
 * raycasts and edits with the same numbers.
 */

import {
  PLANCK_METRES, SOIL_DEPTH, AIR, SOIL, GRASS, STONE
} from './boxel-spec.js';

/** Terrain height in metres at world metres (x, z); shared with the shader. */
export function heightAt(x, z) {
  return 0.50 + 0.22 * Math.sin(0.55 * x) + 0.15 * Math.cos(0.47 * z + 0.7)
    + 0.10 * Math.sin(0.31 * (x + z) + 1.3);
}

/** Largest possible slope of `heightAt` on the open ground (metres per metre). */
export const SLOPE_BOUND = 0.2;

export class TerrainField {
  /** @param {number} [planck] edge of one cubic pixel in metres */
  constructor(planck = PLANCK_METRES) {
    if (!(planck > 0)) throw new RangeError('TerrainField needs a positive Planck size');
    this.planck = planck;
  }

  /** Terrain height in metres at column centre (wx, wz). */
  heightMetres(wx, wz) {
    return heightAt((wx + 0.5) * this.planck, (wz + 0.5) * this.planck);
  }

  /** Number of solid boxels in a column: the top surface is at height * planck. */
  heightBoxels(wx, wz) {
    return Math.floor(this.heightMetres(wx, wz) / this.planck + 0.5);
  }

  /** Highest solid boxel index of a column (heightBoxels - 1), or -1 if empty. */
  columnTop(wx, wz) {
    return this.heightBoxels(wx, wz) - 1;
  }

  /** Top surface height in metres of a column. */
  columnTopMetres(wx, wz) {
    return this.heightBoxels(wx, wz) * this.planck;
  }

  /** Base material of the boxel at world boxel (wx, wy, wz). */
  materialAt(wx, wy, wz) {
    const depth = this.columnTop(wx, wz) - wy;
    if (depth < 0) return AIR;
    if (depth === 0) return GRASS;
    if (depth <= SOIL_DEPTH) return SOIL;
    return STONE;
  }

  /** True when the boxel holds solid matter. */
  solidAt(wx, wy, wz) {
    return this.materialAt(wx, wy, wz) !== AIR;
  }

  /**
   * GLSL for the base field: height sample and the boxel material rule.
   * `P` and the material ids must already be defined in the shader.
   */
  static glsl() {
    return `
float terrainHeight(vec2 p) {
  return 0.50 + 0.22 * sin(0.55 * p.x) + 0.15 * cos(0.47 * p.y + 0.7)
    + 0.10 * sin(0.31 * (p.x + p.y) + 1.3);
}

// Material of a fine boxel (y = 0 is the world floor of the terrain).
int baseMaterial(ivec3 c) {
  if (c.y < 0) return STONE;
  vec2 ctr = (vec2(c.xz) + 0.5) * P;
  int h = int(floor(terrainHeight(ctr) / P + 0.5));
  int depth = h - 1 - c.y;
  if (depth < 0) return AIR;
  if (depth == 0) return GRASS;
  if (depth <= ${SOIL_DEPTH}) return SOIL;
  return STONE;
}`;
  }
}
