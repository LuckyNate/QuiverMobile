/**
 * MixelPacker — greedy packing of a PlanckPartition into Mixels.
 *
 * The packer reads every maximal uniform occupied octree cell of the
 * partition and groups the cells by material (Boxel colour), so octree
 * levels do not split a block of one material.
 *
 * For each material the packer keeps the still unclaimed cells in a sparse
 * octree of full cubes, which answers "is this box fully covered?" and
 * carves a finished prism out in one pass. It takes the largest remaining
 * cube as a seed (ties: y, then z, then x) and grows each face of the prism
 * as far as the unclaimed material reaches, in the order +X, -X, +Z, -Z,
 * +Y, -Y, again and again while any face grows. The face reach is found by
 * a doubling and halving search on the covered predicate, so a long face
 * needs only a few probes. A slab may cut through coarser cubes: they
 * split, and the prism takes the part it covers. When no face grows, the
 * prism is one Mixel and leaves the tree. The largest covered volumes win,
 * so the fewest Mixels are drawn; the smallest Mixel is a single leftover
 * Boxel. Every occupied Planck ends in exactly one Mixel.
 */
import { CellAddress } from './CellAddress.js';
import { Mixel } from './Mixel.js';

const EMPTY_SLOTS = () => [null, null, null, null, null, null, null, null];
const makeNode = (level, x, y, z, full, minLevel) => ({
  level,
  size: 1 << level,
  x,
  y,
  z,
  full,
  children: null,
  minLevel,
  active: true
});

/**
 * Sparse octree of full cubes, aligned to each cube level in Planck space.
 * The cubes live in a small forest of aligned roots, so cells on both
 * sides of the origin (or across Spans) still share one structure.
 * Input cells are flat quadruples: level, x, y, z (Planck minimum corner).
 */
class CellOctree {
  constructor(cells) {
    let maxLevel = 0;
    for (let p = 0; p < cells.length; p += 4) {
      if (cells[p] > maxLevel) maxLevel = cells[p];
    }
    this.level = maxLevel;
    this.size = 1 << maxLevel;
    this.buckets = [];
    for (let level = 0; level <= maxLevel; level++) this.buckets.push([]);

    const rootSize = this.size;
    let minI = Infinity;
    let maxI = -Infinity;
    let minJ = Infinity;
    let maxJ = -Infinity;
    let minK = Infinity;
    let maxK = -Infinity;
    for (let p = 0; p < cells.length; p += 4) {
      const i = Math.floor(cells[p + 1] / rootSize);
      const j = Math.floor(cells[p + 2] / rootSize);
      const k = Math.floor(cells[p + 3] / rootSize);
      if (i < minI) minI = i;
      if (i > maxI) maxI = i;
      if (j < minJ) minJ = j;
      if (j > maxJ) maxJ = j;
      if (k < minK) minK = k;
      if (k > maxK) maxK = k;
    }
    this.baseI = minI;
    this.baseJ = minJ;
    this.baseK = minK;
    this.spanI = maxI - minI + 1;
    this.spanJ = maxJ - minJ + 1;
    this.spanK = maxK - minK + 1;
    const volume = this.spanI * this.spanJ * this.spanK;
    this.dense = volume <= 1 << 20;
    this.roots = this.dense ? new Array(volume).fill(null) : new Map();
    this.liveRoots = 0;

    for (let p = 0; p < cells.length; p += 4) {
      const level = cells[p];
      const x = cells[p + 1];
      const y = cells[p + 2];
      const z = cells[p + 3];
      const i = Math.floor(x / rootSize) - minI;
      const j = Math.floor(y / rootSize) - minJ;
      const k = Math.floor(z / rootSize) - minK;
      const index = i + this.spanI * (j + this.spanJ * k);
      let root = this.#getRoot(index);
      if (!root) {
        root = makeNode(maxLevel, (i + minI) * rootSize, (j + minJ) * rootSize, (k + minK) * rootSize, false, Infinity);
        this.#setRoot(index, root);
        this.liveRoots++;
      }
      this.#add(root, level, x, y, z);
    }
  }

  #getRoot(index) {
    return this.dense ? this.roots[index] : this.roots.get(index);
  }

  #setRoot(index, value) {
    if (this.dense) this.roots[index] = value;
    else if (value === null) this.roots.delete(index);
    else this.roots.set(index, value);
  }

  /** True when no cube is left. */
  get empty() { return this.liveRoots === 0; }

  /** True when the half-open box lies fully inside the remaining cubes. */
  isCovered(minX, minY, minZ, maxX, maxY, maxZ) {
    const shift = this.level;
    const rootSize = this.size;
    const baseI = this.baseI;
    const baseJ = this.baseJ;
    const baseK = this.baseK;
    const maxI = baseI + this.spanI - 1;
    const maxJ = baseJ + this.spanJ - 1;
    const maxK = baseK + this.spanK - 1;
    const i0 = minX >> shift;
    const i1 = (maxX - 1) >> shift;
    const j0 = minY >> shift;
    const j1 = (maxY - 1) >> shift;
    const k0 = minZ >> shift;
    const k1 = (maxZ - 1) >> shift;
    if (i0 < baseI || i1 > maxI || j0 < baseJ || j1 > maxJ || k0 < baseK || k1 > maxK) return false;
    for (let k = k0; k <= k1; k++) {
      const kk = (k - baseK) * this.spanJ;
      for (let j = j0; j <= j1; j++) {
        const base = this.spanI * (kk + j - baseJ);
        for (let i = i0; i <= i1; i++) {
          const root = this.dense
            ? this.roots[base + i - baseI]
            : this.roots.get(base + i - baseI);
          if (!root || !this.#covered(root, minX, minY, minZ, maxX, maxY, maxZ)) return false;
        }
      }
    }
    return true;
  }

  /** Remove a covered half-open box from the forest, splitting cubes it cuts. */
  remove(minX, minY, minZ, maxX, maxY, maxZ) {
    const shift = this.level;
    const rootSize = this.size;
    const baseI = this.baseI;
    const baseJ = this.baseJ;
    const baseK = this.baseK;
    const maxI = baseI + this.spanI - 1;
    const maxJ = baseJ + this.spanJ - 1;
    const maxK = baseK + this.spanK - 1;
    let i0 = minX >> shift;
    let i1 = (maxX - 1) >> shift;
    let j0 = minY >> shift;
    let j1 = (maxY - 1) >> shift;
    let k0 = minZ >> shift;
    let k1 = (maxZ - 1) >> shift;
    if (i0 < baseI) i0 = baseI;
    if (i1 > maxI) i1 = maxI;
    if (j0 < baseJ) j0 = baseJ;
    if (j1 > maxJ) j1 = maxJ;
    if (k0 < baseK) k0 = baseK;
    if (k1 > maxK) k1 = maxK;
    for (let k = k0; k <= k1; k++) {
      const kk = (k - baseK) * this.spanJ;
      for (let j = j0; j <= j1; j++) {
        const base = this.spanI * (kk + j - baseJ);
        for (let i = i0; i <= i1; i++) {
          const index = base + i - baseI;
          const root = this.dense ? this.roots[index] : this.roots.get(index);
          if (!root) continue;
          const next = this.#remove(root, minX, minY, minZ, maxX, maxY, maxZ);
          this.#setRoot(index, next);
          if (!next) this.liveRoots--;
        }
      }
    }
  }

  /** Largest remaining full cube; ties break on y, then z, then x. */
  pickSeed() {
    for (let level = this.buckets.length - 1; level >= 0; level--) {
      const heap = this.buckets[level];
      while (heap.length > 0) {
        const node = heap[0];
        if (!node.active || !node.full || node.level !== level) {
          this.#heapPop(level);
          continue;
        }
        return node;
      }
    }
    return null;
  }

  #offer(node) {
    const heap = this.buckets[node.level];
    heap.push(node);
    let index = heap.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (CellOctree.#before(heap[parent], heap[index])) break;
      const swap = heap[parent];
      heap[parent] = heap[index];
      heap[index] = swap;
      index = parent;
    }
  }

  #heapPop(level) {
    const heap = this.buckets[level];
    const last = heap.pop();
    if (heap.length === 0) return;
    heap[0] = last;
    let index = 0;
    for (;;) {
      const left = index * 2 + 1;
      const right = left + 1;
      let first = index;
      if (left < heap.length && CellOctree.#before(heap[left], heap[first])) first = left;
      if (right < heap.length && CellOctree.#before(heap[right], heap[first])) first = right;
      if (first === index) break;
      const swap = heap[index];
      heap[index] = heap[first];
      heap[first] = swap;
      index = first;
    }
  }

  static #before(a, b) {
    const ay = a.y;
    const by = b.y;
    if (ay !== by) return ay < by;
    const az = a.z;
    const bz = b.z;
    if (az !== bz) return az < bz;
    return a.x <= b.x;
  }

  #add(node, level, x, y, z) {
    if (level < node.minLevel) node.minLevel = level;
    if (level === node.level) {
      node.full = true;
      node.children = null;
      this.#offer(node);
      return;
    }
    const half = node.size >> 1;
    const index = (x >= node.x + half ? 1 : 0)
      | (y >= node.y + half ? 2 : 0)
      | (z >= node.z + half ? 4 : 0);
    let children = node.children;
    if (!children) children = node.children = EMPTY_SLOTS();
    let child = children[index];
    if (!child) {
      child = makeNode(
        node.level - 1,
        node.x + ((index & 1) ? half : 0),
        node.y + ((index & 2) ? half : 0),
        node.z + ((index & 4) ? half : 0),
        false,
        Infinity
      );
      children[index] = child;
    }
    if (!child.full) this.#add(child, level, x, y, z);
  }

  #covered(node, minX, minY, minZ, maxX, maxY, maxZ) {
    const size = node.size;
    const x = node.x;
    const y = node.y;
    const z = node.z;
    if (x >= maxX || x + size <= minX || y >= maxY || y + size <= minY
      || z >= maxZ || z + size <= minZ) return true;
    if (node.full) return true;
    const children = node.children;
    if (!children) return false;
    const half = size >> 1;
    for (let index = 0; index < 8; index++) {
      const cx = x + ((index & 1) ? half : 0);
      const cy = y + ((index & 2) ? half : 0);
      const cz = z + ((index & 4) ? half : 0);
      if (cx >= maxX || cx + half <= minX || cy >= maxY || cy + half <= minY
        || cz >= maxZ || cz + half <= minZ) continue;
      const child = children[index];
      if (!child || !this.#covered(child, minX, minY, minZ, maxX, maxY, maxZ)) return false;
    }
    return true;
  }

  #remove(node, minX, minY, minZ, maxX, maxY, maxZ) {
    if (!node) return null;
    const size = node.size;
    const x = node.x;
    const y = node.y;
    const z = node.z;
    if (x >= maxX || x + size <= minX || y >= maxY || y + size <= minY
      || z >= maxZ || z + size <= minZ) return node;
    if (x >= minX && x + size <= maxX && y >= minY && y + size <= maxY
      && z >= minZ && z + size <= maxZ) {
      this.#deactivate(node);
      return null;
    }
    if (node.full) {
      if (node.level === 0) {
        node.active = false;
        return null;
      }
      node.active = false;
      const half = size >> 1;
      const originalLevel = node.minLevel;
      const children = new Array(8);
      for (let index = 0; index < 8; index++) {
        children[index] = makeNode(
          node.level - 1,
          x + ((index & 1) ? half : 0),
          y + ((index & 2) ? half : 0),
          z + ((index & 4) ? half : 0),
          true,
          originalLevel
        );
        this.#offer(children[index]);
      }
      node = makeNode(node.level, x, y, z, false, originalLevel);
      node.children = children;
    }
    const oldChildren = node.children;
    if (!oldChildren) {
      node.active = false;
      return null;
    }
    let empty = 0;
    let full = 0;
    let anyFull = null;
    let minLevel = Infinity;
    for (let index = 0; index < 8; index++) {
      const child = this.#remove(oldChildren[index], minX, minY, minZ, maxX, maxY, maxZ);
      oldChildren[index] = child;
      if (!child) {
        empty++;
        continue;
      }
      if (child.full) {
        full++;
        anyFull = child;
      }
      if (child.minLevel < minLevel) minLevel = child.minLevel;
    }
    if (empty === 8) {
      node.active = false;
      return null;
    }
    if (full === 8) {
      for (const child of oldChildren) child.active = false;
      node.active = false;
      const collapsed = makeNode(node.level, x, y, z, true, minLevel);
      this.#offer(collapsed);
      return collapsed;
    }
    node.minLevel = minLevel;
    return node;
  }

  /** Mark a cube and every cube below it as no longer in the forest. */
  #deactivate(node) {
    if (!node) return;
    node.active = false;
    const children = node.children;
    if (children) for (const child of children) this.#deactivate(child);
  }
}

const AXIS_X = 0;
const AXIS_Y = 1;
const AXIS_Z = 2;

export class MixelPacker {
  constructor(partition, { bounds = null } = {}) {
    if (!partition || typeof partition.forEachUniformCell !== 'function')
      throw new TypeError('MixelPacker needs a PlanckPartition');
    if (bounds !== null) {
      const keys = ['minX', 'minY', 'minZ', 'maxX', 'maxY', 'maxZ'];
      for (const key of keys) {
        if (!Number.isInteger(bounds[key])) throw new TypeError('MixelPacker bounds must be integers');
      }
      if (bounds.minX >= bounds.maxX || bounds.minY >= bounds.maxY || bounds.minZ >= bounds.maxZ)
        throw new RangeError('MixelPacker bounds must be non-empty');
    }
    this.partition = partition;
    this.bounds = bounds;
  }

  /** Pack occupied Plancks, or only those inside the bounds, into Mixels. */
  pack() {
    const groups = new Map();
    if (this.bounds) {
      const b = this.bounds;
      this.partition.forEachUniformCellInRaw(
        b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ,
        (level, x, y, z, boxel) => this.#collect(groups, level, x, y, z, boxel)
      );
    } else {
      this.partition.forEachUniformCellRaw(
        (level, x, y, z, boxel) => this.#collect(groups, level, x, y, z, boxel)
      );
    }

    const mixels = [];
    for (const [colour, cells] of groups) {
      const remaining = new CellOctree(cells);
      while (!remaining.empty) {
        const seed = remaining.pickSeed();
        const step = seed.size;
        const prism = {
          minX: seed.x,
          minY: seed.y,
          minZ: seed.z,
          width: step,
          height: step,
          length: step
        };
        this.#grow(prism, step, remaining);
        remaining.remove(
          prism.minX, prism.minY, prism.minZ,
          prism.minX + prism.width, prism.minY + prism.height, prism.minZ + prism.length
        );
        mixels.push(new Mixel(
          CellAddress.planck(prism.minX, prism.minY, prism.minZ),
          prism.width,
          prism.height,
          prism.length,
          colour
        ));
      }
    }

    mixels.sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
    return mixels;
  }

  /** Add one visited uniform cell to its colour group, clipped to the bounds. */
  #collect(groups, level, x, y, z, boxel) {
    const colour = boxel.colour;
    let cells = groups.get(colour);
    if (!cells) {
      cells = [];
      groups.set(colour, cells);
    }
    if (!this.bounds) {
      cells.push(level, x, y, z);
      return;
    }
    this.#addClipped(cells, level, x, y, z);
  }

  #addClipped(cells, level, x, y, z) {
    const b = this.bounds;
    const size = 1 << level;
    if (x >= b.minX && x + size <= b.maxX && y >= b.minY && y + size <= b.maxY
      && z >= b.minZ && z + size <= b.maxZ) {
      cells.push(level, x, y, z);
      return;
    }
    if (x + size <= b.minX || x >= b.maxX || y + size <= b.minY || y >= b.maxY
      || z + size <= b.minZ || z >= b.maxZ) return;
    if (level === 0) {
      cells.push(0, x, y, z);
      return;
    }
    const half = size >> 1;
    const childLevel = level - 1;
    for (let index = 0; index < 8; index++) {
      this.#addClipped(
        cells,
        childLevel,
        x + ((index & 1) ? half : 0),
        y + ((index & 2) ? half : 0),
        z + ((index & 4) ? half : 0)
      );
    }
  }

  /** Covered probe of one slab growing out of the prism on an axis and sign. */
  #probe(remaining, axis, sign, amount, prism) {
    const minX = prism.minX;
    const minY = prism.minY;
    const minZ = prism.minZ;
    const maxX = minX + prism.width;
    const maxY = minY + prism.height;
    const maxZ = minZ + prism.length;
    if (axis === AXIS_X) {
      return sign > 0
        ? remaining.isCovered(maxX, minY, minZ, maxX + amount, maxY, maxZ)
        : remaining.isCovered(minX - amount, minY, minZ, minX, maxY, maxZ);
    }
    if (axis === AXIS_Y) {
      return sign > 0
        ? remaining.isCovered(minX, maxY, minZ, maxX, maxY + amount, maxZ)
        : remaining.isCovered(minX, minY - amount, minZ, maxX, minY, maxZ);
    }
    return sign > 0
      ? remaining.isCovered(minX, minY, maxZ, maxX, maxY, maxZ + amount)
      : remaining.isCovered(minX, minY, minZ - amount, maxX, maxY, minZ);
  }

  /**
   * How far one face can grow: doubling while covered, halving when the
   * seed step is already blocked, then a binary search for the last covered
   * amount.
   */
  #maxAmount(remaining, axis, sign, step, prism) {
    let good = 0;
    let bad = 0;
    if (this.#probe(remaining, axis, sign, step, prism)) {
      good = step;
      let amount = step * 2;
      for (;;) {
        if (this.#probe(remaining, axis, sign, amount, prism)) {
          good = amount;
          amount *= 2;
        } else {
          bad = amount;
          break;
        }
        if (amount > 1 << 22) {
          bad = amount;
          break;
        }
      }
    } else {
      bad = step;
      for (let amount = step >> 1; amount >= 1; amount >>= 1) {
        if (this.#probe(remaining, axis, sign, amount, prism)) {
          good = amount;
          break;
        }
        bad = amount;
      }
      if (good === 0) return 0;
    }
    while (bad - good > 1) {
      const mid = (good + bad) >> 1;
      if (this.#probe(remaining, axis, sign, mid, prism)) good = mid;
      else bad = mid;
    }
    return good;
  }

  /** Grow the prism until no face reaches more unclaimed material. */
  #grow(prism, step, remaining) {
    let grown = true;
    while (grown) {
      grown = false;
      let amount = this.#maxAmount(remaining, AXIS_X, 1, step, prism);
      if (amount > 0) { prism.width += amount; grown = true; }
      amount = this.#maxAmount(remaining, AXIS_X, -1, step, prism);
      if (amount > 0) { prism.minX -= amount; prism.width += amount; grown = true; }
      amount = this.#maxAmount(remaining, AXIS_Z, 1, step, prism);
      if (amount > 0) { prism.length += amount; grown = true; }
      amount = this.#maxAmount(remaining, AXIS_Z, -1, step, prism);
      if (amount > 0) { prism.minZ -= amount; prism.length += amount; grown = true; }
      amount = this.#maxAmount(remaining, AXIS_Y, 1, step, prism);
      if (amount > 0) { prism.height += amount; grown = true; }
      amount = this.#maxAmount(remaining, AXIS_Y, -1, step, prism);
      if (amount > 0) { prism.minY -= amount; prism.height += amount; grown = true; }
    }
  }
}
