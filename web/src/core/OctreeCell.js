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
 * one Planck, level SPAN_BITS is a whole Span.
 */
import { Boxel } from './Boxel.js';
import { CellAddress } from './CellAddress.js';

const sameBoxel = (a, b) => a === b || (a !== null && b !== null && a.equals(b));

export class OctreeCell {
  constructor(address, boxel = null) {
    if (boxel !== null && !(boxel instanceof Boxel))
      throw new TypeError('Cell boxel must be a Boxel or null');
    this.address = address;
    this.boxel = boxel;
    this.children = null;
  }

  get level() { return this.address.level; }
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
    if (!this.children) this.children = new Array(8).fill(null);
    return this.children;
  }

  /** Collapse eight uniform octants that hold one Boxel into this cell. */
  collapse() {
    const children = this.children;
    if (!children) return false;
    const inherited = this.boxel;
    let anyInherited = false;
    let boxel = null;
    let hasBoxel = false;
    for (let index = 0; index < 8; index++) {
      const child = children[index];
      if (child === null) {
        anyInherited = true;
        continue;
      }
      if (child.children !== null) return false;
      if (sameBoxel(child.boxel, inherited)) {
        children[index] = null;
        anyInherited = true;
        continue;
      }
      if (!hasBoxel) {
        boxel = child.boxel;
        hasBoxel = true;
      } else if (!sameBoxel(boxel, child.boxel)) {
        return false;
      }
    }
    if (anyInherited) {
      if (hasBoxel) return false;
      this.children = null;
      return true;
    }
    this.boxel = boxel;
    this.children = null;
    return true;
  }

  /** Address of octant `index` inside this cell. */
  #octantAddress(index) {
    const address = this.address;
    return new CellAddress(
      address.level - 1,
      address.x * 2 + (index & 1),
      address.y * 2 + ((index >> 1) & 1),
      address.z * 2 + ((index >> 2) & 1)
    );
  }

  /** A uniform cell for an inherited octant, for visitation. */
  #octantCell(index) {
    return new OctreeCell(this.#octantAddress(index), this.boxel);
  }

  /**
   * Assign boxel to the intersection of this cell with a Planck box
   * [minX, maxX) x [minY, maxY) x [minZ, maxZ). Returns true when any
   * Planck inside this cell changed its assigned boxel.
   */
  assignBox(minX, minY, minZ, maxX, maxY, maxZ, boxel) {
    const address = this.address;
    const size = address.size;
    const x0 = address.x * size;
    const y0 = address.y * size;
    const z0 = address.z * size;
    const x1 = x0 + size;
    const y1 = y0 + size;
    const z1 = z0 + size;
    if (maxX <= x0 || minX >= x1 || maxY <= y0 || minY >= y1 || maxZ <= z0 || minZ >= z1) return false;
    const children = this.children;
    if (children === null && sameBoxel(this.boxel, boxel)) return false;
    if (minX <= x0 && x1 <= maxX && minY <= y0 && y1 <= maxY && minZ <= z0 && z1 <= maxZ) {
      this.assign(boxel);
      return true;
    }
    const slots = this.split();
    const half = size >> 1;
    const hx = x0 + half;
    const hy = y0 + half;
    const hz = z0 + half;
    const ix0 = minX < hx ? 0 : 1;
    const ix1 = maxX > hx ? 1 : 0;
    const iy0 = minY < hy ? 0 : 1;
    const iy1 = maxY > hy ? 1 : 0;
    const iz0 = minZ < hz ? 0 : 1;
    const iz1 = maxZ > hz ? 1 : 0;
    let changed = false;
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let iy = iy0; iy <= iy1; iy++) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const index = ix | (iy << 1) | (iz << 2);
          let child = slots[index];
          if (child === null) {
            if (sameBoxel(this.boxel, boxel)) continue;
            child = new OctreeCell(this.#octantAddress(index), this.boxel);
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
    const address = this.address;
    const size = address.size;
    const cx = address.x * size;
    const cz = address.z * size;
    if (x < cx || x >= cx + size || z < cz || z >= cz + size) return false;
    const cy = address.y * size;
    if (y1 <= cy || y0 >= cy + size) return false;
    if (this.children === null && sameBoxel(this.boxel, boxel)) return false;
    if (size === 1) {
      this.assign(boxel);
      return true;
    }
    const slots = this.split();
    const half = size >> 1;
    const ix = x >= cx + half ? 1 : 0;
    const iz = z >= cz + half ? 1 : 0;
    const hy = cy + half;
    const iy0 = y0 < hy ? 0 : 1;
    const iy1 = y1 > hy ? 1 : 0;
    let changed = false;
    for (let iy = iy0; iy <= iy1; iy++) {
      const index = ix | (iy << 1) | (iz << 2);
      let child = slots[index];
      if (child === null) {
        if (sameBoxel(this.boxel, boxel)) continue;
        child = new OctreeCell(this.#octantAddress(index), this.boxel);
        slots[index] = child;
      }
      if (child.assignColumn(x, z, y0, y1, boxel)) changed = true;
    }
    if (changed) this.collapse();
    return changed;
  }

  /** Boxel of the occupied Planck at these coordinates, or null when empty. */
  boxelAt(x, y, z) {
    const address = this.address;
    if (!address.contains(x, y, z)) throw new RangeError('Planck address is outside this cell');
    if (this.children === null) return this.boxel;
    const half = address.size >> 1;
    const index = (x >= address.minX + half ? 1 : 0)
      + (y >= address.minY + half ? 2 : 0)
      + (z >= address.minZ + half ? 4 : 0);
    const child = this.children[index];
    return child === null ? this.boxel : child.boxelAt(x, y, z);
  }

  /** Visit every maximal uniform occupied cell below this node. */
  forEachUniformCell(visit) {
    if (this.children === null) {
      if (this.boxel !== null) visit(this);
      return;
    }
    const children = this.children;
    for (let index = 0; index < 8; index++) {
      const child = children[index];
      if (child !== null) child.forEachUniformCell(visit);
      else if (this.boxel !== null) visit(this.#octantCell(index));
    }
  }

  /** Visit occupied uniform cells below this node that intersect a Planck box. */
  forEachUniformCellIn(bounds, visit) {
    const address = this.address;
    const size = address.size;
    const x0 = address.x * size;
    const y0 = address.y * size;
    const z0 = address.z * size;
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
      visit(this.#octantCell(index));
    }
  }
}
