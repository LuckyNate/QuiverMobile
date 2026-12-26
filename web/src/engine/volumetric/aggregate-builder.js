/**
 * AggregateBuilder — cached hierarchical presentation summaries built from a
 * committed WorldStore. It never owns occupancy; the store stays the one
 * authoritative source.
 *
 * A cache root is one aligned octree cell. Below it, nodes are either full
 * (one uniform occupant covers the whole cell), empty (absent), or mixed
 * (partial coverage and/or multiple materials). Mixed internal nodes hold
 * cached aggregate sums and children; leaf mixed nodes hold exact aggregate
 * sums and references to the resident exact extents.
 *
 * Only branches that intersect a committed occupancy/material change are
 * rebuilt. Ancestor aggregates are recomputed bottom-up from child sums.
 * Unchanged revisions perform no aggregation. Coarse greedy Mixels keep their
 * source level and aggregate semantics; a mixed coarse Mixel is explicitly a
 * presentation proxy, never an assertion that its box is fully occupied.
 */

import {exactBounds, floorDiv, MAX_SAFE_OCTREE_LEVEL} from './spatial-address.js';

function failType(message) {
  throw new TypeError(message);
}

function failRange(message) {
  throw new RangeError(message);
}

function assertInteger(value, label) {
  if (typeof value !== 'number' || !Number.isInteger(value))
    failType(`${label} must be an integer`);
  if (!Number.isSafeInteger(value))
    failRange(`${label} exceeds safe integer range`);
  return value;
}

function cellEdge(level) {
  return 2 ** level;
}

function cellCapacity(level) {
  const edge = BigInt(cellEdge(level));
  return edge * edge * edge;
}

function cellBounds(level, cx, cy, cz) {
  const edge = cellEdge(level);
  return exactBounds(cx * edge, cy * edge, cz * edge, edge, edge, edge);
}

function boundsIntersect(a, b) {
  return a.min.x < b.max.x && b.min.x < a.max.x &&
         a.min.y < b.max.y && b.min.y < a.max.y &&
         a.min.z < b.max.z && b.min.z < a.max.z;
}

function intersectsAny(bounds, list) {
  for (const other of list)
    if (boundsIntersect(bounds, other)) return true;
  return false;
}

function addCounts(target, source) {
  for (const [key, count] of source)
    target.set(key, (target.get(key) || 0n) + count);
  return target;
}

function sameCounts(a, b) {
  if (a.size !== b.size) return false;
  for (const [key, count] of a)
    if (!b.has(key) || b.get(key) !== count) return false;
  return true;
}

/** Exact occupied Planck count and per-material sums inside one node box. */
function intersectionStats(extents, bounds) {
  let occupiedCount = 0n;
  const materialCounts = new Map();
  let uniform = true;
  let seen = false;
  let material = null;
  let state = null;
  for (const mixel of extents) {
    const b = mixel.bounds;
    const ox = Math.min(b.max.x, bounds.max.x) - Math.max(b.min.x, bounds.min.x);
    if (ox <= 0) continue;
    const oy = Math.min(b.max.y, bounds.max.y) - Math.max(b.min.y, bounds.min.y);
    if (oy <= 0) continue;
    const oz = Math.min(b.max.z, bounds.max.z) - Math.max(b.min.z, bounds.min.z);
    if (oz <= 0) continue;
    const volume = BigInt(ox) * BigInt(oy) * BigInt(oz);
    occupiedCount += volume;
    materialCounts.set(mixel.material, (materialCounts.get(mixel.material) || 0n) + volume);
    if (!seen) {
      seen = true;
      material = mixel.material;
      state = mixel.state;
    } else if (uniform &&
               (!Object.is(material, mixel.material) || !Object.is(state, mixel.state))) {
      uniform = false;
    }
  }
  return {occupiedCount, materialCounts, uniform, material, state};
}

function makeFullNode(level, cx, cy, cz, bounds, capacity, material, state) {
  return Object.freeze({
    level, cx, cy, cz, bounds,
    kind: 'full',
    capacity,
    occupiedCount: capacity,
    occupancyFraction: 1,
    materialCounts: new Map([[material, capacity]]),
    material,
    state,
    children: null,
    references: null
  });
}

function makeMixedNode(level, cx, cy, cz, bounds, capacity, stats, children, references) {
  return Object.freeze({
    level, cx, cy, cz, bounds,
    kind: 'mixed',
    capacity,
    occupiedCount: stats.occupiedCount,
    occupancyFraction: Number(stats.occupiedCount) / Number(capacity),
    materialCounts: stats.materialCounts,
    material: null,
    state: null,
    children: children ? Object.freeze(children) : null,
    references: references ? Object.freeze(references) : null
  });
}

function geometryKey(proxy) {
  return `${proxy.x},${proxy.y},${proxy.z},${proxy.w},${proxy.h},${proxy.l}`;
}

function boundsProps(bounds) {
  return {
    bounds,
    x: bounds.min.x,
    y: bounds.min.y,
    z: bounds.min.z,
    w: bounds.max.x - bounds.min.x,
    h: bounds.max.y - bounds.min.y,
    l: bounds.max.z - bounds.min.z
  };
}

function proxyFromFullNode(node) {
  const capacity = cellCapacity(node.level);
  const geom = boundsProps(node.bounds);
  const materialCounts = new Map(node.materialCounts);
  return Object.freeze({
    kind: 'full',
    proxy: false,
    level: node.level,
    ...geom,
    cellCapacity: capacity,
    cellOccupiedCount: capacity,
    cellMaterialCounts: new Map([[node.material, capacity]]),
    capacity: node.capacity,
    occupiedCount: node.occupiedCount,
    occupancyFraction: 1,
    materialCounts,
    material: node.material,
    state: node.state
  });
}

function proxyFromMixedNode(node) {
  const capacity = cellCapacity(node.level);
  const geom = boundsProps(node.bounds);
  const stats = {occupiedCount: node.occupiedCount, materialCounts: new Map(node.materialCounts)};
  return Object.freeze({
    kind: 'mixed',
    proxy: true,
    level: node.level,
    ...geom,
    cellCapacity: capacity,
    cellOccupiedCount: node.occupiedCount,
    cellMaterialCounts: new Map(node.materialCounts),
    capacity: node.capacity,
    occupiedCount: node.occupiedCount,
    occupancyFraction: node.occupancyFraction,
    materialCounts: stats.materialCounts,
    material: null,
    state: null
  });
}

function compatibleProxies(a, b) {
  if (a.kind !== b.kind || a.level !== b.level) return false;
  if (a.kind === 'full')
    return Object.is(a.material, b.material) && Object.is(a.state, b.state);
  return a.cellCapacity === b.cellCapacity &&
         a.cellOccupiedCount === b.cellOccupiedCount &&
         sameCounts(a.cellMaterialCounts, b.cellMaterialCounts);
}

/** Union geometry when two extents touch on one face and form one box. */
function rectangularUnion(a, b) {
  if (a.x === b.x && a.w === b.w && a.y === b.y && a.h === b.h) {
    if (a.z + a.l === b.z) return {x: a.x, y: a.y, z: a.z, w: a.w, h: a.h, l: a.l + b.l};
    if (b.z + b.l === a.z) return {x: a.x, y: a.y, z: b.z, w: a.w, h: a.h, l: a.l + b.l};
  }
  if (a.y === b.y && a.h === b.h && a.z === b.z && a.l === b.l) {
    if (a.x + a.w === b.x) return {x: a.x, y: a.y, z: a.z, w: a.w + b.w, h: a.h, l: a.l};
    if (b.x + b.w === a.x) return {x: b.x, y: a.y, z: a.z, w: a.w + b.w, h: a.h, l: a.l};
  }
  if (a.x === b.x && a.w === b.w && a.z === b.z && a.l === b.l) {
    if (a.y + a.h === b.y) return {x: a.x, y: a.y, z: a.z, w: a.w, h: a.h + b.h, l: a.l};
    if (b.y + b.h === a.y) return {x: a.x, y: b.y, z: a.z, w: a.w, h: a.h + b.h, l: a.l};
  }
  return null;
}

function mergeProxyPair(a, b, geometry) {
  const bounds = exactBounds(geometry.x, geometry.y, geometry.z,
    geometry.w, geometry.h, geometry.l);
  const capacity = a.capacity + b.capacity;
  const occupiedCount = a.occupiedCount + b.occupiedCount;
  const materialCounts = addCounts(new Map(a.materialCounts), b.materialCounts);
  return Object.freeze({
    kind: a.kind,
    proxy: a.kind === 'mixed',
    level: a.level,
    ...boundsProps(bounds),
    cellCapacity: a.cellCapacity,
    cellOccupiedCount: a.cellOccupiedCount,
    cellMaterialCounts: new Map(a.cellMaterialCounts),
    capacity,
    occupiedCount,
    occupancyFraction: Number(occupiedCount) / Number(capacity),
    materialCounts,
    material: a.kind === 'full' ? a.material : null,
    state: a.kind === 'full' ? a.state : null
  });
}

function compareProxyGeometry(a, b) {
  if (a.x !== b.x) return a.x - b.x;
  if (a.y !== b.y) return a.y - b.y;
  if (a.z !== b.z) return a.z - b.z;
  if (a.w !== b.w) return a.w - b.w;
  if (a.h !== b.h) return a.h - b.h;
  if (a.l !== b.l) return a.l - b.l;
  if (a.level !== b.level) return a.level - b.level;
  return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
}

function mergeProxyList(raw) {
  const proxies = raw.slice();
  for (;;) {
    let best = null;
    for (let i = 0; i < proxies.length; i++) {
      for (let j = i + 1; j < proxies.length; j++) {
        const a = proxies[i];
        const b = proxies[j];
        if (!compatibleProxies(a, b)) continue;
        const geometry = rectangularUnion(a, b);
        if (!geometry) continue;
        const capacity = a.capacity + b.capacity;
        const occupiedCount = a.occupiedCount + b.occupiedCount;
        const geoKey = `${geometry.x},${geometry.y},${geometry.z},${geometry.w},${geometry.h},${geometry.l}`;
        const pairKey = `${geometryKey(a)}|${geometryKey(b)}`;
        if (!best ||
            capacity > best.capacity ||
            (capacity === best.capacity && occupiedCount > best.occupiedCount) ||
            (capacity === best.capacity && occupiedCount === best.occupiedCount &&
             (geoKey < best.geoKey || (geoKey === best.geoKey && pairKey < best.pairKey)))) {
          best = {i, j, geometry, capacity, occupiedCount, geoKey, pairKey};
        }
      }
    }
    if (!best) break;
    const merged = mergeProxyPair(proxies[best.i], proxies[best.j], best.geometry);
    proxies.splice(best.j, 1);
    proxies.splice(best.i, 1);
    proxies.push(merged);
  }
  proxies.sort(compareProxyGeometry);
  return Object.freeze(proxies);
}

export class AggregateBuilder {
  /**
   * @param {WorldStore} store authoritative store
   * @param {{root: {level: number, cx: number, cy: number, cz: number},
   *          leafLevel?: number}} options cache root cell and optional leaf level
   */
  constructor(store, {root, leafLevel = 0} = {}) {
    if (!store || typeof store.subscribe !== 'function' || !(store.mixels instanceof Map))
      failType('AggregateBuilder expects a WorldStore');
    if (!root || typeof root !== 'object')
      failType('AggregateBuilder needs a root cell');
    const level = assertInteger(root.level, 'root.level');
    if (level < 0 || level > MAX_SAFE_OCTREE_LEVEL)
      failRange(`root.level must be between 0 and ${MAX_SAFE_OCTREE_LEVEL}`);
    const cx = assertInteger(root.cx, 'root.cx');
    const cy = assertInteger(root.cy, 'root.cy');
    const cz = assertInteger(root.cz, 'root.cz');
    const leaf = assertInteger(leafLevel, 'leafLevel');
    if (leaf < 0 || leaf > level)
      failRange('leafLevel must be between 0 and root.level');
    this.store = store;
    this.rootSpec = Object.freeze({level, cx, cy, cz});
    this.rootBounds = cellBounds(level, cx, cy, cz);
    this.leafLevel = leaf;
    this.root = null;
    this.builtRevision = null;
    this.pendingDirty = [];
    this._buildCount = 0;
    this.coarseCache = new Map();
    this.lastStats = Object.freeze({revision: 0, aggregatedNodes: 0, dirty: false});
    this.unsubscribe = store.subscribe(event => {
      this.pendingDirty.push(event.bounds);
    });
  }

  /** Stop receiving store changes. */
  dispose() {
    this.unsubscribe();
  }

  _extentsIn(bounds) {
    const found = [];
    for (const mixel of this.store.mixels.values())
      if (boundsIntersect(mixel.bounds, bounds)) found.push(mixel);
    return found;
  }

  _buildNode(level, cx, cy, cz, extents, bounds, capacity) {
    if (!extents.length) return null;
    for (const mixel of extents) {
      const b = mixel.bounds;
      if (b.min.x <= bounds.min.x && b.max.x >= bounds.max.x &&
          b.min.y <= bounds.min.y && b.max.y >= bounds.max.y &&
          b.min.z <= bounds.min.z && b.max.z >= bounds.max.z) {
        this._buildCount++;
        return makeFullNode(level, cx, cy, cz, bounds, capacity,
          mixel.material, mixel.state);
      }
    }
    const stats = intersectionStats(extents, bounds);
    if (stats.occupiedCount === 0n) return null;
    if (stats.occupiedCount === capacity && stats.uniform) {
      this._buildCount++;
      return makeFullNode(level, cx, cy, cz, bounds, capacity,
        stats.material, stats.state);
    }
    if (level <= this.leafLevel || level === 0) {
      this._buildCount++;
      return makeMixedNode(level, cx, cy, cz, bounds, capacity, stats,
        null, [...extents]);
    }
    const childLevel = level - 1;
    const childCapacity = cellCapacity(childLevel);
    const children = new Array(8).fill(null);
    let any = false;
    for (let idx = 0; idx < 8; idx++) {
      const dx = idx & 1;
      const dy = (idx >> 1) & 1;
      const dz = (idx >> 2) & 1;
      const childCx = cx * 2 + dx;
      const childCy = cy * 2 + dy;
      const childCz = cz * 2 + dz;
      const childBounds = cellBounds(childLevel, childCx, childCy, childCz);
      const childExtents = [];
      for (const mixel of extents)
        if (boundsIntersect(mixel.bounds, childBounds)) childExtents.push(mixel);
      if (!childExtents.length) continue;
      const child = this._buildNode(childLevel, childCx, childCy, childCz,
        childExtents, childBounds, childCapacity);
      children[idx] = child;
      if (child) any = true;
    }
    if (!any) return null;
    return this._makeParentNode(level, cx, cy, cz, bounds, capacity, children);
  }

  _makeParentNode(level, cx, cy, cz, bounds, capacity, children) {
    this._buildCount++;
    let occupiedCount = 0n;
    const materialCounts = new Map();
    let allFull = true;
    let firstMaterial = null;
    let firstState = null;
    let firstSet = false;
    for (let idx = 0; idx < 8; idx++) {
      const child = children[idx];
      if (!child) {
        allFull = false;
        continue;
      }
      occupiedCount += child.occupiedCount;
      addCounts(materialCounts, child.materialCounts);
      if (child.kind !== 'full') {
        allFull = false;
      } else if (!firstSet) {
        firstSet = true;
        firstMaterial = child.material;
        firstState = child.state;
      } else if (!Object.is(firstMaterial, child.material) ||
                 !Object.is(firstState, child.state)) {
        allFull = false;
      }
    }
    if (occupiedCount === 0n) return null;
    if (allFull && occupiedCount === capacity) {
      return makeFullNode(level, cx, cy, cz, bounds, capacity, firstMaterial, firstState);
    }
    return makeMixedNode(level, cx, cy, cz, bounds, capacity,
      {occupiedCount, materialCounts}, children, null);
  }

  _refreshNode(node, dirtyList) {
    if (!node) return null;
    if (!intersectsAny(node.bounds, dirtyList)) return node;
    if (node.kind === 'full' || node.level <= this.leafLevel || node.level === 0) {
      const extents = this._extentsIn(node.bounds);
      return this._buildNode(node.level, node.cx, node.cy, node.cz,
        extents, node.bounds, node.capacity);
    }
    const childLevel = node.level - 1;
    const childCapacity = cellCapacity(childLevel);
    const children = node.children ? [...node.children] : new Array(8).fill(null);
    let touched = false;
    for (let idx = 0; idx < 8; idx++) {
      const dx = idx & 1;
      const dy = (idx >> 1) & 1;
      const dz = (idx >> 2) & 1;
      const childCx = node.cx * 2 + dx;
      const childCy = node.cy * 2 + dy;
      const childCz = node.cz * 2 + dz;
      const childBounds = cellBounds(childLevel, childCx, childCy, childCz);
      if (!intersectsAny(childBounds, dirtyList)) continue;
      touched = true;
      const existing = children[idx];
      if (existing) {
        children[idx] = this._refreshNode(existing, dirtyList);
      } else {
        const extents = this._extentsIn(childBounds);
        if (extents.length) {
          children[idx] = this._buildNode(childLevel, childCx, childCy, childCz,
            extents, childBounds, childCapacity);
        }
      }
    }
    if (!touched) return node;
    return this._makeParentNode(node.level, node.cx, node.cy, node.cz,
      node.bounds, node.capacity, children);
  }

  /** Build or update the cache from committed store occupancy. */
  update() {
    if (this.builtRevision === null) {
      this._buildCount = 0;
      const extents = this._extentsIn(this.rootBounds);
      this.root = this._buildNode(this.rootSpec.level,
        this.rootSpec.cx, this.rootSpec.cy, this.rootSpec.cz,
        extents, this.rootBounds, cellCapacity(this.rootSpec.level));
      this.builtRevision = this.store.revision;
      this.pendingDirty = [];
      this.coarseCache.clear();
      this.lastStats = Object.freeze({
        revision: this.builtRevision,
        aggregatedNodes: this._buildCount,
        dirty: true
      });
      return this.snapshot();
    }
    if (this.store.revision === this.builtRevision && this.pendingDirty.length === 0) {
      this.lastStats = Object.freeze({
        revision: this.builtRevision,
        aggregatedNodes: 0,
        dirty: false
      });
      return this.snapshot();
    }
    const dirty = this.pendingDirty;
    this.pendingDirty = [];
    this._buildCount = 0;
    const relevant = dirty.filter(bounds => boundsIntersect(bounds, this.rootBounds));
    if (relevant.length) {
      if (this.root) {
        this.root = this._refreshNode(this.root, relevant);
      } else {
        const extents = this._extentsIn(this.rootBounds);
        if (extents.length) {
          this.root = this._buildNode(this.rootSpec.level,
            this.rootSpec.cx, this.rootSpec.cy, this.rootSpec.cz,
            extents, this.rootBounds, cellCapacity(this.rootSpec.level));
        }
      }
      this.coarseCache.clear();
      this.lastStats = Object.freeze({
        revision: this.store.revision,
        aggregatedNodes: this._buildCount,
        dirty: true
      });
    } else {
      this.lastStats = Object.freeze({
        revision: this.store.revision,
        aggregatedNodes: 0,
        dirty: false
      });
    }
    this.builtRevision = this.store.revision;
    return this.snapshot();
  }

  /** Immutable view of the current cached root and update statistics. */
  snapshot() {
    return Object.freeze({
      revision: this.builtRevision,
      root: this.root,
      aggregatedNodes: this.lastStats.aggregatedNodes
    });
  }

  /** Iterate every cached node in deterministic child-index order. */
  *allNodes() {
    const stack = [];
    if (this.root) stack.push(this.root);
    while (stack.length) {
      const node = stack.pop();
      yield node;
      if (node.children) {
        for (let idx = 7; idx >= 0; idx--) {
          const child = node.children[idx];
          if (child) stack.push(child);
        }
      }
    }
  }

  /**
   * Closest cached node covering an aligned octree cell. A full ancestor also
   * covers every descendant cell. Returns null for empty or outside the root.
   */
  nodeAt(level, cx, cy, cz) {
    const targetLevel = assertInteger(level, 'level');
    if (targetLevel < 0 || targetLevel > MAX_SAFE_OCTREE_LEVEL)
      failRange(`level must be between 0 and ${MAX_SAFE_OCTREE_LEVEL}`);
    assertInteger(cx, 'cx');
    assertInteger(cy, 'cy');
    assertInteger(cz, 'cz');
    if (!this.root || targetLevel > this.root.level) return null;
    const rootFactor = 2 ** (this.root.level - targetLevel);
    if (floorDiv(cx, rootFactor) !== this.root.cx ||
        floorDiv(cy, rootFactor) !== this.root.cy ||
        floorDiv(cz, rootFactor) !== this.root.cz) return null;
    let node = this.root;
    let currentLevel = this.root.level;
    while (node && currentLevel > targetLevel) {
      if (node.kind === 'full') return node;
      const nextLevel = currentLevel - 1;
      const shift = nextLevel - targetLevel;
      const childCx = floorDiv(cx, 2 ** shift);
      const childCy = floorDiv(cy, 2 ** shift);
      const childCz = floorDiv(cz, 2 ** shift);
      const dx = childCx - node.cx * 2;
      const dy = childCy - node.cy * 2;
      const dz = childCz - node.cz * 2;
      if (dx < 0 || dx > 1 || dy < 0 || dy > 1 || dz < 0 || dz > 1) return null;
      node = node.children ? node.children[dx + 2 * dy + 4 * dz] : null;
      currentLevel = nextLevel;
    }
    return node;
  }

  /**
   * Coarse greedy presentation Mixels at a requested source level. Full nodes
   * above that level are exact uniform extents and keep their own source
   * level. Mixed coarse proxies merge only compatible summaries, retain the
   * source level and sum their aggregate counts. Results are cached until the
   * cached tree changes.
   */
  coarseMixels(level) {
    const targetLevel = assertInteger(level, 'level');
    if (targetLevel < this.leafLevel || targetLevel > this.rootSpec.level)
      failRange('level must be between leafLevel and root.level');
    if (!this.root) return Object.freeze([]);
    if (this.coarseCache.has(targetLevel)) return this.coarseCache.get(targetLevel);
    const raw = [];
    const visit = node => {
      if (!node) return;
      if (node.kind === 'full') {
        raw.push(proxyFromFullNode(node));
        return;
      }
      if (node.level <= targetLevel) {
        raw.push(proxyFromMixedNode(node));
        return;
      }
      if (node.children) {
        for (let idx = 0; idx < 8; idx++) {
          const child = node.children[idx];
          if (child) visit(child);
        }
      }
    };
    visit(this.root);
    const result = mergeProxyList(raw);
    this.coarseCache.set(targetLevel, result);
    return result;
  }
}
