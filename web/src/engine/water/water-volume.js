/**
 * WaterVolume — passive water query surface for the new view and inspector.
 *
 * Implements the water volume interface WaterView and Inspector read:
 *
 *   occupied(x, y, z)   true when the Planck holds water
 *   amount(x, y, z)     1 for a wet Planck, 0 for a dry Planck
 *   floor(x, z)         terrain floor height in Plancks for a column
 *   surface(x, z)       exclusive water surface height in Plancks
 *   raycast(origin, d)  first wet Planck along a ray, walked by horizontal
 *                       column (Planck space, distances in Plancks)
 *   changes             Map of canonical address -> amount deviations
 *   dirty               Set of core tile hashes whose wet set changed
 *
 * An implicit ocean fills each 1-Planck column from the World solid floor up
 * to the sea level. An optional columnar wave solver (`wave`) adds a local
 * surface height offset per column: its continuous offset is rounded to an
 * integer Planck top, so wet Plancks stay full cubes in the shared World.
 * Outside the active wave window, or with no wave solver, the surface is the
 * flat sea level. There is no particle state and no second terrain copy.
 * `changes` stays empty; wet Plancks are published into the shared World by
 * WetPlanckPublisher, which marks core tile hashes in `dirty`.
 */
import {LIMIT, PERIOD, WIDTH, CHUNK, wrap, tileHash} from '../core/planck.js';
import {WaterSettings} from './settings.js';
import {SurfaceSolver} from './surface-solver.js';
import {traceWaterColumns} from './water-ray.js';

/** Canonical wet-Planck key used by the water view interface. */
export const waterAddress = (x, y, z) =>
  wrap(x, PERIOD) + PERIOD * (wrap(z, PERIOD) + PERIOD * (y + LIMIT));

export class WaterVolume {
  /**
   * @param {object} options
   * @param {object} options.world World that owns the shared partition
   * @param {WaterSettings} [options.settings]
   * @param {SurfaceSolver} [options.solver]
   * @param {object} [options.wave=null] columnar wave solver with `offset(x, z)`
   */
  constructor({world, settings = new WaterSettings(), solver = null, wave = null} = {}) {
    if (!world || typeof world.topSolidAt !== 'function')
      throw new TypeError('WaterVolume needs a World with topSolidAt');
    if (!settings || !Number.isInteger(settings.seaLevel))
      throw new TypeError('WaterVolume needs WaterSettings');
    if (wave && typeof wave.offset !== 'function')
      throw new TypeError('WaterVolume wave must expose a column offset query');
    this.world = world;
    this.settings = settings;
    this.solver = solver ?? new SurfaceSolver({world, settings});
    /** Optional columnar wave solver; null keeps the flat passive ocean. */
    this.wave = wave;
    /** Deviations from the implicit ocean; empty for the column volume. */
    this.changes = new Map();
    /** Core tile hashes whose wet set changed, for WaterView.refresh(). */
    this.dirty = new Set();
  }

  /** Terrain floor height in Plancks at a horizontal Planck column. */
  floor(x, z) { return this.solver.floor(x, z); }

  /**
   * Exclusive water surface height in Plancks at a horizontal Planck column.
   * Where a columnar wave solver is active on a wet column, its continuous
   * offset from sea level is rounded to a whole Planck; a trough at or below
   * the bed leaves the column dry.
   */
  surface(x, z, floor) {
    const bed = floor === undefined ? this.floor(x, z) : floor;
    const base = this.solver.surface(x, z, bed);
    if (!this.wave || bed === -LIMIT || bed >= this.settings.seaLevel) return base;
    const offset = this.wave.offset(x, z);
    if (offset === 0) return base;
    const top = Math.round(this.settings.seaLevel + offset);
    return top > bed ? top : bed;
  }

  /** Terrain floor and exclusive surface for one column, in one query. */
  column(x, z) {
    const floor = this.floor(x, z);
    return {floor, surface: this.surface(x, z, floor)};
  }

  /**
   * Cell-quantized water range of one LOD water column. The cell has lower
   * corner (x0, z0) and edge `cell` Plancks; floor is the terrain floor of
   * the column (world PL). Returns the full wet cells [floor, surface) or null
   * when the column holds no full wet cell.
   */
  cellRange(x0, z0, floor, cell) {
    if (floor === -LIMIT) return null;
    const half = cell >> 1;
    const top = this.surface(x0 + half, z0 + half, floor);
    const lo = Math.ceil(floor / cell) * cell;
    const hi = Math.floor(top / cell) * cell;
    return hi > lo ? {floor: lo, surface: hi} : null;
  }

  /**
   * First wet Planck along a straight ray in Planck space. The ray walks the
   * 1-Planck horizontal columns with a DDA and intersects each column's wet
   * height range directly, so it does not sample every step in metres.
   *
   * @param {{x:number,y:number,z:number}} origin ray origin in Plancks
   * @param {{x:number,y:number,z:number}} direction ray direction in Plancks
   * @param {{start?:number,reach?:number}} [options] distances in Plancks
   * @returns {null|{x:number,y:number,z:number,distance:number,amount:number}}
   */
  raycast(origin, direction, options) {
    return traceWaterColumns(this, origin, direction, options);
  }

  /** Implicit ocean wetness at one Planck, in [0, 1]. */
  baseline(x, y, z, bed = this.floor(x, z)) {
    if (bed === -LIMIT) return 0;
    return Number(y >= bed && y < this.settings.seaLevel);
  }

  /** Water amount at one Planck: 1 for wet ocean water, 0 otherwise. */
  amount(x, y, z, bed = this.floor(x, z)) {
    if (y < -LIMIT || y >= LIMIT || bed === -LIMIT || y < bed) return 0;
    return y < this.surface(x, z, bed) ? 1 : 0;
  }

  /** True when the Planck holds water. */
  occupied(x, y, z, bed = this.floor(x, z)) {
    return this.amount(x, y, z, bed) > this.settings.wetThreshold;
  }

  /** Mark the core tile covering a Planck column as dirty for the view. */
  invalidate(x, z) {
    this.dirty.add(tileHash(Math.floor(x / WIDTH), Math.floor(z / CHUNK)));
  }
}
