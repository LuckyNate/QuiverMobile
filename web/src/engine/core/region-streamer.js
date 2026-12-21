/**
 * RegionStreamer — keeps the fixed terrain tiles around a position loaded in
 * the shared World.
 *
 * Positions are horizontal Planck addresses (fractions allowed). The streamer
 * computes the fixed tiles within `reach` Plancks on each side, builds the
 * missing tiles nearest-first through a TerrainSource, and installs them into
 * the World in bulk. A tile that falls outside the wanted set is retired: its
 * Mixels are removed from the World and its chunk trees are rebuilt or removed.
 *
 * The streamer never vacates a loaded tile until every wanted tile is present,
 * so the World always keeps terrain support under the new position while new
 * tiles stream in. A missing tile is simply unknown in the map; occupancy
 * queries always go to the one World.
 *
 * `changes` lists the adds and removes of the last update for the view to
 * follow. `version` increases when the loaded set changes. The streamer never
 * edits occupancy for visibility: retiring a tile removes it because it left
 * the streaming region, not because the camera cannot see it.
 */
import {CHUNK, WIDTH, SIDE, PERIOD, PER_METER, wrap, tileHash} from './planck.js';

const TILE_X = PERIOD / WIDTH;

export class RegionStreamer {
  /**
   * @param {object} options
   * @param {object} [options.world] World used by the source (checked when given)
   * @param {TerrainSource|object} options.source terrain source (buildTile/install/remove)
   * @param {number} [options.reach=160] horizontal reach each side, in Plancks
   * @param {number} [options.budget=1] maximum tiles built and installed per update
   */
  constructor({world = null, source, reach = 16 * PER_METER, budget = 1} = {}) {
    if (!source || typeof source.buildTile !== 'function' ||
        typeof source.install !== 'function' || typeof source.remove !== 'function')
      throw new TypeError('RegionStreamer needs a terrain source with buildTile, install and remove');
    if (world && source.world && source.world !== world)
      throw new Error('RegionStreamer world must be the terrain source world');
    if (!Number.isFinite(reach) || reach < 0)
      throw new RangeError('RegionStreamer reach must be a non-negative number');
    if (!Number.isInteger(budget) || budget < 1)
      throw new RangeError('RegionStreamer budget must be a positive integer');
    this.world = world ?? source.world ?? null;
    this.source = source;
    this.reach = reach;
    this.budget = budget;
    /** Loaded tiles keyed by canonical tile hash. */
    this.tiles = new Map();
    /** Canonical tile hashes wanted around the last position. */
    this.wanted = new Set();
    /** Missing wanted tiles, nearest first. */
    this.pending = [];
    /** Adds and removes of the last update: {type, id, tile}. */
    this.changes = [];
    this.version = 0;
    this.position = null;
  }

  /** Number of wanted tiles still waiting to be built. */
  get pendingCount() { return this.pending.length; }

  /** Canonical tile hash covering a horizontal Planck address. */
  tileKeyAt(x, z) {
    return tileHash(Math.floor(x / WIDTH), Math.floor(z / CHUNK));
  }

  /** Loaded tile covering a horizontal Planck address, or null. */
  tileAt(x, z) {
    return this.tiles.get(this.tileKeyAt(x, z)) ?? null;
  }

  /**
   * Stream tiles around horizontal position (x, z) in Plancks.
   * @returns {boolean} true when the loaded tile set changed
   */
  update(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z))
      throw new TypeError('RegionStreamer position must be finite numbers');
    this.position = {x, z};
    this.changes = [];

    const wanted = new Set();
    const pending = [];
    const reach = this.reach;
    const firstX = Math.floor((x - reach) / WIDTH), lastX = Math.floor((x + reach) / WIDTH);
    const firstZ = Math.floor((z - reach) / CHUNK), lastZ = Math.floor((z + reach) / CHUNK);
    for (let a = firstX; a <= lastX; a++) for (let b = firstZ; b <= lastZ; b++) {
      const i = wrap(a, TILE_X), k = wrap(b, SIDE);
      const id = tileHash(i, k);
      if (wanted.has(id)) continue;
      wanted.add(id);
      if (this.tiles.has(id)) continue;
      const distance = Math.hypot((a + 0.5) * WIDTH - x, (b + 0.5) * CHUNK - z);
      pending.push({id, i, k, distance});
    }
    pending.sort((a, b) => a.distance - b.distance);
    this.wanted = wanted;

    let built = 0;
    while (built < this.budget && pending.length) {
      const job = pending.shift();
      if (this.tiles.has(job.id) || !wanted.has(job.id)) continue;
      const tile = this.source.buildTile(job.i, job.k);
      this.source.install(tile);
      this.tiles.set(job.id, tile);
      this.changes.push({type: 'add', id: job.id, tile});
      built++;
    }
    this.pending = pending;

    // Retire only after the new position is fully covered, so the World never
    // loses terrain support while new tiles are still streaming in.
    if (!pending.length) {
      for (const [id, tile] of this.tiles) {
        if (wanted.has(id)) continue;
        this.source.remove(tile);
        this.tiles.delete(id);
        this.changes.push({type: 'remove', id, tile});
      }
    }

    if (this.changes.length) {
      this.version++;
      return true;
    }
    return false;
  }
}
