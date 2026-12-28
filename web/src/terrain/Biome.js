/**
 * Biome — the base recipe for a terrain biome.
 *
 * Every parameter is a plain property, so biomes are quick to iterate:
 *   name                     label of the biome
 *   minHeight, maxHeight     lowest and highest ground surface, in Plancks
 *   elevation (0..1)         where the mean ground sits in the height range
 *   relief (0..1)            how much of the height range the noise spans
 *   featureSize              Planck width of the main hills
 *   octaves, persistence, lacunarity   fractal noise detail
 *   heightStep, columnSize   Planck grid of the ground: height step and post width
 *   groundCoverDepth         Planck thickness of the ground cover layer
 *   groundCoverColour, groundCoverBrightness   surface material
 *   undergroundColour, undergroundBrightness   material under the cover
 *   brightnessVariance       per-column Boxel brightness spread around the base
 *
 * Heights and depths are multiples of heightStep, and heightStep and
 * columnSize are powers of two, so terrain lands on octree cell borders and
 * packs well into Mixels. Later biomes extend this class and override
 * heightAt, boxelAt or fillColumn.
 */
import { Boxel, MAX_BRIGHTNESS, MIN_BRIGHTNESS } from '../core/Boxel.js';
import { hashIntegers } from '../core/SeededRandom.js';

const DEFAULTS = Object.freeze({
  name: 'Biome',
  minHeight: 4,
  maxHeight: 28,
  elevation: 0.4,
  relief: 0.6,
  featureSize: 80,
  octaves: 3,
  persistence: 0.5,
  lacunarity: 2,
  heightStep: 4,
  columnSize: 4,
  groundCoverDepth: 4,
  groundCoverColour: 0x4f7a3c,
  groundCoverBrightness: 240,
  undergroundColour: 0x5b4636,
  undergroundBrightness: 214,
  brightnessVariance: 8
});

const isPowerOfTwo = value => Number.isInteger(value) && value > 0 && (value & (value - 1)) === 0;
const inRange = (value, min, max) => typeof value === 'number' && value >= min && value <= max;

export class Biome {
  constructor(parameters = {}) {
    const p = { ...DEFAULTS, ...parameters };
    if (typeof p.name !== 'string' || p.name.length === 0)
      throw new TypeError('Biome name must be a non-empty string');
    if (!isPowerOfTwo(p.heightStep))
      throw new RangeError('Biome heightStep must be a positive power of two');
    if (!isPowerOfTwo(p.columnSize))
      throw new RangeError('Biome columnSize must be a positive power of two');
    for (const key of ['minHeight', 'maxHeight', 'groundCoverDepth']) {
      if (!Number.isInteger(p[key]) || p[key] < 0 || p[key] % p.heightStep !== 0)
        throw new RangeError(`Biome ${key} must be a non-negative multiple of heightStep`);
    }
    if (p.maxHeight < p.heightStep)
      throw new RangeError('Biome maxHeight must be at least one heightStep');
    if (p.maxHeight < p.minHeight)
      throw new RangeError('Biome maxHeight must be at least minHeight');
    if (p.groundCoverDepth < p.heightStep)
      throw new RangeError('Biome groundCoverDepth must be at least one heightStep');
    for (const key of ['elevation', 'relief', 'persistence']) {
      if (!inRange(p[key], 0, 1)) throw new RangeError(`Biome ${key} must be in [0, 1]`);
    }
    if (typeof p.featureSize !== 'number' || !(p.featureSize > 0))
      throw new RangeError('Biome featureSize must be positive');
    if (!Number.isInteger(p.octaves) || p.octaves < 1)
      throw new RangeError('Biome octaves must be a positive integer');
    if (typeof p.lacunarity !== 'number' || !(p.lacunarity >= 1))
      throw new RangeError('Biome lacunarity must be at least 1');
    for (const key of ['groundCoverColour', 'undergroundColour']) {
      if (!Number.isInteger(p[key]) || p[key] < 0 || p[key] > 0xffffff)
        throw new RangeError(`Biome ${key} must be an integer in [0, 0xFFFFFF]`);
    }
    for (const key of ['groundCoverBrightness', 'undergroundBrightness']) {
      if (!Number.isInteger(p[key]) || p[key] < MIN_BRIGHTNESS || p[key] > MAX_BRIGHTNESS)
        throw new RangeError(`Biome ${key} must be an integer in [${MIN_BRIGHTNESS}, ${MAX_BRIGHTNESS}]`);
    }
    if (!Number.isInteger(p.brightnessVariance) || p.brightnessVariance < 0 || p.brightnessVariance > 55)
      throw new RangeError('Biome brightnessVariance must be an integer in [0, 55]');
    for (const key of Object.keys(DEFAULTS)) this[key] = p[key];
  }

  /**
   * Top ground height in Plancks at (x, z). The noise value shifts the
   * elevation, relief scales it, and the result snaps to heightStep and
   * clamps to [minHeight, maxHeight].
   */
  heightAt(x, z, noise) {
    const n = noise.fractal(x / this.featureSize, z / this.featureSize, {
      octaves: this.octaves,
      persistence: this.persistence,
      lacunarity: this.lacunarity
    });
    const t = Math.min(1, Math.max(0, this.elevation + n * this.relief));
    const raw = this.minHeight + t * (this.maxHeight - this.minHeight);
    const stepped = Math.round(raw / this.heightStep) * this.heightStep;
    return Math.min(this.maxHeight, Math.max(this.minHeight, stepped));
  }

  /** Boxel of the Planck (x, y, z) in a column whose top ground height is height. */
  boxelAt(x, y, z, height, seed = 0) {
    const cover = y >= height - this.groundCoverDepth;
    const colour = cover ? this.groundCoverColour : this.undergroundColour;
    const base = cover ? this.groundCoverBrightness : this.undergroundBrightness;
    return new Boxel(colour, this.#brightness(base, x, z, cover ? 1 : 0, seed));
  }

  /**
   * Fill the terrain column post at (x, z), columnSize Plancks wide.
   * `assign(minX, minY, minZ, maxX, maxY, maxZ, boxel)` writes one Boxel box.
   */
  fillColumn(assign, x, z, seed, noise) {
    const height = this.heightAt(x, z, noise);
    if (height <= 0) return;
    const size = this.columnSize;
    const coverBottom = Math.max(0, height - this.groundCoverDepth);
    if (coverBottom > 0)
      assign(x, 0, z, x + size, coverBottom, z + size, this.boxelAt(x, 0, z, height, seed));
    assign(x, coverBottom, z, x + size, height, z + size, this.boxelAt(x, height - 1, z, height, seed));
  }

  /** Seeded brightness of one column post: base plus a spread around it. */
  #brightness(base, x, z, layer, seed) {
    if (this.brightnessVariance === 0) return base;
    const postX = Math.floor(x / this.columnSize);
    const postZ = Math.floor(z / this.columnSize);
    const roll = hashIntegers(seed, postX, postZ, layer) / 4294967296;
    const offset = Math.round((roll * 2 - 1) * this.brightnessVariance);
    return Math.min(MAX_BRIGHTNESS, Math.max(MIN_BRIGHTNESS, base + offset));
  }
}
