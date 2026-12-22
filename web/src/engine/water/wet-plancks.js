/**
 * WetPlanckPublisher — publishes wet Plancks into the shared World.
 *
 * For a fixed streamer tile, the publisher reads each 1-Planck column's
 * terrain floor and water surface from the WaterVolume, builds the wet
 * Planck range [floor, surface), and packs that occupancy into greedy full
 * Mixels with the shared water material (world.materials.get('water')).
 * The Mixels are added to the same fixed octree partition as terrain; water
 * cells start at the terrain floor, so they never overlap solid terrain.
 *
 * `publish(tile)` adds a tile's water Mixels and marks its core tile hash in
 * `volume.dirty`; `remove(tile)` removes them again and marks the tile dirty.
 * `refresh(tile)` follows local surface changes (column waves) without
 * rescanning the World floor: it keeps the tile's cached floors and tops,
 * repacks only the Y chunk layers whose wet range changed, and swaps those
 * layer Mixels in the shared World. `apply(changes)` follows RegionStreamer
 * adds and removes like TerrainView.
 * Every wet Planck is a real full Planck record in the World; no mesh or
 * surface is built here.
 */
import {CHUNK, WIDTH, LIMIT, tileHash} from '../core/planck.js';
import {Mixel} from '../core/mixel.js';
import {packColumnCodes} from '../core/packer.js';

const COLUMN_SPAN = 65; // local starts in [0, 64), ends in (start, 64]

export class WetPlanckPublisher {
  /**
   * @param {object} options
   * @param {object} options.world World that owns the shared partition
   * @param {WaterVolume} options.volume water volume with floor/surface/dirty
   * @param {string} [options.materialId='water'] registry id for water
   */
  constructor({world, volume, materialId = 'water'} = {}) {
    if (!world || typeof world.addMixels !== 'function' || typeof world.removeMixels !== 'function')
      throw new TypeError('WetPlanckPublisher needs a World');
    if (!volume || typeof volume.floor !== 'function' || typeof volume.surface !== 'function' ||
        !(volume.dirty instanceof Set))
      throw new TypeError('WetPlanckPublisher needs a WaterVolume');
    const material = world.materials?.get?.(materialId);
    if (!material) throw new Error(`Water material is not registered: ${materialId}`);
    this.world = world;
    this.volume = volume;
    this.material = material;
    /** Published tiles keyed by canonical tile hash: {tile, mixels, floors, tops, layers}. */
    this.published = new Map();
    /** Scratch column codes for layer packing. */
    this.codes = new Uint16Array(WIDTH * CHUNK);
  }

  /**
   * Mark a tile and its four edge neighbours dirty: changing one tile's wet
   * set changes the outside faces of the water tiles beside it.
   */
  markTileDirty(i, k) {
    const dirty = this.volume.dirty;
    dirty.add(tileHash(i, k));
    dirty.add(tileHash(i - 1, k));
    dirty.add(tileHash(i + 1, k));
    dirty.add(tileHash(i, k - 1));
    dirty.add(tileHash(i, k + 1));
  }

  /** Number of published water Mixels across all tiles. */
  get mixelCount() {
    let n = 0;
    for (const record of this.published.values()) n += record.mixels.length;
    return n;
  }

  /**
   * Pack one Y chunk layer of a tile from cached column floors and tops.
   * Returns one Mixel for a uniform full layer, packed column ranges for a
   * partial layer, or an empty array when the layer holds no water.
   */
  layerMixels(tile, cy, floors, tops) {
    const W = WIDTH, C = CHUNK, base = cy * CHUNK, codes = this.codes;
    let full = true;
    for (let col = 0; col < W * C; col++) {
      if (floors[col] === -LIMIT || floors[col] > base || tops[col] < base + CHUNK) {
        full = false;
        break;
      }
    }
    if (full) return [new Mixel(tile.x, base, tile.z, W, CHUNK, C, this.material)];
    codes.fill(0);
    let count = 0;
    for (let col = 0; col < W * C; col++) {
      if (floors[col] === -LIMIT) continue;
      const lo = Math.max(base, floors[col]) - base;
      const hi = Math.min(base + CHUNK, tops[col]) - base;
      if (hi > lo) {
        codes[col] = lo * COLUMN_SPAN + hi;
        count++;
      }
    }
    if (!count) return [];
    return packColumnCodes({
      x: tile.x, y: base, z: tile.z, w: W, l: C, codes, occupant: this.material
    });
  }

  /**
   * Build the full record for one fixed tile: column floors and surfaces for
   * every Planck column, the packed water Mixels of each non-empty Y layer,
   * and the flattened Mixel list in ascending layer order.
   */
  buildRecord(tile) {
    if (!tile || !Number.isInteger(tile.i) || !Number.isInteger(tile.k) ||
        !Number.isInteger(tile.x) || !Number.isInteger(tile.z))
      throw new TypeError('WetPlanckPublisher expects a fixed tile with integer i, k, x and z');
    const W = WIDTH, C = CHUNK;
    const floors = new Int32Array(W * C);
    const tops = new Int32Array(W * C);
    let minFloor = Infinity, maxTop = -Infinity;
    const column = typeof this.volume.column === 'function'
      ? (x, z) => this.volume.column(x, z)
      : (x, z) => {
          const floor = this.volume.floor(x, z);
          return {floor, surface: this.volume.surface(x, z, floor)};
        };
    for (let lz = 0; lz < C; lz++) for (let lx = 0; lx < W; lx++) {
      const col = lx + W * lz;
      const {floor, surface: top} = column(tile.x + lx, tile.z + lz);
      floors[col] = floor;
      tops[col] = top;
      if (floor !== -LIMIT && top > floor) {
        if (floor < minFloor) minFloor = floor;
        if (top > maxTop) maxTop = top;
      }
    }
    const layers = new Map(), mixels = [];
    if (maxTop > minFloor) {
      const firstCy = Math.floor(Math.max(-LIMIT, minFloor) / CHUNK);
      const lastCy = Math.floor((Math.min(LIMIT, maxTop) - 1) / CHUNK);
      for (let cy = firstCy; cy <= lastCy; cy++) {
        const layer = this.layerMixels(tile, cy, floors, tops);
        if (!layer.length) continue;
        layers.set(cy, layer);
        for (const mixel of layer) mixels.push(mixel);
      }
    }
    return {tile, mixels, floors, tops, layers};
  }

  /**
   * Build the full water Mixels for one fixed tile without touching the
   * World. Returns an empty array when every column is dry.
   */
  buildTile(tile) {
    return this.buildRecord(tile).mixels;
  }

  /** Publish one tile's wet Plancks into the World; returns its Mixels. */
  publish(tile) {
    const id = tileHash(tile.i, tile.k);
    const existing = this.published.get(id);
    if (existing) return existing.mixels;
    const record = this.buildRecord(tile);
    if (record.mixels.length) this.world.addMixels(record.mixels);
    this.published.set(id, record);
    this.markTileDirty(tile.i, tile.k);
    return record.mixels;
  }

  /**
   * Follow local surface changes for one published tile. The tile's cached
   * floors answer each column surface in one call, and only the Y layers
   * whose wet range changed are repacked and swapped in the shared World.
   * Returns true when any column top changed.
   */
  refresh(tileOrId) {
    const id = typeof tileOrId === 'number' ? tileOrId : tileHash(tileOrId.i, tileOrId.k);
    const record = this.published.get(id);
    if (!record) return false;
    const W = WIDTH, C = CHUNK;
    const {tile, floors, tops, layers} = record;
    let changed = false, edgeChanged = false;
    const touched = new Set();
    for (let lz = 0; lz < C; lz++) for (let lx = 0; lx < W; lx++) {
      const col = lx + W * lz, floor = floors[col];
      if (floor === -LIMIT) continue;
      const top = this.volume.surface(tile.x + lx, tile.z + lz, floor);
      const old = tops[col];
      if (top === old) continue;
      tops[col] = top;
      changed = true;
      if (lx === 0 || lx === W - 1 || lz === 0 || lz === C - 1) edgeChanged = true;
      if (top > old) {
        for (let y = old; y < top; y++) touched.add(Math.floor(y / CHUNK));
      } else {
        for (let y = top; y < old; y++) touched.add(Math.floor(y / CHUNK));
      }
    }
    if (!changed) return false;
    const oldMixels = [], newLayers = [];
    for (const cy of touched) {
      const oldLayer = layers.get(cy);
      if (oldLayer) oldMixels.push(...oldLayer);
      const layer = this.layerMixels(tile, cy, floors, tops);
      newLayers.push([cy, layer]);
    }
    if (oldMixels.length) this.world.removeMixels(oldMixels);
    for (const [cy, layer] of newLayers) {
      if (layer.length) {
        layers.set(cy, layer);
        this.world.addMixels(layer);
      } else {
        layers.delete(cy);
      }
    }
    // Keep the published Mixel array identity stable while updating its content.
    const mixels = record.mixels;
    mixels.length = 0;
    for (const cy of [...layers.keys()].sort((a, b) => a - b))
      for (const mixel of layers.get(cy)) mixels.push(mixel);
    const dirty = this.volume.dirty;
    dirty.add(tileHash(tile.i, tile.k));
    if (edgeChanged) {
      dirty.add(tileHash(tile.i - 1, tile.k));
      dirty.add(tileHash(tile.i + 1, tile.k));
      dirty.add(tileHash(tile.i, tile.k - 1));
      dirty.add(tileHash(tile.i, tile.k + 1));
    }
    return true;
  }

  /** Remove one published tile's water Mixels from the World. */
  remove(tileOrId) {
    const id = typeof tileOrId === 'number' ? tileOrId : tileHash(tileOrId.i, tileOrId.k);
    const record = this.published.get(id);
    if (!record) return false;
    if (record.mixels.length) this.world.removeMixels(record.mixels);
    this.published.delete(id);
    this.markTileDirty(record.tile.i, record.tile.k);
    return true;
  }

  /** Follow the adds and removes of one RegionStreamer update. */
  apply(changes) {
    let changed = false;
    for (const change of changes) {
      if (change.type === 'add') {
        this.publish(change.tile);
        changed = true;
      } else if (change.type === 'remove') {
        if (this.remove(change.tile ?? change.id)) changed = true;
      }
    }
    return changed;
  }

  /** Remove every published tile from the World. */
  dispose() {
    for (const id of [...this.published.keys()]) this.remove(id);
  }
}
