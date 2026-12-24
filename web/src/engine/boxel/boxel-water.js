/**
 * BoxelWater — OOP consumer of the boxel world that owns volumetric water.
 *
 * W1 of docs/WATER.md: the sparse water box store, the coarse-cell index,
 * local cut and merge, and the frozen render snapshot.
 *
 * W2 adds the physics baseline in `step(dt)`: a fixed-step accumulator,
 * gravity with a per-column sub-Planck fall residual (a free column falls and
 * accelerates; a layer moves only when its residual reaches one Planck), and
 * free-surface side flow (a top edge strip moves one Planck sideways when the
 * donor water surface is at least `WATER_MIN_HEAD` Plancks above the neighbor
 * surface). Every move is a paired transfer: remove one water prism, insert
 * the same volume as one box into free air. Proposed moves come from a
 * snapshot; each is validated against the current state before it commits,
 * so a rejected move changes nothing and the integer count never drifts.
 * There is no pressure solver and no momentum yet; those are W3.
 *
 * A water box is `{id, x, y, z, w, h, l}` and covers the half-open range
 * `[x, x+w) x [y, y+h) x [z, z+l)` in fine 1 cm Planck coordinates. All water
 * boxes carry the material water (`WATER_COLOR` is drawn by the renderer).
 * Water never overlaps solid terrain, an edit (`BoxelWorld.colorAt` is 0 for
 * air) or another water box. The box store validates both on every add.
 *
 * The store indexes every box by the coarse cells (`cellBoxels` boxels per
 * cell edge, 100 = 1 m by default) that it intersects. A box may span many
 * cells and is never split at a cell, tile or window edge. Geometry changes
 * are local: add a box, cut a prism from a box (up to six remainders), or
 * merge two water boxes whose union is one box. None of these enumerates the
 * interior of a box. The air check only reads column tops for a box above
 * the terrain top, and reads boxel colors only for columns whose top reaches
 * the box.
 *
 * `renderSnapshot(pose, options)` returns the frozen nearest-first list of
 * boxes the shader draws (at most `WATER_RENDER_BOXES`).
 *
 * This is a consumer, not a generator stage: stages 0-4 of the boxel
 * pipeline never read water, and water never writes to the field, tiles,
 * streamer or edits.
 */
import {
  GRAVITY, PLANCK_METRES, VIEW_METRES, WATER_CELL_BOXELS, WATER_RENDER_BOXES,
  WATER_FIXED_STEP, WATER_MAX_SUBSTEPS, WATER_MAX_FALL_LAYERS, WATER_MIN_HEAD
} from './boxel-spec.js';

const AXES = [['x', 'w'], ['y', 'h'], ['z', 'l']];
/** Powers of two for exact bit tests on column masks (pairs up to 2^53). */
const POW2 = Array.from({length: 54}, (_, i) => 2 ** i);
/** Maximum column height tracked by one water occupancy mask. */
const COLUMN_MASK_LAYERS = 52;

/** Numeric map key for a water column (wx, wz); exact within +/- 16.7 M Plancks. */
function columnKey(wx, wz) {
  return (wx + 16777216) * 33554432 + (wz + 16777216);
}

/**
 * Map key for a coarse cell: one safe integer (below 2^51) within +/- 65536
 * cells on each axis, else a string key (a number never collides with a string
 * in a Map).
 */
function cellKey(cx, cy, cz) {
  if (cx < -65536 || cx >= 65536 || cy < -65536 || cy >= 65536 || cz < -65536 || cz >= 65536)
    return cx + ',' + cy + ',' + cz;
  return ((cx + 65536) * 131072 + (cy + 65536)) * 131072 + (cz + 65536);
}

function checkGeometry(box, name = 'Water box') {
  if (!box || typeof box !== 'object') throw new TypeError(`${name} must be an object`);
  for (const k of ['x', 'y', 'z']) {
    if (!Number.isInteger(box[k])) throw new TypeError(`${name} ${k} must be an integer`);
  }
  for (const k of ['w', 'h', 'l']) {
    if (!Number.isInteger(box[k]) || box[k] < 1)
      throw new RangeError(`${name} ${k} must be a positive integer`);
  }
  return box;
}

/** Number of 1 cm Plancks in a box. Pure. */
export function boxUnits(box) {
  checkGeometry(box);
  const units = box.w * box.h * box.l;
  if (!Number.isSafeInteger(units)) throw new RangeError('Water box volume exceeds safe integers');
  return units;
}

/** True when two integer boxes share at least one 1 cm Planck. Pure. */
export function boxesIntersect(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w &&
    a.y < b.y + b.h && b.y < a.y + a.h &&
    a.z < b.z + b.l && b.z < a.z + a.l;
}

/** True when the integer Planck (wx, wy, wz) lies inside `box`. Pure. */
export function boxContains(box, wx, wy, wz) {
  return wx >= box.x && wx < box.x + box.w &&
    wy >= box.y && wy < box.y + box.h &&
    wz >= box.z && wz < box.z + box.l;
}

/** One box cut to [from, to] on `axis`, keeping its other ranges. */
function sliceBox(box, axis, sizeKey, from, to) {
  const part = {x: box.x, y: box.y, z: box.z, w: box.w, h: box.h, l: box.l};
  part[axis] = from;
  part[sizeKey] = to - from + 1;
  return part;
}

/**
 * Subtract an integer prism from an integer box without touching its
 * interior. Returns up to six disjoint remainder boxes (plain geometry
 * records, not registered with a store) whose union is `box` minus `prism`.
 * Three sequential cuts (X, then Y, then Z) leave the prism intersection as
 * the only piece dropped. Pure.
 */
export function cutBoxes(box, prism) {
  checkGeometry(box);
  checkGeometry(prism, 'Cut prism');
  if (!boxesIntersect(box, prism)) {
    return [{x: box.x, y: box.y, z: box.z, w: box.w, h: box.h, l: box.l}];
  }
  const out = [];
  let mid = [{x: box.x, y: box.y, z: box.z, w: box.w, h: box.h, l: box.l}];
  for (const [axis, sizeKey] of AXES) {
    const p0 = prism[axis], p1 = prism[axis] + prism[sizeKey] - 1;
    const next = [];
    for (const b of mid) {
      const b0 = b[axis], b1 = b[axis] + b[sizeKey] - 1;
      if (p1 < b0 || p0 > b1) {
        // Already inside the prism range on the earlier axes, outside on this
        // one: the piece is clear of the prism and final.
        out.push(b);
        continue;
      }
      const lo = Math.max(b0, p0), hi = Math.min(b1, p1);
      if (lo > b0) out.push(sliceBox(b, axis, sizeKey, b0, lo - 1));
      if (hi < b1) out.push(sliceBox(b, axis, sizeKey, hi + 1, b1));
      next.push(sliceBox(b, axis, sizeKey, lo, hi));
    }
    mid = next;
  }
  return out;
}

/**
 * Merged box when the union of two disjoint water boxes is one box, else
 * null. Two boxes merge only when they share a face and have equal ranges on
 * the other two axes. Pure.
 */
export function canMerge(a, b) {
  if (!a || !b || boxesIntersect(a, b)) return null;
  if (a.y === b.y && a.h === b.h && a.z === b.z && a.l === b.l) {
    if (a.x + a.w === b.x)
      return {x: a.x, y: a.y, z: a.z, w: a.w + b.w, h: a.h, l: a.l};
    if (b.x + b.w === a.x)
      return {x: b.x, y: a.y, z: a.z, w: a.w + b.w, h: a.h, l: a.l};
  }
  if (a.x === b.x && a.w === b.w && a.z === b.z && a.l === b.l) {
    if (a.y + a.h === b.y)
      return {x: a.x, y: a.y, z: a.z, w: a.w, h: a.h + b.h, l: a.l};
    if (b.y + b.h === a.y)
      return {x: a.x, y: b.y, z: a.z, w: a.w, h: a.h + b.h, l: a.l};
  }
  if (a.x === b.x && a.w === b.w && a.y === b.y && a.h === b.h) {
    if (a.z + a.l === b.z)
      return {x: a.x, y: a.y, z: a.z, w: a.w, h: a.h, l: a.l + b.l};
    if (b.z + b.l === a.z)
      return {x: a.x, y: a.y, z: b.z, w: a.w, h: a.h, l: a.l + b.l};
  }
  return null;
}

export class BoxelWater {
  /**
   * @param {object} options
   * @param {import('./boxel-world.js').BoxelWorld} options.world world for solid queries
   * @param {number} [options.cellBoxels=WATER_CELL_BOXELS] coarse cell edge in boxels
   */
  constructor({world, cellBoxels = WATER_CELL_BOXELS} = {}) {
    if (!world || typeof world.colorAt !== 'function' || typeof world.columnTop !== 'function' ||
        !(world.planck > 0))
      throw new TypeError('BoxelWater needs a BoxelWorld');
    if (!Number.isInteger(cellBoxels) || cellBoxels < 1)
      throw new RangeError('BoxelWater cellBoxels must be a positive integer');
    this.world = world;
    this.cellBoxels = cellBoxels;
    /** id -> frozen water box `{id, x, y, z, w, h, l}`. */
    this.boxes = new Map();
    /** Coarse cell key -> Set of ids of boxes that intersect the cell. */
    this.cells = new Map();
    this.nextId = 1;
    /** Exact total water Planck count. */
    this.units = 0;
    /** Bumped on every geometry change (add, cut, merge, transfer). */
    this.revision = 0;
    /** Fixed-step time in seconds not simulated yet. */
    this.remainder = 0;
    /** Total fixed substeps simulated. */
    this.stepCount = 0;
    /** Column key -> `{v, r}`: fall speed (m/s) and sub-Planck fall residual. */
    this.fall = new Map();
    /** Column key -> cached ground top, valid while `world.edits.count` is unchanged. */
    this.groundCache = new Map();
    this.groundEdits = -1;
  }

  /** Number of water boxes. */
  get count() {
    return this.boxes.size;
  }

  _cellKey(cx, cy, cz) {
    return cellKey(cx, cy, cz);
  }

  /** Inclusive coarse cell range of a box, padded by `pad` boxels. */
  _cellRange(box, pad = 0) {
    const C = this.cellBoxels;
    return [
      Math.floor((box.x - pad) / C), Math.floor((box.x + box.w - 1 + pad) / C),
      Math.floor((box.y - pad) / C), Math.floor((box.y + box.h - 1 + pad) / C),
      Math.floor((box.z - pad) / C), Math.floor((box.z + box.l - 1 + pad) / C)
    ];
  }

  _indexAdd(id, box) {
    const [x0, x1, y0, y1, z0, z1] = this._cellRange(box);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const key = this._cellKey(cx, cy, cz);
          let set = this.cells.get(key);
          if (!set) {
            set = new Set();
            this.cells.set(key, set);
          }
          set.add(id);
        }
      }
    }
  }

  _indexRemove(id, box) {
    const [x0, x1, y0, y1, z0, z1] = this._cellRange(box);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const key = this._cellKey(cx, cy, cz);
          const set = this.cells.get(key);
          if (!set) continue;
          set.delete(id);
          if (!set.size) this.cells.delete(key);
        }
      }
    }
  }

  /** Register validated geometry under a new id; no world checks. */
  _insert(geometry) {
    const id = this.nextId++;
    const box = Object.freeze({
      id, x: geometry.x, y: geometry.y, z: geometry.z,
      w: geometry.w, h: geometry.h, l: geometry.l
    });
    this.boxes.set(id, box);
    this._indexAdd(id, box);
    this.units += box.w * box.h * box.l;
    return id;
  }

  /** Remove a box from the store and the index; returns it. */
  _remove(id) {
    const box = this.boxes.get(id);
    if (!box) throw new RangeError(`Unknown water box ${id}`);
    this.boxes.delete(id);
    this._indexRemove(id, box);
    this.units -= box.w * box.h * box.l;
    return box;
  }

  /**
   * First solid Planck in a box, or null. Above a column top every boxel is
   * air, so only the footprint columns are read; a column whose top reaches
   * the box is scanned boxel by boxel up to the box bottom edge.
   */
  _firstSolid(box) {
    const {x, y, z, w, h, l} = box;
    for (let wz = z; wz < z + l; wz++) {
      for (let wx = x; wx < x + w; wx++) {
        const top = this.world.columnTop(wx, wz);
        if (y > top) continue;
        const last = Math.min(top, y + h - 1);
        for (let wy = y; wy <= last; wy++) {
          if (this.world.colorAt(wx, wy, wz) !== 0) return {wx, wy, wz};
        }
      }
    }
    return null;
  }

  /** Throwing wrapper of `_firstSolid` for the public store operations. */
  _assertAir(box) {
    const hit = this._firstSolid(box);
    if (hit)
      throw new Error(`Water box overlaps solid at Planck (${hit.wx}, ${hit.wy}, ${hit.wz})`);
  }

  /** Id of a water box that overlaps `box`, or -1. Cell index lookup. */
  _waterOverlap(box) {
    const [x0, x1, y0, y1, z0, z1] = this._cellRange(box);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const set = this.cells.get(this._cellKey(cx, cy, cz));
          if (!set) continue;
          for (const id of set) {
            if (boxesIntersect(box, this.boxes.get(id))) return id;
          }
        }
      }
    }
    return -1;
  }

  /** Throwing wrapper of `_waterOverlap` for the public store operations. */
  _assertNoWaterOverlap(box) {
    const id = this._waterOverlap(box);
    if (id >= 0) throw new Error(`Water box overlaps water box #${id}`);
  }

  /** True when the integer Planck (wx, wy, wz) holds water. */
  waterAt(wx, wy, wz) {
    if (!Number.isInteger(wx) || !Number.isInteger(wy) || !Number.isInteger(wz)) return false;
    const C = this.cellBoxels;
    const set = this.cells.get(this._cellKey(Math.floor(wx / C), Math.floor(wy / C), Math.floor(wz / C)));
    if (!set) return false;
    for (const id of set) {
      if (boxContains(this.boxes.get(id), wx, wy, wz)) return true;
    }
    return false;
  }

  /**
   * Add one water box of air space. Validates integer geometry, safe volume,
   * no solid overlap and no water overlap before any change; a rejected box
   * leaves the store unchanged.
   * @returns {number} the new box id
   */
  addBox(box) {
    checkGeometry(box);
    const units = box.w * box.h * box.l;
    if (!Number.isSafeInteger(units) || !Number.isSafeInteger(this.units + units))
      throw new RangeError('Water volume exceeds safe integers');
    const geometry = {x: box.x, y: box.y, z: box.z, w: box.w, h: box.h, l: box.l};
    this._assertAir(geometry);
    this._assertNoWaterOverlap(geometry);
    const id = this._insert(geometry);
    this.revision++;
    return id;
  }

  /**
   * Subtract an integer prism from box `id`. The remainder is up to six
   * disjoint boxes with fresh ids. A prism that misses the box changes
   * nothing and returns an empty list; a prism covering the box removes it.
   * @returns {number[]} ids of the remainder boxes
   */
  cutBox(id, prism) {
    const box = this.boxes.get(id);
    if (!box) throw new RangeError(`Unknown water box ${id}`);
    checkGeometry(prism, 'Cut prism');
    if (!boxesIntersect(box, prism)) return [];
    const parts = cutBoxes(box, prism);
    this._remove(id);
    const ids = parts.map(part => this._insert(part));
    this.revision++;
    return ids;
  }

  /**
   * Merge box `id` with every compatible neighbor whose union is one box,
   * repeatedly. Only boxes in the coarse cells covering the box padded by
   * one boxel are tested. Units never change.
   * @returns {number} id of the final box (the same id when nothing merged)
   */
  mergeNeighbors(id) {
    if (!this.boxes.has(id)) throw new RangeError(`Unknown water box ${id}`);
    let current = id;
    let merged = false;
    for (;;) {
      const box = this.boxes.get(current);
      const [x0, x1, y0, y1, z0, z1] = this._cellRange(box, 1);
      const candidates = new Set();
      for (let cz = z0; cz <= z1; cz++) {
        for (let cy = y0; cy <= y1; cy++) {
          for (let cx = x0; cx <= x1; cx++) {
            const set = this.cells.get(this._cellKey(cx, cy, cz));
            if (!set) continue;
            for (const other of set) if (other !== current) candidates.add(other);
          }
        }
      }
      let pick = -1, union = null;
      for (const other of [...candidates].sort((a, b) => a - b)) {
        const candidate = canMerge(box, this.boxes.get(other));
        if (candidate) {
          pick = other;
          union = candidate;
          break;
        }
      }
      if (pick < 0) break;
      this._remove(current);
      this._remove(pick);
      current = this._insert(union);
      merged = true;
    }
    if (merged) this.revision++;
    return current;
  }

  /** Sub-Planck fall residual of a column in Plancks (0 when not falling). */
  fallResidualAt(wx, wz) {
    return this.fall.get(columnKey(wx, wz))?.r ?? 0;
  }

  /** Every current box id whose coarse cells intersect `geometry`. */
  _idsInCells(geometry) {
    const ids = new Set();
    const [x0, x1, y0, y1, z0, z1] = this._cellRange(geometry);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const set = this.cells.get(this._cellKey(cx, cy, cz));
          if (set) for (const id of set) ids.add(id);
        }
      }
    }
    return ids;
  }

  /** True when every Planck of `prism` currently holds water. */
  _isFullWater(prism) {
    let units = 0;
    for (const id of this._idsInCells(prism)) {
      const box = this.boxes.get(id);
      if (!box || !boxesIntersect(prism, box)) continue;
      const w = Math.min(prism.x + prism.w, box.x + box.w) - Math.max(prism.x, box.x);
      const h = Math.min(prism.y + prism.h, box.y + box.h) - Math.max(prism.y, box.y);
      const l = Math.min(prism.z + prism.l, box.z + box.l) - Math.max(prism.z, box.z);
      units += w * h * l;
    }
    return units === prism.w * prism.h * prism.l;
  }

  /** Cut `prism` out of every current box that meets it; collect new ids in `touched`. */
  _subtractWater(prism, touched) {
    for (const id of this._idsInCells(prism)) {
      const box = this.boxes.get(id);
      if (!box || !boxesIntersect(prism, box)) continue;
      const parts = cutBoxes(box, prism);
      this._remove(id);
      for (const part of parts) {
        const newId = this._insert(part);
        if (touched) touched.add(newId);
      }
    }
  }

  /**
   * True when `insert` holds no solid and no water other than the water that
   * `remove` will cut away. Part of a box may overlap the removed prism (the
   * fall of a partial water column), but nothing may stick out of it.
   */
  _isFreeFor(insert, remove) {
    if (this._firstSolid(insert)) return false;
    for (const id of this._idsInCells(insert)) {
      const box = this.boxes.get(id);
      if (!box || !boxesIntersect(box, insert)) continue;
      const ix = Math.max(insert.x, box.x), iy = Math.max(insert.y, box.y), iz = Math.max(insert.z, box.z);
      const ax = Math.min(insert.x + insert.w, box.x + box.w);
      const ay = Math.min(insert.y + insert.h, box.y + box.h);
      const az = Math.min(insert.z + insert.l, box.z + box.l);
      const insideRemove = ix >= remove.x && ax <= remove.x + remove.w &&
        iy >= remove.y && ay <= remove.y + remove.h &&
        iz >= remove.z && az <= remove.z + remove.l;
      if (!insideRemove) return false;
    }
    return true;
  }

  /** Validate one paired transfer against the current state, then commit it. */
  _commitTransfer(remove, insert) {
    const units = remove.w * remove.h * remove.l;
    if (insert.w * insert.h * insert.l !== units) return -1;
    if (!Number.isSafeInteger(units) || !Number.isSafeInteger(this.units + units)) return -1;
    if (!this._isFullWater(remove)) return -1;
    if (!this._isFreeFor(insert, remove)) return -1;
    this._subtractWater(remove, null);
    const id = this._insert(insert);
    this.revision++;
    return id;
  }

  /**
   * One conservative local transfer of equal volume: remove the water prism
   * and insert the same units as one box into free air. Both checks run
   * before any change, so a rejected transfer leaves the store unchanged.
   * The inserted box is merged with compatible neighbors when possible.
   * @returns {boolean} true when the transfer committed
   */
  transfer(remove, insert) {
    checkGeometry(remove, 'Remove prism');
    checkGeometry(insert, 'Insert box');
    const units = boxUnits(remove);
    if (boxUnits(insert) !== units) throw new RangeError('Water transfer must move equal volumes');
    const id = this._commitTransfer(remove, insert);
    if (id < 0) return false;
    this.mergeNeighbors(id);
    return true;
  }

  /**
   * Advance the W2 physics baseline by `dt` seconds in fixed steps. Time that
   * does not fill a fixed step stays in `remainder` for the next call; at most
   * `WATER_MAX_SUBSTEPS` steps run per call. Without gravity or side head
   * nothing moves. No pressure or momentum yet (W3).
   * @param {number} dt elapsed seconds, finite and >= 0
   * @param {object} [input] reserved; solid moves arrive in W3
   * @returns {Readonly<{steps, transfers, unitsMoved, changed, revision, units}>}
   */
  step(dt, input = {}) {
    if (!Number.isFinite(dt) || dt < 0)
      throw new RangeError('Water step dt must be a finite number >= 0');
    this.remainder += dt;
    const startRevision = this.revision;
    let steps = 0, transfers = 0, unitsMoved = 0;
    while (steps < WATER_MAX_SUBSTEPS && this.remainder >= WATER_FIXED_STEP - 1e-9) {
      this.remainder = Math.max(0, this.remainder - WATER_FIXED_STEP);
      const res = this._substep(WATER_FIXED_STEP);
      steps++;
      this.stepCount++;
      transfers += res.transfers;
      unitsMoved += res.unitsMoved;
    }
    return Object.freeze({
      steps, transfers, unitsMoved,
      changed: this.revision !== startRevision,
      revision: this.revision,
      units: this.units
    });
  }

  /** One fixed step: build fall and side proposals from a snapshot, then commit. */
  _substep(dt) {
    const P = PLANCK_METRES;
    // Low boxes first so a lower water layer claims the column residual first.
    const boxes = [...this.boxes.values()].sort((a, b) => a.y - b.y || a.id - b.id);
    /** Column key -> highest water boxel in the column (snapshot). */
    const top = new Map();
    /** Column key -> lowest water boxel in the column (snapshot). */
    const colBase = new Map();
    /** Column key -> water occupancy bits relative to `colBase`; 0 = too tall, use waterAt. */
    const colMask = new Map();
    for (const box of boxes) {
      const topY = box.y + box.h - 1;
      const h = box.h;
      for (let wz = box.z; wz < box.z + box.l; wz++) {
        for (let wx = box.x; wx < box.x + box.w; wx++) {
          const k = columnKey(wx, wz);
          const t = top.get(k);
          if (t === undefined || topY > t) top.set(k, topY);
          const base = colBase.get(k);
          if (base === undefined) {
            colBase.set(k, box.y);
            colMask.set(k, h > COLUMN_MASK_LAYERS ? 0 : POW2[h] - 1);
            continue;
          }
          const mask = colMask.get(k);
          if (mask === 0) continue;
          const off = box.y - base;
          if (off >= 0 && off + h <= COLUMN_MASK_LAYERS)
            colMask.set(k, mask + (POW2[h] - 1) * POW2[off]);
          else colMask.set(k, 0);
        }
      }
    }
    for (const k of [...this.fall.keys()]) if (!top.has(k)) this.fall.delete(k);

    // Ground tops are cached per column until the world edits change. Level-0
    // streamed tiles equal the field, so the streamer window does not change
    // the answer. The cache survives across substeps: an idle step only reads
    // maps and never evaluates the terrain field.
    const edits = this.world.edits?.count ?? 0;
    if (edits !== this.groundEdits) {
      this.groundEdits = edits;
      this.groundCache.clear();
    }
    const groundCache = this.groundCache;
    const groundTop = (wx, wz) => {
      const k = columnKey(wx, wz);
      let v = groundCache.get(k);
      if (v === undefined) {
        v = this.world.columnTop(wx, wz);
        groundCache.set(k, v);
      }
      return v;
    };
    const edited = edits > 0;
    // Snapshot water test from the column mask: O(1) and exact; a column taller
    // than COLUMN_MASK_LAYERS falls back to the box index.
    const waterInSnapshot = (wx, wy, wz, k) => {
      const base = colBase.get(k);
      if (base === undefined || wy < base) return false;
      const mask = colMask.get(k);
      if (mask === 0) return this.waterAt(wx, wy, wz);
      const off = wy - base;
      return off < COLUMN_MASK_LAYERS && Math.floor(mask / POW2[off]) % 2 === 1;
    };
    // Snapshot air test. Above the ground top only water can block the cell;
    // at or below it the cell is solid, unless the world holds edits (dug
    // holes or placed block) and the boxel color must be read.
    const air = (wx, wy, wz, gt) => {
      const k = columnKey(wx, wz);
      if (wy > gt) return !waterInSnapshot(wx, wy, wz, k);
      if (!edited) return false;
      return this.world.colorAt(wx, wy, wz) === 0 && !this.waterAt(wx, wy, wz);
    };

    const proposals = [];

    // 1. Gravity: a column falls free when water in it has air directly below.
    //    Advance its speed and sub-Planck residual once per substep; every
    //    other column drops its fall state and rests. Each free rectangle of a
    //    box bottom then moves down as one whole-height block.
    const freeCols = new Set();
    /** Box id -> `{free, anyFree}`: free footprint mask, built once per substep. */
    const grids = new Map();
    for (const B of boxes) {
      const W = B.w, L = B.l;
      let free = null, anyFree = false;
      for (let lz = 0; lz < L; lz++) {
        const wz = B.z + lz;
        for (let lx = 0; lx < W; lx++) {
          const wx = B.x + lx;
          if (air(wx, B.y - 1, wz, groundTop(wx, wz))) {
            if (!free) free = new Uint8Array(W * L);
            free[lx + lz * W] = 1;
            anyFree = true;
            freeCols.add(columnKey(wx, wz));
          }
        }
      }
      if (anyFree) grids.set(B.id, {free, anyFree});
    }
    for (const k of [...this.fall.keys()]) if (!freeCols.has(k)) this.fall.delete(k);
    for (const k of freeCols) {
      let state = this.fall.get(k);
      if (!state) {
        state = {v: 0, r: 0};
        this.fall.set(k, state);
      }
      state.v += GRAVITY * dt;
      state.r += state.v * dt / P;
    }
    for (const B of boxes) {
      const grid = grids.get(B.id);
      if (!grid) continue;
      const {free} = grid;
      const W = B.w, L = B.l;
      const used = new Uint8Array(W * L);
      for (let lz = 0; lz < L; lz++) {
        for (let lx = 0; lx < W; lx++) {
          const i = lx + lz * W;
          if (!free[i] || used[i]) continue;
          let rw = 1;
          while (lx + rw < W && free[i + rw] && !used[i + rw]) rw++;
          let rl = 1;
          grow: while (lz + rl < L) {
            const row = i + rl * W;
            for (let k = 0; k < rw; k++) if (!free[row + k] || used[row + k]) break grow;
            rl++;
          }
          for (let j = 0; j < rl; j++) for (let k = 0; k < rw; k++) used[i + k + j * W] = 1;
          let minR = Infinity;
          for (let j = 0; j < rl; j++) {
            for (let k = 0; k < rw; k++) {
              const r = this.fall.get(columnKey(B.x + lx + k, B.z + lz + j))?.r ?? 0;
              if (r < minR) minR = r;
            }
          }
          const layers = Math.min(WATER_MAX_FALL_LAYERS, B.h, Math.floor(minR));
          if (layers < 1) continue;
          let fit = 0;
          for (let k = layers; k >= 1 && fit === 0; k--) {
            let clear = true;
            scan: for (let j = 0; j < rl; j++) {
              for (let ii = 0; ii < rw; ii++) {
                const wx = B.x + lx + ii, wz = B.z + lz + j;
                const gt = groundTop(wx, wz);
                for (let wy = B.y - k; wy < B.y; wy++) {
                  if (!air(wx, wy, wz, gt)) {
                    clear = false;
                    break scan;
                  }
                }
              }
            }
            if (clear) fit = k;
          }
          if (fit < 1) continue;
          proposals.push({
            kind: 'fall',
            remove: {x: B.x + lx, y: B.y, z: B.z + lz, w: rw, h: B.h, l: rl},
            insert: {x: B.x + lx, y: B.y - fit, z: B.z + lz, w: rw, h: B.h, l: rl},
            columns: {x: B.x + lx, z: B.z + lz, w: rw, l: rl},
            layers: fit
          });
        }
      }
    }

    // 2. Free-surface side flow: a one-Planck-thick top edge strip moves one
    //    Planck sideways across each face when the donor surface is at least
    //    WATER_MIN_HEAD Plancks above the neighbor surface and the cell is air.
    for (const B of boxes) {
      const wy = B.y + B.h - 1;
      const head = (dx, dz, nx, nz) => {
        // Only the highest water cell of the column can flow; a lower box in a
        // stack must not donate the same layer twice in one substep.
        const td = top.get(columnKey(dx, dz));
        if (td !== wy) return false;
        // A floating cell falls first: only a supported top cell flows sideways.
        if (wy === B.y && air(dx, wy - 1, dz, groundTop(dx, dz))) return false;
        const sd = td + 1;
        const sn = Math.max(groundTop(nx, nz), top.get(columnKey(nx, nz)) ?? -1) + 1;
        if (sd < sn + WATER_MIN_HEAD) return false;
        return air(nx, wy, nz, groundTop(nx, nz));
      };
      // +X face
      let run = -1;
      for (let wz = B.z; wz <= B.z + B.l; wz++) {
        const ok = wz < B.z + B.l && head(B.x + B.w - 1, wz, B.x + B.w, wz);
        if (ok) { if (run < 0) run = wz; }
        else if (run >= 0) {
          proposals.push({
            kind: 'side',
            remove: {x: B.x + B.w - 1, y: wy, z: run, w: 1, h: 1, l: wz - run},
            insert: {x: B.x + B.w, y: wy, z: run, w: 1, h: 1, l: wz - run}
          });
          run = -1;
        }
      }
      // -X face
      run = -1;
      for (let wz = B.z; wz <= B.z + B.l; wz++) {
        const ok = wz < B.z + B.l && head(B.x, wz, B.x - 1, wz);
        if (ok) { if (run < 0) run = wz; }
        else if (run >= 0) {
          proposals.push({
            kind: 'side',
            remove: {x: B.x, y: wy, z: run, w: 1, h: 1, l: wz - run},
            insert: {x: B.x - 1, y: wy, z: run, w: 1, h: 1, l: wz - run}
          });
          run = -1;
        }
      }
      // +Z face
      run = -1;
      for (let wx = B.x; wx <= B.x + B.w; wx++) {
        const ok = wx < B.x + B.w && head(wx, B.z + B.l - 1, wx, B.z + B.l);
        if (ok) { if (run < 0) run = wx; }
        else if (run >= 0) {
          proposals.push({
            kind: 'side',
            remove: {x: run, y: wy, z: B.z + B.l - 1, w: wx - run, h: 1, l: 1},
            insert: {x: run, y: wy, z: B.z + B.l, w: wx - run, h: 1, l: 1}
          });
          run = -1;
        }
      }
      // -Z face
      run = -1;
      for (let wx = B.x; wx <= B.x + B.w; wx++) {
        const ok = wx < B.x + B.w && head(wx, B.z, wx, B.z - 1);
        if (ok) { if (run < 0) run = wx; }
        else if (run >= 0) {
          proposals.push({
            kind: 'side',
            remove: {x: run, y: wy, z: B.z, w: wx - run, h: 1, l: 1},
            insert: {x: run, y: wy, z: B.z - 1, w: wx - run, h: 1, l: 1}
          });
          run = -1;
        }
      }
    }

    // 3. Validate and commit each paired proposal in order; merge touched boxes.
    let transfers = 0, unitsMoved = 0;
    const inserted = [];
    for (const prop of proposals) {
      if (prop.kind === 'fall') {
        // A lower box may already have spent the column residual this substep.
        let ready = true;
        scan: for (let wz = prop.columns.z; wz < prop.columns.z + prop.columns.l; wz++) {
          for (let wx = prop.columns.x; wx < prop.columns.x + prop.columns.w; wx++) {
            if ((this.fall.get(columnKey(wx, wz))?.r ?? 0) < prop.layers - 1e-9) {
              ready = false;
              break scan;
            }
          }
        }
        if (!ready) continue;
      }
      const id = this._commitTransfer(prop.remove, prop.insert);
      if (id < 0) continue;
      inserted.push(id);
      transfers++;
      unitsMoved += prop.remove.w * prop.remove.h * prop.remove.l;
      if (prop.kind === 'fall') {
        for (let wz = prop.columns.z; wz < prop.columns.z + prop.columns.l; wz++) {
          for (let wx = prop.columns.x; wx < prop.columns.x + prop.columns.w; wx++) {
            const state = this.fall.get(columnKey(wx, wz));
            if (state) state.r = Math.max(0, state.r - prop.layers);
          }
        }
      }
    }
    for (const id of inserted) if (this.boxes.has(id)) this.mergeNeighbors(id);
    return {transfers, unitsMoved};
  }

  /**
   * Frozen nearest-first render list for the shader. Boxes are culled to
   * `range` metres (distance from the camera to the closest point of the
   * box), sorted by that distance then by id, and cut at `limit`. Boxes stay
   * in fine Planck coordinates.
   * @param {{x: number, y: number, z: number}} pose camera position in metres
   * @param {{range?: number, limit?: number}} [options]
   * @returns {Readonly<{revision: number, count: number, boxes: ReadonlyArray<object>}>}
   */
  renderSnapshot(pose, {range = VIEW_METRES, limit = WATER_RENDER_BOXES} = {}) {
    if (!pose || !Number.isFinite(pose.x) || !Number.isFinite(pose.y) || !Number.isFinite(pose.z))
      throw new TypeError('Water render snapshot needs a finite camera position');
    if (!Number.isFinite(range) || range < 0)
      throw new RangeError('Water render snapshot range must be a finite number >= 0');
    if (!Number.isInteger(limit) || limit < 0)
      throw new RangeError('Water render snapshot limit must be an integer >= 0');
    const P = this.world.planck;
    const range2 = range * range;
    const ranked = [];
    for (const box of this.boxes.values()) {
      const x0 = box.x * P, x1 = (box.x + box.w) * P;
      const y0 = box.y * P, y1 = (box.y + box.h) * P;
      const z0 = box.z * P, z1 = (box.z + box.l) * P;
      const dx = pose.x < x0 ? x0 - pose.x : pose.x > x1 ? pose.x - x1 : 0;
      const dy = pose.y < y0 ? y0 - pose.y : pose.y > y1 ? pose.y - y1 : 0;
      const dz = pose.z < z0 ? z0 - pose.z : pose.z > z1 ? pose.z - z1 : 0;
      const distance2 = dx * dx + dy * dy + dz * dz;
      if (distance2 <= range2) ranked.push({id: box.id, distance2, box});
    }
    ranked.sort((a, b) => a.distance2 - b.distance2 || a.id - b.id);
    const boxes = ranked.slice(0, limit).map(({box}) => Object.freeze({
      x: box.x, y: box.y, z: box.z, w: box.w, h: box.h, l: box.l
    }));
    return Object.freeze({
      revision: this.revision,
      count: boxes.length,
      boxes: Object.freeze(boxes)
    });
  }
}
