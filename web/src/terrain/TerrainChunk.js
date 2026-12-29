/**
 * TerrainChunk — one streamed square of the seeded heightfield, stored in the
 * Planck octree and written into the shared PlanckPartition as Boxels.
 *
 * The chunk is a quadtree of footprint nodes whose roots are aligned to the
 * Planck octree. The octree level a leaf stops at comes from its nearest
 * distance to the LOD focus (the avatar):
 *
 *   0 to 8 m        level 3   16 cm cells  (8 Plancks)
 *   8 to 12 m       level 4   32 cm cells  (16 Plancks)
 *   12 m and beyond level 5   64 cm cells  (32 Plancks)
 *
 * The shared grid is cubic, so a leaf's column is aligned to its own cell:
 * its sides and top are multiples of the cell size, which lets the partition
 * collapse the column into whole octree cubes instead of millions of slivers.
 * A node larger than its band cell splits unless the whole footprint is flat
 * at the band's precision with matching Boxels, in which case it stops early
 * without losing any detail. A node at its band cell averages the fine heights
 * and layer brightness under its footprint and snaps its top to its own cell
 * size. Every band follows the heightmap as the avatar moves; there is no
 * fixed height step.
 *
 * Each leaf remembers the Boxel boxes it wrote to the partition. On a new
 * focus only nodes whose band changed are synced, and only leaves whose boxes
 * actually changed are cleared and rewritten. The chunk reports the tiles of
 * those changed leaves so packing and drawing stay incremental.
 */
import { Boxel, MAX_BRIGHTNESS, MIN_BRIGHTNESS } from '../core/Boxel.js';
import { PLANCKS_PER_METRE } from '../core/constants.js';

export const TERRAIN_LOD_DISTANCES = Object.freeze([8, 12, 16, 20].map(metres => metres * PLANCKS_PER_METRE));
/** Octree cell level used by each distance band, near to far. */
export const TERRAIN_LOD_LEVELS = Object.freeze([3, 4, 5, 5, 5]);
export const TERRAIN_MAX_LOD_LEVEL = TERRAIN_LOD_LEVELS[TERRAIN_LOD_LEVELS.length - 1];

const OUT_OF_VIEW = -2;
const MIXED_BAND = -1;
const LEAF_SAMPLES = 5;

/** Largest Boxel level allowed at a horizontal distance in Plancks. */
export function terrainLevelForDistance(distancePlancks) {
  for (let band = 0; band < TERRAIN_LOD_DISTANCES.length; band++) {
    if (distancePlancks <= TERRAIN_LOD_DISTANCES[band]) return TERRAIN_LOD_LEVELS[band];
  }
  return TERRAIN_MAX_LOD_LEVEL;
}

const clampHeight = (height, biome) => Math.min(biome.maxHeight, Math.max(0, height));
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
   * Plancks, so every band is centred on the avatar. Only leaves whose Boxel
   * boxes changed are cleared and rewritten in the partition. Returns the set
   * of tile keys that hold a changed leaf.
   */
  update(partition, { focusX, focusZ, viewDistance = Infinity } = {}) {
    if (!Number.isFinite(focusX) || !Number.isFinite(focusZ))
      throw new TypeError('Terrain focus must be finite numbers');
    if (this.root === null) {
      this.root = new TerrainNode(this.minX, this.minZ, this.level);
    }
    const context = { partition, focusX, focusZ, viewDistance, tiles: new Set() };
    this.#sync(this.root, context);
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

  /** Cover thickness aligned to the stopped cell size. */
  #alignedCoverDepth(cellSize) {
    const depth = this.biome.groundCoverDepth;
    if (depth <= 0) return 0;
    return Math.max(cellSize, Math.round(depth / cellSize) * cellSize);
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
   * Mean top height of a footprint at its own cell size: every fine column
   * for small cells, a spread grid for the widest band cells.
   */
  #averageTop(x, z, size) {
    const biome = this.biome;
    const noise = this.noise;
    let sum = 0;
    let count = 0;
    if (size <= 8) {
      for (let dz = 0; dz < size; dz++) {
        for (let dx = 0; dx < size; dx++) {
          sum += biome.heightAt(x + dx, z + dz, noise);
          count++;
        }
      }
    } else {
      for (let iz = 0; iz < LEAF_SAMPLES; iz++) {
        const px = x + Math.round((iz * (size - 1)) / (LEAF_SAMPLES - 1));
        for (let ix = 0; ix < LEAF_SAMPLES; ix++) {
          const pz = z + Math.round((ix * (size - 1)) / (LEAF_SAMPLES - 1));
          sum += biome.heightAt(px, pz, noise);
          count++;
        }
      }
    }
    const snapped = Math.round(sum / count / size) * size;
    if (snapped > biome.maxHeight) return Math.max(0, biome.maxHeight);
    return Math.max(0, snapped);
  }

  /**
   * Leaf for a node at or below its band size: average the fine heights and
   * layer brightness into one cover Boxel and one underground Boxel.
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
   * would lose detail. It only merges the node when every band-precision
   * height sample lands on the same top and each used layer has one Boxel
   * brightness across its brightness patches, so the boxes match what the
   * finer band cells would write.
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
