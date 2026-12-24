/**
 * BoxelEdits — sparse colored boxel edits, merged greedily into Mixels for the
 * GPU.
 *
 * A dig or place changes one 1 cm cube (one atomic volume, one Planck)
 * relative to the base field. Edits are stored per world column (column key -> map of world boxel
 * Y -> color): 0 means the boxel is air (dug), any other value is the sRGB hex
 * color (`0xRRGGBB`) of the placed solid boxel. Setting a boxel back to its
 * base color removes the edit.
 *
 * `mixels()` runs a 3D greedy merge over the edited boxels: it grows a box
 * along X while the run has the same color, then along Z while the whole run
 * matches, then along Y while the whole slice matches. Every edited boxel is
 * covered exactly once by a Mixel with a `color` property, by the fewest boxes
 * this scan order finds. `pack()` writes those Mixel boxes into the integer
 * texture layout the renderer reads:
 *
 *   row 0: (x, y, z, color)   row 1: (w, h, l, 0)
 */

import { EDIT_BOX_CAPACITY, MAX_COLOR } from './boxel-spec.js';

/** One greedily merged box of boxels of one color (a Mixel). */
export class Mixel {
  constructor(x, y, z, w, h, l, color) {
    this.x = x; this.y = y; this.z = z;
    this.w = w; this.h = h; this.l = l;
    /** sRGB hex color (`0xRRGGBB`) of the boxels; 0 means air (a dug box). */
    this.color = color;
  }
}

const key = (x, z) => x + ',' + z;

export class BoxelEdits {
  constructor(capacity = EDIT_BOX_CAPACITY) {
    /** colKey -> Map(worldY -> color) for every edited boxel. */
    this.columns = new Map();
    /** Maximum Mixel count the GPU texture holds. */
    this.capacity = capacity;
    /** Bumped on every change; the renderer re-packs when it moves. */
    this.revision = 0;
    /** Set when mixels() had to drop boxes beyond capacity. */
    this.overflow = false;
  }

  /** Number of edited boxels. */
  get count() {
    let n = 0;
    for (const col of this.columns.values()) n += col.size;
    return n;
  }

  /** Edited color at a boxel, or undefined when the base applies. */
  colorAt(wx, wy, wz) {
    return this.columns.get(key(wx, wz))?.get(wy);
  }

  /** Edits of one world column, or undefined. */
  column(wx, wz) {
    return this.columns.get(key(wx, wz));
  }

  /**
   * Set one boxel edit. `baseColor` is the base color of that boxel; an edit
   * equal to the base removes the entry instead of storing it.
   * @returns {boolean} true when the stored edits changed
   */
  set(wx, wy, wz, color, baseColor) {
    if (!Number.isInteger(color) || color < 0 || color > MAX_COLOR)
      throw new RangeError(`Boxel color must be an integer 0..${MAX_COLOR}`);
    const k = key(wx, wz);
    let col = this.columns.get(k);
    if (color === baseColor) {
      if (!col || !col.has(wy)) return false;
      col.delete(wy);
      if (!col.size) this.columns.delete(k);
    } else {
      if (col && col.get(wy) === color) return false;
      if (!col) {
        col = new Map();
        this.columns.set(k, col);
      }
      col.set(wy, color);
    }
    this.revision++;
    return true;
  }

  /**
   * Greedy 3D merge of every edited boxel into Mixel boxes. Boxels with the
   * same color that touch along X, Z and Y join one box.
   */
  mixels() {
    /** @type {Map<string, {x: number, y: number, z: number, color: number}>} */
    const cells = new Map();
    for (const [k, col] of this.columns) {
      const [x, z] = k.split(',').map(Number);
      for (const [y, color] of col) cells.set(x + ',' + y + ',' + z, {x, y, z, color});
    }
    const list = [...cells.values()].sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
    const taken = new Set();
    const out = [];
    let overflow = false;
    const cellKey = (x, y, z) => x + ',' + y + ',' + z;
    const free = (x, y, z, color) => {
      const c = cells.get(cellKey(x, y, z));
      return c !== undefined && c.color === color && !taken.has(cellKey(x, y, z));
    };
    for (const c of list) {
      const ck = cellKey(c.x, c.y, c.z);
      if (taken.has(ck)) continue;
      let w = 1;
      while (free(c.x + w, c.y, c.z, c.color)) w++;
      let l = 1;
      growZ: while (true) {
        for (let i = 0; i < w; i++) {
          if (!free(c.x + i, c.y, c.z + l, c.color)) break growZ;
        }
        l++;
      }
      let h = 1;
      growY: while (true) {
        for (let j = 0; j < l; j++) {
          for (let i = 0; i < w; i++) {
            if (!free(c.x + i, c.y + h, c.z + j, c.color)) break growY;
          }
        }
        h++;
      }
      for (let yy = 0; yy < h; yy++) {
        for (let zz = 0; zz < l; zz++) {
          for (let xx = 0; xx < w; xx++) taken.add(cellKey(c.x + xx, c.y + yy, c.z + zz));
        }
      }
      if (out.length < this.capacity) out.push(new Mixel(c.x, c.y, c.z, w, h, l, c.color));
      else overflow = true;
    }
    this.overflow = overflow;
    return out;
  }

  /**
   * Pack the greedy Mixels into the renderer's integer texture layout.
   * @returns {{data: Int32Array, count: number, min: number[], max: number[]}}
   */
  pack() {
    const boxes = this.mixels();
    const cap = this.capacity;
    const data = new Int32Array(cap * 2 * 4);
    const min = [0, 0, 0];
    const max = [0, 0, 0];
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      const a = i * 4;
      data[a] = b.x; data[a + 1] = b.y; data[a + 2] = b.z; data[a + 3] = b.color;
      const r = (cap + i) * 4;
      data[r] = b.w; data[r + 1] = b.h; data[r + 2] = b.l; data[r + 3] = 0;
      if (i === 0) {
        min[0] = b.x; min[1] = b.y; min[2] = b.z;
        max[0] = b.x + b.w; max[1] = b.y + b.h; max[2] = b.z + b.l;
      } else {
        min[0] = Math.min(min[0], b.x); min[1] = Math.min(min[1], b.y); min[2] = Math.min(min[2], b.z);
        max[0] = Math.max(max[0], b.x + b.w); max[1] = Math.max(max[1], b.y + b.h); max[2] = Math.max(max[2], b.z + b.l);
      }
    }
    return {data, count: boxes.length, min, max};
  }
}
