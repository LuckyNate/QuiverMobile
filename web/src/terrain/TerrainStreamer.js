/**
 * TerrainStreamer — streams seeded heightmap chunks into a PlanckPartition.
 *
 * Each loaded chunk is a TerrainChunk: a square footprint whose octree depth
 * is chosen from the distance to the LOD focus. update(focusX, focusZ) keeps
 * every chunk within radius chunks of the focus loaded and clears the rest.
 * The LOD focus snaps to a lodStep grid so small moves do not rebuild the
 * terrain every frame. Each chunk is a pure function of its coordinates, the
 * biome, the seed and the LOD focus, so it comes back the same after unload.
 */
import { Noise2D } from './Noise2D.js';
import { TerrainChunk } from './TerrainChunk.js';

const chunkKey = (cx, cz) => `${cx},${cz}`;

export class TerrainStreamer {
  constructor({
    partition, biome, seed = 0, chunkSize = 1024, radius = 2,
    lodStep = Math.min(512, chunkSize), viewDistance = Infinity
  } = {}) {
    if (!partition || typeof partition.assignVolume !== 'function')
      throw new TypeError('TerrainStreamer needs a PlanckPartition');
    if (!biome) throw new TypeError('TerrainStreamer needs a Biome');
    if (!Number.isInteger(seed)) throw new TypeError('Terrain seed must be an integer');
    if (!Number.isInteger(chunkSize) || chunkSize <= 0 || (chunkSize & (chunkSize - 1)) !== 0)
      throw new RangeError('Terrain chunkSize must be a positive power of two');
    if (!Number.isInteger(radius) || radius < 0)
      throw new RangeError('Terrain radius must be a non-negative integer');
    if (!Number.isInteger(lodStep) || lodStep <= 0)
      throw new RangeError('Terrain lodStep must be a positive integer');
    if (!(viewDistance > 0)) throw new RangeError('Terrain viewDistance must be positive');
    this.partition = partition;
    this.biome = biome;
    this.seed = seed;
    this.chunkSize = chunkSize;
    this.radius = radius;
    this.lodStep = lodStep;
    this.viewDistance = viewDistance;
    this.noise = new Noise2D(seed);
    this.chunks = new Map();
    this.lodFocusX = null;
    this.lodFocusZ = null;
  }

  /** Number of loaded chunks. */
  get chunkCount() { return this.chunks.size; }

  /** Planck bounds of all loaded chunks, or null while none are loaded. */
  get bounds() {
    if (this.chunks.size === 0) return null;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const chunk of this.chunks.values()) {
      minX = Math.min(minX, chunk.minX);
      maxX = Math.max(maxX, chunk.maxX);
      minZ = Math.min(minZ, chunk.minZ);
      maxZ = Math.max(maxZ, chunk.maxZ);
    }
    return { minX, maxX, minY: 0, maxY: this.biome.maxHeight, minZ, maxZ };
  }

  /** Centre of the lodStep cell that holds a focus coordinate. */
  #lodFocus(value) {
    return (Math.floor(value / this.lodStep) + 0.5) * this.lodStep;
  }

  /**
   * Stream around (focusX, focusZ) in Planck coordinates. Loads missing
   * chunks inside the radius, clears chunks that left it, and rebuilds the
   * loaded chunks when the LOD focus cell changes. Returns the counts of
   * loaded and unloaded chunks and whether anything changed.
   */
  update(focusX, focusZ) {
    if (!Number.isFinite(focusX) || !Number.isFinite(focusZ))
      throw new TypeError('Terrain focus must be finite numbers');
    const focusXChunk = Math.floor(focusX / this.chunkSize);
    const focusZChunk = Math.floor(focusZ / this.chunkSize);
    const wanted = new Set();
    for (let dz = -this.radius; dz <= this.radius; dz++) {
      for (let dx = -this.radius; dx <= this.radius; dx++) {
        wanted.add(chunkKey(focusXChunk + dx, focusZChunk + dz));
      }
    }

    let unloaded = 0;
    for (const [key, chunk] of [...this.chunks]) {
      if (wanted.has(key)) continue;
      this.partition.assignVolume(
        chunk.minX, 0, chunk.minZ,
        chunk.maxX, this.biome.maxHeight, chunk.maxZ,
        null
      );
      this.chunks.delete(key);
      unloaded++;
    }

    const lodX = this.#lodFocus(focusX);
    const lodZ = this.#lodFocus(focusZ);
    const focusChanged = lodX !== this.lodFocusX || lodZ !== this.lodFocusZ;
    const added = [];
    let loaded = 0;
    for (const key of wanted) {
      if (this.chunks.has(key)) continue;
      const [cx, cz] = key.split(',').map(Number);
      const chunk = new TerrainChunk({
        cx, cz, size: this.chunkSize, biome: this.biome, seed: this.seed, noise: this.noise
      });
      this.chunks.set(key, chunk);
      added.push(chunk);
      loaded++;
    }

    if (focusChanged) {
      for (const chunk of this.chunks.values()) {
        chunk.build(this.partition, { focusX: lodX, focusZ: lodZ, viewDistance: this.viewDistance });
      }
    } else {
      for (const chunk of added) {
        chunk.build(this.partition, { focusX: lodX, focusZ: lodZ, viewDistance: this.viewDistance });
      }
    }
    this.lodFocusX = lodX;
    this.lodFocusZ = lodZ;

    return { loaded, unloaded, changed: loaded + unloaded > 0 || (focusChanged && this.chunks.size > 0) };
  }
}
