/**
 * Terrain chunk — one full-resolution 5 m chunk of the shared World.
 *
 * A terrain chunk is a fixed square column of 100 x 100 Plancks (5 m x 5 m,
 * CHUNK = 100 PL) at full 5 cm Planck resolution. Its record holds the column
 * heights and the greedy Mixel records of one full-support vertical stack and
 * the layers the surface crosses. Mixels are stored in the one shared octree
 * partition through World.addMixels; the terrain chunk record is only the
 * streaming and draw unit.
 *
 * `chunkCells(px, pz)` returns the 3 x 3 court of 5 m chunks around the chunk
 * that holds the player, nearest first. That is 9 chunks / 15 m square. With
 * a court shift (`courtShift`, one chunk along the look direction) the court
 * is centred one chunk out front, so it holds an extra row ahead and no row
 * behind. The view draws those chunks at full detail; beyond the court it
 * dithers to the smooth heightfield (OverlayView).
 *
 * No mesh, face list or triangle is built here: terrain is full Mixels.
 */
import {CHUNK, CHUNK_SIDE, LIMIT, PERIOD, chunkId, wrap} from './planck.js';
import {Mixel} from './mixel.js';
import {packHeightSlabs} from './packer.js';
import {ElevationField} from './elevation-field.js';

/** Number of chunks along one side of the full-resolution court (3 x 3). */
export const COURT = 3;
/** Columns along one chunk edge (80 full-resolution 5 cm columns). */
export const CELLS = CHUNK;

/** Forward margin in look axis score that keeps the court on one axis near a diagonal. */
const SHIFT_MARGIN = .2;

/**
 * Chunk shift of the 3 x 3 court for a camera yaw in radians: one chunk out
 * front along the dominant look axis and no row behind. `previous` is the
 * last shift; it keeps the court on the same axis until the look passes the
 * diagonal by a small margin, so small turns do not rebuild the court.
 * @param {number|null} yaw camera yaw in radians, or null for no shift
 * @param {{dx:number,dz:number}|null} [previous=null] last shift
 * @returns {{dx:number,dz:number}}
 */
export function courtShift(yaw, previous = null) {
  if (yaw == null) return {dx: 0, dz: 0};
  if (!Number.isFinite(yaw)) throw new TypeError('courtShift yaw must be a finite number');
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const ax = Math.abs(fx), az = Math.abs(fz);
  const px = previous?.dx ?? 0, pz = previous?.dz ?? 0;
  if (px && az > ax + SHIFT_MARGIN) return {dx: 0, dz: fz >= 0 ? 1 : -1};
  if (pz && ax > az + SHIFT_MARGIN) return {dx: fx >= 0 ? 1 : -1, dz: 0};
  if (px) return {dx: fx >= 0 ? 1 : -1, dz: 0};
  if (pz) return {dx: 0, dz: fz >= 0 ? 1 : -1};
  return ax >= az ? {dx: fx >= 0 ? 1 : -1, dz: 0} : {dx: 0, dz: fz >= 0 ? 1 : -1};
}

/** Shortest signed periodic distance from a point to one chunk interval. */
function intervalDistance(p, a, b) {
  const m = Math.round(((a + b) / 2 - p) / PERIOD);
  const q = p + m * PERIOD;
  return q < a ? a - q : q >= b ? q - b : 0;
}

/**
 * The 3 x 3 court of 4 m terrain chunks around a horizontal Planck position,
 * centred on the chunk shifted by `shift` (one row out front when courtShift
 * gives a look direction). Distance is measured from the position, so the
 * player's own chunk is first.
 * @param {number} px horizontal Planck position
 * @param {number} pz horizontal Planck position
 * @param {{dx:number,dz:number}|null} [shift=null] court shift in chunks
 * @returns {Array<{cx:number,cz:number,id:number,x:number,z:number,edge:number,distance:number}>}
 */
export function chunkCells(px, pz, shift = null) {
  if (!Number.isFinite(px) || !Number.isFinite(pz))
    throw new TypeError('chunkCells position must be finite numbers');
  const sx = shift?.dx ?? 0, sz = shift?.dz ?? 0;
  if (!Number.isInteger(sx) || !Number.isInteger(sz))
    throw new TypeError('chunkCells shift must be integer chunks');
  const qx = Math.floor(px / CHUNK) + sx, qz = Math.floor(pz / CHUNK) + sz;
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
 * the 5 x 5 block around the court's centre chunk (the player's chunk shifted
 * by `shift`), nearest first. The streamer builds this ring ahead of time so
 * a chunk is ready before the court shifts.
 * @param {number} px horizontal Planck position
 * @param {number} pz horizontal Planck position
 * @param {number} [biasX=px] horizontal Planck point to sort the ring around
 * @param {number} [biasZ=pz] horizontal Planck point to sort the ring around
 * @param {{dx:number,dz:number}|null} [shift=null] court shift in chunks
 * @returns {Array<{cx:number,cz:number,id:number,x:number,z:number,edge:number,distance:number}>}
 */
export function ringCells(px, pz, biasX = px, biasZ = pz, shift = null) {
  if (!Number.isFinite(px) || !Number.isFinite(pz) || !Number.isFinite(biasX) || !Number.isFinite(biasZ))
    throw new TypeError('ringCells position must be finite numbers');
  const sx = shift?.dx ?? 0, sz = shift?.dz ?? 0;
  if (!Number.isInteger(sx) || !Number.isInteger(sz))
    throw new TypeError('ringCells shift must be integer chunks');
  const qx = Math.floor(px / CHUNK) + sx, qz = Math.floor(pz / CHUNK) + sz;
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
   * Build one 4 m terrain chunk column at full 5 cm resolution.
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
