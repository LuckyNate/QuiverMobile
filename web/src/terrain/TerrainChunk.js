/**
 * TerrainChunk — one streamed square of the seeded heightfield, stored in the
 * Planck octree and written into the shared PlanckPartition as Boxels.
 *
 * The chunk is a quadtree of footprint nodes whose roots are aligned to the
 * Planck octree. The octree level a leaf stops at comes from its nearest
 * distance to the LOD focus (the avatar):
 *
 *   0 to 1 m      level 0   2 cm cells   (1 Planck)
 *   1 to 2 m      level 1   4 cm cells   (2 Plancks)
 *   2 to 5 m      level 2   8 cm cells   (4 Plancks)
 *   5 to 12 m     level 3   16 cm cells  (8 Plancks)
 *   12 to 24 m    level 4   32 cm cells  (16 Plancks)
 *   24 m and more level 5   64 cm cells  (32 Plancks)
 *
 * The shared grid is cubic, so a leaf's column is aligned to its own cell.
 * A leaf averages the heightmap under its footprint and snaps its top to its
 * cell size. Fine cells near the avatar match the Planck boxel resolution of
 * the avatar; each band further out doubles the cell size.
 *
 * When a biome has one ground layer (groundCoverDepth at least maxHeight),
 * LOD changes only rewrite the thin slab where the surface height changed,
 * with the same Boxel. The deep ground and collapsed octree cells stay
 * untouched. Biomes with separate cover and underground layers use the
 * general path that clears and rewrites leaf columns.
 *
 * Each leaf remembers its boxes and the chunk reports the tiles of changed
 * leaves, so mixing and drawing stay incremental.
 */
import { Boxel, MAX_BRIGHTNESS, MIN_BRIGHTNESS } from '../core/Boxel.js';
import { PLANCKS_PER_METRE } from '../core/constants.js';

export const TERRAIN_LOD_DISTANCES = Object.freeze([1, 2, 5, 12, 24].map(metres => metres * PLANCKS_PER_METRE));
/** Octree cell level used by each distance band, near to far. */
export const TERRAIN_LOD_LEVELS = Object.freeze([0, 1, 2, 3, 4, 5]);
export const TERRAIN_MAX_LOD_LEVEL = TERRAIN_LOD_LEVELS[TERRAIN_LOD_LEVELS.length - 1];

const OUT_OF_VIEW = -2;
const MIXED_BAND = -1;

/** Largest Boxel level allowed at a horizontal distance in Plancks. */
export function terrainLevelForDistance(distancePlancks) {
  for (let band = 0; band < TERRAIN_LOD_DISTANCES.length; band++) {
    if (distancePlancks <= TERRAIN_LOD_DISTANCES[band]) return TERRAIN_LOD_LEVELS[band];
  }
  return TERRAIN_MAX_LOD_LEVEL;
}

const clampBrightness = value => Math.min(MAX_BRIGHTNESS, Math.max(MIN_BRIGHTNESS, Math.round(value)));
const tileKey = (tx, tz) => `${tx},${tz}`;

/** One node of a chunk's heightfield quadtree. */
class TerrainNode {
  constructor(x, z, level) {
    this.x = x;
    this.z = z;
    this.level = level;
    this.children = null;
    this.leaf = null;
    this.applied = null;
    this.heightMin = null;
    this.heightMax = null;
    this.coverBrightness = null;
    this.undergroundBrightness = null;
    this.bandLeaf = null;
    this.flatBand = null;
    this.flatLeaf = null;
    this.solidLeaf = null;
  }
}

export class TerrainChunk {
  constructor({ cx, cz, size, biome, seed, noise, tileSize = Math.min(512, size) }) {
    if (!Number.isInteger(cx) || !Number.isInteger(cz))
      throw new TypeError('Terrain chunk coordinates must be integers');
    if (!Number.isInteger(size) || size <= 0 || (size & (size - 1)) !== 0)
      throw new RangeError('Terrain chunk size must be a positive power of two');
    if (!Number.isInteger(tileSize) || tileSize <= 0 || (tileSize & (tileSize - 1)) !== 0
      || tileSize > size || size % tileSize !== 0)
      throw new RangeError('Terrain tileSize must be a power of two that divides chunk size');
    if (!biome || typeof biome.heightAt !== 'function' || typeof biome.boxelAt !== 'function')
      throw new TypeError('TerrainChunk needs a Biome');
    if (!Number.isInteger(seed)) throw new TypeError('Terrain chunk seed must be an integer');
    if (!noise || typeof noise.fractal !== 'function')
      throw new TypeError('TerrainChunk needs shared Noise2D');
    this.cx = cx;
    this.cz = cz;
    this.size = size;
    this.tileSize = tileSize;
    this.biome = biome;
    this.seed = seed;
    this.noise = noise;
    this.minX = cx * size;
    this.minZ = cz * size;
    this.level = Math.log2(size);
    this.root = null;
    this.solid = biome.groundCoverDepth >= biome.maxHeight && biome.brightnessSize >= 32;
  }

  get maxX() { return this.minX + this.size; }
  get maxZ() { return this.minZ + this.size; }
  get minY() { return 0; }
  get maxY() { return this.biome.maxHeight; }

  /** Tile keys covered by this chunk. */
  get tileKeys() {
    const keys = [];
    for (let tz = this.minZ / this.tileSize; tz < this.maxZ / this.tileSize; tz++) {
      for (let tx = this.minX / this.tileSize; tx < this.maxX / this.tileSize; tx++) {
        keys.push(tileKey(tx, tz));
      }
    }
    return keys;
  }

  /**
   * Bring this chunk to the LOD focus. The focus is the avatar position in
   * Plancks, so every band is centred on the avatar. Returns the set of tile
   * keys that hold a changed leaf.
   */
  update(partition, { focusX, focusZ, viewDistance = Infinity } = {}) {
    if (!Number.isFinite(focusX) || !Number.isFinite(focusZ))
      throw new TypeError('Terrain focus must be finite numbers');
    if (this.root === null) this.root = new TerrainNode(this.minX, this.minZ, this.level);
    const context = { partition, focusX, focusZ, viewDistance, tiles: new Set() };
    if (this.solid) this.#syncSolid(this.root, context, null, null);
    else this.#sync(this.root, context);
    return context.tiles;
  }

  /** Compatibility wrapper: update the chunk around a focus. */
  build(partition, options = {}) {
    return this.update(partition, options);
  }

  /** Remove every Boxel of this chunk from the partition. */
  clear(partition) {
    partition.assignVolume(this.minX, 0, this.minZ, this.maxX, this.biome.maxHeight, this.maxZ, null);
    this.root = null;
    return new Set(this.tileKeys);
  }

  /** Mean top height of a footprint snapped to its own cell size. */
  #averageTop(x, z, size) {
    const biome = this.biome;
    const noise = this.noise;
    let sum;
    if (size === 1) {
      sum = biome.heightAt(x, z, noise);
    } else {
      const last = size - 1;
      sum = biome.heightAt(x, z, noise) + biome.heightAt(x + last, z, noise)
        + biome.heightAt(x, z + last, noise) + biome.heightAt(x + last, z + last, noise);
    }
    const average = size === 1 ? sum : sum / 4;
    const snapped = Math.round(average / size) * size;
    if (snapped > biome.maxHeight) return Math.max(0, biome.maxHeight);
    return Math.min(biome.maxHeight, Math.max(0, snapped));
  }

  #markTiles(x, z, size, context) {
    const minTx = Math.floor(x / this.tileSize);
    const maxTx = Math.floor((x + size - 1) / this.tileSize);
    const minTz = Math.floor(z / this.tileSize);
    const maxTz = Math.floor((z + size - 1) / this.tileSize);
    for (let tz = minTz; tz <= maxTz; tz++) {
      for (let tx = minTx; tx <= maxTx; tx++) context.tiles.add(tileKey(tx, tz));
    }
  }

  // ---- Single-layer solid terrain: top-difference updates ----

  #solidLeaf(node) {
    if (node.solidLeaf !== null) return node.solidLeaf;
    const size = 1 << node.level;
    const top = this.#averageTop(node.x, node.z, size);
    const brightness = clampBrightness(this.biome.layerBrightness(node.x, node.z, true, this.seed));
    const boxel = new Boxel(this.biome.groundCoverColour, brightness);
    node.solidLeaf = { x: node.x, z: node.z, size, top, boxel };
    return node.solidLeaf;
  }

  #changeTop(oldTop, oldBoxel, newTop, newBoxel, x, z, size, context) {
    const sameBoxel = oldBoxel !== null && newBoxel !== null && oldBoxel.equals(newBoxel);
    if (oldTop === newTop && (oldTop === 0 || sameBoxel)) return false;
    const partition = context.partition;
    if (sameBoxel) {
      if (newTop > oldTop) {
        partition.assignVolume(x, oldTop, z, x + size, newTop, z + size, newBoxel);
      } else {
        partition.assignVolume(x, newTop, z, x + size, oldTop, z + size, null);
      }
    } else {
      if (oldTop > 0) partition.assignVolume(x, 0, z, x + size, oldTop, z + size, null);
      if (newTop > 0) partition.assignVolume(x, 0, z, x + size, newTop, z + size, newBoxel);
    }
    this.#markTiles(x, z, size, context);
    return true;
  }

  #flattenSolid(node, leaf, context) {
    let changed = false;
    if (node.leaf) {
      const old = node.leaf;
      node.leaf = null;
      if (this.#changeTop(old.top, old.boxel, leaf.top, leaf.boxel, old.x, old.z, old.size, context)) changed = true;
    }
    if (node.children) {
      for (const child of node.children) {
        if (this.#flattenSolid(child, leaf, context)) changed = true;
      }
      node.children = null;
    }
    return changed;
  }

  #emitSolidLeaf(node, leaf, context, inheritedTop, inheritedBoxel) {
    let changed = false;
    if (node.children) {
      changed = this.#flattenSolid(node, leaf, context);
    } else if (node.leaf) {
      const old = node.leaf;
      changed = this.#changeTop(old.top, old.boxel, leaf.top, leaf.boxel, leaf.x, leaf.z, leaf.size, context);
    } else if (inheritedTop !== null) {
      changed = this.#changeTop(inheritedTop, inheritedBoxel, leaf.top, leaf.boxel, leaf.x, leaf.z, leaf.size, context);
    } else {
      changed = this.#changeTop(0, null, leaf.top, leaf.boxel, leaf.x, leaf.z, leaf.size, context);
    }
    node.leaf = leaf;
    if (changed) this.#markTiles(leaf.x, leaf.z, leaf.size, context);
  }

  #removeSolid(node, context) {
    if (node.leaf) {
      const leaf = node.leaf;
      if (leaf.top > 0) {
        context.partition.assignVolume(leaf.x, 0, leaf.z, leaf.x + leaf.size, leaf.top, leaf.z + leaf.size, null);
        this.#markTiles(leaf.x, leaf.z, leaf.size, context);
      }
      node.leaf = null;
    }
    if (node.children) {
      for (const child of node.children) this.#removeSolid(child, context);
      node.children = null;
    }
    node.applied = OUT_OF_VIEW;
  }

  #syncSolid(node, context, inheritedTop, inheritedBoxel) {
    const size = 1 << node.level;
    const nearDx = Math.max(node.x - context.focusX, 0, context.focusX - (node.x + size));
    const nearDz = Math.max(node.z - context.focusZ, 0, context.focusZ - (node.z + size));
    const near = Math.hypot(nearDx, nearDz);
    if (near > context.viewDistance) {
      if (node.leaf || node.children) this.#removeSolid(node, context);
      node.applied = OUT_OF_VIEW;
      return;
    }
    const farDx = Math.max(Math.abs(node.x - context.focusX), Math.abs(node.x + size - context.focusX));
    const farDz = Math.max(Math.abs(node.z - context.focusZ), Math.abs(node.z + size - context.focusZ));
    const far = Math.hypot(farDx, farDz);
    const band = terrainLevelForDistance(near);
    const farBand = terrainLevelForDistance(far);
    const insideView = far <= context.viewDistance;
    const wholeBand = insideView && band === farBand;
    if (wholeBand && node.applied === band) return;

    if (node.level <= band) {
      const leaf = this.#solidLeaf(node);
      this.#emitSolidLeaf(node, leaf, context, inheritedTop, inheritedBoxel);
      node.applied = wholeBand ? band : MIXED_BAND;
      return;
    }

    let childInheritedTop = inheritedTop;
    let childInheritedBoxel = inheritedBoxel;
    if (node.leaf) {
      const old = node.leaf;
      node.leaf = null;
      childInheritedTop = old.top;
      childInheritedBoxel = old.boxel;
    }
    if (!node.children) {
      const half = size >> 1;
      const level = node.level - 1;
      node.children = [
        new TerrainNode(node.x, node.z, level),
        new TerrainNode(node.x + half, node.z, level),
        new TerrainNode(node.x, node.z + half, level),
        new TerrainNode(node.x + half, node.z + half, level)
      ];
    }
    for (const child of node.children) {
      this.#syncSolid(child, context, childInheritedTop, childInheritedBoxel);
    }
    node.applied = wholeBand ? band : MIXED_BAND;
  }

  // ---- General two-layer terrain: cover over underground ----

  /** Cover thickness aligned to the stopped cell size. */
  #alignedCoverDepth(cellSize) {
    const depth = this.biome.groundCoverDepth;
    if (depth <= 0) return 0;
    return cellSize;
  }

  /**
   * Area-weighted brightness range and mean of one layer over a footprint.
   * Brightness is constant inside one brightness patch, so this is exact.
   */
  #layerBrightness(x, z, size, cover) {
    const biome = this.biome;
    const patch = biome.brightnessSize;
    if (biome.brightnessVariance === 0) {
      const value = biome.layerBrightness(x, z, cover, this.seed);
      return { min: value, max: value, mean: value };
    }
    const firstX = Math.floor(x / patch);
    const lastX = Math.floor((x + size - 1) / patch);
    const firstZ = Math.floor(z / patch);
    const lastZ = Math.floor((z + size - 1) / patch);
    if (firstX === lastX && firstZ === lastZ) {
      const value = biome.layerBrightness(x, z, cover, this.seed);
      return { min: value, max: value, mean: value };
    }
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    for (let pz = firstZ; pz <= lastZ; pz++) {
      const zA = Math.max(z, pz * patch);
      const zB = Math.min(z + size, (pz + 1) * patch);
      for (let px = firstX; px <= lastX; px++) {
        const xA = Math.max(x, px * patch);
        const xB = Math.min(x + size, (px + 1) * patch);
        const value = biome.layerBrightness(px * patch, pz * patch, cover, this.seed);
        if (value < min) min = value;
        if (value > max) max = value;
        sum += value * (xB - xA) * (zB - zA);
      }
    }
    return { min, max, mean: sum / (size * size) };
  }

  /**
   * Leaf for a node at or below its band size: average the heights and layer
   * brightness into one cover Boxel and one underground Boxel.
   */
  #bandLeaf(node) {
    if (node.bandLeaf !== null) return node.bandLeaf;
    const size = 1 << node.level;
    const top = this.#averageTop(node.x, node.z, size);
    const coverBottom = Math.max(0, top - this.#alignedCoverDepth(size));
    const boxes = [];
    if (coverBottom > 0) {
      const underground = this.#layerBrightness(node.x, node.z, size, false);
      boxes.push({
        minY: 0,
        maxY: coverBottom,
        boxel: new Boxel(this.biome.undergroundColour, clampBrightness(underground.mean))
      });
    }
    if (top > coverBottom) {
      const cover = this.#layerBrightness(node.x, node.z, size, true);
      boxes.push({
        minY: coverBottom,
        maxY: top,
        boxel: new Boxel(this.biome.groundCoverColour, clampBrightness(cover.mean))
      });
    }
    node.bandLeaf = { x: node.x, z: node.z, size, top, boxes };
    return node.bandLeaf;
  }

  /**
   * Leaf for a node larger than its band cell, or null when the footprint
   * would lose detail. It only merges when every height sample rounds to the
   * same top, the top is aligned to the node, and each layer has one Boxel.
   */
  #flatLeaf(node, band) {
    if (node.flatBand === band) return node.flatLeaf;
    const size = 1 << node.level;
    const cell = 1 << band;
    let leaf = null;
    if (node.heightMin === null) {
      const x0 = node.x;
      const z0 = node.z;
      const x1 = x0 + size - 1;
      const z1 = z0 + size - 1;
      const xm = x0 + (size >> 1);
      const zm = z0 + (size >> 1);
      const xs = [x0, xm, x1];
      const zs = [z0, zm, z1];
      let min = Infinity;
      let max = -Infinity;
      for (let iz = 0; iz < 3; iz++) {
        for (let ix = 0; ix < 3; ix++) {
          const height = this.biome.heightAt(xs[ix], zs[iz], this.noise);
          if (height < min) min = height;
          if (height > max) max = height;
        }
      }
      node.heightMin = min;
      node.heightMax = max;
    }
    const low = Math.round(node.heightMin / cell) * cell;
    const high = Math.round(node.heightMax / cell) * cell;
    if (low === high && low % size === 0 && low <= this.biome.maxHeight) {
      const top = Math.max(0, low);
      const coverBottom = Math.max(0, top - this.#alignedCoverDepth(size));
      const boxes = [];
      let valid = true;
      if (coverBottom > 0) {
        if (node.undergroundBrightness === null) {
          node.undergroundBrightness = this.#layerBrightness(node.x, node.z, size, false);
        }
        const underground = node.undergroundBrightness;
        if (underground.min !== underground.max) valid = false;
        else {
          boxes.push({
            minY: 0,
            maxY: coverBottom,
            boxel: new Boxel(this.biome.undergroundColour, clampBrightness(underground.mean))
          });
        }
      }
      if (valid && top > coverBottom) {
        if (node.coverBrightness === null) {
          node.coverBrightness = this.#layerBrightness(node.x, node.z, size, true);
        }
        const cover = node.coverBrightness;
        if (cover.min !== cover.max) valid = false;
        else {
          boxes.push({
            minY: coverBottom,
            maxY: top,
            boxel: new Boxel(this.biome.groundCoverColour, clampBrightness(cover.mean))
          });
        }
      }
      if (valid) leaf = { x: node.x, z: node.z, size, top, boxes };
    }
    node.flatBand = band;
    node.flatLeaf = leaf;
    return leaf;
  }

  #sync(node, context) {
    const size = 1 << node.level;
    const nearDx = Math.max(node.x - context.focusX, 0, context.focusX - (node.x + size));
    const nearDz = Math.max(node.z - context.focusZ, 0, context.focusZ - (node.z + size));
    const near = Math.hypot(nearDx, nearDz);
    if (near > context.viewDistance) {
      if (node.leaf || node.children) this.#removeEmitted(node, context);
      node.applied = OUT_OF_VIEW;
      return;
    }

    const farDx = Math.max(Math.abs(node.x - context.focusX), Math.abs(node.x + size - context.focusX));
    const farDz = Math.max(Math.abs(node.z - context.focusZ), Math.abs(node.z + size - context.focusZ));
    const far = Math.hypot(farDx, farDz);
    const band = terrainLevelForDistance(near);
    const farBand = terrainLevelForDistance(far);
    const insideView = far <= context.viewDistance;
    const wholeBand = insideView && band === farBand;

    if (wholeBand && node.applied === band) return;

    if (node.level > band && insideView) {
      const flat = this.#flatLeaf(node, band);
      if (flat !== null) {
        this.#applyLeaf(node, flat, context);
        node.applied = wholeBand ? band : MIXED_BAND;
        return;
      }
    }

    if (node.level <= band) {
      const leaf = this.#bandLeaf(node);
      this.#applyLeaf(node, leaf, context);
      node.applied = wholeBand ? band : MIXED_BAND;
      return;
    }

    if (node.leaf) this.#clearLeaf(node, context);
    if (!node.children) {
      const half = size >> 1;
      const level = node.level - 1;
      node.children = [
        new TerrainNode(node.x, node.z, level),
        new TerrainNode(node.x + half, node.z, level),
        new TerrainNode(node.x, node.z + half, level),
        new TerrainNode(node.x + half, node.z + half, level)
      ];
    }
    for (const child of node.children) this.#sync(child, context);
    node.applied = wholeBand ? band : MIXED_BAND;
  }

  #leafTiles(x, z, size) {
    const tiles = new Set();
    const minTx = Math.floor(x / this.tileSize);
    const maxTx = Math.floor((x + size - 1) / this.tileSize);
    const minTz = Math.floor(z / this.tileSize);
    const maxTz = Math.floor((z + size - 1) / this.tileSize);
    for (let tz = minTz; tz <= maxTz; tz++) {
      for (let tx = minTx; tx <= maxTx; tx++) tiles.add(tileKey(tx, tz));
    }
    return tiles;
  }

  #applyLeaf(node, leaf, context) {
    if (node.leaf && node.children === null && TerrainChunk.#sameLeaf(node.leaf, leaf)) return;
    if (node.children) this.#removeEmittedChildren(node, context);
    if (node.leaf) this.#clearLeaf(node, context);
    leaf.tiles = this.#leafTiles(leaf.x, leaf.z, leaf.size);
    node.leaf = leaf;
    for (const box of leaf.boxes) {
      context.partition.assignVolume(
        leaf.x, box.minY, leaf.z,
        leaf.x + leaf.size, box.maxY, leaf.z + leaf.size,
        box.boxel
      );
    }
    for (const key of leaf.tiles) context.tiles.add(key);
  }

  #clearLeaf(node, context) {
    const leaf = node.leaf;
    if (!leaf) return;
    for (const box of leaf.boxes) {
      context.partition.assignVolume(
        leaf.x, box.minY, leaf.z,
        leaf.x + leaf.size, box.maxY, leaf.z + leaf.size,
        null
      );
    }
    for (const key of leaf.tiles) context.tiles.add(key);
    node.leaf = null;
  }

  #removeEmittedChildren(node, context) {
    if (!node.children) return;
    for (const child of node.children) this.#removeEmitted(child, context);
    node.children = null;
  }

  /** Clear every emitted leaf below a node and forget its subtree. */
  #removeEmitted(node, context) {
    if (node.leaf) this.#clearLeaf(node, context);
    if (node.children) {
      for (const child of node.children) this.#removeEmitted(child, context);
      node.children = null;
    }
    node.applied = OUT_OF_VIEW;
  }

  static #sameLeaf(a, b) {
    if (a.x !== b.x || a.z !== b.z || a.size !== b.size || a.top !== b.top
      || a.boxes.length !== b.boxes.length) return false;
    for (let index = 0; index < a.boxes.length; index++) {
      const boxA = a.boxes[index];
      const boxB = b.boxes[index];
      if (boxA.minY !== boxB.minY || boxA.maxY !== boxB.maxY
        || !boxA.boxel.equals(boxB.boxel)) return false;
    }
    return true;
  }
}
