/**
 * SceneTreeBuilder — assembles one renderable hierarchy from published cached
 * roots: presentation chunks from LodView and exact cached roots from
 * AggregateBuilder. Connector octants above the chunk levels aggregate
 * occupancy and colour from their children so a far connector can still be
 * presented as a mixed proxy. Active inputs are an antichain, so every point
 * of space belongs to at most one leaf.
 *
 * Nodes consumed by the renderer expose flat Planck bounds (minX..maxZ), an
 * octree `level` (edge = 2^level Plancks), `kind` ('full' or 'mixed'),
 * `children` (8 slots or null), `occupancyFraction` and a material count map
 * for mixed nodes.
 */

import {GENERATION, RENDERING, WORLD, SPATIAL} from './constants.js';
import {DEFAULT_MATERIALS} from './material-registry.js';
import {floorDiv} from './spatial-address.js';

function failType(message) {
  throw new TypeError(message);
}

/**
 * Average sRGB colour of a node or subtree, weighted by occupied volume.
 * Full nodes use their material colour; mixed nodes combine their children
 * (or their material count map when one is present). Results are cached in
 * the optional WeakMap so a presented proxy computes its colour once.
 */
export function nodeAverageColor(node, materials, cache = null) {
  if (!node) return [0, 0, 0];
  if (node.kind === 'full') return materials.rgb(node.material);
  if (node.group && typeof node.colR === 'number') return [node.colR, node.colG, node.colB];
  if (cache && cache.has(node)) return cache.get(node);
  const counts = node.materialCounts || node.materialCells;
  if (counts) {
    let r = 0, g = 0, b = 0, total = 0;
    for (const [material, count] of counts) {
      const w = Number(count);
      if (!(w > 0)) continue;
      const c = materials.rgb(material);
      r += c[0] * w;
      g += c[1] * w;
      b += c[2] * w;
      total += w;
    }
    const out = total > 0 ? [r / total, g / total, b / total] : [0, 0, 0];
    if (cache) cache.set(node, out);
    return out;
  }
  if (node.children) {
    let r = 0, g = 0, b = 0, total = 0;
    for (let i = 0; i < 8; i++) {
      const child = node.children[i];
      if (!child) continue;
      const volume = (child.occupancyFraction ?? 0) * (2 ** child.level) ** 3;
      if (!(volume > 0)) continue;
      const c = nodeAverageColor(child, materials, cache);
      r += c[0] * volume;
      g += c[1] * volume;
      b += c[2] * volume;
      total += volume;
    }
    const out = total > 0 ? [r / total, g / total, b / total] : [0, 0, 0];
    if (cache) cache.set(node, out);
    return out;
  }
  return [0, 0, 0];
}

function nodeEdge(node) {
  return 2 ** node.level;
}

function nodePlankVolume(node) {
  const e = 2 ** node.level;
  return e * e * e;
}

export class SceneTreeBuilder {
  constructor({
    materials = DEFAULT_MATERIALS,
    rootChunkLevel = GENERATION.LOD_ROOT_CELL_LEVEL + Math.log2(GENERATION.LOD_CELLS_PER_CHUNK),
    viewMetres = RENDERING.VIEW_METRES,
    marginMetres = GENERATION.LOD_VIEW_MARGIN_METRES
  } = {}) {
    if (!materials || typeof materials.rgb !== 'function')
      failType('SceneTreeBuilder needs a MaterialRegistry');
    this.materials = materials;
    this.rootChunkLevel = rootChunkLevel;
    this.unit = 2 ** rootChunkLevel;
    const spanPlanck = 2 * (WORLD.WORLD_TOP_PLANCKS - WORLD.WORLD_FLOOR_PLANCKS);
    const viewPlanck = 4 * ((viewMetres + marginMetres) / SPATIAL.PLANCK_METRES);
    const minimum = Math.max(spanPlanck, viewPlanck);
    this.rootLevel = Math.max(rootChunkLevel + 1, Math.ceil(Math.log2(minimum)));
    this.blocksPerRoot = 2 ** (this.rootLevel - rootChunkLevel);
    this.exactCache = new WeakMap();
    this.lastStats = null;
  }

  _convertExact(node) {
    if (!node) return null;
    const cached = this.exactCache.get(node);
    if (cached) return cached;
    const b = node.bounds;
    const flat = {
      level: node.level, cx: node.cx, cy: node.cy, cz: node.cz,
      minX: b.min.x, minY: b.min.y, minZ: b.min.z,
      maxX: b.max.x, maxY: b.max.y, maxZ: b.max.z,
      bounds: b,
      kind: node.kind,
      material: node.material ?? null,
      state: node.state ?? null,
      occupancyFraction: node.occupancyFraction,
      materialCounts: null,
      children: null,
      references: node.references ?? null
    };
    if (node.materialCounts) {
      const counts = new Map();
      for (const [material, count] of node.materialCounts) counts.set(material, Number(count));
      flat.materialCounts = counts;
    }
    flat.group = false;
    if (node.children) {
      const children = new Array(8).fill(null);
      for (let i = 0; i < 8; i++) children[i] = this._convertExact(node.children[i]);
      flat.children = Object.freeze(children);
    }
    return flat;
  }

  /**
   * Build the scene hierarchy around a camera.
   * @param {{camera: {x:number,y:number,z:number}, chunks: object[], exactRoots?: object[]}} input
   * @returns {{root: object, nodeCount: number, skipped: number, rootLevel: number}}
   */
  build({camera, chunks = [], exactRoots = []} = {}) {
    if (!camera || typeof camera !== 'object')
      failType('SceneTreeBuilder.build needs a camera');
    const camX = camera.x / SPATIAL.PLANCK_METRES;
    const camY = camera.y / SPATIAL.PLANCK_METRES;
    const camZ = camera.z / SPATIAL.PLANCK_METRES;
    if (![camX, camY, camZ].every(Number.isFinite))
      failType('SceneTreeBuilder camera coordinates must be finite');
    // Choose the smallest power-of-two block root (in chunk-edge blocks) that
    // contains the camera and every active leaf: smaller roots mean fewer
    // connector levels along every ray.
    let minX = camX, maxX = camX, minY = camY, maxY = camY, minZ = camZ, maxZ = camZ;
    let maxChunkLevel = -1;
    for (const chunk of chunks) {
      if (!chunk || !chunk.node) continue;
      if (chunk.node.level > maxChunkLevel) maxChunkLevel = chunk.node.level;
      if (chunk.node.minX < minX) minX = chunk.node.minX;
      if (chunk.node.maxX > maxX) maxX = chunk.node.maxX;
      if (chunk.node.minY < minY) minY = chunk.node.minY;
      if (chunk.node.maxY > maxY) maxY = chunk.node.maxY;
      if (chunk.node.minZ < minZ) minZ = chunk.node.minZ;
      if (chunk.node.maxZ > maxZ) maxZ = chunk.node.maxZ;
    }
    for (const rootNode of exactRoots) {
      if (!rootNode) continue;
      const b = rootNode.bounds;
      if (b.min.x < minX) minX = b.min.x;
      if (b.max.x > maxX) maxX = b.max.x;
      if (b.min.y < minY) minY = b.min.y;
      if (b.max.y > maxY) maxY = b.max.y;
      if (b.min.z < minZ) minZ = b.min.z;
      if (b.max.z > maxZ) maxZ = b.max.z;
    }
    const unit = this.unit;
    const blockMinX = floorDiv(Math.floor(minX), unit);
    const blockMinY = floorDiv(Math.floor(minY), unit);
    const blockMinZ = floorDiv(Math.floor(minZ), unit);
    const blockMaxX = floorDiv(Math.ceil(maxX) - 1, unit);
    const blockMaxY = floorDiv(Math.ceil(maxY) - 1, unit);
    const blockMaxZ = floorDiv(Math.ceil(maxZ) - 1, unit);
    let blocks = 1;
    while (blocks < blockMaxX - blockMinX + 1 || blocks < blockMaxY - blockMinY + 1 ||
           blocks < blockMaxZ - blockMinZ + 1) blocks *= 2;
    const rootLevel = Math.max(this.rootChunkLevel + Math.log2(blocks), maxChunkLevel + 1);
    this.lastRootLevel = rootLevel;
    const rootMinX = blockMinX * unit;
    const rootMinY = blockMinY * unit;
    const rootMinZ = blockMinZ * unit;
    const root = this._connector(rootLevel, rootMinX, rootMinY, rootMinZ);
    const connectors = [root];
    let skipped = 0;
    let leafCount = 0;

    const insert = (chunk, leafNode) => {
      if (!leafNode) return;
      if (chunk.minX < root.minX || chunk.maxX > root.maxX ||
          chunk.minY < root.minY || chunk.maxY > root.maxY ||
          chunk.minZ < root.minZ || chunk.maxZ > root.maxZ) {
        skipped++;
        return;
      }
      let node = root;
      for (let g = rootLevel; g > chunk.level; g--) {
        const half = 2 ** (g - 1);
        const dx = chunk.minX >= node.minX + half ? 1 : 0;
        const dy = chunk.minY >= node.minY + half ? 1 : 0;
        const dz = chunk.minZ >= node.minZ + half ? 1 : 0;
        const idx = dx + 2 * dy + 4 * dz;
        if (g - 1 === chunk.level) {
          if (node.children[idx]) throw new RangeError('Scene chunks overlap');
          node.children[idx] = leafNode;
          leafCount++;
          return;
        }
        let child = node.children[idx];
        if (!child) {
          child = this._connector(g - 1,
            node.minX + dx * half, node.minY + dy * half, node.minZ + dz * half);
          node.children[idx] = child;
          connectors.push(child);
        }
        node = child;
      }
      throw new RangeError('Scene chunk level is not below the root level');
    };

    for (const chunk of chunks) {
      if (!chunk || !chunk.node) continue;
      insert(chunk.node, chunk.node);
    }
    for (const rootNode of exactRoots) {
      if (!rootNode) continue;
      const converted = this._convertExact(rootNode);
      insert(converted, converted);
    }

    // Finalize connectors bottom-up: only occupancy is aggregated here.
    // Colour is derived lazily if a connector is ever presented as a proxy.
    const finalize = node => {
      if (!node.group) return node;
      let childPresent = false;
      let occupiedPlanck = 0;
      const edge = nodeEdge(node);
      for (let i = 0; i < 8; i++) {
        const child = node.children[i];
        if (!child) continue;
        finalize(child);
        childPresent = true;
        occupiedPlanck += (child.occupancyFraction ?? 0) * nodePlankVolume(child);
      }
      if (!childPresent) return null;
      const capacity = edge * edge * edge;
      node.occupancyFraction = capacity > 0
        ? Math.min(1, Math.max(0, occupiedPlanck / capacity)) : 0;
      return node;
    };
    finalize(root);
    for (const node of connectors) Object.freeze(node);
    Object.freeze(root);
    this.lastStats = Object.freeze({
      nodeCount: connectors.length + leafCount,
      connectors: connectors.length,
      leaves: leafCount,
      skipped,
      rootLevel
    });
    return Object.freeze({
      root,
      rootLevel,
      stats: this.lastStats
    });
  }

  _connector(level, minX, minY, minZ) {
    const edge = 2 ** level;
    return {
      level,
      cx: floorDiv(minX, edge),
      cy: floorDiv(minY, edge),
      cz: floorDiv(minZ, edge),
      minX, minY, minZ,
      maxX: minX + edge, maxY: minY + edge, maxZ: minZ + edge,
      kind: 'mixed',
      material: null,
      group: true,
      occupancyFraction: 0,
      children: new Array(8).fill(null)
    };
  }
}
