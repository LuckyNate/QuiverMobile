/**
 * TerrainStreamer — keeps the 3 x 3 court of full-resolution 4 m terrain
 * chunks loaded in the one shared World, and prefetches the ring around it.
 *
 * Each update asks `chunkCells` for the 9 wanted chunks around the chunk that
 * holds the player, shifted one chunk out front in the look direction
 * (`courtShift`) so the court holds an extra row ahead and no row behind;
 * without a yaw the court stays centred on the player's chunk. A wanted chunk
 * that already sits in the prefetch cache is
 * installed at once; a missing wanted chunk is built nearest-first through
 * `TerrainChunkBuilder` first and installed into the shared World when the
 * build is complete. Until then the area stays obscured by the dither and the
 * heightfield. The view fades every add in from close to far as soon as the
 * chunk is fully built. Chunks that leave the court retire only after every wanted
 * chunk is loaded, so terrain under and ahead of the player streams in before
 * old chunks leave. Retired records stay in the cache while they are part of
 * the next ring.
 *
 * Any build budget left after the court is loaded prefetches the 16 chunk
 * ring around the court (`ringCells`), nearest to the direction of travel
 * first, so the chunk in front of the player is ready before the court
 * shifts. `changes` lists every add and remove for the view shell, which
 * dithered-fades chunks in from close to far and out.
 */
import {wrap, PERIOD, CHUNK, chunkId} from './planck.js';
import {ElevationField} from './elevation-field.js';
import {TerrainChunkBuilder, chunkCells, ringCells, courtShift} from './terrain-chunk.js';

export class TerrainStreamer {
  /**
   * @param {object} options
   * @param {object} options.world World that owns the shared terrain state
   * @param {ElevationField} [options.field] height field to sample
   * @param {string} [options.materialId='earth'] terrain material id
   * @param {number} [options.budget=1] maximum chunks built per update
   */
  constructor({world, field = new ElevationField(), materialId = 'earth', budget = 1} = {}) {
    if (!world || typeof world.installTerrain !== 'function' || typeof world.removeTerrain !== 'function')
      throw new TypeError('TerrainStreamer needs a World');
    if (!Number.isInteger(budget) || budget < 1)
      throw new RangeError('TerrainStreamer budget must be a positive integer');
    const material = world.materials?.get?.(materialId);
    if (!material) throw new Error(`Terrain material is not registered: ${materialId}`);
    this.world = world;
    this.field = field;
    this.material = material;
    this.budget = budget;
    this.builder = new TerrainChunkBuilder({field, material});
    /** Loaded court chunks keyed by chunkId. */
    this.chunks = new Map();
    /** Built chunks of the prefetch ring around the court, keyed by chunkId. */
    this.cache = new Map();
    /** Canonical chunk ids wanted around the last position. */
    this.wanted = new Set();
    /** Canonical chunk ids of the prefetch ring around the last position. */
    this.ring = new Set();
    /** Court shift in chunks: one row out front in the look direction. */
    this.shift = {dx: 0, dz: 0};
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
    return this.chunks.get(chunkId(Math.floor(wx / CHUNK), Math.floor(wz / CHUNK))) ?? null;
  }

  /**
   * Stream the 3 x 3 chunk court around horizontal position (x, z) in Plancks
   * and prefetch its ring with any budget the court leaves.
   * @param {number} x horizontal Planck position
   * @param {number} z horizontal Planck position
   * @param {number|null} [yaw=null] camera yaw in radians; the court shifts
   *   one row out front in the look direction, null keeps it centred
   * @returns {boolean} true when the loaded chunk set changed
   */
  update(x, z, yaw = null) {
    if (!Number.isFinite(x) || !Number.isFinite(z))
      throw new TypeError('TerrainStreamer position must be finite numbers');
    if (yaw != null && !Number.isFinite(yaw))
      throw new TypeError('TerrainStreamer yaw must be a finite number');
    this.position = {x, z};
    this.changes = [];
    this.shift = courtShift(yaw, this.shift);

    const leaves = chunkCells(x, z, this.shift);
    const wanted = new Set();
    const pending = [];
    for (const leaf of leaves) {
      wanted.add(leaf.id);
      if (this.chunks.has(leaf.id)) continue;
      const cached = this.cache.get(leaf.id);
      if (cached) {
        // Prefetched chunk: install now; the view fades it in as soon as ready.
        this.cache.delete(leaf.id);
        this.world.installTerrain(cached);
        this.chunks.set(cached.key, cached);
        this.changes.push({type: 'add', id: cached.key, chunk: cached});
        continue;
      }
      pending.push(leaf);
    }
    pending.sort((a, b) => a.distance - b.distance || a.id - b.id);
    this.wanted = wanted;

    let built = 0;
    while (built < this.budget && pending.length) {
      const job = pending.shift();
      if (this.chunks.has(job.id) || !wanted.has(job.id)) continue;
      const record = this.builder.buildChunk(job.cx, job.cz);
      // Show the chunk only now that it is fully built; the view fades it in.
      this.world.installTerrain(record);
      this.chunks.set(record.key, record);
      this.changes.push({type: 'add', id: record.key, chunk: record});
      built++;
    }
    this.pending = pending;

    // Retire chunks outside the court only when every wanted chunk is loaded.
    // Their records move to the cache so the next ring can reuse them.
    if (pending.length === 0) {
      for (const [id, record] of [...this.chunks]) {
        if (wanted.has(id)) continue;
        this.world.removeTerrain(record);
        this.chunks.delete(id);
        this.cache.set(id, record);
        this.changes.push({type: 'remove', id, chunk: record});
      }
    }

    // Prefetch the ring around the court, nearest to the direction of travel
    // first. Builds that the court did not need this update fill the cache.
    let biasX = x, biasZ = z;
    if (this.last) {
      let dx = x - this.last.x, dz = z - this.last.z;
      if (dx > PERIOD / 2) dx -= PERIOD; else if (dx < -PERIOD / 2) dx += PERIOD;
      if (dz > PERIOD / 2) dz -= PERIOD; else if (dz < -PERIOD / 2) dz += PERIOD;
      const len = Math.hypot(dx, dz);
      // Sort around a point 2 m ahead so the chunks in the walk direction come first.
      if (len > 0) { biasX += dx / len * 200; biasZ += dz / len * 200; }
    }
    this.last = {x, z};
    const ring = ringCells(x, z, biasX, biasZ, this.shift);
    this.ring = new Set(ring.map(cell => cell.id));
    for (const id of [...this.cache.keys()]) if (!this.ring.has(id)) this.cache.delete(id);
    for (const job of ring) {
      if (built >= this.budget) break;
      if (this.chunks.has(job.id) || this.cache.has(job.id)) continue;
      const record = this.builder.buildChunk(job.cx, job.cz);
      this.cache.set(record.key, record);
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
    this.shift = {dx: 0, dz: 0};
  }
}
