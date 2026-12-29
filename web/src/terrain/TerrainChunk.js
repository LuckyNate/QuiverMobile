/**
 * TerrainChunk — one streamed square footprint built from a seeded heightmap
 * with the Planck octree levels as its level-of-detail steps.
 *
 * The chunk root is a square of chunkSize Plancks on X and Z, aligned to the
 * Planck octree level log2(chunkSize). A node descends through its four
 * footprint children only while it is not uniform enough and its octree
 * level is deeper than the level allowed by its distance from the focus:
 *
 *   0 to 8 m    level 0   2 cm Boxels
 *   8 to 12 m   level 1   4 cm Boxels
 *   12 to 16 m  level 2   8 cm Boxels
 *   16 to 20 m  level 3   16 cm Boxels
 *   beyond 20 m level 4   32 cm Boxels
 *
 * There is no fixed height step. A leaf averages the fine heights under its
 * footprint and snaps the top to the edge of its own octree cell, so the
 * height step shrinks with the cell: finer near the focus, coarser with
 * distance. Smooth ground can stop up to three octree levels above its
 * distance band, and flat ground farther away can merge into larger aligned
 * cubes at the band's precision. When a node stops, its fine Boxels average
 * into one cover Boxel and one underground Boxel with the averaged
 * brightness; the cover layer is averaged to the stopped cell size too.
 *
 * The chunk remembers its node tree and the leaves it emitted. On a new
 * focus it only splits, merges or replaces leaves whose chosen octree depth
 * changed, clears only those leaves from the shared PlanckPartition, writes
 * only the replacement leaves, and reports only the terrain tiles that hold
 * a changed leaf. Every emitted Boxel box is written to the shared
 * PlanckPartition, so collision and Mixel packing use the same model.
 */
import { Boxel, MAX_BRIGHTNESS, MIN_BRIGHTNESS } from '../core/Boxel.js';
import { PLANCKS_PER_METRE } from '../core/constants.js';

export const TERRAIN_LOD_DISTANCES = Object.freeze([8, 12, 16, 20].map(metres => metres * PLANCKS_PER_METRE));
export const TERRAIN_MAX_LOD_LEVEL = 4;
export const TERRAIN_UNIFORM_LEVELS = 3;

/** Largest Boxel level allowed at a horizontal distance in Plancks. */
export function terrainLevelForDistance(distancePlancks) {
  for (let level = 0; level < TERRAIN_LOD_DISTANCES.length; level++) {
    if (distancePlancks <= TERRAIN_LOD_DISTANCES[level]) return level;
  }
  return TERRAIN_MAX_LOD_LEVEL;
}

const clampBrightness = value => Math.min(MAX_BRIGHTNESS, Math.max(MIN_BRIGHTNESS, Math.round(value)));
const tileKey = (tx, tz) => `${tx},${tz}`;

/** One node of a chunk's heightmap quadtree. Height samples stay cached. */
class TerrainNode {
  constructor(x, z, level) {
    this.x = x;
    this.z = z;
    this.level = level;
    this.sample = null;
    this.children = null;
    this.leaf = null;
    this.appliedBand = null;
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
   * Bring this chunk to the LOD focus. Only leaves whose octree depth or
   * content changed are cleared and rewritten in the partition. Returns the
   * set of tile keys that hold a changed leaf.
   */
  update(partition, { focusX, focusZ, viewDistance = Infinity } = {}) {
    if (!Number.isFinite(focusX) || !Number.isFinite(focusZ))
      throw new TypeError('Terrain focus must be finite numbers');
    if (!this.root) this.root = new TerrainNode(this.minX, this.minZ, this.level);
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

  #sample(node) {
    if (node.sample) return node.sample;
    const size = 1 << node.level;
    const steps = size > 1 ? 2 : 0;
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let count = 0;
    for (let iz = 0; iz <= steps; iz++) {
      const sz = steps === 0 ? 0 : Math.floor((iz * (size - 1)) / steps);
      for (let ix = 0; ix <= steps; ix++) {
        const sx = steps === 0 ? 0 : Math.floor((ix * (size - 1)) / steps);
        const height = this.biome.heightAt(node.x + sx, node.z + sz, this.noise);
        if (height < min) min = height;
        if (height > max) max = height;
        sum += height;
        count++;
      }
    }
    node.sample = { min, max, mean: sum / count };
    return node.sample;
  }

  /**
   * Top height of a leaf at this node, or null when the node must split.
   * The top is snapped to the edge of the stopped octree cell.
   */
  #leafTop(node, sample, maxLevel) {
    const level = node.level;
    const size = 1 << level;
    const clamp = value => Math.min(this.biome.maxHeight, Math.max(0, value));
    if (level <= maxLevel) return clamp(Math.round(sample.mean / size) * size);
    if (level <= maxLevel + TERRAIN_UNIFORM_LEVELS) {
      const low = clamp(Math.round(sample.min / size) * size);
      const high = clamp(Math.round(sample.max / size) * size);
      if (low === high && low > 0 && low % size === 0) return low;
      return null;
    }
    const grid = 1 << maxLevel;
    const low = clamp(Math.round(sample.min / grid) * grid);
    const high = clamp(Math.round(sample.max / grid) * grid);
    if (low === high && low > 0 && low % size === 0) return low;
    return null;
  }

  #sync(node, context) {
    const size = 1 << node.level;
    const dx = Math.max(node.x - context.focusX, 0, context.focusX - (node.x + size));
    const dz = Math.max(node.z - context.focusZ, 0, context.focusZ - (node.z + size));
    const distance = Math.hypot(dx, dz);
    if (distance > context.viewDistance) {
      if (node.leaf || node.children) this.#removeEmitted(node, context);
      node.appliedBand = null;
      return;
    }

    const farDx = Math.max(Math.abs(node.x - context.focusX), Math.abs(node.x + size - context.focusX));
    const farDz = Math.max(Math.abs(node.z - context.focusZ), Math.abs(node.z + size - context.focusZ));
    const farDistance = Math.hypot(farDx, farDz);
    const band = terrainLevelForDistance(distance);
    const farBand = terrainLevelForDistance(farDistance);
    const uniformBand = band === farBand && farDistance <= context.viewDistance ? band : null;
    if (uniformBand !== null && node.appliedBand === uniformBand) return;

    const sample = this.#sample(node);
    const top = this.#leafTop(node, sample, band);
    if (top !== null) {
      if (node.children) {
        this.#removeEmittedChildren(node, context);
        node.children = null;
      }
      if (node.leaf && node.leaf.top === top) {
        node.appliedBand = uniformBand;
        return;
      }
      if (node.leaf) this.#clearLeaf(node, context);
      this.#emitLeaf(node, top, context);
      node.appliedBand = uniformBand;
      return;
    }

    if (node.leaf) this.#clearLeaf(node, context);
    if (!node.children) {
      const half = size / 2;
      const level = node.level - 1;
      node.children = [
        new TerrainNode(node.x, node.z, level),
        new TerrainNode(node.x + half, node.z, level),
        new TerrainNode(node.x, node.z + half, level),
        new TerrainNode(node.x + half, node.z + half, level)
      ];
    }
    for (const child of node.children) this.#sync(child, context);
    node.appliedBand = uniformBand;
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

  /** Average the fine cover and underground Boxels under a leaf. */
  #leafBoxels(node, top) {
    const size = 1 << node.level;
    const biome = this.biome;
    const coverDepth = biome.groundCoverDepth > 0
      ? Math.max(size, Math.round(biome.groundCoverDepth / size) * size)
      : 0;
    const coverBottom = Math.max(0, top - coverDepth);
    const steps = size > 1 ? 2 : 0;
    let coverBrightness = 0;
    let undergroundBrightness = 0;
    let coverSamples = 0;
    let undergroundSamples = 0;
    for (let iz = 0; iz <= steps; iz++) {
      const sz = steps === 0 ? 0 : Math.floor((iz * (size - 1)) / steps);
      for (let ix = 0; ix <= steps; ix++) {
        const sx = steps === 0 ? 0 : Math.floor((ix * (size - 1)) / steps);
        const px = node.x + sx;
        const pz = node.z + sz;
        const fineHeight = biome.heightAt(px, pz, this.noise);
        if (fineHeight <= 0) continue;
        const cover = biome.boxelAt(px, fineHeight - 1, pz, fineHeight, this.seed);
        coverBrightness += cover.brightness;
        coverSamples++;
        if (coverBottom > 0 && fineHeight > biome.groundCoverDepth) {
          const underground = biome.boxelAt(px, 0, pz, fineHeight, this.seed);
          undergroundBrightness += underground.brightness;
          undergroundSamples++;
        }
      }
    }
    const boxes = [];
    if (coverBottom > 0) {
      const boxel = new Boxel(
        biome.undergroundColour,
        undergroundSamples
          ? clampBrightness(undergroundBrightness / undergroundSamples)
          : biome.undergroundBrightness
      );
      boxes.push({ minY: 0, maxY: coverBottom, boxel });
    }
    if (top > coverBottom) {
      const boxel = new Boxel(
        biome.groundCoverColour,
        coverSamples ? clampBrightness(coverBrightness / coverSamples) : biome.groundCoverBrightness
      );
      boxes.push({ minY: coverBottom, maxY: top, boxel });
    }
    return boxes;
  }

  #emitLeaf(node, top, context) {
    const size = 1 << node.level;
    const leaf = {
      x: node.x,
      z: node.z,
      size,
      level: node.level,
      top,
      boxes: top > 0 ? this.#leafBoxels(node, top) : [],
      tiles: this.#leafTiles(node.x, node.z, size)
    };
    node.leaf = leaf;
    for (const box of leaf.boxes) {
      context.partition.assignVolume(
        node.x, box.minY, node.z,
        node.x + size, box.maxY, node.z + size,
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
    node.appliedBand = null;
  }
}
