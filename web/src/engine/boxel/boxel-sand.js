/**
 * BoxelSand — the sand solver over the sand boxels of the world's one
 * `BoxelStore`.
 *
 * Sand is the third boxel kind (`kind: 'sand'`). A sand boxel is a coloured
 * boxel with a `color` property; it is disjoint from solid terrain and edits,
 * water, sea and other sand boxels, and the store owns its identity and add,
 * cut, merge and overlap rules.
 *
 * One fixed step applies simple granular rules to every sand cell, bottom-up:
 *
 *   - an unsupported cell falls into air below (up to `SAND_MAX_FALL_LAYERS`
 *     cells per step);
 *   - a cell above water swaps with the water cell below it: the sand sinks
 *     and the water boxel is displaced up into the sand's old cell, so both
 *     sand and water counts stay exact;
 *   - a supported cell slides to a diagonal air cell one layer below when any
 *     of its four lower diagonals is open. At rest every lower diagonal is
 *     supported, so neighbouring column heights differ by at most
 *     `SAND_REPOSE_RUN` (45 degrees: the angle of repose);
 *   - repeated slides pile the sand into a mound with a wide base and a
 *     higher centre.
 *
 * The solver sleeps after `SAND_REST_STEPS` quiet steps. Adding sand, an edit
 * that changes the ground, a water change or `wake()` wakes it. Every move is
 * a store cut and insert of one sand cell, so the sand boxel count is exact
 * at every step. Every size conversion uses `world.planck`.
 */
import {
  SAND_COLOR, SAND_FIXED_STEP, SAND_MAX_SUBSTEPS, SAND_MAX_FALL_LAYERS, SAND_REST_STEPS,
  SAND_TIME_EPS
} from './boxel-spec.js';

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

const unit = (x, y, z) => ({x, y, z, w: 1, h: 1, l: 1});

export class BoxelSand {
  /** @param {{world: object}} options world that owns the boxel store */
  constructor({world}) {
    if (!world || !world.store) throw new TypeError('BoxelSand needs a world with a BoxelStore');
    this.world = world;
    this.store = world.store;
    /** Own solver revision, bumped on add and on every step that moves sand. */
    this.revision = 0;
    /** Fixed-step time accumulator in seconds. */
    this.remainder = 0;
    /** True when the sand body is at rest and the next step can return early. */
    this.asleep = true;
    this.quiet = 0;
    this.tick = 0;
    this.lastEdits = world.edits?.revision ?? 0;
    this.lastStore = this.store.revision;
    world.sand = this;
  }

  /** Sand boxes in the store: id -> frozen Boxel. */
  get boxes() { return this.store.sand; }
  /** Number of sand boxes. */
  get count() { return this.store.sand.size; }
  /** Exact total sand boxel count. */
  get units() { return this.store.sandUnits; }

  /** Wake the solver so the next step simulates the sand again. */
  wake() {
    this.asleep = false;
    this.quiet = 0;
    return this;
  }

  /**
   * Add one sand box of air space. The store validates integer geometry,
   * safe volume and no overlap with solid terrain, edits, water, sea or sand.
   * @returns {number} the new sand box id
   */
  addBox(box, color = SAND_COLOR) {
    const id = this.store.addSand(box, color);
    this.revision++;
    this.wake();
    return id;
  }

  /** True when the cell holds air that sand may enter. */
  _isAir(x, y, z) {
    if (y < 0) return false;
    if (this.world.colorAt(x, y, z) !== 0) return false;
    if (this.store.seaAt(x, y, z)) return false;
    if (this.store.waterAt(x, y, z)) return false;
    if (this.store.sandAt(x, y, z) !== null) return false;
    return true;
  }

  /** What supports or occupies a cell: solid, sea, sand, water or air. */
  _kindAt(x, y, z) {
    if (y < 0) return 'solid';
    if (this.world.colorAt(x, y, z) !== 0) return 'solid';
    if (this.store.seaAt(x, y, z)) return 'sea';
    if (this.store.sandAt(x, y, z) !== null) return 'sand';
    if (this.store.waterAt(x, y, z)) return 'water';
    return 'air';
  }

  /** Move one sand cell to an open air target; exact count is kept. */
  _moveToAir(sx, sy, sz, tx, ty, tz) {
    const box = this.store.sandAt(sx, sy, sz);
    if (!box) return false;
    const color = box.color;
    this.store.cutBox(box.id, unit(sx, sy, sz));
    const created = this.store.insertSandBox(unit(tx, ty, tz), color);
    this.store.mergeNeighbors(created.id);
    return true;
  }

  /**
   * Swap one sand cell with the water cell directly below it: sand sinks one
   * cell, and the displaced water boxel rises into the sand's old cell.
   */
  _sinkIntoWater(sx, sy, sz, wx, wy, wz) {
    const box = this.store.sandAt(sx, sy, sz);
    if (!box) return false;
    const target = unit(wx, wy, wz);
    const wid = this.store.waterOverlap(target);
    if (wid < 0) return false;
    const color = box.color;
    const water = this.world.water;
    this.store.cutBox(box.id, unit(sx, sy, sz));
    if (water && water.boxes.has(wid)) water.cutBox(wid, target);
    else this.store.cutBox(wid, target);
    const created = this.store.insertSandBox(target, color);
    this.store.mergeNeighbors(created.id);
    const source = unit(sx, sy, sz);
    if (water && typeof water.addBox === 'function') water.addBox(source);
    else {
      const filled = this.store.insertWaterBox(source);
      this.store.mergeNeighbors(filled.id);
    }
    return true;
  }

  /** One fixed sand substep. */
  _substep() {
    const edits = this.world.edits?.revision ?? 0;
    const storeRev = this.store.revision;
    if (edits !== this.lastEdits || storeRev !== this.lastStore) this.wake();
    this.lastEdits = edits;
    let moves = 0;
    if (this.store.sand.size === 0) {
      this.asleep = true;
      this.quiet = 0;
    } else if (!this.asleep) {
      this.tick++;
      const cells = [];
      for (const box of this.store.sand.values()) {
        for (let z = box.z; z < box.z + box.l; z++)
          for (let y = box.y; y < box.y + box.h; y++)
            for (let x = box.x; x < box.x + box.w; x++) cells.push([x, y, z]);
      }
      cells.sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[0] - b[0]);
      for (const [x, y, z] of cells) {
        const box = this.store.sandAt(x, y, z);
        if (!box) continue;
        const below = this._kindAt(x, y - 1, z);
        if (below === 'air') {
          let ty = y - 1;
          while (y - ty < SAND_MAX_FALL_LAYERS && ty - 1 >= 0 && this._kindAt(x, ty - 1, z) === 'air') ty--;
          if (this._moveToAir(x, y, z, x, ty, z)) { moves++; continue; }
        } else if (below === 'water') {
          if (this._sinkIntoWater(x, y, z, x, y - 1, z)) { moves++; continue; }
        } else {
          const offset = (x + y + z + this.tick) & (DIRS.length - 1);
          for (let i = 0; i < DIRS.length; i++) {
            const [dx, dz] = DIRS[(i + offset) & (DIRS.length - 1)];
            const nx = x + dx, ny = y - 1, nz = z + dz;
            if (!this._isAir(nx, ny, nz)) continue;
            if (this._moveToAir(x, y, z, nx, ny, nz)) { moves++; break; }
          }
        }
      }
      if (moves > 0) {
        this.revision++;
        this.quiet = 0;
        this.asleep = false;
      } else {
        this.quiet++;
        if (this.quiet >= SAND_REST_STEPS) this.asleep = true;
      }
    }
    this.lastStore = this.store.revision;
    this.lastEdits = this.world.edits?.revision ?? 0;
    return moves;
  }

  /**
   * Advance the sand solver by `dt` seconds in fixed steps. Returns a frozen
   * event `{steps, moves, unitsMoved, changed, revision, units, asleep}`.
   * Sand is asleep after `SAND_REST_STEPS` quiet steps and returns early
   * until a disturbance wakes it.
   */
  step(dt = SAND_FIXED_STEP) {
    if (!Number.isFinite(dt) || dt < 0) throw new RangeError('Sand step needs a finite dt >= 0');
    this.remainder += dt;
    const startRevision = this.revision;
    let steps = 0, moves = 0;
    while (steps < SAND_MAX_SUBSTEPS && this.remainder >= SAND_FIXED_STEP - SAND_TIME_EPS) {
      this.remainder = Math.max(0, this.remainder - SAND_FIXED_STEP);
      moves += this._substep();
      steps++;
    }
    return Object.freeze({
      steps,
      moves,
      unitsMoved: moves,
      changed: this.revision !== startRevision,
      revision: this.revision,
      units: this.units,
      asleep: this.asleep
    });
  }
}

