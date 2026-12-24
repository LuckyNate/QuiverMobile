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
 * W3 adds sparse pressure and momentum with solid moves. Every box carries a
 * linear velocity; a box is split into horizontal pressure layers
 * (`WATER_PRESSURE_LAYER_BOXELS`). Shared water-water faces and free-surface
 * faces build a symmetric sparse pressure system, solved with Jacobi
 * preconditioned conjugate gradients. Pressure drives face velocities, and
 * free-surface flux accumulates in sub-Planck residuals keyed by column; when
 * a residual reaches one Planck a paired unit transfer commits (fall conveyor,
 * rise, side flow). Momentum moves with each water unit, and the ledger tracks
 * gravity and wall impulses. `input.solidMoves` moves scripted stones and
 * displaces the water they push. Quiet substeps put the water to sleep.
 * W4 adds cohesion and detached drops. A small connected water body that
 * touches no solid (at most `WATER_DROP_MAX_UNITS` Plancks) is a drop: it
 * moves as one body with its linear velocity (gravity still applies) and a
 * sub-Planck residual per axis, collides one Planck before solids, anchored
 * sea boxes or other water, and rejoins what it touches. A water impact
 * shares the combined momentum inelastically; a strong impact (normal speed
 * at least `WATER_SPLASH_SPEED`) also throws up to `WATER_SPLASH_CELLS`
 * surface cells into the air as detached splash boxes. A slow drop relaxes
 * toward a compact shape by minimizing `C = T - |S|^2 / N` (one cell exchange
 * per substep); slow connected water relaxes rough surfaces by minimizing a
 * 13-direction water-air surface energy (axial, face-diagonal and
 * body-diagonal directions, one exchange per component per substep).
 * The sea is a set of anchored boxel-water boxes (`SEA_CELL_BOXELS` coarse
 * cells, rebuilt around the camera by `rebuildSea(pose)`); it is rendered with
 * the dynamic water boxes and is not stepped by the solver. While the player
 * body is at the surface, `updateOcean(pose)` cuts the top `SEA_PATCH_LAYERS`
 * of one `SEA_PATCH_BOXELS` ocean cell out of the anchored sea and inserts it
 * as a real dynamic box: the ocean patch. `step(dt, {player})` lifts its
 * surface cells into crests and droplets while the body moves and throws
 * detached drops on a fast entry or exit; the solver carries the waves and
 * the drops rejoin the patch. Leaving the water (or the cell) releases the
 * patch water and restores the anchored sea.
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
  GRAVITY, PLANCK_METRES, VIEW_METRES, WATER_CELL_BOXELS, WATER_RENDER_BOXES, STONE_COLOR,
  WATER_FIXED_STEP, WATER_MAX_SUBSTEPS, WATER_MAX_FALL_LAYERS, WATER_MIN_HEAD,
  WATER_DENSITY, WATER_PRESSURE_LAYER_BOXELS, WATER_PRESSURE_MAX_ITERATIONS,
  WATER_PRESSURE_TOLERANCE, WATER_REST_SPEED, WATER_SLEEP_STEPS, WATER_VISCOSITY, WATER_WALL_FRICTION,
  WATER_DROP_MAX_UNITS, WATER_DROP_COHESION_SPEED, WATER_COHESION_SPEED, WATER_COHESION_GAIN,
  WATER_COHESION_MAX_UNITS, WATER_SPLASH_SPEED, WATER_SPLASH_RESTITUTION, WATER_SPLASH_CELLS,
  SEA_LEVEL_METRES, SEA_CELL_BOXELS, SEA_BUILD_METRES, SEA_REBUILD_METRES,
  SEA_PATCH_BOXELS, SEA_PATCH_LAYERS, SEA_PATCH_ABOVE_METRES, SEA_PATCH_CLEAR_BOXELS, SEA_PATCH_CLEAR_UP,
  SEA_PATCH_REST_STEPS,
  WAKE_MIN_SPEED, WAKE_SPRAY_SPEED, WAKE_PUSH_CELLS, WAKE_SPLASH_CELLS, WAKE_SPLASH_UP,
  EYE, HEAD, FOOT_RADIUS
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
const WATER_HASH_BOXELS = 8;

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

/** 26 neighbor offsets of a cell, the two signs of the 13 undirected directions. */
const NEIGHBOR_26 = (() => {
  const out = [];
  for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++)
    if (dx || dy || dz) out.push([dx, dy, dz]);
  return out;
})();
const NEIGHBOR_6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

/** Validate an optional velocity record `{vx, vy, vz}`; returns null when absent. */
function checkVelocity(value, name = 'Water velocity') {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object') throw new TypeError(`${name} must be {vx, vy, vz}`);
  for (const k of ['vx', 'vy', 'vz'])
    if (!Number.isFinite(value[k])) throw new TypeError(`${name} ${k} must be a finite number`);
  return {vx: value.vx, vy: value.vy, vz: value.vz};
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
   * @param {number} [options.gravity=GRAVITY] downward acceleration in m/s^2 (0 for zero-gravity tests)
   */
  constructor({world, cellBoxels = WATER_CELL_BOXELS, gravity = GRAVITY} = {}) {
    if (!world || typeof world.colorAt !== 'function' || typeof world.columnTop !== 'function' ||
        !(world.planck > 0))
      throw new TypeError('BoxelWater needs a BoxelWorld');
    if (!Number.isInteger(cellBoxels) || cellBoxels < 1)
      throw new RangeError('BoxelWater cellBoxels must be a positive integer');
    if (!Number.isFinite(gravity) || gravity < 0)
      throw new RangeError('BoxelWater gravity must be a finite number >= 0');
    this.world = world;
    this.gravity = gravity;
    // Hash cells stay small even with the 1 m default: a store that holds
    // thousands of small boxes in one square metre must keep O(1) lookup.
    this.cellBoxels = Math.min(cellBoxels, WATER_HASH_BOXELS);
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
    /** Box id -> linear velocity `{vx, vy, vz}` in m/s (W3 momentum). */
    this.motion = new Map();
    /** Column key -> sub-Planck rise residual in Plancks (W3 surface flux). */
    this.riseRes = new Map();
    /** Side residual key (column key * 4 + direction) -> Plancks. */
    this.sideRes = new Map();
    /** Column key -> sub-Planck receding (removal) residual in Plancks. */
    this.recedeRes = new Map();
    /** Cumulative impulses received by water: gravity, walls and explicit moves (kg m/s). */
    this.ledger = {gravity: [0, 0, 0], boundary: [0, 0, 0], external: [0, 0, 0]};
    /** Last pressure solve record and sleep state (W3). */
    this.pressureInfo = {residual: 0, iterations: 0, nodes: 0, faces: 0, open: 0};
    this.asleep = false;
    this.quiet = 0;
    /** W4: consecutive substeps with no transfer, fast box or requested flux. */
    this.idle = 0;
    /** W4: sub-Planck displacement residual (Plancks) of a detached drop, keyed by box id. */
    this.dropRes = new Map();
    /** W4: anchored sea boxes (not simulated), id -> frozen box with `sea: true`. */
    this.sea = new Map();
    this.nextSeaId = 1;
    /** Sea cell classification cache (cell key -> box geometry or null) and last window key. */
    this.seaCellCache = new Map();
    this.seaWindow = null;
    /** Anchored sea cell geometries of the last rebuild (before the patch carve). */
    this.seaGeos = [];
    /** Sea XZ cell key -> anchored sea boxes of that cell (fast sea lookup). */
    this.seaCells = new Map();
    /** Active dynamic ocean surface patch, or null (see `updateOcean`). */
    this.ocean = null;
    /** True when the player body reached into the ocean patch on the last wake call. */
    this.playerInWater = false;
    /** Stride phase of the wake push over the player footprint. */
    this.wakePhase = 0;
    /** Substeps since the last ocean wake. */
    this.oceanRest = 0;
  }

  /** Zero velocity record. */
  static _zeroMotion() {
    return {vx: 0, vy: 0, vz: 0};
  }

  /** Copy of a motion record (or zero). */
  _copyMotion(m) {
    return m ? {vx: m.vx, vy: m.vy, vz: m.vz} : BoxelWater._zeroMotion();
  }

  /** Mass of a box in kg. */
  _mass(box) {
    return WATER_DENSITY * box.w * box.h * box.l * PLANCK_METRES * PLANCK_METRES * PLANCK_METRES;
  }

  /** Wake the water so the next substep solves pressure and transport again. */
  _wake() {
    this.asleep = false;
    this.quiet = 0;
    this.idle = 0;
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

  /** Register validated geometry under a new id with a velocity; no world checks. */
  _insert(geometry, motion = null) {
    const id = this.nextId++;
    const box = Object.freeze({
      id, x: geometry.x, y: geometry.y, z: geometry.z,
      w: geometry.w, h: geometry.h, l: geometry.l
    });
    this.boxes.set(id, box);
    this._indexAdd(id, box);
    this.units += box.w * box.h * box.l;
    this.motion.set(id, this._copyMotion(motion));
    return id;
  }

  /** Remove a box from the store and the index; returns it. */
  _remove(id) {
    const box = this.boxes.get(id);
    if (!box) throw new RangeError(`Unknown water box ${id}`);
    this.boxes.delete(id);
    this._indexRemove(id, box);
    this.units -= box.w * box.h * box.l;
    this.motion.delete(id);
    return box;
  }

  /** Volume-weighted average velocity of the boxes that meet `prism`. */
  _motionIn(prism) {
    let mx = 0, my = 0, mz = 0, mass = 0;
    for (const id of this._idsInCells(prism)) {
      const box = this.boxes.get(id);
      if (!box || !boxesIntersect(prism, box)) continue;
      const w = Math.min(prism.x + prism.w, box.x + box.w) - Math.max(prism.x, box.x);
      const h = Math.min(prism.y + prism.h, box.y + box.h) - Math.max(prism.y, box.y);
      const l = Math.min(prism.z + prism.l, box.z + box.l) - Math.max(prism.z, box.z);
      const m = w * h * l;
      const v = this.motion.get(id) ?? BoxelWater._zeroMotion();
      mx += v.vx * m; my += v.vy * m; mz += v.vz * m; mass += m;
    }
    if (mass === 0) return BoxelWater._zeroMotion();
    return {vx: mx / mass, vy: my / mass, vz: mz / mass};
  }

  /** Exact total linear momentum of all water in kg m/s. */
  momentum() {
    const P = this.world.planck;
    const unit = WATER_DENSITY * P * P * P;
    let px = 0, py = 0, pz = 0;
    for (const box of this.boxes.values()) {
      const m = unit * box.w * box.h * box.l;
      const v = this.motion.get(box.id);
      if (!v) continue;
      px += m * v.vx; py += m * v.vy; pz += m * v.vz;
    }
    return [px, py, pz];
  }

  /** Mean and maximum box speed in m/s. */
  speedStats() {
    let max = 0, sum = 0, n = 0;
    for (const box of this.boxes.values()) {
      const v = this.motion.get(box.id);
      const s = v ? Math.hypot(v.vx, v.vy, v.vz) : 0;
      if (s > max) max = s;
      sum += s; n++;
    }
    return {mean: n ? sum / n : 0, max};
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
   * no solid overlap, no anchored sea overlap and no water overlap before any
   * change; a rejected box leaves the store unchanged. An optional velocity
   * `{vx, vy, vz}` in m/s starts the new box in motion (for example a drop).
   * @returns {number} the new box id
   */
  addBox(box, velocity = null) {
    checkGeometry(box);
    const motion = checkVelocity(velocity);
    const units = box.w * box.h * box.l;
    if (!Number.isSafeInteger(units) || !Number.isSafeInteger(this.units + units))
      throw new RangeError('Water volume exceeds safe integers');
    const geometry = {x: box.x, y: box.y, z: box.z, w: box.w, h: box.h, l: box.l};
    this._assertAir(geometry);
    this._assertNoWaterOverlap(geometry);
    if (this._seaOverlap(geometry)) throw new Error('Water box overlaps the anchored sea');
    const id = this._insert(geometry, motion);
    if (motion && (motion.vx || motion.vy || motion.vz)) {
      const m = this._mass(geometry);
      this.ledger.external[0] += m * motion.vx;
      this.ledger.external[1] += m * motion.vy;
      this.ledger.external[2] += m * motion.vz;
    }
    this.revision++;
    this._wake();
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
    const motion = this._copyMotion(this.motion.get(id));
    this._remove(id);
    const ids = parts.map(part => this._insert(part, motion));
    this.revision++;
    this._wake();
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
      const a = box, b = this.boxes.get(pick);
      const ma = this._mass(a), mb = this._mass(b);
      const va = this.motion.get(current) ?? BoxelWater._zeroMotion();
      const vb = this.motion.get(pick) ?? BoxelWater._zeroMotion();
      const motion = {
        vx: (ma * va.vx + mb * vb.vx) / (ma + mb),
        vy: (ma * va.vy + mb * vb.vy) / (ma + mb),
        vz: (ma * va.vz + mb * vb.vz) / (ma + mb)
      };
      this._remove(current);
      this._remove(pick);
      current = this._insert(union, motion);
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
    for (const id of [...this._idsInCells(prism)]) {
      const box = this.boxes.get(id);
      if (!box || !boxesIntersect(prism, box)) continue;
      const parts = cutBoxes(box, prism);
      const motion = this._copyMotion(this.motion.get(id));
      this._remove(id);
      for (const part of parts) {
        const newId = this._insert(part, motion);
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
    if (this._seaOverlap(insert)) return false;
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
    // The moved units carry the momentum of the water they leave.
    const motion = this._motionIn(remove);
    this._subtractWater(remove, null);
    const id = this._insert(insert, motion);
    this.revision++;
    this._wake();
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
   * Advance the water simulation by `dt` seconds in fixed steps. Time that
   * does not fill a fixed step stays in `remainder`; at most
   * `WATER_MAX_SUBSTEPS` fixed substeps run per call. `input.solidMoves`
   * (`[{from, to, color?}]`) moves scripted stones once per call and is
   * checked against the water transaction. Returns a frozen event record with
   * the counts, solid move result, pressure solver record (`iterations`,
   * `pressureResidual`) and speed record (`meanSpeed`, `maxSpeed`).
   * `input.player` (`{x, y, z, vx?, vy?, vz?}`: feet position in metres and
   * velocity in m/s) wakes the active ocean patch once per call.
   * @param {number} dt elapsed seconds, finite and >= 0
   * @param {{solidMoves?: Array<{from: object, to: object, color?: number}>, player?: object}} [input]
   */
  step(dt, input = {}) {
    if (!Number.isFinite(dt) || dt < 0)
      throw new RangeError('Water step dt must be a finite number >= 0');
    const solidMoves = input.solidMoves ?? [];
    if (!Array.isArray(solidMoves)) throw new TypeError('water step solidMoves must be an array');
    if (input.player != null) this._playerWake(input.player);
    const startRevision = this.revision;
    let solidApplied = 0, solidRejected = 0;
    for (const move of solidMoves) {
      if (this._applySolidMove(move)) solidApplied++;
      else solidRejected++;
    }
    this.remainder += dt;
    let steps = 0, transfers = 0, unitsMoved = 0;
    let iterations = 0, pressureResidual = 0, maxSpeed = 0, meanSpeed = 0;
    while (steps < WATER_MAX_SUBSTEPS && this.remainder >= WATER_FIXED_STEP - 1e-9) {
      this.remainder = Math.max(0, this.remainder - WATER_FIXED_STEP);
      const res = this._substep(WATER_FIXED_STEP);
      steps++;
      this.stepCount++;
      transfers += res.transfers;
      unitsMoved += res.unitsMoved;
      iterations += res.iterations;
      if (res.residual > pressureResidual) pressureResidual = res.residual;
      if (res.maxSpeed > maxSpeed) maxSpeed = res.maxSpeed;
      meanSpeed = res.meanSpeed;
    }
    return Object.freeze({
      steps, transfers, unitsMoved,
      changed: this.revision !== startRevision,
      revision: this.revision,
      units: this.units,
      solidMoves: Object.freeze({applied: solidApplied, rejected: solidRejected}),
      iterations, pressureResidual, meanSpeed, maxSpeed,
      asleep: this.asleep
    });
  }

  /** Write the world edits of one solid move: vacate `from`, fill `to`. */
  _writeSolidMove(from, to, color = STONE_COLOR) {
    for (let wz = from.z; wz < from.z + from.l; wz++)
      for (let wy = from.y; wy < from.y + from.h; wy++)
        for (let wx = from.x; wx < from.x + from.w; wx++) this.world.setVoxel(wx, wy, wz, 0);
    for (let wz = to.z; wz < to.z + to.l; wz++)
      for (let wy = to.y; wy < to.y + to.h; wy++)
        for (let wx = to.x; wx < to.x + to.w; wx++) this.world.setVoxel(wx, wy, wz, color);
    this.groundEdits = -1;
    this.groundCache.clear();
    this._wake();
  }

  /**
   * Move one scripted solid prism `from` to `to` (equal integer prisms, no
   * overlap). `from` must be all solid; `to` must be all air or water. Water
   * inside `to` is pushed to free cells (air cells or the vacated `from`
   * prism) that touch the water body of the displaced cells, nearest first.
   * When that free space is too small (for example a sealed full container)
   * nothing changes and the move is rejected. An optional `velocity`
   * `{vx, vy, vz}` in m/s gives the displaced water that velocity (a stone
   * impact) and records the impulse in `ledger.external`.
   * @returns {boolean} true when the stone moved
   */
  _applySolidMove(move) {
    if (!move || typeof move !== 'object') throw new TypeError('A solid move needs {from, to}');
    checkGeometry(move.from, 'Solid move from');
    checkGeometry(move.to, 'Solid move to');
    const push = checkVelocity(move.velocity, 'Solid move velocity');
    const from = move.from, to = move.to;
    const units = from.w * from.h * from.l;
    if (to.w * to.h * to.l !== units) throw new RangeError('A solid move needs equal from and to volumes');
    if (boxesIntersect(from, to)) throw new RangeError('Solid move from and to must not overlap');
    for (let wz = from.z; wz < from.z + from.l; wz++)
      for (let wy = from.y; wy < from.y + from.h; wy++)
        for (let wx = from.x; wx < from.x + from.w; wx++)
          if (this.world.colorAt(wx, wy, wz) === 0) return false;
    if (this._firstSolid(to)) return false;
    const cellOf = (wx, wy, wz) => ({x: wx, y: wy, z: wz, w: 1, h: 1, l: 1});
    const inPrism = (p, wx, wy, wz) => wx >= p.x && wx < p.x + p.w && wy >= p.y && wy < p.y + p.h &&
      wz >= p.z && wz < p.z + p.l;
    // Water inside `to` is displaced; its body is the connected water reachable from it.
    const displaced = [];
    for (const id of this._idsInCells(to)) {
      const box = this.boxes.get(id);
      if (!box || !boxesIntersect(to, box)) continue;
      const x0 = Math.max(to.x, box.x), x1 = Math.min(to.x + to.w, box.x + box.w);
      const y0 = Math.max(to.y, box.y), y1 = Math.min(to.y + to.h, box.y + box.h);
      const z0 = Math.max(to.z, box.z), z1 = Math.min(to.z + to.l, box.z + box.l);
      for (let wz = z0; wz < z1; wz++) for (let wy = y0; wy < y1; wy++) for (let wx = x0; wx < x1; wx++)
        displaced.push([wx, wy, wz]);
    }
    if (displaced.length === 0) {
      this._writeSolidMove(from, to, move.color);
      return true;
    }
    const key = (wx, wy, wz) => wx + ',' + wy + ',' + wz;
    const seen = new Set(), destSeen = new Set(), dest = [];
    const queue = [];
    for (const c of displaced) { seen.add(key(c[0], c[1], c[2])); queue.push(c); }
    for (let head = 0; head < queue.length && dest.length < displaced.length; head++) {
      const [wx, wy, wz] = queue[head];
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const nx = wx + dx, ny = wy + dy, nz = wz + dz;
        if (inPrism(to, nx, ny, nz)) continue;
        const free = inPrism(from, nx, ny, nz) ||
          (this.world.colorAt(nx, ny, nz) === 0 && !this.waterAt(nx, ny, nz));
        if (free) {
          const dk = key(nx, ny, nz);
          if (!destSeen.has(dk)) { destSeen.add(dk); dest.push(cellOf(nx, ny, nz)); }
          continue;
        }
        if (!this.waterAt(nx, ny, nz)) continue;
        const wk = key(nx, ny, nz);
        if (!seen.has(wk)) { seen.add(wk); queue.push([nx, ny, nz]); }
      }
    }
    if (dest.length < displaced.length) return false;
    const oldMotion = this._motionIn(to);
    const motion = push ?? oldMotion;
    if (push) {
      const mass = displaced.length * WATER_DENSITY * PLANCK_METRES * PLANCK_METRES * PLANCK_METRES;
      this.ledger.external[0] += mass * (push.vx - oldMotion.vx);
      this.ledger.external[1] += mass * (push.vy - oldMotion.vy);
      this.ledger.external[2] += mass * (push.vz - oldMotion.vz);
    }
    this._subtractWater(to, null);
    this._writeSolidMove(from, to, move.color);
    const inserted = [];
    for (let i = 0; i < displaced.length; i++) inserted.push(this._insert(dest[i], motion));
    this.revision++;
    for (const id of inserted) if (this.boxes.has(id)) this.mergeNeighbors(id);
    this._wake();
    return true;
  }

  /** Every current box id whose coarse cells intersect `geometry` padded by one boxel. */
  _idsNear(geometry) {
    const ids = new Set();
    const [x0, x1, y0, y1, z0, z1] = this._cellRange(geometry, 1);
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

  /** One fixed W3 substep: sparse pressure projection, momentum, then flux transport. */
  _substep(dt) {
    const P = PLANCK_METRES, H2 = P * P, RHO = WATER_DENSITY;
    const ZERO = BoxelWater._zeroMotion();
    const idle = {transfers: 0, unitsMoved: 0, solved: false, iterations: 0, residual: 0, maxSpeed: 0, meanSpeed: 0};
    const edits = this.world.edits?.count ?? 0;
    if (edits !== this.groundEdits) {
      this.groundEdits = edits;
      this.groundCache.clear();
      this._wake();
    }
    if (this.boxes.size === 0) { this.asleep = true; return idle; }
    if (this.asleep) return idle;
    if (this.ocean) {
      if (this.oceanRest < SEA_PATCH_REST_STEPS) this.oceanRest++;
      else if (this._reformOcean()) this.oceanRest = 0;
    }
    const motion = this.motion;
    const boxes = [...this.boxes.values()].sort((a, b) => a.id - b.id);
    // W4: small water bodies that touch no solid move as ballistic drops.
    const drops = this._findDrops();
    const dropCols = new Set();
    for (const drop of drops) {
      for (const b of drop.boxes) for (let wz = b.z; wz < b.z + b.l; wz++) for (let wx = b.x; wx < b.x + b.w; wx++)
        dropCols.add(columnKey(wx, wz));
    }
    for (const k of dropCols) { this.fall.delete(k); this.riseRes.delete(k); this.recedeRes.delete(k); }

    // Column snapshot: top and bottom cell, owner box, occupancy mask.
    const top = new Map(), bot = new Map(), topBox = new Map(), botBox = new Map();
    const colBase = new Map(), colMask = new Map(), colFull = new Set(), colBoxes = new Map();
    for (const b of boxes) {
      const topY = b.y + b.h - 1, botY = b.y;
      for (let wz = b.z; wz < b.z + b.l; wz++) for (let wx = b.x; wx < b.x + b.w; wx++) {
        const k = columnKey(wx, wz);
        let list = colBoxes.get(k);
        if (!list) { list = []; colBoxes.set(k, list); }
        list.push(b);
        const t = top.get(k);
        if (t === undefined || topY > t) { top.set(k, topY); topBox.set(k, b); }
        const bt = bot.get(k);
        if (bt === undefined || botY < bt) { bot.set(k, botY); botBox.set(k, b); }
        const base = colBase.get(k);
        if (base === undefined || botY < base) colBase.set(k, botY);
      }
    }
    const oc = this.ocean, seaRowBoxels = oc ? oc.seaRow : 0;
    const seaCover = (wx, wy, wz) => {
      if (wy < oc.y - 1 || wy >= seaRowBoxels) return false;
      const C = SEA_CELL_BOXELS;
      const cx = Math.floor(wx / C), cz = Math.floor(wz / C);
      if (cx < oc.cx0 || cx > oc.cx1 || cz < oc.cz0 || cz > oc.cz1) return this.seaAt(wx, wy, wz);
      if (wy < oc.y) return true;
      return wx < oc.x || wx >= oc.x + oc.w || wz < oc.z || wz >= oc.z + oc.l;
    };
    for (const b of boxes) {
      if (b.h > COLUMN_MASK_LAYERS) {
        for (let wz = b.z; wz < b.z + b.l; wz++) for (let wx = b.x; wx < b.x + b.w; wx++) colFull.add(columnKey(wx, wz));
        continue;
      }
      const bits = POW2[b.h] - 1;
      for (let wz = b.z; wz < b.z + b.l; wz++) for (let wx = b.x; wx < b.x + b.w; wx++) {
        const k = columnKey(wx, wz);
        if (colFull.has(k)) continue;
        const off = b.y - colBase.get(k);
        if (off < 0 || off + b.h > COLUMN_MASK_LAYERS) { colFull.add(k); continue; }
        colMask.set(k, (colMask.get(k) ?? 0) + bits * POW2[off]);
      }
    }
    const groundCache = this.groundCache;
    const groundTop = (wx, wz) => {
      const k = columnKey(wx, wz);
      let v = groundCache.get(k);
      if (v === undefined) { v = this.world.columnTop(wx, wz); groundCache.set(k, v); }
      return v;
    };
    const edited = edits > 0;
    const waterSnap = (wx, wy, wz) => {
      const k = columnKey(wx, wz);
      if (colFull.has(k)) return this.waterAt(wx, wy, wz);
      const base = colBase.get(k);
      if (base === undefined) return false;
      const off = wy - base;
      if (off < 0 || off >= COLUMN_MASK_LAYERS) return false;
      return Math.floor(colMask.get(k) / POW2[off]) % 2 === 1;
    };
    const stateAt = (wx, wy, wz) => {
      const gt = groundTop(wx, wz);
      if (wy > gt) {
        if (waterSnap(wx, wy, wz)) return 2;
        if (oc && seaCover(wx, wy, wz)) return 2;
        return 0;
      }
      const c = edited ? this.world.colorAt(wx, wy, wz) : 1;
      if (c !== 0) return 1;
      return waterSnap(wx, wy, wz) ? 2 : 0;
    };

    // Pressure layers: each box splits into layers of WATER_PRESSURE_LAYER_BOXELS.
    const LAYER = WATER_PRESSURE_LAYER_BOXELS;
    const nodeBox = [], nodeY0 = [], nodeH = [];
    const boxNodes = new Map();
    for (const b of boxes) {
      const n = Math.ceil(b.h / LAYER);
      const first = nodeBox.length;
      for (let j = 0; j < n; j++) {
        nodeBox.push(b); nodeY0.push(j * LAYER); nodeH.push(Math.min(LAYER, b.h - j * LAYER));
      }
      boxNodes.set(b.id, {first, n});
    }
    const N = nodeBox.length;
    const nodeYc = new Float64Array(N);
    for (let i = 0; i < N; i++) nodeYc[i] = nodeBox[i].y + nodeY0[i] + nodeH[i] * 0.5;
    const fa = [], fb = [], fnx = [], fny = [], fnz = [], fA = [], fC = [], fK = [], fGrav = [], fOff = [];
    const air = new Array(N), sol = new Array(N);
    for (let i = 0; i < N; i++) { air[i] = new Int32Array(6); sol[i] = new Int32Array(6); }
    // Face gravity term: the hydrostatic part of the pressure jump pays for
    // the node center height difference. Face pressure offset: hydrostatic
    // pressure evaluated at the face center elevation, not the average of the
    // two node centers. Both vanish in a level pool for any box heights.
    const addFace = (a, b, nx, ny, nz, cells, dM, dBox, yfB) => {
      const A = cells * H2;
      fa.push(a); fb.push(b); fnx.push(nx); fny.push(ny); fnz.push(nz);
      fA.push(A); fK.push(dt / (RHO * dM)); fC.push(A * dt / (RHO * dM));
      fGrav.push(ny === 0 ? -this.gravity * dt * (nodeYc[b] - nodeYc[a]) / dBox : 0);
      fOff.push(0.5 * RHO * this.gravity * P * (nodeYc[a] + nodeYc[b] - 2 * yfB));
    };
    for (const b of boxes) {
      const {first, n} = boxNodes.get(b.id);
      const area = b.w * b.l;
      for (let j = 0; j + 1 < n; j++) {
        const dBox = (nodeH[first + j] + nodeH[first + j + 1]) * 0.5;
        addFace(first + j, first + j + 1, 0, 1, 0, area, dBox * P, dBox, b.y + nodeY0[first + j + 1]);
      }
    }
    const contactY = (A, B, sign) => {
      const na = boxNodes.get(A.id), nb = boxNodes.get(B.id);
      const a = sign > 0 ? na.first + na.n - 1 : na.first;
      const b = sign > 0 ? nb.first : nb.first + nb.n - 1;
      const ox = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x);
      const oz = Math.min(A.z + A.l, B.z + B.l) - Math.max(A.z, B.z);
      const dBox = (nodeH[a] + nodeH[b]) * 0.5;
      addFace(a, b, 0, sign, 0, ox * oz, dBox * P, dBox, sign > 0 ? A.y + A.h : B.y + B.h);
    };
    const contactXZ = (A, B, axis, sign) => {
      const na = boxNodes.get(A.id), nb = boxNodes.get(B.id);
      const dBox = (axis === 0 ? A.w + B.w : A.l + B.l) * 0.5;
      const d = dBox * P;
      const y0 = Math.max(A.y, B.y), y1 = Math.min(A.y + A.h, B.y + B.h);
      const t0 = axis === 0 ? Math.max(A.z, B.z) : Math.max(A.x, B.x);
      const t1 = axis === 0 ? Math.min(A.z + A.l, B.z + B.l) : Math.min(A.x + A.w, B.x + B.w);
      const tilt = t1 - t0;
      if (tilt <= 0) return;
      for (let ia = 0; ia < na.n; ia++) {
        const i = na.first + ia, ay0 = A.y + nodeY0[i], ay1 = ay0 + nodeH[i];
        const oy0 = Math.max(ay0, y0), oy1 = Math.min(ay1, y1);
        if (oy1 <= oy0) continue;
        for (let ib = 0; ib < nb.n; ib++) {
          const j = nb.first + ib, by0 = B.y + nodeY0[j], by1 = by0 + nodeH[j];
          const o0 = Math.max(oy0, by0), o1 = Math.min(oy1, by1);
          if (o1 <= o0) continue;
          addFace(i, j, axis === 0 ? sign : 0, 0, axis === 2 ? sign : 0, (o1 - o0) * tilt, d, dBox, (o0 + o1) * 0.5);
        }
      }
    };
    // Candidate neighbours come from the column lists: boxes stacked in the
    // same column and boxes in the columns just outside the box faces. This
    // keeps contact detection linear when thousands of small boxes share one
    // boxel hash cell.
    for (const A of boxes) {
      const cand = new Set();
      const addList = list => { if (list) for (const B of list) if (B.id !== A.id) cand.add(B.id); };
      for (let wz = A.z; wz < A.z + A.l; wz++) for (let wx = A.x; wx < A.x + A.w; wx++) {
        const own = colBoxes.get(columnKey(wx, wz));
        if (own.length > 1) addList(own);
        if (wx === A.x) addList(colBoxes.get(columnKey(wx - 1, wz)));
        if (wx === A.x + A.w - 1) addList(colBoxes.get(columnKey(wx + 1, wz)));
        if (wz === A.z) addList(colBoxes.get(columnKey(wx, wz - 1)));
        if (wz === A.z + A.l - 1) addList(colBoxes.get(columnKey(wx, wz + 1)));
      }
      for (const id of [...cand].sort((a, b) => a - b)) {
        if (id <= A.id) continue;
        const B = this.boxes.get(id);
        if (!B || A.z > B.z + B.l || B.z > A.z + A.l || A.y > B.y + B.h || B.y > A.y + A.h) continue;
        if (A.x + A.w === B.x) contactXZ(A, B, 0, 1);
        else if (B.x + B.w === A.x) contactXZ(A, B, 0, -1);
        else if (A.x < B.x + B.w && B.x < A.x + A.w) {
          if (A.y + A.h === B.y) contactY(A, B, 1);
          else if (B.y + B.h === A.y) contactY(A, B, -1);
          else if (A.z + A.l === B.z) contactXZ(A, B, 2, 1);
          else if (B.z + B.l === A.z) contactXZ(A, B, 2, -1);
        }
      }
    }
    // Air and solid face cells per node layer: 0 +X, 1 -X, 2 +Y, 3 -Y, 4 +Z, 5 -Z.
    // A side air face cell at (nx, wy, nz) counts only when the donor column
    // head is at least WATER_MIN_HEAD above the support under that cell. Other
    // side air cells are zero-flux planes, so a one-Planck film on flat ground
    // is stable while deep water can leave through a gap under an obstacle.
    const sideOpen = (nx, wy, nz, topYc) => {
      if (topYc === undefined) return false;
      let fy = wy - 1;
      while (fy > wy - 64 && stateAt(nx, fy, nz) === 0) fy--;
      return topYc - fy >= WATER_MIN_HEAD;
    };
    for (const b of boxes) {
      const {first, n} = boxNodes.get(b.id);
      const topN = first + n - 1, botN = first;
      for (let wz = b.z; wz < b.z + b.l; wz++) for (let wx = b.x; wx < b.x + b.w; wx++) {
        const st = stateAt(wx, b.y + b.h, wz);
        if (st !== 2) (st === 0 ? air[topN] : sol[topN])[2]++;
        const sb = stateAt(wx, b.y - 1, wz);
        if (sb !== 2) (sb === 0 ? air[botN] : sol[botN])[3]++;
      }
      for (let j = 0; j < n; j++) {
        const i = first + j, y0 = b.y + nodeY0[i], y1 = y0 + nodeH[i];
        for (let wz = b.z; wz < b.z + b.l; wz++) for (let wy = y0; wy < y1; wy++) {
          const wxl = b.x + b.w - 1, txl = top.get(columnKey(wxl, wz));
          let st = stateAt(b.x + b.w, wy, wz);
          if (st === 1) sol[i][0]++;
          else if (st === 0 && sideOpen(b.x + b.w, wy, wz, txl)) air[i][0]++;
          st = stateAt(b.x - 1, wy, wz);
          const txl0 = top.get(columnKey(b.x, wz));
          if (st === 1) sol[i][1]++;
          else if (st === 0 && sideOpen(b.x - 1, wy, wz, txl0)) air[i][1]++;
        }
        for (let wx = b.x; wx < b.x + b.w; wx++) for (let wy = y0; wy < y1; wy++) {
          const wzl = b.z + b.l - 1, tzl = top.get(columnKey(wx, wzl));
          let st = stateAt(wx, wy, b.z + b.l);
          if (st === 1) sol[i][4]++;
          else if (st === 0 && sideOpen(wx, wy, b.z + b.l, tzl)) air[i][4]++;
          st = stateAt(wx, wy, b.z - 1);
          const tzl0 = top.get(columnKey(wx, b.z));
          if (st === 1) sol[i][5]++;
          else if (st === 0 && sideOpen(wx, wy, b.z - 1, tzl0)) air[i][5]++;
        }
      }
    }
    const DIRS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    const halfAxis = i => [nodeBox[i].w * 0.5, nodeH[i] * 0.5, nodeBox[i].l * 0.5];
    // Open components: any component with at least one free-surface face.
    const parent = new Int32Array(N);
    for (let i = 0; i < N; i++) parent[i] = i;
    const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    for (let f = 0; f < fa.length; f++) {
      const ra = find(fa[f]), rb = find(fb[f]);
      if (ra !== rb) parent[ra] = rb;
    }
    const compOpen = new Map();
    for (let i = 0; i < N; i++) {
      for (let d = 0; d < 6; d++) if (air[i][d]) { compOpen.set(find(i), 1); break; }
    }
    const open = new Uint8Array(N), openBox = new Set();
    for (let i = 0; i < N; i++) {
      if (compOpen.get(find(i))) { open[i] = 1; openBox.add(nodeBox[i].id); }
    }
    // Gravity on open components; closed components cannot flow (wall reaction).
    const G = [0, 0, 0], Bimp = [0, 0, 0];
    for (const id of openBox) {
      const box = this.boxes.get(id), m = this._mass(box);
      const v = motion.get(id) ?? ZERO;
      motion.set(id, {vx: v.vx, vy: v.vy - this.gravity * dt, vz: v.vz});
      G[1] -= m * this.gravity * dt;
    }
    for (const box of boxes) {
      if (openBox.has(box.id)) continue;
      const v = motion.get(box.id);
      if (!v || (!v.vx && !v.vy && !v.vz)) continue;
      const m = this._mass(box);
      Bimp[0] -= m * v.vx; Bimp[1] -= m * v.vy; Bimp[2] -= m * v.vz;
      motion.set(box.id, {vx: 0, vy: 0, vz: 0});
    }
    // Viscous pairwise momentum exchange across water-water contacts (conserves momentum).
    for (let f = 0; f < fa.length; f++) {
      const A = nodeBox[fa[f]], Bb = nodeBox[fb[f]];
      if (A.id === Bb.id) continue;
      const va = motion.get(A.id), vb = motion.get(Bb.id);
      if (!va || !vb) continue;
      const nx = fnx[f], ny = fny[f], nz = fnz[f];
      const du = (vb.vx - va.vx) * nx + (vb.vy - va.vy) * ny + (vb.vz - va.vz) * nz;
      if (du === 0) continue;
      const ma = this._mass(A), mb = this._mass(Bb);
      const J = WATER_VISCOSITY * (ma * mb / (ma + mb)) * du;
      va.vx += J / ma * nx; va.vy += J / ma * ny; va.vz += J / ma * nz;
      vb.vx -= J / mb * nx; vb.vy -= J / mb * ny; vb.vz -= J / mb * nz;
    }
    // System: diag p_i + sum_faces C (p_i - p_j) = -sum A u*.
    const diag = new Float64Array(N), rhs = new Float64Array(N), fU = new Float64Array(fa.length);
    for (let f = 0; f < fa.length; f++) {
      const a = fa[f], b = fb[f];
      const va = motion.get(nodeBox[a].id) ?? ZERO, vb = motion.get(nodeBox[b].id) ?? ZERO;
      const u = 0.5 * ((va.vx + vb.vx) * fnx[f] + (va.vy + vb.vy) * fny[f] + (va.vz + vb.vz) * fnz[f]) + fGrav[f];
      fU[f] = u;
      diag[a] += fC[f]; diag[b] += fC[f];
      rhs[a] -= fA[f] * u; rhs[b] += fA[f] * u;
    }
    for (let i = 0; i < N; i++) {
      const b = nodeBox[i], v = motion.get(b.id) ?? ZERO, half = halfAxis(i);
      for (let d = 0; d < 6; d++) {
        const cnt = air[i][d];
        if (!cnt) continue;
        const dir = DIRS[d];
        const dist = half[d < 2 ? 0 : d < 4 ? 1 : 2] * P;
        const A = cnt * H2, C = A * dt / (RHO * dist);
        diag[i] += C;
        rhs[i] -= A * (v.vx * dir[0] + v.vy * dir[1] + v.vz * dir[2]);
      }
    }
    // Jacobi preconditioned CG on open nodes; closed nodes hold p = 0.
    const p = new Float64Array(N);
    const list = [];
    for (let i = 0; i < N; i++) if (open[i]) list.push(i);
    const M = list.length;
    const pos = new Int32Array(N).fill(-1);
    for (let k = 0; k < M; k++) pos[list[k]] = k;
    const ofa = [], ofb = [], ofC = [];
    for (let f = 0; f < fa.length; f++) {
      if (pos[fa[f]] < 0) continue;
      ofa.push(pos[fa[f]]); ofb.push(pos[fb[f]]); ofC.push(fC[f]);
    }
    let iterations = 0, residual = 0;
    if (M > 0) {
      const r = new Float64Array(M), zv = new Float64Array(M), dv = new Float64Array(M), av = new Float64Array(M);
      let b2 = 0;
      for (let k = 0; k < M; k++) { r[k] = rhs[list[k]]; b2 += r[k] * r[k]; }
      const bnorm = Math.sqrt(b2);
      if (bnorm > 1e-18) {
        for (let k = 0; k < M; k++) { zv[k] = r[k] / diag[list[k]]; dv[k] = zv[k]; }
        let rz = 0;
        for (let k = 0; k < M; k++) rz += r[k] * zv[k];
        const tol = WATER_PRESSURE_TOLERANCE * bnorm;
        while (iterations < WATER_PRESSURE_MAX_ITERATIONS) {
          iterations++;
          for (let k = 0; k < M; k++) av[k] = diag[list[k]] * dv[k];
          for (let f = 0; f < ofa.length; f++) {
            const a = ofa[f], b = ofb[f], c = ofC[f];
            av[a] -= c * dv[b]; av[b] -= c * dv[a];
          }
          let dAv = 0;
          for (let k = 0; k < M; k++) dAv += dv[k] * av[k];
          if (!(dAv > 0)) break;
          const alpha = rz / dAv;
          let nr2 = 0;
          for (let k = 0; k < M; k++) {
            p[list[k]] += alpha * dv[k]; r[k] -= alpha * av[k]; nr2 += r[k] * r[k];
          }
          if (Math.sqrt(nr2) <= tol) break;
          for (let k = 0; k < M; k++) zv[k] = r[k] / diag[list[k]];
          let rz2 = 0;
          for (let k = 0; k < M; k++) rz2 += r[k] * zv[k];
          const beta = rz2 / rz; rz = rz2;
          for (let k = 0; k < M; k++) dv[k] = zv[k] + beta * dv[k];
        }
        let rn2 = 0;
        for (let k = 0; k < M; k++) rn2 += r[k] * r[k];
        residual = Math.sqrt(rn2) / bnorm;
      }
    }
    this.pressureInfo = {residual, iterations, nodes: N, faces: fa.length, open: M};
    // Projected face velocities: fU on water-water faces, uDir on free faces.
    // A box velocity is the mean of its projected face velocities along each
    // axis; solid faces contribute zero. Momentum transport and the pressure
    // solve then share one velocity field.
    for (let f = 0; f < fa.length; f++) {
      const a = fa[f], b = fb[f];
      fU[f] += fK[f] * (p[a] - p[b]);
    }
    const tent = new Map();
    for (const b of boxes) { const v = motion.get(b.id); if (v) tent.set(b.id, v); }
    const uDir = new Array(N);
    for (let i = 0; i < N; i++) {
      const b = nodeBox[i], v = tent.get(b.id) ?? ZERO, half = halfAxis(i);
      const ud = new Float64Array(6);
      for (let d = 0; d < 6; d++) {
        const dir = DIRS[d];
        const dist = half[d < 2 ? 0 : d < 4 ? 1 : 2] * P;
        ud[d] = v.vx * dir[0] + v.vy * dir[1] + v.vz * dir[2] + (dt / (RHO * dist)) * p[i];
      }
      uDir[i] = ud;
    }
    const vs = [new Float64Array(N), new Float64Array(N), new Float64Array(N)];
    const vc = [new Float64Array(N), new Float64Array(N), new Float64Array(N)];
    for (let f = 0; f < fa.length; f++) {
      const a = fa[f], b = fb[f];
      let axis = 0, val = fU[f] * fnx[f];
      if (fny[f] !== 0) { axis = 1; val = fU[f] * fny[f]; }
      else if (fnz[f] !== 0) { axis = 2; val = fU[f] * fnz[f]; }
      vs[axis][a] += val; vc[axis][a]++;
      vs[axis][b] += val; vc[axis][b]++;
    }
    for (let i = 0; i < N; i++) {
      const ud = uDir[i];
      for (let d = 0; d < 6; d++) {
        const dir = DIRS[d];
        const axis = dir[0] !== 0 ? 0 : dir[1] !== 0 ? 1 : 2;
        if (air[i][d]) { vs[axis][i] += ud[d] * dir[axis]; vc[axis][i]++; }
        else if (sol[i][d]) { vc[axis][i]++; }
      }
    }
    for (const b of boxes) {
      if (!openBox.has(b.id)) continue;
      const {first, n} = boxNodes.get(b.id);
      const m = this._mass(b), v = motion.get(b.id) ?? ZERO;
      let cxs = 0, cxc = 0, cys = 0, cyc = 0, czs = 0, czc = 0;
      let x0 = 0, x1 = 0, y0 = 0, y1 = 0, z0 = 0, z1 = 0;
      let axs = 0, ays = 0, azs = 0;
      for (let j = 0; j < n; j++) {
        const i = first + j, si = sol[i];
        cxs += vs[0][i]; cxc += vc[0][i]; cys += vs[1][i]; cyc += vc[1][i]; czs += vs[2][i]; czc += vc[2][i];
        if (si[0]) x1 = 1; if (si[1]) x0 = 1; if (si[2]) y1 = 1; if (si[3]) y0 = 1;
        if (si[4]) z1 = 1; if (si[5]) z0 = 1;
        axs += si[0] + si[1]; ays += si[2] + si[3]; azs += si[4] + si[5];
      }
      let vx = cxc ? cxs / cxc : 0, vy = cyc ? cys / cyc : 0, vz = czc ? czs / czc : 0;
      // No penetration into solid faces: a supported box cannot move into its wall.
      if (x1 && vx > 0) vx = 0; if (x0 && vx < 0) vx = 0;
      if (y1 && vy > 0) vy = 0; if (y0 && vy < 0) vy = 0;
      if (z1 && vz > 0) vz = 0; if (z0 && vz < 0) vz = 0;
      // Wall shear drag: solid faces damp the tangential velocity of the box.
      const cw = WATER_WALL_FRICTION * dt * H2 / m;
      if (cw > 0) {
        if (ays + azs) vx /= 1 + cw * (ays + azs);
        if (axs + azs) vy /= 1 + cw * (axs + azs);
        if (axs + ays) vz /= 1 + cw * (axs + ays);
      }
      if (Math.hypot(vx, vy, vz) < WATER_REST_SPEED) { vx = 0; vy = 0; vz = 0; }
      Bimp[0] += m * (vx - v.vx); Bimp[1] += m * (vy - v.vy); Bimp[2] += m * (vz - v.vz);
      motion.set(b.id, {vx, vy, vz});
    }
    this.ledger.gravity[0] += G[0]; this.ledger.gravity[1] += G[1]; this.ledger.gravity[2] += G[2];
    this.ledger.boundary[0] += Bimp[0]; this.ledger.boundary[1] += Bimp[1]; this.ledger.boundary[2] += Bimp[2];

    // W4: detached drops move ballistically after the velocity update and
    // before flux transport; the transport below skips their columns.
    let dropTransfers = 0, dropUnits = 0;
    if (drops.length) {
      const moved = this._stepDrops(dt, drops);
      dropTransfers = moved.transfers;
      dropUnits = moved.unitsMoved;
    }

    // Flux transport from the free-surface velocities. Residuals are per column.
    const nodeOf = (box, wy) => boxNodes.get(box.id).first + Math.floor((wy - box.y) / LAYER);
    const cell = (x, y, z) => ({x, y, z, w: 1, h: 1, l: 1});
    const sideKey = (k, d) => k * 4 + (d === 0 ? 0 : d === 1 ? 1 : d === 4 ? 2 : 3);
    const prune = (map) => { for (const key of [...map.keys()]) if (!top.has(key)) map.delete(key); };
    prune(this.fall); prune(this.riseRes); prune(this.recedeRes);
    for (const key of [...this.sideRes.keys()]) {
      const k = Math.floor(key / 4);
      if (!top.has(k) || dropCols.has(k)) this.sideRes.delete(key);
    }
    let transfers = dropTransfers, unitsMoved = dropUnits, maxFlux = 0;
    const MAX_RESIDUAL = 4;
    const inserted = [];
    const removes = [], inserts = [];
    for (const [k, topY] of top) {
      if (dropCols.has(k)) continue;
      // Decode the column from its key: k = (wx + 2^24) * 2^25 + (wz + 2^24).
      const wx = Math.floor(k / 33554432) - 16777216, wz = (k % 33554432) - 16777216;
      const botY = bot.get(k);
      const bT = topBox.get(k);
      const iT = nodeOf(bT, topY);
      const udT = uDir[iT];
      // The lowest box in the column with air below is the bottom of a floating
      // segment. A supported column has none (ground or water below every box).
      const list = colBoxes.get(k);
      let floatBox = null;
      if (list.length === 1) {
        if (stateAt(wx, list[0].y - 1, wz) === 0) floatBox = list[0];
      } else {
        list.sort((a, b) => a.y - b.y);
        for (const b of list) if (stateAt(wx, b.y - 1, wz) === 0) { floatBox = b; break; }
      }
      if (floatBox) {
        // A floating segment falls as one: remove its top cell, insert below its bottom.
        let segTop = floatBox.y + floatBox.h - 1;
        if (list.length > 1) {
          for (let j = list.indexOf(floatBox) + 1; j < list.length; j++) {
            if (list[j].y === segTop + 1) segTop = list[j].y + list[j].h - 1; else break;
          }
        }
        const udB = uDir[nodeOf(floatBox, floatBox.y)];
        if (Math.abs(udB[3]) > maxFlux) maxFlux = Math.abs(udB[3]);
        const rate = udB[3] * dt / P;
        let state = this.fall.get(k);
        if (!state) { state = {v: 0, r: 0}; this.fall.set(k, state); }
        if (rate > 0) state.r = Math.min(MAX_RESIDUAL + WATER_MAX_FALL_LAYERS, state.r + rate);
        let moved = 0, tY = segTop, bY = floatBox.y;
        const cap = Math.min(WATER_MAX_FALL_LAYERS, Math.floor(state.r));
        for (; moved < cap; moved++) {
          const id = this._commitTransfer(cell(wx, tY, wz), cell(wx, bY - 1, wz));
          if (id < 0) break;
          inserted.push(id); transfers++; unitsMoved++;
          state.r -= 1; tY--; bY--;
        }
        if (state.r <= 1e-9) state.r = 0;
      } else {
        this.fall.delete(k);
        if (stateAt(wx, topY + 1, wz) === 0) {
          const u = udT[2];
          if (Math.abs(u) > maxFlux) maxFlux = Math.abs(u);
          if (u > 0) {
            let res = Math.min(MAX_RESIDUAL, (this.riseRes.get(k) ?? 0) + u * dt / P);
            while (res >= 1) {
              res -= 1;
              inserts.push({cell: cell(wx, topY + 1, wz), map: this.riseRes, key: k});
            }
            if (res > 0) this.riseRes.set(k, res); else this.riseRes.delete(k);
          } else if (u < 0) {
            const res = Math.min(MAX_RESIDUAL, (this.recedeRes.get(k) ?? 0) + (-u) * dt / P);
            this.recedeRes.set(k, res);
          }
        }
        for (const d of [0, 1, 4, 5]) {
          const dir = DIRS[d];
          const nx = wx + dir[0], nz = wz + dir[2];
          if (stateAt(nx, topY, nz) !== 0) continue;
          if (!sideOpen(nx, topY, nz, topY)) continue;
          const u = udT[d];
          if (Math.abs(u) > maxFlux) maxFlux = Math.abs(u);
          const sk = sideKey(k, d);
          if (u > 0) {
            let res = Math.min(MAX_RESIDUAL, (this.sideRes.get(sk) ?? 0) + u * dt / P);
            while (res >= 1) {
              res -= 1;
              inserts.push({cell: cell(nx, topY, nz), map: this.sideRes, key: sk});
            }
            if (res > 0) this.sideRes.set(sk, res); else this.sideRes.delete(sk);
          } else if (u < 0) {
            this.recedeRes.set(k, Math.min(MAX_RESIDUAL, (this.recedeRes.get(k) ?? 0) + (-u) * dt / P));
          }
        }
        // Side air cells below the column top: gaps, tunnels and cavities.
        for (const b of list) {
          for (const d of [0, 1, 4, 5]) {
            const onFace = d === 0 ? wx === b.x + b.w - 1 : d === 1 ? wx === b.x : d === 4 ? wz === b.z + b.l - 1 : wz === b.z;
            if (!onFace) continue;
            const dir = DIRS[d];
            const nx = wx + dir[0], nz = wz + dir[2];
            for (let wy = b.y; wy < b.y + b.h; wy++) {
              if (wy === topY) continue;
              if (stateAt(nx, wy, nz) !== 0) continue;
              if (!sideOpen(nx, wy, nz, topY)) continue;
              const u = uDir[nodeOf(b, wy)][d];
              if (Math.abs(u) > maxFlux) maxFlux = Math.abs(u);
              if (u <= 0) continue;
              const sk = sideKey(k, d);
              let res = Math.min(MAX_RESIDUAL, (this.sideRes.get(sk) ?? 0) + u * dt / P);
              while (res >= 1) {
                res -= 1;
                inserts.push({cell: cell(nx, wy, nz), map: this.sideRes, key: sk});
              }
              if (res > 0) this.sideRes.set(sk, res); else this.sideRes.delete(sk);
            }
          }
        }
      }
      let rr = this.recedeRes.get(k) ?? 0;
      while (rr >= 1) {
        rr -= 1;
        removes.push({cell: cell(wx, topY, wz), map: this.recedeRes, key: k});
      }
      if (rr > 0) this.recedeRes.set(k, rr); else this.recedeRes.delete(k);
    }
    const order = (a, b) => a.cell.y - b.cell.y || a.cell.x - b.cell.x || a.cell.z - b.cell.z;
    removes.sort(order); inserts.sort(order);
    const pairs = Math.min(removes.length, inserts.length);
    for (let i = 0; i < pairs; i++) {
      const r = removes[i], s = inserts[i];
      if (r.cell.x === s.cell.x && r.cell.y === s.cell.y && r.cell.z === s.cell.z) {
        r.map.set(r.key, (r.map.get(r.key) ?? 0) + 1);
        s.map.set(s.key, (s.map.get(s.key) ?? 0) + 1);
        continue;
      }
      const id = this._commitTransfer(r.cell, s.cell);
      if (id >= 0) { inserted.push(id); transfers++; unitsMoved++; }
      else {
        r.map.set(r.key, (r.map.get(r.key) ?? 0) + 1);
        s.map.set(s.key, (s.map.get(s.key) ?? 0) + 1);
      }
    }
    for (let i = pairs; i < removes.length; i++) {
      const r = removes[i];
      r.map.set(r.key, (r.map.get(r.key) ?? 0) + 1);
    }
    for (let i = pairs; i < inserts.length; i++) {
      const s = inserts[i];
      s.map.set(s.key, (s.map.get(s.key) ?? 0) + 1);
    }
    for (const id of inserted) if (this.boxes.has(id)) this.mergeNeighbors(id);
    // W4: slow connected water relaxes rough surfaces (13-direction energy)
    // only after two idle substeps: no transfer, no fast box, no requested
    // flux. Cohesion then never fights a wave, a fall or a flow in progress.
    const speeds = this.speedStats();
    const idleNow = transfers === 0 && speeds.max < WATER_COHESION_SPEED;
    this.idle = idleNow ? this.idle + 1 : 0;
    if (idleNow && this.idle >= WATER_SLEEP_STEPS) {
      const cohesive = this._cohesionPass();
      transfers += cohesive.moves;
      unitsMoved += cohesive.unitsMoved;
    }

    if (transfers === 0 && speeds.max === 0 && maxFlux < WATER_REST_SPEED) this.quiet++;
    else this.quiet = 0;
    if (this.quiet >= WATER_SLEEP_STEPS) this.asleep = true;
    return {transfers, unitsMoved, solved: M > 0, iterations, residual, maxSpeed: speeds.max, meanSpeed: speeds.mean};
  }

  /** True when any face of `box` touches a solid boxel. */
  _touchesSolid(box) {
    const {x, y, z, w, h, l} = box, world = this.world;
    for (let wz = z; wz < z + l; wz++) for (let wx = x; wx < x + w; wx++) {
      if (world.colorAt(wx, y - 1, wz) !== 0 || world.colorAt(wx, y + h, wz) !== 0) return true;
    }
    for (let wy = y; wy < y + h; wy++) {
      for (let wz = z; wz < z + l; wz++) {
        if (world.colorAt(x - 1, wy, wz) !== 0 || world.colorAt(x + w, wy, wz) !== 0) return true;
      }
      for (let wx = x; wx < x + w; wx++) {
        if (world.colorAt(wx, wy, z - 1) !== 0 || world.colorAt(wx, wy, z + l) !== 0) return true;
      }
    }
    return false;
  }

  /** True when any anchored sea box overlaps `box`. */
  _seaOverlap(box) {
    if (this.sea.size === 0) return false;
    const C = SEA_CELL_BOXELS;
    const cx0 = Math.floor(box.x / C), cx1 = Math.floor((box.x + box.w - 1) / C);
    const cz0 = Math.floor(box.z / C), cz1 = Math.floor((box.z + box.l - 1) / C);
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
      const list = this.seaCells.get(this._seaXZKey(cx, cz));
      if (!list) continue;
      for (const s of list) if (boxesIntersect(box, s)) return true;
    }
    return false;
  }

  /**
   * Detached drops: connected components of boxes joined by shared faces with
   * at most `WATER_DROP_MAX_UNITS` Plancks and no solid contact, sorted by
   * their smallest box id.
   */
  _findDrops() {
    const small = new Map();
    for (const b of this.boxes.values()) {
      if (b.w * b.h * b.l <= WATER_DROP_MAX_UNITS) small.set(b.id, b);
    }
    if (small.size === 0) return [];
    const parent = new Map();
    for (const id of small.keys()) parent.set(id, id);
    const find = id => {
      let r = id;
      while (parent.get(r) !== r) r = parent.get(r);
      while (parent.get(id) !== r) { const n = parent.get(id); parent.set(id, r); id = n; }
      return r;
    };
    const linkedBig = new Set();
    for (const b of small.values()) {
      for (const id of this._idsNear(b)) {
        if (id === b.id) continue;
        const other = this.boxes.get(id);
        if (!other || !boxesTouch(b, other)) continue;
        if (!small.has(id)) { linkedBig.add(b.id); continue; }
        const ra = find(b.id), rb = find(id);
        if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
      }
    }
    const groups = new Map();
    for (const b of small.values()) {
      const root = find(b.id);
      let g = groups.get(root);
      if (!g) { g = []; groups.set(root, g); }
      g.push(b);
    }
    const out = [];
    for (const root of [...groups.keys()].sort((a, b) => a - b)) {
      const list = groups.get(root).sort((a, b) => a.id - b.id);
      let units = 0, linked = false;
      for (const b of list) {
        units += b.w * b.h * b.l;
        if (linkedBig.has(b.id)) linked = true;
      }
      if (linked || units > WATER_DROP_MAX_UNITS) continue;
      if (list.some(b => this._touchesSolid(b))) continue;
      out.push({root, ids: list.map(b => b.id), boxes: list, units});
    }
    return out;
  }

  /** True when every box of `geo` shifted by `step` is clear of solids, sea and other water. */
  _dropShiftFree(geo, step, own) {
    for (const g of geo) {
      const s = {x: g.x + step[0], y: g.y + step[1], z: g.z + step[2], w: g.w, h: g.h, l: g.l};
      if (this._firstSolid(s) || this._seaOverlap(s)) return false;
      for (const id of this._idsInCells(s)) {
        if (own.has(id)) continue;
        const b = this.boxes.get(id);
        if (b && boxesIntersect(s, b)) return false;
      }
    }
    return true;
  }

  /** Water box ids blocking the next one-Planck step of `geo`, shifted by `step`. */
  _dropBlockers(geo, step, own) {
    const water = new Set();
    for (const g of geo) {
      const s = {x: g.x + step[0], y: g.y + step[1], z: g.z + step[2], w: g.w, h: g.h, l: g.l};
      for (const id of this._idsInCells(s)) {
        if (own.has(id)) continue;
        const b = this.boxes.get(id);
        if (b && boxesIntersect(s, b)) water.add(id);
      }
    }
    return water;
  }

  /**
   * W4: move every detached drop along its linear velocity with a sub-Planck
   * residual per axis, one Planck at a time on Y, then X, then Z. A blocked
   * step is a collision: water shares the combined momentum inelastically and
   * a fast water impact throws splash boxes; a solid or sea hit stops the
   * drop along that axis and records the reaction in the boundary ledger.
   * Returns `{transfers, unitsMoved}` of translations and splash boxes.
   */
  _stepDrops(dt, drops) {
    const P = PLANCK_METRES, MAX = WATER_MAX_FALL_LAYERS, ZERO = BoxelWater._zeroMotion();
    const unitMass = WATER_DENSITY * P * P * P;
    const cell = (x, y, z) => ({x, y, z, w: 1, h: 1, l: 1});
    const axisKey = ['vx', 'vy', 'vz'];
    const owner = new Map();
    for (let i = 0; i < drops.length; i++) for (const id of drops[i].ids) owner.set(id, i);
    const skip = new Set();
    let transfers = 0, unitsMoved = 0;
    for (let di = 0; di < drops.length; di++) {
      if (skip.has(di)) continue;
      const drop = drops[di];
      if (!drop.ids.every(id => this.boxes.has(id))) continue;
      const boxes = drop.ids.map(id => this.boxes.get(id));
      const geo = boxes.map(b => ({x: b.x, y: b.y, z: b.z, w: b.w, h: b.h, l: b.l}));
      let M = 0, px = 0, py = 0, pz = 0;
      for (const b of boxes) {
        const m = this._mass(b), v = this.motion.get(b.id) ?? ZERO;
        M += m; px += m * v.vx; py += m * v.vy; pz += m * v.vz;
      }
      if (!(M > 0)) continue;
      const V = {vx: px / M, vy: py / M, vz: pz / M};
      let res = null;
      for (const id of drop.ids) if (this.dropRes.has(id)) { res = this.dropRes.get(id); break; }
      for (const id of drop.ids) this.dropRes.delete(id);
      // A slow drop compacts first (one cell exchange per substep).
      if (Math.hypot(V.vx, V.vy, V.vz) < WATER_DROP_COHESION_SPEED && drop.units > 1) {
        if (this._compactDrop(drop)) { transfers++; unitsMoved++; continue; }
      }
      const rem = [(res?.x ?? 0) + V.vx * dt / P, (res?.y ?? 0) + V.vy * dt / P, (res?.z ?? 0) + V.vz * dt / P];
      const speedBefore = {vx: V.vx, vy: V.vy, vz: V.vz};
      const own = new Set(drop.ids);
      const shift = [0, 0, 0];
      const hits = [];
      for (const axis of [1, 0, 2]) {
        // The 1e-9 Planck nudge absorbs floating-point sums that land a hair
        // below an integer (0.9999999999 must move 1 Planck, not 0).
        let n = Math.trunc(rem[axis] + Math.sign(rem[axis]) * 1e-9);
        n = Math.max(-MAX, Math.min(MAX, n));
        if (!n) continue;
        const dir = n > 0 ? 1 : -1;
        const step = [0, 0, 0];
        step[axis] = dir;
        let done = 0;
        while (done !== n && this._dropShiftFree(geo, step, own)) {
          for (const g of geo) {
            if (axis === 0) g.x += dir; else if (axis === 1) g.y += dir; else g.z += dir;
          }
          shift[axis] += dir; done += dir;
        }
        rem[axis] -= done;
        if (done !== n) {
          const sea = geo.some(g => this._seaOverlap({
            x: g.x + step[0], y: g.y + step[1], z: g.z + step[2], w: g.w, h: g.h, l: g.l
          }));
          hits.push({axis, dir, water: this._dropBlockers(geo, step, own), sea});
        }
      }
      // 1. Commit the translation; the moved boxes start with velocity V.
      let ids = drop.ids;
      if (shift[0] || shift[1] || shift[2]) {
        for (const id of drop.ids) this._remove(id);
        ids = geo.map(g => this._insert(g, V));
        this.revision++;
        transfers++;
        unitsMoved += drop.units;
      } else {
        for (const id of ids) this.motion.set(id, {...V});
      }
      // 2. A drop that hits the anchored sea joins it: its boxes leave the
      // store and the sea takes its momentum (boundary impulse).
      if (hits.some(h => !h.water.size && h.sea)) {
        for (const id of ids) this._remove(id);
        for (let k = 0; k < 3; k++) this.ledger.boundary[k] -= M * V[axisKey[k]];
        for (const id of drop.ids) this.dropRes.delete(id);
        this.revision++;
        continue;
      }
      // 3. Solid hits stop that velocity component; the reaction is a boundary impulse.
      for (const h of hits) {
        if (h.water.size) continue;
        const key = axisKey[h.axis];
        const imp = -M * V[key];
        if (imp !== 0) this.ledger.boundary[h.axis] += imp;
        V[key] = 0;
        rem[h.axis] = 0;
      }
      // 3. Water impacts: inelastic momentum share, splash on a strong hit, rejoin.
      let joined = false;
      for (const h of hits) {
        if (!h.water.size) continue;
        const hitIds = [...h.water].sort((a, b) => a - b).filter(id => this.boxes.has(id) && !own.has(id));
        if (hitIds.length === 0) continue;
        joined = true;
        for (const id of hitIds) { const o = owner.get(id); if (o !== undefined && o !== di) skip.add(o); }
        let Mtot = M, P0 = [M * V.vx, M * V.vy, M * V.vz];
        const hitBoxes = hitIds.map(id => this.boxes.get(id));
        for (const b of hitBoxes) {
          const m = this._mass(b), v = this.motion.get(b.id) ?? ZERO;
          Mtot += m; P0[0] += m * v.vx; P0[1] += m * v.vy; P0[2] += m * v.vz;
        }
        const key = axisKey[h.axis];
        const strong = Math.abs(speedBefore[key]) >= WATER_SPLASH_SPEED;
        const vs = {...speedBefore};
        if (strong) vs[key] = -speedBefore[key] * WATER_SPLASH_RESTITUTION;
        // A strong impact throws surface cells nearest the drop footprint into the air.
        const splash = [];
        if (strong && WATER_SPLASH_CELLS > 0) {
          let fx = 0, fz = 0;
          for (const g of geo) { fx += g.x + g.w * 0.5; fz += g.z + g.l * 0.5; }
          fx /= geo.length; fz /= geo.length;
          const cand = [];
          for (const b of hitBoxes) {
            const top = b.y + b.h - 1;
            for (let wz = b.z; wz < b.z + b.l; wz++) for (let wx = b.x; wx < b.x + b.w; wx++) {
              const dx = wx + 0.5 - fx, dz = wz + 0.5 - fz;
              cand.push({r: [wx, top, wz], d2: dx * dx + dz * dz});
            }
          }
          cand.sort((a, b) => a.d2 - b.d2 || a.r[0] - b.r[0] || a.r[2] - b.r[2]);
          for (const c of cand) {
            if (splash.length >= WATER_SPLASH_CELLS) break;
            const rx = c.r[0], ry = c.r[1], rz = c.r[2];
            for (let up = 2; up <= 8; up++) {
              const ix = rx, iy = ry + up, iz = rz;
              const unit = cell(ix, iy, iz);
              if (this._firstSolid(unit) || this._seaOverlap(unit) || this.waterAt(ix, iy, iz)) continue;
              let clear = true;
              for (const [dx, dy, dz] of NEIGHBOR_6)
                if (this.waterAt(ix + dx, iy + dy, iz + dz)) { clear = false; break; }
              if (!clear) continue;
              if (splash.some(s => s.ix === ix && s.iy === iy && s.iz === iz)) continue;
              splash.push({rx, ry, rz, ix, iy, iz});
              break;
            }
          }
        }
        // Share the combined momentum inelastically; a splash cell then takes
        // its rebound speed and that momentum jump goes to `ledger.external`.
        const Vc = {vx: P0[0] / Mtot, vy: P0[1] / Mtot, vz: P0[2] / Mtot};
        for (const id of ids) this.motion.set(id, {...Vc});
        for (const id of hitIds) this.motion.set(id, {...Vc});
        V.vx = Vc.vx; V.vy = Vc.vy; V.vz = Vc.vz;
        for (const id of [...ids, ...hitIds]) if (this.boxes.has(id)) this.mergeNeighbors(id);
        for (const s of splash) {
          const sid = this._commitTransfer(cell(s.rx, s.ry, s.rz), cell(s.ix, s.iy, s.iz));
          if (sid < 0) continue;
          const old = this.motion.get(sid) ?? ZERO;
          this.motion.set(sid, {vx: vs.vx, vy: vs.vy, vz: vs.vz});
          this.ledger.external[0] += unitMass * (vs.vx - old.vx);
          this.ledger.external[1] += unitMass * (vs.vy - old.vy);
          this.ledger.external[2] += unitMass * (vs.vz - old.vz);
          transfers++;
          unitsMoved++;
        }
        rem[h.axis] = 0;
        rem[0] = 0; rem[1] = 0; rem[2] = 0;
        break;
      }
      // 4. Residuals, and the downward residual view used by fallResidualAt.
      if (!joined) {
        for (const id of ids) this.motion.set(id, {...V});
        this.dropRes.set(Math.min(...ids), {x: rem[0], y: rem[1], z: rem[2]});
        for (const b of ids.map(id => this.boxes.get(id))) {
          for (let wz = b.z; wz < b.z + b.l; wz++) for (let wx = b.x; wx < b.x + b.w; wx++) {
            const k = columnKey(wx, wz);
            if (V.vy < 0 || rem[1] < 0) this.fall.set(k, {v: Math.max(0, -V.vy), r: Math.max(0, -rem[1])});
            else this.fall.delete(k);
          }
        }
      } else {
        for (const id of drop.ids) this.dropRes.delete(id);
      }
    }
    return {transfers, unitsMoved};
  }

  /** True when the cells of `set` except `r` are one face-connected group. */
  _connectedWithout(set, cells, r) {
    if (cells.length <= 1) return true;
    const rk = r[0] + ',' + r[1] + ',' + r[2];
    let start = null;
    for (const c of cells) if (c[0] + ',' + c[1] + ',' + c[2] !== rk) { start = c; break; }
    const seen = new Set([start[0] + ',' + start[1] + ',' + start[2]]);
    const queue = [start];
    for (let head = 0; head < queue.length; head++) {
      const x = queue[head][0], y = queue[head][1], z = queue[head][2];
      for (const [dx, dy, dz] of NEIGHBOR_6) {
        const nx = x + dx, ny = y + dy, nz = z + dz;
        const k = nx + ',' + ny + ',' + nz;
        if (k === rk || seen.has(k) || !set.has(k)) continue;
        seen.add(k); queue.push([nx, ny, nz]);
      }
    }
    return seen.size === cells.length - 1;
  }

  /**
   * W4: one compactness exchange for a slow detached drop. Minimizes
   * C = T - |S|^2 / N over cell-center coordinates: remove one boundary cell
   * and insert it into a face-adjacent air cell when C strictly drops and the
   * rest stays connected. Returns true when a unit transfer committed.
   */
  _compactDrop(comp) {
    const key = (x, y, z) => x + ',' + y + ',' + z;
    const cells = [], set = new Set();
    for (const b of comp.boxes)
      for (let wz = b.z; wz < b.z + b.l; wz++) for (let wy = b.y; wy < b.y + b.h; wy++) for (let wx = b.x; wx < b.x + b.w; wx++) {
        cells.push([wx, wy, wz]); set.add(key(wx, wy, wz));
      }
    cells.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    const N = cells.length;
    if (N < 2) return false;
    let Sx = 0, Sy = 0, Sz = 0, T = 0;
    for (const [x, y, z] of cells) { Sx += x; Sy += y; Sz += z; T += x * x + y * y + z * z; }
    const C0 = T - (Sx * Sx + Sy * Sy + Sz * Sz) / N;
    const freeAir = (x, y, z) => !set.has(key(x, y, z)) && this.world.colorAt(x, y, z) === 0 &&
      !this._seaOverlap({x, y, z, w: 1, h: 1, l: 1});
    const removes = [];
    const inserts = new Map();
    for (const [x, y, z] of cells) {
      let faceAir = false;
      for (const [dx, dy, dz] of NEIGHBOR_6) {
        const nx = x + dx, ny = y + dy, nz = z + dz;
        if (set.has(key(nx, ny, nz))) continue;
        faceAir = true;
        if (freeAir(nx, ny, nz)) inserts.set(key(nx, ny, nz), [nx, ny, nz]);
      }
      if (faceAir) removes.push([x, y, z]);
    }
    if (removes.length === 0 || inserts.size === 0) return false;
    const insList = [...inserts.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    let best = null;
    for (const r of removes) {
      const rx = r[0], ry = r[1], rz = r[2];
      for (const i of insList) {
        let touch = false;
        for (const [dx, dy, dz] of NEIGHBOR_6) {
          const nx = i[0] + dx, ny = i[1] + dy, nz = i[2] + dz;
          if (nx === rx && ny === ry && nz === rz) continue;
          if (set.has(key(nx, ny, nz))) { touch = true; break; }
        }
        if (!touch) continue;
        const ix = i[0], iy = i[1], iz = i[2];
        const nsx = Sx - rx + ix, nsy = Sy - ry + iy, nsz = Sz - rz + iz;
        const nt = T - (rx * rx + ry * ry + rz * rz) + (ix * ix + iy * iy + iz * iz);
        const delta = nt - (nsx * nsx + nsy * nsy + nsz * nsz) / N - C0;
        if (!(delta < -1e-9)) continue;
        if (!best || delta < best.delta - 1e-12) best = {r, i, delta};
      }
    }
    if (!best) return false;
    if (!this._connectedWithout(set, cells, best.r)) return false;
    const id = this._commitTransfer(
      {x: best.r[0], y: best.r[1], z: best.r[2], w: 1, h: 1, l: 1},
      {x: best.i[0], y: best.i[1], z: best.i[2], w: 1, h: 1, l: 1});
    if (id < 0) return false;
    this.mergeNeighbors(id);
    return true;
  }

  /**
   * W4: local 13-direction surface energy relaxation (26 neighbor offsets,
   * the two signs of the 13 undirected axial, face-diagonal and body-diagonal
   * directions) for slow connected water. Detached drops use compactness
   * instead. Each slow component of at most `WATER_COHESION_MAX_UNITS`
   * Plancks scores equal-volume exchanges of a boundary cell for a nearby air
   * cell; a move commits only when the water-air energy drops by at least
   * `WATER_COHESION_GAIN` and the remaining body stays connected. Returns
   * `{moves, unitsMoved}`.
   */
  _cohesionPass() {
    if (this.boxes.size === 0) return {moves: 0, unitsMoved: 0};
    const boxes = [...this.boxes.values()].sort((a, b) => a.id - b.id);
    const parent = new Map();
    for (const b of boxes) parent.set(b.id, b.id);
    const find = id => {
      let r = id;
      while (parent.get(r) !== r) r = parent.get(r);
      while (parent.get(id) !== r) { const n = parent.get(id); parent.set(id, r); id = n; }
      return r;
    };
    for (const b of boxes) {
      for (const id of this._idsNear(b)) {
        if (id <= b.id) continue;
        const o = this.boxes.get(id);
        if (!o || !boxesTouch(b, o)) continue;
        const ra = find(b.id), rb = find(id);
        if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
      }
    }
    const groups = new Map();
    for (const b of boxes) {
      const root = find(b.id);
      let g = groups.get(root);
      if (!g) { g = []; groups.set(root, g); }
      g.push(b);
    }
    const ZERO = BoxelWater._zeroMotion();
    let moves = 0, unitsMoved = 0;
    const MAX_MOVES = 4;
    for (const root of [...groups.keys()].sort((a, b) => a - b)) {
      if (moves >= MAX_MOVES) break;
      const list = groups.get(root).sort((a, b) => a.id - b.id);
      let units = 0, speedSum = 0, speedN = 0;
      for (const b of list) {
        units += b.w * b.h * b.l;
        const v = this.motion.get(b.id) ?? ZERO;
        speedSum += Math.hypot(v.vx, v.vy, v.vz); speedN++;
      }
      if (units < 2 || units > WATER_COHESION_MAX_UNITS) continue;
      if (speedSum / speedN >= WATER_COHESION_SPEED) continue;
      // A small solid-free body is a detached drop: compactness handles it.
      if (units <= WATER_DROP_MAX_UNITS && !list.some(b => this._touchesSolid(b))) continue;
      // Do not scoop from or into the anchored sea.
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (const b of list) {
        x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); z0 = Math.min(z0, b.z);
        x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h); z1 = Math.max(z1, b.z + b.l);
      }
      if (this._seaOverlap({x: x0, y: y0, z: z0, w: x1 - x0, h: y1 - y0, l: z1 - z0})) continue;
      if (this._cohesionMove(list)) { moves++; unitsMoved++; }
    }
    return {moves, unitsMoved};
  }

  /** One energy-lowering surface exchange for the connected body `list`. */
  _cohesionMove(list) {
    const key = (x, y, z) => x + ',' + y + ',' + z;
    const cells = [], set = new Set();
    for (const b of list)
      for (let wz = b.z; wz < b.z + b.l; wz++) for (let wy = b.y; wy < b.y + b.h; wy++) for (let wx = b.x; wx < b.x + b.w; wx++) {
        cells.push([wx, wy, wz]); set.add(key(wx, wy, wz));
      }
    cells.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    const world = this.world;
    const topCache = new Map();
    const topAt = (wx, wz) => {
      const k = columnKey(wx, wz);
      let v = topCache.get(k);
      if (v === undefined) { v = world.columnTop(wx, wz); topCache.set(k, v); }
      return v;
    };
    // 2 = water of this body, 1 = solid, 0 = air.
    const state = (x, y, z) => {
      if (set.has(key(x, y, z))) return 2;
      if (y > topAt(x, z)) return 0;
      return world.colorAt(x, y, z) !== 0 ? 1 : 0;
    };
    const rems = [];
    for (const c of cells) {
      let delta = 0, faceAir = false;
      for (const [dx, dy, dz] of NEIGHBOR_26) {
        const st = state(c[0] + dx, c[1] + dy, c[2] + dz);
        if (st === 2) delta += 1;
        else if (st === 0) {
          delta -= 1;
          if (dx * dx + dy * dy + dz * dz === 1) faceAir = true;
        }
      }
      if (faceAir && delta < 0) rems.push({c, delta});
    }
    if (rems.length === 0) return false;
    rems.sort((a, b) => a.delta - b.delta || a.c[0] - b.c[0] || a.c[1] - b.c[1] || a.c[2] - b.c[2]);
    let best = null;
    for (const rem of rems.slice(0, 8)) {
      const r = rem.c;
      // Gravity competes with cohesion: never raise water; insert only on a
      // support (solid or water below) so the surface relaxes sideways/down.
      for (let dz = -2; dz <= 2; dz++) for (let dy = -2; dy <= 0; dy++) for (let dx = -2; dx <= 2; dx++) {
        if (!dx && !dy && !dz) continue;
        const ix = r[0] + dx, iy = r[1] + dy, iz = r[2] + dz;
        if (state(ix, iy, iz) !== 0) continue;
        if (state(ix, iy - 1, iz) === 0) continue;
        let touch = false;
        for (const [ax, ay, az] of NEIGHBOR_6) {
          const nx = ix + ax, ny = iy + ay, nz = iz + az;
          if (nx === r[0] && ny === r[1] && nz === r[2]) continue;
          if (set.has(key(nx, ny, nz))) { touch = true; break; }
        }
        if (!touch) continue;
        let add = 0;
        for (const [ax, ay, az] of NEIGHBOR_26) {
          const nx = ix + ax, ny = iy + ay, nz = iz + az;
          if (nx === r[0] && ny === r[1] && nz === r[2]) { add += 1; continue; }
          const st = state(nx, ny, nz);
          if (st === 2) add -= 1;
          else if (st === 0) add += 1;
        }
        const total = rem.delta + add;
        if (total > -WATER_COHESION_GAIN) continue;
        if (!best || total < best.total - 1e-12 ||
            (Math.abs(total - best.total) <= 1e-12 &&
              (ix < best.i[0] || (ix === best.i[0] && (iy < best.i[1] || (iy === best.i[1] && iz < best.i[2])))))) {
          best = {r, i: [ix, iy, iz], total};
        }
      }
    }
    if (!best) return false;
    if (this.waterAt(best.i[0], best.i[1], best.i[2])) return false;
    if (this._firstSolid({x: best.i[0], y: best.i[1], z: best.i[2], w: 1, h: 1, l: 1})) return false;
    if (!this._connectedWithout(set, cells, best.r)) return false;
    const id = this._commitTransfer(
      {x: best.r[0], y: best.r[1], z: best.r[2], w: 1, h: 1, l: 1},
      {x: best.i[0], y: best.i[1], z: best.i[2], w: 1, h: 1, l: 1});
    if (id < 0) return false;
    this.mergeNeighbors(id);
    return true;
  }

  /** Boxel row of the sea surface (the first row above sea level). */
  _seaLevelBoxels() {
    const floor = this.world.floorMetres ?? 0;
    return Math.max(0, Math.round((SEA_LEVEL_METRES - floor) / this.world.planck));
  }

  /**
   * Cached classification of one sea grid cell (cx, cz) of `SEA_CELL_BOXELS`
   * boxels: a coarse water box from the world floor row 0 up to the sea
   * surface when the terrain reaches sea level inside the cell, else null.
   * A 9 x 9 sample grid of the field curve decides; a cell whose samples are
   * near sea level is kept (a sea box over land is masked by the terrain in
   * front of it).
   */
  _seaCell(cx, cz) {
    const key = cx + ',' + cz;
    if (this.seaCellCache.has(key)) return this.seaCellCache.get(key);
    const seaBoxels = this._seaLevelBoxels();
    let box = null;
    if (seaBoxels > 0) {
      const C = SEA_CELL_BOXELS, P = this.world.planck, field = this.world.field;
      const x0 = cx * C, z0 = cz * C;
      let lowest = Infinity;
      for (let j = 0; j < 9; j++) for (let i = 0; i < 9; i++) {
        const wx = x0 + (i + 0.5) * C / 9, wz = z0 + (j + 0.5) * C / 9;
        const h = field.curve.heightMetres((wx + 0.5) * P, (wz + 0.5) * P);
        if (h < lowest) lowest = h;
      }
      if (lowest < SEA_LEVEL_METRES + 0.6) box = {x: x0, y: 0, z: z0, w: C, h: seaBoxels, l: C};
    }
    this.seaCellCache.set(key, box);
    return box;
  }

  /**
   * Rebuild the anchored sea boxes around `pose` (metres) after the camera
   * has moved `SEA_REBUILD_METRES` since the last rebuild. The boxes cover
   * the sea grid cells whose nearest point lies within
   * `SEA_BUILD_METRES + SEA_REBUILD_METRES` of the camera and whose terrain
   * reaches sea level. They are drawn with the dynamic water boxes and are
   * not part of the simulated store. Returns true when the set was rebuilt.
   */
  rebuildSea(pose) {
    if (!pose || !Number.isFinite(pose.x) || !Number.isFinite(pose.y) || !Number.isFinite(pose.z))
      throw new TypeError('rebuildSea needs a finite camera position');
    if (this.seaAnchor && Math.hypot(pose.x - this.seaAnchor.x, pose.z - this.seaAnchor.z) < SEA_REBUILD_METRES)
      return false;
    this.seaAnchor = {x: pose.x, z: pose.z};
    const P = this.world.planck, C = SEA_CELL_BOXELS, S = C * P;
    const R = SEA_BUILD_METRES + SEA_REBUILD_METRES;
    const nx0 = Math.floor((pose.x - R) / S), nx1 = Math.floor((pose.x + R) / S);
    const nz0 = Math.floor((pose.z - R) / S), nz1 = Math.floor((pose.z + R) / S);
    const boxes = [];
    for (let cz = nz0; cz <= nz1; cz++) for (let cx = nx0; cx <= nx1; cx++) {
      const dx = Math.max(cx * S - pose.x, 0, pose.x - (cx + 1) * S);
      const dz = Math.max(cz * S - pose.z, 0, pose.z - (cz + 1) * S);
      if (dx * dx + dz * dz > R * R) continue;
      const geo = this._seaCell(cx, cz);
      if (geo) boxes.push(geo);
    }
    this.seaGeos = boxes;
    this._applySea();
    return true;
  }

  /** XZ key of the sea cell (cx, cz); sea boxes never cross a sea cell border. */
  _seaXZKey(cx, cz) {
    return (cx + 32768) * 65536 + (cz + 32768);
  }

  /** Build the anchored sea map from `seaGeos`, cut by the ocean patch prism when active. */
  _applySea() {
    const C = SEA_CELL_BOXELS, carve = this.ocean;
    this.sea.clear();
    this.seaCells.clear();
    for (const geo of this.seaGeos) {
      const parts = carve && boxesIntersect(geo, carve) ? cutBoxes(geo, carve) : [geo];
      for (const p of parts) {
        const id = this.nextSeaId++;
        const box = Object.freeze({id, x: p.x, y: p.y, z: p.z, w: p.w, h: p.h, l: p.l, sea: true});
        this.sea.set(id, box);
        const key = this._seaXZKey(Math.floor(p.x / C), Math.floor(p.z / C));
        let list = this.seaCells.get(key);
        if (!list) { list = []; this.seaCells.set(key, list); }
        list.push(box);
      }
    }
  }

  /** Boxel row `wy` elevation in metres. */
  _boxelMetres(wy) {
    return wy * this.world.planck + (this.world.floorMetres ?? 0);
  }

  /** True when every column of the prism is above terrain and every sea cell it touches is built. */
  _oceanCellOk(x, y, z, w, h, l) {
    const C = SEA_CELL_BOXELS;
    const cx0 = Math.floor(x / C), cx1 = Math.floor((x + w - 1) / C);
    const cz0 = Math.floor(z / C), cz1 = Math.floor((z + l - 1) / C);
    const need = (cx1 - cx0 + 1) * (cz1 - cz0 + 1);
    let have = 0;
    for (const geo of this.seaGeos) {
      const gx = Math.floor(geo.x / C), gz = Math.floor(geo.z / C);
      if (gx >= cx0 && gx <= cx1 && gz >= cz0 && gz <= cz1) have++;
    }
    if (have !== need) return false;
    for (let wz = z; wz < z + l; wz++) for (let wx = x; wx < x + w; wx++)
      if (this.world.columnTop(wx, wz) >= y) return false;
    return true;
  }

  /** Release the dynamic water of the current ocean patch: its slab, crests and drops. */
  _clearOceanWater() {
    const oc = this.ocean;
    if (!oc) return;
    const C = SEA_PATCH_CLEAR_BOXELS, U = SEA_PATCH_CLEAR_UP;
    const x0 = oc.x - C, x1 = oc.x + oc.w + C, z0 = oc.z - C, z1 = oc.z + oc.l + C;
    let removed = 0, px = 0, py = 0, pz = 0;
    for (const box of [...this.boxes.values()]) {
      if (box.y < oc.y || box.y >= oc.seaRow + U) continue;
      if (box.x < x0 || box.x + box.w > x1 || box.z < z0 || box.z + box.l > z1) continue;
      const v = this.motion.get(box.id), m = this._mass(box);
      if (v) { px += m * v.vx; py += m * v.vy; pz += m * v.vz; }
      this._remove(box.id);
      removed++;
    }
    if (removed) {
      this.ledger.boundary[0] -= px; this.ledger.boundary[1] -= py; this.ledger.boundary[2] -= pz;
      this.revision++;
    }
  }

  /**
   * Flatten a disturbed ocean patch back to its clean slab (one box at the
   * patch prism). Returns false when the water already is that slab.
   */
  _reformOcean() {
    const oc = this.ocean;
    if (!oc) return false;
    const slab = {x: oc.x, y: oc.y, z: oc.z, w: oc.w, h: oc.h, l: oc.l};
    if (this.boxes.size === 1) {
      const b = this.boxes.values().next().value;
      if (b.x === slab.x && b.y === slab.y && b.z === slab.z && b.w === slab.w && b.h === slab.h && b.l === slab.l)
        return false;
    }
    this._clearOceanWater();
    if (this._waterOverlap(slab) < 0) this._insert(slab, null);
    this.revision++;
    this._wake();
    return true;
  }

  /**
   * Keep the dynamic ocean surface patch under the camera. While the camera
   * body reaches into the top `SEA_PATCH_LAYERS` of the sea (feet below the
   * surface or at most `SEA_PATCH_ABOVE_METRES` above it, head above the patch
   * bottom) and the player's `SEA_PATCH_BOXELS` grid cell is open sea, the
   * top layers of that cell are cut out of the anchored sea and inserted as
   * one simulated box. Leaving the water (or crossing into another grid cell)
   * releases the dynamic patch water and restores the anchored sea, so
   * `units` changes when the patch is created or removed. Returns true when
   * the patch changed.
   */
  updateOcean(pose) {
    if (!pose || !Number.isFinite(pose.x) || !Number.isFinite(pose.y) || !Number.isFinite(pose.z))
      throw new TypeError('updateOcean needs a finite camera position');
    const P = this.world.planck, F = this.world.floorMetres ?? 0;
    const S = SEA_PATCH_BOXELS, D = SEA_PATCH_LAYERS;
    const seaRow = this._seaLevelBoxels();
    const feet = pose.y - EYE, head = pose.y + HEAD;
    const inZone = D < seaRow && feet < SEA_LEVEL_METRES + SEA_PATCH_ABOVE_METRES &&
      head > (seaRow - D) * P + F;
    let target = null;
    if (inZone) {
      const edge = S * P;
      const px = Math.floor(pose.x / edge) * S, pz = Math.floor(pose.z / edge) * S, py = seaRow - D;
      if (this._oceanCellOk(px, py, pz, S, D, S)) target = {x: px, y: py, z: pz, w: S, h: D, l: S};
    }
    const cur = this.ocean;
    if (!cur && !target) return false;
    if (cur && target && cur.x === target.x && cur.y === target.y && cur.z === target.z && cur.seaRow === seaRow)
      return false;
    if (cur) {
      this._clearOceanWater();
      this.ocean = null;
      this._applySea();
    }
    if (target && this._waterOverlap(target) < 0) {
      const C = SEA_CELL_BOXELS;
      this.ocean = Object.freeze({
        ...target, seaRow,
        cx0: Math.floor(target.x / C), cx1: Math.floor((target.x + S - 1) / C),
        cz0: Math.floor(target.z / C), cz1: Math.floor((target.z + S - 1) / C)
      });
      this._applySea();
      this._insert(target, null);
      // The body may already be in the water when the patch moves to a new cell:
      // keep the in-water state so only a real entry or exit throws a splash.
      this.playerInWater = feet < SEA_LEVEL_METRES && head > (seaRow - D) * P + F;
      this.wakePhase = 0;
      this.oceanRest = 0;
      this.revision++;
      this._wake();
      return true;
    }
    this.ocean = null;
    this.playerInWater = false;
    this.revision++;
    return true;
  }

  /**
   * Player wake on the active ocean patch. `p` is the player body: feet
   * position `{x, y, z}` in metres and velocity `{vx, vy, vz}` in m/s. A body
   * that reaches into the patch lifts surface cells into crests while it
   * moves, lifts detached droplets at `WAKE_SPRAY_SPEED` or faster, and throws
   * up to `WAKE_SPLASH_CELLS` detached drops on a fast water entry or exit
   * (vertical speed at least `WATER_SPLASH_SPEED`). Every lifted cell is a
   * real paired transfer of the patch water; the push velocity of the body is
   * recorded in `ledger.external`. Returns the number of moved cells.
   */
  _playerWake(p) {
    if (!p || typeof p !== 'object') throw new TypeError('water step player must be an object');
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z))
      throw new TypeError('water step player needs a finite position');
    const oc = this.ocean;
    if (!oc) { this.playerInWater = false; return 0; }
    const P = this.world.planck, F = this.world.floorMetres ?? 0;
    const vx = Number.isFinite(p.vx) ? p.vx : 0;
    const vy = Number.isFinite(p.vy) ? p.vy : 0;
    const vz = Number.isFinite(p.vz) ? p.vz : 0;
    const feet = p.y, head = p.y + EYE + HEAD;
    const topM = oc.seaRow * P + F, bottomM = oc.y * P + F;
    const inWater = feet < topM && head > bottomM;
    const was = this.playerInWater;
    this.playerInWater = inWater;
    if (!inWater) {
      if (was && vy >= WATER_SPLASH_SPEED) return this._playerSplash(p, vx, vy, vz, false);
      return 0;
    }
    const fx0 = Math.max(oc.x, Math.floor((p.x - FOOT_RADIUS) / P));
    const fx1 = Math.min(oc.x + oc.w, Math.ceil((p.x + FOOT_RADIUS) / P));
    const fz0 = Math.max(oc.z, Math.floor((p.z - FOOT_RADIUS) / P));
    const fz1 = Math.min(oc.z + oc.l, Math.ceil((p.z + FOOT_RADIUS) / P));
    if (fx1 <= fx0 || fz1 <= fz0) return 0;
    let moved = 0;
    if (!was && vy < -WATER_SPLASH_SPEED) moved += this._playerSplash(p, vx, vy, vz, true);
    const speed = Math.hypot(vx, vy, vz);
    if (speed >= WAKE_MIN_SPEED) moved += this._playerPush(p, oc, fx0, fx1, fz0, fz1, vx, vy, vz);
    if (moved > 0) this.oceanRest = 0;
    return moved;
  }

  /** Throw up to `WAKE_SPLASH_CELLS` footprint surface cells up as detached drops. */
  _playerSplash(p, vx, vy, vz, entering) {
    const oc = this.ocean, P = this.world.planck;
    const fx0 = Math.max(oc.x, Math.floor((p.x - FOOT_RADIUS) / P));
    const fx1 = Math.min(oc.x + oc.w, Math.ceil((p.x + FOOT_RADIUS) / P));
    const fz0 = Math.max(oc.z, Math.floor((p.z - FOOT_RADIUS) / P));
    const fz1 = Math.min(oc.z + oc.l, Math.ceil((p.z + FOOT_RADIUS) / P));
    const cand = [];
    for (let wz = fz0; wz < fz1; wz++) for (let wx = fx0; wx < fx1; wx++)
      if (this.waterAt(wx, oc.seaRow - 1, wz)) cand.push([wx, wz]);
    if (cand.length === 0) return 0;
    const n = Math.min(WAKE_SPLASH_CELLS, cand.length);
    const stride = cand.length / n;
    const unitMass = WATER_DENSITY * P * P * P;
    const upBase = Math.min(WAKE_SPLASH_UP, 0.35 * Math.abs(vy) + 0.7);
    const ry = oc.seaRow + 1;
    let moved = 0;
    for (let i = 0; i < n; i++) {
      const [wx, wz] = cand[Math.min(cand.length - 1, Math.floor(i * stride))];
      if (this.waterAt(wx, ry, wz)) continue;
      const dx = (wx + 0.5) * P - p.x, dz = (wz + 0.5) * P - p.z;
      const d = Math.hypot(dx, dz) || 1;
      const f = entering ? 0.55 + 0.45 * (i + 1) / n : 0.55 + 0.45 * (n - i) / n;
      const vNew = {
        vx: Math.max(-1.3, Math.min(1.3, vx * 0.25 + dx / d * 0.7)),
        vy: upBase * f,
        vz: Math.max(-1.3, Math.min(1.3, vz * 0.25 + dz / d * 0.7))
      };
      const id = this._commitTransfer(
        {x: wx, y: oc.seaRow - 1, z: wz, w: 1, h: 1, l: 1},
        {x: wx, y: ry, z: wz, w: 1, h: 1, l: 1});
      if (id < 0) continue;
      const old = this.motion.get(id) ?? BoxelWater._zeroMotion();
      this.motion.set(id, vNew);
      this.ledger.external[0] += unitMass * (vNew.vx - old.vx);
      this.ledger.external[1] += unitMass * (vNew.vy - old.vy);
      this.ledger.external[2] += unitMass * (vNew.vz - old.vz);
      moved++;
    }
    return moved;
  }

  /**
   * Move up to `WAKE_PUSH_CELLS` footprint surface cells: each source cell is
   * lifted onto the first surface column ahead of the body along its motion
   * as a crest (one Planck above the surface) or, at `WAKE_SPRAY_SPEED` or
   * faster, as a detached droplet one Planck higher. Successive calls walk the
   * footprint in a fixed stride so the lift spreads over the body. The moved
   * water takes the body velocity scaled by 0.3; the momentum change goes to
   * `ledger.external`.
   */
  _playerPush(p, oc, fx0, fx1, fz0, fz1, vx, vy, vz) {
    const P = this.world.planck;
    const fw = fx1 - fx0, fl = fz1 - fz0, area = fw * fl;
    const unitMass = WATER_DENSITY * P * P * P;
    const speed = Math.hypot(vx, vy, vz);
    const hSpeed = Math.hypot(vx, vz);
    const droplet = speed >= WAKE_SPRAY_SPEED;
    const ax = hSpeed > 1e-6 ? vx / hSpeed : 1, az = hSpeed > 1e-6 ? vz / hSpeed : 0;
    const top = oc.seaRow - 1, ty = droplet ? oc.seaRow + 1 : oc.seaRow;
    const start = this.wakePhase ?? 0;
    let attempts = 0, moved = 0;
    const limit = Math.min(area, 64);
    while (moved < WAKE_PUSH_CELLS && attempts < limit) {
      const k = start + attempts++;
      const wx = fx0 + ((k * 7 + Math.floor(k / 5) * 3) % fw);
      const wz = fz0 + ((k * 11 + Math.floor(k / 3) * 5) % fl);
      if (!this.waterAt(wx, top, wz) || this.waterAt(wx, oc.seaRow, wz)) continue;
      // First surface column ahead of the source along the motion: a bow crest.
      let tx = -1, tz = -1;
      for (let d = 1; d <= Math.max(oc.w, oc.l); d++) {
        const cx = wx + Math.round(ax * d), cz = wz + Math.round(az * d);
        if (cx < oc.x || cx >= oc.x + oc.w || cz < oc.z || cz >= oc.z + oc.l) break;
        if (!this.waterAt(cx, top, cz) || this.waterAt(cx, oc.seaRow, cz) || this.waterAt(cx, ty, cz)) continue;
        tx = cx; tz = cz; break;
      }
      if (tx < 0) continue;
      const id = this._commitTransfer(
        {x: wx, y: top, z: wz, w: 1, h: 1, l: 1},
        {x: tx, y: ty, z: tz, w: 1, h: 1, l: 1});
      if (id < 0) continue;
      const old = this.motion.get(id) ?? BoxelWater._zeroMotion();
      const vNew = droplet
        ? {vx: Math.max(-1.3, Math.min(1.3, vx * 0.3)), vy: Math.min(WAKE_SPLASH_UP, 0.9 + 0.2 * Math.abs(vy)), vz: Math.max(-1.3, Math.min(1.3, vz * 0.3))}
        : {vx: vx * 0.3, vy: 0.15, vz: vz * 0.3};
      this.motion.set(id, vNew);
      this.ledger.external[0] += unitMass * (vNew.vx - old.vx);
      this.ledger.external[1] += unitMass * (vNew.vy - old.vy);
      this.ledger.external[2] += unitMass * (vNew.vz - old.vz);
      this.mergeNeighbors(id);
      moved++;
    }
    this.wakePhase = start + attempts;
    return moved;
  }

  /** Number of anchored sea boxes currently built. */
  get seaCount() {
    return this.sea.size;
  }

  /** True when the integer Planck lies inside an anchored sea box. */
  seaAt(wx, wy, wz) {
    if (!Number.isInteger(wx) || !Number.isInteger(wy) || !Number.isInteger(wz)) return false;
    if (this.sea.size === 0) return false;
    const C = SEA_CELL_BOXELS;
    const list = this.seaCells.get(this._seaXZKey(Math.floor(wx / C), Math.floor(wz / C)));
    if (!list) return false;
    for (const s of list) if (boxContains(s, wx, wy, wz)) return true;
    return false;
  }

  /**
   * Frozen nearest-first render list for the shader. Dynamic and anchored sea
   * boxes are culled to `range` metres (distance from the camera to the
   * closest point of the box), sorted by that distance, then dynamic before
   * sea, then by id, and cut at `limit`. Every box carries a `sea` flag for
   * the sea depth tint, and `underwater` tells the renderer that the camera
   * is inside water (a box, or the sea volume below sea level above terrain).
   * @param {{x: number, y: number, z: number}} pose camera position in metres
   * @param {{range?: number, limit?: number}} [options]
   * @returns {Readonly<{revision: number, count: number, boxes: ReadonlyArray<object>, underwater: boolean}>}
   */
  renderSnapshot(pose, {range = VIEW_METRES, limit = WATER_RENDER_BOXES} = {}) {
    if (!pose || !Number.isFinite(pose.x) || !Number.isFinite(pose.y) || !Number.isFinite(pose.z))
      throw new TypeError('Water render snapshot needs a finite camera position');
    if (!Number.isFinite(range) || range < 0)
      throw new RangeError('Water render snapshot range must be a finite number >= 0');
    if (!Number.isInteger(limit) || limit < 0)
      throw new RangeError('Water render snapshot limit must be an integer >= 0');
    const P = this.world.planck, F = this.world.floorMetres ?? 0;
    const range2 = range * range;
    const ranked = [];
    const rank = (box, sea) => {
      const x0 = box.x * P, x1 = (box.x + box.w) * P;
      const y0 = box.y * P + F, y1 = (box.y + box.h) * P + F;
      const z0 = box.z * P, z1 = (box.z + box.l) * P;
      const dx = pose.x < x0 ? x0 - pose.x : pose.x > x1 ? pose.x - x1 : 0;
      const dy = pose.y < y0 ? y0 - pose.y : pose.y > y1 ? pose.y - y1 : 0;
      const dz = pose.z < z0 ? z0 - pose.z : pose.z > z1 ? pose.z - z1 : 0;
      const distance2 = dx * dx + dy * dy + dz * dz;
      if (distance2 <= range2) ranked.push({id: box.id, sea: sea ? 1 : 0, distance2, box});
    };
    const oc = this.ocean;
    const C = SEA_PATCH_CLEAR_BOXELS, U = SEA_PATCH_CLEAR_UP;
    const oceanWater = box => oc !== null && box.y >= oc.y && box.y < oc.seaRow + U &&
      box.x >= oc.x - C && box.x + box.w <= oc.x + oc.w + C &&
      box.z >= oc.z - C && box.z + box.l <= oc.z + oc.l + C;
    for (const box of this.boxes.values()) rank(box, oceanWater(box));
    for (const box of this.sea.values()) rank(box, true);
    ranked.sort((a, b) => a.distance2 - b.distance2 || a.sea - b.sea || a.id - b.id);
    const boxes = ranked.slice(0, limit).map(({box, sea}) => Object.freeze({
      x: box.x, y: box.y, z: box.z, w: box.w, h: box.h, l: box.l, sea: sea === 1
    }));
    // Underwater camera: inside any water box, or in the sea volume (below
    // sea level and above the terrain top of its column).
    let underwater = false;
    for (const {box} of ranked) {
      if (pose.x >= box.x * P && pose.x < (box.x + box.w) * P &&
          pose.y >= box.y * P + F && pose.y < (box.y + box.h) * P + F &&
          pose.z >= box.z * P && pose.z < (box.z + box.l) * P) { underwater = true; break; }
    }
    if (!underwater) {
      const seaBoxels = this._seaLevelBoxels();
      if (seaBoxels > 0) {
        const wx = Math.floor(pose.x / P), wz = Math.floor(pose.z / P);
        const wy = Math.floor((pose.y - F) / P);
        if (wy >= 0 && wy < seaBoxels && wy > this.world.columnTop(wx, wz)) underwater = true;
      }
    }
    return Object.freeze({
      revision: this.revision,
      count: boxes.length,
      boxes: Object.freeze(boxes),
      underwater
    });
  }
}
