/**
 * WorldStore — the one authoritative exact occupancy store of the v0.2.0
 * path. It owns the disjoint exact Mixel records, the sparse SpatialIndex,
 * the exact total occupied Planck count and the store revision.
 *
 * Operations are local and exact: adding splits nothing; cutting and region
 * removal split only overlapping extents by orthogonal cuts without touching
 * interiors; merges combine compatible extents only when their union is one
 * box. Compatible touching extents around a changed region are greedily
 * repacked, while unchanged far regions keep their records and ids.
 * Occupant material and state are always preserved.
 */

import {Mixel, Boxel, canMerge, cutMixel, prismBounds, boundsIntersect} from './mixel.js';
import {SpatialIndex} from './spatial-index.js';

function failType(message) {
  throw new TypeError(message);
}

function failRange(message) {
  throw new RangeError(message);
}

function keyOfExtent(extent) {
  return `${extent.x},${extent.y},${extent.z},${extent.w},${extent.h},${extent.l}`;
}

function frozenBounds(minX, minY, minZ, maxX, maxY, maxZ) {
  return Object.freeze({
    min: Object.freeze({x: minX, y: minY, z: minZ}),
    max: Object.freeze({x: maxX, y: maxY, z: maxZ})
  });
}

function intersectBounds(a, b) {
  const minX = Math.max(a.min.x, b.min.x);
  const minY = Math.max(a.min.y, b.min.y);
  const minZ = Math.max(a.min.z, b.min.z);
  const maxX = Math.min(a.max.x, b.max.x);
  const maxY = Math.min(a.max.y, b.max.y);
  const maxZ = Math.min(a.max.z, b.max.z);
  if (minX >= maxX || minY >= maxY || minZ >= maxZ) return null;
  return frozenBounds(minX, minY, minZ, maxX, maxY, maxZ);
}

function unionBounds(list) {
  if (!list.length) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const b of list) {
    if (b.min.x < minX) minX = b.min.x;
    if (b.min.y < minY) minY = b.min.y;
    if (b.min.z < minZ) minZ = b.min.z;
    if (b.max.x > maxX) maxX = b.max.x;
    if (b.max.y > maxY) maxY = b.max.y;
    if (b.max.z > maxZ) maxZ = b.max.z;
  }
  return frozenBounds(minX, minY, minZ, maxX, maxY, maxZ);
}

export class WorldStore {
  constructor() {
    /** id -> immutable Mixel/Boxel record, pairwise disjoint. */
    this.mixels = new Map();
    /** Mixel record -> live id (reverse lookup for indexed queries). */
    this.mixelIds = new Map();
    this.index = new SpatialIndex();
    this.nextId = 1;
    this.revision = 0;
    /** Exact occupied Planck count as BigInt. */
    this.occupiedVolumePL = 0n;
    this.listeners = new Set();
  }

  get mixelCount() { return this.mixels.size; }
  get volumePL() { return this.occupiedVolumePL; }

  /**
   * Subscribe to committed occupancy or material changes. Events carry the
   * new revision and the changed bounds. Representation-only neighbor merges
   * bump the revision but do not change occupancy or material, so they do not
   * emit an event.
   * @returns {() => void} unsubscribe function
   */
  subscribe(listener) {
    if (typeof listener !== 'function') failType('WorldStore.subscribe expects a function');
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  _emitChange(bounds) {
    if (!bounds) return;
    const event = Object.freeze({revision: this.revision, bounds});
    for (const listener of this.listeners) listener(event);
  }

  _insertRaw(mixel) {
    const id = this.nextId++;
    this.mixels.set(id, mixel);
    this.mixelIds.set(mixel, id);
    this.index.insert(mixel);
    this.occupiedVolumePL += mixel.volumePL;
    return id;
  }

  _removeRaw(id) {
    const mixel = this.mixels.get(id);
    if (!mixel) throw new RangeError(`Unknown Mixel id ${id}`);
    this.mixels.delete(id);
    this.mixelIds.delete(mixel);
    this.index.remove(mixel);
    this.occupiedVolumePL -= mixel.volumePL;
    return mixel;
  }

  /** Best compatible neighbor merge for one extent: largest union, then key. */
  _bestMerge(currentId) {
    const current = this.mixels.get(currentId);
    if (!current) return null;
    const b = current.bounds;
    const near = this.index.extentsIn(frozenBounds(
      b.min.x - 1, b.min.y - 1, b.min.z - 1,
      b.max.x + 1, b.max.y + 1, b.max.z + 1));
    let best = null;
    for (const other of near) {
      if (other === current) continue;
      const otherId = this.mixelIds.get(other);
      if (otherId === undefined || otherId === currentId) continue;
      const union = canMerge(current, other);
      if (!union) continue;
      if (!best || union.volumePL > best.union.volumePL ||
          (union.volumePL === best.union.volumePL && keyOfExtent(union) < keyOfExtent(best.union)) ||
          (union.volumePL === best.union.volumePL && keyOfExtent(union) === keyOfExtent(best.union) &&
           otherId < best.id)) {
        best = {id: otherId, union};
      }
    }
    return best;
  }

  /** Locally merge one extent with compatible touching neighbors. */
  _mergeAround(id) {
    let currentId = id;
    let merged = false;
    for (;;) {
      if (!this.mixels.has(currentId)) break;
      const best = this._bestMerge(currentId);
      if (!best) break;
      this._removeRaw(currentId);
      this._removeRaw(best.id);
      currentId = this._insertRaw(best.union);
      merged = true;
    }
    return {id: currentId, merged};
  }

  /**
   * Add one exact Mixel or Boxel. Overlap is rejected before any change.
   * By default compatible touching extents in the affected neighborhood are
   * repacked; pass `{repack: false}` to keep the extent separate.
   * @returns {number} live id of the inserted or merged extent
   */
  add(mixel, {repack = true} = {}) {
    if (!(mixel instanceof Mixel)) failType('WorldStore.add expects a Mixel or Boxel');
    for (const existing of this.index.extentsIn(mixel.bounds))
      if (boundsIntersect(mixel.bounds, existing.bounds))
        throw new RangeError('Mixel overlaps existing occupancy');
    let id = this._insertRaw(mixel);
    if (repack) id = this._mergeAround(id).id;
    this.revision++;
    this._emitChange(mixel.bounds);
    return id;
  }

  /** Remove one whole extent by id and return its record. */
  remove(id) {
    const removed = this._removeRaw(id);
    this.revision++;
    this._emitChange(removed.bounds);
    return removed;
  }

  /**
   * Subtract a prism from one extent by id. Returns the live ids of the
   * remainder extents (empty when the prism does not overlap or removes all).
   */
  cut(id, prism) {
    if (!this.mixels.has(id)) throw new RangeError(`Unknown Mixel id ${id}`);
    const pBounds = prismBounds(prism);
    const mixel = this.mixels.get(id);
    if (!boundsIntersect(mixel.bounds, pBounds)) return [];
    const dirty = intersectBounds(mixel.bounds, pBounds);
    const parts = cutMixel(mixel, prism);
    this._removeRaw(id);
    const live = new Set();
    for (const part of parts) live.add(this._insertRaw(part));
    for (const partId of [...live]) {
      if (!this.mixels.has(partId)) continue;
      const result = this._mergeAround(partId);
      live.delete(partId);
      live.add(result.id);
    }
    this.revision++;
    this._emitChange(dirty);
    return [...live].filter(partId => this.mixels.has(partId));
  }

  /**
   * Remove every occupied Planck inside a prism from all overlapping extents.
   * Returns the exact removed Planck count as BigInt (0n when no change).
   */
  removeRegion(prism) {
    const pBounds = prismBounds(prism);
    const plan = [];
    const overlapping = this.index.extentsIn(pBounds);
    for (const mixel of overlapping) {
      const id = this.mixelIds.get(mixel);
      if (id === undefined) continue;
      const parts = cutMixel(mixel, prism);
      let partsVolume = 0n;
      for (const part of parts) partsVolume += part.volumePL;
      plan.push({id, mixel, parts, removed: mixel.volumePL - partsVolume});
    }
    if (!plan.length) return 0n;
    const dirty = unionBounds(plan.map(entry => intersectBounds(entry.mixel.bounds, pBounds)));
    let removed = 0n;
    const live = new Set();
    for (const entry of plan) {
      this._removeRaw(entry.id);
      removed += entry.removed;
      for (const part of entry.parts) live.add(this._insertRaw(part));
    }
    for (const partId of [...live]) {
      if (!this.mixels.has(partId)) continue;
      const result = this._mergeAround(partId);
      live.delete(partId);
      live.add(result.id);
    }
    this.revision++;
    this._emitChange(dirty);
    return removed;
  }

  /**
   * Atomically remove extents by id and add new exact extents in one
   * validated revision. Overlaps between additions, or with any surviving
   * extent, are rejected before any change. No implicit merging is done;
   * callers pass the exact extents they want committed.
   * @param {{removals?: number[], additions?: Mixel[]}} changes
   * @returns {{ids: number[], revision: number}}
   */
  commitBatch({removals = [], additions = []} = {}) {
    if (!Array.isArray(removals) || !Array.isArray(additions))
      failType('WorldStore.commitBatch expects removal and addition lists');
    const removeSet = new Set();
    for (const id of removals) {
      if (!this.mixels.has(id)) throw new RangeError(`Unknown Mixel id ${id}`);
      removeSet.add(id);
    }
    for (const mixel of additions) {
      if (!(mixel instanceof Mixel)) failType('WorldStore.commitBatch expects Mixel additions');
    }
    const removedMixels = new Set();
    for (const id of removeSet) removedMixels.add(this.mixels.get(id));
    for (let i = 0; i < additions.length; i++) {
      const a = additions[i];
      for (let j = i + 1; j < additions.length; j++) {
        if (boundsIntersect(a.bounds, additions[j].bounds))
          throw new RangeError('Mixel overlaps existing occupancy');
      }
      for (const existing of this.index.extentsIn(a.bounds)) {
        if (removedMixels.has(existing)) continue;
        if (boundsIntersect(a.bounds, existing.bounds))
          throw new RangeError('Mixel overlaps existing occupancy');
      }
    }
    if (!removeSet.size && !additions.length) return {ids: [], revision: this.revision};
    const dirty = [];
    for (const id of removeSet) {
      const mixel = this.mixels.get(id);
      if (mixel) dirty.push(mixel.bounds);
    }
    for (const id of removeSet) this._removeRaw(id);
    const ids = [];
    for (const mixel of additions) {
      ids.push(this._insertRaw(mixel));
      dirty.push(mixel.bounds);
    }
    this.revision++;
    this._emitChange(unionBounds(dirty));
    return {ids, revision: this.revision};
  }

  /** Greedily merge one extent with compatible touching neighbors. */
  mergeNeighbors(id) {
    if (!this.mixels.has(id)) throw new RangeError(`Unknown Mixel id ${id}`);
    const result = this._mergeAround(id);
    if (result.merged) this.revision++;
    return result;
  }

  /** Owning Mixel at one Planck address, or null. */
  mixelAt(x, y, z) {
    return this.index.mixelAt(x, y, z);
  }

  /** True when the Planck (x, y, z) is occupied. */
  occupiedAt(x, y, z) {
    return this.index.mixelAt(x, y, z) !== null;
  }

  /** Empty, full or mixed node state at one aligned octree cell. */
  nodeState(level, cx, cy, cz) {
    return this.index.nodeState(level, cx, cy, cz);
  }

  /** Empty, full or mixed node state at the aligned cell containing a Planck. */
  nodeStateAt(level, x, y, z) {
    return this.index.nodeStateAt(level, x, y, z);
  }

  /** Exact bounds of all occupied extents, or null when empty. */
  bounds() {
    if (!this.mixels.size) return null;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const mixel of this.mixels.values()) {
      const b = mixel.bounds;
      if (b.min.x < minX) minX = b.min.x;
      if (b.min.y < minY) minY = b.min.y;
      if (b.min.z < minZ) minZ = b.min.z;
      if (b.max.x > maxX) maxX = b.max.x;
      if (b.max.y > maxY) maxY = b.max.y;
      if (b.max.z > maxZ) maxZ = b.max.z;
    }
    return frozenBounds(minX, minY, minZ, maxX, maxY, maxZ);
  }
}

export {Mixel, Boxel};
