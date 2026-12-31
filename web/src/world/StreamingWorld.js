/**
 * StreamingWorld — endless heightfield terrain that follows the player.
 *
 * The world keeps a 3 x 3 grid of live chunks (9 chunks) centred on the
 * chunk that holds the player. One chunk is 8 m by 8 m (400 x 400 cells).
 * When the player walks across a chunk border, the chunks behind go to a
 * small cache and the missing chunks ahead are built from the heightfield
 * one per frame.
 *
 * Each live chunk holds its 2 cm column data (height, colour, brightness)
 * and an IslandLod quadtree over it for the renderer. Chunks not yet built
 * are simply absent from the live map; the player is always inside a live
 * chunk because the chunk they walk into was loaded as a neighbour first.
 *
 * Walking physics reads the ground through isSolidCell / solidAt: a cell is
 * solid only when it lies in the top GROUND_DEPTH boxels of its column AND
 * its chunk is one the avatar bounding box currently intersects (set by
 * setPhysicsBox, 1, 2 or 4 chunks, never more). The 9 live chunks are there
 * for preload and drawing; physics only touches the chunks under the avatar.
 *
 * Everything outside the live chunks, out to 64 m, is drawn by the renderer
 * directly from the heightfield as coarse averaged splats. No chunks, no
 * physics, no memory.
 */
import { BOXEL_METRES } from '../base/constants.js';
import { cellOfMetres } from '../base/Address.js';
import { IslandLod } from './IslandLod.js';
import {
  heightAt,
  surfaceColourAt,
  brightnessAt,
  EARTH_COLOUR,
  MIN_HEIGHT
} from './Heightfield.js';

export const CHUNK_CELLS = 400;
export const CHUNK_METRES = CHUNK_CELLS * BOXEL_METRES;
export const CHUNK_RADIUS = 1;
export const CHUNK_SPAN = CHUNK_RADIUS * 2 + 1;
export const GROUND_DEPTH = 4;
export const VIEW_METRES = 64;
export const CACHE_LIMIT = 12;
export const FAR_SAMPLE_LIMIT = 80000;

export const EARTH_R = ((EARTH_COLOUR >> 16) & 255) / 255;
export const EARTH_G = ((EARTH_COLOUR >> 8) & 255) / 255;
export const EARTH_B = (EARTH_COLOUR & 255) / 255;

const chunkKey = (cx, cz) => `${cx},${cz}`;

/** Start a chunk build job: allocate its five column arrays, row 0 pending. */
function createChunkJob(cx, cz) {
  const total = CHUNK_CELLS * CHUNK_CELLS;
  return {
    cx, cz,
    ox: cx * CHUNK_CELLS,
    oz: cz * CHUNK_CELLS,
    height: new Int16Array(total),
    colourR: new Uint8Array(total),
    colourG: new Uint8Array(total),
    colourB: new Uint8Array(total),
    brightness: new Uint8Array(total),
    row: 0
  };
}

/** Fill rows of a chunk job from the heightfield. Returns true when done. */
function stepChunkJob(job, budgetMs) {
  const started = performance.now();
  const ox = job.ox;
  const height = job.height;
  const colourR = job.colourR;
  const colourG = job.colourG;
  const colourB = job.colourB;
  const brightness = job.brightness;
  while (job.row < CHUNK_CELLS) {
    const lz = job.row++;
    const iz = job.oz + lz;
    const row = lz * CHUNK_CELLS;
    for (let lx = 0; lx < CHUNK_CELLS; lx++) {
      const ix = ox + lx;
      const idx = row + lx;
      const top = heightAt(ix, iz);
      const surface = surfaceColourAt(ix, iz, top);
      height[idx] = top;
      colourR[idx] = (surface >> 16) & 255;
      colourG[idx] = (surface >> 8) & 255;
      colourB[idx] = surface & 255;
      brightness[idx] = brightnessAt(ix, iz);
    }
    if (performance.now() - started >= budgetMs) break;
  }
  return job.row >= CHUNK_CELLS;
}

/** Finish a job: attach its quadtree and return a live chunk. */
function finishChunkJob(job) {
  return {
    cx: job.cx, cz: job.cz, ox: job.ox, oz: job.oz,
    height: job.height,
    colourR: job.colourR,
    colourG: job.colourG,
    colourB: job.colourB,
    brightness: job.brightness,
    lod: new IslandLod({
      height: job.height,
      colourR: job.colourR,
      colourG: job.colourG,
      colourB: job.colourB,
      brightness: job.brightness,
      cells: CHUNK_CELLS
    })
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
    this.jobs = [];
    // Chunks the avatar bounding box currently intersects: the only chunks
    // that take part in walking physics. 1, 2 or 4 chunks, never more.
    this.physicsChunks = new Set();
    this.focusX = 0;
    this.focusZ = 0;
    this.pcX = null;
    this.pcZ = null;
    this.store = {
      isFull: (ix, iy, iz) => this.isSolidCell(ix, iy, iz),
      fullCount: 0
    };
    this.spawn = this.#chooseSpawn();
    this.focusX = this.spawn.x;
    this.focusZ = this.spawn.z;
    this.#planChunks(this.spawn.x, this.spawn.z);
    // Build the first 9 chunks before play starts.
    while (this.jobs.length > 0) {
      const job = this.jobs[0];
      stepChunkJob(job, Infinity);
      this.chunks.set(chunkKey(job.cx, job.cz), finishChunkJob(job));
      this.jobs.shift();
    }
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

  /** The live 3 x 3 chunk square in world cells. */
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
    for (const [key, chunk] of [...this.chunks]) {
      if (wanted.has(key)) continue;
      this.chunks.delete(key);
      this.cache.set(key, chunk);
      while (this.cache.size > CACHE_LIMIT) {
        const oldest = this.cache.keys().next().value;
        this.cache.delete(oldest);
      }
    }
    // Drop queued jobs that left the wanted grid.
    this.jobs = this.jobs.filter(job => wanted.has(chunkKey(job.cx, job.cz)));
    const missing = [];
    for (const key of wanted) {
      if (this.chunks.has(key)) continue;
      if (this.jobs.some(job => chunkKey(job.cx, job.cz) === key)) continue;
      missing.push(key);
    }
    // Nearest missing chunk first: the player's own chunk, then its sides.
    missing.sort((a, b) => {
      const [ax, az] = a.split(',').map(Number);
      const [bx, bz] = b.split(',').map(Number);
      return (Math.abs(ax - pcx) + Math.abs(az - pcz)) - (Math.abs(bx - pcx) + Math.abs(bz - pcz));
    });
    for (const key of missing) {
      const cached = this.cache.get(key);
      if (cached) {
        this.cache.delete(key);
        this.chunks.set(key, cached);
      } else {
        const [cx, cz] = key.split(',').map(Number);
        this.jobs.push(createChunkJob(cx, cz));
      }
    }
  }

  /**
   * Per-frame streaming work. Called once per frame before drawing: plan the
   * 3 x 3 chunk grid around (x, z), advance the missing chunk builds within
   * budgetMs (one build takes several frames), and pump the quadtree
   * preload queues of the live chunks for the rest of the budget.
   */
  update(x, z, budgetMs = 6) {
    this.focusX = x;
    this.focusZ = z;
    this.#planChunks(x, z);
    const started = performance.now();
    let finished = 0;
    // The chunk under the player must exist now: finish its job in one go.
    const ownKey = chunkKey(Math.floor(x / CHUNK_METRES), Math.floor(z / CHUNK_METRES));
    if (!this.chunks.has(ownKey)) {
      const own = this.jobs.find(job => chunkKey(job.cx, job.cz) === ownKey);
      if (own) {
        stepChunkJob(own, Infinity);
        this.chunks.set(ownKey, finishChunkJob(own));
        this.jobs.splice(this.jobs.indexOf(own), 1);
        finished++;
      }
    }
    // Build ahead chunks within part of the frame budget, one job at a time.
    const buildUntil = started + budgetMs * 0.6;
    while (this.jobs.length > 0) {
      const remaining = buildUntil - performance.now();
      if (remaining <= 0) break;
      const job = this.jobs[0];
      const done = stepChunkJob(job, remaining);
      if (done) {
        this.chunks.set(chunkKey(job.cx, job.cz), finishChunkJob(job));
        this.jobs.shift();
        finished++;
      } else {
        break;
      }
    }
    // Pump the quadtree preload queues with the rest of the budget.
    const lodUntil = started + budgetMs;
    let pumped = 0;
    for (const chunk of this.chunks.values()) {
      const remaining = lodUntil - performance.now();
      if (remaining <= 0) break;
      pumped += chunk.lod.pump(remaining);
    }
    return { finished, pumped };
  }

  /** Number of chunks still being built. */
  get pendingChunkCount() { return this.jobs.length; }

  /** Number of live chunks. */
  get loadedCount() { return this.chunks.size; }

  /** Sum of quadtree nodes built in all live chunks. */
  get lodBuilt() {
    let total = 0;
    for (const chunk of this.chunks.values()) total += chunk.lod.expanded;
    return total;
  }

  /** Sum of queued quadtree nodes waiting for preload. */
  get lodQueued() {
    let total = 0;
    for (const chunk of this.chunks.values()) total += chunk.lod.pending;
    return total;
  }

  /** Highest ground in a world cell region, in boxels (used by far splats). */
  sampleFar(x0, z0, size) {
    return sampleFarNode(x0, z0, size);
  }

  /** Nearest gentle grass spot near the middle of the world. */
  #chooseSpawn() {
    let best = { ix: 0, iz: 0, score: Infinity };
    for (let dz = -12; dz <= 12; dz++) {
      for (let dx = -12; dx <= 12; dx++) {
        const ix = dx * 30;
        const iz = dz * 30;
        const h = heightAt(ix, iz);
        if (h >= 40 || h <= 18) continue;
        const slope = Math.abs(heightAt(ix + 4, iz) - h)
          + Math.abs(heightAt(ix - 4, iz) - h)
          + Math.abs(heightAt(ix, iz + 4) - h)
          + Math.abs(heightAt(ix, iz - 4) - h);
        const score = slope * 6 + Math.hypot(dx, dz) * 0.5;
        if (score < best.score) best = { ix, iz, score };
      }
    }
    const top = Math.max(MIN_HEIGHT, heightAt(best.ix, best.iz));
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
      const top = heightAt(ix, iz);
      const colour = surfaceColourAt(ix, iz, top);
      samples++;
      sumTop += top;
      sumR += (colour >> 16) & 255;
      sumG += (colour >> 8) & 255;
      sumB += colour & 255;
      sumBright += brightnessAt(ix, iz);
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
