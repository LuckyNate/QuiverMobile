/**
 * PlanckPartition — the volume-assignable Planck spatial partition.
 *
 * The partition is a map of fixed Spans, each one a fractal octal occupancy
 * grid rooted at level SPAN_BITS. Empty space is implicit: a Span exists
 * only while it holds assigned volume. All addresses are integers.
 */
import { SPAN_BITS, SPAN_PLANCKS } from './constants.js';
import { CellAddress, packSpan } from './CellAddress.js';
import { OctreeCell } from './OctreeCell.js';
import { Planck } from './Planck.js';
import { Volume } from './Volume.js';

const spanIndex = value => Math.floor(value / SPAN_PLANCKS);

export class PlanckPartition {
  constructor() {
    this.spans = new Map();
  }

  /** Number of Spans that currently hold assigned volume. */
  get spanCount() { return this.spans.size; }

  /**
   * Assign volume to the Planck box [minX, maxX) x [minY, maxY) x [minZ, maxZ).
   * Returns true when any Planck changed its assigned volume.
   */
  assignVolume(minX, minY, minZ, maxX, maxY, maxZ, volume) {
    for (const value of [minX, minY, minZ, maxX, maxY, maxZ]) {
      if (!Number.isInteger(value)) throw new TypeError('Volume bounds must be integers');
    }
    if (minX >= maxX || minY >= maxY || minZ >= maxZ)
      throw new RangeError('Volume bounds must be non-empty');
    if (!(volume instanceof Volume)) throw new TypeError('Volume assignment must be a Volume');

    let changed = false;
    for (let sz = spanIndex(minZ); sz <= spanIndex(maxZ - 1); sz++) {
      for (let sy = spanIndex(minY); sy <= spanIndex(maxY - 1); sy++) {
        for (let sx = spanIndex(minX); sx <= spanIndex(maxX - 1); sx++) {
          const key = packSpan(sx, sy, sz);
          let root = this.spans.get(key);
          if (!root) {
            if (volume.isEmpty) continue;
            root = new OctreeCell(new CellAddress(SPAN_BITS, sx, sy, sz), Volume.EMPTY);
            this.spans.set(key, root);
          }
          const x0 = Math.max(minX, sx * SPAN_PLANCKS);
          const x1 = Math.min(maxX, (sx + 1) * SPAN_PLANCKS);
          const y0 = Math.max(minY, sy * SPAN_PLANCKS);
          const y1 = Math.min(maxY, (sy + 1) * SPAN_PLANCKS);
          const z0 = Math.max(minZ, sz * SPAN_PLANCKS);
          const z1 = Math.min(maxZ, (sz + 1) * SPAN_PLANCKS);
          if (root.assignBox(x0, y0, z0, x1, y1, z1, volume)) changed = true;
          if (root.isUniform && root.isEmpty) this.spans.delete(key);
        }
      }
    }
    return changed;
  }

  /** Assign volume to one Planck. */
  assignPlanck(x, y, z, volume) {
    return this.assignVolume(x, y, z, x + 1, y + 1, z + 1, volume);
  }

  /** Assigned Volume at one Planck coordinate; empty when no Span exists. */
  volumeAt(x, y, z) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
      throw new TypeError('Planck address must be integers');
    const root = this.spans.get(packSpan(spanIndex(x), spanIndex(y), spanIndex(z)));
    return root ? root.volumeAt(x, y, z) : Volume.EMPTY;
  }

  isOccupied(x, y, z) {
    return this.volumeAt(x, y, z).isSolid;
  }

  /** A Planck handle bound to this partition. */
  planck(x, y, z) {
    return new Planck(this, x, y, z);
  }

  /** Visit every maximal uniform solid cell in every Span. */
  forEachUniformCell(visit) {
    for (const root of this.spans.values()) root.forEachUniformCell(visit);
  }
}
