/**
 * PlanckPartition — the volume-assignable Planck spatial partition.
 *
 * The partition is a map of fixed Spans, each one a fractal octal occupancy
 * grid rooted at level SPAN_BITS. Occupied Plancks hold a Boxel, their
 * filled volume; empty space holds none and is implicit. A Span exists
 * only while it holds assigned volume. All addresses are integers.
 */
import { SPAN_BITS, SPAN_PLANCKS } from './constants.js';
import { CellAddress, packSpan } from './CellAddress.js';
import { OctreeCell } from './OctreeCell.js';
import { Planck } from './Planck.js';
import { Boxel } from './Boxel.js';

const spanIndex = value => Math.floor(value / SPAN_PLANCKS);

export class PlanckPartition {
  constructor() {
    this.spans = new Map();
  }

  /** Number of Spans that currently hold assigned volume. */
  get spanCount() { return this.spans.size; }

  /**
   * Assign boxel to the Planck box [minX, maxX) x [minY, maxY) x [minZ, maxZ).
   * Pass a Boxel to fill the box or null to clear it. Returns true when any
   * Planck changed its assigned boxel.
   */
  assignVolume(minX, minY, minZ, maxX, maxY, maxZ, boxel) {
    for (const value of [minX, minY, minZ, maxX, maxY, maxZ]) {
      if (!Number.isInteger(value)) throw new TypeError('Volume bounds must be integers');
    }
    if (minX >= maxX || minY >= maxY || minZ >= maxZ)
      throw new RangeError('Volume bounds must be non-empty');
    if (boxel !== null && !(boxel instanceof Boxel))
      throw new TypeError('Volume assignment must be a Boxel or null');

    let changed = false;
    for (let sz = spanIndex(minZ); sz <= spanIndex(maxZ - 1); sz++) {
      for (let sy = spanIndex(minY); sy <= spanIndex(maxY - 1); sy++) {
        for (let sx = spanIndex(minX); sx <= spanIndex(maxX - 1); sx++) {
          const key = packSpan(sx, sy, sz);
          let root = this.spans.get(key);
          if (!root) {
            if (boxel === null) continue;
            root = new OctreeCell(new CellAddress(SPAN_BITS, sx, sy, sz));
            this.spans.set(key, root);
          }
          const x0 = Math.max(minX, sx * SPAN_PLANCKS);
          const x1 = Math.min(maxX, (sx + 1) * SPAN_PLANCKS);
          const y0 = Math.max(minY, sy * SPAN_PLANCKS);
          const y1 = Math.min(maxY, (sy + 1) * SPAN_PLANCKS);
          const z0 = Math.max(minZ, sz * SPAN_PLANCKS);
          const z1 = Math.min(maxZ, (sz + 1) * SPAN_PLANCKS);
          if (root.assignBox(x0, y0, z0, x1, y1, z1, boxel)) changed = true;
          if (root.isUniform && root.isEmpty) this.spans.delete(key);
        }
      }
    }
    return changed;
  }

  /** Assign a Boxel (or null to clear) to one Planck. */
  assignPlanck(x, y, z, boxel) {
    return this.assignVolume(x, y, z, x + 1, y + 1, z + 1, boxel);
  }

  /** The Boxel filling the Planck at these coordinates, or null when empty. */
  boxelAt(x, y, z) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
      throw new TypeError('Planck address must be integers');
    const root = this.spans.get(packSpan(spanIndex(x), spanIndex(y), spanIndex(z)));
    return root ? root.boxelAt(x, y, z) : null;
  }

  isOccupied(x, y, z) {
    return this.boxelAt(x, y, z) !== null;
  }

  /** A Planck handle bound to this partition. */
  planck(x, y, z) {
    return new Planck(this, x, y, z);
  }

  /** Visit every maximal uniform occupied cell in every Span. */
  forEachUniformCell(visit) {
    for (const root of this.spans.values()) root.forEachUniformCell(visit);
  }

  /**
   * Visit every occupied uniform cell in the Planck box [minX, maxX) x
   * [minY, maxY) x [minZ, maxZ). Cells can extend past the box.
   */
  forEachUniformCellIn(minX, minY, minZ, maxX, maxY, maxZ, visit) {
    for (const value of [minX, minY, minZ, maxX, maxY, maxZ]) {
      if (!Number.isInteger(value)) throw new TypeError('Bounds must be integers');
    }
    if (minX >= maxX || minY >= maxY || minZ >= maxZ)
      throw new RangeError('Bounds must be non-empty');
    const bounds = { minX, minY, minZ, maxX, maxY, maxZ };
    for (let sz = spanIndex(minZ); sz <= spanIndex(maxZ - 1); sz++) {
      for (let sy = spanIndex(minY); sy <= spanIndex(maxY - 1); sy++) {
        for (let sx = spanIndex(minX); sx <= spanIndex(maxX - 1); sx++) {
          const root = this.spans.get(packSpan(sx, sy, sz));
          if (root) root.forEachUniformCellIn(bounds, visit);
        }
      }
    }
  }
}
