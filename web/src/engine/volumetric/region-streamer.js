/**
 * RegionStreamer — schedules, caches, restores and publishes cubic world
 * regions into WorldStore, and owns one cached hierarchy builder per active
 * region.
 *
 * Focus and region coordinates are Planck coordinates. A region is one
 * aligned octree cell at the generator's region level. Wanted regions are the
 * window cube around the focus region. Missing wanted regions build
 * nearest-first within the per-step budget; wanted regions leave the window
 * by removing only their own exact extents from the store and keeping their
 * generated record in the reuse cache. Restoring a cached region re-adds its
 * extents and rebuilds its cached hierarchy. A stationary, complete focus
 * does no building, repacking or store writes.
 */

import {GENERATION} from './constants.js';
import {AggregateBuilder} from './aggregate-builder.js';

function failType(message) {
  throw new TypeError(message);
}
function failRange(message) {
  throw new RangeError(message);
}
function positiveInt(value, name) {
  if (typeof value !== 'number' || !Number.isInteger(value))
    failType(`${name} must be an integer`);
  if (value <= 0) failRange(`${name} must be positive`);
  return value;
}
function nonNegativeInt(value, name) {
  if (typeof value !== 'number' || !Number.isInteger(value))
    failType(`${name} must be an integer`);
  if (value < 0) failRange(`${name} must be non-negative`);
  return value;
}

function regionKey(tx, ty, tz) {
  return `${tx},${ty},${tz}`;
}

export class RegionStreamer {
  constructor({
    store, generator,
    window = GENERATION.STREAM_WINDOW,
    verticalWindow = window,
    budget = GENERATION.STREAM_BUDGET,
    cacheLimit = GENERATION.STREAM_CACHE,
    leafLevel = GENERATION.REGION_LEAF_LEVEL,
    hierarchy = true
  } = {}) {
    if (!store || typeof store.add !== 'function' || typeof store.remove !== 'function' ||
        !(store.mixels instanceof Map))
      failType('RegionStreamer needs a WorldStore');
    if (!generator || typeof generator.generateRegion !== 'function')
      failType('RegionStreamer needs a TerrainGenerator');
    this.store = store;
    this.generator = generator;
    this.level = generator.regionLevel;
    this.size = generator.regionSize;
    this.window = positiveInt(window, 'window');
    this.verticalWindow = positiveInt(verticalWindow, 'verticalWindow');
    this.budget = positiveInt(budget, 'budget');
    this.cacheLimit = nonNegativeInt(cacheLimit, 'cacheLimit');
    this.leafLevel = nonNegativeInt(leafLevel, 'leafLevel');
    this.hierarchy = Boolean(hierarchy);
    if (this.leafLevel > this.level)
      failRange('leafLevel must not exceed the generator region level');
    this.active = new Map();
    this.pinned = new Set();
    this.wantedKeys = new Set();
    this.cache = new Map();
    this.builders = new Map();
    this.center = null;
    this.version = 0;
    this.builds = 0;
    this.cacheHits = 0;
    this.removals = 0;
    this.disposed = false;
  }

  _cachePut(data) {
    if (this.cacheLimit === 0) return;
    this.cache.delete(data.key);
    this.cache.set(data.key, data);
    while (this.cache.size > this.cacheLimit)
      this.cache.delete(this.cache.keys().next().value);
  }

  _addActive(data) {
    const ids = [];
    try {
      for (const mixel of data.mixels)
        ids.push(this.store.add(mixel, {repack: false}));
    } catch (error) {
      for (const id of ids) {
        if (this.store.mixels.has(id)) this.store.remove(id);
      }
      throw error;
    }
    let builder = null;
    if (this.hierarchy) {
      builder = new AggregateBuilder(this.store, {
        root: {level: this.level, cx: data.tx, cy: data.ty, cz: data.tz},
        leafLevel: this.leafLevel
      });
      this.builders.set(data.key, builder);
    }
    const record = {data, ids, builder};
    this.active.set(data.key, record);
    return record;
  }

  _removeActive(key) {
    const record = this.active.get(key);
    if (!record) return null;
    for (const id of record.ids) {
      if (this.store.mixels.has(id)) this.store.remove(id);
    }
    if (record.builder) record.builder.dispose();
    this.active.delete(key);
    this.pinned.delete(key);
    this.builders.delete(key);
    this._cachePut(record.data);
    return record.data;
  }

  /**
   * Load one region immediately (explicit exact query need). The region is
   * pinned so normal window retirement keeps it until releasePinnedOutside.
   * @returns {boolean} true when the region was newly added
   */
  ensureRegion(tx, ty, tz) {
    if (this.disposed) throw new Error('RegionStreamer has been disposed');
    if (!Number.isInteger(tx) || !Number.isInteger(ty) || !Number.isInteger(tz))
      failType('Region coordinates must be integers');
    const key = regionKey(tx, ty, tz);
    if (this.active.has(key)) {
      if (!this.wantedKeys.has(key)) this.pinned.add(key);
      return false;
    }
    let data = this.cache.get(key);
    if (data) {
      this.cache.delete(key);
      this.cacheHits++;
    } else {
      data = this.generator.generateRegion(tx, ty, tz);
      this.builds++;
    }
    const record = this._addActive(data);
    if (record.builder) record.builder.update();
    if (!this.wantedKeys.has(key)) this.pinned.add(key);
    this.version++;
    return true;
  }

  /**
   * Retire pinned regions that no longer intersect any retained bounds box.
   * @param {object|object[]} bounds one bounds record or a list of them
   */
  releasePinnedOutside(bounds) {
    if (this.disposed || !this.pinned.size) return 0;
    const boxes = Array.isArray(bounds) ? bounds : [bounds];
    let removed = 0;
    for (const key of [...this.pinned]) {
      const record = this.active.get(key);
      if (!record) { this.pinned.delete(key); continue; }
      // A pinned region that has entered the wanted window is no longer an
      // extra load; the streamer owns it and keeps it until it leaves again.
      if (this.wantedKeys.has(key)) { this.pinned.delete(key); continue; }
      const b = record.data.bounds;
      let keep = false;
      for (const box of boxes) {
        if (b.max.x > box.min.x && box.max.x > b.min.x &&
            b.max.y > box.min.y && box.max.y > b.min.y &&
            b.max.z > box.min.z && box.max.z > b.min.z) {
          keep = true;
          break;
        }
      }
      if (keep) continue;
      this._removeActive(key);
      this.removals++;
      removed++;
    }
    if (removed) this.version++;
    return removed;
  }

  /**
   * Advance streaming around a focus point in Planck coordinates.
   * @param {object} focus
   * @param {{budget?: number}} [options] per-step budget override
   * @returns {object} frozen events for this step
   */
  step(focus, {budget = this.budget} = {}) {
    if (this.disposed) throw new Error('RegionStreamer has been disposed');
    if (!focus || typeof focus !== 'object')
      failType('RegionStreamer.step needs a focus object');
    const stepBudget = positiveInt(budget, 'budget');
    for (const axis of ['x', 'y', 'z']) {
      if (typeof focus[axis] !== 'number') failType(`focus.${axis} must be a number`);
      if (!Number.isFinite(focus[axis])) failRange(`focus.${axis} must be finite`);
    }
    const cx = Math.floor(focus.x / this.size);
    const cy = Math.floor(focus.y / this.size);
    const cz = Math.floor(focus.z / this.size);
    if (!Number.isSafeInteger(cx) || !Number.isSafeInteger(cy) || !Number.isSafeInteger(cz))
      failRange('focus region coordinate exceeds safe integer range');

    const half = Math.floor(this.window / 2);
    const from = -half;
    const to = this.window - half;
    const vhalf = Math.floor(this.verticalWindow / 2);
    const vfrom = -vhalf;
    const vto = this.verticalWindow - vhalf;
    const wanted = new Map();
    for (let dy = vfrom; dy < vto; dy++) {
      for (let dz = from; dz < to; dz++) {
        for (let dx = from; dx < to; dx++) {
          const tx = cx + dx, ty = cy + dy, tz = cz + dz;
          const key = regionKey(tx, ty, tz);
          wanted.set(key, {key, tx, ty, tz, distance: dx * dx + dy * dy + dz * dz});
        }
      }
    }
    this.wantedKeys = new Set(wanted.keys());
    const wantedJobs = [...wanted.values()].sort((a, b) =>
      a.distance - b.distance ||
      a.tx - b.tx || a.ty - b.ty || a.tz - b.tz);
    const added = [];
    const removed = [];
    const pending = [];
    let changed = false;
    let built = 0;
    let hits = 0;

    // 1. Install cached wanted regions at once; collect the missing ones.
    for (const job of wantedJobs) {
      if (this.active.has(job.key)) continue;
      const cached = this.cache.get(job.key);
      if (cached) {
        this.cache.delete(job.key);
        this._addActive(cached);
        this.cacheHits++;
        hits++;
        added.push(job.key);
        changed = true;
      } else {
        pending.push(job);
      }
    }

    // 2. Generate missing wanted regions nearest-first up to the budget.
    for (const job of pending) {
      if (built >= stepBudget) break;
      const data = this.generator.generateRegion(job.tx, job.ty, job.tz);
      this._addActive(data);
      this.builds++;
      built++;
      added.push(job.key);
      changed = true;
    }

    // 3. Retire active regions that left the window into the reuse cache.
    for (const key of [...this.active.keys()]) {
      if (wanted.has(key) || this.pinned.has(key)) continue;
      this._removeActive(key);
      this.removals++;
      removed.push(key);
      changed = true;
    }

    // 4. Update cached hierarchy roots for every active region.
    let aggregatedNodes = 0;
    for (const record of this.active.values()) {
      if (!record.builder) continue;
      const snapshot = record.builder.update();
      aggregatedNodes += snapshot.aggregatedNodes;
    }
    if (changed) this.version++;
    this.center = Object.freeze({x: focus.x, y: focus.y, z: focus.z});
    return Object.freeze({
      changed,
      added: Object.freeze(added),
      removed: Object.freeze(removed),
      built,
      cacheHits: hits,
      aggregatedNodes,
      regions: this.active.size,
      mixels: this.store.mixelCount,
      volumePL: this.store.volumePL,
      version: this.version
    });
  }

  /** Sorted keys of regions currently committed in the store window. */
  activeKeys() {
    return Object.freeze([...this.active.keys()].sort());
  }

  /** Published cached hierarchy roots of active regions in deterministic order. */
  get roots() {
    const keys = [...this.active.keys()].sort();
    const roots = [];
    for (const key of keys) {
      const builder = this.active.get(key).builder;
      const root = builder ? builder.root : null;
      if (root) roots.push(root);
    }
    return Object.freeze(roots);
  }

  /** Stop listening to store changes and release hierarchy builders. */
  dispose() {
    if (this.disposed) return;
    for (const record of this.active.values()) if (record.builder) record.builder.dispose();
    for (const builder of this.builders.values()) builder.dispose();
    this.active.clear();
    this.pinned.clear();
    this.cache.clear();
    this.builders.clear();
    this.center = null;
    this.disposed = true;
  }
}
