/**
 * LOD terrain — one chunk of the shared fixed octree at one level of detail.
 *
 * One chunk octree always has CHUNK (64) cells per edge. The LOD level picks
 * the cell edge in base Plancks (1, 2, 4 or 8 cm), so a chunk cube is 64, 128,
 * 256 or 512 Plancks wide. Its root is one 64^3 octree whose leaves are cells
 * of that edge; Mixel extents and addresses are base Planck extents and
 * addresses.
 *
 * Square LOD court (`lodChunks`): around a horizontal player position the
 * world is covered by level chunks selected by a quadtree over the horizontal
 * chunk columns. The court is a square region (Chebyshev distance in base
 * Plancks, wrapped on the world period):
 *
 *   LOD 0  1 cm   the 4 closest chunks (the LOD 1 chunk that holds the player)
 *   LOD 1  2 cm   LOD 2 chunks within LOD_SPLIT[2]
 *   LOD 2  4 cm   LOD 3 chunks within LOD_SPLIT[3]
 *   LOD 3  8 cm   all LOD 3 chunks within LOD_REACH
 *   beyond       far smoothness patches (OverlayView)
 *
 * Every leaf chunk is a real chunk of the one shared fixed partition; the
 * octree inside it is the source of truth for rendering, solidity and
 * material collision. No mesh or surface is built here.
 */
import {
  CHUNK, PERIOD, LIMIT, LODS, MAX_LOD, lodEdge, lodSIDE, lodChunkId, wrap
} from './planck.js';
import {Mixel} from './mixel.js';
import {packHeightfield} from './packer.js';
import {ElevationField} from './elevation-field.js';

/** Horizontal square reach of detailed LOD chunks, in Plancks (10.24 m). */
export const LOD_REACH = 1024;
/**
 * Split thresholds in Plancks for parent chunk levels 1, 2 and 3. A chunk
 * splits into its four horizontal children when its square distance to the
 * player is below the threshold, or when it holds the player point (level 1:
 * threshold 0 -> only the player's own chunk splits, giving the 4 closest
 * 1 cm chunks).
 */
export const LOD_SPLIT = Object.freeze([0, 0, 128, 320]);

/** Shortest signed periodic distance from a point to one interval copy. */
function intervalDistance(p, a, b) {
  const m = Math.round(((a + b) / 2 - p) / PERIOD);
  const q = p + m * PERIOD;
  return q < a ? a - q : q >= b ? q - b : 0;
}

/** True when a periodic copy of point p lies in the half-open interval. */
function intervalHolds(p, a, b) {
  const m = Math.round(((a + b) / 2 - p) / PERIOD);
  const q = p + m * PERIOD;
  return q >= a && q < b;
}

/**
 * Chunk columns of the square LOD court around a horizontal position.
 *
 * @param {number} px wrapped horizontal Planck position
 * @param {number} pz wrapped horizontal Planck position
 * @param {number} [reach=LOD_REACH] square reach of the coarsest level, Plancks
 * @returns {Array<{lod:number,cx:number,cz:number,id:number,edge:number,x:number,z:number,distance:number}>}
 *   one leaf chunk column per square of the court, no overlaps and no gaps
 */
export function lodChunks(px, pz, reach = LOD_REACH) {
  if (!Number.isFinite(px) || !Number.isFinite(pz))
    throw new TypeError('lodChunks position must be finite numbers');
  if (!Number.isFinite(reach) || reach <= 0)
    throw new RangeError('lodChunks reach must be a positive finite number');
  const out = [];
  const top = MAX_LOD, topEdge = lodEdge(top);
  const qx = Math.floor(px / topEdge), qz = Math.floor(pz / topEdge);
  const span = Math.ceil(reach / topEdge) + 1;

  const visit = (lod, ix, iz, topLevel) => {
    const edge = lodEdge(lod);
    const x0 = ix * edge, z0 = iz * edge, x1 = x0 + edge, z1 = z0 + edge;
    const d = Math.max(intervalDistance(px, x0, x1), intervalDistance(pz, z0, z1));
    if (topLevel && d >= reach) return;
    const holds = intervalHolds(px, x0, x1) && intervalHolds(pz, z0, z1);
    if (lod > 0 && (holds || d < LOD_SPLIT[lod])) {
      const h = lod - 1;
      visit(h, ix * 2, iz * 2, false);
      visit(h, ix * 2 + 1, iz * 2, false);
      visit(h, ix * 2, iz * 2 + 1, false);
      visit(h, ix * 2 + 1, iz * 2 + 1, false);
      return;
    }
    const side = lodSIDE(lod);
    const cx = wrap(ix, side), cz = wrap(iz, side);
    out.push({
      lod, cx, cz, id: lodChunkId(lod, cx, cz), edge, cell: LODS[lod],
      x: cx * edge, z: cz * edge, distance: d
    });
  };

  for (let kz = -span; kz <= span; kz++)
    for (let kx = -span; kx <= span; kx++)
      visit(top, qx + kx, qz + kz, true);
  return out;
}

/**
 * Build one chunk octree root for a one-chunk heightfield. `local` holds the
 * solid cell count in [0, CHUNK] for each of the 64 x 64 columns, indexed
 * `x + CHUNK * z`. A node is full or empty from the min/max column height
 * over its XZ footprint and splits only where the surface crosses it.
 */
export function buildChunkHeightRoot(local) {
  const visit = (lx, y0, lz, size) => {
    let min = CHUNK, max = 0;
    for (let dz = 0; dz < size; dz++) {
      const row = (lz + dz) * CHUNK;
      for (let dx = 0; dx < size; dx++) {
        const h = local[row + lx + dx];
        if (h < min) min = h;
        if (h > max) max = h;
      }
    }
    if (y0 >= max) return false;
    if (y0 + size <= min) return true;
    if (size === 1) return true;
    const half = size >> 1;
    const children = new Array(8);
    for (let i = 0; i < 8; i++)
      children[i] = visit(
        lx + (i & 1) * half, y0 + ((i >> 1) & 1) * half, lz + ((i >> 2) & 1) * half, half
      );
    return typeof children[0] === 'boolean' && children.every(c => c === children[0]) ? children[0] : children;
  };
  return visit(0, 0, 0, CHUNK);
}

export class TerrainChunkBuilder {
  /**
   * @param {object} [options]
   * @param {ElevationField} [options.field] height field to sample
   * @param {*} [options.material='earth'] occupant stored on built Mixels
   */
  constructor({field = new ElevationField(), material = 'earth'} = {}) {
    if (!field || typeof field.height !== 'function')
      throw new TypeError('TerrainChunkBuilder needs an ElevationField');
    if (material == null)
      throw new TypeError('TerrainChunkBuilder needs a material occupant');
    this.field = field;
    this.material = material;
  }

  /**
   * Build one terrain chunk column at one LOD level: every vertical chunk
   * layer from the bottom of the world up to the terrain surface. The record
   * carries the chunk roots, the full Mixel records and the per-cell terrain
   * heights (world Plancks of the top solid surface) for water queries.
   *
   * @param {number} cx horizontal chunk coordinate at this LOD
   * @param {number} cz horizontal chunk coordinate at this LOD
   * @param {number} [lod=0] LOD level in [0, MAX_LOD]
   * @returns {object} chunk record
   */
  buildChunk(cx, cz, lod = 0) {
    if (!Number.isInteger(cx) || !Number.isInteger(cz))
      throw new TypeError('Chunk coordinates must be integers');
    if (!Number.isInteger(lod) || lod < 0 || lod > MAX_LOD)
      throw new RangeError(`Chunk LOD must be an integer in [0, ${MAX_LOD}]`);
    const cell = LODS[lod], edge = lodEdge(lod), side = lodSIDE(lod);
    const wcx = wrap(cx, side), wcz = wrap(cz, side);
    const x = wcx * edge, z = wcz * edge;
    const half = cell >> 1;
    const cells = CHUNK * CHUNK;
    const heightCells = new Int32Array(cells);
    const heights = new Int32Array(cells);
    let low = Infinity, high = -Infinity;
    for (let iz = 0; iz < CHUNK; iz++) for (let ix = 0; ix < CHUNK; ix++) {
      const px = x + ix * cell + half, pz = z + iz * cell + half;
      const hCells = Math.round(this.field.height(px, pz) / cell);
      const col = ix + CHUNK * iz;
      heightCells[col] = hCells;
      heights[col] = hCells * cell;
      if (hCells < low) low = hCells;
      if (hCells > high) high = hCells;
    }

    const cyLow = -Math.floor(LIMIT / edge);
    const cyHigh = Math.min(Math.floor(LIMIT / edge) - 1, Math.floor((high - 1) / CHUNK));
    const layers = [], mixels = [];
    for (let cy = cyLow; cy <= cyHigh; cy++) {
      const baseCells = cy * CHUNK, base = cy * edge;
      if (baseCells + CHUNK <= low) {
        const mixel = new Mixel(x, base, z, edge, edge, edge, this.material);
        layers.push({cy, base, root: true, mixels: [mixel]});
        mixels.push(mixel);
        continue;
      }
      const local = new Int32Array(cells);
      let count = 0;
      for (let col = 0; col < cells; col++) {
        const n = Math.max(0, Math.min(CHUNK, heightCells[col] - baseCells));
        local[col] = n;
        count += n;
      }
      if (!count) continue;
      const cellMixels = packHeightfield({
        x: 0, y: 0, z: 0, w: CHUNK, h: CHUNK, l: CHUNK, heights: local, occupant: this.material
      });
      const layerMixels = cellMixels.map(m => new Mixel(
        x + m.x * cell, base + m.y * cell, z + m.z * cell,
        m.w * cell, m.h * cell, m.l * cell, this.material
      ));
      layers.push({cy, base, root: buildChunkHeightRoot(local), mixels: layerMixels});
      for (const mixel of layerMixels) mixels.push(mixel);
    }

    return {
      key: lodChunkId(lod, wcx, wcz), cx: wcx, cz: wcz, lod, cell, edge, x, z,
      heights, low: low * cell, high: high * cell,
      base: cyLow * edge,
      top: layers.length ? layers[layers.length - 1].base + edge : cyLow * edge,
      layers, mixels
    };
  }
}
