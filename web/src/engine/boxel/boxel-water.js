/**
 * BoxelWater — OOP consumer of the boxel world that owns volumetric water.
 *
 * W1 of docs/WATER.md: the sparse water box store, the coarse-cell index,
 * local cut and merge, and the frozen render snapshot. There are no dynamics
 * yet; W2 adds gravity and integer transport and W3 adds pressure and
 * momentum.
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
  VIEW_METRES, WATER_CELL_BOXELS, WATER_RENDER_BOXES
} from './boxel-spec.js';

const AXES = [['x', 'w'], ['y', 'h'], ['z', 'l']];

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
    /** Bumped on every geometry change (add, cut, merge). */
    this.revision = 0;
  }

  /** Number of water boxes. */
  get count() {
    return this.boxes.size;
  }

  _cellKey(cx, cy, cz) {
    return cx + ',' + cy + ',' + cz;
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
   * Reject a box that contains a solid boxel. Above a column top every boxel
   * is air, so only the footprint columns are read; a column whose top
   * reaches the box is scanned boxel by boxel up to its top.
   */
  _assertAir(box) {
    const {x, y, z, w, h, l} = box;
    for (let wz = z; wz < z + l; wz++) {
      for (let wx = x; wx < x + w; wx++) {
        const top = this.world.columnTop(wx, wz);
        if (y > top) continue;
        const last = Math.min(top, y + h - 1);
        for (let wy = y; wy <= last; wy++) {
          if (this.world.colorAt(wx, wy, wz) !== 0)
            throw new Error(`Water box overlaps solid at Planck (${wx}, ${wy}, ${wz})`);
        }
      }
    }
  }

  /** Reject a box that overlaps an existing water box (cell index lookup). */
  _assertNoWaterOverlap(box) {
    const [x0, x1, y0, y1, z0, z1] = this._cellRange(box);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const set = this.cells.get(this._cellKey(cx, cy, cz));
          if (!set) continue;
          for (const id of set) {
            if (boxesIntersect(box, this.boxes.get(id)))
              throw new Error(`Water box overlaps water box #${id}`);
          }
        }
      }
    }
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
