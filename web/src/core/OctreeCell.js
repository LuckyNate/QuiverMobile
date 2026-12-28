/**
 * OctreeCell — one node of the fractal octal occupancy grid.
 *
 * A cell is either uniform with one assigned Volume (children === null) or
 * mixed with exactly eight child cells. The same class is used at every
 * level, so the grid is fractal. A cell collapses back to one uniform
 * volume as soon as its eight children are uniform and equal.
 */
import { OCTREE_CHILDREN } from './constants.js';
import { Volume } from './Volume.js';

export class OctreeCell {
  constructor(address, volume = Volume.EMPTY) {
    this.address = address;
    this.volume = volume;
    this.children = null;
  }

  get level() { return this.address.level; }
  get isUniform() { return this.children === null; }
  get isEmpty() { return this.children === null && this.volume.isEmpty; }
  get isSolid() { return this.children === null && this.volume.isSolid; }

  /** Assign one Volume to the whole cell and drop any subtree. */
  assign(volume) {
    if (!(volume instanceof Volume)) throw new TypeError('Cell assignment must be a Volume');
    this.volume = volume;
    this.children = null;
    return this;
  }

  /** Split a uniform cell into its eight child cells. */
  split() {
    if (!this.children) {
      this.children = [];
      for (let index = 0; index < OCTREE_CHILDREN; index++)
        this.children.push(new OctreeCell(this.address.child(index), this.volume));
    }
    return this.children;
  }

  /** Collapse eight uniform equal children into this cell. */
  collapse() {
    if (!this.children) return false;
    const first = this.children[0];
    if (first.children) return false;
    const equal = this.children.every(child => !child.children && child.volume.equals(first.volume));
    if (!equal) return false;
    this.volume = first.volume;
    this.children = null;
    return true;
  }

  /**
   * Assign volume to the intersection of this cell with a Planck box
   * [minX, maxX) x [minY, maxY) x [minZ, maxZ). Returns true when any
   * Planck inside this cell changed its assigned volume.
   */
  assignBox(minX, minY, minZ, maxX, maxY, maxZ, volume) {
    const address = this.address;
    if (maxX <= address.minX || minX >= address.maxX
      || maxY <= address.minY || minY >= address.maxY
      || maxZ <= address.minZ || minZ >= address.maxZ) return false;
    if (this.children === null && this.volume.equals(volume)) return false;
    if (minX <= address.minX && address.maxX <= maxX
      && minY <= address.minY && address.maxY <= maxY
      && minZ <= address.minZ && address.maxZ <= maxZ) {
      this.assign(volume);
      return true;
    }
    let changed = false;
    for (const child of this.split())
      if (child.assignBox(minX, minY, minZ, maxX, maxY, maxZ, volume)) changed = true;
    if (changed) this.collapse();
    return changed;
  }

  /** Assigned Volume at one Planck coordinate inside this cell. */
  volumeAt(x, y, z) {
    const address = this.address;
    if (!address.contains(x, y, z)) throw new RangeError('Planck address is outside this cell');
    if (this.children === null) return this.volume;
    const half = address.size / 2;
    const index = (x >= address.minX + half ? 1 : 0)
      + (y >= address.minY + half ? 2 : 0)
      + (z >= address.minZ + half ? 4 : 0);
    return this.children[index].volumeAt(x, y, z);
  }

  /** Visit every maximal uniform solid cell below this node. */
  forEachUniformCell(visit) {
    if (this.children === null) {
      if (this.volume.isSolid) visit(this);
      return;
    }
    for (const child of this.children) child.forEachUniformCell(visit);
  }
}
