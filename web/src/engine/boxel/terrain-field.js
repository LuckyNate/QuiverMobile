/**
 * TerrainField — the cubic-pixel height field that populates every 1x1x1 boxel.
 *
 * The base world is a curve: any TerrainCurve gives a height in metres for
 * each column (wx, wz), and whatever lies below the curve is solid. Column
 * (wx, wz) covers the square [wx, wx+1) x [wz, wz+1) of cubic pixels
 * (Plancks) and holds `heightBoxels(wx, wz)` solid boxels stacked from y = 0:
 *
 *   boxel (wx, wy, wz) is solid  <=>  wy < heightBoxels(wx, wz)
 *   material: grass on the top boxel, soil on the next SOIL_DEPTH boxels,
 *             stone below that, air above the top.
 *
 * That rule populates every 1x1x1 boxel in O(1) from one curve sample, so no
 * 3D array is ever filled: the GPU evaluates the curve's GLSL twin inside the
 * ray shader for any boxel it needs, and the CPU mirror answers collision,
 * raycasts, streamed tiles and edits with the same numbers.
 */

import {
  PLANCK_METRES, SOIL_DEPTH, AIR, SOIL, GRASS, STONE
} from './boxel-spec.js';
import {DEFAULT_CURVE} from './terrain-curve.js';

/** Terrain height in metres at world metres (x, z) for the default curve. */
export function heightAt(x, z) {
  return DEFAULT_CURVE.heightMetres(x, z);
}

/** Largest possible slope of the default curve (metres per metre). */
export const SLOPE_BOUND = DEFAULT_CURVE.slopeBound;

export class TerrainField {
  /**
   * @param {number} [planck] edge of one cubic pixel in metres
   * @param {import('./terrain-curve.js').TerrainCurve|{curve?: object}} [curve]
   *   any curve that defines solidity; default is the seeded curve
   */
  constructor(planck = PLANCK_METRES, curve = DEFAULT_CURVE) {
    if (!(planck > 0)) throw new RangeError('TerrainField needs a positive Planck size');
    const chosen = curve && typeof curve.heightMetres === 'function' ? curve : curve?.curve;
    if (!chosen || typeof chosen.heightMetres !== 'function' || typeof chosen.glsl !== 'function' ||
        !Number.isFinite(chosen.slopeBound) || chosen.slopeBound < 0)
      throw new TypeError('TerrainField needs a TerrainCurve with heightMetres(), glsl() and a finite slopeBound');
    this.planck = planck;
    /** The curve that defines solidity. */
    this.curve = chosen;
  }

  /** Upper bound of the curve slope in metres per metre. */
  get slopeBound() { return this.curve.slopeBound; }

  /** Terrain height in metres at column centre (wx, wz). */
  heightMetres(wx, wz) {
    return this.curve.heightMetres((wx + 0.5) * this.planck, (wz + 0.5) * this.planck);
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
   * GLSL for this field: the curve's `float terrainHeight(vec2 p)` and the
   * fine boxel material rule `int baseMaterial(ivec3 c)`. `P`, the material
   * ids and SOIL_DEPTH's literal must already be defined in the shader.
   */
  glsl() {
    return `${this.curve.glsl()}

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

  /** GLSL of the default curve with the fine boxel material rule. */
  static glsl() {
    return new TerrainField(PLANCK_METRES, DEFAULT_CURVE).glsl();
  }
}
