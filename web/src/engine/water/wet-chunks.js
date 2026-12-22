/**
 * WetChunkPublisher — publishes one LOD terrain chunk's wet Plancks into the
 * shared World as full Mixels.
 *
 * Water columns use the chunk's LOD cell edge: a chunk at LOD l has 64 x 64
 * water columns of `cell = LODS[l]` Plancks, aligned with its terrain cells.
 * Each column has the terrain floor (from the chunk's cached heights) and the
 * water surface from the shared `WaterVolume` (flat sea level plus quantized
 * column waves). A column is wet over the whole cells of `[floor, surface)`
 * that fit inside it: cell k is full wet when `k * cell >= floor` and
 * `(k + 1) * cell <= surface`. Wet cells pack into greedy full Mixels in the
 * same fixed octree as terrain, at the chunk's LOD level, with the shared
 * water material. Water never overlaps solid terrain.
 *
 * `publish(chunk)` adds the chunk's water Mixels and marks the chunk and its
 * four horizontal neighbours in `volume.dirty`; `remove(chunk)` removes them
 * again. `refresh(chunkOrId)` follows wave changes without rescanning the
 * terrain: it compares cached tops, repacks only touched vertical layers and
 * swaps those layer Mixels in the shared World. `volume.dirty` holds
 * lodChunkId values, the same keys the view uses for its chunk batches.
 */
import {CHUNK, LIMIT, lodChunkId} from '../core/planck.js';
import {Mixel} from '../core/mixel.js';
import {packColumnCodes} from '../core/packer.js';

const SPAN = 65; // cell starts in [0, 64), ends in (start, 64]

/** Cell-quantized wet range [lo, hi) in Plancks for one water column. */
export function wetCellRange(floor, surface, cell) {
  if (floor === -LIMIT) return null;
  const lo = Math.ceil(floor / cell) * cell;
  const hi = Math.floor(surface / cell) * cell;
  return hi > lo ? {lo, hi} : null;
}

export class WetChunkPublisher {
  /**
   * @param {object} options
   * @param {object} options.world World that owns the shared partition
   * @param {object} options.volume WaterVolume with floor/surface/dirty
   * @param {string} [options.materialId='water'] registry id for water
   */
  constructor({world, volume, materialId = 'water'} = {}) {
    if (!world || typeof world.addMixels !== 'function' || typeof world.removeMixels !== 'function')
      throw new TypeError('WetChunkPublisher needs a World');
    if (!volume || typeof volume.surface !== 'function' || !(volume.dirty instanceof Set))
      throw new TypeError('WetChunkPublisher needs a WaterVolume');
    const material = world.materials?.get?.(materialId);
    if (!material) throw new Error(`Water material is not registered: ${materialId}`);
    this.world = world;
    this.volume = volume;
    this.material = material;
    /** Published chunk records keyed by lodChunkId: {chunk, floors, tops, ranges, layers, mixels}. */
    this.published = new Map();
    /** Scratch column codes for one layer. */
    this.codes = new Uint16Array(CHUNK * CHUNK);
    /** Scratch range flags for one layer. */
    this.wet = new Uint8Array(CHUNK * CHUNK);
  }

  /** Mark a chunk and its four horizontal neighbours dirty for the views. */
  markChunkDirty(lod, cx, cz) {
    const dirty = this.volume.dirty;
    dirty.add(lodChunkId(lod, cx, cz));
    dirty.add(lodChunkId(lod, cx - 1, cz));
    dirty.add(lodChunkId(lod, cx + 1, cz));
    dirty.add(lodChunkId(lod, cx, cz - 1));
    dirty.add(lodChunkId(lod, cx, cz + 1));
  }

  /** Number of published water Mixels across all chunks. */
  get mixelCount() {
    let n = 0;
    for (const record of this.published.values()) n += record.mixels.length;
    return n;
  }

  /**
   * Pack one vertical chunk layer of water from cached column floors and
   * tops. Returns one Mixel for a uniform full layer, packed cell Mixels for
   * a partial layer, or an empty array when the layer holds no full wet cell.
   */
  layerMixels(record, cy) {
    const {x, z, edge, cell, floors, tops, ranges} = record;
    const base = cy * edge, count = CHUNK * CHUNK, codes = this.codes;
    let full = true;
    for (let col = 0; col < count; col++) {
      const r = wetCellRange(floors[col], tops[col], cell);
      ranges[col] = r;
      if (!r || r.lo > base || r.hi < base + edge) { full = false; }
    }
    if (full) return [new Mixel(x, base, z, edge, edge, edge, this.material)];
    codes.fill(0);
    let any = 0;
    for (let col = 0; col < count; col++) {
      const r = ranges[col];
      if (!r || r.hi <= base || r.lo >= base + edge) continue;
      const lo = Math.max(base, r.lo) - base, hi = Math.min(base + edge, r.hi) - base;
      const loCell = lo / cell, hiCell = hi / cell;
      if (hiCell > loCell) {
        codes[col] = loCell * SPAN + hiCell;
        any++;
      }
    }
    if (!any) return [];
    const cellMixels = packColumnCodes({
      x: 0, y: 0, z: 0, w: CHUNK, l: CHUNK, codes, occupant: this.material
    });
    return cellMixels.map(m => new Mixel(
      x + m.x * cell, base + m.y * cell, z + m.z * cell,
      m.w * cell, m.h * cell, m.l * cell, this.material
    ));
  }

  /**
   * Build the full record for one terrain chunk column: cached floors and
   * water surfaces for every cell column, the packed water Mixels of each
   * non-empty vertical chunk layer, and the flattened Mixel list.
   */
  buildRecord(chunk) {
    if (!chunk || !Number.isInteger(chunk.lod) || !Number.isInteger(chunk.cx) ||
        !Number.isInteger(chunk.cz) || !Number.isInteger(chunk.x) || !Number.isInteger(chunk.z) ||
        !chunk.heights || chunk.heights.length !== CHUNK * CHUNK)
      throw new TypeError('WetChunkPublisher expects a built terrain chunk record');
    const {x, z, edge, cell, lod, heights} = chunk;
    const count = CHUNK * CHUNK, half = cell >> 1;
    const floors = new Int32Array(count);
    const tops = new Int32Array(count);
    const ranges = new Array(count).fill(null);
    let minLo = Infinity, maxHi = -Infinity;
    for (let iz = 0; iz < CHUNK; iz++) for (let ix = 0; ix < CHUNK; ix++) {
      const col = ix + CHUNK * iz, floor = heights[col];
      floors[col] = floor;
      if (floor === -LIMIT) { tops[col] = -LIMIT; continue; }
      const top = this.volume.surface(x + ix * cell + half, z + iz * cell + half, floor);
      tops[col] = top;
      const r = wetCellRange(floor, top, cell);
      if (!r) continue;
      if (r.lo < minLo) minLo = r.lo;
      if (r.hi > maxHi) maxHi = r.hi;
    }
    const layers = new Map(), mixels = [];
    if (maxHi > minLo) {
      const firstCy = Math.floor(Math.max(-LIMIT, minLo) / edge);
      const lastCy = Math.floor((Math.min(LIMIT, maxHi) - 1) / edge);
      for (let cy = firstCy; cy <= lastCy; cy++) {
        const layer = this.layerMixels({
          x, z, edge, cell, floors, tops, ranges
        }, cy);
        if (!layer.length) continue;
        layers.set(cy, layer);
        for (const mixel of layer) mixels.push(mixel);
      }
    }
    return {
      key: chunk.key, lod, cell, edge, cx: chunk.cx, cz: chunk.cz, x, z,
      chunk, floors, tops, ranges, layers, mixels
    };
  }

  /** Build the water Mixels for one terrain chunk without touching the World. */
  buildTile(chunk) { return this.buildRecord(chunk).mixels; }

  /** Publish one terrain chunk's wet Plancks into the World; returns its Mixels. */
  publish(chunk) {
    const id = chunk.key;
    const existing = this.published.get(id);
    if (existing) return existing.mixels;
    const record = this.buildRecord(chunk);
    if (record.mixels.length) this.world.addMixels(record.mixels, record.lod);
    this.published.set(id, record);
    this.markChunkDirty(record.lod, record.cx, record.cz);
    return record.mixels;
  }

  /**
   * Follow local surface changes (column waves) for one published chunk. Only
   * the layers whose wet range changed are repacked and swapped in the World.
   * Returns true when any column top changed.
   */
  refresh(chunkOrId) {
    const id = typeof chunkOrId === 'number' ? chunkOrId : chunkOrId.key;
    const record = this.published.get(id);
    if (!record) return false;
    const {x, z, edge, cell, lod, floors, tops, layers} = record;
    let changed = false, edgeChanged = false;
    const touched = new Set();
    const half = cell >> 1;
    for (let iz = 0; iz < CHUNK; iz++) for (let ix = 0; ix < CHUNK; ix++) {
      const col = ix + CHUNK * iz, floor = floors[col];
      if (floor === -LIMIT) continue;
      const top = this.volume.surface(x + ix * cell + half, z + iz * cell + half, floor);
      const old = tops[col];
      if (top === old) continue;
      tops[col] = top;
      changed = true;
      if (ix === 0 || ix === CHUNK - 1 || iz === 0 || iz === CHUNK - 1) edgeChanged = true;
      const a = wetCellRange(floor, old, cell), b = wetCellRange(floor, top, cell);
      const lo = Math.min(a ? a.lo : Infinity, b ? b.lo : Infinity);
      const hi = Math.max(a ? a.hi : -Infinity, b ? b.hi : -Infinity);
      if (hi > lo) {
        for (let cy = Math.floor(lo / edge); cy <= Math.floor((hi - 1) / edge); cy++) touched.add(cy);
      }
    }
    if (!changed) return false;
    const oldMixels = [], newLayers = [];
    for (const cy of touched) {
      const oldLayer = layers.get(cy);
      if (oldLayer) oldMixels.push(...oldLayer);
      const layer = this.layerMixels(record, cy);
      newLayers.push([cy, layer]);
    }
    if (oldMixels.length) this.world.removeMixels(oldMixels);
    for (const [cy, layer] of newLayers) {
      if (layer.length) {
        layers.set(cy, layer);
        this.world.addMixels(layer, lod);
      } else {
        layers.delete(cy);
      }
    }
    const mixels = record.mixels;
    mixels.length = 0;
    for (const cy of [...layers.keys()].sort((a, b) => a - b))
      for (const mixel of layers.get(cy)) mixels.push(mixel);
    const dirty = this.volume.dirty;
    dirty.add(lodChunkId(lod, record.cx, record.cz));
    if (edgeChanged) {
      dirty.add(lodChunkId(lod, record.cx - 1, record.cz));
      dirty.add(lodChunkId(lod, record.cx + 1, record.cz));
      dirty.add(lodChunkId(lod, record.cx, record.cz - 1));
      dirty.add(lodChunkId(lod, record.cx, record.cz + 1));
    }
    return true;
  }

  /** Remove one published chunk's water Mixels from the World. */
  remove(chunkOrId) {
    const id = typeof chunkOrId === 'number' ? chunkOrId : chunkOrId.key;
    const record = this.published.get(id);
    if (!record) return false;
    if (record.mixels.length) this.world.removeMixels(record.mixels);
    this.published.delete(id);
    this.markChunkDirty(record.lod, record.cx, record.cz);
    return true;
  }

  /** Remove every published chunk from the World. */
  dispose() {
    for (const id of [...this.published.keys()]) this.remove(id);
  }
}
