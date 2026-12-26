/**
 * LodView — adaptive cached presentation chunks for the v0.2.0 path.
 *
 * It owns a bounded cache of generated coarse presentation chunks and selects
 * the active antichain around the camera. Chunks are aligned octree cells of
 * LOD_CELLS_PER_CHUNK cells per axis; a chunk at cell level k has edge
 * 2^(k + log2(cellsPerChunk)) Plancks (16 cells). A mixed chunk is refined
 * into its eight children while its cells would project larger than the
 * configured pixel footprint or while it straddles the exact authoritative
 * window. Uniform full chunks are kept at their level. Empty chunks are
 * omitted.
 *
 * Chunk generation is budgeted per update; missing chunks are counted as
 * pending and no partial chunk is ever published. The active leaf set is an
 * antichain, so no two leaves overlap. Regions covered by the exact store
 * window are left out so renderer roots from the exact store and the coarse
 * cache never double-count the same space.
 */

import {GENERATION, RENDERING, SPATIAL} from './constants.js';
import {floorDiv} from './spatial-address.js';

function failType(message) {
  throw new TypeError(message);
}
function failRange(message) {
  throw new RangeError(message);
}
function requirePositive(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
    failRange(`${name} must be a finite positive number`);
  return value;
}
function requireInt(value, name, min, max) {
  if (typeof value !== 'number' || !Number.isInteger(value))
    failType(`${name} must be an integer`);
  if (value < min || value > max) failRange(`${name} is out of range`);
  return value;
}

function nearestDistance(camX, camY, camZ, minX, minY, minZ, maxX, maxY, maxZ) {
  const dx = camX < minX ? minX - camX : camX > maxX ? camX - maxX : 0;
  const dy = camY < minY ? minY - camY : camY > maxY ? camY - maxY : 0;
  const dz = camZ < minZ ? minZ - camZ : camZ > maxZ ? camZ - maxZ : 0;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export class LodView {
  constructor({
    generator,
    cellsPerChunk = GENERATION.LOD_CELLS_PER_CHUNK,
    rootCellLevel = GENERATION.LOD_ROOT_CELL_LEVEL,
    minCellLevel = GENERATION.LOD_MIN_CELL_LEVEL,
    cacheLimit = GENERATION.LOD_CACHE,
    viewMetres = RENDERING.VIEW_METRES,
    marginMetres = GENERATION.LOD_VIEW_MARGIN_METRES,
    footprint = RENDERING.PIXEL_FOOTPRINT,
    planckMetres = SPATIAL.PLANCK_METRES
  } = {}) {
    if (!generator || typeof generator.generateLodChunk !== 'function' ||
        typeof generator.lodChunkColumnRange !== 'function')
      failType('LodView needs a TerrainGenerator');
    if (!Number.isInteger(cellsPerChunk) || cellsPerChunk < 2 || (cellsPerChunk & (cellsPerChunk - 1)) !== 0)
      failRange('cellsPerChunk must be a power of two of at least two');
    requireInt(rootCellLevel, 'rootCellLevel', 0, 24);
    requireInt(minCellLevel, 'minCellLevel', 0, rootCellLevel);
    this.generator = generator;
    this.cellsPerChunk = cellsPerChunk;
    this.chunkLog = Math.log2(cellsPerChunk);
    this.rootCellLevel = rootCellLevel;
    this.minCellLevel = minCellLevel;
    this.rootChunkLevel = rootCellLevel + this.chunkLog;
    this.cacheLimit = Math.max(1, requireInt(cacheLimit, 'cacheLimit', 0, 1e7));
    this.viewMetres = requirePositive(viewMetres, 'viewMetres');
    if (typeof marginMetres !== 'number' || !Number.isFinite(marginMetres) || marginMetres < 0)
      failRange('marginMetres must be a non-negative finite number');
    this.marginMetres = marginMetres;
    this.footprint = requirePositive(footprint, 'footprint');
    this.planckMetres = requirePositive(planckMetres, 'planckMetres');
    this.cache = new Map();
    this.ranges = new Map();
    this.active = Object.freeze([]);
    this.activeKeys = new Set();
    this.version = 0;
    this.generated = 0;
    this.cacheHits = 0;
    this.pending = 0;
    this.updates = 0;
    this.memo = null;
    this.last = null;
  }

  _chunkEdge(cellLevel) {
    return this.cellsPerChunk * (2 ** cellLevel);
  }

  _range(cellLevel, cx, cz) {
    const key = `${cellLevel}:${cx},${cz}`;
    let range = this.ranges.get(key);
    if (range) {
      this.ranges.delete(key);
      this.ranges.set(key, range);
      return range;
    }
    range = this.generator.lodChunkColumnRange(cellLevel, cx, cz);
    this.ranges.set(key, range);
    while (this.ranges.size > 8192) this.ranges.delete(this.ranges.keys().next().value);
    return range;
  }

  _cacheGet(key) {
    const record = this.cache.get(key);
    if (record === undefined) return undefined;
    this.cache.delete(key);
    this.cache.set(key, record);
    return record;
  }

  _cachePut(key, record) {
    this.cache.set(key, record);
    while (this.cache.size > Math.max(this.cacheLimit, this.activeKeys.size * 2)) {
      let evicted = false;
      for (const oldKey of this.cache.keys()) {
        if (this.activeKeys.has(oldKey)) continue;
        this.cache.delete(oldKey);
        evicted = true;
        break;
      }
      if (!evicted) break;
    }
  }

  /**
   * Recompute the active presentation leaves around a camera.
   * @param {object} options
   * @param {{x:number,y:number,z:number}} options.position camera position in metres
   * @param {number} [options.yaw] camera yaw in radians
   * @param {number} [options.fovDegrees]
   * @param {number} [options.aspect]
   * @param {number} options.samplingHeight short-side sampling buffer in pixels
   * @param {object} [options.exactBox] aligned Planck box covered by exact store roots
   * @param {number} [options.budget] maximum chunks generated this update
   * @returns {object} frozen update record
   */
  update({
    position, yaw = 0, fovDegrees = RENDERING.CAMERA_FOV_DEGREES, aspect = 2,
    samplingHeight, exactBox = null, budget = GENERATION.LOD_CHUNKS_PER_STEP,
    footprint = this.footprint
  } = {}) {
    if (!position || typeof position !== 'object')
      failType('LodView.update needs a camera position');
    for (const axis of ['x', 'y', 'z'])
      if (typeof position[axis] !== 'number' || !Number.isFinite(position[axis]))
        failRange(`position.${axis} must be a finite number`);
    const fov = requirePositive(fovDegrees, 'fovDegrees');
    if (fov >= 180) failRange('fovDegrees must be less than 180');
    const asp = requirePositive(aspect, 'aspect');
    const sampleHeight = requirePositive(samplingHeight, 'samplingHeight');
    const maxBudget = requireInt(budget, 'budget', 0, 100000);
    const fp = requirePositive(footprint, 'footprint');
    if (exactBox !== null) {
      for (const key of ['minX', 'minY', 'minZ', 'maxX', 'maxY', 'maxZ'])
        requirePositiveOrZero(exactBox[key], `exactBox.${key}`);
    }
    // Stationary reuse: identical camera, sampling and hole with no pending
    // work returns the previous result without traversing the octree.
    const memo = this.memo;
    if (this.last && this.pending === 0 && memo &&
        memo.x === position.x && memo.y === position.y && memo.z === position.z &&
        memo.yaw === yaw && memo.fov === fovDegrees && memo.aspect === aspect &&
        memo.samplingHeight === samplingHeight && memo.footprint === fp &&
        memo.boxKey === (exactBox === null ? 'none' :
          `${exactBox.minX},${exactBox.minY},${exactBox.minZ},${exactBox.maxX},${exactBox.maxY},${exactBox.maxZ}`)) {
      if (this.last.generated === 0) return this.last;
      this.last = Object.freeze({
        leaves: this.active,
        activeCount: this.active.length,
        generated: 0,
        cacheHits: this.last.cacheHits,
        pending: 0,
        version: this.version,
        loading: false,
        cacheSize: this.cache.size
      });
      return this.last;
    }

    const P = this.planckMetres;
    const camX = position.x / P;
    const camY = position.y / P;
    const camZ = position.z / P;
    const tanS = Math.tan(fov * Math.PI / 360);
    const fPixels = sampleHeight / (2 * tanS);
    const tanHalfX = asp >= 1 ? tanS * asp : tanS;
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const viewPlanck = this.viewMetres / P;
    const coverPlanck = viewPlanck + this.marginMetres / P;
    const rootEdge = this._chunkEdge(this.rootCellLevel);

    const state = {generated: 0, pending: 0, cacheHits: 0, leaves: []};
    const budgetLimit = maxBudget;

    const cx0 = floorDiv(Math.floor(camX - coverPlanck), rootEdge);
    const cx1 = floorDiv(Math.floor(camX + coverPlanck), rootEdge);
    const cz0 = floorDiv(Math.floor(camZ - coverPlanck), rootEdge);
    const cz1 = floorDiv(Math.floor(camZ + coverPlanck), rootEdge);
    const roots = [];
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const minX = cx * rootEdge, maxX = minX + rootEdge;
        const minZ = cz * rootEdge, maxZ = minZ + rootEdge;
        const ndx = camX < minX ? minX - camX : camX > maxX ? camX - maxX : 0;
        const ndz = camZ < minZ ? minZ - camZ : camZ > maxZ ? camZ - maxZ : 0;
        const xzNear = Math.hypot(ndx, ndz);
        if (xzNear > coverPlanck) continue;
        // Horizontal view cone cull with a conservative bounding circle.
        const toX = (minX + maxX) / 2 - camX;
        const toZ = (minZ + maxZ) / 2 - camZ;
        const radius = Math.hypot(rootEdge, rootEdge) / 2;
        const forward = toX * fwdX + toZ * fwdZ;
        if (forward < -radius) continue;
        const lateral = Math.abs(toX * fwdZ - toZ * fwdX);
        if (lateral - radius > (forward + radius) * tanHalfX) continue;
        const range = this._range(this.rootCellLevel, cx, cz);
        for (let cy = range.firstCy; cy <= range.lastCy; cy++) {
          roots.push({cellLevel: this.rootCellLevel, cx, cy, cz});
        }
      }
    }
    roots.sort((a, b) => {
      const ea = rootEdge;
      const da = nearestDistance(camX, camY, camZ,
        a.cx * ea, a.cy * ea, a.cz * ea, a.cx * ea + ea, a.cy * ea + ea, a.cz * ea + ea);
      const db = nearestDistance(camX, camY, camZ,
        b.cx * ea, b.cy * ea, b.cz * ea, b.cx * ea + ea, b.cy * ea + ea, b.cz * ea + ea);
      return da - db || a.cx - b.cx || a.cy - b.cy || a.cz - b.cz;
    });

    const resolve = (cellLevel, cx, cy, cz) => {
      const edge = this._chunkEdge(cellLevel);
      const minX = cx * edge, minY = cy * edge, minZ = cz * edge;
      const maxX = minX + edge, maxY = minY + edge, maxZ = minZ + edge;
      if (exactBox && minX >= exactBox.minX && maxX <= exactBox.maxX &&
          minY >= exactBox.minY && maxY <= exactBox.maxY &&
          minZ >= exactBox.minZ && maxZ <= exactBox.maxZ) return;
      const nearest = nearestDistance(camX, camY, camZ, minX, minY, minZ, maxX, maxY, maxZ);
      if (nearest > coverPlanck) return;
      const key = `${cellLevel}:${cx},${cy},${cz}`;
      let record = this._cacheGet(key);
      if (record !== undefined) state.cacheHits++;
      if (record === undefined) {
        if (state.generated >= budgetLimit) {
          state.pending++;
          return;
        }
        record = this.generator.generateLodChunk(cellLevel, cx, cy, cz);
        state.generated++;
        this._cachePut(key, record);
      }
      if (!record.node) return;
      const partialExact = !!exactBox && minX < exactBox.maxX && maxX > exactBox.minX &&
        minY < exactBox.maxY && maxY > exactBox.minY &&
        minZ < exactBox.maxZ && maxZ > exactBox.minZ;
      const cellEdge = 2 ** cellLevel;
      const projected = nearest <= 0 ? Infinity : fPixels * cellEdge / nearest;
      const needsRefine = cellLevel > this.minCellLevel && (projected > fp || partialExact);
      if (needsRefine && !(record.node.kind === 'full' && !partialExact)) {
        const childLevel = cellLevel - 1;
        const half = edge / 2;
        const order = [];
        for (let i = 0; i < 8; i++) {
          const dx = i & 1, dy = (i >> 1) & 1, dz = (i >> 2) & 1;
          const ccx = cx * 2 + dx, ccy = cy * 2 + dy, ccz = cz * 2 + dz;
          const cmx = ccx * half - camX, cmy = ccy * half - camY, cmz = ccz * half - camZ;
          order.push({i, dx, dy, dz, d: cmx * cmx + cmy * cmy + cmz * cmz});
        }
        order.sort((a, b) => a.d - b.d);
        for (const child of order)
          resolve(childLevel, cx * 2 + child.dx, cy * 2 + child.dy, cz * 2 + child.dz);
        return;
      }
      if (partialExact && cellLevel === this.minCellLevel) return;
      state.leaves.push(record);
    };

    for (const root of roots) resolve(root.cellLevel, root.cx, root.cy, root.cz);

    this.generated += state.generated;
    this.cacheHits += state.cacheHits;
    this.updates++;
    this.pending = state.pending;
    const newKeys = new Set();
    let changed = this.active.length !== state.leaves.length;
    for (const leaf of state.leaves) {
      newKeys.add(leaf.key);
      if (!changed && !this.activeKeys.has(leaf.key)) changed = true;
    }
    if (changed) {
      this.version++;
      this.active = Object.freeze(state.leaves.slice());
    } else {
      this.active = Object.freeze(state.leaves.slice());
    }
    this.activeKeys = newKeys;
    this.memo = {
      x: position.x, y: position.y, z: position.z,
      yaw, fov: fovDegrees, aspect, samplingHeight, footprint: fp,
      boxKey: exactBox === null ? 'none' :
        `${exactBox.minX},${exactBox.minY},${exactBox.minZ},${exactBox.maxX},${exactBox.maxY},${exactBox.maxZ}`
    };
    this.last = Object.freeze({
      leaves: this.active,
      activeCount: this.active.length,
      generated: state.generated,
      cacheHits: state.cacheHits,
      pending: state.pending,
      version: this.version,
      loading: state.pending > 0,
      cacheSize: this.cache.size
    });
    return this.last;
  }

  /** Current active leaf chunk records. */
  get leaves() {
    return this.active;
  }

  /** Drop all cached chunk records and active leaves. */
  clear() {
    this.cache.clear();
    this.ranges.clear();
    this.active = Object.freeze([]);
    this.activeKeys = new Set();
    this.version++;
    this.pending = 0;
    this.memo = null;
    this.last = null;
  }
}

function requirePositiveOrZero(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    failRange(`${name} must be a finite number`);
  return value;
}
