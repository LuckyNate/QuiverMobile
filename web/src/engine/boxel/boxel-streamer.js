/**
 * BoxelStreamer — streams boxel tiles around a focus point.
 *
 * It consumes a TerrainField (any curve; whatever is below the curve is solid)
 * and gives colored boxel results: BoxelTile records with one boxel height per
 * column, the color of every solid boxel, and greedy-merged Mixel boxes with a
 * `color` property, built from the same curve as the CPU mirror and the GPU
 * renderer. A Planck is the atomic volumetric spatial unit; each solid boxel
 * that fills a Planck carries its sRGB hex color. Tiles depend only on the
 * curve and the tile coordinates, so a seeded curve always rebuilds the same
 * boxels and colors.
 *
 * Each update centres a square window of tiles on the focus:
 *   1. Wanted tiles already in the reuse cache are installed at once.
 *   2. Missing wanted tiles are built nearest-first up to `budget`.
 *   3. Tiles that leave the window retire into the cache at once, so the
 *      loaded set never grows past the window; the cache drops its oldest
 *      tile past `cacheLimit`.
 *   4. Any budget left builds the prefetch ring around the window into the
 *      cache, so walking into new tiles finds them ready.
 *
 * `colorAt`, `columnTop` and `columnTopMetres` answer from the loaded tiles
 * and return undefined outside the streamed window.
 */
import {
  TILE_CELLS, STREAM_WINDOW, STREAM_BUDGET, STREAM_CACHE, STREAM_PREFETCH
} from './boxel-spec.js';
import {BoxelTile} from './boxel-tile.js';

export class BoxelStreamer {
  /**
   * @param {object} options
   * @param {import('./terrain-field.js').TerrainField} options.field terrain field to stream
   * @param {number} [options.level=0] level of detail of streamed tiles
   * @param {number} [options.tileCells=TILE_CELLS] columns per tile edge
   * @param {number} [options.window=STREAM_WINDOW] tiles per window edge
   * @param {number} [options.budget=STREAM_BUDGET] maximum tiles built per update
   * @param {number} [options.cacheLimit=STREAM_CACHE] built tiles kept for reuse
   * @param {number} [options.prefetch=STREAM_PREFETCH] prefetch ring depth in tiles
   */
  constructor({
    field, level = 0, tileCells = TILE_CELLS, window = STREAM_WINDOW,
    budget = STREAM_BUDGET, cacheLimit = STREAM_CACHE, prefetch = STREAM_PREFETCH
  } = {}) {
    if (!field || typeof field.heightMetres !== 'function' || !field.curve)
      throw new TypeError('BoxelStreamer needs a TerrainField');
    if (!Number.isInteger(level) || level < 0 || level > 30)
      throw new RangeError('BoxelStreamer level must be an integer 0..30');
    if (!Number.isInteger(tileCells) || tileCells < 1)
      throw new RangeError('BoxelStreamer tileCells must be a positive integer');
    if (!Number.isInteger(window) || window < 1)
      throw new RangeError('BoxelStreamer window must be a positive integer');
    if (!Number.isInteger(budget) || budget < 1)
      throw new RangeError('BoxelStreamer budget must be a positive integer');
    if (!Number.isInteger(cacheLimit) || cacheLimit < 0)
      throw new RangeError('BoxelStreamer cacheLimit must be a non-negative integer');
    if (!Number.isInteger(prefetch) || prefetch < 0)
      throw new RangeError('BoxelStreamer prefetch must be a non-negative integer');
    this.field = field;
    this.level = level;
    this.tileCells = tileCells;
    this.window = window;
    this.budget = budget;
    this.cacheLimit = cacheLimit;
    this.prefetch = prefetch;
    /** Tile edge in fine boxels and in metres. */
    this.tileBoxels = tileCells << level;
    this.tileMetres = this.tileBoxels * field.planck;
    /** Loaded tiles keyed by tile key. */
    this.tiles = new Map();
    /** Built tiles outside the window keyed by tile key, oldest first. */
    this.cache = new Map();
    /** Tile keys wanted around the last focus. */
    this.wanted = new Set();
    /** Wanted tiles still waiting to be built, nearest first. */
    this.pending = [];
    this.center = null;
    /** Increments whenever the loaded tile set changes. */
    this.version = 0;
    /** Solid fine boxels in the loaded tiles. */
    this.boxelCount = 0;
    /** Tiles installed from the reuse cache and tiles built from the curve. */
    this.cacheHits = 0;
    this.builds = 0;
    this._last = null;
  }

  /** Number of loaded tiles. */
  get loaded() { return this.tiles.size; }
  /** Number of wanted tiles still waiting to be built. */
  get pendingCount() { return this.pending.length; }
  /** Number of built tiles kept for reuse. */
  get cached() { return this.cache.size; }

  /** Tile key of tile column (tx, tz). */
  key(tx, tz) { return tx + ',' + tz; }

  /** Tile column that covers world metres (x, z). */
  tileCoord(x, z) {
    return {tx: Math.floor(x / this.tileMetres), tz: Math.floor(z / this.tileMetres)};
  }

  /** Loaded tile that covers fine boxel column (wx, wz), or null. */
  tileAt(wx, wz) {
    let tile = this._last;
    if (tile && tile.contains(wx, wz)) return tile;
    const tx = Math.floor(wx / this.tileBoxels), tz = Math.floor(wz / this.tileBoxels);
    tile = this.tiles.get(this.key(tx, tz)) ?? null;
    if (tile) this._last = tile;
    return tile;
  }

  /** Color of fine boxel (wx, wy, wz) from a loaded tile, or undefined. */
  colorAt(wx, wy, wz) {
    const tile = this.tileAt(wx, wz);
    return tile ? tile.colorAt(wx, wy, wz) : undefined;
  }

  /** Highest solid fine boxel index of column (wx, wz) from a tile, or undefined. */
  columnTop(wx, wz) {
    const tile = this.tileAt(wx, wz);
    return tile ? tile.columnTop(wx, wz) : undefined;
  }

  /** Top surface height of column (wx, wz) in metres from a tile, or undefined. */
  columnTopMetres(wx, wz) {
    const tile = this.tileAt(wx, wz);
    return tile ? tile.columnTopMetres(wx, wz) : undefined;
  }

  /** Greedy Mixel boxes of every loaded tile, in fine boxel coordinates. */
  mixels() {
    const out = [];
    for (const tile of this.tiles.values()) for (const box of tile.mixels()) out.push(box);
    return out;
  }

  /** Install one built tile into the window and report a change. */
  install(tile) {
    this.tiles.set(tile.key, tile);
    this.boxelCount += tile.solidBoxels;
    this.version++;
    return tile;
  }

  /** Put one tile into the reuse cache; the oldest tile is dropped first. */
  cachePut(tile) {
    if (this.cacheLimit === 0) return;
    this.cache.delete(tile.key);
    this.cache.set(tile.key, tile);
    while (this.cache.size > this.cacheLimit) this.cache.delete(this.cache.keys().next().value);
  }

  /** Build one tile from the field curve. */
  build(tx, tz) {
    this.builds++;
    return BoxelTile.build(this.field, {level: this.level, tx, tz, cells: this.tileCells});
  }

  /**
   * Stream tiles around world metres (x, z).
   * @returns {boolean} true when the loaded tile set changed
   */
  update(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z))
      throw new TypeError('BoxelStreamer position must be finite numbers');
    this.center = {x, z};
    const before = this.version;
    const {tx: cx, tz: cz} = this.tileCoord(x, z);
    const half = Math.floor(this.window / 2);
    const from = -half, to = this.window - half;
    const wanted = new Set();
    const pending = [];
    for (let dz = from; dz < to; dz++) {
      for (let dx = from; dx < to; dx++) {
        const tx = cx + dx, tz = cz + dz, key = this.key(tx, tz);
        wanted.add(key);
        if (this.tiles.has(key)) continue;
        const cached = this.cache.get(key);
        if (cached) {
          this.cache.delete(key);
          this.install(cached);
          this.cacheHits++;
          continue;
        }
        pending.push({tx, tz, key, distance: dx * dx + dz * dz});
      }
    }
    pending.sort((a, b) => a.distance - b.distance || a.tz - b.tz || a.tx - b.tx);
    let built = 0;
    while (built < this.budget && pending.length) {
      const job = pending.shift();
      if (this.tiles.has(job.key)) continue;
      this.install(this.build(job.tx, job.tz));
      built++;
    }
    this.pending = pending;
    this.wanted = wanted;

    // Retire tiles that left the window at once; the cache keeps them for reuse.
    for (const [key, tile] of [...this.tiles]) {
      if (wanted.has(key)) continue;
      this.tiles.delete(key);
      this.boxelCount -= tile.solidBoxels;
      if (this._last === tile) this._last = null;
      this.cachePut(tile);
      this.version++;
    }

    // Prefetch the square band around the window with the budget that is left,
    // nearest tiles first, so a step in any direction finds tiles in the cache.
    if (this.prefetch > 0 && built < this.budget) {
      const pad = this.prefetch;
      const jobs = [];
      for (let dz = from - pad; dz < to + pad; dz++) {
        for (let dx = from - pad; dx < to + pad; dx++) {
          const key = this.key(cx + dx, cz + dz);
          if (this.tiles.has(key) || this.cache.has(key)) continue;
          const ox = dx < from ? from - dx : dx >= to ? dx - to + 1 : 0;
          const oz = dz < from ? from - dz : dz >= to ? dz - to + 1 : 0;
          jobs.push({tx: cx + dx, tz: cz + dz, key, distance: ox * ox + oz * oz});
        }
      }
      jobs.sort((a, b) => a.distance - b.distance || a.tz - b.tz || a.tx - b.tx);
      for (const job of jobs) {
        if (built >= this.budget) break;
        this.cachePut(this.build(job.tx, job.tz));
        built++;
      }
    }
    return this.version !== before;
  }
}
