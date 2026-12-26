/**
 * SpatialQuery — exact occupancy queries over the authoritative WorldStore.
 *
 * Physics, objects and the player ask the same store that renders and
 * commits occupancy. The query never guesses missing occupancy; an optional
 * `ensure` callback lets the runtime load requested exact regions before a
 * query that needs them.
 */

import {MATERIAL_WATER, MATERIAL_AIR} from './constants.js';

function failType(message) {
  throw new TypeError(message);
}

function failRange(message) {
  throw new RangeError(message);
}

function isPlanck(value) {
  return typeof value === 'number' && Number.isInteger(value);
}

function checkPoint(x, y, z) {
  if (!isPlanck(x) || !isPlanck(y) || !isPlanck(z))
    failType('SpatialQuery coordinates must be integer Plancks');
}

function checkBounds(bounds) {
  if (!bounds || !bounds.min || !bounds.max)
    failType('SpatialQuery expects a bounds record');
  return bounds;
}

export class SpatialQuery {
  constructor(store, {ensure = null} = {}) {
    if (!store || !(store.mixels instanceof Map) || !store.index)
      failType('SpatialQuery needs a WorldStore');
    if (ensure !== null && typeof ensure !== 'function')
      failType('SpatialQuery ensure must be a function');
    this.store = store;
    this.ensureCallback = ensure;
  }

  /** Explicitly request exact occupancy for bounds when a loader is set. */
  ensure(bounds) {
    checkBounds(bounds);
    if (this.ensureCallback) this.ensureCallback(bounds);
  }

  /** Owning exact Mixel at a Planck address, or null. */
  mixelAt(x, y, z) {
    checkPoint(x, y, z);
    return this.store.mixelAt(x, y, z);
  }

  /** Material id at a Planck address, or MATERIAL_AIR when empty. */
  materialAt(x, y, z) {
    checkPoint(x, y, z);
    const mixel = this.store.mixelAt(x, y, z);
    return mixel ? mixel.material : MATERIAL_AIR;
  }

  occupiedAt(x, y, z) {
    checkPoint(x, y, z);
    return this.store.occupiedAt(x, y, z);
  }

  isWaterAt(x, y, z) {
    return this.materialAt(x, y, z) === MATERIAL_WATER;
  }

  /** Every exact extent intersecting bounds. */
  extentsIn(bounds) {
    checkBounds(bounds);
    return this.store.index.extentsIn(bounds);
  }

  /**
   * True when nothing occupies the half-open bounds. Extents in `ignore`
   * (a Set of Mixel records or ids) are skipped.
   */
  isFree(bounds, {ignore = null} = {}) {
    checkBounds(bounds);
    for (const extent of this.store.index.extentsIn(bounds)) {
      if (ignore && (ignore.has(extent) || ignore.has(this.store.mixelIds.get(extent))))
        continue;
      return false;
    }
    return true;
  }

  /** True when bounds intersects any extent not listed in `ignore`. */
  firstHit(bounds, {ignore = null} = {}) {
    checkBounds(bounds);
    for (const extent of this.store.index.extentsIn(bounds)) {
      if (ignore && (ignore.has(extent) || ignore.has(this.store.mixelIds.get(extent))))
        continue;
      return extent;
    }
    return null;
  }

  /**
   * Highest occupied top at or below `fromY` in the Planck column (x, z),
   * or null when the column is empty there. May return `fromY` when the
   * column is occupied right at that height.
   */
  groundBelow(x, z, fromY) {
    if (!isPlanck(x) || !isPlanck(z) || typeof fromY !== 'number' || !Number.isFinite(fromY))
      failType('groundBelow needs an integer column and a finite height');
    const bounds = {
      min: {x, y: -Number.MAX_SAFE_INTEGER, z},
      max: {x: x + 1, y: fromY, z: z + 1}
    };
    let best = null;
    for (const extent of this.store.index.extentsIn(bounds)) {
      const b = extent.bounds;
      if (b.min.x > x || b.max.x <= x || b.min.z > z || b.max.z <= z) continue;
      if (b.min.y >= fromY) continue;
      const top = Math.min(b.max.y, fromY);
      if (best === null || top > best) best = top;
    }
    return best;
  }

  /**
   * Lowest occupied bottom at or above `fromY` in the Planck column (x, z),
   * or null when the column is empty there.
   */
  ceilingAbove(x, z, fromY) {
    if (!isPlanck(x) || !isPlanck(z) || typeof fromY !== 'number' || !Number.isFinite(fromY))
      failType('ceilingAbove needs an integer column and a finite height');
    const bounds = {
      min: {x, y: fromY, z},
      max: {x: x + 1, y: Number.MAX_SAFE_INTEGER, z: z + 1}
    };
    let best = null;
    for (const extent of this.store.index.extentsIn(bounds)) {
      const b = extent.bounds;
      if (b.min.x > x || b.max.x <= x || b.min.z > z || b.max.z <= z) continue;
      if (b.max.y <= fromY) continue;
      const bottom = Math.max(b.min.y, fromY);
      if (best === null || bottom < best) best = bottom;
    }
    return best;
  }

  /** Material counts intersecting bounds (cells are Planck counts). */
  materialHistogram(bounds) {
    checkBounds(bounds);
    const counts = new Map();
    for (const extent of this.store.index.extentsIn(bounds)) {
      const b = extent.bounds;
      const w = Math.min(b.max.x, bounds.max.x) - Math.max(b.min.x, bounds.min.x);
      const h = Math.min(b.max.y, bounds.max.y) - Math.max(b.min.y, bounds.min.y);
      const l = Math.min(b.max.z, bounds.max.z) - Math.max(b.min.z, bounds.min.z);
      if (w <= 0 || h <= 0 || l <= 0) continue;
      counts.set(extent.material, (counts.get(extent.material) || 0) + w * h * l);
    }
    return counts;
  }

  /** Validate a bounds record helper. */
  checkBounds(bounds) {
    return checkBounds(bounds);
  }
}

/** Convenience bounds constructor in Plancks. */
export function planckBounds(minX, minY, minZ, maxX, maxY, maxZ) {
  if (minX >= maxX || minY >= maxY || minZ >= maxZ)
    failRange('planckBounds needs min < max on every axis');
  return Object.freeze({
    min: Object.freeze({x: minX, y: minY, z: minZ}),
    max: Object.freeze({x: maxX, y: maxY, z: maxZ})
  });
}
