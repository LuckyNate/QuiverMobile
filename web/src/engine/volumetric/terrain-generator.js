/**
 * TerrainGenerator — deterministic seeded landscape converted into exact
 * material-bearing Mixels inside cubic regions, and into cached coarse
 * presentation chunks for distant detail.
 *
 * It ports the established curve, biome, tone, shelf, swamp, surface material
 * and strata rules from the reference world profile using the v0.2.0
 * constants layer. Height is only a generation input: generation samples it
 * once per column and emits bounded integer occupancy extents. Queries never
 * call this module; WorldStore is the authoritative answer after a region
 * commits.
 *
 * Exact regions (`generateRegion`) are aligned octree cells of the generator
 * region level. They optionally include the sea as real water occupancy
 * below the sea datum. Coarse presentation chunks (`generateLodChunk`) are
 * aligned cubes of 16 cells at a requested cell level; they are identified
 * as approximate until resolved at atomic resolution, and their cells use the
 * same material rules as the exact world. A cell-level 0 chunk is identical
 * to the exact region of the same bounds.
 */

import {
  GENERATION, RENDERING, SPATIAL, WORLD,
  MATERIAL_AIR, MATERIAL_SOIL, MATERIAL_GRASS, MATERIAL_STONE, MATERIAL_ROCK,
  MATERIAL_GRASS_DRY, MATERIAL_GRASS_LUSH, MATERIAL_SWAMP_MUD, MATERIAL_SWAMP_MOSS,
  MATERIAL_WATER, MATERIAL_SNOW
} from './constants.js';
import {Mixel} from './mixel.js';
import {exactBounds, floorDiv} from './spatial-address.js';

function failType(message) {
  throw new TypeError(message);
}
function failRange(message) {
  throw new RangeError(message);
}

function seedHash(text) {
  let h = 2166136261;
  for (const byte of new TextEncoder().encode(String(text)))
    h = Math.imul(h ^ byte, 16777619);
  return h >>> 0;
}

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

const SHELF = GENERATION.CURVE_SHELF.map(w => Object.freeze({
  weight: w.weight,
  phase: w.phase,
  kx: 2 * Math.PI / w.wavelength * Math.cos(w.angle),
  kz: 2 * Math.PI / w.wavelength * Math.sin(w.angle)
}));
const CHUNK_LOG = Math.log2(GENERATION.LOD_CELLS_PER_CHUNK);
const CHUNK_CELLS = GENERATION.LOD_CELLS_PER_CHUNK;

export class TerrainGenerator {
  constructor({
    seed = GENERATION.TERRAIN_SEED,
    regionLevel = GENERATION.REGION_LEVEL,
    includeWater = false
  } = {}) {
    if (!Number.isInteger(regionLevel) || regionLevel < 1 || regionLevel > 30)
      failRange('TerrainGenerator regionLevel must be an integer 1..30');
    this.seed = String(seed);
    this.hash = seedHash(this.seed);
    this.regionLevel = regionLevel;
    this.regionSize = 2 ** regionLevel;
    this.includeWater = Boolean(includeWater);
    // Column profiles are pure functions of the seed. Caching them makes
    // exact region streaming cheap when the window shifts by a strip: only
    // the new columns pay for noise sampling.
    this._columnCache = new Map();
    this._columnCacheLimit = GENERATION.COLUMN_CACHE || 16384;
    this._lodProfileCache = new Map();
    this._lodProfileCacheLimit = GENERATION.LOD_PROFILE_CACHE || 2048;
    this._regionSummaryCache = new Map();
    this._regionSummaryCacheLimit = GENERATION.REGION_SUMMARY_CACHE || 64;
  }

  _lattice(ix, iz) {
    let h = this.hash;
    h = Math.imul(h ^ (ix | 0), 0x85ebca6b);
    h = Math.imul(h ^ (iz | 0), 0xc2b2ae35);
    h = Math.imul(h ^ (h >>> 16), 0x7feb352);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1;
  }

  _noise(x, z) {
    const ix = Math.floor(x), iz = Math.floor(z);
    const fx = x - ix, fz = z - iz;
    const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
    const a = this._lattice(ix, iz), b = this._lattice(ix + 1, iz);
    const c = this._lattice(ix, iz + 1), d = this._lattice(ix + 1, iz + 1);
    const ab = a + (b - a) * u, cd = c + (d - c) * u;
    return ab + (cd - ab) * v;
  }

  _shelfMetres(x, z) {
    const g = GENERATION;
    const d = Math.hypot(x - g.HOME_X, z - g.HOME_Z);
    const w = smoothstep(g.CURVE_SHELF_NEAR_METRES, g.CURVE_SHELF_FAR_METRES, d);
    if (w <= 0) return 0;
    let s = 0;
    for (const term of SHELF) s += term.weight * Math.cos(term.kx * x + term.kz * z + term.phase);
    return g.CURVE_SHELF_METRES * w * (s - g.CURVE_SHELF_BIAS);
  }

  /** Seeded terrain height in metres above sea datum at world metres (x, z). */
  heightMetres(x, z) {
    const g = GENERATION;
    let y = g.CURVE_BASE_METRES;
    for (const o of g.CURVE_OCTAVES)
      y += o.amplitude * this._noise(x * o.frequency, z * o.frequency);
    for (const r of g.CURVE_RIDGES)
      y += r.amplitude * (1 - Math.abs(
        this._noise(x * r.frequency + r.offsetX, z * r.frequency + r.offsetZ)));
    y += this._shelfMetres(x, z);
    const d = Math.hypot(x - g.SWAMP_X, z - g.SWAMP_Z);
    const mask = 1 - smoothstep(g.SWAMP_RADIUS_METRES,
      g.SWAMP_RADIUS_METRES + g.SWAMP_EDGE_METRES, d);
    if (mask > 0) {
      const target = g.SWAMP_LEVEL_METRES + g.SWAMP_RELIEF_METRES *
        this._noise(x * g.SWAMP_NOISE_FREQUENCY + g.SWAMP_NOISE_OFFSET_X,
          z * g.SWAMP_NOISE_FREQUENCY + g.SWAMP_NOISE_OFFSET_Z);
      y += (target - y) * mask;
    }
    return y;
  }

  /** Grass-tone noise in [-1, 1]; positive is drier, negative lusher. */
  tone(x, z) {
    const g = GENERATION;
    return this._noise(x * g.CURVE_TONE_FREQUENCY + g.CURVE_TONE_OFFSET_X,
      z * g.CURVE_TONE_FREQUENCY + g.CURVE_TONE_OFFSET_Z);
  }

  /** Biome slot index into BIOME_SLOTS at world metres (x, z). */
  biomeSlot(x, z) {
    const g = GENERATION;
    const span = g.CURVE_BIOME_CELL_METRES;
    const qx = x / span + g.CURVE_BIOME_OFFSET_X;
    const qz = z / span + g.CURVE_BIOME_OFFSET_Z;
    const bx = Math.floor(qx), bz = Math.floor(qz);
    const jitter = g.CURVE_BIOME_JITTER * 0.5;
    let best = Infinity, bestX = bx, bestZ = bz;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = bx + dx, cz = bz + dz;
        const px = cx + 0.5 + jitter * this._lattice(cx, cz);
        const pz = cz + 0.5 + jitter * this._lattice(cx + 97, cz + 53);
        const ex = px - qx, ez = pz - qz;
        const d = ex * ex + ez * ez;
        if (d < best) {
          best = d;
          bestX = cx;
          bestZ = cz;
        }
      }
    }
    const count = g.BIOME_SLOTS.length;
    const v = this._lattice(bestX + 211, bestZ + 131);
    return Math.min(count - 1, Math.floor((v * 0.5 + 0.5) * count));
  }

  surfaceMaterialAt(x, z, height = this.heightMetres(x, z)) {
    const g = GENERATION;
    if (Math.hypot(x - g.SWAMP_X, z - g.SWAMP_Z) <=
        g.SWAMP_RADIUS_METRES + g.SWAMP_EDGE_METRES)
      return height <= g.SWAMP_MUD_HEIGHT ? MATERIAL_SWAMP_MUD : MATERIAL_SWAMP_MOSS;
    const biome = g.BIOME_SLOTS[this.biomeSlot(x, z)] ?? MATERIAL_GRASS;
    const isGrass = biome === MATERIAL_GRASS ||
      biome === MATERIAL_GRASS_DRY || biome === MATERIAL_GRASS_LUSH;
    if (!isGrass) return biome;
    const t = this.tone(x, z);
    if (biome === MATERIAL_GRASS) {
      if (t > g.TONE_PATCH_DRY) return MATERIAL_GRASS_DRY;
      if (t < g.TONE_PATCH_LUSH) return MATERIAL_GRASS_LUSH;
      return MATERIAL_GRASS;
    }
    if (biome === MATERIAL_GRASS_DRY)
      return t < g.TONE_PATCH_LUSH ? MATERIAL_GRASS_LUSH : MATERIAL_GRASS_DRY;
    return t > g.TONE_PATCH_DRY ? MATERIAL_GRASS_DRY : MATERIAL_GRASS_LUSH;
  }

  layerMaterialAt(surface, depth) {
    if (depth <= 0) return surface;
    if (surface === MATERIAL_ROCK)
      return depth <= GENERATION.ROCK_DEPTH_PLANCKS ? MATERIAL_ROCK : MATERIAL_STONE;
    return depth <= GENERATION.SOIL_DEPTH_PLANCKS ? MATERIAL_SOIL : MATERIAL_STONE;
  }

  /** Exact column data for one Planck column (wx, wz). */
  columnAt(wx, wz) {
    if (!Number.isInteger(wx) || !Number.isInteger(wz))
      failType('Terrain column coordinates must be integers');
    const key = `${wx},${wz}`;
    const cached = this._columnCache.get(key);
    if (cached) return cached;
    const x = (wx + 0.5) * SPATIAL.PLANCK_METRES;
    const z = (wz + 0.5) * SPATIAL.PLANCK_METRES;
    const height = this.heightMetres(x, z);
    const heightPlancks = Math.max(0, Math.floor(
      (height - WORLD.WORLD_FLOOR_METRES) / SPATIAL.PLANCK_METRES + 0.5));
    const topY = WORLD.WORLD_FLOOR_PLANCKS + heightPlancks;
    const surface = this.surfaceMaterialAt(x, z, height);
    const layerDepth = surface === MATERIAL_ROCK ?
      GENERATION.ROCK_DEPTH_PLANCKS : GENERATION.SOIL_DEPTH_PLANCKS;
    const col = Object.freeze({
      heightPlancks,
      topY,
      bottomY: WORLD.WORLD_FLOOR_PLANCKS,
      surface,
      layerDepth,
      heightMetres: height,
      seaLevelPlancks: WORLD.SEA_LEVEL_PLANCKS
    });
    if (this._columnCache.size >= this._columnCacheLimit)
      this._columnCache.delete(this._columnCache.keys().next().value);
    this._columnCache.set(key, col);
    return col;
  }

  /** Material at one Planck coordinate; MATERIAL_AIR (0) when empty. */
  materialAt(wx, wy, wz) {
    if (!Number.isInteger(wx) || !Number.isInteger(wy) || !Number.isInteger(wz))
      failType('Terrain query coordinates must be integers');
    const col = this.columnAt(wx, wz);
    if (wy < col.bottomY || wy >= col.topY) return MATERIAL_AIR;
    return this.layerMaterialAt(col.surface, col.topY - 1 - wy);
  }

  /**
   * Material at one Planck coordinate including sea water occupancy when the
   * generator includes water. MATERIAL_AIR (0) when empty.
   */
  materialWithWaterAt(wx, wy, wz) {
    const solid = this.materialAt(wx, wy, wz);
    if (solid !== MATERIAL_AIR) return solid;
    if (!this.includeWater) return MATERIAL_AIR;
    const col = this.columnAt(wx, wz);
    return wy >= col.topY && wy < WORLD.SEA_LEVEL_PLANCKS ? MATERIAL_WATER : MATERIAL_AIR;
  }

  /** Weather target at world metres (x, z): rain in swamp, snow on snow ground, grass for fireflies and pollen. */
  weatherTarget(x, z) {
    const s = RENDERING.WEATHER_SAMPLE_METRES;
    const offsets = [[0, 0], [s, 0], [-s, 0], [0, s], [0, -s]];
    let swamp = 0, snow = 0, grass = 0;
    for (const [dx, dz] of offsets) {
      const m = this.surfaceMaterialAt(x + dx, z + dz);
      if (m === MATERIAL_SWAMP_MUD || m === MATERIAL_SWAMP_MOSS) swamp++;
      else if (m === MATERIAL_SNOW) snow++;
      else if (m === MATERIAL_GRASS || m === MATERIAL_GRASS_DRY || m === MATERIAL_GRASS_LUSH) grass++;
    }
    if (swamp >= 3) return Object.freeze({rain: 1, snow: 0, grass: 0});
    if (snow >= 3) return Object.freeze({rain: 0, snow: 1, grass: 0});
    return Object.freeze({rain: 0, snow: 0, grass: grass >= 3 ? 1 : 0});
  }

  /**
   * Cached column profile of one horizontal region: per-column topY, surface
   * material and layer depth plus the aggregate bounds used by the empty and
   * uniform full-stone fast paths.
   */
  _regionSummary(tx, tz) {
    const key = `${tx},${tz}`;
    const cached = this._regionSummaryCache.get(key);
    if (cached) {
      this._regionSummaryCache.delete(key);
      this._regionSummaryCache.set(key, cached);
      return cached;
    }
    const S = this.regionSize;
    const x0 = tx * S, z0 = tz * S;
    const topCell = new Int32Array(S * S);
    const surface = new Uint8Array(S * S);
    const layerDepth = new Uint16Array(S * S);
    let p = 0;
    let minTop = Infinity, maxTop = -Infinity, minStoneEnd = Infinity;
    for (let lz = 0; lz < S; lz++) {
      for (let lx = 0; lx < S; lx++, p++) {
        const x = (x0 + lx + 0.5) * SPATIAL.PLANCK_METRES;
        const z = (z0 + lz + 0.5) * SPATIAL.PLANCK_METRES;
        const height = this.heightMetres(x, z);
        const topY = WORLD.WORLD_FLOOR_PLANCKS + Math.max(0, Math.floor(
          (height - WORLD.WORLD_FLOOR_METRES) / SPATIAL.PLANCK_METRES + 0.5));
        const surf = this.surfaceMaterialAt(x, z, height);
        const depth = surf === MATERIAL_ROCK ?
          GENERATION.ROCK_DEPTH_PLANCKS : GENERATION.SOIL_DEPTH_PLANCKS;
        topCell[p] = topY;
        surface[p] = surf;
        layerDepth[p] = depth;
        if (topY < minTop) minTop = topY;
        if (topY > maxTop) maxTop = topY;
        const stoneEnd = topY - 1 - depth;
        if (stoneEnd < minStoneEnd) minStoneEnd = stoneEnd;
      }
    }
    const summary = {topCell, surface, layerDepth, minTop, maxTop, minStoneEnd};
    this._regionSummaryCache.set(key, summary);
    while (this._regionSummaryCache.size > this._regionSummaryCacheLimit)
      this._regionSummaryCache.delete(this._regionSummaryCache.keys().next().value);
    return summary;
  }

  /**
   * Generate one cubic exact region of terrain occupancy. Returns a frozen
   * region record with disjoint Mixels clipped to the region bounds. With
   * `{water: true}` (or generator includeWater) the sea is real water
   * occupancy above terrain and below the sea datum.
   */
  generateRegion(tx, ty, tz, {water = this.includeWater} = {}) {
    if (!Number.isInteger(tx) || !Number.isInteger(ty) || !Number.isInteger(tz))
      failType('Region coordinates must be integers');
    const S = this.regionSize;
    const x0 = tx * S, y0 = ty * S, z0 = tz * S;
    const y1 = y0 + S;
    const bounds = exactBounds(x0, y0, z0, S, S, S);
    const floorY = WORLD.WORLD_FLOOR_PLANCKS;
    const seaY = WORLD.SEA_LEVEL_PLANCKS;
    const summary = this._regionSummary(tx, tz);
    if (y0 >= summary.maxTop && (!water || y0 >= seaY)) {
      return Object.freeze({
        kind: 'terrain-region',
        key: `${tx},${ty},${tz}`,
        seed: this.seed,
        level: this.regionLevel,
        tx, ty, tz,
        size: S,
        origin: Object.freeze({x: x0, y: y0, z: z0}),
        bounds,
        mixels: Object.freeze([]),
        mixelCount: 0,
        volumePL: 0n,
        water,
        seaLevelPlancks: seaY,
        floorPlancks: floorY
      });
    }
    if (y0 >= floorY && y1 <= summary.minStoneEnd) {
      const mixel = new Mixel(x0, y0, z0, S, S, S, MATERIAL_STONE, null);
      return Object.freeze({
        kind: 'terrain-region',
        key: `${tx},${ty},${tz}`,
        seed: this.seed,
        level: this.regionLevel,
        tx, ty, tz,
        size: S,
        origin: Object.freeze({x: x0, y: y0, z: z0}),
        bounds,
        mixels: Object.freeze([mixel]),
        mixelCount: 1,
        volumePL: mixel.volumePL,
        water,
        seaLevelPlancks: seaY,
        floorPlancks: floorY
      });
    }
    const labels = new Uint8Array(S * S * S);
    const labelToMaterial = [0];
    const materialToLabel = new Map();
    const labelFor = material => {
      let label = materialToLabel.get(material);
      if (label === undefined) {
        label = labelToMaterial.length;
        labelToMaterial.push(material);
        materialToLabel.set(material, label);
      }
      return label;
    };
    const indexOf = (lx, ly, lz) => lx + S * (lz + S * ly);
    const fillSegment = (lx, lz, fromY, toY, material) => {
      const a = Math.max(fromY, y0);
      const b = Math.min(toY, y0 + S);
      if (a >= b) return;
      const label = labelFor(material);
      for (let wy = a; wy < b; wy++) {
        labels[indexOf(lx, wy - y0, lz)] = label;
      }
    };

    const tops = summary.topCell;
    const surfaces = summary.surface;
    const depths = summary.layerDepth;
    let anySolid = false;
    let solidCount = 0;
    for (let lz = 0; lz < S; lz++) {
      for (let lx = 0; lx < S; lx++) {
        const p = lx + lz * S;
        const topY = tops[p];
        if (topY <= floorY) continue;
        const lo = Math.max(floorY, y0);
        const hi = Math.min(topY, y1);
        if (lo >= hi) continue;
        anySolid = true;
        solidCount += hi - lo;
        const surfaceStart = topY - 1;
        const layerStart = surfaceStart - depths[p];
        fillSegment(lx, lz, surfaceStart, surfaceStart + 1, surfaces[p]);
        fillSegment(lx, lz, layerStart, surfaceStart,
          surfaces[p] === MATERIAL_ROCK ? MATERIAL_ROCK : MATERIAL_SOIL);
        fillSegment(lx, lz, floorY, layerStart, MATERIAL_STONE);
        if (water && topY < seaY) {
          const wa = Math.max(topY, y0);
          const wb = Math.min(seaY, y1);
          if (wa < wb) {
            anySolid = true;
            solidCount += wb - wa;
            fillSegment(lx, lz, wa, wb, MATERIAL_WATER);
          }
        }
      }
    }
    const mixels = [];
    if (anySolid) {
      if (solidCount === S * S * S && labelToMaterial.length === 2) {
        mixels.push(new Mixel(x0, y0, z0, S, S, S, labelToMaterial[1], null));
      } else {
        // Greedy contraction from the lowest unfilled cell: grow X, then Z,
        // then Y. Deterministic and lossless; every cell is filled once.
        for (let ly = 0; ly < S; ly++) {
          for (let lz = 0; lz < S; lz++) {
            for (let lx = 0; lx < S; lx++) {
              const start = indexOf(lx, ly, lz);
              const label = labels[start];
              if (!label) continue;
              let w = 1;
              while (lx + w < S && labels[start + w] === label) w++;
              let l = 1;
              growZ: while (lz + l < S) {
                const row = indexOf(lx, ly, lz + l);
                for (let dx = 0; dx < w; dx++)
                  if (labels[row + dx] !== label) break growZ;
                l++;
              }
              let h = 1;
              growY: while (ly + h < S) {
                for (let dz = 0; dz < l; dz++) {
                  const row = indexOf(lx, ly + h, lz + dz);
                  for (let dx = 0; dx < w; dx++)
                    if (labels[row + dx] !== label) break growY;
                }
                h++;
              }
              for (let dy = 0; dy < h; dy++) {
                for (let dz = 0; dz < l; dz++) {
                  const row = indexOf(lx, ly + dy, lz + dz);
                  for (let dx = 0; dx < w; dx++) labels[row + dx] = 0;
                }
              }
              mixels.push(new Mixel(x0 + lx, y0 + ly, z0 + lz,
                w, h, l, labelToMaterial[label], null));
            }
          }
        }
      }
    }
    let volumePL = 0n;
    for (const mixel of mixels) volumePL += mixel.volumePL;
    return Object.freeze({
      kind: 'terrain-region',
      key: `${tx},${ty},${tz}`,
      seed: this.seed,
      level: this.regionLevel,
      tx, ty, tz,
      size: S,
      origin: Object.freeze({x: x0, y: y0, z: z0}),
      bounds,
      mixels: Object.freeze(mixels),
      mixelCount: mixels.length,
      volumePL,
      water,
      seaLevelPlancks: seaY,
      floorPlancks: floorY
    });
  }

  /**
   * Vertical chunk range that contains the surface (and water column) of one
   * horizontal LOD chunk at `cellLevel`. Used by the presentation cache to
   * request only nonempty vertical chunks.
   * @returns {{firstCy: number, lastCy: number, minTopCell: number, maxTopCell: number}}
   */
  lodChunkColumnRange(cellLevel, cx, cz) {
    if (!Number.isInteger(cellLevel) || cellLevel < 0 || cellLevel > GENERATION.LOD_ROOT_CELL_LEVEL)
      failRange('LOD cell level is out of range');
    if (!Number.isInteger(cx) || !Number.isInteger(cz))
      failType('LOD column coordinates must be integers');
    const cp = 2 ** cellLevel;
    const edge = cp * CHUNK_CELLS;
    const x0 = cx * edge, z0 = cz * edge;
    const samples = GENERATION.LOD_SURFACE_SAMPLES;
    const metres = edge * SPATIAL.PLANCK_METRES;
    let minTop = Infinity, maxTop = -Infinity;
    let maxLiquid = -Infinity;
    const seaCell = this.includeWater ? Math.round(WORLD.SEA_LEVEL_PLANCKS / cp) : -Infinity;
    for (let sz = 0; sz < samples; sz++) {
      for (let sx = 0; sx < samples; sx++) {
        const px = x0 + ((sx + 0.5) / samples) * edge;
        const pz = z0 + ((sz + 0.5) / samples) * edge;
        const height = this.heightMetres(px * SPATIAL.PLANCK_METRES, pz * SPATIAL.PLANCK_METRES);
        const topY = WORLD.WORLD_FLOOR_PLANCKS + Math.max(0, Math.floor(
          (height - WORLD.WORLD_FLOOR_METRES) / SPATIAL.PLANCK_METRES + 0.5));
        const cell = Math.round(topY / cp);
        if (cell < minTop) minTop = cell;
        if (cell > maxTop) maxTop = cell;
        if (this.includeWater && cell < seaCell && seaCell > maxLiquid) maxLiquid = seaCell;
      }
    }
    const margin = GENERATION.LOD_VERTICAL_MARGIN_CHUNKS;
    const liquidHigh = Number.isFinite(maxLiquid) ? maxLiquid - 1 : null;
    const lowCell = liquidHigh === null ? minTop - 1 : Math.min(minTop - 1, liquidHigh);
    const highCell = liquidHigh === null ? maxTop - 1 : Math.max(maxTop - 1, liquidHigh);
    return Object.freeze({
      firstCy: floorDiv(lowCell, CHUNK_CELLS) - margin,
      lastCy: floorDiv(highCell, CHUNK_CELLS) + margin,
      minTopCell: minTop,
      maxTopCell: maxTop,
      metres
    });
  }

  /**
   * Cached column samples of one horizontal LOD chunk: sampled top cell,
   * surface material and layer cells for every cell column, reused by all
   * vertical chunk variants and by later regenerations of the same column.
   */
  _lodProfile(cellLevel, cx, cz) {
    const key = `${cellLevel}:${cx},${cz}`;
    const cached = this._lodProfileCache.get(key);
    if (cached) {
      this._lodProfileCache.delete(key);
      this._lodProfileCache.set(key, cached);
      return cached;
    }
    const cp = 2 ** cellLevel;
    const N = CHUNK_CELLS;
    const edge = cp * N;
    const x0 = cx * edge, z0 = cz * edge;
    const seaCell = this.includeWater ? Math.round(WORLD.SEA_LEVEL_PLANCKS / cp) : null;
    const topCell = new Int32Array(N * N);
    const surface = new Uint8Array(N * N);
    const layerCells = new Uint16Array(N * N);
    let p = 0;
    let maxOccupiedTop = -Infinity, minStoneEnd = Infinity;
    for (let lz = 0; lz < N; lz++) {
      for (let lx = 0; lx < N; lx++, p++) {
        const x = (x0 + lx * cp + cp / 2) * SPATIAL.PLANCK_METRES;
        const z = (z0 + lz * cp + cp / 2) * SPATIAL.PLANCK_METRES;
        const height = this.heightMetres(x, z);
        const topY = WORLD.WORLD_FLOOR_PLANCKS + Math.max(0, Math.floor(
          (height - WORLD.WORLD_FLOOR_METRES) / SPATIAL.PLANCK_METRES + 0.5));
        const top = Math.round(topY / cp);
        const surf = this.surfaceMaterialAt(x, z, height);
        const layerDepth = surf === MATERIAL_ROCK ?
          GENERATION.ROCK_DEPTH_PLANCKS : GENERATION.SOIL_DEPTH_PLANCKS;
        topCell[p] = top;
        surface[p] = surf;
        const layer = Math.max(1, Math.round(layerDepth / cp));
        layerCells[p] = layer;
        const waterTop = seaCell !== null && seaCell > top ? seaCell : top;
        if (waterTop > maxOccupiedTop) maxOccupiedTop = waterTop;
        const stoneEnd = top - 1 - layer;
        if (stoneEnd < minStoneEnd) minStoneEnd = stoneEnd;
      }
    }
    const profile = {topCell, surface, layerCells, maxOccupiedTop, minStoneEnd};
    this._lodProfileCache.set(key, profile);
    while (this._lodProfileCache.size > this._lodProfileCacheLimit)
      this._lodProfileCache.delete(this._lodProfileCache.keys().next().value);
    return profile;
  }

  /**
   * Generate one cached coarse presentation chunk: 16 cells per axis at
   * `cellLevel` inside the aligned octree cube (cx, cy, cz) of chunk level
   * `cellLevel + log2(16)`. Returns a frozen record with a hierarchical node
   * tree; the record is approximate when cellLevel > 0.
   */
  generateLodChunk(cellLevel, cx, cy, cz) {
    if (!Number.isInteger(cellLevel) || cellLevel < 0 || cellLevel > GENERATION.LOD_ROOT_CELL_LEVEL)
      failRange('LOD cell level is out of range');
    if (!Number.isInteger(cx) || !Number.isInteger(cy) || !Number.isInteger(cz))
      failType('LOD chunk coordinates must be integers');
    const cp = 2 ** cellLevel;
    const N = CHUNK_CELLS;
    const edge = cp * N;
    const chunkLevel = cellLevel + CHUNK_LOG;
    const x0 = cx * edge, y0 = cy * edge, z0 = cz * edge;
    const bounds = exactBounds(x0, y0, z0, edge, edge, edge);
    const floorCell = floorDiv(WORLD.WORLD_FLOOR_PLANCKS, cp);
    const seaCell = this.includeWater ? Math.round(WORLD.SEA_LEVEL_PLANCKS / cp) : null;
    const profile = this._lodProfile(cellLevel, cx, cz);
    const capacity = N * N * N;
    const record = {
      kind: 'lod-chunk',
      key: `${cellLevel}:${cx},${cy},${cz}`,
      cellLevel,
      chunkLevel,
      cx, cy, cz,
      size: edge,
      bounds,
      origin: Object.freeze({x: x0, y: y0, z: z0}),
      node: null,
      approximate: cellLevel > 0,
      occupiedCells: 0,
      cellCapacity: capacity,
      water: this.includeWater
    };
    const cellY0 = cy * N;
    const cellY1 = cellY0 + N;
    if (cellY0 >= profile.maxOccupiedTop || cellY1 <= floorCell)
      return Object.freeze(record);
    if (cellY0 >= floorCell && cellY1 <= profile.minStoneEnd) {
      record.node = {
        level: chunkLevel, cx, cy, cz,
        minX: x0, minY: y0, minZ: z0,
        maxX: x0 + edge, maxY: y0 + edge, maxZ: z0 + edge,
        kind: 'full', material: MATERIAL_STONE,
        occupancyFraction: 1, cellCapacity: capacity, occupiedCells: capacity,
        children: null
      };
      record.occupiedCells = capacity;
      return Object.freeze(record);
    }
    const topCell = profile.topCell;
    const surface = profile.surface;
    const layerCells = profile.layerCells;
    const labels = new Uint8Array(capacity);
    const labelToMaterial = [0];
    const materialToLabel = new Map();
    const labelFor = material => {
      let label = materialToLabel.get(material);
      if (label === undefined) {
        label = labelToMaterial.length;
        labelToMaterial.push(material);
        materialToLabel.set(material, label);
      }
      return label;
    };
    const idx = (lx, ly, lz) => lx + N * (ly + N * lz);
    let any = false;
    for (let lz = 0; lz < N; lz++) {
      for (let lx = 0; lx < N; lx++) {
        const p = lx + lz * N;
        const top = topCell[p];
        const surf = surface[p];
        const layer = layerCells[p];
        const layerMaterial = surf === MATERIAL_ROCK ? MATERIAL_ROCK : MATERIAL_SOIL;
        const waterTop = seaCell !== null && seaCell > top ? seaCell : top;
        for (let ly = 0; ly < N; ly++) {
          const gy = cellY0 + ly;
          let material = MATERIAL_AIR;
          if (gy >= top && gy < waterTop) {
            material = MATERIAL_WATER;
          } else if (gy < top) {
            if (gy >= floorCell) {
              if (gy === top - 1) material = surf;
              else if (gy >= top - 1 - layer) material = layerMaterial;
              else material = MATERIAL_STONE;
            }
          }
          if (material !== MATERIAL_AIR) {
            labels[idx(lx, ly, lz)] = labelFor(material);
            any = true;
          }
        }
      }
    }
    // Mixed chunk nodes store only geometry, occupancy and children. Their
    // average colour and material mix are derived lazily by consumers when a
    // node is actually presented as a proxy.
    const buildNode = (level, ncx, ncy, ncz, lx0, ly0, lz0, size) => {
      const cellCapacity = size * size * size;
      if (size === 2) {
        const nEdge = 2 ** level;
        const minX = ncx * nEdge, minY = ncy * nEdge, minZ = ncz * nEdge;
        const childEdge = 2 ** (level - 1);
        const children = new Array(8).fill(null);
        let occupied = 0, firstLabel = 0, uniform = true;
        for (let i = 0; i < 8; i++) {
          const dx = i & 1, dy = (i >> 1) & 1, dz = (i >> 2) & 1;
          const label = labels[(lx0 + dx) + N * ((ly0 + dy) + N * (lz0 + dz))];
          if (!label) continue;
          occupied++;
          if (firstLabel === 0) firstLabel = label;
          else if (label !== firstLabel) uniform = false;
          children[i] = {
            level: level - 1,
            cx: ncx * 2 + dx, cy: ncy * 2 + dy, cz: ncz * 2 + dz,
            minX: minX + dx * childEdge, minY: minY + dy * childEdge, minZ: minZ + dz * childEdge,
            maxX: minX + (dx + 1) * childEdge,
            maxY: minY + (dy + 1) * childEdge,
            maxZ: minZ + (dz + 1) * childEdge,
            kind: 'full', material: labelToMaterial[label],
            occupancyFraction: 1, cellCapacity: 1, occupiedCells: 1,
            children: null
          };
        }
        if (!occupied) return null;
        if (uniform && occupied === 8) {
          return {
            level, cx: ncx, cy: ncy, cz: ncz,
            minX, minY, minZ, maxX: minX + nEdge, maxY: minY + nEdge, maxZ: minZ + nEdge,
            kind: 'full', material: labelToMaterial[firstLabel],
            occupancyFraction: 1, cellCapacity: 8, occupiedCells: 8,
            children: null
          };
        }
        return {
          level, cx: ncx, cy: ncy, cz: ncz,
          minX, minY, minZ, maxX: minX + nEdge, maxY: minY + nEdge, maxZ: minZ + nEdge,
          kind: 'mixed', material: null,
          occupancyFraction: occupied / 8, cellCapacity: 8, occupiedCells: occupied,
          children
        };
      }
      if (size === 1) {
        const label = labels[lx0 + N * (ly0 + N * lz0)];
        if (!label) return null;
        const material = labelToMaterial[label];
        const nEdge = 2 ** level;
        const minX = ncx * nEdge, minY = ncy * nEdge, minZ = ncz * nEdge;
        return {
          level, cx: ncx, cy: ncy, cz: ncz,
          minX, minY, minZ, maxX: minX + nEdge, maxY: minY + nEdge, maxZ: minZ + nEdge,
          kind: 'full', material,
          occupancyFraction: 1, cellCapacity, occupiedCells: 1,
          children: null
        };
      }
      const half = size / 2;
      let children = null;
      let occupied = 0;
      let uniformLabel = -1;
      let uniform = true;
      for (let i = 0; i < 8; i++) {
        const dx = i & 1, dy = (i >> 1) & 1, dz = (i >> 2) & 1;
        const child = buildNode(level - 1, ncx * 2 + dx, ncy * 2 + dy, ncz * 2 + dz,
          lx0 + dx * half, ly0 + dy * half, lz0 + dz * half, half);
        if (!child) continue;
        if (!children) children = new Array(8).fill(null);
        children[i] = child;
        occupied += child.occupiedCells;
        if (child.kind !== 'full') uniform = false;
        else if (uniformLabel === -1) uniformLabel = child.material;
        else if (uniformLabel !== child.material) uniform = false;
      }
      if (!children) return null;
      const nEdge = 2 ** level;
      const minX = ncx * nEdge, minY = ncy * nEdge, minZ = ncz * nEdge;
      if (uniform && occupied === cellCapacity) {
        return {
          level, cx: ncx, cy: ncy, cz: ncz,
          minX, minY, minZ, maxX: minX + nEdge, maxY: minY + nEdge, maxZ: minZ + nEdge,
          kind: 'full', material: uniformLabel,
          occupancyFraction: 1, cellCapacity, occupiedCells: cellCapacity,
          children: null
        };
      }
      return {
        level, cx: ncx, cy: ncy, cz: ncz,
        minX, minY, minZ, maxX: minX + nEdge, maxY: minY + nEdge, maxZ: minZ + nEdge,
        kind: 'mixed', material: null,
        occupancyFraction: occupied / cellCapacity,
        cellCapacity, occupiedCells: occupied,
        children
      };
    };
    const node = any
      ? buildNode(chunkLevel, cx, cy, cz, 0, 0, 0, N)
      : null;
    return Object.freeze({
      kind: 'lod-chunk',
      key: `${cellLevel}:${cx},${cy},${cz}`,
      cellLevel,
      chunkLevel,
      cx, cy, cz,
      size: edge,
      bounds,
      origin: Object.freeze({x: x0, y: y0, z: z0}),
      node,
      approximate: cellLevel > 0,
      occupiedCells: node ? node.occupiedCells : 0,
      cellCapacity: N * N * N,
      water: this.includeWater
    });
  }
}
