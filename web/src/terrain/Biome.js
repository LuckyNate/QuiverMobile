/**
 * Biome — the seeded heightmap recipe for a terrain biome.
 *
 * Every parameter is a plain property, so biomes are quick to iterate:
 *   name                     label of the biome
 *   minHeight, maxHeight     lowest and highest ground surface, in Plancks
 *   elevation (0..1)         where the mean ground sits in the height range
 *   relief (0..1)            how much of the height range the noise spans
 *   featureSize              Planck width of the main hills
 *   octaves, persistence, lacunarity   fractal noise detail
 *   groundCoverDepth         Planck thickness of the ground cover layer
 *   groundCoverColour, groundCoverBrightness   surface material
 *   undergroundColour, undergroundBrightness   material under the cover
 *   brightnessVariance       Boxel brightness spread around the cover base
 *
 * Heights are a continuous seeded random heightmap in whole Plancks. Several
 * octaves of noise add landforms at smaller scales down to a few Plancks, so
 * the ground stays smooth and detailed.
 *
 * Every occupied Planck holds a Boxel, a 3D pixel with a colour and a
 * brightness. A cover Boxel on the surface takes the cover colour and its
 * own seeded brightness around groundCoverBrightness, so each pixel of the
 * ground has its own shade. The underground Boxels share the underground
 * colour and brightness. Later biomes extend this class and override
 * heightAt or boxelAt.
 */
import { Boxel, MAX_BRIGHTNESS, MIN_BRIGHTNESS } from '../core/Boxel.js';
import { hashIntegers } from '../core/SeededRandom.js';

const DEFAULTS = Object.freeze({
  name: 'Biome',
  minHeight: 24,
  maxHeight: 360,
  elevation: 0.4,
  relief: 0.85,
  featureSize: 6144,
  octaves: 5,
  persistence: 0.5,
  lacunarity: 2,
  groundCoverDepth: 16,
  groundCoverColour: 0x4f7a3c,
  groundCoverBrightness: 240,
  undergroundColour: 0x5b4636,
  undergroundBrightness: 214,
  brightnessVariance: 6
});

const inRange = (value, min, max) => typeof value === 'number' && value >= min && value <= max;
const clampBrightness = value => Math.min(MAX_BRIGHTNESS, Math.max(MIN_BRIGHTNESS, Math.round(value)));
const boxels = new Map();
const boxelKey = (colour, brightness) => colour * 256 + brightness;

/** One shared immutable Boxel for a colour and brightness pair. */
function boxelFor(colour, brightness) {
  const key = boxelKey(colour, brightness);
  let boxel = boxels.get(key);
  if (!boxel) {
    boxel = new Boxel(colour, brightness);
    boxels.set(key, boxel);
  }
  return boxel;
}

export class Biome {
  #fractal;

  constructor(parameters = {}) {
    const p = { ...DEFAULTS, ...parameters };
    if (typeof p.name !== 'string' || p.name.length === 0)
      throw new TypeError('Biome name must be a non-empty string');
    for (const key of ['minHeight', 'maxHeight', 'groundCoverDepth']) {
      if (!Number.isInteger(p[key]) || p[key] < 0)
        throw new RangeError(`Biome ${key} must be a non-negative integer`);
    }
    if (p.maxHeight < 1)
      throw new RangeError('Biome maxHeight must be at least one Planck');
    if (p.maxHeight < p.minHeight)
      throw new RangeError('Biome maxHeight must be at least minHeight');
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
    this.#fractal = Object.freeze({
      octaves: p.octaves,
      persistence: p.persistence,
      lacunarity: p.lacunarity
    });
  }

  /**
   * Top ground height in whole Plancks at the Planck column (x, z). The
   * seeded fractal noise layers several scales of hills and small bumps;
   * elevation shifts it, relief scales it, and the result clamps to
   * [minHeight, maxHeight].
   */
  heightAt(x, z, noise) {
    const n = noise.fractal(x / this.featureSize, z / this.featureSize, this.#fractal);
    const t = Math.min(1, Math.max(0, this.elevation + n * this.relief));
    const raw = this.minHeight + t * (this.maxHeight - this.minHeight);
    const height = Math.round(raw);
    return Math.min(this.maxHeight, Math.max(this.minHeight, height));
  }

  /**
   * Boxel of the Planck (x, y, z) in a terrain column whose top is height.
   * A cover Boxel takes the ground cover colour and its own seeded brightness
   * around groundCoverBrightness; underground Boxels share the underground
   * colour and brightness.
   */
  boxelAt(x, y, z, height, seed = 0) {
    if (y >= height - this.groundCoverDepth) {
      const base = this.groundCoverBrightness;
      if (this.brightnessVariance === 0) return boxelFor(this.groundCoverColour, base);
      const roll = hashIntegers(seed, x, y, z) / 4294967296;
      const offset = Math.round((roll * 2 - 1) * this.brightnessVariance);
      return boxelFor(this.groundCoverColour, clampBrightness(base + offset));
    }
    return boxelFor(this.undergroundColour, this.undergroundBrightness);
  }
}
