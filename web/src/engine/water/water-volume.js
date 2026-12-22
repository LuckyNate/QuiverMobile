/**
 * WaterVolume — passive water query surface for the new view and inspector.
 *
 * Implements the water volume interface WaterView and Inspector read:
 *
 *   occupied(x, y, z)   true when the Planck holds water
 *   amount(x, y, z)     1 for a wet Planck, 0 for a dry Planck
 *   floor(x, z)         terrain floor height in Plancks for a column
 *   surface(x, z)       exclusive water surface height in Plancks
 *   changes             Map of canonical address -> amount deviations
 *   dirty               Set of core tile hashes whose wet set changed
 *
 * Water is passive: an implicit ocean fills each 1-Planck column from the
 * World solid floor up to the sea level. There is no active solver, no
 * particle state and no second terrain copy. `changes` stays empty until a
 * fast local solver adds deviations; the map is kept so the view interface
 * does not change. Wet Plancks are published into the shared World by
 * WetPlanckPublisher, which marks core tile hashes in `dirty`.
 */
import {LIMIT, PERIOD, WIDTH, CHUNK, wrap, tileHash} from '../core/planck.js';
import {WaterSettings} from './settings.js';
import {SurfaceSolver} from './surface-solver.js';

/** Canonical wet-Planck key used by the water view interface. */
export const waterAddress = (x, y, z) =>
  wrap(x, PERIOD) + PERIOD * (wrap(z, PERIOD) + PERIOD * (y + LIMIT));

export class WaterVolume {
  /**
   * @param {object} options
   * @param {object} options.world World that owns the shared partition
   * @param {WaterSettings} [options.settings]
   * @param {SurfaceSolver} [options.solver]
   */
  constructor({world, settings = new WaterSettings(), solver = null} = {}) {
    if (!world || typeof world.topSolidAt !== 'function')
      throw new TypeError('WaterVolume needs a World with topSolidAt');
    if (!settings || !Number.isInteger(settings.seaLevel))
      throw new TypeError('WaterVolume needs WaterSettings');
    this.world = world;
    this.settings = settings;
    this.solver = solver ?? new SurfaceSolver({world, settings});
    /** Deviations from the implicit ocean; empty for the passive volume. */
    this.changes = new Map();
    /** Core tile hashes whose wet set changed, for WaterView.refresh(). */
    this.dirty = new Set();
  }

  /** Terrain floor height in Plancks at a horizontal Planck column. */
  floor(x, z) { return this.solver.floor(x, z); }

  /** Exclusive water surface height in Plancks at a horizontal Planck column. */
  surface(x, z, floor) { return floor === undefined ? this.solver.surface(x, z) : this.solver.surface(x, z, floor); }

  /** Terrain floor and exclusive surface for one column, in one query. */
  column(x, z) {
    if (typeof this.solver.column === 'function') return this.solver.column(x, z);
    const floor = this.floor(x, z);
    return {floor, surface: this.surface(x, z, floor)};
  }

  /** Implicit ocean wetness at one Planck, in [0, 1]. */
  baseline(x, y, z, bed = this.floor(x, z)) {
    if (bed === -LIMIT) return 0;
    return Number(y >= bed && y < this.settings.seaLevel);
  }

  /** Water amount at one Planck: 1 for wet ocean water, 0 otherwise. */
  amount(x, y, z, bed = this.floor(x, z)) {
    if (y < -LIMIT || y >= LIMIT || bed === -LIMIT || y < bed) return 0;
    return y < this.solver.surface(x, z, bed) ? 1 : 0;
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
