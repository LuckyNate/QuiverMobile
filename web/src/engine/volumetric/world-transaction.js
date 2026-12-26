/**
 * WorldTransaction — validated atomic changes to the authoritative store.
 *
 * Object spawn, move and remove go through one validated transaction:
 * swept placement bounds are checked against every other occupant before
 * the old addresses are vacated and the new exact extents are claimed in
 * a single WorldStore.commitBatch revision. No partial move can publish.
 */

import {Mixel} from './mixel.js';
import {SpatialQuery} from './spatial-query.js';

function failType(message) {
  throw new TypeError(message);
}
function failRange(message) {
  throw new RangeError(message);
}

function unionBounds(a, b) {
  return {
    min: {
      x: Math.min(a.min.x, b.min.x),
      y: Math.min(a.min.y, b.min.y),
      z: Math.min(a.min.z, b.min.z)
    },
    max: {
      x: Math.max(a.max.x, b.max.x),
      y: Math.max(a.max.y, b.max.y),
      z: Math.max(a.max.z, b.max.z)
    }
  };
}

function checkPose(pose) {
  if (!pose || typeof pose !== 'object')
    failType('Object pose must be an object');
  for (const axis of ['x', 'y', 'z']) {
    if (!Number.isInteger(pose[axis]))
      failType(`Object pose ${axis} must be an integer Planck coordinate`);
  }
}

export class WorldTransaction {
  constructor({store, query = null} = {}) {
    if (!store || !(store.mixels instanceof Map) || typeof store.commitBatch !== 'function')
      failType('WorldTransaction needs a WorldStore');
    this.store = store;
    this.query = query || new SpatialQuery(store);
    this.objects = new Map();
    this.transactions = 0;
    this.committedExtents = 0;
  }

  /** Occupied extents in bounds excluding the given store ids. */
  hitsIn(bounds, ignoreIds = null) {
    const hits = [];
    for (const extent of this.store.index.extentsIn(bounds)) {
      if (ignoreIds) {
        const id = this.store.mixelIds.get(extent);
        if (ignoreIds.has(id)) continue;
      }
      hits.push(extent);
    }
    return hits;
  }

  /**
   * Validate a pose for an owner without changing the store.
   * Checks the swept box between the current pose (if any) and the target.
   */
  validatePose(owner, occupancy, pose, {existing = null} = {}) {
    checkPose(pose);
    const mixels = occupancy.mixelsAt(pose);
    const bounds = occupancy.boundsAt(pose);
    let swept = bounds;
    let ignore = null;
    if (existing) {
      swept = unionBounds(existing.bounds, bounds);
      ignore = new Set(existing.ids);
    }
    const hits = this.hitsIn(swept, ignore);
    return {ok: hits.length === 0, hits, sweptBounds: swept, bounds, mixels};
  }

  /** Place a new exact object; rejects overlaps and unknown owners. */
  spawnObject(occupancy, pose) {
    if (!occupancy || typeof occupancy.mixelsAt !== 'function')
      failType('WorldTransaction needs an ObjectOccupancy');
    checkPose(pose);
    if (this.objects.has(occupancy.owner))
      failRange(`Object owner ${String(occupancy.owner)} already exists`);
    const test = this.validatePose(occupancy.owner, occupancy, pose);
    if (!test.ok) throw new RangeError('Object placement is blocked');
    const result = this.store.commitBatch({additions: test.mixels});
    const record = {
      owner: occupancy.owner,
      occupancy,
      pose: Object.freeze({x: pose.x, y: pose.y, z: pose.z, yaw: occupancy.rotateQuarter(pose.yaw ?? 0)}),
      bounds: test.bounds,
      ids: result.ids,
      revision: result.revision
    };
    this.objects.set(occupancy.owner, record);
    this.transactions++;
    this.committedExtents += result.ids.length;
    return record;
  }

  /** Try to move an object as one validated transaction. */
  tryMoveObject(owner, pose, {returnHits = false} = {}) {
    const existing = this.objects.get(owner);
    if (!existing) throw new RangeError(`Unknown object owner ${String(owner)}`);
    checkPose(pose);
    const {occupancy} = existing;
    const targetPose = Object.freeze({
      x: pose.x, y: pose.y, z: pose.z, yaw: occupancy.rotateQuarter(pose.yaw ?? 0)
    });
    const test = this.validatePose(owner, occupancy, targetPose, {existing});
    if (!test.ok) {
      return returnHits ? {ok: false, hits: test.hits} : false;
    }
    if (existing.pose.x === targetPose.x && existing.pose.y === targetPose.y &&
        existing.pose.z === targetPose.z && existing.pose.yaw === targetPose.yaw) {
      return returnHits ? {ok: true, record: existing, moved: false} : true;
    }
    const result = this.store.commitBatch({removals: existing.ids, additions: test.mixels});
    existing.pose = targetPose;
    existing.bounds = test.bounds;
    existing.ids = result.ids;
    existing.revision = result.revision;
    this.transactions++;
    this.committedExtents += result.ids.length;
    return returnHits ? {ok: true, record: existing, moved: true} : true;
  }

  /** Move an object or throw when the swept pose is blocked. */
  moveObject(owner, pose) {
    const existing = this.objects.get(owner);
    if (!existing) throw new RangeError(`Unknown object owner ${String(owner)}`);
    checkPose(pose);
    const test = this.validatePose(owner, existing.occupancy, pose, {existing});
    if (!test.ok) throw new RangeError('Object sweep is blocked');
    const result = this.store.commitBatch({removals: existing.ids, additions: test.mixels});
    existing.pose = Object.freeze({
      x: pose.x, y: pose.y, z: pose.z, yaw: existing.occupancy.rotateQuarter(pose.yaw ?? 0)
    });
    existing.bounds = test.bounds;
    existing.ids = result.ids;
    existing.revision = result.revision;
    this.transactions++;
    this.committedExtents += result.ids.length;
    return existing;
  }

  /** Remove an object's exact extents and forget it. */
  removeObject(owner) {
    const existing = this.objects.get(owner);
    if (!existing) throw new RangeError(`Unknown object owner ${String(owner)}`);
    const result = this.store.commitBatch({removals: existing.ids});
    this.objects.delete(owner);
    this.transactions++;
    return {owner, ids: result.ids, revision: result.revision};
  }

  objectRecord(owner) {
    return this.objects.get(owner) ?? null;
  }

  /** Commit one validated batch of exact extents (used by fluid solvers). */
  commit({removals = [], additions = []} = {}) {
    for (const mixel of additions)
      if (!(mixel instanceof Mixel)) failType('WorldTransaction additions must be Mixels');
    const result = this.store.commitBatch({removals, additions});
    this.transactions++;
    this.committedExtents += result.ids.length;
    return result;
  }
}
