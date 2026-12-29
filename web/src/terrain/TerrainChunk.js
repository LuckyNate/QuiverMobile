/**
 * TerrainChunk — one streamed square footprint built from a seeded heightmap
 * with the Planck octree levels as its level-of-detail steps.
 *
 * The chunk root is a square of chunkSize Plancks on X and Z, aligned to the
 * Planck octree level log2(chunkSize). A node descends through its four
 * footprint children only while the node is not uniform and its octree level
 * is deeper than the level allowed by its distance from the focus:
 *
 *   0 to 8 m    level 0   2 cm Boxels
 *   8 to 12 m   level 1   4 cm Boxels
 *   12 to 16 m  level 2   8 cm Boxels
 *   16 to 20 m  level 3   16 cm Boxels
 *   beyond 20 m level 4   32 cm Boxels
 *
 * When the octree stops on a non-uniform node, the fine Boxels under the
 * node are averaged into one cover Boxel and one underground Boxel, with the
 * average ground height. A uniform node can stop earlier at whatever level
 * it already matches. Every emitted Boxel box is written to the shared
 * PlanckPartition, so collision and Mixel packing use the same model.
 */
import { Boxel, MAX_BRIGHTNESS, MIN_BRIGHTNESS } from '../core/Boxel.js';
import { PLANCKS_PER_METRE } from '../core/constants.js';

export const TERRAIN_LOD_DISTANCES = Object.freeze([8, 12, 16, 20].map(metres => metres * PLANCKS_PER_METRE));
export const TERRAIN_MAX_LOD_LEVEL = 4;

/** Largest Boxel level allowed at a horizontal distance in Plancks. */
export function terrainLevelForDistance(distancePlancks) {
  for (let level = 0; level < TERRAIN_LOD_DISTANCES.length; level++) {
    if (distancePlancks <= TERRAIN_LOD_DISTANCES[level]) return level;
  }
  return TERRAIN_MAX_LOD_LEVEL;
}

const clampBrightness = value => Math.min(MAX_BRIGHTNESS, Math.max(MIN_BRIGHTNESS, Math.round(value)));

export class TerrainChunk {
  constructor({ cx, cz, size, biome, seed, noise }) {
    if (!Number.isInteger(cx) || !Number.isInteger(cz))
      throw new TypeError('Terrain chunk coordinates must be integers');
    if (!Number.isInteger(size) || size <= 0 || (size & (size - 1)) !== 0)
      throw new RangeError('Terrain chunk size must be a positive power of two');
    if (!biome || typeof biome.heightAt !== 'function' || typeof biome.boxelAt !== 'function')
      throw new TypeError('TerrainChunk needs a Biome');
    if (!Number.isInteger(seed)) throw new TypeError('Terrain chunk seed must be an integer');
    if (!noise || typeof noise.fractal !== 'function')
      throw new TypeError('TerrainChunk needs shared Noise2D');
    this.cx = cx;
    this.cz = cz;
    this.size = size;
    this.biome = biome;
    this.seed = seed;
    this.noise = noise;
    this.minX = cx * size;
    this.minZ = cz * size;
    this.level = Math.log2(size);
  }

  get maxX() { return this.minX + this.size; }
  get maxZ() { return this.minZ + this.size; }
  get minY() { return 0; }
  get maxY() { return this.biome.maxHeight; }

  /**
   * Build this chunk into the partition around the LOD focus. The chunk is
   * cleared first, so a rebuild at a new focus leaves no stale Boxels.
   */
  build(partition, { focusX, focusZ, viewDistance = Infinity } = {}) {
    if (!Number.isFinite(focusX) || !Number.isFinite(focusZ))
      throw new TypeError('Terrain focus must be finite numbers');
    this.#clear(partition);
    const context = { partition, focusX, focusZ, viewDistance };
    const dx = Math.max(this.minX - focusX, 0, focusX - this.maxX);
    const dz = Math.max(this.minZ - focusZ, 0, focusZ - this.maxZ);
    if (Math.hypot(dx, dz) > viewDistance) return;
    this.#visit(this.minX, this.minZ, this.level, context);
  }

  #clear(partition) {
    partition.assignVolume(
      this.minX, 0, this.minZ,
      this.maxX, this.biome.maxHeight, this.maxZ,
      null
    );
  }

  #visit(x, z, level, context) {
    const size = 2 ** level;
    const dx = Math.max(x - context.focusX, 0, context.focusX - (x + size));
    const dz = Math.max(z - context.focusZ, 0, context.focusZ - (z + size));
    const distance = Math.hypot(dx, dz);
    if (distance > context.viewDistance) return;

    const maxLevel = terrainLevelForDistance(distance);
    const samples = this.#sample(x, z, size, 2);
    const uniform = samples.min === samples.max;

    if (uniform || level <= maxLevel || level === 0) {
      this.#emitLeaf(x, z, size, uniform ? samples.height : null, context);
      return;
    }

    const half = size / 2;
    const childLevel = level - 1;
    this.#visit(x, z, childLevel, context);
    this.#visit(x + half, z, childLevel, context);
    this.#visit(x, z + half, childLevel, context);
    this.#visit(x + half, z + half, childLevel, context);
  }

  /**
   * Sample the heightmap on a (steps+1)^2 grid over the footprint and return
   * its height range and mean height.
   */
  #sample(x, z, size, steps) {
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let count = 0;
    for (let iz = 0; iz <= steps; iz++) {
      const sz = steps === 0 ? 0 : Math.floor((iz * (size - 1)) / steps);
      for (let ix = 0; ix <= steps; ix++) {
        const sx = steps === 0 ? 0 : Math.floor((ix * (size - 1)) / steps);
        const height = this.biome.heightAt(x + sx, z + sz, this.noise);
        if (height < min) min = height;
        if (height > max) max = height;
        sum += height;
        count++;
      }
    }
    return { min, max, height: sum / count, count };
  }

  /**
   * Average the fine Boxels over the footprint and write the cover and
   * underground Boxel boxes into the partition.
   */
  #emitLeaf(x, z, size, fixedHeight, context) {
    const steps = size > 1 ? 4 : 0;
    const heightSamples = this.#sample(x, z, size, steps);
    const heightStep = this.biome.heightStep;
    const average = fixedHeight !== null ? fixedHeight : heightSamples.height;
    const top = Math.min(
      this.biome.maxHeight,
      Math.max(0, Math.round(average / heightStep) * heightStep)
    );
    if (top <= 0) return;

    const coverBottom = Math.max(0, top - this.biome.groundCoverDepth);
    let coverBrightness = 0;
    let undergroundBrightness = 0;
    let coverSamples = 0;
    let undergroundSamples = 0;

    for (let iz = 0; iz <= steps; iz++) {
      const sz = steps === 0 ? 0 : Math.floor((iz * (size - 1)) / steps);
      for (let ix = 0; ix <= steps; ix++) {
        const sx = steps === 0 ? 0 : Math.floor((ix * (size - 1)) / steps);
        const px = x + sx;
        const pz = z + sz;
        const fineHeight = this.biome.heightAt(px, pz, this.noise);
        if (fineHeight <= 0) continue;
        const cover = this.biome.boxelAt(px, fineHeight - 1, pz, fineHeight, this.seed);
        coverBrightness += cover.brightness;
        coverSamples++;
        if (coverBottom > 0 && fineHeight > this.biome.groundCoverDepth) {
          const underground = this.biome.boxelAt(px, 0, pz, fineHeight, this.seed);
          undergroundBrightness += underground.brightness;
          undergroundSamples++;
        }
      }
    }

    const coverBoxel = new Boxel(
      this.biome.groundCoverColour,
      coverSamples ? clampBrightness(coverBrightness / coverSamples) : this.biome.groundCoverBrightness
    );

    if (coverBottom > 0) {
      const undergroundBoxel = new Boxel(
        this.biome.undergroundColour,
        undergroundSamples
          ? clampBrightness(undergroundBrightness / undergroundSamples)
          : this.biome.undergroundBrightness
      );
      context.partition.assignVolume(x, 0, z, x + size, coverBottom, z + size, undergroundBoxel);
    }
    if (top > coverBottom) {
      context.partition.assignVolume(x, coverBottom, z, x + size, top, z + size, coverBoxel);
    }
  }
}
