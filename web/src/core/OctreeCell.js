/**
 * OctreeCell — one node of the fractal octal occupancy grid.
 *
 * A cell is either uniform with one assigned Boxel (children === null) or
 * mixed with eight child octants. A mixed node keeps the inherited Boxel in
 * `boxel`: a child slot that is null is a uniform octant holding that
 * inherited Boxel, and a non-null slot is a child OctreeCell that differs
 * somewhere inside. That keeps splits small, so writing one Planck or one
 * column only allocates the octants it touches. A mixed node collapses back
 * to one uniform Boxel as soon as all its octants hold the same Boxel again.
 *
 * The same class is used at every level, so the grid is fractal: level 0 is
 * one Planck, level SPAN_BITS is a whole Span. A node keeps its integer
 * Planck bounds directly, so hot writes do not allocate addresses; the
 * CellAddress is built only when a visitor asks for it.
 */
import { Boxel } from './Boxel.js';
import { CellAddress } from './CellAddress.js';

const sameBoxel = (a, b) => a === b || (a !== null && b !== null && a.colour === b.colour);

export class OctreeCell {
  constructor(level, minX, minY, minZ, boxel = null) {
    if (boxel !== null && !(boxel instanceof Boxel))
      throw new TypeError('Cell boxel must be a Boxel or null');
    this.level = level;
    this.size = 1 << level;
    this.minX = minX;
    this.minY = minY;
    this.minZ = minZ;
    this.boxel = boxel;
    this.children = null;
  }

  /** CellAddress of this node. Built on demand. */
  get address() {
    const level = this.level;
    return new CellAddress(level, this.minX >> level, this.minY >> level, this.minZ >> level);
  }

  get isUniform() { return this.children === null; }
  get isEmpty() { return this.children === null && this.boxel === null; }
  get isOccupied() { return this.children === null && this.boxel !== null; }

  /** Assign one Boxel (or null for empty) to the whole cell and drop any subtree. */
  assign(boxel) {
    if (boxel !== null && !(boxel instanceof Boxel))
      throw new TypeError('Cell assignment must be a Boxel or null');
    this.boxel = boxel;
    this.children = null;
    return this;
  }

  /**
   * Make a uniform cell mixed and return its eight octant slots. A null slot
   * still holds the inherited Boxel (`this.boxel`); a non-null slot is the
   * child cell that differs.
   */
  split() {
    if (!this.children) this.children = [null, null, null, null, null, null, null, null];
    return this.children;
  }

  /** Collapse eight uniform octants that hold one Boxel into this cell. */
  collapse() {
    const children = this.children;
    if (!children) return false;
    const inherited = this.boxel;
    let anyNull = false;
    let boxel = null;
    let found = false;
    for (let index = 0; index < 8; index++) {
      const child = children[index];
      if (child === null) {
        anyNull = true;
        continue;
      }
      if (child.children !== null) return false;
      const value = child.boxel;
      if (sameBoxel(value, inherited)) {
        children[index] = null;
        anyNull = true;
        continue;
      }
      if (!found) {
        boxel = value;
        found = true;
      } else if (!sameBoxel(value, boxel)) {
        return false;
      }
    }
    if (anyNull) {
      if (found) return false;
      this.children = null;
      return true;
    }
    this.boxel = boxel;
    this.children = null;
    return true;
  }

  /** A child octant cell that inherits this cell's Boxel. */
  #child(index, half) {
    return new OctreeCell(
      this.level - 1,
      this.minX + ((index & 1) ? half : 0),
      this.minY + ((index & 2) ? half : 0),
      this.minZ + ((index & 4) ? half : 0),
      this.boxel
    );
  }

  /**
   * Assign boxel to the intersection of this cell with a Planck box
   * [minX, maxX) x [minY, maxY) x [minZ, maxZ). Returns true when any
   * Planck inside this cell changed its assigned boxel.
   */
  assignBox(minX, minY, minZ, maxX, maxY, maxZ, boxel) {
    const size = this.size;
    const x0 = this.minX;
    const y0 = this.minY;
    const z0 = this.minZ;
    if (maxX <= x0 || minX >= x0 + size || maxY <= y0 || minY >= y0 + size
      || maxZ <= z0 || minZ >= z0 + size) return false;
    const children = this.children;
    if (children === null && sameBoxel(this.boxel, boxel)) return false;
    if (minX <= x0 && x0 + size <= maxX && minY <= y0 && y0 + size <= maxY
      && minZ <= z0 && z0 + size <= maxZ) {
      this.boxel = boxel;
      this.children = null;
      return true;
    }
    const slots = children === null ? this.split() : children;
    const half = size >> 1;
    const hx = x0 + half;
    const hy = y0 + half;
    const hz = z0 + half;
    const ix0 = minX < hx ? 0 : 1;
    const ix1 = maxX > hx ? 1 : 0;
    const iy0 = minY < hy ? 0 : 2;
    const iy1 = maxY > hy ? 2 : 0;
    const iz0 = minZ < hz ? 0 : 4;
    const iz1 = maxZ > hz ? 4 : 0;
    let changed = false;
    for (let iz = iz0; iz <= iz1; iz += 4) {
      for (let iy = iy0; iy <= iy1; iy += 2) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const index = ix + iy + iz;
          let child = slots[index];
          if (child === null) {
            if (sameBoxel(this.boxel, boxel)) continue;
            child = this.#child(index, half);
            slots[index] = child;
          }
          if (child.assignBox(minX, minY, minZ, maxX, maxY, maxZ, boxel)) changed = true;
        }
      }
    }
    if (changed) this.collapse();
    return changed;
  }

  /**
   * Assign boxel to the one-Planck column [x, x+1) x [y0, y1) x [z, z+1)
   * inside this cell. Returns true when any Planck changed its boxel.
   */
  assignColumn(x, z, y0, y1, boxel) {
    const size = this.size;
    const cx = this.minX;
    const cz = this.minZ;
    if (x < cx || x >= cx + size || z < cz || z >= cz + size) return false;
    const cy = this.minY;
    if (y1 <= cy || y0 >= cy + size) return false;
    const children = this.children;
    if (children === null && sameBoxel(this.boxel, boxel)) return false;
    if (size === 1) {
      this.boxel = boxel;
      return true;
    }
    const slots = children === null ? this.split() : children;
    const half = size >> 1;
    const ixI = x >= cx + half ? 1 : 0;
    const izI = z >= cz + half ? 4 : 0;
    const hy = cy + half;
    const iy0 = y0 < hy ? 0 : 2;
    const iy1 = y1 > hy ? 2 : 0;
    let changed = false;
    for (let iy = iy0; iy <= iy1; iy += 2) {
      const index = ixI + iy + izI;
      let child = slots[index];
      if (child === null) {
        if (sameBoxel(this.boxel, boxel)) continue;
        child = this.#child(index, half);
        slots[index] = child;
      }
      if (child.assignColumn(x, z, y0, y1, boxel)) changed = true;
    }
    if (changed) this.collapse();
    return changed;
  }

  /**
   * Assign a two-layer one-Planck column: [x, x+1) x [y0, lowerEnd) x [z, z+1)
   * holds lowerBoxel and [lowerEnd, y1) holds upperBoxel. One descent serves
   * both layers. Returns true when any Planck changed its boxel.
   */
  assignColumnLayers(x, z, y0, lowerEnd, y1, lowerBoxel, upperBoxel) {
    const size = this.size;
    const cx = this.minX;
    const cz = this.minZ;
    if (x < cx || x >= cx + size || z < cz || z >= cz + size) return false;
    const cy = this.minY;
    if (y1 <= cy || y0 >= cy + size) return false;
    if (this.children === null) {
      // A uniform cell is untouched when it already holds the right Boxel.
      if (y1 <= lowerEnd) {
        if (sameBoxel(this.boxel, lowerBoxel)) return false;
      } else if (y0 >= lowerEnd) {
        if (sameBoxel(this.boxel, upperBoxel)) return false;
      } else if (sameBoxel(this.boxel, lowerBoxel) && sameBoxel(lowerBoxel, upperBoxel)) {
        return false;
      }
    }
    if (size === 1) {
      this.boxel = cy < lowerEnd ? lowerBoxel : upperBoxel;
      return true;
    }
    const slots = this.children === null ? this.split() : this.children;
    const half = size >> 1;
    const ixI = x >= cx + half ? 1 : 0;
    const izI = z >= cz + half ? 4 : 0;
    const hy = cy + half;
    const iy0 = y0 < hy ? 0 : 2;
    const iy1 = y1 > hy ? 2 : 0;
    let changed = false;
    for (let iy = iy0; iy <= iy1; iy += 2) {
      const index = ixI + iy + izI;
      let child = slots[index];
      if (child === null) {
        const inherited = this.boxel;
        const octY = cy + (iy ? half : 0);
        const octEnd = octY + half;
        let unchanged;
        if (octEnd <= lowerEnd) unchanged = sameBoxel(inherited, lowerBoxel);
        else if (octY >= lowerEnd) unchanged = sameBoxel(inherited, upperBoxel);
        else unchanged = sameBoxel(lowerBoxel, upperBoxel) && sameBoxel(inherited, lowerBoxel);
        if (unchanged) continue;
        child = this.#child(index, half);
        slots[index] = child;
      }
      if (child.assignColumnLayers(x, z, y0, lowerEnd, y1, lowerBoxel, upperBoxel)) changed = true;
    }
    if (changed) this.collapse();
    return changed;
  }

  /**
   * Assign two stacked Boxels to an aligned square footprint: Planck box
   * [minX, minX + size) x [y0, y1) x [minZ, minZ + size), with lowerBoxel
   * below lowerEnd and upperBoxel above it. One descent serves both layers.
   */
  assignBoxLayers(minX, minZ, size, y0, lowerEnd, y1, lowerBoxel, upperBoxel) {
    const cellSize = this.size;
    const x0 = this.minX;
    const yStart = this.minY;
    const z0 = this.minZ;
    const x1 = minX + size;
    const z1 = minZ + size;
    const yEnd = yStart + cellSize;
    if (x1 <= x0 || minX >= x0 + cellSize || z1 <= z0 || minZ >= z0 + cellSize
      || y1 <= yStart || y0 >= yEnd) return false;
    const inside = minX <= x0 && x0 + cellSize <= x1 && minZ <= z0 && z0 + cellSize <= z1;
    if (inside && yStart >= y0 && yEnd <= y1) {
      let target;
      if (yEnd <= lowerEnd) target = lowerBoxel;
      else if (yStart >= lowerEnd) target = upperBoxel;
      else if (sameBoxel(lowerBoxel, upperBoxel)) target = lowerBoxel;
      if (target !== undefined) {
        if (this.children === null && sameBoxel(this.boxel, target)) return false;
        this.boxel = target;
        this.children = null;
        return true;
      }
    }
    if (cellSize === 1) {
      const target = yStart < lowerEnd ? lowerBoxel : upperBoxel;
      if (sameBoxel(this.boxel, target)) return false;
      this.boxel = target;
      return true;
    }
    const slots = this.children === null ? this.split() : this.children;
    const half = cellSize >> 1;
    const hx = x0 + half;
    const hy = yStart + half;
    const hz = z0 + half;
    const ix0 = minX < hx ? 0 : 1;
    const ix1 = x1 > hx ? 1 : 0;
    const iy0 = y0 < hy ? 0 : 2;
    const iy1 = y1 > hy ? 2 : 0;
    const iz0 = minZ < hz ? 0 : 4;
    const iz1 = z1 > hz ? 4 : 0;
    let changed = false;
    for (let iz = iz0; iz <= iz1; iz += 4) {
      for (let iy = iy0; iy <= iy1; iy += 2) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const index = ix + iy + iz;
          let child = slots[index];
          let created = false;
          if (child === null) {
            const ox = x0 + (ix ? half : 0);
            const oy = yStart + (iy ? half : 0);
            const oz = z0 + (iz ? half : 0);
            if (minX <= ox && ox + half <= x1 && minZ <= oz && oz + half <= z1
              && oy >= y0 && oy + half <= y1) {
              let target;
              if (oy + half <= lowerEnd) target = lowerBoxel;
              else if (oy >= lowerEnd) target = upperBoxel;
              else if (lowerBoxel === upperBoxel) target = lowerBoxel;
              if (target !== undefined && sameBoxel(this.boxel, target)) continue;
            }
            child = this.#child(index, half);
            slots[index] = child;
            created = true;
          }
          if (child.assignBoxLayers(minX, minZ, size, y0, lowerEnd, y1, lowerBoxel, upperBoxel)) {
            changed = true;
          } else if (created && child.children === null && sameBoxel(child.boxel, this.boxel)) {
            slots[index] = null;
          }
        }
      }
    }
    this.collapse();
    return changed;
  }

  /** Boxel of the occupied Planck at these coordinates, or null when empty. */
  boxelAt(x, y, z) {
    let node = this;
    for (;;) {
      const children = node.children;
      if (children === null) return node.boxel;
      const size = node.size;
      const half = size >> 1;
      const index = (x >= node.minX + half ? 1 : 0)
        + (y >= node.minY + half ? 2 : 0)
        + (z >= node.minZ + half ? 4 : 0);
      const child = children[index];
      if (child === null) return node.boxel;
      node = child;
    }
  }

  /** Visit every occupied uniform cell with plain integers: visit(level, x, y, z, boxel). */
  forEachUniformCellRaw(visit) {
    if (this.children === null) {
      if (this.boxel !== null) visit(this.level, this.minX, this.minY, this.minZ, this.boxel);
      return;
    }
    const children = this.children;
    const half = this.size >> 1;
    const level = this.level - 1;
    for (let index = 0; index < 8; index++) {
      const child = children[index];
      if (child !== null) child.forEachUniformCellRaw(visit);
      else if (this.boxel !== null) {
        visit(
          level,
          this.minX + ((index & 1) ? half : 0),
          this.minY + ((index & 2) ? half : 0),
          this.minZ + ((index & 4) ? half : 0),
          this.boxel
        );
      }
    }
  }

  /** Visit every maximal uniform occupied cell below this node. */
  forEachUniformCell(visit) {
    if (this.children === null) {
      if (this.boxel !== null) visit(this);
      return;
    }
    const children = this.children;
    const half = this.size >> 1;
    for (let index = 0; index < 8; index++) {
      const child = children[index];
      if (child !== null) child.forEachUniformCell(visit);
      else if (this.boxel !== null) visit(this.#child(index, half));
    }
  }

  /** Visit occupied uniform cells that intersect a Planck box with plain integers. */
  forEachUniformCellInRaw(bounds, visit) {
    const size = this.size;
    const x0 = this.minX;
    const y0 = this.minY;
    const z0 = this.minZ;
    if (bounds.maxX <= x0 || bounds.minX >= x0 + size
      || bounds.maxY <= y0 || bounds.minY >= y0 + size
      || bounds.maxZ <= z0 || bounds.minZ >= z0 + size) return;
    if (this.children === null) {
      if (this.boxel !== null) visit(this.level, x0, y0, z0, this.boxel);
      return;
    }
    const children = this.children;
    const half = size >> 1;
    const level = this.level - 1;
    for (let index = 0; index < 8; index++) {
      const child = children[index];
      if (child !== null) {
        child.forEachUniformCellInRaw(bounds, visit);
        continue;
      }
      if (this.boxel === null) continue;
      const cx = x0 + ((index & 1) ? half : 0);
      const cy = y0 + ((index & 2) ? half : 0);
      const cz = z0 + ((index & 4) ? half : 0);
      if (bounds.maxX <= cx || bounds.minX >= cx + half
        || bounds.maxY <= cy || bounds.minY >= cy + half
        || bounds.maxZ <= cz || bounds.minZ >= cz + half) continue;
      visit(level, cx, cy, cz, this.boxel);
    }
  }

  /** Visit occupied uniform cells below this node that intersect a Planck box. */
  forEachUniformCellIn(bounds, visit) {
    const size = this.size;
    const x0 = this.minX;
    const y0 = this.minY;
    const z0 = this.minZ;
    if (bounds.maxX <= x0 || bounds.minX >= x0 + size
      || bounds.maxY <= y0 || bounds.minY >= y0 + size
      || bounds.maxZ <= z0 || bounds.minZ >= z0 + size) return;
    if (this.children === null) {
      if (this.boxel !== null) visit(this);
      return;
    }
    const children = this.children;
    const half = size >> 1;
    for (let index = 0; index < 8; index++) {
      const child = children[index];
      if (child !== null) {
        child.forEachUniformCellIn(bounds, visit);
        continue;
      }
      if (this.boxel === null) continue;
      const cx = x0 + ((index & 1) ? half : 0);
      const cy = y0 + ((index & 2) ? half : 0);
      const cz = z0 + ((index & 4) ? half : 0);
      if (bounds.maxX <= cx || bounds.minX >= cx + half
        || bounds.maxY <= cy || bounds.minY >= cy + half
        || bounds.maxZ <= cz || bounds.minZ >= cz + half) continue;
      visit(this.#child(index, half));
    }
  }
}
