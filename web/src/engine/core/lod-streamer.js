/**
 * LodTerrainStreamer — keeps the square LOD court of terrain chunks loaded
 * around a horizontal position in the one shared World.
 *
 * Each update asks `lodChunks` for the wanted leaf chunks (1, 2, 4 and 8 cm
 * levels by square distance), builds missing chunks nearest-first through
 * `TerrainChunkBuilder`, and installs each chunk's prebuilt octree roots and
 * full Mixel records into the shared fixed partition in bulk. Chunks that
 * leave the court are removed only after every wanted chunk is present, so
 * the World keeps terrain under the player while the court moves.
 *
 * A chunk that moves to another LOD level is replaced by chunks with new
 * keys at the new level. `changes` lists every add and remove of the update
 * for the view shell, which cross-fades replaced chunks with a dither.
 */
import {wrap, PERIOD, LOD_COUNT, lodEdge, lodChunkId} from './planck.js';
import {ElevationField} from './elevation-field.js';
import {TerrainChunkBuilder, lodChunks, LOD_REACH} from './lod-terrain.js';

export class LodTerrainStreamer {
  /**
   * @param {object} options
   * @param {object} options.world World that owns the shared partition
   * @param {ElevationField} [options.field] height field to sample
   * @param {string} [options.materialId='earth'] terrain material id
   * @param {number} [options.reach=LOD_REACH] square reach of the court, Plancks
   * @param {number} [options.budget=1] maximum chunks built and installed per update
   */
  constructor({world, field = new ElevationField(), materialId = 'earth', reach = LOD_REACH, budget = 1} = {}) {
    if (!world || typeof world.install !== 'function' || typeof world.removeMixels !== 'function')
      throw new TypeError('LodTerrainStreamer needs a World');
    if (!Number.isFinite(reach) || reach <= 0)
      throw new RangeError('LodTerrainStreamer reach must be a positive finite number');
    if (!Number.isInteger(budget) || budget < 1)
      throw new RangeError('LodTerrainStreamer budget must be a positive integer');
    const material = world.materials?.get?.(materialId);
    if (!material) throw new Error(`Terrain material is not registered: ${materialId}`);
    this.world = world;
    this.field = field;
    this.material = material;
    this.reach = reach;
    this.budget = budget;
    this.builder = new TerrainChunkBuilder({field, material});
    /** Loaded chunks keyed by lodChunkId. */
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
    for (let lod = 0; lod < LOD_COUNT; lod++) {
      const edge = lodEdge(lod);
      const record = this.chunks.get(lodChunkId(lod, Math.floor(wx / edge), Math.floor(wz / edge)));
      if (record) return record;
    }
    return null;
  }

  /**
   * Stream the LOD court around horizontal position (x, z) in Plancks.
   * @returns {boolean} true when the loaded chunk set changed
   */
  update(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z))
      throw new TypeError('LodTerrainStreamer position must be finite numbers');
    this.position = {x, z};
    this.changes = [];

    const leaves = lodChunks(x, z, this.reach);
    const wanted = new Set();
    const pending = [];
    for (const leaf of leaves) {
      wanted.add(leaf.id);
      if (this.chunks.has(leaf.id)) continue;
      pending.push(leaf);
    }
    pending.sort((a, b) => a.distance - b.distance);
    this.wanted = wanted;

    let built = 0;
    while (built < this.budget && pending.length) {
      const job = pending.shift();
      if (this.chunks.has(job.id) || !wanted.has(job.id)) continue;
      const record = this.builder.buildChunk(job.cx, job.cz, job.lod);
      this.install(record);
      this.chunks.set(record.key, record);
      this.changes.push({type: 'add', id: record.key, chunk: record});
      built++;
    }
    this.pending = pending;

    // Retire a chunk that left the court only when every wanted leaf that
    // overlaps its footprint is already loaded, so the World never loses
    // terrain support under a region that is still streaming in.
    for (const [id, record] of [...this.chunks]) {
      if (wanted.has(id) || !this.covered(record, leaves)) continue;
      this.world.removeMixels(record.mixels);
      this.chunks.delete(id);
      this.changes.push({type: 'remove', id, chunk: record});
    }

    if (this.changes.length) {
      this.version++;
      return true;
    }
    return false;
  }

  /** True when two chunk columns overlap on the periodic horizontal plane. */
  overlaps(a, b) {
    const acx = a.x + a.edge / 2, acz = a.z + a.edge / 2;
    const bcx = b.x + b.edge / 2, bcz = b.z + b.edge / 2;
    const sx = Math.round((acx - bcx) / PERIOD) * PERIOD;
    const sz = Math.round((acz - bcz) / PERIOD) * PERIOD;
    const bx = b.x + sx, bz = b.z + sz;
    return a.x < bx + b.edge && bx < a.x + a.edge && a.z < bz + b.edge && bz < a.z + a.edge;
  }

  /** True when every wanted leaf that overlaps a chunk footprint is loaded. */
  covered(record, leaves) {
    for (const leaf of leaves) {
      if (!this.overlaps(record, leaf)) continue;
      if (!this.chunks.has(leaf.id)) return false;
    }
    return true;
  }

  /** Install one built chunk's roots and Mixels into the shared World. */
  install(record) {
    const chunks = record.layers.map(layer => ({
      cx: record.cx, cy: layer.cy, cz: record.cz, lod: record.lod, root: layer.root
    }));
    this.world.install({chunks, mixels: record.mixels});
    return record;
  }

  /** Remove every loaded chunk from the World. */
  clear() {
    for (const record of this.chunks.values()) this.world.removeMixels(record.mixels);
    this.chunks.clear();
    this.wanted.clear();
    this.pending = [];
  }
}
