/**
 * Terrain chunk — one full-resolution 4 m chunk of the shared World.
 *
 * A terrain chunk is a fixed square column of 200 x 200 Plancks (4 m x 4 m,
 * CHUNK = 200 PL) at full 2 cm Planck resolution. Its record holds the column
 * heights and the greedy Mixel records of one full-support vertical stack and
 * the layers the surface crosses. Mixels are stored in the one shared octree
 * partition through World.addMixels; the terrain chunk record is only the
 * streaming and draw unit.
 *
 * `chunkCells(px, pz)` returns the 3 x 3 court of 4 m chunks around the chunk
 * that holds the player, nearest first. That is 9 chunks / 12 m square. The
 * view draws those chunks at full detail; beyond the court it dithers to the
 * smooth heightfield (OverlayView).
 *
 * No mesh, face list or triangle is built here: terrain is full Mixels.
 */
import {CHUNK, CHUNK_SIDE, LIMIT, PERIOD, chunkId, wrap} from './planck.js';
import {Mixel} from './mixel.js';
import {packHeightSlabs} from './packer.js';
import {ElevationField} from './elevation-field.js';

/** Number of chunks along one side of the full-resolution court (3 x 3). */
export const COURT = 3;
/** Columns along one chunk edge (200 full-resolution 2 cm columns). */
export const CELLS = CHUNK;

/** Shortest signed periodic distance from a point to one chunk interval. */
function intervalDistance(p, a, b) {
  const m = Math.round(((a + b) / 2 - p) / PERIOD);
  const q = p + m * PERIOD;
  return q < a ? a - q : q >= b ? q - b : 0;
}

/**
 * The 3 x 3 court of 4 m terrain chunks around a horizontal Planck position.
 * @param {number} px horizontal Planck position
 * @param {number} pz horizontal Planck position
 * @returns {Array<{cx:number,cz:number,id:number,x:number,z:number,edge:number,distance:number}>}
 */
export function chunkCells(px, pz) {
  if (!Number.isFinite(px) || !Number.isFinite(pz))
    throw new TypeError('chunkCells position must be finite numbers');
  const qx = Math.floor(px / CHUNK), qz = Math.floor(pz / CHUNK);
  const half = (COURT - 1) >> 1;
  const out = [];
  for (let dz = -half; dz <= half; dz++) for (let dx = -half; dx <= half; dx++) {
    const ix = qx + dx, iz = qz + dz;
    const cx = wrap(ix, CHUNK_SIDE), cz = wrap(iz, CHUNK_SIDE);
    const x = cx * CHUNK, z = cz * CHUNK;
    const distance = Math.max(intervalDistance(px, x, x + CHUNK), intervalDistance(pz, z, z + CHUNK));
    out.push({cx, cz, id: chunkId(cx, cz), x, z, edge: CHUNK, distance});
  }
  out.sort((a, b) => a.distance - b.distance || a.id - b.id);
  return out;
}

/**
 * The ring of 4 m terrain chunks around the 3 x 3 court: the outer border of
 * the 5 x 5 block around the player's chunk, nearest first. The streamer
 * builds this ring ahead of time so a chunk is ready before the court shifts.
 * @param {number} px horizontal Planck position
 * @param {number} pz horizontal Planck position
 * @param {number} [biasX=px] horizontal Planck point to sort the ring around
 * @param {number} [biasZ=pz] horizontal Planck point to sort the ring around
 * @returns {Array<{cx:number,cz:number,id:number,x:number,z:number,edge:number,distance:number}>}
 */
export function ringCells(px, pz, biasX = px, biasZ = pz) {
  if (!Number.isFinite(px) || !Number.isFinite(pz) || !Number.isFinite(biasX) || !Number.isFinite(biasZ))
    throw new TypeError('ringCells position must be finite numbers');
  const qx = Math.floor(px / CHUNK), qz = Math.floor(pz / CHUNK);
  const half = (COURT - 1) >> 1, reach = half + 1;
  const out = [];
  for (let dz = -reach; dz <= reach; dz++) for (let dx = -reach; dx <= reach; dx++) {
    if (Math.abs(dx) <= half && Math.abs(dz) <= half) continue;
    const ix = qx + dx, iz = qz + dz;
    const cx = wrap(ix, CHUNK_SIDE), cz = wrap(iz, CHUNK_SIDE);
    const x = cx * CHUNK, z = cz * CHUNK;
    const distance = Math.max(intervalDistance(biasX, x, x + CHUNK), intervalDistance(biasZ, z, z + CHUNK));
    out.push({cx, cz, id: chunkId(cx, cz), x, z, edge: CHUNK, distance});
  }
  out.sort((a, b) => a.distance - b.distance || a.id - b.id);
  return out;
}

/** Number of chunks along one side of the prefetched ring around the court (5 x 5). */
export const RING = COURT + 2;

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
   * Build one 4 m terrain chunk column at full 2 cm resolution.
   * @param {number} cx horizontal chunk coordinate (wraps on CHUNK_SIDE)
   * @param {number} cz horizontal chunk coordinate (wraps on CHUNK_SIDE)
   * @returns {object} chunk record
   */
  buildChunk(cx, cz) {
    if (!Number.isInteger(cx) || !Number.isInteger(cz))
      throw new TypeError('Chunk coordinates must be integers');
    const wcx = wrap(cx, CHUNK_SIDE), wcz = wrap(cz, CHUNK_SIDE);
    const x = wcx * CHUNK, z = wcz * CHUNK;
    const count = CHUNK * CHUNK;
    const heights = new Int32Array(count);
    let low = Infinity, high = -Infinity;
    for (let iz = 0; iz < CHUNK; iz++) for (let ix = 0; ix < CHUNK; ix++) {
      const h = this.field.height(x + ix, z + iz);
      const col = ix + CHUNK * iz;
      heights[col] = h;
      if (h < low) low = h;
      if (h > high) high = h;
    }

    const cyLow = -Math.floor(LIMIT / CHUNK);
    const cyHigh = Math.min(Math.floor(LIMIT / CHUNK) - 1, Math.floor((high - 1) / CHUNK));
    const layers = [], mixels = [];
    const local = new Int32Array(count);
    for (let cy = cyLow; cy <= cyHigh; cy++) {
      const base = cy * CHUNK;
      if (base + CHUNK <= low) {
        const mixel = new Mixel(x, base, z, CHUNK, CHUNK, CHUNK, this.material);
        layers.push({cy, base, full: true, mixels: [mixel]});
        mixels.push(mixel);
        continue;
      }
      let any = 0;
      for (let col = 0; col < count; col++) {
        const n = Math.max(0, Math.min(CHUNK, heights[col] - base));
        local[col] = n;
        if (n) any++;
      }
      if (!any) continue;
      const slabs = packHeightSlabs({
        x: 0, y: 0, z: 0, w: CHUNK, h: CHUNK, l: CHUNK, heights: local, occupant: this.material
      });
      const layerMixels = slabs.map(m => new Mixel(
        x + m.x, base + m.y, z + m.z, m.w, m.h, m.l, this.material
      ));
      layers.push({cy, base, full: false, mixels: layerMixels});
      for (const mixel of layerMixels) mixels.push(mixel);
    }

    return {
      key: chunkId(wcx, wcz), cx: wcx, cz: wcz, edge: CHUNK, x, z, heights,
      low, high,
      base: cyLow * CHUNK,
      layers, mixels
    };
  }
}
