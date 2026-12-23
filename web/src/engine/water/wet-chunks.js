/**
 * WetChunkPublisher — publishes one full-resolution 10 m terrain chunk's wet
 * Plancks into the shared World as full Mixels.
 *
 * Water columns are the chunk's 100 x 100 10 cm columns, aligned with its
 * terrain columns. Each column has the terrain floor (from the chunk's cached
 * heights) and the water surface from the shared `WaterVolume` (flat sea
 * level plus quantized column waves). A column is wet over `[floor, surface)`.
 * Wet columns pack into greedy full Mixels in the same shared World as
 * terrain, with the shared water material. Water never overlaps solid terrain.
 *
 * `publish(chunk)` adds the chunk's water Mixels and marks the chunk and its
 * four horizontal neighbours in `volume.dirty`; `remove(chunk)` removes them
 * again. `refresh(chunkOrId)` follows wave changes without rescanning the
 * terrain: it compares cached tops, repacks only touched vertical layers and
 * swaps those layer Mixels in the shared World. `volume.dirty` holds chunkId
 * values, the same keys the view uses for its chunk batches.
 */
import {CHUNK, LIMIT, chunkId, wrap} from '../core/planck.js';
import {Mixel} from '../core/mixel.js';
import {packColumnCodes} from '../core/packer.js';

const SPAN = CHUNK + 1; // local starts in [0, CHUNK), ends in (start, CHUNK]

export class WetChunkPublisher {
  /**
   * @param {object} options
   * @param {object} options.world World that owns the shared terrain state
   * @param {object} options.volume WaterVolume with floor/surface/dirty
   * @param {string} [options.materialId='water'] registry id for water
   */
  constructor({world, volume, materialId = 'water'} = {}) {
    if (!world || typeof world.installWaterChunk !== 'function' || typeof world.removeWaterChunk !== 'function')
      throw new TypeError('WetChunkPublisher needs a World');
    if (!volume || typeof volume.surface !== 'function' || !(volume.dirty instanceof Set))
      throw new TypeError('WetChunkPublisher needs a WaterVolume');
    const material = world.materials?.get?.(materialId);
    if (!material) throw new Error(`Water material is not registered: ${materialId}`);
    this.world = world;
    this.volume = volume;
    this.material = material;
    /** Published chunk records keyed by chunkId: {chunk, floors, tops, layers, mixels}. */
    this.published = new Map();
    /** Scratch column codes for one layer (lo * SPAN + hi, lo < hi in 0..CHUNK). */
    this.codes = new Uint32Array(CHUNK * CHUNK);
  }

  /** Mark a chunk and its four horizontal neighbours dirty for the views. */
  markChunkDirty(cx, cz) {
    const dirty = this.volume.dirty;
    dirty.add(chunkId(cx, cz));
    dirty.add(chunkId(cx - 1, cz));
    dirty.add(chunkId(cx + 1, cz));
    dirty.add(chunkId(cx, cz - 1));
    dirty.add(chunkId(cx, cz + 1));
  }

  /** Number of published water Mixels across all chunks. */
  get mixelCount() {
    let n = 0;
    for (const record of this.published.values()) n += record.mixels.length;
    return n;
  }

  /**
   * Pack one 10 m vertical chunk layer of water from cached column floors and
   * tops. Returns one Mixel for a uniform full layer, packed column Mixels
   * for a partial layer, or an empty array when the layer holds no water.
   */
  layerMixels(record, cy) {
    const {x, z, floors, tops} = record;
    const edge = CHUNK, base = cy * edge, count = CHUNK * CHUNK, codes = this.codes;
    const top = base + edge;
    let any = 0;
    for (let col = 0; col < count; col++) {
      const floor = floors[col], surface = tops[col];
      if (floor === -LIMIT || surface <= floor || surface <= base || floor >= top) {
        codes[col] = 0;
        continue;
      }
      const lo = floor > base ? floor - base : 0;
      const hi = surface < top ? surface - base : edge;
      if (hi > lo) {
        codes[col] = lo * SPAN + hi;
        any++;
      } else codes[col] = 0;
    }
    if (!any) return [];
    if (any === count) {
      let full = true;
      for (let col = 0; col < count; col++) if (codes[col] !== edge) { full = false; break; }
      if (full) return [new Mixel(x, base, z, edge, edge, edge, this.material)];
    }
    const packed = packColumnCodes({
      x, y: base, z, w: CHUNK, l: CHUNK, codes, occupant: this.material, span: SPAN
    });
    return packed;
  }

  /**
   * Build the full record for one terrain chunk column: cached floors and
   * water surfaces for every 10 cm column, the packed water Mixels of each
   * non-empty vertical chunk layer, and the flattened Mixel list.
   */
  buildRecord(chunk) {
    if (!chunk || !Number.isInteger(chunk.cx) || !Number.isInteger(chunk.cz) ||
        !Number.isInteger(chunk.x) || !Number.isInteger(chunk.z) ||
        !chunk.heights || chunk.heights.length !== CHUNK * CHUNK)
      throw new TypeError('WetChunkPublisher expects a built terrain chunk record');
    const {x, z} = chunk;
    const count = CHUNK * CHUNK;
    const floors = chunk.heights;
    const tops = new Int32Array(count);
    let minFloor = Infinity, maxTop = -Infinity;
    for (let iz = 0; iz < CHUNK; iz++) for (let ix = 0; ix < CHUNK; ix++) {
      const col = ix + CHUNK * iz, floor = floors[col];
      if (floor === -LIMIT || floor >= this.volume.settings.seaLevel) { tops[col] = floor; continue; }
      const top = this.volume.surface(x + ix, z + iz, floor);
      tops[col] = top;
      if (top > floor) {
        if (floor < minFloor) minFloor = floor;
        if (top > maxTop) maxTop = top;
      }
    }
    const layers = new Map(), mixels = [];
    if (maxTop > minFloor) {
      const firstCy = Math.floor(Math.max(-LIMIT, minFloor) / CHUNK);
      const lastCy = Math.floor((Math.min(LIMIT, maxTop) - 1) / CHUNK);
      for (let cy = firstCy; cy <= lastCy; cy++) {
        const layer = this.layerMixels({x, z, floors, tops}, cy);
        if (!layer.length) continue;
        layers.set(cy, layer);
        for (const mixel of layer) mixels.push(mixel);
      }
    }
    return {
      key: chunk.key, edge: CHUNK, cx: chunk.cx, cz: chunk.cz, x, z,
      low: chunk.low, high: chunk.high,
      chunk, floors, tops, layers, mixels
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
    this.world.installWaterChunk(record);
    if (record.mixels.length) this.markChunkDirty(record.cx, record.cz);
    this.published.set(id, record);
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
    if (record.mixels.length === 0) return false;
    const {x, z, floors, tops, layers} = record;
    const edge = CHUNK;
    let changed = false, edgeChanged = false;
    const touched = new Set();
    // Only the wave window can move a surface; ask the volume per column.
    const wave = this.volume.wave;
    const bounds = wave && typeof wave.bounds === 'function' ? wave.bounds() : null;
    const minX = bounds ? bounds.minX : -Infinity, maxX = bounds ? bounds.maxX : Infinity;
    const minZ = bounds ? bounds.minZ : -Infinity, maxZ = bounds ? bounds.maxZ : Infinity;
    for (let iz = 0; iz < CHUNK; iz++) for (let ix = 0; ix < CHUNK; ix++) {
      const col = ix + CHUNK * iz, floor = floors[col];
      if (floor === -LIMIT || floor >= this.volume.settings.seaLevel) continue;
      const wx = x + ix, wz = z + iz;
      if (bounds && (wx < minX - 1 || wx > maxX + 1 || wz < minZ - 1 || wz > maxZ + 1)) {
        // Outside the wave window the surface is flat sea level.
        const flat = this.volume.settings.seaLevel > floor ? this.volume.settings.seaLevel : floor;
        if (tops[col] === flat) continue;
      }
      const top = this.volume.surface(wx, wz, floor);
      const old = tops[col];
      if (top === old) continue;
      tops[col] = top;
      changed = true;
      if (ix === 0 || ix === CHUNK - 1 || iz === 0 || iz === CHUNK - 1) edgeChanged = true;
      const lo = Math.min(old, top, floor), hi = Math.max(old, top);
      if (hi > lo) {
        for (let cy = Math.floor(Math.max(-LIMIT, lo) / edge); cy <= Math.floor((Math.min(LIMIT, hi) - 1) / edge); cy++) touched.add(cy);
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
    for (const [cy, layer] of newLayers) {
      if (layer.length) layers.set(cy, layer);
      else layers.delete(cy);
    }
    const mixels = record.mixels;
    mixels.length = 0;
    for (const cy of [...layers.keys()].sort((a, b) => a - b))
      for (const mixel of layers.get(cy)) mixels.push(mixel);
    this.world.replaceWaterMixels(record, oldMixels, mixels);
    const dirty = this.volume.dirty;
    dirty.add(chunkId(record.cx, record.cz));
    if (edgeChanged) {
      dirty.add(chunkId(record.cx - 1, record.cz));
      dirty.add(chunkId(record.cx + 1, record.cz));
      dirty.add(chunkId(record.cx, record.cz - 1));
      dirty.add(chunkId(record.cx, record.cz + 1));
    }
    return true;
  }

  /** Remove one published chunk's water Mixels from the World. */
  remove(chunkOrId) {
    const id = typeof chunkOrId === 'number' ? chunkOrId : chunkOrId.key;
    const record = this.published.get(id);
    if (!record) return false;
    if (record.mixels.length) {
      this.world.removeWaterChunk(record);
      this.markChunkDirty(record.cx, record.cz);
    } else {
      this.world.removeWaterChunk(record);
    }
    this.published.delete(id);
    return true;
  }

  /** Remove every published chunk from the World. */
  dispose() {
    for (const id of [...this.published.keys()]) this.remove(id);
  }
}
