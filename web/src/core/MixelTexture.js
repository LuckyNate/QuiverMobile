/**
 * MixelTexture — the Boxel brightness of a Mixel, one texel per step.
 *
 * The texture is a 3D grid that covers the Mixel: texel (x, y, z) stands
 * for the Planck box at (min + x * cellSize, min + y * cellSize, min +
 * z * cellSize). For a Mixel packed from the partition, cellSize is the
 * finest underlying octree cell size of the block, so every texel holds
 * the brightness of the Boxel stored at that Planck. When the grid would
 * be too large, cellSize doubles until it fits and each texel takes the
 * brightness at its corner Planck.
 *
 * `brightness` holds one integer in [200, 255] per texel, indexed
 * x + width * (y + height * z). The renderer samples the texel of the
 * Planck it draws, so each boxel face shows the brightness of the
 * underlying Boxel.
 */
import { MAX_BRIGHTNESS, MIN_BRIGHTNESS } from './Boxel.js';

export class MixelTexture {
  constructor(width, height, length, cellSize, brightness) {
    for (const value of [width, height, length, cellSize]) {
      if (!Number.isInteger(value) || value <= 0)
        throw new RangeError('Mixel texture grid and cell size must be positive integers');
    }
    if (!(brightness instanceof Uint8Array) || brightness.length !== width * height * length)
      throw new TypeError('Mixel texture brightness must be a Uint8Array with one entry per texel');
    for (const value of brightness) {
      if (value < MIN_BRIGHTNESS || value > MAX_BRIGHTNESS)
        throw new RangeError(`Mixel texture brightness must be in [${MIN_BRIGHTNESS}, ${MAX_BRIGHTNESS}]`);
    }
    this.width = width;
    this.height = height;
    this.length = length;
    this.cellSize = cellSize;
    this.brightness = brightness;
  }

  /** One texture filled with the same brightness in every texel. */
  static uniform(width, height, length, cellSize, brightness) {
    if (!Number.isInteger(brightness) || brightness < MIN_BRIGHTNESS || brightness > MAX_BRIGHTNESS)
      throw new RangeError(`Mixel texture brightness must be an integer in [${MIN_BRIGHTNESS}, ${MAX_BRIGHTNESS}]`);
    const values = new Uint8Array(width * height * length);
    values.fill(brightness);
    return new MixelTexture(width, height, length, cellSize, values);
  }

  /** Brightness texel of one texel coordinate. */
  at(x, y, z) {
    return this.brightness[x + this.width * (y + this.height * z)];
  }

  get texelCount() { return this.brightness.length; }

  equals(other) {
    if (!(other instanceof MixelTexture)
      || other.width !== this.width || other.height !== this.height || other.length !== this.length
      || other.cellSize !== this.cellSize || other.brightness.length !== this.brightness.length) return false;
    for (let index = 0; index < this.brightness.length; index++)
      if (this.brightness[index] !== other.brightness[index]) return false;
    return true;
  }
}
