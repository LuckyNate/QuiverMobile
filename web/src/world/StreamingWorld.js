/**
 * StreamingWorld — toroidal heightfield terrain that follows the player.
 *
 * The world is a torus 6 km x 6 km, built from 2 cm cells (see
 * WorldGrid.js). The land is one 3 km x 3 km continent: a 3 x 3 grid of
 * 1 km biomes, with open ocean on every side. Walking past an edge wraps
 * straight to the far side, so 3 km of ocean lies between the land and
 * itself in both directions. Every chunk picks its biome from the wrapped
 * cell at its corner, so chunks anywhere on the torus build the same
 * terrain for the same wrapped place.
 *
 * The world keeps a 5 x 5 grid of live chunks (25 chunks) centred on the
 * chunk that holds the player. One chunk is 8 m by 8 m (400 x 400 cells).
 * When the player walks across a chunk border, the chunks behind go to a
 * small cache and the missing chunks ahead are built from the heightfield
 * one per frame. The 3 x 3 chunks around the avatar are always built at
 * once, so the ground under and beside the avatar is there when it arrives;
 * the outer ring of the window and the prefetch ring build across ticks
 * from update() within the budget the game gives it.
 *
 * Chunk builds are fast. The height noise is smooth over 2 cells, so a
 * chunk samples it on a coarse grid (every 2 cells) and fills the cells
 * between by bilinear interpolation (upsampling). Coarse grids are kept in
 * a noise cache by chunk, so a chunk built again later reuses its grid. A
 * flat biome (the ocean) has a constant height and needs no noise at all.
 *
 * Each live chunk holds its 2 cm column data (height, colour, brightness)
 * for the renderer, which uploads each live chunk into its own atlas layer.
 * Chunks not yet built are simply absent from the live map; the player is
 * always inside a live chunk because the chunk they walk into was loaded as
 * a neighbour first.
 *
 * The ring just outside the 5 x 5 window is prefetched into the cache, so
 * the chunks that enter the window next are usually ready before they are
 * seen. The loop that loads the socket while the avatar picker is open
 * gives the prefetch a head start.
 *
 * Walking physics reads the ground through isSolidCell / solidAt: a cell is
 * solid only when it lies in the top GROUND_DEPTH boxels of its column AND
 * its chunk is one the avatar bounding box currently intersects (set by
 * setPhysicsBox, 1, 2 or 4 chunks, never more). Physics only touches the
 * chunks under the avatar.
 *
 * The drawing window is wider than the physics preload on purpose: the
 * renderer fades sharp detail into the blurred far grid within 14 m of the
 * avatar, and the 5 x 5 window always reaches at least 16 m in every
 * direction, so that fade never touches the window edge and cannot jump
 * when chunks load.
 *
 * Everything outside the live chunks, out to 64 m, is drawn by the renderer
 * directly from the heightfield as coarse averaged splats. No chunks, no
 * physics, no memory.
 */
import { BOXEL_METRES } from '../base/constants.js';
import { cellOfMetres } from '../base/Address.js';
import {
  heightAt,
  surfaceColourAt,
  brightnessAt,
  terrainNoiseAt,
  clampHeight,
  EARTH_COLOUR,
  MAX_HEIGHT
} from './Heightfield.js';
import { DEFAULT_BIOME } from './Biomes.js';
import { biomeAt, wrapCell, LAND_ORIGIN_Z_CELLS, SPAWN_CELL_X, SPAWN_CELL_Z } from './WorldGrid.js';

export const CHUNK_CELLS = 400;
export const CHUNK_METRES = CHUNK_CELLS * BOXEL_METRES;
/** Live drawing chunks around the player's chunk: 5 x 5 (reaches 16 m+). */
export const CHUNK_RADIUS = 2;
export const CHUNK_SPAN = CHUNK_RADIUS * 2 + 1;
/** Chunks around the avatar built at once, never over ticks: the inner 3 x 3. */
export const AVATAR_RADIUS = 1;
/** Ring just outside the drawing window, built ahead into the cache. */
export const PREFETCH_RADIUS = 3;
export const GROUND_DEPTH = 4;
export const VIEW_METRES = 64;
export const CACHE_LIMIT = 40;
export const FAR_SAMPLE_LIMIT = 80000;
/** Height noise is sampled every 2 cells and interpolated in between. */
export const NOISE_STEP = 2;
/** Coarse noise samples per chunk side: 400 / 2 + 1. */
export const NOISE_SPAN = CHUNK_CELLS / NOISE_STEP + 1;
/** Coarse noise grids kept in the noise cache for chunks built again. */
export const NOISE_CACHE_LIMIT = 48;

export const EARTH_R = ((EARTH_COLOUR >> 16) & 255) / 255;
export const EARTH_G = ((EARTH_COLOUR >> 8) & 255) / 255;
export const EARTH_B = (EARTH_COLOUR & 255) / 255;

const chunkKey = (cx, cz) => `${cx},${cz}`;

/** Start a chunk build job: allocate its five column arrays, row 0 pending. */
function createChunkJob(cx, cz) {
  const total = CHUNK_CELLS * CHUNK_CELLS;
  const ox = cx * CHUNK_CELLS;
  const oz = cz * CHUNK_CELLS;
  const corner = wrapCell(ox, oz);
  return {
    cx, cz,
    ox,
    oz,
    // Canonical corner cell on the torus: where the noise grid starts.
    wx0: corner.x,
    wz0: corner.z,
    biome: biomeAt(ox, oz),
    noiseGrid: null,
    gridRow: 0,
    height: new Int16Array(total),
    colourR: new Uint8Array(total),
    colourG: new Uint8Array(total),
    colourB: new Uint8Array(total),
    brightness: new Uint8Array(total),
    row: 0
  };
}

/**
 * Advance a chunk job for budgetMs. Returns true when the chunk is done.
 *
 * The goal is a coarse noise grid: every NOISE_STEP cells it samples the
 * height noise, and the chunk rows fill in between by bilinear
 * interpolation. A cached grid from the noise cache skips the sampling.
 * A flat biome has one height for every cell and samples no noise.
 */
function stepChunkJob(job, budgetMs, cachedGrid = null) {
  const biome = job.biome;
  const flat = biome.minHeight === biome.maxHeight;
  const started = performance.now();
  const height = job.height;
  const colourR = job.colourR;
  const colourG = job.colourG;
  const colourB = job.colourB;
  const brightness = job.brightness;
  const span = NOISE_SPAN;
  if (!flat) {
    if (job.noiseGrid === null) {
      job.noiseGrid = cachedGrid || new Float32Array(span * span);
      job.gridRow = cachedGrid ? span : 0;
    }
    const noise = job.noiseGrid;
    while (job.gridRow < span) {
      const gz = job.gridRow++;
      const wz = job.wz0 + gz * NOISE_STEP;
      const gRow = gz * span;
      for (let gx = 0; gx < span; gx++) {
        noise[gRow + gx] = terrainNoiseAt(job.wx0 + gx * NOISE_STEP, wz);
      }
      if (performance.now() - started >= budgetMs) return false;
    }
  }
  const flatHeight = flat ? clampHeight(biome.baseHeight, biome) : 0;
  const noise = job.noiseGrid;
  const ox = job.ox;
  while (job.row < CHUNK_CELLS) {
    const lz = job.row++;
    const iz = job.oz + lz;
    const row = lz * CHUNK_CELLS;
    const g0 = (lz >> 1) * span;
    const g1 = g0 + span;
    const vz = (lz & 1) * 0.5;
    for (let lx = 0; lx < CHUNK_CELLS; lx++) {
      const ix = ox + lx;
      const idx = row + lx;
      let top;
      if (flat) {
        top = flatHeight;
      } else {
        const gx = lx >> 1;
        const ux = (lx & 1) * 0.5;
        const a = noise[g0 + gx];
        const b = noise[g0 + gx + 1];
        const c = noise[g1 + gx];
        const d = noise[g1 + gx + 1];
        const near = a + (b - a) * ux;
        const far = c + (d - c) * ux;
        top = clampHeight(near + (far - near) * vz, biome);
      }
      const surface = surfaceColourAt(ix, iz, top, biome);
      height[idx] = top;
      colourR[idx] = (surface >> 16) & 255;
      colourG[idx] = (surface >> 8) & 255;
      colourB[idx] = surface & 255;
      brightness[idx] = brightnessAt(ix, iz, biome);
    }
    if (performance.now() - started >= budgetMs) break;
  }
  return job.row >= CHUNK_CELLS;
}

/** Finish a job: return a live chunk with its column arrays. */
function finishChunkJob(job) {
  return {
    cx: job.cx, cz: job.cz, ox: job.ox, oz: job.oz,
    height: job.height,
    colourR: job.colourR,
    colourG: job.colourG,
    colourB: job.colourB,
    brightness: job.brightness
  };
}

/** Build a complete chunk now (tests and tools). */
export function buildChunkData(cx, cz) {
  const job = createChunkJob(cx, cz);
  stepChunkJob(job, Infinity);
  return finishChunkJob(job);
}

export class StreamingWorld {
  constructor() {
    const started = performance.now();
    this.heightfield = { heightAt, surfaceColourAt, brightnessAt };
    this.chunks = new Map();
    this.cache = new Map();
    // Coarse noise grids by canonical chunk corner, so a rebuilt chunk
    // skips sampling the height noise again.
    this.noiseCache = new Map();
    this.jobs = [];
    // Chunks the avatar bounding box currently intersects: the only chunks
    // that take part in walking physics. 1, 2 or 4 chunks, never more.
    this.physicsChunks = new Set();
    this.focusX = 0;
    this.focusZ = 0;
    this.pcX = null;
    this.pcZ = null;
    this.windowKeys = new Set();
    this.velX = 0;
    this.velZ = 0;
    this.aimX = 0;
    this.aimZ = 0;
    this.store = {
      isFull: (ix, iy, iz) => this.isSolidCell(ix, iy, iz),
      fullCount: 0
    };
    this.spawn = this.#chooseSpawn();
    this.focusX = this.spawn.x;
    this.focusZ = this.spawn.z;
    this.aimX = this.spawn.x;
    this.aimZ = this.spawn.z;
    this.#planChunks(this.spawn.x, this.spawn.z);
    // Build the 3 x 3 chunks around the avatar now, so physics and drawing
    // have the ground at the avatar at once. The outer ring of the window
    // and the prefetch ring build over successive ticks from update().
    this.#buildAvatarChunks(this.spawn.x, this.spawn.z);
    this.buildMs = performance.now() - started;
  }

  /** True when this column is inside one of the live chunks. */
  chunkAtCell(ix, iz) {
    const cx = Math.floor(ix / CHUNK_CELLS);
    const cz = Math.floor(iz / CHUNK_CELLS);
    return this.chunks.get(chunkKey(cx, cz)) || null;
  }

  /** True when the chunk that holds this world cell is live. */
  hasChunkAtCell(ix, iz) {
    return this.chunks.has(chunkKey(Math.floor(ix / CHUNK_CELLS), Math.floor(iz / CHUNK_CELLS)));
  }

  /** Height in boxels of any world column (live chunk or heightfield). */
  heightAtCell(ix, iz) {
    const chunk = this.chunkAtCell(ix, iz);
    if (chunk) {
      const lx = ix - chunk.ox;
      const lz = iz - chunk.oz;
      return chunk.height[lz * CHUNK_CELLS + lx];
    }
    return heightAt(ix, iz);
  }

  /**
   * Choose the chunks that take part in walking physics: every chunk the
   * avatar bounding box intersects, and no other. Call before a physics step
   * with the box the body sweeps this step (minX..maxX, minZ..maxZ in metres).
   */
  setPhysicsBox(minX, minZ, maxX, maxZ) {
    const eps = 1e-9;
    const minCx = Math.floor(minX / CHUNK_METRES);
    const maxCx = Math.floor((maxX - eps) / CHUNK_METRES);
    const minCz = Math.floor(minZ / CHUNK_METRES);
    const maxCz = Math.floor((maxZ - eps) / CHUNK_METRES);
    this.physicsChunks.clear();
    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) this.physicsChunks.add(chunkKey(cx, cz));
    }
  }

  /** True when a solid boxel fills this world cell, in a physics chunk. */
  isSolidCell(ix, iy, iz) {
    const cx = Math.floor(ix / CHUNK_CELLS);
    const cz = Math.floor(iz / CHUNK_CELLS);
    if (!this.physicsChunks.has(chunkKey(cx, cz))) return false;
    const top = this.heightAtCell(ix, iz);
    return iy < top && iy >= top - GROUND_DEPTH;
  }

  /** Surface height in metres at a world position. */
  groundTopAt(x, z) {
    return this.heightAtCell(cellOfMetres(x), cellOfMetres(z)) * BOXEL_METRES;
  }

  /** True when a solid boxel fills the world position, in a physics chunk. */
  solidAt(x, y, z) {
    return this.isSolidCell(cellOfMetres(x), cellOfMetres(y), cellOfMetres(z));
  }

  /** Solid ground anywhere (live chunk or heightfield); used for camera pull-in. */
  terrainSolidAt(x, y, z) {
    const top = this.heightAtCell(cellOfMetres(x), cellOfMetres(z));
    const iy = cellOfMetres(y);
    return iy < top && iy >= top - GROUND_DEPTH;
  }

  /** Coarse noise grid kept for this job, or null when it is not cached. */
  #cachedNoise(job) {
    return this.noiseCache.get(`${job.wx0},${job.wz0}`) || null;
  }

  /** Keep a finished job's coarse noise grid for a later rebuild. */
  #keepNoise(job) {
    const grid = job.noiseGrid;
    if (!grid) return;
    const key = `${job.wx0},${job.wz0}`;
    if (this.noiseCache.has(key)) return;
    this.noiseCache.set(key, grid);
    while (this.noiseCache.size > NOISE_CACHE_LIMIT) {
      this.noiseCache.delete(this.noiseCache.keys().next().value);
    }
  }

  /**
   * Build every missing chunk in the 3 x 3 around the avatar in one go:
   * from the cache when it is there, else straight from its job. The
   * chunks around the avatar never wait for later ticks.
   */
  #buildAvatarChunks(x, z) {
    const pcx = Math.floor(x / CHUNK_METRES);
    const pcz = Math.floor(z / CHUNK_METRES);
    for (let dz = -AVATAR_RADIUS; dz <= AVATAR_RADIUS; dz++) {
      for (let dx = -AVATAR_RADIUS; dx <= AVATAR_RADIUS; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        const key = chunkKey(cx, cz);
        if (this.chunks.has(key)) continue;
        const cached = this.cache.get(key);
        if (cached) {
          this.cache.delete(key);
          this.chunks.set(key, cached);
          continue;
        }
        const index = this.jobs.findIndex(job => job.cx === cx && job.cz === cz);
        if (index < 0) continue;
        const job = this.jobs[index];
        this.jobs.splice(index, 1);
        stepChunkJob(job, Infinity, this.#cachedNoise(job));
        this.#keepNoise(job);
        this.chunks.set(key, finishChunkJob(job));
      }
    }
  }

  /** The live 5 x 5 chunk square in world cells. */
  liveBoundsCells() {
    const minCx = Math.floor(this.focusX / CHUNK_METRES) - CHUNK_RADIUS;
    const minCz = Math.floor(this.focusZ / CHUNK_METRES) - CHUNK_RADIUS;
    return {
      x0: minCx * CHUNK_CELLS,
      z0: minCz * CHUNK_CELLS,
      x1: (minCx + CHUNK_SPAN) * CHUNK_CELLS,
      z1: (minCz + CHUNK_SPAN) * CHUNK_CELLS
    };
  }

  #planChunks(x, z) {
    const pcx = Math.floor(x / CHUNK_METRES);
    const pcz = Math.floor(z / CHUNK_METRES);
    if (pcx === this.pcX && pcz === this.pcZ) return;
    this.pcX = pcx;
    this.pcZ = pcz;
    const wanted = new Set();
    for (let dz = -CHUNK_RADIUS; dz <= CHUNK_RADIUS; dz++) {
      for (let dx = -CHUNK_RADIUS; dx <= CHUNK_RADIUS; dx++) {
        wanted.add(chunkKey(pcx + dx, pcz + dz));
      }
    }
    // The ring just outside the window is built ahead into the cache, so
    // the chunks that enter the window next are ready before they are seen.
    const prefetch = [];
    for (let dz = -PREFETCH_RADIUS; dz <= PREFETCH_RADIUS; dz++) {
      for (let dx = -PREFETCH_RADIUS; dx <= PREFETCH_RADIUS; dx++) {
        const key = chunkKey(pcx + dx, pcz + dz);
        if (!wanted.has(key)) prefetch.push(key);
      }
    }
    this.windowKeys = wanted;
    // Window chunks leave for the cache; cached chunks that are neither in
    // the window nor in the prefetch ring are dropped.
    for (const [key, chunk] of [...this.chunks]) {
      if (wanted.has(key)) continue;
      this.chunks.delete(key);
      this.cache.set(key, chunk);
    }
    for (const key of [...this.cache.keys()]) {
      if (!wanted.has(key) && !prefetch.includes(key)) this.cache.delete(key);
    }
    while (this.cache.size > CACHE_LIMIT) {
      const oldest = this.cache.keys().next().value;
      this.cache.delete(oldest);
    }
    // Keep jobs for chunks that are still wanted (window or prefetch ring),
    // one job per chunk.
    const keep = key => wanted.has(key) || prefetch.includes(key);
    const queued = new Set();
    this.jobs = this.jobs.filter(job => {
      const key = chunkKey(job.cx, job.cz);
      if (!keep(key) || queued.has(key)) return false;
      queued.add(key);
      return true;
    });
    // Window chunks first: take them from the cache, or queue their build.
    const missing = [];
    for (const key of wanted) {
      if (this.chunks.has(key) || queued.has(key)) continue;
      const cached = this.cache.get(key);
      if (cached) {
        this.cache.delete(key);
        this.chunks.set(key, cached);
      } else {
        missing.push(key);
      }
    }
    missing.sort((a, b) => {
      const [ax, az] = a.split(',').map(Number);
      const [bx, bz] = b.split(',').map(Number);
      return (Math.abs(ax - pcx) + Math.abs(az - pcz)) - (Math.abs(bx - pcx) + Math.abs(bz - pcz));
    });
    for (const key of missing) {
      const [cx, cz] = key.split(',').map(Number);
      this.jobs.push(createChunkJob(cx, cz));
    }
    // Then the prefetch ring, one job per chunk that is not built yet.
    for (const key of prefetch) {
      if (this.chunks.has(key) || this.cache.has(key) || queued.has(key)) continue;
      const [cx, cz] = key.split(',').map(Number);
      this.jobs.push(createChunkJob(cx, cz));
    }
    this.#sortJobs();
  }

  /** Window jobs first, then prefetch chunks nearest to the look-ahead point. */
  #sortJobs() {
    const pcx = this.pcX;
    const pcz = this.pcZ;
    const wanted = this.windowKeys;
    const aimX = this.aimX;
    const aimZ = this.aimZ;
    this.jobs.sort((a, b) => {
      const aw = wanted.has(chunkKey(a.cx, a.cz)) ? 0 : 1;
      const bw = wanted.has(chunkKey(b.cx, b.cz)) ? 0 : 1;
      if (aw !== bw) return aw - bw;
      if (aw === 0) {
        return ((a.cx - pcx) ** 2 + (a.cz - pcz) ** 2) - ((b.cx - pcx) ** 2 + (b.cz - pcz) ** 2);
      }
      const ax = (a.cx + 0.5) * CHUNK_METRES - aimX;
      const az = (a.cz + 0.5) * CHUNK_METRES - aimZ;
      const bx = (b.cx + 0.5) * CHUNK_METRES - aimX;
      const bz = (b.cz + 0.5) * CHUNK_METRES - aimZ;
      return (ax * ax + az * az) - (bx * bx + bz * bz);
    });
  }

  /**
   * Per-frame streaming work. Called once per frame before drawing: plan the
   * 5 x 5 chunk grid around (x, z) and advance the missing chunk builds
   * within budgetMs (one build takes several frames).
   */
  update(x, z, budgetMs = 6) {
    // Smooth the per-frame movement to aim the prefetch ring ahead.
    const stepX = x - this.focusX;
    const stepZ = z - this.focusZ;
    if (stepX * stepX + stepZ * stepZ < 4) {
      this.velX = this.velX * 0.9 + stepX * 0.1;
      this.velZ = this.velZ * 0.9 + stepZ * 0.1;
    } else {
      this.velX = 0;
      this.velZ = 0;
    }
    const speed = Math.hypot(this.velX, this.velZ);
    const reach = speed > 0.004 ? Math.min(16, speed * 60) / speed : 0;
    this.aimX = x + this.velX * reach;
    this.aimZ = z + this.velZ * reach;
    this.focusX = x;
    this.focusZ = z;
    this.#planChunks(x, z);
    this.#sortJobs();
    const started = performance.now();
    let finished = 0;
    // The 3 x 3 chunks around the avatar are built now, never over ticks.
    const before = this.chunks.size;
    this.#buildAvatarChunks(x, z);
    finished += this.chunks.size - before;
    // Build within the frame budget, one job at a time. Window chunks go
    // into the live map; prefetched ring chunks go into the cache.
    const buildUntil = started + budgetMs;
    while (this.jobs.length > 0) {
      const remaining = buildUntil - performance.now();
      if (remaining <= 0) break;
      const job = this.jobs[0];
      const done = stepChunkJob(job, remaining, this.#cachedNoise(job));
      if (done) {
        this.#keepNoise(job);
        const key = chunkKey(job.cx, job.cz);
        const chunk = finishChunkJob(job);
        if (this.windowKeys.has(key)) {
          this.chunks.set(key, chunk);
        } else {
          this.cache.set(key, chunk);
          while (this.cache.size > CACHE_LIMIT) {
            const oldest = this.cache.keys().next().value;
            this.cache.delete(oldest);
          }
        }
        this.jobs.shift();
        finished++;
      } else {
        break;
      }
    }
    return { finished };
  }

  /** Number of drawing-window chunks not built yet. */
  get pendingChunkCount() {
    let missing = 0;
    for (const key of this.windowKeys) if (!this.chunks.has(key)) missing++;
    return missing;
  }

  /** Number of live chunks. */
  get loadedCount() { return this.chunks.size; }

  /** Number of chunks in the live drawing window (25). */
  get windowChunkCount() { return CHUNK_SPAN * CHUNK_SPAN; }

  /** Highest ground in a world cell region, in boxels (used by far splats). */
  sampleFar(x0, z0, size) {
    return sampleFarNode(x0, z0, size);
  }

  /** Gentle spot near the north shore that fits the spawn height band. */
  #chooseSpawn() {
    const biome = DEFAULT_BIOME;
    // Search a band 42 m to 138 m inland along the middle of the north coast.
    const step = 300;
    let best = { ix: SPAWN_CELL_X, iz: SPAWN_CELL_Z, score: Infinity };
    for (let dz = -8; dz <= 8; dz++) {
      for (let dx = -10; dx <= 10; dx++) {
        const ix = SPAWN_CELL_X + dx * step;
        const iz = SPAWN_CELL_Z + dz * step;
        const h = heightAt(ix, iz);
        if (h >= biome.spawnMaxHeight || h <= biome.spawnMinHeight) continue;
        const slope = Math.abs(heightAt(ix + 4, iz) - h)
          + Math.abs(heightAt(ix - 4, iz) - h)
          + Math.abs(heightAt(ix, iz + 4) - h)
          + Math.abs(heightAt(ix, iz - 4) - h);
        // Gentle ground wins; at equal slope, the spot nearer the shore wins.
        const inlandMetres = (iz - LAND_ORIGIN_Z_CELLS) * BOXEL_METRES;
        const score = slope * 6 + inlandMetres * 0.05;
        if (score < best.score) best = { ix, iz, score };
      }
    }
    const top = Math.max(biome.minHeight, heightAt(best.ix, best.iz));
    return {
      x: (best.ix + 0.5) * BOXEL_METRES,
      y: top * BOXEL_METRES,
      z: (best.iz + 0.5) * BOXEL_METRES
    };
  }
}

/**
 * Coarse averaged splat for a square of world cells: mean top height,
 * mean colour and brightness, min/max height for culling. Small nodes use
 * their corners; big nodes sample a 3 x 3 grid.
 */
export function sampleFarNode(x0, z0, size) {
  const far = size - 1;
  const count = size >= 8 ? 3 : 2;
  let samples = 0;
  let sumTop = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumBright = 0;
  let minTop = Infinity;
  let maxTop = -Infinity;
  for (let sz = 0; sz < count; sz++) {
    let iz;
    if (count === 2) iz = sz === 0 ? z0 : z0 + far;
    else iz = z0 + Math.floor((sz + 0.5) * size / count);
    for (let sx = 0; sx < count; sx++) {
      let ix;
      if (count === 2) ix = sx === 0 ? x0 : x0 + far;
      else ix = x0 + Math.floor((sx + 0.5) * size / count);
      const biome = biomeAt(ix, iz);
      const top = heightAt(ix, iz);
      const colour = surfaceColourAt(ix, iz, top, biome);
      samples++;
      sumTop += top;
      sumR += (colour >> 16) & 255;
      sumG += (colour >> 8) & 255;
      sumB += colour & 255;
      sumBright += brightnessAt(ix, iz, biome);
      if (top < minTop) minTop = top;
      if (top > maxTop) maxTop = top;
    }
  }
  return {
    x0, z0, size,
    top: sumTop / samples,
    minTop,
    maxTop,
    r: sumR / samples / 255,
    g: sumG / samples / 255,
    b: sumB / samples / 255,
    bright: sumBright / samples / 255
  };
}
