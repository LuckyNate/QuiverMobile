/**
 * TerrainStreamer — keeps the 3 x 3 court of full-resolution 8 m terrain
 * chunks loaded in the one shared World.
 *
 * Each update asks `chunkCells` for the 9 wanted chunks around the chunk that
 * holds the player, builds missing chunks nearest-first through
 * `TerrainChunkBuilder`, and installs each record into the shared World.
 * Chunks that leave the court retire only after every wanted chunk is
 * loaded, so terrain under and ahead of the player streams in before old
 * chunks leave. `changes` lists every add and remove for the view shell,
 * which dithered-fades chunks in and out.
 */
import {wrap, PERIOD, CHUNK, chunkId} from './planck.js';
import {ElevationField} from './elevation-field.js';
import {TerrainChunkBuilder, chunkCells} from './terrain-chunk.js';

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
    /** Loaded chunks keyed by chunkId. */
    this.chunks = new Map();
    /** Canonical chunk ids wanted around the last position. */
    this.wanted = new Set();
    /** Missing wanted chunks, nearest first. */
    this.pending = [];
    /** Adds and removes of the last update: {type, id, chunk}. */
    this.changes = [];
    this.version = 0;
    this.position = null;
  }

  /** Number of wanted chunks still waiting to be built. */
  get pendingCount() { return this.pending.length; }

  /** Loaded chunk record covering a horizontal Planck address, or null. */
  chunkAt(x, z) {
    const wx = wrap(x, PERIOD), wz = wrap(z, PERIOD);
    return this.chunks.get(chunkId(Math.floor(wx / CHUNK), Math.floor(wz / CHUNK))) ?? null;
  }

  /**
   * Stream the 3 x 3 chunk court around horizontal position (x, z) in Plancks.
   * @returns {boolean} true when the loaded chunk set changed
   */
  update(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z))
      throw new TypeError('TerrainStreamer position must be finite numbers');
    this.position = {x, z};
    this.changes = [];

    const leaves = chunkCells(x, z);
    const wanted = new Set();
    const pending = [];
    for (const leaf of leaves) {
      wanted.add(leaf.id);
      if (this.chunks.has(leaf.id)) continue;
      pending.push(leaf);
    }
    pending.sort((a, b) => a.distance - b.distance || a.id - b.id);
    this.wanted = wanted;

    let built = 0;
    while (built < this.budget && pending.length) {
      const job = pending.shift();
      if (this.chunks.has(job.id) || !wanted.has(job.id)) continue;
      const record = this.builder.buildChunk(job.cx, job.cz);
      this.world.installTerrain(record);
      this.chunks.set(record.key, record);
      this.changes.push({type: 'add', id: record.key, chunk: record});
      built++;
    }
    this.pending = pending;

    // Retire chunks outside the court only when every wanted chunk is loaded.
    if (pending.length === 0) {
      for (const [id, record] of [...this.chunks]) {
        if (wanted.has(id)) continue;
        this.world.removeTerrain(record);
        this.chunks.delete(id);
        this.changes.push({type: 'remove', id, chunk: record});
      }
    }

    if (this.changes.length) {
      this.version++;
      return true;
    }
    return false;
  }

  /** Remove every loaded chunk from the World. */
  clear() {
    for (const record of this.chunks.values()) this.world.removeTerrain(record);
    this.chunks.clear();
    this.wanted.clear();
    this.pending = [];
  }
}
