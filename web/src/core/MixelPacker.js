/**
 * MixelPacker — greedy packing of a PlanckPartition into Mixels.
 *
 * The packer reads every maximal uniform occupied octree cell of the
 * partition and groups the cells by material (Boxel colour), so brightness
 * differences and octree levels do not split a block of one material.
 *
 * For each material the packer keeps the still unclaimed cells in a sparse
 * octree of full cubes, which answers "is this box fully covered?" and
 * carves a finished prism out in one pass. It takes the finest remaining
 * cube as a seed (ties: y, then z, then x) and grows a prism from it in
 * steps of the seed size: along +X and -X, then +Z and -Z, then +Y and -Y,
 * again and again while the whole slab of a step is inside unclaimed
 * material. A slab may cut through coarser cubes: they split, and the
 * prism takes the part it covers. When no direction grows, the prism is
 * one Mixel and leaves the octree. Every occupied Planck ends in exactly
 * one Mixel.
 *
 * Each Mixel gets a texture of the underlying Boxel brightness at the
 * finest cell size of its block, one texel per step, so every boxel face
 * shows the brightness of the Boxel stored at that Planck. If that grid
 * would be too large for one texture, the step doubles until it fits and
 * each texel takes the brightness at its corner Planck.
 */
import { CellAddress } from './CellAddress.js';
import { Mixel } from './Mixel.js';
import { MixelTexture } from './MixelTexture.js';

const MAX_TEXTURE_DIMENSION = 256;
const MAX_TEXTURE_TEXELS = 1 << 18;

const disjoint = (node, size, box) => node.x >= box.maxX || node.x + size <= box.minX
  || node.y >= box.maxY || node.y + size <= box.minY
  || node.z >= box.maxZ || node.z + size <= box.minZ;

const inside = (node, size, box) => node.x >= box.minX && node.x + size <= box.maxX
  && node.y >= box.minY && node.y + size <= box.maxY
  && node.z >= box.minZ && node.z + size <= box.maxZ;

/**
 * Sparse octree of full cubes, aligned to each cube level in Planck space.
 * The cubes live in a small forest of aligned roots, so cells on both
 * sides of the origin (or across Spans) still share one structure.
 */
class CellOctree {
  constructor(cells) {
    let maxLevel = 0;
    for (const cell of cells) maxLevel = Math.max(maxLevel, cell.level);
    this.level = maxLevel;
    this.size = 2 ** this.level;
    this.roots = new Map();
    this.buckets = [];
    for (let level = 0; level <= this.level; level++) this.buckets.push([]);
    for (const cell of cells) {
      const key = this.#rootKey(cell.x, cell.y, cell.z);
      let root = this.roots.get(key);
      if (!root) {
        const i = Math.floor(cell.x / this.size);
        const j = Math.floor(cell.y / this.size);
        const k = Math.floor(cell.z / this.size);
        root = {
          level: this.level,
          x: i * this.size,
          y: j * this.size,
          z: k * this.size,
          full: false,
          children: null,
          minLevel: Infinity,
          active: true
        };
        this.roots.set(key, root);
      }
      this.#add(root, cell);
    }
  }

  /** True when no cube is left. */
  get empty() { return this.roots.size === 0; }

  /** True when the box lies fully inside the remaining cubes. */
  isCovered(box) {
    const size = this.size;
    const minI = Math.floor(box.minX / size);
    const maxI = Math.floor((box.maxX - 1) / size);
    const minJ = Math.floor(box.minY / size);
    const maxJ = Math.floor((box.maxY - 1) / size);
    const minK = Math.floor(box.minZ / size);
    const maxK = Math.floor((box.maxZ - 1) / size);
    for (let k = minK; k <= maxK; k++) {
      for (let j = minJ; j <= maxJ; j++) {
        for (let i = minI; i <= maxI; i++) {
          const root = this.roots.get(`${i},${j},${k}`);
          if (!root || !this.#covered(root, box)) return false;
        }
      }
    }
    return true;
  }

  /** Remove a covered box from the forest, splitting cubes it cuts. */
  remove(box) {
    const size = this.size;
    const minI = Math.floor(box.minX / size);
    const maxI = Math.floor((box.maxX - 1) / size);
    const minJ = Math.floor(box.minY / size);
    const maxJ = Math.floor((box.maxY - 1) / size);
    const minK = Math.floor(box.minZ / size);
    const maxK = Math.floor((box.maxZ - 1) / size);
    for (let k = minK; k <= maxK; k++) {
      for (let j = minJ; j <= maxJ; j++) {
        for (let i = minI; i <= maxI; i++) {
          const key = `${i},${j},${k}`;
          const root = this.roots.get(key);
          if (!root) continue;
          const next = this.#remove(root, box);
          if (next) this.roots.set(key, next);
          else this.roots.delete(key);
        }
      }
    }
  }

  /**
   * Smallest original cell level that overlaps a covered box. Removed cubes
   * never overlap a remaining prism, so the remaining forest still answers it.
   */
  finestLevelIn(box) {
    let best = Infinity;
    const visit = (node, size) => {
      if (!node || node.minLevel >= best) return;
      if (disjoint(node, size, box)) return;
      if (inside(node, size, box) || node.full) {
        best = Math.min(best, node.minLevel);
        return;
      }
      if (!node.children) return;
      const half = size >> 1;
      for (let index = 0; index < 8; index++) {
        const x = node.x + ((index & 1) ? half : 0);
        const y = node.y + ((index & 2) ? half : 0);
        const z = node.z + ((index & 4) ? half : 0);
        if (x >= box.maxX || x + half <= box.minX
          || y >= box.maxY || y + half <= box.minY
          || z >= box.maxZ || z + half <= box.minZ) continue;
        visit(node.children[index], half);
      }
    };
    for (const root of this.roots.values()) visit(root, this.size);
    return best;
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

  #rootKey(x, y, z) {
    return `${Math.floor(x / this.size)},${Math.floor(y / this.size)},${Math.floor(z / this.size)}`;
  }

  #offer(node) {
    const heap = this.buckets[node.level];
    heap.push(node);
    let index = heap.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (CellOctree.#before(heap[parent], heap[index])) break;
      [heap[parent], heap[index]] = [heap[index], heap[parent]];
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
      [heap[index], heap[first]] = [heap[first], heap[index]];
      index = first;
    }
  }

  static #before(a, b) {
    return a.y < b.y || (a.y === b.y && (a.z < b.z || (a.z === b.z && a.x <= b.x)));
  }

  #add(node, cell) {
    if (cell.level < node.minLevel) node.minLevel = cell.level;
    if (cell.level === node.level) {
      node.full = true;
      node.children = null;
      this.#offer(node);
      return;
    }
    const half = 1 << (node.level - 1);
    const index = (cell.x >= node.x + half ? 1 : 0)
      | (cell.y >= node.y + half ? 2 : 0)
      | (cell.z >= node.z + half ? 4 : 0);
    if (!node.children) node.children = new Array(8).fill(null);
    let child = node.children[index];
    if (!child) {
      child = {
        level: node.level - 1,
        x: node.x + ((index & 1) ? half : 0),
        y: node.y + ((index & 2) ? half : 0),
        z: node.z + ((index & 4) ? half : 0),
        full: false,
        children: null,
        minLevel: Infinity,
        active: true
      };
      node.children[index] = child;
    }
    if (!child.full) this.#add(child, cell);
  }

  #covered(node, box) {
    const size = 1 << node.level;
    if (disjoint(node, size, box)) return true;
    if (node.full) return true;
    if (!node.children) return false;
    const half = size >> 1;
    for (let index = 0; index < 8; index++) {
      const x = node.x + ((index & 1) ? half : 0);
      const y = node.y + ((index & 2) ? half : 0);
      const z = node.z + ((index & 4) ? half : 0);
      // An empty child the box never touches leaves the box covered.
      if (x >= box.maxX || x + half <= box.minX
        || y >= box.maxY || y + half <= box.minY
        || z >= box.maxZ || z + half <= box.minZ) continue;
      const child = node.children[index];
      if (!child || !this.#covered(child, box)) return false;
    }
    return true;
  }

  #remove(node, box) {
    if (!node) return null;
    const size = 1 << node.level;
    if (disjoint(node, size, box)) return node;
    if (inside(node, size, box)) {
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
        children[index] = {
          level: node.level - 1,
          x: node.x + ((index & 1) ? half : 0),
          y: node.y + ((index & 2) ? half : 0),
          z: node.z + ((index & 4) ? half : 0),
          full: true,
          children: null,
          minLevel: originalLevel,
          active: true
        };
        this.#offer(children[index]);
      }
      node = {
        level: node.level, x: node.x, y: node.y, z: node.z,
        full: false, children, minLevel: originalLevel, active: true
      };
    }
    if (!node.children) {
      node.active = false;
      return null;
    }
    let empty = 0;
    let full = 0;
    let minLevel = Infinity;
    for (let index = 0; index < 8; index++) {
      const child = this.#remove(node.children[index], box);
      node.children[index] = child;
      if (!child) {
        empty++;
        continue;
      }
      if (child.full) full++;
      if (child.minLevel < minLevel) minLevel = child.minLevel;
    }
    if (empty === 8) {
      node.active = false;
      return null;
    }
    if (full === 8) {
      for (const child of node.children) child.active = false;
      node.active = false;
      const collapsed = {
        level: node.level, x: node.x, y: node.y, z: node.z,
        full: true, children: null, minLevel, active: true
      };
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
    if (node.children) for (const child of node.children) this.#deactivate(child);
  }
}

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
    const collect = cell => {
      const address = cell.address;
      const colour = cell.boxel.colour;
      let group = groups.get(colour);
      if (!group) {
        group = { colour, cells: [] };
        groups.set(colour, group);
      }
      this.#addClippedCells(group.cells, address.level, address.minX, address.minY, address.minZ, cell.boxel.brightness);
    };
    if (this.bounds) {
      const b = this.bounds;
      this.partition.forEachUniformCellIn(b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ, collect);
    } else {
      this.partition.forEachUniformCell(collect);
    }

    const mixels = [];
    for (const group of groups.values()) {
      const levels = [];
      let maxLevel = 0;
      const firstBrightness = group.cells[0].brightness;
      let sameBrightness = true;
      for (const cell of group.cells) {
        const level = cell.level;
        let entry = levels[level];
        if (!entry) {
          entry = levels[level] = {
            map: new Map(),
            minX: Infinity, minY: Infinity, minZ: Infinity,
            maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity
          };
        }
        const qx = cell.x >> level;
        const qy = cell.y >> level;
        const qz = cell.z >> level;
        if (qx < entry.minX) entry.minX = qx;
        if (qx > entry.maxX) entry.maxX = qx;
        if (qy < entry.minY) entry.minY = qy;
        if (qy > entry.maxY) entry.maxY = qy;
        if (qz < entry.minZ) entry.minZ = qz;
        if (qz > entry.maxZ) entry.maxZ = qz;
        if (cell.brightness !== firstBrightness) sameBrightness = false;
        if (level > maxLevel) maxLevel = level;
      }
      for (const cell of group.cells) {
        const level = cell.level;
        const entry = levels[level];
        const width = entry.maxX - entry.minX + 1;
        const height = entry.maxY - entry.minY + 1;
        const key = ((cell.x >> level) - entry.minX)
          + width * (((cell.y >> level) - entry.minY)
            + height * ((cell.z >> level) - entry.minZ));
        entry.map.set(key, cell.brightness);
      }
      const uniformBrightness = sameBrightness ? firstBrightness : null;
      const remaining = new CellOctree(group.cells);
      while (!remaining.empty) {
        const seed = remaining.pickSeed();
        const step = 1 << seed.level;
        const prism = {
          minX: seed.x,
          minY: seed.y,
          minZ: seed.z,
          width: step,
          height: step,
          length: step
        };
        this.#grow(prism, step, remaining);
        const box = this.#box(prism);
        const finest = remaining.finestLevelIn(box);
        remaining.remove(box);
        mixels.push(new Mixel(
          CellAddress.planck(prism.minX, prism.minY, prism.minZ),
          prism.width,
          prism.height,
          prism.length,
          group.colour,
          this.#createTexture(finest, levels, maxLevel, prism, uniformBrightness)
        ));
      }
    }

    mixels.sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
    return mixels;
  }

  /**
   * Add a uniform cube to a packing group, clipped to the packer bounds and
   * split into smaller aligned cubes where the bounds cut the cube.
   */
  #addClippedCells(cells, level, x, y, z, brightness) {
    const clip = (cubeLevel, cx, cy, cz) => {
      const size = 1 << cubeLevel;
      let minX = cx, maxX = cx + size;
      let minY = cy, maxY = cy + size;
      let minZ = cz, maxZ = cz + size;
      if (this.bounds) {
        minX = Math.max(minX, this.bounds.minX);
        maxX = Math.min(maxX, this.bounds.maxX);
        minY = Math.max(minY, this.bounds.minY);
        maxY = Math.min(maxY, this.bounds.maxY);
        minZ = Math.max(minZ, this.bounds.minZ);
        maxZ = Math.min(maxZ, this.bounds.maxZ);
        if (minX >= maxX || minY >= maxY || minZ >= maxZ) return;
        if (minX === cx && maxX === cx + size && minY === cy && maxY === cy + size
          && minZ === cz && maxZ === cz + size) {
          cells.push({ level: cubeLevel, x: cx, y: cy, z: cz, brightness });
          return;
        }
        if (cubeLevel === 0) {
          cells.push({ level: 0, x: cx, y: cy, z: cz, brightness });
          return;
        }
      } else {
        cells.push({ level: cubeLevel, x: cx, y: cy, z: cz, brightness });
        return;
      }
      const half = size >> 1;
      for (let index = 0; index < 8; index++) {
        clip(
          cubeLevel - 1,
          cx + ((index & 1) ? half : 0),
          cy + ((index & 2) ? half : 0),
          cz + ((index & 4) ? half : 0)
        );
      }
    };
    clip(level, x, y, z);
  }

  #box(prism) {
    return {
      minX: prism.minX,
      minY: prism.minY,
      minZ: prism.minZ,
      maxX: prism.minX + prism.width,
      maxY: prism.minY + prism.height,
      maxZ: prism.minZ + prism.length
    };
  }

  /** Grow the prism by the largest covered slab until no face can grow. */
  #grow(prism, step, remaining) {
    const slab = (minX, minY, minZ, width, height, length) => ({
      minX,
      minY,
      minZ,
      maxX: minX + width,
      maxY: minY + height,
      maxZ: minZ + length
    });
    let grown = true;
    while (grown) {
      grown = false;
      let best = null;
      const consider = (box, gain, apply) => {
        if (gain <= (best ? best.gain : -1)) return;
        if (!remaining.isCovered(box)) return;
        best = { gain, apply };
      };
      for (let amount = step; amount >= 1; amount = amount === 1 ? 0 : Math.max(1, amount >> 1)) {
        consider(
          slab(prism.minX + prism.width, prism.minY, prism.minZ, amount, prism.height, prism.length),
          amount * prism.height * prism.length,
          () => { prism.width += amount; }
        );
        consider(
          slab(prism.minX - amount, prism.minY, prism.minZ, amount, prism.height, prism.length),
          amount * prism.height * prism.length,
          () => { prism.minX -= amount; prism.width += amount; }
        );
        consider(
          slab(prism.minX, prism.minY, prism.minZ + prism.length, prism.width, prism.height, amount),
          amount * prism.width * prism.height,
          () => { prism.length += amount; }
        );
        consider(
          slab(prism.minX, prism.minY, prism.minZ - amount, prism.width, prism.height, amount),
          amount * prism.width * prism.height,
          () => { prism.minZ -= amount; prism.length += amount; }
        );
        consider(
          slab(prism.minX, prism.minY + prism.height, prism.minZ, prism.width, amount, prism.length),
          amount * prism.width * prism.length,
          () => { prism.height += amount; }
        );
        consider(
          slab(prism.minX, prism.minY - amount, prism.minZ, prism.width, amount, prism.length),
          amount * prism.width * prism.length,
          () => { prism.minY -= amount; prism.height += amount; }
        );
      }
      if (best) {
        best.apply();
        grown = true;
      }
    }
  }

  /** Texture of the underlying Boxel brightness for one prism. */
  #createTexture(finest, levels, maxLevel, prism, uniformBrightness = null) {
    if (!Number.isFinite(finest)) throw new RangeError('Mixel prism has no underlying cells');
    let startLevel = finest;
    while (startLevel > 0) {
      const step = 2 ** startLevel;
      if (prism.minX % step === 0 && prism.minY % step === 0 && prism.minZ % step === 0) break;
      startLevel--;
    }
    for (let level = startLevel; ; level++) {
      const step = 2 ** level;
      const width = Math.ceil(prism.width / step);
      const height = Math.ceil(prism.height / step);
      const length = Math.ceil(prism.length / step);
      if (width <= MAX_TEXTURE_DIMENSION && height <= MAX_TEXTURE_DIMENSION
        && length <= MAX_TEXTURE_DIMENSION && width * height * length <= MAX_TEXTURE_TEXELS) {
        const brightness = new Uint8Array(width * height * length);
        if (uniformBrightness !== null) {
          brightness.fill(uniformBrightness);
        } else {
          for (let ty = 0; ty < height; ty++) {
            for (let tz = 0; tz < length; tz++) {
              for (let tx = 0; tx < width; tx++) {
                const x = prism.minX + tx * step;
                const y = prism.minY + ty * step;
                const z = prism.minZ + tz * step;
                brightness[tx + width * (ty + height * tz)] = MixelPacker.#brightnessAt(levels, x, y, z, startLevel, maxLevel);
              }
            }
          }
        }
        return new MixelTexture(width, height, length, step, brightness);
      }
    }
  }

  static #brightnessAt(levels, x, y, z, finest, maxLevel) {
    for (let level = finest; level <= maxLevel; level++) {
      const entry = levels[level];
      if (!entry) continue;
      const qx = (x >> level) - entry.minX;
      if (qx < 0 || qx > entry.maxX - entry.minX) continue;
      const qy = (y >> level) - entry.minY;
      if (qy < 0 || qy > entry.maxY - entry.minY) continue;
      const qz = (z >> level) - entry.minZ;
      if (qz < 0 || qz > entry.maxZ - entry.minZ) continue;
      const width = entry.maxX - entry.minX + 1;
      const height = entry.maxY - entry.minY + 1;
      const brightness = entry.map.get(qx + width * (qy + height * qz));
      if (brightness !== undefined) return brightness;
    }
    throw new RangeError('Mixel texture Planck is outside the underlying cells');
  }
}
