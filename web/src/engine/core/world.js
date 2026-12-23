/**
 * World — the one shared volumetric world state.
 *
 * A World owns:
 *
 *   materials   one MaterialRegistry shared by view, solidity and collision
 *   partition   one fixed-location octree Partition of full Mixel records
 *   terrain     the loaded full-resolution 10 m terrain chunks (column heights
 *               and their greedy Mixel records) that live in the same World
 *
 * Rendering, physical solidity and material collision all query this same
 * object. There is no second terrain copy, no water copy and no collider copy.
 * Queries never build a mesh or a surface; a Planck is either full or empty.
 * Terrain Mixels and water Mixels are both stored as full Mixel records in
 * `world.mixels`; the shared octree partition holds every non-terrain Mixel
 * (water), and terrain chunks answer the same occupancy, column and ray
 * queries from the same object.
 *
 * World is the shared core of the live passive sandbox path. The legacy
 * sandbox (engine/space/, engine/render/) stays in place until the new path
 * has full parity and is retired.
 */
import {Partition} from './octree.js';
import {createMaterialRegistry} from './material.js';
import {LIMIT, PERIOD, CHUNK, wrap} from './planck.js';

/** Resolve one stored occupant record through the shared material registry. */
function resolveMaterial(materials, occupant) {
  if (occupant == null) return null;
  if (typeof occupant === 'string') return materials.get(occupant);
  if (typeof occupant.id === 'string') {
    const registered = materials.get(occupant.id);
    if (registered) return registered;
  }
  return occupant;
}

/** True when a Mixel contains the world Planck (x, y, z), X/Z wrapped. */
function holdsPlanck(mixel, qx, y, qz) {
  let dx = qx - mixel.x;
  if (dx < 0 || dx >= PERIOD) { dx %= PERIOD; if (dx < 0) dx += PERIOD; }
  if (dx >= mixel.w) return false;
  let dz = qz - mixel.z;
  if (dz < 0 || dz >= PERIOD) { dz %= PERIOD; if (dz < 0) dz += PERIOD; }
  return dz < mixel.l && y >= mixel.y && y < mixel.maxY;
}

export class World {
  /**
   * @param {object} [options]
   * @param {object} [options.materials] shared material registry (get/has)
   * @param {object} [options.partition] fixed octree partition
   */
  constructor({materials = createMaterialRegistry(), partition = new Partition()} = {}) {
    if (!materials || typeof materials.get !== 'function' || typeof materials.has !== 'function')
      throw new TypeError('World materials must be a MaterialRegistry');
    if (!partition || typeof partition.occupiedAt !== 'function')
      throw new TypeError('World partition must be an octree Partition');
    this.materials = materials;
    this.partition = partition;
    /** Loaded full-resolution terrain chunks keyed by chunkId. */
    this.terrain = new Map();
    /** Loaded full-resolution water chunks keyed by chunkId. */
    this.waterChunks = new Map();
    /** Every stored full Mixel record: terrain chunks, water chunks, partition Mixels. */
    this.allMixels = new Set();
    // Reused predicate: canonical materials answer from their own `solid`
    // flag, so column queries do not allocate a closure or hit the registry
    // for every Mixel they scan.
    this.isSolidOccupant = occupant => {
      if (occupant == null) return true;
      if (typeof occupant === 'string') return this.materials.get(occupant)?.solid !== false;
      if (typeof occupant.solid === 'boolean') return occupant.solid;
      if (typeof occupant.id === 'string') {
        const material = this.materials.get(occupant.id);
        if (material) return material.solid;
      }
      return true;
    };
  }

  /** Number of fixed octree roots currently present in the partition hash. */
  get chunkCount() { return this.partition.chunkCount; }

  /** Number of loaded 10 m terrain chunks. */
  get terrainChunkCount() { return this.terrain.size; }

  /** Number of stored full Mixel records, including hidden ones. */
  get mixelCount() { return this.allMixels.size; }

  /** Set of every stored full Mixel record. Read-only in practice. */
  get mixels() { return this.allMixels; }

  /** Fixed octree root entry (root octree and overlapping Mixels), or null. */
  chunk(cx, cy, cz) { return this.partition.chunk(cx, cy, cz); }

  /** Octree root entry covering a world Planck, or null. */
  entryAt(x, y, z) { return this.partition.entryAt(x, y, z); }

  /** Loaded terrain chunk covering a horizontal Planck address, or null. */
  terrainAt(x, z) {
    const wx = wrap(x, PERIOD), wz = wrap(z, PERIOD);
    const cx = Math.floor(wx / CHUNK), cz = Math.floor(wz / CHUNK);
    const record = this.terrain.get(wrap(cx, PERIOD / CHUNK) + (PERIOD / CHUNK) * wrap(cz, PERIOD / CHUNK));
    return record ?? null;
  }

  /** Terrain height (top solid Planck Y) at a column, or -LIMIT when unloaded. */
  terrainHeight(x, z) {
    const wx = wrap(x, PERIOD), wz = wrap(z, PERIOD);
    const cx = Math.floor(wx / CHUNK), cz = Math.floor(wz / CHUNK);
    const record = this.terrain.get(wrap(cx, PERIOD / CHUNK) + (PERIOD / CHUNK) * wrap(cz, PERIOD / CHUNK));
    if (!record) return -LIMIT;
    const lx = wx - cx * CHUNK, lz = wz - cz * CHUNK;
    return record.heights[lx + CHUNK * lz];
  }

  /** Loaded water chunk covering a horizontal Planck address, or null. */
  waterAt(x, z) {
    const wx = wrap(x, PERIOD), wz = wrap(z, PERIOD);
    const cx = Math.floor(wx / CHUNK), cz = Math.floor(wz / CHUNK);
    return this.waterChunks.get(wrap(cx, PERIOD / CHUNK) + (PERIOD / CHUNK) * wrap(cz, PERIOD / CHUNK)) ?? null;
  }

  /** True when a loaded water chunk holds water at this Planck. */
  waterOccupiedAt(x, y, z) {
    if (y < -LIMIT || y >= LIMIT) return false;
    const wx = wrap(x, PERIOD), wz = wrap(z, PERIOD);
    const cx = Math.floor(wx / CHUNK), cz = Math.floor(wz / CHUNK);
    const record = this.waterChunks.get(wrap(cx, PERIOD / CHUNK) + (PERIOD / CHUNK) * wrap(cz, PERIOD / CHUNK));
    if (!record) return false;
    const col = (wx - cx * CHUNK) + CHUNK * (wz - cz * CHUNK);
    return y >= record.floors[col] && y < record.tops[col];
  }

  /** True when a loaded terrain chunk holds solid earth at this Planck. */
  terrainOccupiedAt(x, y, z) {
    const wx = wrap(x, PERIOD), wz = wrap(z, PERIOD);
    const cx = Math.floor(wx / CHUNK), cz = Math.floor(wz / CHUNK);
    const record = this.terrain.get(wrap(cx, PERIOD / CHUNK) + (PERIOD / CHUNK) * wrap(cz, PERIOD / CHUNK));
    if (!record) return false;
    const lx = wx - cx * CHUNK, lz = wz - cz * CHUNK;
    return y < record.heights[lx + CHUNK * lz];
  }

  /** Terrain Mixel that owns an occupied terrain Planck, or null. */
  terrainMixelAt(x, y, z) {
    const record = this.terrainAt(x, z);
    if (!record) return null;
    const wx = wrap(x, PERIOD), wz = wrap(z, PERIOD);
    if (y >= record.heights[(wx - Math.floor(wx / CHUNK) * CHUNK) + CHUNK * (wz - Math.floor(wz / CHUNK) * CHUNK)]) return null;
    for (const mixel of record.mixels)
      if (holdsPlanck(mixel, wx, y, wz)) return mixel;
    return null;
  }

  /** Physical solidity query: true when the Planck holds matter. */
  occupiedAt(x, y, z) {
    if (y >= -LIMIT && y < LIMIT) {
      if (this.terrain.size && this.terrainOccupiedAt(x, y, z)) return true;
      if (this.waterChunks.size && this.waterOccupiedAt(x, y, z)) return true;
    }
    return this.partition.occupiedAt(x, y, z);
  }

  /**
   * Highest occupied Planck Y in a horizontal column at or below `fromY`
   * (default top of the world), or null when the column is empty. Reads the
   * loaded terrain chunk and the fixed octree partition of the same World.
   */
  topOccupiedAt(x, z, fromY = LIMIT - 1) {
    if (!Number.isFinite(fromY)) throw new TypeError('topOccupiedAt fromY must be a finite number');
    const ceil = Math.min(LIMIT - 1, Math.floor(fromY));
    if (ceil < -LIMIT) return null;
    let top = this.partition.topOccupiedAt(x, z, fromY);
    if (this.terrain.size || this.waterChunks.size) {
      const wx = wrap(x, PERIOD), wz = wrap(z, PERIOD);
      const cx = Math.floor(wx / CHUNK), cz = Math.floor(wz / CHUNK);
      const key = wrap(cx, PERIOD / CHUNK) + (PERIOD / CHUNK) * wrap(cz, PERIOD / CHUNK);
      const col = (wx - cx * CHUNK) + CHUNK * (wz - cz * CHUNK);
      const record = this.terrain.get(key);
      if (record) {
        const h = record.heights[col];
        if (h > -LIMIT) {
          const terrainTop = Math.min(ceil, h - 1);
          if (terrainTop >= -LIMIT && (top === null || terrainTop > top)) top = terrainTop;
        }
      }
      const water = this.waterChunks.get(key);
      if (water) {
        const wetTop = water.tops[col] - 1;
        if (wetTop >= water.floors[col]) {
          const waterTop = Math.min(ceil, wetTop);
          if (waterTop >= -LIMIT && (top === null || waterTop > top)) top = waterTop;
        }
      }
    }
    return top;
  }

  /**
   * Highest solid Planck Y in a horizontal column at or below `fromY`, or
   * null. Loaded terrain is solid earth; the partition query skips non-solid
   * matter such as water through the shared MaterialRegistry.
   */
  topSolidAt(x, z, fromY = LIMIT - 1) {
    if (!Number.isFinite(fromY)) throw new TypeError('topSolidAt fromY must be a finite number');
    const ceil = Math.min(LIMIT - 1, Math.floor(fromY));
    if (ceil < -LIMIT) return null;
    let top = this.partition.topSolidAt(x, z, fromY, this.isSolidOccupant);
    if (this.terrain.size) {
      const wx = wrap(x, PERIOD), wz = wrap(z, PERIOD);
      const cx = Math.floor(wx / CHUNK), cz = Math.floor(wz / CHUNK);
      const record = this.terrain.get(wrap(cx, PERIOD / CHUNK) + (PERIOD / CHUNK) * wrap(cz, PERIOD / CHUNK));
      if (record) {
        const h = record.heights[(wx - cx * CHUNK) + CHUNK * (wz - cz * CHUNK)];
        if (h > -LIMIT) {
          const terrainTop = Math.min(ceil, h - 1);
          if (terrainTop >= -LIMIT && (top === null || terrainTop > top)) top = terrainTop;
        }
      }
    }
    return top;
  }

  /**
   * Trace one straight ray in Planck space through loaded terrain and the
   * shared partition. The first occupied Planck answers with its owning Mixel
   * and resolved material; null when the ray meets nothing before `reach`.
   */
  raycast(origin, direction, options = {}) {
    const partHit = this.partition.raycast(origin, direction, options);
    let best = partHit;
    if (this.terrain.size) {
      const terrainHit = this.raycastTerrain(origin, direction, options);
      if (terrainHit && (!best || terrainHit.distance < best.distance)) best = terrainHit;
    }
    if (!best) return null;
    return {
      x: best.x, y: best.y, z: best.z, distance: best.distance,
      mixel: best.mixel, material: resolveMaterial(this.materials, best.occupant)
    };
  }

  /** First solid terrain Planck along a ray, by a Planck-cell DDA. */
  raycastTerrain(origin, direction, {start = 0, reach = Infinity} = {}) {
    if (!origin || ![origin.x, origin.y, origin.z].every(Number.isFinite) ||
        !direction || ![direction.x, direction.y, direction.z].every(Number.isFinite))
      return null;
    const length = Math.hypot(direction.x, direction.y, direction.z);
    if (!(length > 0)) return null;
    const dx = direction.x / length, dy = direction.y / length, dz = direction.z / length;
    const ox = origin.x, oy = origin.y, oz = origin.z;
    let tStart = Math.max(0, start), tEnd = reach;
    if (dy !== 0) {
      let y0 = (-LIMIT - oy) / dy, y1 = (LIMIT - oy) / dy;
      if (y0 > y1) { const swap = y0; y0 = y1; y1 = swap; }
      if (y0 > tStart) tStart = y0;
      if (y1 < tEnd) tEnd = y1;
    } else if (oy < -LIMIT || oy >= LIMIT) return null;
    if (!(tStart < tEnd)) return null;
    let t = tStart;
    let ix = Math.floor(ox + dx * t), iy = Math.floor(oy + dy * t), iz = Math.floor(oz + dz * t);
    const sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz);
    const tdx = dx ? Math.abs(1 / dx) : Infinity;
    const tdy = dy ? Math.abs(1 / dy) : Infinity;
    const tdz = dz ? Math.abs(1 / dz) : Infinity;
    let tmx = dx > 0 ? (ix + 1 - ox) / dx : dx < 0 ? (ix - ox) / dx : Infinity;
    let tmy = dy > 0 ? (iy + 1 - oy) / dy : dy < 0 ? (iy - oy) / dy : Infinity;
    let tmz = dz > 0 ? (iz + 1 - oz) / dz : dz < 0 ? (iz - oz) / dz : Infinity;
    if (tmy < t) tmy = t;
    while (t < tEnd) {
      if (iy >= -LIMIT && iy < LIMIT) {
        const wx = wrap(ix, PERIOD), wz = wrap(iz, PERIOD);
        const cx = Math.floor(wx / CHUNK), cz = Math.floor(wz / CHUNK);
        const record = this.terrain.get(wrap(cx, PERIOD / CHUNK) + (PERIOD / CHUNK) * wrap(cz, PERIOD / CHUNK));
        if (record) {
          const col = (wx - cx * CHUNK) + CHUNK * (wz - cz * CHUNK);
          if (iy < record.heights[col]) {
            const mixel = this.terrainMixelAt(wx, iy, wz);
            return {x: wx, y: iy, z: wz, distance: t, mixel, occupant: mixel?.occupant ?? null};
          }
          // Skip straight to the top of this terrain chunk along the ray:
          // above the highest column the rest of the chunk is air.
          const top = record.high;
          if (dy < 0 && iy >= top && tmy >= top) {
            // Fast-forward to y = top - 1 is unsafe for slanted rays; keep DDA.
          }
        }
      }
      const next = Math.min(tmx, tmy, tmz);
      if (!(next < tEnd)) break;
      t = next;
      if (tmx === next) { ix += sx; tmx += tdx; }
      if (tmy === next) { iy += sy; tmy += tdy; }
      if (tmz === next) { iz += sz; tmz += tdz; }
    }
    return null;
  }

  /** Mixel record that owns this occupied Planck, or null. */
  mixelAt(x, y, z) {
    if (this.terrain.size && y >= -LIMIT && y < LIMIT) {
      const terrain = this.terrainMixelAt(x, y, z);
      if (terrain) return terrain;
    }
    if (this.waterChunks.size && this.waterOccupiedAt(x, y, z)) {
      const wx = wrap(x, PERIOD), wz = wrap(z, PERIOD);
      const record = this.waterAt(wx, wz);
      for (const mixel of record.mixels) {
        if (y < mixel.y || y >= mixel.maxY) continue;
        if (holdsPlanck(mixel, wx, y, wz)) return mixel;
      }
    }
    return this.partition.mixelAt(x, y, z);
  }

  /** Occupant stored on the owning Mixel, or null for empty space. */
  occupantAt(x, y, z) { return this.mixelAt(x, y, z)?.occupant ?? null; }

  /**
   * Resolve the material of an occupied Planck through the shared registry.
   */
  materialAt(x, y, z) {
    return resolveMaterial(this.materials, this.occupantAt(x, y, z));
  }

  /** A Planck address bound to this world's partition. */
  planck(x, y, z) { return this.partition.planck(x, y, z); }

  /**
   * Store one loaded full-resolution terrain chunk (heights and greedy
   * Mixels) in the World. The chunk key must not already be loaded.
   */
  installTerrain(record) {
    if (!record || !Number.isInteger(record.key) || !record.heights || !Array.isArray(record.mixels))
      throw new TypeError('installTerrain expects a built terrain chunk record');
    if (this.terrain.has(record.key))
      throw new Error(`Terrain chunk already loaded: ${record.key}`);
    this.terrain.set(record.key, record);
    for (const mixel of record.mixels) this.allMixels.add(mixel);
    return this;
  }

  /** Remove a loaded terrain chunk and its greedy Mixels from the World. */
  removeTerrain(keyOrRecord) {
    const key = typeof keyOrRecord === 'number' ? keyOrRecord : keyOrRecord?.key;
    const record = this.terrain.get(key);
    if (!record) return false;
    for (const mixel of record.mixels) this.allMixels.delete(mixel);
    this.terrain.delete(key);
    return true;
  }

  /** Store one loaded water chunk (floor/top columns and greedy Mixels). */
  installWaterChunk(record) {
    if (!record || !Number.isInteger(record.key) || !record.floors || !record.tops || !Array.isArray(record.mixels))
      throw new TypeError('installWaterChunk expects a published water chunk record');
    if (this.waterChunks.has(record.key))
      throw new Error(`Water chunk already loaded: ${record.key}`);
    this.waterChunks.set(record.key, record);
    for (const mixel of record.mixels) this.allMixels.add(mixel);
    return this;
  }

  /** Remove one loaded water chunk and its Mixels from the World. */
  removeWaterChunk(keyOrRecord) {
    const key = typeof keyOrRecord === 'number' ? keyOrRecord : keyOrRecord?.key;
    const record = this.waterChunks.get(key);
    if (!record) return false;
    for (const mixel of record.mixels) this.allMixels.delete(mixel);
    this.waterChunks.delete(key);
    return true;
  }

  /** Replace one water chunk's existing Mixel list (layer swap on waves). */
  replaceWaterMixels(record, oldMixels, newMixels) {
    for (const mixel of oldMixels) this.allMixels.delete(mixel);
    for (const mixel of newMixels) this.allMixels.add(mixel);
    void record;
  }

  /** Store one full Mixel record in the shared octree partition. */
  addMixel(mixel) {
    this.partition.addMixel(mixel);
    this.allMixels.add(mixel);
    return this;
  }

  /** Store several full Mixel records in order. */
  addMixels(mixels) {
    for (const mixel of mixels) this.addMixel(mixel);
    return this;
  }

  /**
   * Install prebuilt fixed octree root cubes and full Mixels in bulk.
   */
  install({chunks = [], mixels = []} = {}) {
    this.partition.install({chunks, mixels});
    for (const mixel of mixels) this.allMixels.add(mixel);
    return this;
  }

  /**
   * Remove stored partition Mixels and rebuild each fixed octree root they
   * touched from the Mixels that remain.
   */
  removeMixels(mixels) {
    this.partition.removeMixels(mixels);
    for (const mixel of mixels) this.allMixels.delete(mixel);
    return this;
  }

  /** Remove one stored partition Mixel record. */
  removeMixel(mixel) {
    return this.removeMixels([mixel]);
  }

  /** Remove every terrain chunk, water chunk, octree root and Mixel record. */
  clear() {
    this.terrain.clear();
    this.waterChunks.clear();
    this.allMixels.clear();
    this.partition.clear();
    return this;
  }
}
