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
 * `chunkCells(px, pz)` returns the circle of 5 m chunks that touch the load
 * circle around the player (`LOAD_RADIUS`), nearest first. Every point of the
 * clear circle (`CLEAR_RADIUS`) and of the mist band between the two circles
 * sits on loaded terrain. The view draws the inner circle solid and mists to
 * the smooth heightfield (OverlayView) across the band; the load circle keeps
 * one chunk of built terrain outside the mist so the mist never opens onto a
 * missing chunk.
 *
 * `ringCells(px, pz)` returns the prefetch ring just outside the load circle,
 * nearest to a bias point first, so the streamer builds those chunks before
 * the player walks near them.
 *
 * No mesh, face list or triangle is built here: terrain is full Mixels.
 * `TerrainChunkBuilder` is the CPU builder and the reference for the GPU
 * builder in `terrain-chunk-gpu.js` (WebGL2 fragment shaders, same record).
 */
import {CHUNK, CHUNK_SIDE, LIMIT, PERIOD, PER_METER, chunkId, wrap} from './planck.js';
import {Mixel} from './mixel.js';
import {packHeightSlabs} from './packer.js';
import {ElevationField} from './elevation-field.js';

/** Columns along one chunk edge (100 full-resolution 5 cm columns). */
export const CELLS = CHUNK;
/** Clear circle around the player in metres: no mist inside it. */
export const CLEAR_RADIUS = 7;
/** Full-mist circle around the player in metres. */
export const LOAD_RADIUS = 10;
/** Extra load reach in metres so drifting mist at the full-mist circle stays on loaded terrain. */
export const LOAD_MARGIN = .75;
/** Prefetch circle around the player in metres: the ring lies between the load and prefetch circles. */
export const PREFETCH_RADIUS = LOAD_RADIUS + CHUNK / PER_METER;

const LOAD_REACH = (LOAD_RADIUS + LOAD_MARGIN) * PER_METER;
const RING_REACH = (PREFETCH_RADIUS + LOAD_MARGIN) * PER_METER;

/** Shortest signed periodic distance from a point to one chunk interval. */
function intervalDistance(p, a, b) {
  const m = Math.round(((a + b) / 2 - p) / PERIOD);
  const q = p + m * PERIOD;
  return q < a ? a - q : q >= b ? q - b : 0;
}

/** Shortest periodic distance in Plancks from a point to one chunk square. */
function chunkDistance(px, pz, x, z) {
  return Math.hypot(intervalDistance(px, x, x + CHUNK), intervalDistance(pz, z, z + CHUNK));
}

/**
 * The circle of 5 m terrain chunks around a horizontal Planck position that
 * touch the load circle, nearest first. The union of these chunks covers the
 * clear circle and the whole mist band.
 * @param {number} px horizontal Planck position
 * @param {number} pz horizontal Planck position
 * @returns {Array<{cx:number,cz:number,id:number,x:number,z:number,edge:number,distance:number}>}
 */
export function chunkCells(px, pz) {
  if (!Number.isFinite(px) || !Number.isFinite(pz))
    throw new TypeError('chunkCells position must be finite numbers');
  const x0 = Math.floor((px - LOAD_REACH) / CHUNK), x1 = Math.floor((px + LOAD_REACH) / CHUNK);
  const z0 = Math.floor((pz - LOAD_REACH) / CHUNK), z1 = Math.floor((pz + LOAD_REACH) / CHUNK);
  const out = [];
  for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
    const cx = wrap(ix, CHUNK_SIDE), cz = wrap(iz, CHUNK_SIDE);
    const x = cx * CHUNK, z = cz * CHUNK;
    const distance = chunkDistance(px, pz, x, z);
    if (distance > LOAD_REACH) continue;
    out.push({cx, cz, id: chunkId(cx, cz), x, z, edge: CHUNK, distance});
  }
  out.sort((a, b) => a.distance - b.distance || a.id - b.id);
  return out;
}

/**
 * The prefetch ring of 5 m terrain chunks just outside the load circle: the
 * chunks that touch the prefetch circle but not the load circle, nearest to
 * the bias point first. The streamer builds this ring ahead of time so a
 * chunk is ready before the player walks near it.
 * @param {number} px horizontal Planck position
 * @param {number} pz horizontal Planck position
 * @param {number} [biasX=px] horizontal Planck point to sort the ring around
 * @param {number} [biasZ=pz] horizontal Planck point to sort the ring around
 * @returns {Array<{cx:number,cz:number,id:number,x:number,z:number,edge:number,distance:number}>}
 */
export function ringCells(px, pz, biasX = px, biasZ = pz) {
  if (!Number.isFinite(px) || !Number.isFinite(pz) || !Number.isFinite(biasX) || !Number.isFinite(biasZ))
    throw new TypeError('ringCells position must be finite numbers');
  const x0 = Math.floor((px - RING_REACH) / CHUNK), x1 = Math.floor((px + RING_REACH) / CHUNK);
  const z0 = Math.floor((pz - RING_REACH) / CHUNK), z1 = Math.floor((pz + RING_REACH) / CHUNK);
  const out = [];
  for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
    const cx = wrap(ix, CHUNK_SIDE), cz = wrap(iz, CHUNK_SIDE);
    const x = cx * CHUNK, z = cz * CHUNK;
    const load = chunkDistance(px, pz, x, z);
    if (load <= LOAD_REACH || load > RING_REACH) continue;
    const distance = chunkDistance(biasX, biasZ, x, z);
    out.push({cx, cz, id: chunkId(cx, cz), x, z, edge: CHUNK, distance});
  }
  out.sort((a, b) => a.distance - b.distance || a.id - b.id);
  return out;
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
   * Build one 5 m terrain chunk column at full 5 cm resolution.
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
