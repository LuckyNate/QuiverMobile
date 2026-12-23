/**
 * Terrain chunk — one full-resolution 10 m chunk of the shared World.
 *
 * A terrain chunk is a fixed square column of 100 x 100 Plancks (10 m x 10 m,
 * CHUNK = 100 PL) at full 10 cm Planck resolution. Its record holds the column
 * heights and the greedy Mixel records of one full-support vertical stack and
 * the layers the surface crosses. Mixels are stored in the one shared octree
 * partition through World.addMixels; the terrain chunk record is only the
 * streaming and draw unit.
 *
 * Everything numeric comes from `terrain-spec.js`:
 *
 *   CHUNK_PLANCKS   100 PL per chunk edge (10 m at 10 PL/m)
 *   CLEAR_RADIUS    5 m   inner clear circle (no mist inside it)
 *   LOAD_RADIUS     10 m  outer full-mist circle
 *   LOAD_MARGIN     0.75 m extra loaded reach past the load circle
 *   PREFETCH_RADIUS 20 m  outer edge of the prefetch ring
 *
 * Classes and helpers in this file:
 *
 *   ChunkCell          one chunk square in the load or prefetch ring
 *   ChunkRing          circle selection: load cells and prefetch cells
 *   TerrainChunkBuilder CPU chunk builder and reference for the GPU builder
 *   createChunkRecord  builds the plain chunk record both builders return
 *
 * `chunkCells(px, pz)` and `ringCells(px, pz, biasX, biasZ)` are thin
 * function wrappers around the shared `chunkRing` planner, kept for callers
 * and tests that import functions.
 *
 * The load circle: `chunkCells` returns every 10 m chunk whose square is
 * within `LOAD_REACH_PLANCKS` of the player, nearest first. Every point of the
 * clear circle and of the mist band between the two circles sits on loaded
 * terrain. The view draws the inner circle solid and mists to the smooth
 * heightfield (OverlayView) across the band; the load circle keeps built
 * terrain past the mist so the mist never opens onto a missing chunk.
 *
 * The prefetch ring: `ringCells` returns the chunks between the load circle
 * and the prefetch circle, sorted by distance to a bias point (the streamer
 * passes a point 2 m ahead in the walk direction).
 *
 * No mesh, face list or triangle is built here: terrain is full Mixels. The
 * GPU builder in `terrain-chunk-gpu.js` returns the same record through the
 * same `createChunkRecord` helper.
 */
import {CHUNK_SIDE, LIMIT, PERIOD, chunkId, wrap} from './planck.js';
import {Mixel} from './mixel.js';
import {packHeightSlabs} from './packer.js';
import {ElevationField} from './elevation-field.js';
import {
  CHUNK_PLANCKS, CHUNK_COLUMNS, CHUNK_COLUMN_COUNT,
  FIRST_LAYER, LAST_LAYER, FIRST_LAYER_PLANCK,
  CLEAR_RADIUS, LOAD_RADIUS, LOAD_MARGIN, PREFETCH_RADIUS,
  LOAD_REACH_PLANCKS, PREFETCH_REACH_PLANCKS
} from './terrain-spec.js';
export {CLEAR_RADIUS, LOAD_RADIUS, LOAD_MARGIN, PREFETCH_RADIUS};

/** Columns along one chunk edge (100 full-resolution 10 cm columns). */
export const CELLS = CHUNK_COLUMNS;

/**
 * One 10 m chunk square in the load circle or the prefetch ring.
 * `x` and `z` are the chunk's minimum Planck corner; `distance` is the
 * shortest periodic distance in Plancks from the sort point to the square.
 */
export class ChunkCell {
  /**
   * @param {number} cx wrapped chunk coordinate on X
   * @param {number} cz wrapped chunk coordinate on Z
   * @param {number} distance sort distance in Plancks
   */
  constructor(cx, cz, distance) {
    this.cx = cx;
    this.cz = cz;
    this.id = chunkId(cx, cz);
    this.x = cx * CHUNK_PLANCKS;
    this.z = cz * CHUNK_PLANCKS;
    this.edge = CHUNK_PLANCKS;
    this.distance = distance;
  }
}

/**
 * ChunkRing — chooses the 10 m chunks of the load circle and the prefetch ring.
 * Distances wrap on the fixed periodic world (PERIOD Plancks on X and Z).
 */
export class ChunkRing {
  /**
   * @param {object} [options]
   * @param {number} [options.loadReach=LOAD_REACH_PLANCKS] load radius in Plancks
   * @param {number} [options.prefetchReach=PREFETCH_REACH_PLANCKS] prefetch radius in Plancks
   */
  constructor({
    loadReach = LOAD_REACH_PLANCKS,
    prefetchReach = PREFETCH_REACH_PLANCKS
  } = {}) {
    this.loadReach = loadReach;
    this.prefetchReach = prefetchReach;
  }

  /** Shortest signed periodic distance from a point to one chunk interval. */
  intervalDistance(p, a, b) {
    const turns = Math.round(((a + b) / 2 - p) / PERIOD);
    const q = p + turns * PERIOD;
    return q < a ? a - q : q >= b ? q - b : 0;
  }

  /** Shortest periodic distance in Plancks from a point to one chunk square. */
  squareDistance(px, pz, x, z) {
    return Math.hypot(
      this.intervalDistance(px, x, x + CHUNK_PLANCKS),
      this.intervalDistance(pz, z, z + CHUNK_PLANCKS)
    );
  }

  /** Candidate chunk coordinates overlapping the square around (px, pz). */
  bounds(px, pz, reach) {
    return {
      x0: Math.floor((px - reach) / CHUNK_PLANCKS), x1: Math.floor((px + reach) / CHUNK_PLANCKS),
      z0: Math.floor((pz - reach) / CHUNK_PLANCKS), z1: Math.floor((pz + reach) / CHUNK_PLANCKS)
    };
  }

  /**
   * Every 10 m chunk that touches the load circle, nearest first.
   * @param {number} px horizontal Planck position
   * @param {number} pz horizontal Planck position
   * @returns {ChunkCell[]}
   */
  loadCells(px, pz) {
    if (!Number.isFinite(px) || !Number.isFinite(pz))
      throw new TypeError('chunkCells position must be finite numbers');
    const {x0, x1, z0, z1} = this.bounds(px, pz, this.loadReach);
    const out = [];
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
      const cx = wrap(ix, CHUNK_SIDE), cz = wrap(iz, CHUNK_SIDE);
      const distance = this.squareDistance(px, pz, cx * CHUNK_PLANCKS, cz * CHUNK_PLANCKS);
      if (distance > this.loadReach) continue;
      out.push(new ChunkCell(cx, cz, distance));
    }
    out.sort((a, b) => a.distance - b.distance || a.id - b.id);
    return out;
  }

  /**
   * Chunks between the load circle and the prefetch circle, nearest to the
   * bias point first.
   * @param {number} px horizontal Planck position
   * @param {number} pz horizontal Planck position
   * @param {number} [biasX=px] horizontal Planck point to sort the ring around
   * @param {number} [biasZ=pz] horizontal Planck point to sort the ring around
   * @returns {ChunkCell[]}
   */
  prefetchCells(px, pz, biasX = px, biasZ = pz) {
    if (!Number.isFinite(px) || !Number.isFinite(pz) || !Number.isFinite(biasX) || !Number.isFinite(biasZ))
      throw new TypeError('ringCells position must be finite numbers');
    const {x0, x1, z0, z1} = this.bounds(px, pz, this.prefetchReach);
    const out = [];
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
      const cx = wrap(ix, CHUNK_SIDE), cz = wrap(iz, CHUNK_SIDE);
      const x = cx * CHUNK_PLANCKS, z = cz * CHUNK_PLANCKS;
      const load = this.squareDistance(px, pz, x, z);
      if (load <= this.loadReach || load > this.prefetchReach) continue;
      out.push(new ChunkCell(cx, cz, this.squareDistance(biasX, biasZ, x, z)));
    }
    out.sort((a, b) => a.distance - b.distance || a.id - b.id);
    return out;
  }
}

/** Shared ring planner used by the streamer and the wrapper functions. */
export const chunkRing = new ChunkRing();

/**
 * The circle of 10 m terrain chunks around a horizontal Planck position that
 * touch the load circle, nearest first. The union of these chunks covers the
 * clear circle and the whole mist band.
 * @param {number} px horizontal Planck position
 * @param {number} pz horizontal Planck position
 * @returns {ChunkCell[]}
 */
export function chunkCells(px, pz) {
  return chunkRing.loadCells(px, pz);
}

/**
 * The prefetch ring of 10 m terrain chunks just outside the load circle,
 * nearest to the bias point first.
 * @param {number} px horizontal Planck position
 * @param {number} pz horizontal Planck position
 * @param {number} [biasX=px] horizontal Planck point to sort the ring around
 * @param {number} [biasZ=pz] horizontal Planck point to sort the ring around
 * @returns {ChunkCell[]}
 */
export function ringCells(px, pz, biasX = px, biasZ = pz) {
  return chunkRing.prefetchCells(px, pz, biasX, biasZ);
}

/**
 * Build the plain chunk record shared by the CPU and GPU builders:
 *
 *   key     canonical chunkId (cx + CHUNK_SIDE * cz, both wrapped)
 *   cx, cz  wrapped chunk coordinates
 *   edge    chunk edge in Plancks (CHUNK_PLANCKS = 100)
 *   x, z    minimum Planck corner of the chunk column
 *   heights Int32Array(CHUNK_COLUMN_COUNT), indexed ix + CHUNK_COLUMNS * iz
 *   low     lowest column height in Plancks
 *   high    highest column height in Plancks
 *   base    Y of the world bottom (-LIMIT PL); layer `cy` starts at cy * CHUNK_PLANCKS
 *   layers  [{cy, base, full, mixels}] bottom to top
 *   mixels  flat list of every Mixel in the chunk, in layer order
 *
 * @param {object} parts
 * @returns {object} chunk record
 */
export function createChunkRecord({wcx, wcz, heights, low, high, layers, mixels}) {
  const x = wcx * CHUNK_PLANCKS, z = wcz * CHUNK_PLANCKS;
  return {
    key: chunkId(wcx, wcz), cx: wcx, cz: wcz, edge: CHUNK_PLANCKS, x, z, heights,
    low, high,
    base: FIRST_LAYER_PLANCK,
    layers, mixels
  };
}

export class TerrainChunkBuilder {
  /**
   * CPU chunk builder. Samples the shared `ElevationField` for all 10,000
   * 10 cm columns and packs each 100-PL vertical layer with greedy vertical
   * slabs (`packHeightSlabs`). The GPU builder returns the same record.
   *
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
   * Sample every column height of the chunk whose minimum corner is (x, z).
   * @returns {{heights: Int32Array, low: number, high: number}}
   */
  sampleColumns(x, z) {
    const heights = new Int32Array(CHUNK_COLUMN_COUNT);
    let low = Infinity, high = -Infinity;
    for (let iz = 0; iz < CHUNK_COLUMNS; iz++) for (let ix = 0; ix < CHUNK_COLUMNS; ix++) {
      const h = this.field.height(x + ix, z + iz);
      heights[ix + CHUNK_COLUMNS * iz] = h;
      if (h < low) low = h;
      if (h > high) high = h;
    }
    return {heights, low, high};
  }

  /**
   * Pack one layer that the surface crosses: local column heights are clamped
   * to the layer, then greedy slabs cover the layer's solid Plancks exactly.
   * Returns an empty array for an empty layer.
   */
  packSurfaceLayer(base, x, z, heights) {
    const count = CHUNK_COLUMN_COUNT;
    const local = new Int32Array(count);
    let any = 0;
    for (let col = 0; col < count; col++) {
      const n = Math.max(0, Math.min(CHUNK_PLANCKS, heights[col] - base));
      local[col] = n;
      if (n) any++;
    }
    if (!any) return [];
    const slabs = packHeightSlabs({
      x: 0, y: 0, z: 0, w: CHUNK_PLANCKS, h: CHUNK_PLANCKS, l: CHUNK_PLANCKS,
      heights: local, occupant: this.material
    });
    return slabs.map(m => new Mixel(
      x + m.x, base + m.y, z + m.z, m.w, m.h, m.l, this.material
    ));
  }

  /**
   * Build one 10 m terrain chunk column at full 10 cm resolution.
   * @param {number} cx horizontal chunk coordinate (wraps on CHUNK_SIDE)
   * @param {number} cz horizontal chunk coordinate (wraps on CHUNK_SIDE)
   * @returns {object} chunk record
   */
  buildChunk(cx, cz) {
    if (!Number.isInteger(cx) || !Number.isInteger(cz))
      throw new TypeError('Chunk coordinates must be integers');
    const wcx = wrap(cx, CHUNK_SIDE), wcz = wrap(cz, CHUNK_SIDE);
    const x = wcx * CHUNK_PLANCKS, z = wcz * CHUNK_PLANCKS;
    const {heights, low, high} = this.sampleColumns(x, z);

    // Layers from the world bottom up to the last layer that holds a solid Planck.
    const lastLayer = Math.min(LAST_LAYER, Math.floor((high - 1) / CHUNK_PLANCKS));
    const layers = [], mixels = [];
    for (let cy = FIRST_LAYER; cy <= lastLayer; cy++) {
      const base = cy * CHUNK_PLANCKS;
      if (base + CHUNK_PLANCKS <= low) {
        // Every column is solid through the whole layer: one full-chunk prism.
        const mixel = new Mixel(x, base, z, CHUNK_PLANCKS, CHUNK_PLANCKS, CHUNK_PLANCKS, this.material);
        layers.push({cy, base, full: true, mixels: [mixel]});
        mixels.push(mixel);
        continue;
      }
      const layerMixels = this.packSurfaceLayer(base, x, z, heights);
      if (!layerMixels.length) continue;
      layers.push({cy, base, full: false, mixels: layerMixels});
      for (const mixel of layerMixels) mixels.push(mixel);
    }

    return createChunkRecord({wcx, wcz, heights, low, high, layers, mixels});
  }
}
