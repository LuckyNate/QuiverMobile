/**
 * SurfaceSolver — passive water surface on 1-Planck columns.
 *
 * One horizontal Planck column holds one integer surface height in Plancks.
 * The terrain floor of the column is read from the shared World
 * (`world.topSolidAt`), so water never trusts a second terrain copy. Where
 * the terrain floor is below `seaLevel`, the column is wet from its floor up
 * to `seaLevel`; where the terrain is at or above sea level, or the column is
 * empty, the column is dry.
 *
 * There are no particles, velocities or worker round trips here. The surface
 * is a 1-Planck column height field: fast, local and passive until a fast
 * local active solver replaces it. Wet Plancks are [floor, surface) in each
 * column.
 */
import {LIMIT} from '../core/planck.js';
import {WaterSettings} from './settings.js';

export class SurfaceSolver {
  /**
   * @param {object} options
   * @param {object} options.world World that answers solid column floors
   * @param {WaterSettings} [options.settings]
   */
  constructor({world, settings = new WaterSettings()} = {}) {
    if (!world || typeof world.topSolidAt !== 'function')
      throw new TypeError('SurfaceSolver needs a World with topSolidAt');
    if (!settings || !Number.isInteger(settings.seaLevel))
      throw new TypeError('SurfaceSolver needs WaterSettings');
    this.world = world;
    this.settings = settings;
  }

  /**
   * Terrain floor height in Plancks at a horizontal Planck column: one above
   * the highest solid Planck, or -LIMIT when the column holds no solid matter.
   */
  floor(x, z) {
    const top = this.world.topSolidAt(x, z);
    return top === null ? -LIMIT : top + 1;
  }

  /**
   * Integer water surface height in Plancks for one column, exclusive.
   * Water fills [floor, surface). A dry column has surface = floor; an empty
   * column has surface = -LIMIT.
   */
  surface(x, z, floor = this.floor(x, z)) {
    if (floor === -LIMIT) return -LIMIT;
    return floor < this.settings.seaLevel ? this.settings.seaLevel : floor;
  }

  /** Terrain floor and exclusive surface for one column, with one floor query. */
  column(x, z) {
    const floor = this.floor(x, z);
    return {floor, surface: this.surface(x, z, floor)};
  }

  /** Wet Planck range [floor, surface) for a column, or null when dry. */
  wetRange(x, z) {
    const floor = this.floor(x, z);
    const top = this.surface(x, z, floor);
    return floor !== -LIMIT && top > floor ? {floor, top} : null;
  }

  /** True when the Planck holds passive ocean water. */
  wet(x, y, z) {
    const range = this.wetRange(x, z);
    return !!range && y >= range.floor && y < range.top;
  }
}
