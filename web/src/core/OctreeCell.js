/**
 * OctreeCell — one node of the fractal octal occupancy grid.
 *
 * A cell is either uniform with one assigned Boxel (children === null) or
 * mixed with exactly eight child cells. An empty cell holds no Boxel:
 * boxel === null. The same class is used at every level, so the grid is
 * fractal. A cell collapses back to one uniform Boxel as soon as its eight
 * children are uniform and equal.
 */
import { OCTREE_CHILDREN } from './constants.js';
import { Boxel } from './Boxel.js';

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

  /** Split a uniform cell into its eight child cells. */
  split() {
    if (!this.children) {
      this.children = [];
      for (let index = 0; index < OCTREE_CHILDREN; index++)
        this.children.push(new OctreeCell(this.address.child(index), this.boxel));
    }
    return this.children;
  }

  /** Collapse eight uniform equal children into this cell. */
  collapse() {
    if (!this.children) return false;
    const first = this.children[0];
    if (first.children) return false;
    const equal = this.children.every(child => !child.children && sameBoxel(child.boxel, first.boxel));
    if (!equal) return false;
    this.boxel = first.boxel;
    this.children = null;
    return true;
  }

  /**
   * Assign boxel to the intersection of this cell with a Planck box
   * [minX, maxX) x [minY, maxY) x [minZ, maxZ). Returns true when any
   * Planck inside this cell changed its assigned boxel.
   */
  assignBox(minX, minY, minZ, maxX, maxY, maxZ, boxel) {
    const address = this.address;
    if (maxX <= address.minX || minX >= address.maxX
      || maxY <= address.minY || minY >= address.maxY
      || maxZ <= address.minZ || minZ >= address.maxZ) return false;
    if (this.children === null && sameBoxel(this.boxel, boxel)) return false;
    if (minX <= address.minX && address.maxX <= maxX
      && minY <= address.minY && address.maxY <= maxY
      && minZ <= address.minZ && address.maxZ <= maxZ) {
      this.assign(boxel);
      return true;
    }
    let changed = false;
    for (const child of this.split())
      if (child.assignBox(minX, minY, minZ, maxX, maxY, maxZ, boxel)) changed = true;
    if (changed) this.collapse();
    return changed;
  }

  /** Boxel of the occupied Planck at these coordinates, or null when empty. */
  boxelAt(x, y, z) {
    const address = this.address;
    if (!address.contains(x, y, z)) throw new RangeError('Planck address is outside this cell');
    if (this.children === null) return this.boxel;
    const half = address.size / 2;
    const index = (x >= address.minX + half ? 1 : 0)
      + (y >= address.minY + half ? 2 : 0)
      + (z >= address.minZ + half ? 4 : 0);
    return this.children[index].boxelAt(x, y, z);
  }

  /** Visit every maximal uniform occupied cell below this node. */
  forEachUniformCell(visit) {
    if (this.children === null) {
      if (this.boxel !== null) visit(this);
      return;
    }
    for (const child of this.children) child.forEachUniformCell(visit);
  }

  /** Visit occupied uniform cells below this node that intersect a Planck box. */
  forEachUniformCellIn(bounds, visit) {
    const address = this.address;
    if (bounds.maxX <= address.minX || bounds.minX >= address.maxX
      || bounds.maxY <= address.minY || bounds.minY >= address.maxY
      || bounds.maxZ <= address.minZ || bounds.minZ >= address.maxZ) return;
    if (this.children === null) {
      if (this.boxel !== null) visit(this);
      return;
    }
    for (const child of this.children) child.forEachUniformCellIn(bounds, visit);
  }
}
