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
 * `apply(changes)` follows RegionStreamer adds and removes like TerrainView.
 * Every wet Planck is a real full Planck record in the World; no mesh or
 * surface is built here.
 */
import {CHUNK, WIDTH, LIMIT, tileHash} from '../core/planck.js';
import {Mixel} from '../core/mixel.js';
import {packColumnCodes} from '../core/packer.js';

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
    /** Published tiles keyed by canonical tile hash: {tile, mixels}. */
    this.published = new Map();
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
   * Build the full water Mixels for one fixed tile without touching the
   * World. Returns an empty array when every column is dry.
   */
  buildTile(tile) {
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
          return {floor, surface: this.volume.surface(x, z)};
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
    if (maxTop <= minFloor) return [];

    const mixels = [];
    const firstCy = Math.floor(Math.max(-LIMIT, minFloor) / CHUNK);
    const lastCy = Math.floor((Math.min(LIMIT, maxTop) - 1) / CHUNK);
    const codes = new Uint16Array(W * C);
    for (let cy = firstCy; cy <= lastCy; cy++) {
      const base = cy * CHUNK;
      let full = true;
      for (let col = 0; col < W * C; col++) {
        if (floors[col] === -LIMIT || floors[col] > base || tops[col] < base + CHUNK) {
          full = false;
          break;
        }
      }
      if (full) {
        mixels.push(new Mixel(tile.x, base, tile.z, W, CHUNK, C, this.material));
        continue;
      }
      codes.fill(0);
      let count = 0;
      for (let col = 0; col < W * C; col++) {
        if (floors[col] === -LIMIT) continue;
        const lo = Math.max(base, floors[col]) - base;
        const hi = Math.min(base + CHUNK, tops[col]) - base;
        if (hi > lo) {
          codes[col] = lo * 65 + hi;
          count++;
        }
      }
      if (!count) continue;
      mixels.push(...packColumnCodes({
        x: tile.x, y: base, z: tile.z, w: W, l: C, codes, occupant: this.material
      }));
    }
    return mixels;
  }

  /** Publish one tile's wet Plancks into the World; returns its Mixels. */
  publish(tile) {
    const id = tileHash(tile.i, tile.k);
    const existing = this.published.get(id);
    if (existing) return existing.mixels;
    const mixels = this.buildTile(tile);
    if (mixels.length) this.world.addMixels(mixels);
    this.published.set(id, {tile, mixels});
    this.markTileDirty(tile.i, tile.k);
    return mixels;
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
