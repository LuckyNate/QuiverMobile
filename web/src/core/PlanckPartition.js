/**
 * PlanckPartition — the octree fractal addressing space in Plancks.
 *
 * The partition is a map of fixed Spans, each one a fractal octal occupancy
 * grid rooted at level SPAN_BITS. A Planck is occupied when a Boxel fills
 * it; an empty Planck holds none and is implicit. The Boxel is the unit of
 * matter that fills the Planck, and MixelPacker merges Boxels of one
 * material into Mixels. A Span exists only while it holds assigned volume.
 * All addresses are integers.
 */
import { SPAN_BITS, SPAN_PLANCKS } from './constants.js';
import { CellAddress, packSpan } from './CellAddress.js';
import { OctreeCell } from './OctreeCell.js';
import { Planck } from './Planck.js';
import { Boxel } from './Boxel.js';

const spanIndex = value => Math.floor(value / SPAN_PLANCKS);
const SPAN_KEY_BIAS_OFFSET = 65536 * (1 + 131072 * (1 + 131072));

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
    if (!Number.isInteger(minX) || !Number.isInteger(minY) || !Number.isInteger(minZ)
      || !Number.isInteger(maxX) || !Number.isInteger(maxY) || !Number.isInteger(maxZ))
      throw new TypeError('Volume bounds must be integers');
    if (minX >= maxX || minY >= maxY || minZ >= maxZ)
      throw new RangeError('Volume bounds must be non-empty');
    if (boxel !== null && !(boxel instanceof Boxel))
      throw new TypeError('Volume assignment must be a Boxel or null');

    let changed = false;
    const sz1 = spanIndex(maxZ - 1);
    const sy1 = spanIndex(maxY - 1);
    const sx1 = spanIndex(maxX - 1);
    for (let sz = spanIndex(minZ); sz <= sz1; sz++) {
      for (let sy = spanIndex(minY); sy <= sy1; sy++) {
        for (let sx = spanIndex(minX); sx <= sx1; sx++) {
          let key;
          if (sx >= -65536 && sx < 65536 && sy >= -65536 && sy < 65536 && sz >= -65536 && sz < 65536) {
            key = SPAN_KEY_BIAS_OFFSET + sx + 131072 * (sy + 131072 * sz);
          } else {
            key = packSpan(sx, sy, sz);
          }
          let root = this.spans.get(key);
          if (!root) {
            if (boxel === null) continue;
            root = new OctreeCell(SPAN_BITS, sx * SPAN_PLANCKS, sy * SPAN_PLANCKS, sz * SPAN_PLANCKS);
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
    return this.assignColumn(x, z, y, y + 1, boxel);
  }

  /**
   * Assign boxel (or null to clear) to the one-Planck column [x, x+1) x
   * [y0, y1) x [z, z+1). Returns true when any Planck changed its boxel.
   */
  assignColumn(x, z, y0, y1, boxel) {
    if (!Number.isInteger(x) || !Number.isInteger(z) || !Number.isInteger(y0) || !Number.isInteger(y1))
      throw new TypeError('Column bounds must be integers');
    if (y0 >= y1) throw new RangeError('Column bounds must be non-empty');
    if (boxel !== null && !(boxel instanceof Boxel))
      throw new TypeError('Volume assignment must be a Boxel or null');
    let changed = false;
    const sx = spanIndex(x);
    const sz = spanIndex(z);
    const fast = sx >= -65536 && sx < 65536 && sz >= -65536 && sz < 65536;
    const sy1 = spanIndex(y1 - 1);
    for (let sy = spanIndex(y0); sy <= sy1; sy++) {
      const key = fast && sy >= -65536 && sy < 65536
        ? SPAN_KEY_BIAS_OFFSET + sx + 131072 * (sy + 131072 * sz)
        : packSpan(sx, sy, sz);
      let root = this.spans.get(key);
      if (!root) {
        if (boxel === null) continue;
        root = new OctreeCell(SPAN_BITS, sx * SPAN_PLANCKS, sy * SPAN_PLANCKS, sz * SPAN_PLANCKS);
        this.spans.set(key, root);
      }
      const sy0 = Math.max(y0, sy * SPAN_PLANCKS);
      const syEnd = Math.min(y1, (sy + 1) * SPAN_PLANCKS);
      if (root.assignColumn(x, z, sy0, syEnd, boxel)) changed = true;
      if (root.isUniform && root.isEmpty) this.spans.delete(key);
    }
    return changed;
  }

  /**
   * Assign two stacked Boxels to the one-Planck column [x, x+1) x [y0, y1)
   * x [z, z+1): lowerBoxel below lowerEnd and upperBoxel from lowerEnd to y1.
   * Returns true when any Planck changed its boxel.
   */
  assignColumnLayers(x, z, y0, lowerEnd, y1, lowerBoxel, upperBoxel) {
    if (!Number.isInteger(x) || !Number.isInteger(z) || !Number.isInteger(y0)
      || !Number.isInteger(y1) || !Number.isInteger(lowerEnd))
      throw new TypeError('Column bounds must be integers');
    if (y0 >= y1) throw new RangeError('Column bounds must be non-empty');
    for (const boxel of [lowerBoxel, upperBoxel]) {
      if (boxel !== null && !(boxel instanceof Boxel))
        throw new TypeError('Volume assignment must be a Boxel or null');
    }
    if (lowerBoxel === null && upperBoxel === null) {
      return this.assignColumn(x, z, y0, y1, null);
    }
    let changed = false;
    const sx = spanIndex(x);
    const sz = spanIndex(z);
    const fast = sx >= -65536 && sx < 65536 && sz >= -65536 && sz < 65536;
    const sy1 = spanIndex(y1 - 1);
    for (let sy = spanIndex(y0); sy <= sy1; sy++) {
      const key = fast && sy >= -65536 && sy < 65536
        ? SPAN_KEY_BIAS_OFFSET + sx + 131072 * (sy + 131072 * sz)
        : packSpan(sx, sy, sz);
      let root = this.spans.get(key);
      if (!root) {
        root = new OctreeCell(SPAN_BITS, sx * SPAN_PLANCKS, sy * SPAN_PLANCKS, sz * SPAN_PLANCKS);
        this.spans.set(key, root);
      }
      const sy0 = Math.max(y0, sy * SPAN_PLANCKS);
      const syEnd = Math.min(y1, (sy + 1) * SPAN_PLANCKS);
      if (root.assignColumnLayers(x, z, sy0, lowerEnd, syEnd, lowerBoxel, upperBoxel)) changed = true;
      if (root.isUniform && root.isEmpty) this.spans.delete(key);
    }
    return changed;
  }

  /**
   * Assign two stacked Boxels to an aligned square footprint: Planck box
   * [minX, minX + size) x [0, y1) x [minZ, minZ + size), with lowerBoxel
   * below lowerEnd and upperBoxel from lowerEnd to y1.
   */
  assignBoxLayers(minX, minZ, size, lowerEnd, y1, lowerBoxel, upperBoxel) {
    if (lowerEnd <= 0 || lowerEnd >= y1 || lowerBoxel === upperBoxel) {
      const top = lowerEnd >= y1 ? lowerBoxel : upperBoxel;
      return this.assignVolume(minX, 0, minZ, minX + size, y1, minZ + size, top);
    }
    const sx = spanIndex(minX);
    const sz = spanIndex(minZ);
    if (sx !== spanIndex(minX + size - 1) || sz !== spanIndex(minZ + size - 1)) {
      const lowerChanged = this.assignVolume(minX, 0, minZ, minX + size, lowerEnd, minZ + size, lowerBoxel);
      const upperChanged = this.assignVolume(minX, lowerEnd, minZ, minX + size, y1, minZ + size, upperBoxel);
      return lowerChanged || upperChanged;
    }
    let changed = false;
    const sy1 = spanIndex(y1 - 1);
    for (let sy = 0; sy <= sy1; sy++) {
      const key = sx >= -65536 && sx < 65536 && sy >= -65536 && sy < 65536 && sz >= -65536 && sz < 65536
        ? SPAN_KEY_BIAS_OFFSET + sx + 131072 * (sy + 131072 * sz)
        : packSpan(sx, sy, sz);
      let root = this.spans.get(key);
      if (!root) {
        root = new OctreeCell(SPAN_BITS, sx * SPAN_PLANCKS, sy * SPAN_PLANCKS, sz * SPAN_PLANCKS);
        this.spans.set(key, root);
      }
      const sy0 = sy * SPAN_PLANCKS;
      const syEnd = Math.min(y1, (sy + 1) * SPAN_PLANCKS);
      if (root.assignBoxLayers(minX, minZ, size, sy0, lowerEnd, syEnd, lowerBoxel, upperBoxel)) changed = true;
      if (root.isUniform && root.isEmpty) this.spans.delete(key);
    }
    return changed;
  }

  /** The Boxel filling the Planck at these coordinates, or null when empty. */
  boxelAt(x, y, z) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
      throw new TypeError('Planck address must be integers');
    const sx = spanIndex(x);
    const sy = spanIndex(y);
    const sz = spanIndex(z);
    const key = sx >= -65536 && sx < 65536 && sy >= -65536 && sy < 65536 && sz >= -65536 && sz < 65536
      ? SPAN_KEY_BIAS_OFFSET + sx + 131072 * (sy + 131072 * sz)
      : packSpan(sx, sy, sz);
    const root = this.spans.get(key);
    return root ? root.boxelAt(x, y, z) : null;
  }

  isOccupied(x, y, z) {
    return this.boxelAt(x, y, z) !== null;
  }

  /** The Planck at these coordinates: its address and occupied bit. */
  planck(x, y, z) {
    return new Planck(CellAddress.planck(x, y, z), this.isOccupied(x, y, z));
  }

  /** Visit every maximal uniform occupied cell in every Span. */
  forEachUniformCell(visit) {
    for (const root of this.spans.values()) root.forEachUniformCell(visit);
  }

  /** Visit every occupied uniform cell as plain integers: visit(level, x, y, z, boxel). */
  forEachUniformCellRaw(visit) {
    for (const root of this.spans.values()) root.forEachUniformCellRaw(visit);
  }

  /**
   * Visit every occupied uniform cell in the Planck box with plain integers:
   * visit(level, minX, minY, minZ, boxel). Cells can extend past the box.
   */
  forEachUniformCellInRaw(minX, minY, minZ, maxX, maxY, maxZ, visit) {
    if (minX >= maxX || minY >= maxY || minZ >= maxZ) return;
    const bounds = { minX, minY, minZ, maxX, maxY, maxZ };
    for (let sz = spanIndex(minZ); sz <= spanIndex(maxZ - 1); sz++) {
      for (let sy = spanIndex(minY); sy <= spanIndex(maxY - 1); sy++) {
        for (let sx = spanIndex(minX); sx <= spanIndex(maxX - 1); sx++) {
          const key = sx >= -65536 && sx < 65536 && sy >= -65536 && sy < 65536 && sz >= -65536 && sz < 65536
            ? SPAN_KEY_BIAS_OFFSET + sx + 131072 * (sy + 131072 * sz)
            : packSpan(sx, sy, sz);
          const root = this.spans.get(key);
          if (root) root.forEachUniformCellInRaw(bounds, visit);
        }
      }
    }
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
