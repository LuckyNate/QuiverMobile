/**
 * BoxelEdits — the solid edit facade over the world's one BoxelStore.
 *
 * A dig or place changes one boxel relative to the base field. The edits are
 * stored in the store as solid coloured boxels (`kind: 'solid'`): 0 is a dug
 * boxel (air), any other value is the sRGB hex color (`0xRRGGBB`) of the
 * placed solid boxel. Setting a boxel back to its base color removes the edit.
 *
 * `mixels()` asks the store for a greedy 3D merge of the solid boxels: it
 * grows a box along X while the run has the same color, then along Z while the
 * whole run matches, then along Y while the whole slice matches. Every edited
 * boxel is covered exactly once by a Mixel with a `color` property, by the
 * fewest boxes this scan order finds. `pack()` writes those Mixel boxes into
 * the integer texture layout the renderer reads:
 *
 *   row 0: (x, y, z, color)   row 1: (w, h, l, 0)
 */

import {EDIT_BOX_CAPACITY, MAX_COLOR} from './boxel-spec.js';
import {BoxelStore, Mixel} from './boxel-store.js';

export {Mixel};

export class BoxelEdits {
  /**
   * @param {number} [capacity=EDIT_BOX_CAPACITY] maximum Mixel count the GPU texture holds
   * @param {BoxelStore} [store] the world store that owns the solid boxels
   */
  constructor(capacity = EDIT_BOX_CAPACITY, store = null) {
    /** Maximum Mixel count the GPU texture holds. */
    this.capacity = capacity;
    /** The one boxel store; standalone edits get their own store. */
    this.store = store ?? new BoxelStore();
    /** Bumped on every change; the renderer re-packs when it moves. */
    this.revision = 0;
    /** Set when mixels() had to drop boxes beyond capacity. */
    this.overflow = false;
  }

  /** Number of edited boxels. */
  get count() {
    return this.store.solidCount;
  }

  /** Edited color at a boxel, or undefined when the base applies. */
  colorAt(wx, wy, wz) {
    return this.store.solidColorAt(wx, wy, wz);
  }

  /** Edits of one world column as `Map(wy -> color)`, or undefined. */
  column(wx, wz) {
    return this.store.solidColumn(wx, wz);
  }

  /**
   * Set one boxel edit. `baseColor` is the base color of that boxel; an edit
   * equal to the base removes the entry instead of storing it.
   * @returns {boolean} true when the stored edits changed
   */
  set(wx, wy, wz, color, baseColor) {
    if (!Number.isInteger(color) || color < 0 || color > MAX_COLOR)
      throw new RangeError(`Boxel color must be an integer 0..${MAX_COLOR}`);
    const changed = this.store.setSolidEdit(wx, wy, wz, color, baseColor);
    if (changed) this.revision++;
    return changed;
  }

  /** Greedy 3D merge of every edited boxel into Mixel boxes. */
  mixels() {
    const {boxes, overflow} = this.store.solidMixels(this.capacity);
    this.overflow = overflow;
    return boxes;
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
