/**
 * TerrainField — the cubic-pixel height field that fills Plancks with colored
 * solid boxels.
 *
 * A Planck is the atomic volumetric spatial unit: one 1 x 1 x 1 fine cell.
 * The base world is a curve: any TerrainCurve gives a height in metres for
 * each Planck column (wx, wz), and whatever lies below the curve is solid.
 * Solid boxels stack from y = 0 and each has a `color` property (sRGB hex
 * `0xRRGGBB`):
 *
 *   boxel (wx, wy, wz) is solid  <=>  wy < heightBoxels(wx, wz)
 *   colorAt(wx, wy, wz): grass color on the top boxel, soil color on the next
 *                        SOIL_DEPTH boxels, stone color below, 0 for air.
 *
 * That rule populates every Planck in O(1) from one curve sample, so no 3D
 * array is ever filled: the GPU evaluates the curve's GLSL twin inside the
 * ray shader (`baseColor` answers the boxel color), and the CPU mirror answers
 * collision, raycasts, streamed tiles and edits with the same numbers.
 */

import {
  PLANCK_METRES, SOIL_DEPTH, AIR, SOIL, GRASS, STONE,
  GRASS_COLOR, SOIL_COLOR, STONE_COLOR, materialColor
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
   * @param {number} [planck] edge of one Planck in metres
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

  /** Terrain height in metres at Planck column centre (wx, wz). */
  heightMetres(wx, wz) {
    return this.curve.heightMetres((wx + 0.5) * this.planck, (wz + 0.5) * this.planck);
  }

  /** Number of solid boxels stacked in a Planck column: top surface at height * planck. */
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

  /** Terrain layer of the boxel at world boxel (wx, wy, wz). */
  materialAt(wx, wy, wz) {
    const depth = this.columnTop(wx, wz) - wy;
    if (depth < 0) return AIR;
    if (depth === 0) return GRASS;
    if (depth <= SOIL_DEPTH) return SOIL;
    return STONE;
  }

  /** Color (`0xRRGGBB`) of the boxel at world boxel (wx, wy, wz); 0 for air. */
  colorAt(wx, wy, wz) {
    return materialColor(this.materialAt(wx, wy, wz));
  }

  /** True when the boxel holds solid matter. */
  solidAt(wx, wy, wz) {
    return this.colorAt(wx, wy, wz) !== 0;
  }

  /**
   * GLSL for this field: the curve's `float terrainHeight(vec2 p)`, the boxel
   * color constants and `int baseColor(ivec3 c)` (`0` is air). `P` must
   * already be defined in the shader.
   */
  glsl() {
    return `${this.curve.glsl()}

const int GRASS_COLOR = ${GRASS_COLOR};
const int SOIL_COLOR = ${SOIL_COLOR};
const int STONE_COLOR = ${STONE_COLOR};

// Color (0xRRGGBB) of a fine boxel (y = 0 is the world floor of the terrain); 0 is air.
int baseColor(ivec3 c) {
  if (c.y < 0) return STONE_COLOR;
  vec2 ctr = (vec2(c.xz) + 0.5) * P;
  int h = int(floor(terrainHeight(ctr) / P + 0.5));
  int depth = h - 1 - c.y;
  if (depth < 0) return 0;
  if (depth == 0) return GRASS_COLOR;
  if (depth <= ${SOIL_DEPTH}) return SOIL_COLOR;
  return STONE_COLOR;
}`;
  }

  /** GLSL of the default curve with the fine boxel color rule. */
  static glsl() {
    return new TerrainField(PLANCK_METRES, DEFAULT_CURVE).glsl();
  }
}
