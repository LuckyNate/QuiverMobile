/**
 * SpatialIndex — sparse hierarchical index of exact occupied extents.
 *
 * Every Mixel that fits one aligned octree cell is stored in one bucket at
 * the smallest such cell. Bucket maps exist only for levels that hold
 * extents, so a large uniform extent occupies one bucket regardless of its
 * Planck volume. An extent that crosses a fixed octree cell boundary (for
 * example one spanning address zero) or is wider than a top-level cell is
 * kept whole in a small loose list checked on lookup; its volume is unchanged.
 *
 * Point lookup checks the bucket of the containing cell at every populated
 * level. Node classification reports the hierarchical states required by the
 * spec: `empty` (no extent intersects the node), `full` (one exact extent
 * covers the whole node) or `mixed` (some but not uniform coverage). Node
 * states are cached per index revision and invalidated on every change.
 */

import {exactBounds, floorDiv, MAX_SAFE_OCTREE_LEVEL} from './spatial-address.js';

const MAX_LEVEL = MAX_SAFE_OCTREE_LEVEL;
const EMPTY = Object.freeze({kind: 'empty'});
const MIXED = Object.freeze({kind: 'mixed'});
const edgeOf = level => 2 ** level;

function failType(message) {
  throw new TypeError(message);
}

function failRange(message) {
  throw new RangeError(message);
}

function assertInteger(value, name) {
  if (typeof value !== 'number' || !Number.isInteger(value))
    failType(`${name} must be an integer`);
  if (!Number.isSafeInteger(value))
    failRange(`${name} exceeds safe integer precision`);
  return value;
}

function assertLevel(level) {
  assertInteger(level, 'Node level');
  if (level < 0 || level > MAX_LEVEL)
    failRange(`Node level must be in [0, ${MAX_LEVEL}]`);
  return level;
}

function cellKey(cx, cy, cz) {
  return `${cx},${cy},${cz}`;
}

export class SpatialIndex {
  constructor() {
    /** level -> Map(cellKey -> Set<Mixel>) */
    this.levelMaps = new Map();
    /** Extents that cross fixed octree cell boundaries or exceed top level. */
    this.wide = new Set();
    /** All indexed Mixel references (same immutable records as the store). */
    this.extents = new Set();
    this.bucketCount = 0;
    this.revision = 0;
    this.cache = new Map();
  }

  get extentCount() { return this.extents.size; }
  get cachedNodeCount() { return this.cache.size; }

  _invalidate() {
    this.revision++;
    this.cache.clear();
  }

  _minimalCell(mixel) {
    const maxExtent = Math.max(mixel.w, mixel.h, mixel.l);
    let level = maxExtent <= 1 ? 0 : Math.ceil(Math.log2(maxExtent));
    while (2 ** level < maxExtent) level++;
    if (level > MAX_LEVEL) return null;
    const max = mixel.bounds.max;
    const fits = candidateLevel => {
      const edge = edgeOf(candidateLevel);
      const cx = floorDiv(mixel.x, edge);
      const cy = floorDiv(mixel.y, edge);
      const cz = floorDiv(mixel.z, edge);
      if (floorDiv(max.x - 1, edge) !== cx ||
          floorDiv(max.y - 1, edge) !== cy ||
          floorDiv(max.z - 1, edge) !== cz) return null;
      return {level: candidateLevel, cx, cy, cz};
    };
    const direct = fits(level);
    if (direct) return direct;
    if (!fits(MAX_LEVEL)) return null;
    for (let next = level + 1; next <= MAX_LEVEL; next++) {
      const cell = fits(next);
      if (cell) return cell;
    }
    return null;
  }

  insert(mixel) {
    if (!mixel || typeof mixel !== 'object' || !mixel.bounds)
      failType('SpatialIndex.insert expects a Mixel');
    if (this.extents.has(mixel)) failRange('Mixel is already indexed');
    this.extents.add(mixel);
    const cell = this._minimalCell(mixel);
    if (!cell) {
      this.wide.add(mixel);
      this._invalidate();
      return;
    }
    let map = this.levelMaps.get(cell.level);
    if (!map) {
      map = new Map();
      this.levelMaps.set(cell.level, map);
    }
    const key = cellKey(cell.cx, cell.cy, cell.cz);
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
      this.bucketCount++;
    }
    set.add(mixel);
    this._invalidate();
  }

  remove(mixel) {
    if (!this.extents.has(mixel)) failRange('Mixel is not indexed');
    this.extents.delete(mixel);
    const cell = this._minimalCell(mixel);
    if (!cell) {
      this.wide.delete(mixel);
      this._invalidate();
      return;
    }
    const map = this.levelMaps.get(cell.level);
    const key = cellKey(cell.cx, cell.cy, cell.cz);
    const set = map ? map.get(key) : null;
    if (set) {
      set.delete(mixel);
      if (!set.size) {
        map.delete(key);
        this.bucketCount--;
        if (!map.size) this.levelMaps.delete(cell.level);
      }
    }
    this._invalidate();
  }

  /**
   * Every indexed extent whose bounds intersect an axis-aligned box.
   * Visits only populated buckets: either the overlaid bucket cells (when
   * that range is small) or the populated buckets themselves.
   * @param {{min: {x:number,y:number,z:number}, max: {x:number,y:number,z:number}}} bounds
   * @returns {Set<Mixel>}
   */
  extentsIn(bounds) {
    if (!bounds || !bounds.min || !bounds.max)
      failType('SpatialIndex.extentsIn expects bounds');
    const result = new Set();
    const intersects = extent => {
      const b = extent.bounds;
      return b.min.x < bounds.max.x && bounds.min.x < b.max.x &&
             b.min.y < bounds.max.y && bounds.min.y < b.max.y &&
             b.min.z < bounds.max.z && bounds.min.z < b.max.z;
    };
    for (const mixel of this.wide)
      if (intersects(mixel)) result.add(mixel);
    for (const [level, map] of this.levelMaps) {
      const edge = edgeOf(level);
      const x0 = floorDiv(bounds.min.x, edge);
      const x1 = floorDiv(bounds.max.x - 1, edge);
      const y0 = floorDiv(bounds.min.y, edge);
      const y1 = floorDiv(bounds.max.y - 1, edge);
      const z0 = floorDiv(bounds.min.z, edge);
      const z1 = floorDiv(bounds.max.z - 1, edge);
      const cells = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1);
      if (Number.isSafeInteger(cells) && cells <= map.size) {
        for (let cz = z0; cz <= z1; cz++) {
          for (let cy = y0; cy <= y1; cy++) {
            for (let cx = x0; cx <= x1; cx++) {
              const set = map.get(cellKey(cx, cy, cz));
              if (!set) continue;
              for (const mixel of set) if (intersects(mixel)) result.add(mixel);
            }
          }
        }
      } else {
        for (const [key, set] of map) {
          const parts = key.split(',');
          const cx = Number(parts[0]), cy = Number(parts[1]), cz = Number(parts[2]);
          if (cx < x0 || cx > x1 || cy < y0 || cy > y1 || cz < z0 || cz > z1) continue;
          for (const mixel of set) if (intersects(mixel)) result.add(mixel);
        }
      }
    }
    return result;
  }

  /** Owning Mixel at one Planck address, or null. */
  mixelAt(x, y, z) {
    assertInteger(x, 'Lookup x');
    assertInteger(y, 'Lookup y');
    assertInteger(z, 'Lookup z');
    for (const mixel of this.wide)
      if (mixel.contains(x, y, z)) return mixel;
    for (const [level, map] of this.levelMaps) {
      const edge = edgeOf(level);
      const key = cellKey(floorDiv(x, edge), floorDiv(y, edge), floorDiv(z, edge));
      const set = map.get(key);
      if (!set) continue;
      for (const mixel of set)
        if (mixel.contains(x, y, z)) return mixel;
    }
    return null;
  }

  /**
   * State of one aligned cubic node at `level` (edge 2^level Plancks) with
   * aligned cell coordinate (cx, cy, cz): `empty`, `full` with its Mixel, or
   * `mixed`.
   */
  nodeState(level, cx, cy, cz) {
    assertLevel(level);
    assertInteger(cx, 'Node x');
    assertInteger(cy, 'Node y');
    assertInteger(cz, 'Node z');
    const edge = edgeOf(level);
    const minX = cx * edge;
    const minY = cy * edge;
    const minZ = cz * edge;
    if (!Number.isSafeInteger(minX) || !Number.isSafeInteger(minY) || !Number.isSafeInteger(minZ))
      failRange('Node bounds exceed safe integer precision');
    const node = exactBounds(minX, minY, minZ, edge, edge, edge);
    const key = `${level}:${cx},${cy},${cz}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    let any = false;
    for (const mixel of this.extents) {
      const b = mixel.bounds;
      if (b.max.x <= node.min.x || node.max.x <= b.min.x ||
          b.max.y <= node.min.y || node.max.y <= b.min.y ||
          b.max.z <= node.min.z || node.max.z <= b.min.z) continue;
      any = true;
      if (b.min.x <= node.min.x && b.max.x >= node.max.x &&
          b.min.y <= node.min.y && b.max.y >= node.max.y &&
          b.min.z <= node.min.z && b.max.z >= node.max.z) {
        const full = Object.freeze({kind: 'full', mixel});
        this.cache.set(key, full);
        return full;
      }
    }
    const state = any ? MIXED : EMPTY;
    this.cache.set(key, state);
    return state;
  }

  /** State of the aligned node at `level` that contains Planck (x, y, z). */
  nodeStateAt(level, x, y, z) {
    assertLevel(level);
    assertInteger(x, 'Node point x');
    assertInteger(y, 'Node point y');
    assertInteger(z, 'Node point z');
    const edge = edgeOf(level);
    return this.nodeState(level, floorDiv(x, edge), floorDiv(y, edge), floorDiv(z, edge));
  }
}
