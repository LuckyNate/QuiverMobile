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
const cellKey = (level, x, y, z) => `${level}:${x >> level},${y >> level},${z >> level}`;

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
    this.level = maxLevel + 2;
    this.size = 2 ** this.level;
    this.roots = new Map();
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
          children: null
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
    for (const [key, root] of [...this.roots]) {
      const next = this.#remove(root, box);
      if (next) this.roots.set(key, next);
      else this.roots.delete(key);
    }
  }

  /** Largest remaining full cube; ties break on y, then z, then x. */
  pickSeed() {
    let best = null;
    const visit = node => {
      if (!node) return;
      if (node.full) {
        if (best === null || node.level > best.level
          || (node.level === best.level && (node.y < best.y
            || (node.y === best.y && (node.z < best.z || (node.z === best.z && node.x < best.x)))))) best = node;
        return;
      }
      if (node.children) for (const child of node.children) visit(child);
    };
    for (const root of this.roots.values()) visit(root);
    return best;
  }

  #rootKey(x, y, z) {
    return `${Math.floor(x / this.size)},${Math.floor(y / this.size)},${Math.floor(z / this.size)}`;
  }

  #add(node, cell) {
    if (cell.level === node.level) {
      node.full = true;
      node.children = null;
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
        children: null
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
    if (inside(node, size, box)) return null;
    if (node.full) {
      if (node.level === 0) return null;
      const half = size >> 1;
      const children = new Array(8);
      for (let index = 0; index < 8; index++) {
        children[index] = {
          level: node.level - 1,
          x: node.x + ((index & 1) ? half : 0),
          y: node.y + ((index & 2) ? half : 0),
          z: node.z + ((index & 4) ? half : 0),
          full: true,
          children: null
        };
      }
      node = { level: node.level, x: node.x, y: node.y, z: node.z, full: false, children };
    }
    if (!node.children) return null;
    let empty = 0;
    let full = 0;
    for (let index = 0; index < 8; index++) {
      const child = this.#remove(node.children[index], box);
      node.children[index] = child;
      if (!child) empty++;
      else if (child.full) full++;
    }
    if (empty === 8) return null;
    if (full === 8) return { level: node.level, x: node.x, y: node.y, z: node.z, full: true, children: null };
    return node;
  }
}

export class MixelPacker {
  constructor(partition) {
    this.partition = partition;
  }

  /** Pack every occupied Planck of the partition into disjoint Mixels. */
  pack() {
    const groups = new Map();
    this.partition.forEachUniformCell(cell => {
      const address = cell.address;
      const colour = cell.boxel.colour;
      let group = groups.get(colour);
      if (!group) {
        group = { colour, cells: [] };
        groups.set(colour, group);
      }
      group.cells.push({
        level: address.level,
        x: address.minX,
        y: address.minY,
        z: address.minZ,
        brightness: cell.boxel.brightness
      });
    });

    const mixels = [];
    for (const group of groups.values()) {
      const brightnessByCell = new Map();
      let maxLevel = 0;
      for (const cell of group.cells) {
        brightnessByCell.set(cellKey(cell.level, cell.x, cell.y, cell.z), cell.brightness);
        maxLevel = Math.max(maxLevel, cell.level);
      }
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
        remaining.remove(this.#box(prism));
        mixels.push(new Mixel(
          CellAddress.planck(prism.minX, prism.minY, prism.minZ),
          prism.width,
          prism.height,
          prism.length,
          group.colour,
          this.#createTexture(group.cells, brightnessByCell, maxLevel, prism)
        ));
      }
    }

    mixels.sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
    return mixels;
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
  #createTexture(cells, brightnessByCell, maxLevel, prism) {
    const box = this.#box(prism);
    let finest = Infinity;
    for (const cell of cells) {
      const size = 1 << cell.level;
      if (disjoint(cell, size, box)) continue;
      finest = Math.min(finest, cell.level);
    }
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
        for (let ty = 0; ty < height; ty++) {
          for (let tz = 0; tz < length; tz++) {
            for (let tx = 0; tx < width; tx++) {
              const x = prism.minX + tx * step;
              const y = prism.minY + ty * step;
              const z = prism.minZ + tz * step;
              brightness[tx + width * (ty + height * tz)] = MixelPacker.#brightnessAt(brightnessByCell, x, y, z, startLevel, maxLevel);
            }
          }
        }
        return new MixelTexture(width, height, length, step, brightness);
      }
    }
  }

  static #brightnessAt(brightnessByCell, x, y, z, finest, maxLevel) {
    for (let level = finest; level <= maxLevel; level++) {
      const brightness = brightnessByCell.get(cellKey(level, x, y, z));
      if (brightness !== undefined) return brightness;
    }
    throw new RangeError('Mixel texture Planck is outside the underlying cells');
  }
}
