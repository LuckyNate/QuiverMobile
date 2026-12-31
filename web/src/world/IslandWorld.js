/**
 * IslandWorld — the one fixed test world of the walking simulator.
 *
 * The ground is a seeded heightfield sampled at 2 cm boxels. Every column
 * holds GROUND_DEPTH full boxels from its surface down: one surface boxel
 * and earth below it. Full boxels go into an OccupancyStore, so the physics
 * and the view share one binary occupancy grid. The view gets a flat list
 * of points: each column's surface boxel, plus the side boxels of any step
 * that is exposed to a lower neighbour. Points are grouped in square blocks,
 * each with a bounding box, so the renderer can skip blocks outside the view.
 *
 * One boxel has one flat colour. There is no lighting and no baked shadow:
 * grass, sand, rock, earth and rare flower dots keep their exact palette
 * colour at every position. Top-surface boxels vary in brightness over 55
 * levels (200..255) for grain; side and earth boxels stay at 255.
 */
import { BOXEL_METRES } from '../base/constants.js';
import { OccupancyStore } from '../base/OccupancyStore.js';
import { cellOfMetres } from '../base/Address.js';

export const WORLD_CELLS = 400;
export const GROUND_DEPTH = 4;
/** Side of one culling block in columns; 400 / 16 = 25 blocks per side. */
export const CHUNK_CELLS = 16;

const HALF = WORLD_CELLS / 2;
const MAX_HEIGHT = 220;
const SEED = 0x51ed270b;
const BRIGHTNESS = 255;

const GRASS = 0x5c9444;
const SAND = 0xd2c193;
const ROCK = 0x8a9098;
const EARTH = 0x5b4636;
const FLOWER_PALE = 0xf3e79a;
const FLOWER_PINK = 0xe78fb2;

const clamp01 = value => Math.max(0, Math.min(1, value));
const smoothstep = (a, b, value) => {
  const t = clamp01((value - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const smooth = t => t * t * (3 - 2 * t);

function hash2(x, z) {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(z | 0, 0x165667b1) ^ SEED;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function valueNoise(x, z) {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const fx = smooth(x - x0);
  const fz = smooth(z - z0);
  const a = hash2(x0, z0);
  const b = hash2(x0 + 1, z0);
  const c = hash2(x0, z0 + 1);
  const d = hash2(x0 + 1, z0 + 1);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

function fbm(x, z) {
  let value = 0;
  let amplitude = 0.55;
  let frequency = 1;
  let norm = 0;
  for (let octave = 0; octave < 3; octave++) {
    value += amplitude * valueNoise(x * frequency, z * frequency);
    norm += amplitude;
    amplitude *= 0.5;
    frequency *= 2.03;
  }
  return value / norm;
}

/** Growable flat list of points: x, y, z metres, r, g, b, brightness. */
class FlatPoints {
  constructor(capacityFloats = 1 << 20) {
    this.data = new Float32Array(capacityFloats);
    this.length = 0;
  }

  push(x, y, z, colour, brightness) {
    if (this.length + 7 > this.data.length) {
      const next = new Float32Array(Math.max(this.data.length * 2, this.length + 7));
      next.set(this.data.subarray(0, this.length));
      this.data = next;
    }
    const d = this.data;
    d[this.length++] = x;
    d[this.length++] = y;
    d[this.length++] = z;
    d[this.length++] = ((colour >> 16) & 255) / 255;
    d[this.length++] = ((colour >> 8) & 255) / 255;
    d[this.length++] = (colour & 255) / 255;
    d[this.length++] = brightness;
  }

  get count() { return this.length / 7; }
  get view() { return this.data.subarray(0, this.length); }
}

export class IslandWorld {
  constructor() {
    const started = performance.now();
    this.store = new OccupancyStore();
    this.cells = WORLD_CELLS;
    this.height = new Int32Array(WORLD_CELLS * WORLD_CELLS);
    for (let iz = 0; iz < WORLD_CELLS; iz++) {
      for (let ix = 0; ix < WORLD_CELLS; ix++) {
        this.height[iz * WORLD_CELLS + ix] = this.#columnHeight(ix, iz);
      }
    }
    const points = new FlatPoints();
    const chunks = [];
    this.#fill(points, chunks);
    this.chunks = chunks;
    this.particles = { data: points.view, count: points.count, chunks };
    this.spawn = this.#chooseSpawn();
    this.buildMs = performance.now() - started;
  }

  /** Height in boxels of one column. */
  #columnHeight(ix, iz) {
    const u = ix - HALF;
    const v = iz - HALF;
    const r = Math.hypot(u, v) / HALF;
    const ridge = Math.max(0, 1 - r);
    const rim = smoothstep(0.58, 0.95, r);
    let h = 7 + 34 * ridge ** 1.35 + 24 * rim;
    h += 36 * ridge * fbm(ix * 0.045, iz * 0.045);
    h += 50 * Math.exp(-((u + 102) ** 2 + (v + 66) ** 2) / (2 * 46 * 46));
    h += 42 * Math.exp(-((u - 108) ** 2 + (v - 84) ** 2) / (2 * 52 * 52));
    h += 32 * Math.exp(-((u - 46) ** 2 + (v + 126) ** 2) / (2 * 22 * 22));
    h -= 16 * Math.exp(-((u + 112) ** 2 + (v - 92) ** 2) / (2 * 46 * 46));
    return Math.max(6, Math.min(MAX_HEIGHT, Math.round(h)));
  }

  /** Height in boxels of a column; zero outside the island. */
  heightAtCell(ix, iz) {
    if (ix < 0 || ix >= WORLD_CELLS || iz < 0 || iz >= WORLD_CELLS) return 0;
    return this.height[iz * WORLD_CELLS + ix];
  }

  /** Surface height in metres at a world position. */
  groundTopAt(x, z) {
    const ix = Math.floor(x / BOXEL_METRES + 1e-9);
    const iz = Math.floor(z / BOXEL_METRES + 1e-9);
    return this.heightAtCell(ix, iz) * BOXEL_METRES;
  }

  /** True when a solid boxel fills the world position. */
  solidAt(x, y, z) {
    return this.store.isFull(cellOfMetres(x), cellOfMetres(y), cellOfMetres(z));
  }

  /** Flat palette colour of the surface boxel: no lighting, no shadow. */
  #surfaceColour(top, ix, iz) {
    if (top >= 70) return ROCK;
    if (top <= 11) return SAND;
    const n = hash2(ix * 3 + 11, iz * 5 + 7);
    if (n < 0.012) return FLOWER_PALE;
    if (n > 0.988) return FLOWER_PINK;
    return GRASS;
  }

  #fill(points, chunks) {
    const store = this.store;
    const N = WORLD_CELLS;
    // One block at a time so each block's points sit in one index range.
    for (let cz = 0; cz < N; cz += CHUNK_CELLS) {
      const zEnd = Math.min(cz + CHUNK_CELLS, N);
      for (let cx = 0; cx < N; cx += CHUNK_CELLS) {
        const xEnd = Math.min(cx + CHUNK_CELLS, N);
        const first = points.count;
        let minY = Infinity;
        let maxY = -Infinity;
        for (let iz = cz; iz < zEnd; iz++) {
          for (let ix = cx; ix < xEnd; ix++) {
            const top = this.height[iz * N + ix];
            const hLeft = this.heightAtCell(ix - 1, iz);
            const hRight = this.heightAtCell(ix + 1, iz);
            const hUp = this.heightAtCell(ix, iz - 1);
            const hDown = this.heightAtCell(ix, iz + 1);
            const surface = this.#surfaceColour(top, ix, iz);
            // Top-surface brightness texture: 55 levels of grain, 200..255.
            const surfaceBrightness = 200 + Math.floor(hash2(ix * 17 + 5, iz * 13 + 3) * 56);

            // Solid ground shell: one surface boxel and earth below it.
            for (let depth = 0; depth < GROUND_DEPTH; depth++) {
              const y = top - 1 - depth;
              if (y < 0) continue;
              store.setFull(ix, y, iz, depth === 0 ? surface : EARTH, depth === 0 ? surfaceBrightness : BRIGHTNESS);
            }

            // Visible surface boxel of this column.
            const xMetres = (ix + 0.5) * BOXEL_METRES;
            const zMetres = (iz + 0.5) * BOXEL_METRES;
            points.push(xMetres, (top - 0.5) * BOXEL_METRES, zMetres, surface, surfaceBrightness / 255);
            const lowY = (Math.max(top - GROUND_DEPTH, 0) + 0.5) * BOXEL_METRES;
            if (lowY < minY) minY = lowY;
            if ((top - 0.5) * BOXEL_METRES > maxY) maxY = (top - 0.5) * BOXEL_METRES;

            // Side boxels exposed to a lower neighbour: earth colour, no shade.
            for (const neighbour of [hLeft, hRight, hUp, hDown]) {
              const from = Math.max(top - GROUND_DEPTH, neighbour);
              for (let y = from; y <= top - 2; y++) {
                points.push(
                  xMetres,
                  (y + 0.5) * BOXEL_METRES,
                  zMetres,
                  EARTH,
                  1
                );
              }
            }
          }
        }
        const count = points.count - first;
        if (count === 0) continue;
        chunks.push({
          first,
          count,
          minX: cx * BOXEL_METRES,
          minY,
          minZ: cz * BOXEL_METRES,
          maxX: xEnd * BOXEL_METRES,
          maxY,
          maxZ: zEnd * BOXEL_METRES
        });
      }
    }
  }

  /** Nearest gentle grass spot to the middle of the island. */
  #chooseSpawn() {
    let best = { ix: HALF, iz: HALF, score: Infinity };
    for (let dz = -9; dz <= 9; dz++) {
      for (let dx = -9; dx <= 9; dx++) {
        const ix = HALF + dx * 14;
        const iz = HALF + dz * 14;
        const h = this.height[iz * WORLD_CELLS + ix];
        if (h >= 66 || h <= 12) continue;
        const slope = Math.abs(this.height[(iz + 3) * WORLD_CELLS + ix] - h)
          + Math.abs(this.height[(iz - 3) * WORLD_CELLS + ix] - h)
          + Math.abs(this.height[iz * WORLD_CELLS + ix + 3] - h)
          + Math.abs(this.height[iz * WORLD_CELLS + ix - 3] - h);
        const score = slope * 6 + Math.hypot(dx, dz);
        if (score < best.score) best = { ix, iz, score };
      }
    }
    const top = this.height[best.iz * WORLD_CELLS + best.ix];
    return {
      x: (best.ix + 0.5) * BOXEL_METRES,
      y: top * BOXEL_METRES,
      z: (best.iz + 0.5) * BOXEL_METRES
    };
  }
}
