/**
 * MixelPacker — greedy packing of a PlanckPartition into Mixels.
 *
 * The packer reads every maximal uniform occupied octree cell of the
 * partition and groups the cells by material (Boxel colour), so brightness
 * differences and octree levels do not split a block of one material.
 *
 * For each material the packer keeps the still unclaimed cells, which may
 * have different octree levels. It takes the finest remaining cell as a
 * seed (ties: y, then z, then x) and grows a prism from it in steps of the
 * seed size: along +X and -X, then +Z and -Z, then +Y and -Y, again and
 * again while the whole slab of a step is inside unclaimed material. A
 * slab may cut through coarser cells: they split, and the prism takes the
 * part it covers. When no direction grows, the prism is one Mixel and its
 * cells leave the set. Every occupied Planck ends in exactly one Mixel.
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
const cellKey = (level, x, y, z) => `${level}:${x},${y},${z}`;

const disjoint = (cell, box) => {
  const size = 1 << cell.level;
  return cell.x >= box.maxX || cell.x + size <= box.minX
    || cell.y >= box.maxY || cell.y + size <= box.minY
    || cell.z >= box.maxZ || cell.z + size <= box.minZ;
};

const inside = (cell, box) => {
  const size = 1 << cell.level;
  return cell.x >= box.minX && cell.x + size <= box.maxX
    && cell.y >= box.minY && cell.y + size <= box.maxY
    && cell.z >= box.minZ && cell.z + size <= box.maxZ;
};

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
        group = { colour, remaining: new Map(), cells: [] };
        groups.set(colour, group);
      }
      const record = {
        level: address.level,
        x: address.minX,
        y: address.minY,
        z: address.minZ,
        brightness: cell.boxel.brightness
      };
      group.remaining.set(cellKey(record.level, record.x, record.y, record.z), record);
      group.cells.push(record);
    });

    const mixels = [];
    for (const group of groups.values()) {
      const remaining = group.remaining;
      while (remaining.size > 0) {
        const seed = this.#pickSeed(remaining);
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
        this.#subtract(this.#box(prism), remaining);
        mixels.push(new Mixel(
          CellAddress.planck(prism.minX, prism.minY, prism.minZ),
          prism.width,
          prism.height,
          prism.length,
          group.colour,
          this.#createTexture(group.cells, prism)
        ));
      }
    }

    mixels.sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
    return mixels;
  }

  /** Finest remaining cell; ties break on y, then z, then x. */
  #pickSeed(remaining) {
    let best = null;
    for (const cell of remaining.values()) {
      if (best === null || cell.level < best.level
        || (cell.level === best.level && (cell.y < best.y
          || (cell.y === best.y && (cell.z < best.z || (cell.z === best.z && cell.x < best.x)))))) best = cell;
    }
    return best;
  }

  #box(prism) {
    return {
      minX: prism.minX,
      minY: prism.minY,
      minZ: prism.minZ,
      maxX: prism.minX + prism.width,
      maxY: prism.minY + prism.height,
      maxZ: prism.minZ + prism.length,
      volume: prism.width * prism.height * prism.length
    };
  }

  /** True when the box lies fully inside the remaining cells. */
  #isCovered(box, remaining) {
    let overlap = 0;
    for (const cell of remaining.values()) {
      const size = 1 << cell.level;
      const x = Math.min(box.maxX, cell.x + size) - Math.max(box.minX, cell.x);
      if (x <= 0) continue;
      const y = Math.min(box.maxY, cell.y + size) - Math.max(box.minY, cell.y);
      if (y <= 0) continue;
      const z = Math.min(box.maxZ, cell.z + size) - Math.max(box.minZ, cell.z);
      if (z <= 0) continue;
      overlap += x * y * z;
      if (overlap === box.volume) return true;
    }
    return overlap === box.volume;
  }

  /** Grow the prism one step at a time while a full slab is covered. */
  #grow(prism, step, remaining) {
    const slab = (minX, minY, minZ, width, height, length) => ({
      minX,
      minY,
      minZ,
      maxX: minX + width,
      maxY: minY + height,
      maxZ: minZ + length,
      volume: width * height * length
    });
    const covered = box => this.#isCovered(box, remaining);
    let grown = true;
    while (grown) {
      grown = false;
      while (covered(slab(prism.minX + prism.width, prism.minY, prism.minZ, step, prism.height, prism.length))) {
        prism.width += step;
        grown = true;
      }
      while (covered(slab(prism.minX - step, prism.minY, prism.minZ, step, prism.height, prism.length))) {
        prism.minX -= step;
        prism.width += step;
        grown = true;
      }
      while (covered(slab(prism.minX, prism.minY, prism.minZ + prism.length, prism.width, prism.height, step))) {
        prism.length += step;
        grown = true;
      }
      while (covered(slab(prism.minX, prism.minY, prism.minZ - step, prism.width, prism.height, step))) {
        prism.minZ -= step;
        prism.length += step;
        grown = true;
      }
      while (covered(slab(prism.minX, prism.minY + prism.height, prism.minZ, prism.width, step, prism.length))) {
        prism.height += step;
        grown = true;
      }
      while (covered(slab(prism.minX, prism.minY - step, prism.minZ, prism.width, step, prism.length))) {
        prism.minY -= step;
        prism.height += step;
        grown = true;
      }
    }
  }

  /** Remove a covered box from the remaining cells, splitting cells it cuts. */
  #subtract(box, remaining) {
    const pieces = [];
    for (const [key, cell] of [...remaining]) {
      if (disjoint(cell, box)) continue;
      remaining.delete(key);
      this.#cut(cell, box, pieces);
    }
    for (const piece of pieces) remaining.set(cellKey(piece.level, piece.x, piece.y, piece.z), piece);
  }

  #cut(cell, box, out) {
    if (disjoint(cell, box)) {
      out.push(cell);
      return;
    }
    if (inside(cell, box) || cell.level === 0) return;
    const half = 1 << (cell.level - 1);
    for (let octant = 0; octant < 8; octant++) {
      this.#cut({
        level: cell.level - 1,
        x: cell.x + ((octant & 1) ? half : 0),
        y: cell.y + ((octant & 2) ? half : 0),
        z: cell.z + ((octant & 4) ? half : 0),
        brightness: cell.brightness
      }, box, out);
    }
  }

  /** Texture of the underlying Boxel brightness for one prism. */
  #createTexture(cells, prism) {
    const box = this.#box(prism);
    let level = Infinity;
    for (const cell of cells) {
      if (!disjoint(cell, box)) level = Math.min(level, cell.level);
    }
    for (;;) {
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
              brightness[tx + width * (ty + height * tz)] = MixelPacker.#brightnessAt(cells, x, y, z);
            }
          }
        }
        return new MixelTexture(width, height, length, step, brightness);
      }
      level++;
    }
  }

  static #brightnessAt(cells, x, y, z) {
    for (const cell of cells) {
      const size = 1 << cell.level;
      if (x >= cell.x && x < cell.x + size
        && y >= cell.y && y < cell.y + size
        && z >= cell.z && z < cell.z + size) return cell.brightness;
    }
    throw new RangeError('Mixel texture Planck is outside the underlying cells');
  }
}
