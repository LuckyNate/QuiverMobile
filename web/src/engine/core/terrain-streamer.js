/**
 * TerrainStreamer — keeps the load circle of full-resolution 10 m terrain
 * chunks loaded in the one shared World, and prefetches the ring around it.
 *
 * All distances come from `terrain-spec.js` through the shared `ChunkRing`
 * planner (`chunkCells` for the load circle, `ringCells` for the prefetch
 * ring). Each update works in three steps:
 *
 *   1. Load circle. Ask the planner for the chunks that touch the load
 *      circle around the player, nearest first. A wanted chunk that already
 *      sits in the prefetch cache is installed at once; a missing wanted
 *      chunk is built nearest-first through the chunk builder (the CPU
 *      `TerrainChunkBuilder` or the GPU `TerrainChunkGpu`) up to the
 *      per-update budget, and installed only when its build is complete. The
 *      view keeps the inner clear circle solid and mists across the band to
 *      the load circle, so a chunk that is still being built stays hidden in
 *      the mist; a finished chunk is drawn solid at once.
 *   2. Retire. Chunks that leave the load circle retire only after every
 *      wanted chunk is loaded, so terrain under and ahead of the player
 *      streams in before old chunks leave. A retired record moves into the
 *      reuse cache, so a chunk loaded once is installed again without a new
 *      build when the player comes back. The cache holds at most
 *      `CHUNK_CACHE_SIZE` records; when it is full the oldest record is
 *      dropped first.
 *   3. Prefetch. Any budget left after the load circle is loaded builds the
 *      ring just outside the load circle (`ringCells`), sorted around a point
 *      `PREFETCH_AHEAD_PLANCKS` (2 m) ahead in the direction of travel.
 *
 * `changes` lists every add and remove of the last update for the view shell.
 * `version` increments whenever `changes` is non-empty.
 */
import {PERIOD, chunkId, wrap} from './planck.js';
import {ElevationField} from './elevation-field.js';
import {TerrainChunkBuilder, ChunkRing} from './terrain-chunk.js';
import {PREFETCH_AHEAD_PLANCKS, CHUNK_PLANCKS, CHUNK_CACHE_SIZE} from './terrain-spec.js';

export class TerrainStreamer {
  /**
   * @param {object} options
   * @param {object} options.world World that owns the shared terrain state
   * @param {ElevationField} [options.field] height field to sample
   * @param {string} [options.materialId='earth'] terrain material id
   * @param {number} [options.budget=1] maximum chunks built per update
   * @param {object} [options.builder] chunk builder with `buildChunk(cx, cz)`; defaults to the CPU `TerrainChunkBuilder`
   * @param {number} [options.cacheLimit=CHUNK_CACHE_SIZE] maximum built chunk records kept for reuse; oldest dropped first
   */
  constructor({world, field = new ElevationField(), materialId = 'earth', budget = 1, builder = null, cacheLimit = CHUNK_CACHE_SIZE} = {}) {
    if (!world || typeof world.installTerrain !== 'function' || typeof world.removeTerrain !== 'function')
      throw new TypeError('TerrainStreamer needs a World');
    if (!Number.isInteger(budget) || budget < 1)
      throw new RangeError('TerrainStreamer budget must be a positive integer');
    if (!Number.isInteger(cacheLimit) || cacheLimit < 0)
      throw new RangeError('TerrainStreamer cacheLimit must be a non-negative integer');
    if (builder != null && typeof builder.buildChunk !== 'function')
      throw new TypeError('TerrainStreamer builder must build chunks');
    const material = world.materials?.get?.(materialId);
    if (!material) throw new Error(`Terrain material is not registered: ${materialId}`);
    this.world = world;
    this.field = field;
    this.material = material;
    this.budget = budget;
    this.builder = builder ?? new TerrainChunkBuilder({field, material});
    /** Circle and prefetch ring planner. */
    this.ringPlanner = new ChunkRing();
    /** Loaded chunks in the load circle, keyed by chunkId. */
    this.chunks = new Map();
    /** Built chunk records kept for reuse, keyed by chunkId; oldest entry first. */
    this.cache = new Map();
    /** Maximum number of built chunk records kept in `cache`. */
    this.cacheLimit = cacheLimit;
    /** Canonical chunk ids wanted around the last position. */
    this.wanted = new Set();
    /** Canonical chunk ids of the prefetch ring around the last position. */
    this.ring = new Set();
    /** Missing wanted chunks, nearest first. */
    this.pending = [];
    /** Adds and removes of the last update: {type, id, chunk}. */
    this.changes = [];
    this.version = 0;
    this.position = null;
    this.last = null;
  }

  /** Number of wanted chunks still waiting to be built. */
  get pendingCount() { return this.pending.length; }

  /** Loaded chunk record covering a horizontal Planck address, or null. */
  chunkAt(x, z) {
    const wx = wrap(x, PERIOD), wz = wrap(z, PERIOD);
    return this.chunks.get(chunkId(Math.floor(wx / CHUNK_PLANCKS), Math.floor(wz / CHUNK_PLANCKS))) ?? null;
  }

  /**
   * Sort point for the prefetch ring: the player position moved
   * `PREFETCH_AHEAD_PLANCKS` along the shortest periodic step since the last
   * update, so chunks ahead of the walk come first. Standing still keeps the
   * current position.
   * @returns {{x: number, z: number}}
   */
  prefetchBias(x, z) {
    if (!this.last) return {x, z};
    let dx = x - this.last.x, dz = z - this.last.z;
    if (dx > PERIOD / 2) dx -= PERIOD; else if (dx < -PERIOD / 2) dx += PERIOD;
    if (dz > PERIOD / 2) dz -= PERIOD; else if (dz < -PERIOD / 2) dz += PERIOD;
    const length = Math.hypot(dx, dz);
    if (length === 0) return {x, z};
    const scale = PREFETCH_AHEAD_PLANCKS / length;
    return {x: x + dx * scale, z: z + dz * scale};
  }

  /** Install one built chunk record and report the change. */
  installChunk(record) {
    this.world.installTerrain(record);
    this.chunks.set(record.key, record);
    this.changes.push({type: 'add', id: record.key, chunk: record});
  }

  /**
   * Put one built chunk record into the reuse cache. A record already in the
   * cache moves to the newest position. When the cache is over its limit, the
   * oldest records are dropped first.
   */
  cachePut(record) {
    if (this.cacheLimit === 0) return;
    this.cache.delete(record.key);
    this.cache.set(record.key, record);
    while (this.cache.size > this.cacheLimit) {
      const oldest = this.cache.keys().next().value;
      this.cache.delete(oldest);
    }
  }

  /**
   * Stream the load circle of chunks around horizontal position (x, z) in
   * Plancks and prefetch its ring with any budget the load circle leaves.
   * @param {number} x horizontal Planck position
   * @param {number} z horizontal Planck position
   * @returns {boolean} true when the loaded chunk set changed
   */
  update(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z))
      throw new TypeError('TerrainStreamer position must be finite numbers');
    this.position = {x, z};
    this.changes = [];

    // 1. Load circle: collect wanted chunks, install cached ones at once.
    const leaves = this.ringPlanner.loadCells(x, z);
    const wanted = new Set();
    const pending = [];
    for (const leaf of leaves) {
      wanted.add(leaf.id);
      if (this.chunks.has(leaf.id)) continue;
      const cached = this.cache.get(leaf.id);
      if (cached) {
        this.cache.delete(leaf.id);
        this.installChunk(cached);
        continue;
      }
      pending.push(leaf);
    }
    pending.sort((a, b) => a.distance - b.distance || a.id - b.id);
    this.wanted = wanted;

    // Build missing wanted chunks nearest-first up to the budget.
    let built = 0;
    while (built < this.budget && pending.length) {
      const job = pending.shift();
      if (this.chunks.has(job.id) || !wanted.has(job.id)) continue;
      this.installChunk(this.builder.buildChunk(job.cx, job.cz));
      built++;
    }
    this.pending = pending;

    // 2. Retire chunks outside the load circle only when every wanted chunk
    // is loaded. Their records move to the cache so the next ring can reuse them.
    if (pending.length === 0) {
      for (const [id, record] of [...this.chunks]) {
        if (wanted.has(id)) continue;
        this.world.removeTerrain(record);
        this.chunks.delete(id);
        this.cachePut(record);
        this.changes.push({type: 'remove', id, chunk: record});
      }
    }

    // 3. Prefetch the ring around the load circle, nearest to the direction
    // of travel first. Builds the load circle did not need fill the cache.
    const bias = this.prefetchBias(x, z);
    this.last = {x, z};
    const ring = this.ringPlanner.prefetchCells(x, z, bias.x, bias.z);
    this.ring = new Set(ring.map(cell => cell.id));
    for (const job of ring) {
      if (built >= this.budget) break;
      if (this.chunks.has(job.id) || this.cache.has(job.id)) continue;
      const record = this.builder.buildChunk(job.cx, job.cz);
      this.cachePut(record);
      built++;
    }

    if (this.changes.length) {
      this.version++;
      return true;
    }
    return false;
  }

  /** Remove every loaded and cached chunk from the World. */
  clear() {
    for (const record of this.chunks.values()) this.world.removeTerrain(record);
    this.chunks.clear();
    this.cache.clear();
    this.wanted.clear();
    this.ring.clear();
    this.pending = [];
    this.last = null;
  }
}
