/**
 * TerrainChunk — one streamed square of the seeded heightfield, filled with
 * Boxels in the shared PlanckPartition.
 *
 * The ground is a heightfield of Boxels: every Planck column holds Boxels
 * from y = 0 up to its seeded height. The cover Boxels at the surface each
 * carry their own colour and brightness from the Biome, so the ground is a
 * field of 3D pixels, like the avatar.
 *
 * The octree level a footprint stops at comes from its nearest distance to
 * the LOD focus (the avatar):
 *
 *   0 to 1 m      level 0   2 cm Boxels  (1 Planck)
 *   1 to 2 m      level 1   4 cm Boxels  (2 Plancks)
 *   2 to 5 m      level 2   8 cm Boxels  (4 Plancks)
 *   5 to 12 m     level 3   16 cm Boxels (8 Plancks)
 *   12 to 24 m    level 4   32 cm Boxels (16 Plancks)
 *   24 m and more level 5   64 cm Boxels (32 Plancks)
 *
 * At level 0 a leaf covers one Planck column: its height is the exact
 * heightmap height and every cover Planck holds its own Boxel. A leaf that
 * stops at a coarser level averages the fine Boxels over its footprint into
 * one Boxel per layer: mean height snapped to the cell size, mean cover
 * brightness and the underground Boxel. Those averaged Boxels fill the
 * footprint as aligned octree cells of that level.
 *
 * Each footprint node remembers the leaf it emitted, so a new focus only
 * rewrites the nodes whose band changed. Every written box marks its tile,
 * so mixing and drawing stay incremental.
 */
import { Boxel, MAX_BRIGHTNESS, MIN_BRIGHTNESS } from '../core/Boxel.js';
import { PLANCKS_PER_METRE } from '../core/constants.js';

export const TERRAIN_LOD_DISTANCES = Object.freeze([1, 2, 5, 12, 24].map(metres => metres * PLANCKS_PER_METRE));
/** Octree cell level used by each distance band, near to far. */
export const TERRAIN_LOD_LEVELS = Object.freeze([0, 1, 2, 3, 4, 5]);
export const TERRAIN_MAX_LOD_LEVEL = TERRAIN_LOD_LEVELS[TERRAIN_LOD_LEVELS.length - 1];

const OUT_OF_VIEW = -2;
const MIXED_BAND = -1;

/** Largest octree level allowed at a horizontal distance in Plancks. */
export function terrainLevelForDistance(distancePlancks) {
  for (let band = 0; band < TERRAIN_LOD_DISTANCES.length; band++) {
    if (distancePlancks <= TERRAIN_LOD_DISTANCES[band]) return TERRAIN_LOD_LEVELS[band];
  }
  return TERRAIN_MAX_LOD_LEVEL;
}

const clampBrightness = value => Math.min(MAX_BRIGHTNESS, Math.max(MIN_BRIGHTNESS, Math.round(value)));
const tileKey = (tx, tz) => `${tx},${tz}`;
const boxels = new Map();
const boxelKey = (colour, brightness) => colour * 256 + brightness;

/** One shared immutable Boxel for a colour and brightness pair. */
function boxelFor(colour, brightness) {
  const key = boxelKey(colour, brightness);
  let boxel = boxels.get(key);
  if (!boxel) {
    boxel = new Boxel(colour, brightness);
    boxels.set(key, boxel);
  }
  return boxel;
}

/** One node of a chunk's heightfield quadtree. */
class TerrainNode {
  constructor(x, z, level) {
    this.x = x;
    this.z = z;
    this.level = level;
    this.children = null;
    this.leaf = null;
    this.applied = null;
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
   * Plancks, so every band is centred on the avatar. Returns the set of tile
   * keys that hold a changed leaf.
   */
  update(partition, { focusX, focusZ, viewDistance = Infinity } = {}) {
    if (!Number.isFinite(focusX) || !Number.isFinite(focusZ))
      throw new TypeError('Terrain focus must be finite numbers');
    if (this.root === null) this.root = new TerrainNode(this.minX, this.minZ, this.level);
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

  /** Boxels of one Planck column: underground, then one cover Boxel per Planck. */
  #planckLeaf(x, z) {
    const biome = this.biome;
    const top = biome.heightAt(x, z, this.noise);
    const boxes = [];
    if (top <= 0) return { size: 1, boxes };
    const coverBottom = Math.max(0, top - biome.groundCoverDepth);
    if (coverBottom > 0) {
      boxes.push({
        minY: 0,
        maxY: coverBottom,
        boxel: boxelFor(biome.undergroundColour, biome.undergroundBrightness)
      });
    }
    for (let y = coverBottom; y < top; y++) {
      boxes.push({ minY: y, maxY: y + 1, boxel: biome.boxelAt(x, y, z, top, this.seed) });
    }
    return { size: 1, boxes };
  }

  /**
   * Boxels of a leaf that stops at level > 0: average the fine Boxels over
   * its footprint into one cover Boxel and one underground Boxel.
   */
  #averagedLeaf(node) {
    const biome = this.biome;
    const size = 1 << node.level;
    const far = size - 1;
    const xs = [node.x, node.x + far, node.x, node.x + far];
    const zs = [node.z, node.z, node.z + far, node.z + far];
    let topSum = 0;
    let brightnessSum = 0;
    for (let corner = 0; corner < 4; corner++) {
      const height = biome.heightAt(xs[corner], zs[corner], this.noise);
      topSum += height;
      brightnessSum += biome.boxelAt(xs[corner], Math.max(0, height - 1), zs[corner], height, this.seed).brightness;
    }
    const average = topSum / 4;
    const limit = biome.maxHeight - (biome.maxHeight % size);
    let top = Math.round(average / size) * size;
    if (top > limit) top = limit;
    if (top < size && biome.maxHeight >= size) top = size;
    const boxes = [];
    if (top <= 0) return { size, boxes };
    const coverCells = Math.max(1, Math.round(biome.groundCoverDepth / size));
    const coverBottom = Math.max(0, top - coverCells * size);
    if (coverBottom > 0) {
      boxes.push({
        minY: 0,
        maxY: coverBottom,
        boxel: boxelFor(biome.undergroundColour, biome.undergroundBrightness)
      });
    }
    boxes.push({
      minY: coverBottom,
      maxY: top,
      boxel: boxelFor(biome.groundCoverColour, clampBrightness(brightnessSum / 4))
    });
    return { size, boxes };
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

  #emitLeaf(node, leaf, context) {
    const { partition } = context;
    if (leaf.size === 1) {
      for (const box of leaf.boxes) partition.assignColumn(node.x, node.z, box.minY, box.maxY, box.boxel);
    } else {
      for (const box of leaf.boxes) {
        partition.assignVolume(
          node.x, box.minY, node.z,
          node.x + leaf.size, box.maxY, node.z + leaf.size,
          box.boxel
        );
      }
    }
    node.leaf = leaf;
    this.#markTiles(node.x, node.z, leaf.size, context);
  }

  #clearLeaf(node, context) {
    const leaf = node.leaf;
    if (!leaf) return;
    if (leaf.boxes.length > 0) {
      const top = leaf.boxes[leaf.boxes.length - 1].maxY;
      if (leaf.size === 1) {
        context.partition.assignColumn(node.x, node.z, 0, top, null);
      } else {
        context.partition.assignVolume(
          node.x, 0, node.z,
          node.x + leaf.size, top, node.z + leaf.size,
          null
        );
      }
    }
    node.leaf = null;
    this.#markTiles(node.x, node.z, leaf.size, context);
  }

  #removeSubtree(node, context) {
    if (node.leaf) this.#clearLeaf(node, context);
    if (node.children) {
      for (const child of node.children) this.#removeSubtree(child, context);
      node.children = null;
    }
    node.applied = OUT_OF_VIEW;
  }

  #sync(node, context) {
    const size = 1 << node.level;
    const nearDx = Math.max(node.x - context.focusX, 0, context.focusX - (node.x + size));
    const nearDz = Math.max(node.z - context.focusZ, 0, context.focusZ - (node.z + size));
    const near = Math.hypot(nearDx, nearDz);
    if (near > context.viewDistance) {
      if (node.leaf || node.children) this.#removeSubtree(node, context);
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
      if (node.children) {
        for (const child of node.children) this.#removeSubtree(child, context);
        node.children = null;
      }
      if (node.leaf === null) {
        const leaf = node.level === 0 ? this.#planckLeaf(node.x, node.z) : this.#averagedLeaf(node);
        this.#emitLeaf(node, leaf, context);
      }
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
}
