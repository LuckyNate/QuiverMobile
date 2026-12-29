/**
 * TerrainChunk — one streamed square of the seeded heightfield, filled with
 * Boxels in the shared PlanckPartition.
 *
 * The ground is a heightfield of Boxels: every Planck column holds Boxels
 * from y = 0 up to its seeded height. The cover Boxels at the surface take
 * the cover colour from the Biome and the Boxels under them take the
 * underground colour, so the ground is a field of 3D pixels, like the avatar.
 *
 * The octree level a footprint stops at comes from its nearest distance to
 * the LOD focus (the avatar):
 *
 *   0 to 1 m      level 0   Boxels of 1 Planck
 *   1 to 2 m      level 1   Boxels of 2 Plancks
 *   2 to 5 m      level 2   Boxels of 4 Plancks
 *   5 to 12 m     level 3   Boxels of 8 Plancks
 *   12 to 24 m    level 4   Boxels of 16 Plancks
 *   24 m and more level 5   Boxels of 32 Plancks
 *
 * At level 0 a leaf covers one Planck column: its height is the exact
 * heightmap height and every cover Planck holds its own Boxel. A leaf that
 * stops at a coarser level averages the fine Boxels over its footprint:
 * mean height snapped to the cell size, then the cover Boxel and the
 * underground Boxel. Those averaged Boxels fill the footprint as aligned
 * octree cells of that level.
 *
 * Each footprint node remembers the leaf it emitted, so a new focus only
 * rewrites the nodes whose band changed. Every written box marks its tile,
 * so mixing and drawing stay incremental.
 */
import { Boxel } from '../core/Boxel.js';
import { PLANCKS_PER_METRE } from '../core/constants.js';

export const TERRAIN_LOD_DISTANCES = Object.freeze([1, 2, 5, 12, 24].map(metres => metres * PLANCKS_PER_METRE));
/** Octree cell level used by each distance band, near to far. */
export const TERRAIN_LOD_LEVELS = Object.freeze([0, 1, 2, 3, 4, 5]);
export const TERRAIN_MAX_LOD_LEVEL = TERRAIN_LOD_LEVELS[TERRAIN_LOD_LEVELS.length - 1];

const OUT_OF_VIEW = -2;
const MIXED_BAND = -1;
const LOD_DISTANCE_SQUARED = TERRAIN_LOD_DISTANCES.map(distance => distance * distance);

/** Largest octree level allowed at a horizontal distance in Plancks. */
export function terrainLevelForDistance(distancePlancks) {
  for (let band = 0; band < TERRAIN_LOD_DISTANCES.length; band++) {
    if (distancePlancks <= TERRAIN_LOD_DISTANCES[band]) return TERRAIN_LOD_LEVELS[band];
  }
  return TERRAIN_MAX_LOD_LEVEL;
}

const tileKey = (tx, tz) => `${tx},${tz}`;
const boxels = new Map();

/** One shared immutable Boxel for a PBR colour. */
function boxelFor(colour) {
  let boxel = boxels.get(colour);
  if (!boxel) {
    boxel = new Boxel(colour);
    boxels.set(colour, boxel);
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
    if (top <= 0) return { size: 1, boxes, top: 0 };
    const coverBottom = Math.max(0, top - biome.groundCoverDepth);
    if (coverBottom > 0) {
      boxes.push({
        minY: 0,
        maxY: coverBottom,
        boxel: boxelFor(biome.undergroundColour)
      });
    }
    for (let y = coverBottom; y < top; y++) {
      boxes.push({ minY: y, maxY: y + 1, boxel: biome.boxelAt(x, y, z, top) });
    }
    return { size: 1, boxes, top };
  }

  /**
   * Boxels of a leaf that stops at level > 0: average the fine Boxels over
   * its footprint into one cover Boxel and one underground Boxel.
   */
  #averagedLeaf(node) {
    const biome = this.biome;
    const size = 1 << node.level;
    const far = size - 1;
    const x0 = node.x;
    const z0 = node.z;
    const topSum = biome.heightAt(x0, z0, this.noise)
      + biome.heightAt(x0 + far, z0, this.noise)
      + biome.heightAt(x0, z0 + far, this.noise)
      + biome.heightAt(x0 + far, z0 + far, this.noise);
    const average = topSum / 4;
    const limit = biome.maxHeight - (biome.maxHeight % size);
    let top = Math.round(average / size) * size;
    if (top > limit) top = limit;
    if (top < size && biome.maxHeight >= size) top = size;
    const boxes = [];
    if (top <= 0) return { size, boxes, top: 0 };
    const coverCells = Math.max(1, Math.round(biome.groundCoverDepth / size));
    const coverBottom = Math.max(0, top - coverCells * size);
    if (coverBottom > 0) {
      boxes.push({
        minY: 0,
        maxY: coverBottom,
        boxel: boxelFor(biome.undergroundColour)
      });
    }
    boxes.push({
      minY: coverBottom,
      maxY: top,
      boxel: boxelFor(biome.groundCoverColour)
    });
    return { size, boxes, top };
  }

  #markTiles(x, z, size, context) {
    const tileSize = this.tileSize;
    const minTx = Math.floor(x / tileSize);
    const maxTx = Math.floor((x + size - 1) / tileSize);
    const minTz = Math.floor(z / tileSize);
    const maxTz = Math.floor((z + size - 1) / tileSize);
    if (minTx === maxTx && minTz === maxTz) {
      context.tiles.add(tileKey(minTx, minTz));
      return;
    }
    for (let tz = minTz; tz <= maxTz; tz++) {
      for (let tx = minTx; tx <= maxTx; tx++) context.tiles.add(tileKey(tx, tz));
    }
  }

  #emitLeaf(node, leaf, context) {
    const partition = context.partition;
    const boxes = leaf.boxes;
    const x = node.x;
    const z = node.z;
    if (leaf.size === 1) {
      for (let i = 0; i < boxes.length; i++) {
        const box = boxes[i];
        partition.assignColumn(x, z, box.minY, box.maxY, box.boxel);
      }
    } else {
      const size = leaf.size;
      if (boxes.length === 2 && boxes[0].minY === 0) {
        partition.assignBoxLayers(x, z, size, boxes[0].maxY, boxes[1].maxY, boxes[0].boxel, boxes[1].boxel);
      } else {
        for (let i = 0; i < boxes.length; i++) {
          const box = boxes[i];
          partition.assignVolume(
            x, box.minY, z,
            x + size, box.maxY, z + size,
            box.boxel
          );
        }
      }
    }
    node.leaf = leaf;
    this.#markTiles(x, z, leaf.size, context);
  }

  #clearLeaf(node, context) {
    const leaf = node.leaf;
    if (!leaf) return;
    if (leaf.top > 0) {
      if (leaf.size === 1) {
        context.partition.assignColumn(node.x, node.z, 0, leaf.top, null);
      } else {
        context.partition.assignVolume(
          node.x, 0, node.z,
          node.x + leaf.size, leaf.top, node.z + leaf.size,
          null
        );
      }
    }
    node.leaf = null;
    this.#markTiles(node.x, node.z, leaf.size, context);
  }

  /**
   * Clear every leaf below `node.children` in one volume write, mark their
   * tiles and drop the children. Returns true when a leaf was present.
   */
  #collapseChildren(node, context) {
    let top = 0;
    let any = false;
    const stack = [];
    for (const child of node.children) stack.push(child);
    while (stack.length > 0) {
      const current = stack.pop();
      const leaf = current.leaf;
      if (leaf) {
        any = true;
        if (leaf.top > top) top = leaf.top;
        this.#markTiles(current.x, current.z, leaf.size, context);
      }
      if (current.children) {
        for (const child of current.children) stack.push(child);
      }
    }
    if (top > 0) {
      const size = 1 << node.level;
      context.partition.assignVolume(
        node.x, 0, node.z,
        node.x + size, top, node.z + size,
        null
      );
    }
    node.children = null;
    return any;
  }

  #removeSubtree(node, context) {
    if (node.leaf) this.#clearLeaf(node, context);
    if (node.children) this.#collapseChildren(node, context);
    node.applied = OUT_OF_VIEW;
  }

  /** Clear the thin volume between a new leaf top and the old terrain top. */
  #clearAbove(x, z, size, fromY, toY, context) {
    if (toY <= fromY) return;
    context.partition.assignVolume(x, fromY, z, x + size, toY, z + size, null);
  }

  /**
   * Replace a node's children with its own leaf. The new leaf overwrites the
   * shared volume; only old material above its top is cleared.
   */
  #replaceChildrenWithLeaf(node, context) {
    const oldLeaves = [];
    const stack = [];
    for (const child of node.children) stack.push(child);
    while (stack.length > 0) {
      const current = stack.pop();
      if (current.leaf) oldLeaves.push(current.leaf, current.x, current.z);
      if (current.children) for (const child of current.children) stack.push(child);
    }
    node.children = null;
    if (node.leaf === null) {
      const leaf = node.level === 0 ? this.#planckLeaf(node.x, node.z) : this.#averagedLeaf(node);
      this.#emitLeaf(node, leaf, context);
    }
    const top = node.leaf.top;
    for (let i = 0; i < oldLeaves.length; i += 3) {
      const oldLeaf = oldLeaves[i];
      if (oldLeaf.top > top) {
        this.#clearAbove(oldLeaves[i + 1], oldLeaves[i + 2], oldLeaf.size, top, oldLeaf.top, context);
      }
    }
  }

  /**
   * After a leaf split into finer leaves, clear the old leaf material that
   * the new leaves do not overwrite: the volume above each new leaf top and
   * any footprint with no leaf at all (out of view).
   */
  #clearSplitResidual(node, oldTop, context) {
    if (oldTop <= 0) return;
    const stack = [];
    for (const child of node.children) stack.push(child);
    while (stack.length > 0) {
      const current = stack.pop();
      const leaf = current.leaf;
      if (leaf) {
        if (oldTop > leaf.top) {
          this.#clearAbove(current.x, current.z, leaf.size, leaf.top, oldTop, context);
        }
        continue;
      }
      if (current.children) {
        for (const child of current.children) stack.push(child);
        continue;
      }
      const size = 1 << current.level;
      context.partition.assignVolume(current.x, 0, current.z, current.x + size, oldTop, current.z + size, null);
    }
  }

  #sync(node, context) {
    const size = 1 << node.level;
    const focusX = context.focusX;
    const focusZ = context.focusZ;
    const nearDx = Math.max(node.x - focusX, 0, focusX - (node.x + size));
    const nearDz = Math.max(node.z - focusZ, 0, focusZ - (node.z + size));
    const nearSquared = nearDx * nearDx + nearDz * nearDz;
    const viewSquared = context.viewDistance === Infinity ? Infinity : context.viewDistance * context.viewDistance;
    if (nearSquared > viewSquared) {
      if (node.leaf || node.children) this.#removeSubtree(node, context);
      node.applied = OUT_OF_VIEW;
      return;
    }
    const farDx = Math.max(Math.abs(node.x - focusX), Math.abs(node.x + size - focusX));
    const farDz = Math.max(Math.abs(node.z - focusZ), Math.abs(node.z + size - focusZ));
    const farSquared = farDx * farDx + farDz * farDz;
    let band = TERRAIN_MAX_LOD_LEVEL;
    for (let i = 0; i < LOD_DISTANCE_SQUARED.length; i++) {
      if (nearSquared <= LOD_DISTANCE_SQUARED[i]) { band = TERRAIN_LOD_LEVELS[i]; break; }
    }
    let farBand = TERRAIN_MAX_LOD_LEVEL;
    for (let i = 0; i < LOD_DISTANCE_SQUARED.length; i++) {
      if (farSquared <= LOD_DISTANCE_SQUARED[i]) { farBand = TERRAIN_LOD_LEVELS[i]; break; }
    }
    const insideView = farSquared <= viewSquared;
    const wholeBand = insideView && band === farBand;
    if (wholeBand && node.applied === band) return;

    if (node.level <= band) {
      if (node.children) {
        this.#replaceChildrenWithLeaf(node, context);
      } else if (node.leaf === null) {
        const leaf = node.level === 0 ? this.#planckLeaf(node.x, node.z) : this.#averagedLeaf(node);
        this.#emitLeaf(node, leaf, context);
      }
      node.applied = wholeBand ? band : MIXED_BAND;
      return;
    }

    const oldLeaf = node.leaf;
    if (oldLeaf) {
      node.leaf = null;
      this.#markTiles(node.x, node.z, oldLeaf.size, context);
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
    for (const child of node.children) this.#sync(child, context);
    if (oldLeaf) this.#clearSplitResidual(node, oldLeaf.top, context);
    node.applied = wholeBand ? band : MIXED_BAND;
  }
}
