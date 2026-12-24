/**
 * BoxelStreamer — stage 4 of the boxel data pipeline: streams boxel tiles
 * around a focus point.
 *
 * Data goes one way: spec -> curve -> field -> tile -> streamer -> consumers.
 * This module imports only the spec and the tile stage. It is data-oriented
 * and single direction: the streamer is a frozen state record, `stepStreamer`
 * is a pure reducer that reads the state and a focus point and returns the
 * next state plus a list of events, and every query is a pure function of the
 * state. Nothing here reads or writes the world, the renderer or the player.
 *
 * Streamer record:
 *
 *   {
 *     kind: 'boxel-streamer',
 *     field,                          the field record tiles are built from
 *     level, tileCells, window, budget, cacheLimit, prefetch,
 *     tileBoxels, tileMetres,         tile edge in fine boxels / metres
 *     center,                         {x, z} of the last step, or null
 *     tiles,                          Map tileKey -> tile record (the window)
 *     cache,                          Map tileKey -> tile record (reuse cache,
 *                                     oldest first)
 *     wanted,                         Set of tile keys wanted around center
 *     pending,                        frozen array of wanted tiles not built
 *                                     yet, nearest first
 *     version,                        increments whenever the tile set changes
 *     boxelCount,                     solid fine boxels in the loaded tiles
 *     cacheHits,                      tiles installed from the cache
 *     builds                          tiles built from the curve
 *   }
 *
 * `stepStreamer(streamer, x, z)` returns `{streamer: next, events}`. It does
 * not change the input record; the next record shares tile records with it.
 * Each step, in this order:
 *
 *   1. Wanted tiles already in the reuse cache are installed at once.
 *   2. Missing wanted tiles are built nearest-first up to `budget`.
 *   3. Tiles that leave the window retire into the cache at once, so the
 *      loaded set never grows past the window; the cache drops its oldest
 *      tile past `cacheLimit`.
 *   4. Any budget left builds the prefetch ring around the window into the
 *      cache, so walking into new tiles finds them ready.
 *
 * Events record what the step changed:
 *
 *   {
 *     changed,                        true when the loaded tile set changed
 *     added,                          frozen tile keys installed in the window
 *     removed,                        frozen tile keys retired from the window
 *     built,                          window tiles built from the curve
 *     prefetched,                     ring tiles built into the cache
 *     cacheHits                       window tiles installed from the cache
 *   }
 *
 * Pure queries over a streamer record:
 *
 *   streamerTileAt(streamer, wx, wz)          tile covering boxel column, or null
 *   streamerColorAt(streamer, wx, wy, wz)     boxel color, or undefined outside
 *   streamerColumnTop(streamer, wx, wz)       highest solid boxel, or undefined
 *   streamerColumnTopMetres(streamer, wx, wz) top surface height, or undefined
 *   streamerMixels(streamer)                  greedy Mixel boxes of every loaded
 *                                             tile, in fine boxel coordinates
 *
 * Tiles depend only on the curve and the tile coordinates, so a seeded curve
 * always rebuilds the same boxels and colors.
 */
import {
  TILE_CELLS, STREAM_WINDOW, STREAM_BUDGET, STREAM_CACHE, STREAM_PREFETCH
} from './boxel-spec.js';
import {
  buildTile, tileKey, tileColumnTop, tileColumnTopMetres, tileColorAt, tileMixels
} from './boxel-tile.js';

const checkInt = (name, value, min) => {
  if (!Number.isInteger(value) || value < min)
    throw new RangeError(`BoxelStreamer ${name} must be an integer >= ${min}`);
};

/**
 * Build the initial frozen streamer record around no focus yet.
 * @param {object} field terrain field record to stream
 * @param {object} [options]
 * @param {number} [options.level=0] level of detail of streamed tiles
 * @param {number} [options.tileCells=TILE_CELLS] columns per tile edge
 * @param {number} [options.window=STREAM_WINDOW] tiles per window edge
 * @param {number} [options.budget=STREAM_BUDGET] maximum tiles built per step
 * @param {number} [options.cacheLimit=STREAM_CACHE] built tiles kept for reuse
 * @param {number} [options.prefetch=STREAM_PREFETCH] prefetch ring depth in tiles
 */
export function createStreamer(field, {
  level = 0, tileCells = TILE_CELLS, window = STREAM_WINDOW,
  budget = STREAM_BUDGET, cacheLimit = STREAM_CACHE, prefetch = STREAM_PREFETCH
} = {}) {
  if (!field || !(field.planck > 0) || !field.curve || typeof field.curve.heightMetres !== 'function')
    throw new TypeError('createStreamer needs a TerrainField');
  if (!Number.isInteger(level) || level < 0 || level > 30)
    throw new RangeError('BoxelStreamer level must be an integer 0..30');
  checkInt('tileCells', tileCells, 1);
  checkInt('window', window, 1);
  checkInt('budget', budget, 1);
  checkInt('cacheLimit', cacheLimit, 0);
  checkInt('prefetch', prefetch, 0);
  const tileBoxels = tileCells << level;
  return Object.freeze({
    kind: 'boxel-streamer',
    field,
    level, tileCells, window, budget, cacheLimit, prefetch,
    tileBoxels,
    tileMetres: tileBoxels * field.planck,
    center: null,
    tiles: new Map(),
    cache: new Map(),
    wanted: new Set(),
    pending: Object.freeze([]),
    version: 0,
    boxelCount: 0,
    cacheHits: 0,
    builds: 0
  });
}

/** Tile column (tx, tz) that covers world metres (x, z). Pure. */
export function streamerTileCoord(streamer, x, z) {
  return {tx: Math.floor(x / streamer.tileMetres), tz: Math.floor(z / streamer.tileMetres)};
}

/**
 * Stream tiles around world metres (x, z). Pure reducer: the input streamer
 * record is not changed.
 * @param {object} streamer streamer state record
 * @param {number} x focus world X in metres
 * @param {number} z focus world Z in metres
 * @returns {{streamer: object, events: object}} next state and data events
 */
export function stepStreamer(streamer, x, z) {
  if (!streamer || streamer.kind !== 'boxel-streamer')
    throw new TypeError('stepStreamer needs a boxel streamer record');
  if (!Number.isFinite(x) || !Number.isFinite(z))
    throw new TypeError('BoxelStreamer position must be finite numbers');

  const {field, level, tileCells, window: size, budget, cacheLimit, prefetch} = streamer;
  const tiles = new Map(streamer.tiles);
  const cache = new Map(streamer.cache);
  let {version, boxelCount, cacheHits, builds} = streamer;
  const added = [];
  const removed = [];
  let built = 0, prefetched = 0, hits = 0;

  const install = tile => {
    tiles.set(tile.key, tile);
    boxelCount += tile.solidBoxels;
    version++;
    added.push(tile.key);
  };
  const cachePut = tile => {
    if (cacheLimit === 0) return;
    cache.delete(tile.key);
    cache.set(tile.key, tile);
    while (cache.size > cacheLimit) cache.delete(cache.keys().next().value);
  };

  // 1. Wanted window: install cached tiles now, collect the missing ones.
  const {tx: cx, tz: cz} = streamerTileCoord(streamer, x, z);
  const half = Math.floor(size / 2);
  const from = -half, to = size - half;
  const wanted = new Set();
  const pending = [];
  for (let dz = from; dz < to; dz++) {
    for (let dx = from; dx < to; dx++) {
      const tx = cx + dx, tz = cz + dz, key = tileKey(tx, tz);
      wanted.add(key);
      if (tiles.has(key)) continue;
      const cached = cache.get(key);
      if (cached) {
        cache.delete(key);
        install(cached);
        cacheHits++;
        hits++;
        continue;
      }
      pending.push({tx, tz, key, distance: dx * dx + dz * dz});
    }
  }

  // 2. Build missing wanted tiles nearest-first up to the budget.
  pending.sort((a, b) => a.distance - b.distance || a.tz - b.tz || a.tx - b.tx);
  while (built < budget && pending.length) {
    const job = pending.shift();
    if (tiles.has(job.key)) continue;
    install(buildTile(field, {level, tx: job.tx, tz: job.tz, cells: tileCells}));
    builds++;
    built++;
  }

  // 3. Retire tiles that left the window at once; the cache keeps them for reuse.
  for (const [key, tile] of [...tiles]) {
    if (wanted.has(key)) continue;
    tiles.delete(key);
    boxelCount -= tile.solidBoxels;
    cachePut(tile);
    version++;
    removed.push(key);
  }

  // 4. Prefetch the square band around the window with the budget that is left,
  // nearest tiles first, so a step in any direction finds tiles in the cache.
  if (prefetch > 0 && built < budget) {
    const pad = prefetch;
    const jobs = [];
    for (let dz = from - pad; dz < to + pad; dz++) {
      for (let dx = from - pad; dx < to + pad; dx++) {
        const key = tileKey(cx + dx, cz + dz);
        if (tiles.has(key) || cache.has(key)) continue;
        const ox = dx < from ? from - dx : dx >= to ? dx - to + 1 : 0;
        const oz = dz < from ? from - dz : dz >= to ? dz - to + 1 : 0;
        jobs.push({tx: cx + dx, tz: cz + dz, key, distance: ox * ox + oz * oz});
      }
    }
    jobs.sort((a, b) => a.distance - b.distance || a.tz - b.tz || a.tx - b.tx);
    for (const job of jobs) {
      if (built >= budget) break;
      cachePut(buildTile(field, {level, tx: job.tx, tz: job.tz, cells: tileCells}));
      builds++;
      built++;
      prefetched++;
    }
  }

  return {
    streamer: Object.freeze({
      ...streamer,
      center: Object.freeze({x, z}),
      tiles,
      cache,
      wanted,
      pending: Object.freeze(pending),
      version,
      boxelCount,
      cacheHits,
      builds
    }),
    events: Object.freeze({
      changed: version !== streamer.version,
      added: Object.freeze(added),
      removed: Object.freeze(removed),
      built: built - prefetched,
      prefetched,
      cacheHits: hits
    })
  };
}

/** Loaded tile that covers fine boxel column (wx, wz), or null. Pure. */
export function streamerTileAt(streamer, wx, wz) {
  const tx = Math.floor(wx / streamer.tileBoxels), tz = Math.floor(wz / streamer.tileBoxels);
  return streamer.tiles.get(tileKey(tx, tz)) ?? null;
}

/** Color of fine boxel (wx, wy, wz) from a loaded tile, or undefined. Pure. */
export function streamerColorAt(streamer, wx, wy, wz) {
  const tile = streamerTileAt(streamer, wx, wz);
  return tile ? tileColorAt(streamer.field, tile, wx, wy, wz) : undefined;
}

/** Highest solid fine boxel index of column (wx, wz) from a tile, or undefined. Pure. */
export function streamerColumnTop(streamer, wx, wz) {
  const tile = streamerTileAt(streamer, wx, wz);
  return tile ? tileColumnTop(tile, wx, wz) : undefined;
}

/** Top surface height of column (wx, wz) in metres from a tile, or undefined. Pure. */
export function streamerColumnTopMetres(streamer, wx, wz) {
  const tile = streamerTileAt(streamer, wx, wz);
  return tile ? tileColumnTopMetres(tile, wx, wz) : undefined;
}

/** Greedy Mixel boxes of every loaded tile, in fine boxel coordinates. Pure. */
export function streamerMixels(streamer) {
  const out = [];
  for (const tile of streamer.tiles.values()) for (const box of tileMixels(streamer.field, tile)) out.push(box);
  return out;
}
