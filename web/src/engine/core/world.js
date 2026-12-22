/**
 * World — the one shared volumetric world state.
 *
 * A World owns exactly two things:
 *
 *   materials   one MaterialRegistry shared by view, solidity and collision
 *   partition   one fixed-location octree Partition of full Mixel records
 *
 * Rendering, physical solidity and material collision all query this same
 * object. There is no second terrain copy, no water copy and no collider copy.
 * Queries never build a mesh or a surface; a Planck is either full or empty.
 *
 * The partition stores every full Mixel and every full Planck, including
 * matter the camera may skip as hidden. World never removes a record for
 * visibility or level of detail. Simulations write occupancy through the same
 * partition; addresses never move.
 *
 * World is the shared core of the live passive sandbox path. The legacy
 * sandbox (engine/space/, engine/render/) stays in place until the new path
 * has full parity and is retired. Parity tests live in
 * test/core/world-parity.test.js and test/game/live-parity.test.js.
 */
import {Partition} from './octree.js';
import {createMaterialRegistry} from './material.js';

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

  /** Number of fixed chunks currently present in the partition hash. */
  get chunkCount() { return this.partition.chunkCount; }

  /** Number of stored full Mixel records, including hidden ones. */
  get mixelCount() { return this.partition.mixelCount; }

  /** Set of every stored full Mixel record. Read-only in practice. */
  get mixels() { return this.partition.mixels; }

  /** Fixed chunk entry (root octree and overlapping Mixels), or null. */
  chunk(cx, cy, cz, lod = 0) { return this.partition.chunk(cx, cy, cz, lod); }

  /** Chunk entry covering a world Planck, checked finest LOD first, or null. */
  entryAt(x, y, z) { return this.partition.entryAt(x, y, z); }

  /** Physical solidity query: true when the Planck holds matter. */
  occupiedAt(x, y, z) { return this.partition.occupiedAt(x, y, z); }

  /**
   * Highest occupied Planck Y in a horizontal column at or below `fromY`
   * (default top of the world), or null when the column is empty. Physical
   * solidity reads this from the same fixed octree as occupancy.
   */
  topOccupiedAt(x, z, fromY) { return this.partition.topOccupiedAt(x, z, fromY); }

  /**
   * Highest solid Planck Y in a horizontal column at or below `fromY`, or
   * null. Resolves occupants through the shared MaterialRegistry and skips
   * non-solid matter such as water, so ground contact reads solid terrain
   * while water occupies the same tree.
   */
  topSolidAt(x, z, fromY) {
    return this.partition.topSolidAt(x, z, fromY, this.isSolidOccupant);
  }

  /**
   * Trace one straight ray in Planck space through the shared partition.
   * The first occupied Planck answers with its owning Mixel and resolved
   * material; null when the ray meets nothing before `reach`.
   *
   * @param {{x:number,y:number,z:number}} origin ray origin in Plancks
   * @param {{x:number,y:number,z:number}} direction ray direction in Plancks
   * @param {{start?:number,reach?:number}} [options] distances in Plancks
   * @returns {null|{x:number,y:number,z:number,distance:number,mixel:object|null,material:*}}
   */
  raycast(origin, direction, options) {
    const hit = this.partition.raycast(origin, direction, options);
    if (!hit) return null;
    return {
      x: hit.x, y: hit.y, z: hit.z, distance: hit.distance,
      mixel: hit.mixel, material: resolveMaterial(this.materials, hit.occupant)
    };
  }

  /** Mixel record that owns this occupied Planck, or null. */
  mixelAt(x, y, z) { return this.partition.mixelAt(x, y, z); }

  /** Occupant stored on the owning Mixel, or null for empty space. */
  occupantAt(x, y, z) { return this.partition.occupantAt(x, y, z); }

  /**
   * Resolve the material of an occupied Planck through the shared registry.
   * A string occupant or a record with a registered id returns the canonical
   * registry record. An unregistered occupant record is returned unchanged.
   * Empty space returns null.
   */
  materialAt(x, y, z) {
    return resolveMaterial(this.materials, this.partition.occupantAt(x, y, z));
  }

  /** A Planck address bound to this world's partition. */
  planck(x, y, z) { return this.partition.planck(x, y, z); }

  /** Store one full Mixel record and fill its Plancks in the fixed octree. */
  addMixel(mixel) {
    this.partition.addMixel(mixel);
    return this;
  }

  /** Store one full Mixel record in chunks of one LOD level. */
  addMixelAt(mixel, lod = 0) {
    this.partition.addMixelAt(mixel, lod);
    return this;
  }

  /** Store several full Mixel records in order at one LOD level (default 0). */
  addMixels(mixels, lod = 0) {
    this.partition.addMixels(mixels, lod);
    return this;
  }

  /**
   * Install prebuilt fixed chunk roots and full Mixels in bulk (terrain
   * workers build the chunk roots off the main thread).
   */
  install({chunks = [], mixels = []} = {}) {
    this.partition.install({chunks, mixels});
    return this;
  }

  /**
   * Remove stored Mixels and rebuild each fixed chunk tree they touched from
   * the Mixels that remain.
   */
  removeMixels(mixels) {
    this.partition.removeMixels(mixels);
    return this;
  }

  /** Remove one stored Mixel record. */
  removeMixel(mixel) {
    this.partition.removeMixels([mixel]);
    return this;
  }

  /** Remove every chunk tree and Mixel record. */
  clear() {
    this.partition.clear();
    return this;
  }
}
