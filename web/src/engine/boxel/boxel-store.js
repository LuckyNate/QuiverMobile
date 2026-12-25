/**
 * BoxelStore — the one boxel store of the world.
 *
 * A boxel record is frozen and carries its extents `x, y, z, w, h, l`, its
 * `kind` (`'solid'`, `'water'` or `'sand'`), its `color` property
 * (`0xRRGGBB`; 0 means air for a solid edit) and an `anchored` flag (true for
 * coarse sea water that the solver does not step). The store owns every boxel
 * record, assigns its identity (`id`), indexes it, and owns the add, remove,
 * cut, merge and overlap rules:
 *
 *   - solid boxels are unit edit boxels, one per cell, addressed by column;
 *   - dynamic water and sand boxels are boxes with positive integer extents,
 *     pairwise disjoint, never overlapping solid terrain, solid edits, sand
 *     or anchored sea water;
 *   - anchored water boxels (the sea) are water boxels with `anchored: true`;
 *     they are disjoint from each other and from every other boxel.
 *
 * The store is geometry only. Simulation state (water motion, pressure
 * residuals, sand sleep state) stays in the solver classes. Every metre
 * conversion uses the world's `planck`; no size is copied from a module
 * constant.
 */
import {
  MAX_COLOR, SAND_COLOR, WATER_COLOR, BOXEL_CELL_BOXELS, BOXEL_KEY_BIAS, BOXEL_KEY_SPAN,
  SEA_CELL_KEY_BIAS, SEA_CELL_KEY_SPAN
} from './boxel-spec.js';

export {BOXEL_CELL_BOXELS};

/** Boxel kinds. */
export const SOLID = 'solid';
export const WATER = 'water';
export const SAND = 'sand';
const KINDS = new Set([SOLID, WATER, SAND]);

/** One boxel box record. Frozen. */
export class Boxel {
  constructor({id, x, y, z, w, h, l, kind, color = 0, anchored = false}) {
    if (!Number.isInteger(id) || id === 0) throw new TypeError('Boxel id must be a non-zero integer');
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
      throw new TypeError('Boxel coordinates must be integers');
    for (const [k, v] of [['w', w], ['h', h], ['l', l]])
      if (!Number.isInteger(v) || v < 1) throw new RangeError(`Boxel ${k} must be a positive integer`);
    if (!KINDS.has(kind)) throw new RangeError(`Boxel kind must be solid, water or sand`);
    if (!Number.isInteger(color) || color < 0 || color > MAX_COLOR)
      throw new RangeError(`Boxel color must be an integer 0..${MAX_COLOR}`);
    if (kind === SAND && color === 0) throw new RangeError(`Sand boxel color must be an integer 1..${MAX_COLOR}`);
    this.id = id;
    this.x = x; this.y = y; this.z = z;
    this.w = w; this.h = h; this.l = l;
    this.kind = kind;
    this.color = color;
    this.anchored = Boolean(anchored);
    Object.freeze(this);
  }
}

/** One greedily merged box of boxels of one color (a Mixel). */
export class Mixel {
  constructor(x, y, z, w, h, l, color) {
    this.x = x; this.y = y; this.z = z;
    this.w = w; this.h = h; this.l = l;
    /** sRGB hex color (`0xRRGGBB`) of the boxels; 0 means air (a dug box). */
    this.color = color;
  }
}

const AXES = [['x', 'w'], ['y', 'h'], ['z', 'l']];

function cellKey(cx, cy, cz) {
  if (cx < -BOXEL_KEY_BIAS || cx >= BOXEL_KEY_BIAS || cy < -BOXEL_KEY_BIAS || cy >= BOXEL_KEY_BIAS ||
      cz < -BOXEL_KEY_BIAS || cz >= BOXEL_KEY_BIAS)
    return cx + ',' + cy + ',' + cz;
  return ((cx + BOXEL_KEY_BIAS) * BOXEL_KEY_SPAN + (cy + BOXEL_KEY_BIAS)) * BOXEL_KEY_SPAN + (cz + BOXEL_KEY_BIAS);
}

function checkGeometry(box, name = 'Boxel') {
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

/** Number of boxels in a box. Pure. */
export function boxUnits(box) {
  checkGeometry(box);
  const units = box.w * box.h * box.l;
  if (!Number.isSafeInteger(units)) throw new RangeError('Boxel volume exceeds safe integers');
  return units;
}

/** True when two integer boxes share at least one boxel. Pure. */
export function boxesIntersect(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w &&
    a.y < b.y + b.h && b.y < a.y + a.h &&
    a.z < b.z + b.l && b.z < a.z + a.l;
}

/** True when the integer boxel (wx, wy, wz) lies inside `box`. Pure. */
export function boxContains(box, wx, wy, wz) {
  return wx >= box.x && wx < box.x + box.w &&
    wy >= box.y && wy < box.y + box.h &&
    wz >= box.z && wz < box.z + box.l;
}

/** True when two disjoint boxes share at least one face of positive area. Pure. */
export function boxesTouch(a, b) {
  if (boxesIntersect(a, b)) return false;
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  const oz = Math.min(a.z + a.l, b.z + b.l) - Math.max(a.z, b.z);
  if (ox < 0 || oy < 0 || oz < 0) return false;
  if ((a.x + a.w === b.x || b.x + b.w === a.x) && oy > 0 && oz > 0) return true;
  if ((a.y + a.h === b.y || b.y + b.h === a.y) && ox > 0 && oz > 0) return true;
  if ((a.z + a.l === b.z || b.z + b.l === a.z) && ox > 0 && oy > 0) return true;
  return false;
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
 * records) whose union is `box` minus `prism`. Pure.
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
      if (p1 < b0 || p0 > b1) { out.push(b); continue; }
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
 * Merged box when the union of two disjoint boxes is one box, else null.
 * Two boxes merge only when they share a face and have equal ranges on the
 * other two axes. Pure.
 */
export function canMerge(a, b) {
  if (!a || !b || boxesIntersect(a, b)) return null;
  if (a.y === b.y && a.h === b.h && a.z === b.z && a.l === b.l) {
    if (a.x + a.w === b.x) return {x: a.x, y: a.y, z: a.z, w: a.w + b.w, h: a.h, l: a.l};
    if (b.x + b.w === a.x) return {x: b.x, y: a.y, z: a.z, w: a.w + b.w, h: a.h, l: a.l};
  }
  if (a.x === b.x && a.w === b.w && a.z === b.z && a.l === b.l) {
    if (a.y + a.h === b.y) return {x: a.x, y: a.y, z: a.z, w: a.w, h: a.h + b.h, l: a.l};
    if (b.y + b.h === a.y) return {x: a.x, y: b.y, z: a.z, w: a.w, h: a.h + b.h, l: a.l};
  }
  if (a.x === b.x && a.w === b.w && a.y === b.y && a.h === b.h) {
    if (a.z + a.l === b.z) return {x: a.x, y: a.y, z: a.z, w: a.w, h: a.h, l: a.l + b.l};
    if (b.z + b.l === a.z) return {x: a.x, y: a.y, z: b.z, w: a.w, h: a.h, l: a.l + b.l};
  }
  return null;
}

/** Store of every boxel record of the world; owns add, remove, merge, overlap and identity. */
export class BoxelStore {
  /** @param {{world?: object, cellBoxels?: number}} [options] */
  constructor({world = null, cellBoxels = BOXEL_CELL_BOXELS} = {}) {
    this.world = world;
    this.cellBoxels = Number.isInteger(cellBoxels) && cellBoxels >= 1 ? cellBoxels : BOXEL_CELL_BOXELS;
    /** id -> frozen Boxel for every kind. */
    this.boxels = new Map();
    /** Solid edit boxels: id -> boxel and column key -> Map(wy -> id). */
    this.solid = new Map();
    this.solidColumns = new Map();
    /** Dynamic water: id -> boxel, coarse index, exact total boxel count. */
    this.activeWater = new Map();
    this.waterIndex = new Map();
    this.activeWaterUnits = 0;
    /** Anchored sea water: id -> boxel, XZ cell key -> list of boxels. */
    this.sea = new Map();
    this.seaCells = new Map();
    this.seaCellBoxels = null;
    /** Sand: id -> boxel, coarse index, exact total boxel count. */
    this.sand = new Map();
    this.sandIndex = new Map();
    this.sandUnits = 0;
    /** Bumped on every sand geometry change (the snapshot revision includes it). */
    this.sandRevision = 0;
    /** Monotonic identity for dynamic boxels (water, sea, sand). */
    this.nextId = 1;
    /** Monotonic identity for solid edit boxels (negative, so dynamic ids start at 1). */
    this.nextSolidId = -1;
    /** Bumped on every stored geometry change. */
    this.revision = 0;
    /** Bumped on every solid edit change. */
    this.solidRevision = 0;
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

  _indexAdd(index, id, box) {
    const [x0, x1, y0, y1, z0, z1] = this._cellRange(box);
    for (let cz = z0; cz <= z1; cz++) for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
      const key = this._cellKey(cx, cy, cz);
      let set = index.get(key);
      if (!set) { set = new Set(); index.set(key, set); }
      set.add(id);
    }
  }

  _indexRemove(index, id, box) {
    const [x0, x1, y0, y1, z0, z1] = this._cellRange(box);
    for (let cz = z0; cz <= z1; cz++) for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
      const key = this._cellKey(cx, cy, cz);
      const set = index.get(key);
      if (!set) continue;
      set.delete(id);
      if (!set.size) index.delete(key);
    }
  }

  /** Set the coarse hash cell edge in boxels and rebuild both dynamic indexes. */
  setCellBoxels(n) {
    if (!Number.isInteger(n) || n < 1) throw new RangeError('BoxelStore cellBoxels must be a positive integer');
    if (n === this.cellBoxels) return this;
    this.cellBoxels = n;
    this.waterIndex.clear();
    for (const box of this.activeWater.values()) this._indexAdd(this.waterIndex, box.id, box);
    this.sandIndex.clear();
    for (const box of this.sand.values()) this._indexAdd(this.sandIndex, box.id, box);
    return this;
  }

  _seaXZKey(cx, cz) {
    return (cx + SEA_CELL_KEY_BIAS) * SEA_CELL_KEY_SPAN + (cz + SEA_CELL_KEY_BIAS);
  }

  /** Register one validated record and update its kind index and count. */
  _attach(fields, {bump = true} = {}) {
    const box = new Boxel({id: this.nextId++, ...fields});
    this.boxels.set(box.id, box);
    if (box.kind === WATER) {
      if (box.anchored) {
        this.sea.set(box.id, box);
        if (this.seaCellBoxels) {
          const C = this.seaCellBoxels;
          const key = this._seaXZKey(Math.floor(box.x / C), Math.floor(box.z / C));
          let list = this.seaCells.get(key);
          if (!list) { list = []; this.seaCells.set(key, list); }
          list.push(box);
        }
      } else {
        this.activeWater.set(box.id, box);
        this._indexAdd(this.waterIndex, box.id, box);
        this.activeWaterUnits += box.w * box.h * box.l;
      }
    } else if (box.kind === SAND) {
      this.sand.set(box.id, box);
      this._indexAdd(this.sandIndex, box.id, box);
      this.sandUnits += box.w * box.h * box.l;
      this.sandRevision++;
    }
    if (bump) this.revision++;
    return box;
  }

  /** Insert one already validated water box (no overlap checks). */
  insertWaterBox(geometry, {anchored = false} = {}) {
    return this._attach({
      x: geometry.x, y: geometry.y, z: geometry.z,
      w: geometry.w, h: geometry.h, l: geometry.l,
      kind: WATER, color: WATER_COLOR, anchored
    });
  }

  /** Insert one already validated sand box (no overlap checks). */
  insertSandBox(geometry, color = SAND_COLOR) {
    return this._attach({
      x: geometry.x, y: geometry.y, z: geometry.z,
      w: geometry.w, h: geometry.h, l: geometry.l,
      kind: SAND, color
    });
  }

  /** Remove a boxel record by id and update its index and count. */
  removeBox(id) {
    const box = this.boxels.get(id);
    if (!box) throw new RangeError(`Unknown box ${id}`);
    if (box.kind === SOLID) {
      const colKey = box.x + ',' + box.z;
      const col = this.solidColumns.get(colKey);
      if (col) {
        col.delete(box.y);
        if (!col.size) this.solidColumns.delete(colKey);
      }
      this.solid.delete(id);
      this.solidRevision++;
    } else if (box.kind === WATER) {
      if (box.anchored) {
        this.sea.delete(id);
        if (this.seaCellBoxels) {
          const C = this.seaCellBoxels;
          const key = this._seaXZKey(Math.floor(box.x / C), Math.floor(box.z / C));
          const list = this.seaCells.get(key);
          if (list) {
            const i = list.findIndex(b => b.id === id);
            if (i >= 0) list.splice(i, 1);
            if (!list.length) this.seaCells.delete(key);
          }
        }
      } else {
        this.activeWater.delete(id);
        this._indexRemove(this.waterIndex, id, box);
        this.activeWaterUnits -= box.w * box.h * box.l;
      }
    } else if (box.kind === SAND) {
      this.sand.delete(id);
      this._indexRemove(this.sandIndex, id, box);
      this.sandUnits -= box.w * box.h * box.l;
      this.sandRevision++;
    }
    this.boxels.delete(id);
    this.revision++;
    return box;
  }

  /**
   * Subtract an integer prism from any box. The remainder is up to six
   * disjoint boxes with fresh ids and the same kind, color and anchor flag.
   * @returns {number[]} ids of the remainder boxes
   */
  cutBox(id, prism) {
    const box = this.boxels.get(id);
    if (!box) throw new RangeError(`Unknown box ${id}`);
    checkGeometry(prism, 'Cut prism');
    if (!boxesIntersect(box, prism)) return [];
    const parts = cutBoxes(box, prism);
    const kind = box.kind, color = box.color, anchored = box.anchored;
    this.removeBox(id);
    if (kind === SOLID) {
      const ids = [];
      for (const part of parts) {
        const box = new Boxel({id: this.nextSolidId--, x: part.x, y: part.y, z: part.z, w: part.w, h: part.h, l: part.l, kind: SOLID, color});
        this.boxels.set(box.id, box);
        this.solid.set(box.id, box);
        const colKey = box.x + ',' + box.z;
        let col = this.solidColumns.get(colKey);
        if (!col) { col = new Map(); this.solidColumns.set(colKey, col); }
        col.set(box.y, box.id);
        ids.push(box.id);
      }
      this.solidRevision++;
      this.revision++;
      return ids;
    }
    const ids = [];
    for (const part of parts) ids.push(this._attach({
      x: part.x, y: part.y, z: part.z, w: part.w, h: part.h, l: part.l,
      kind, color, anchored
    }).id);
    return ids;
  }

  /**
   * Merge box `id` with every compatible same-kind, same-color, same-anchor
   * neighbor whose union is one box. `onMerge(a, b, unionBox)` runs after a
   * merge so the owner of simulation payload (water motion) can transfer it.
   * @returns {{id: number, merged: boolean}}
   */
  mergeNeighbors(id, onMerge = null, within = null) {
    const first = this.boxels.get(id);
    if (!first) throw new RangeError(`Unknown box ${id}`);
    if (first.kind === SOLID || first.anchored) return {id, merged: false};
    const index = first.kind === WATER ? this.waterIndex : this.sandIndex;
    let current = id, merged = false;
    for (;;) {
      const box = this.boxels.get(current);
      const [x0, x1, y0, y1, z0, z1] = this._cellRange(box, 1);
      const candidates = new Set();
      for (let cz = z0; cz <= z1; cz++) for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
        const set = index.get(this._cellKey(cx, cy, cz));
        if (!set) continue;
        for (const other of set) if (other !== current) candidates.add(other);
      }
      let pick = -1, union = null;
      for (const other of [...candidates].sort((a, b) => a - b)) {
        const b = this.boxels.get(other);
        if (!b || (within && !within.has(b.id))) continue;
        if (b.kind !== box.kind || b.color !== box.color || b.anchored !== box.anchored) continue;
        const candidate = canMerge(box, b);
        if (candidate) { pick = other; union = candidate; break; }
      }
      if (pick < 0) break;
      const a = box, b = this.boxels.get(pick);
      this.removeBox(current);
      this.removeBox(pick);
      const unionBox = this._attach({
        x: union.x, y: union.y, z: union.z, w: union.w, h: union.h, l: union.l,
        kind: a.kind, color: a.color, anchored: a.anchored
      });
      if (onMerge) onMerge(a, b, unionBox);
      current = unionBox.id;
      merged = true;
    }
    return {id: current, merged};
  }

  // ----------------------------------------------------------------- solid edits

  /** Solid edit color at a cell, or undefined when no edit is stored. */
  solidColorAt(wx, wy, wz) {
    const col = this.solidColumns.get(wx + ',' + wz);
    if (!col) return undefined;
    const id = col.get(wy);
    return id === undefined ? undefined : this.boxels.get(id).color;
  }

  /** `[wy, color]` entries of the solid edits in one column. */
  solidEntries(wx, wz) {
    const col = this.solidColumns.get(wx + ',' + wz);
    if (!col) return [];
    const out = [];
    for (const [wy, id] of col) out.push([wy, this.boxels.get(id).color]);
    return out;
  }

  /** Column map `Map(wy -> color)` of solid edits, or undefined when empty. */
  solidColumn(wx, wz) {
    const col = this.solidColumns.get(wx + ',' + wz);
    if (!col) return undefined;
    const out = new Map();
    for (const [wy, id] of col) out.set(wy, this.boxels.get(id).color);
    return out;
  }

  /** Number of solid edit boxels. */
  get solidCount() {
    return this.solid.size;
  }

  /**
   * Set one solid edit boxel. A color equal to `baseColor` removes the edit
   * instead of storing it. Identity is the cell address: one solid edit boxel
   * per cell.
   * @returns {boolean} true when the stored edits changed
   */
  setSolidEdit(wx, wy, wz, color, baseColor) {
    if (!Number.isInteger(color) || color < 0 || color > MAX_COLOR)
      throw new RangeError(`Boxel color must be an integer 0..${MAX_COLOR}`);
    const colKey = wx + ',' + wz;
    let col = this.solidColumns.get(colKey);
    if (color === baseColor) {
      if (!col || !col.has(wy)) return false;
      const id = col.get(wy);
      col.delete(wy);
      if (!col.size) this.solidColumns.delete(colKey);
      this.solid.delete(id);
      this.boxels.delete(id);
      this.solidRevision++;
      this.revision++;
      return true;
    }
    if (col && col.has(wy)) {
      const id = col.get(wy);
      const old = this.boxels.get(id);
      if (old.color === color) return false;
      this.boxels.set(id, new Boxel({id, x: wx, y: wy, z: wz, w: 1, h: 1, l: 1, kind: SOLID, color}));
      this.solid.set(id, this.boxels.get(id));
      this.solidRevision++;
      this.revision++;
      return true;
    }
    if (!col) { col = new Map(); this.solidColumns.set(colKey, col); }
    const box = new Boxel({id: this.nextSolidId--, x: wx, y: wy, z: wz, w: 1, h: 1, l: 1, kind: SOLID, color});
    this.boxels.set(box.id, box);
    this.solid.set(box.id, box);
    col.set(wy, box.id);
    this.solidRevision++;
    this.revision++;
    return true;
  }

  /**
   * Greedy 3D merge of every solid edit boxel into Mixel boxes. Boxels with
   * the same color that touch along X, Z and Y join one box. At most
   * `capacity` boxes are returned; `overflow` is true when some were dropped.
   */
  solidMixels(capacity = Infinity) {
    const cells = new Map();
    for (const box of this.solid.values()) cells.set(box.x + ',' + box.y + ',' + box.z, {x: box.x, y: box.y, z: box.z, color: box.color});
    const list = [...cells.values()].sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
    const taken = new Set();
    const out = [];
    let overflow = false;
    const cellKey3 = (x, y, z) => x + ',' + y + ',' + z;
    const free = (x, y, z, color) => {
      const c = cells.get(cellKey3(x, y, z));
      return c !== undefined && c.color === color && !taken.has(cellKey3(x, y, z));
    };
    for (const c of list) {
      const ck = cellKey3(c.x, c.y, c.z);
      if (taken.has(ck)) continue;
      let w = 1;
      while (free(c.x + w, c.y, c.z, c.color)) w++;
      let l = 1;
      growZ: while (true) {
        for (let i = 0; i < w; i++) if (!free(c.x + i, c.y, c.z + l, c.color)) break growZ;
        l++;
      }
      let h = 1;
      growY: while (true) {
        for (let j = 0; j < l; j++) for (let i = 0; i < w; i++)
          if (!free(c.x + i, c.y + h, c.z + j, c.color)) break growY;
        h++;
      }
      for (let yy = 0; yy < h; yy++) for (let zz = 0; zz < l; zz++) for (let xx = 0; xx < w; xx++)
        taken.add(cellKey3(c.x + xx, c.y + yy, c.z + zz));
      if (out.length < capacity) out.push(new Mixel(c.x, c.y, c.z, w, h, l, c.color));
      else overflow = true;
    }
    return {boxes: out, overflow};
  }

  // ------------------------------------------------------------------ queries

  /** First solid terrain or edit boxel in a box, or null. */
  firstSolid(box) {
    const world = this.world;
    if (!world || typeof world.columnTop !== 'function') return null;
    const {x, y, z, w, h, l} = box;
    for (let wz = z; wz < z + l; wz++) {
      for (let wx = x; wx < x + w; wx++) {
        const top = world.columnTop(wx, wz);
        if (y > top) continue;
        const last = Math.min(top, y + h - 1);
        for (let wy = y; wy <= last; wy++) {
          if (world.colorAt(wx, wy, wz) !== 0) return {wx, wy, wz};
        }
      }
    }
    return null;
  }

  /** Id of an active water box that overlaps `box`, or -1. */
  waterOverlap(box) {
    const [x0, x1, y0, y1, z0, z1] = this._cellRange(box);
    for (let cz = z0; cz <= z1; cz++) for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
      const set = this.waterIndex.get(this._cellKey(cx, cy, cz));
      if (!set) continue;
      for (const id of set) if (boxesIntersect(box, this.activeWater.get(id))) return id;
    }
    return -1;
  }

  /** Id of a sand box that overlaps `box`, or -1. */
  sandOverlap(box) {
    const [x0, x1, y0, y1, z0, z1] = this._cellRange(box);
    for (let cz = z0; cz <= z1; cz++) for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
      const set = this.sandIndex.get(this._cellKey(cx, cy, cz));
      if (!set) continue;
      for (const id of set) if (boxesIntersect(box, this.sand.get(id))) return id;
    }
    return -1;
  }

  /** True when any anchored sea box overlaps `box`. */
  seaOverlap(box) {
    if (this.sea.size === 0) return false;
    const C = this.seaCellBoxels;
    if (!C) {
      for (const s of this.sea.values()) if (boxesIntersect(box, s)) return true;
      return false;
    }
    const cx0 = Math.floor(box.x / C), cx1 = Math.floor((box.x + box.w - 1) / C);
    const cz0 = Math.floor(box.z / C), cz1 = Math.floor((box.z + box.l - 1) / C);
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
      const list = this.seaCells.get(this._seaXZKey(cx, cz));
      if (!list) continue;
      for (const s of list) if (boxesIntersect(box, s)) return true;
    }
    return false;
  }

  /** Throw unless `box` can hold water: safe volume, air, no water, sea or sand overlap. */
  assertCanAddWater(box) {
    checkGeometry(box, 'Water box');
    const units = box.w * box.h * box.l;
    if (!Number.isSafeInteger(units) || !Number.isSafeInteger(this.activeWaterUnits + units))
      throw new RangeError('Water volume exceeds safe integers');
    const hit = this.firstSolid(box);
    if (hit) throw new Error(`Water box overlaps solid at Planck (${hit.wx}, ${hit.wy}, ${hit.wz})`);
    const wid = this.waterOverlap(box);
    if (wid >= 0) throw new Error(`Water box overlaps water box #${wid}`);
    if (this.seaOverlap(box)) throw new Error('Water box overlaps the anchored sea');
    const sid = this.sandOverlap(box);
    if (sid >= 0) throw new Error(`Water box overlaps sand box #${sid}`);
    return box;
  }

  /** Throw unless `box` can hold sand: safe volume, air, no water, sea or sand overlap. */
  assertCanAddSand(box) {
    checkGeometry(box, 'Sand box');
    const units = box.w * box.h * box.l;
    if (!Number.isSafeInteger(units) || !Number.isSafeInteger(this.sandUnits + units))
      throw new RangeError('Sand volume exceeds safe integers');
    const hit = this.firstSolid(box);
    if (hit) throw new Error(`Sand box overlaps solid at Planck (${hit.wx}, ${hit.wy}, ${hit.wz})`);
    const wid = this.waterOverlap(box);
    if (wid >= 0) throw new Error(`Sand box overlaps water box #${wid}`);
    if (this.seaOverlap(box)) throw new Error('Sand box overlaps the anchored sea');
    const sid = this.sandOverlap(box);
    if (sid >= 0) throw new Error(`Sand box overlaps sand box #${sid}`);
    return box;
  }

  /** Public add of one dynamic water box. Returns its new id. */
  addWater(box) {
    this.assertCanAddWater(box);
    return this.insertWaterBox(box).id;
  }

  /** Public add of one sand box. Returns its new id. */
  addSand(box, color = SAND_COLOR) {
    if (!Number.isInteger(color) || color < 1 || color > MAX_COLOR)
      throw new RangeError(`Sand color must be an integer 1..${MAX_COLOR}`);
    this.assertCanAddSand(box);
    return this.insertSandBox(box, color).id;
  }

  /** Add one box by its `kind` field. Returns its new id. */
  add(box) {
    if (!box || typeof box !== 'object') throw new TypeError('Boxel must be an object');
    if (box.kind === SAND) return this.addSand(box, box.color ?? SAND_COLOR);
    if (box.kind === WATER) return this.addWater(box);
    throw new RangeError(`BoxelStore.add needs a water or sand box, not ${box.kind}`);
  }

  /** True when the integer boxel holds dynamic water. */
  waterAt(wx, wy, wz) {
    if (!Number.isInteger(wx) || !Number.isInteger(wy) || !Number.isInteger(wz)) return false;
    const C = this.cellBoxels;
    const set = this.waterIndex.get(this._cellKey(Math.floor(wx / C), Math.floor(wy / C), Math.floor(wz / C)));
    if (!set) return false;
    for (const id of set) if (boxContains(this.activeWater.get(id), wx, wy, wz)) return true;
    return false;
  }

  /** True when the integer boxel lies inside an anchored sea box. */
  seaAt(wx, wy, wz) {
    if (!Number.isInteger(wx) || !Number.isInteger(wy) || !Number.isInteger(wz)) return false;
    if (this.sea.size === 0) return false;
    const C = this.seaCellBoxels;
    if (!C) {
      for (const s of this.sea.values()) if (boxContains(s, wx, wy, wz)) return true;
      return false;
    }
    const list = this.seaCells.get(this._seaXZKey(Math.floor(wx / C), Math.floor(wz / C)));
    if (!list) return false;
    for (const s of list) if (boxContains(s, wx, wy, wz)) return true;
    return false;
  }

  /** Sand box at a cell, or null. */
  sandAt(wx, wy, wz) {
    if (!Number.isInteger(wx) || !Number.isInteger(wy) || !Number.isInteger(wz)) return null;
    const C = this.cellBoxels;
    const set = this.sandIndex.get(this._cellKey(Math.floor(wx / C), Math.floor(wy / C), Math.floor(wz / C)));
    if (!set) return null;
    for (const id of set) {
      const box = this.sand.get(id);
      if (boxContains(box, wx, wy, wz)) return box;
    }
    return null;
  }

  /** Color of the sand boxel at a cell, or undefined. */
  sandColorAt(wx, wy, wz) {
    return this.sandAt(wx, wy, wz)?.color;
  }

  /** Highest sand boxel index in a column, or -1 when the column has no sand. */
  sandTopAt(wx, wz) {
    let top = -1;
    for (const box of this.sand.values()) {
      if (wx < box.x || wx >= box.x + box.w || wz < box.z || wz >= box.z + box.l) continue;
      const t = box.y + box.h - 1;
      if (t > top) top = t;
    }
    return top;
  }

  /**
   * Replace every anchored sea boxel with the cut parts of `geos` (minus
   * `carve` when the ocean patch prism is active). `seaCellBoxels` is the
   * coarse sea grid edge in boxels, used only as the sea lookup key.
   */
  replaceAnchoredWater(geos, carve = null, seaCellBoxels = null) {
    for (const id of [...this.sea.keys()]) this.removeBox(id);
    this.seaCells.clear();
    if (Number.isInteger(seaCellBoxels) && seaCellBoxels >= 1) this.seaCellBoxels = seaCellBoxels;
    let count = 0;
    for (const geo of geos) {
      const parts = carve && boxesIntersect(geo, carve) ? cutBoxes(geo, carve) : [geo];
      for (const p of parts) {
        this._attach({
          x: p.x, y: p.y, z: p.z, w: p.w, h: p.h, l: p.l,
          kind: WATER, color: WATER_COLOR, anchored: true
        });
        count++;
      }
    }
    return count;
  }
}
