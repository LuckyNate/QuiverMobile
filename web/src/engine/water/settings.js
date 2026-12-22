/**
 * WaterSettings — settings for the passive water volume.
 *
 * The water path is passive for now: an implicit ocean fills every 1-Planck
 * column from the terrain floor up to `seaLevel`, with no particles, no
 * worker and no GPU solver. These values are frozen and shared by the
 * surface solver, the volume query and wet-Planck publication.
 *
 *   seaLevel       exclusive top of the implicit ocean in Planck Y (0 = sea)
 *   wetThreshold   amount above which a Planck counts as wet
 */
import {LIMIT} from '../core/planck.js';

export const WATER_DEFAULTS = Object.freeze({seaLevel: 0, wetThreshold: 1e-7});

export class WaterSettings {
  /**
   * @param {object} [definition]
   * @param {number} [definition.seaLevel=0] water surface Planck Y, in (-LIMIT, LIMIT)
   * @param {number} [definition.wetThreshold=1e-7] non-negative wet cutoff
   */
  constructor({seaLevel = WATER_DEFAULTS.seaLevel, wetThreshold = WATER_DEFAULTS.wetThreshold} = {}) {
    if (!Number.isInteger(seaLevel) || seaLevel <= -LIMIT || seaLevel >= LIMIT)
      throw new RangeError(`Water seaLevel must be an integer in (${-LIMIT}, ${LIMIT})`);
    if (typeof wetThreshold !== 'number' || !Number.isFinite(wetThreshold) || wetThreshold < 0)
      throw new RangeError('Water wetThreshold must be a non-negative finite number');
    this.seaLevel = seaLevel;
    this.wetThreshold = wetThreshold;
    Object.freeze(this);
  }
}
