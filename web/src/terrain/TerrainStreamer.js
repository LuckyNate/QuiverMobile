/**
 * TerrainStreamer — streams seeded terrain chunks into a PlanckPartition.
 *
 * The world is a grid of square chunks, chunkSize Plancks on X and Z, with
 * ground from y = 0 up to the biome height. update(focusX, focusZ) keeps
 * every chunk within radius chunks of the focus loaded and clears the
 * rest. Each chunk is a pure function of its coordinates, the biome and
 * the seed, so it comes back the same after it unloads.
 */
import { Noise2D } from './Noise2D.js';

const chunkKey = (cx, cz) => `${cx},${cz}`;

export class TerrainStreamer {
  constructor({ partition, biome, seed = 0, chunkSize = 64, radius = 2 } = {}) {
    if (!partition || typeof partition.assignVolume !== 'function')
      throw new TypeError('TerrainStreamer needs a PlanckPartition');
    if (!biome) throw new TypeError('TerrainStreamer needs a Biome');
    if (!Number.isInteger(seed)) throw new TypeError('Terrain seed must be an integer');
    if (!Number.isInteger(chunkSize) || chunkSize <= 0 || (chunkSize & (chunkSize - 1)) !== 0)
      throw new RangeError('Terrain chunkSize must be a positive power of two');
    if (chunkSize % biome.columnSize !== 0)
      throw new RangeError('Terrain chunkSize must be a multiple of the biome columnSize');
    if (!Number.isInteger(radius) || radius < 0)
      throw new RangeError('Terrain radius must be a non-negative integer');
    this.partition = partition;
    this.biome = biome;
    this.seed = seed;
    this.chunkSize = chunkSize;
    this.radius = radius;
    this.noise = new Noise2D(seed);
    this.chunks = new Map();
    this.assign = (minX, minY, minZ, maxX, maxY, maxZ, boxel) =>
      this.partition.assignVolume(minX, minY, minZ, maxX, maxY, maxZ, boxel);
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
      maxX = Math.max(maxX, chunk.minX + this.chunkSize);
      minZ = Math.min(minZ, chunk.minZ);
      maxZ = Math.max(maxZ, chunk.minZ + this.chunkSize);
    }
    return { minX, maxX, minY: 0, maxY: this.biome.maxHeight, minZ, maxZ };
  }

  /**
   * Stream around (focusX, focusZ) in Planck coordinates. Loads missing
   * chunks inside the radius and clears chunks that left it. Returns the
   * counts of loaded and unloaded chunks and whether anything changed.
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
      this.#clearChunk(chunk);
      this.chunks.delete(key);
      unloaded++;
    }

    let loaded = 0;
    for (const key of wanted) {
      if (this.chunks.has(key)) continue;
      const [cx, cz] = key.split(',').map(Number);
      const chunk = { cx, cz, minX: cx * this.chunkSize, minZ: cz * this.chunkSize };
      this.#fillChunk(chunk);
      this.chunks.set(key, chunk);
      loaded++;
    }

    return { loaded, unloaded, changed: loaded + unloaded > 0 };
  }

  #fillChunk(chunk) {
    const size = this.biome.columnSize;
    for (let dz = 0; dz < this.chunkSize; dz += size) {
      for (let dx = 0; dx < this.chunkSize; dx += size) {
        this.biome.fillColumn(this.assign, chunk.minX + dx, chunk.minZ + dz, this.seed, this.noise);
      }
    }
  }

  #clearChunk(chunk) {
    this.partition.assignVolume(
      chunk.minX, 0, chunk.minZ,
      chunk.minX + this.chunkSize, this.biome.maxHeight, chunk.minZ + this.chunkSize,
      null
    );
  }
}
