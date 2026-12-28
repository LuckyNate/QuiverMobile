/**
 * Mixel — the largest contiguous rectangular prism of similar material,
 * a block of 3D pixels.
 *
 * Material is the Boxel colour. A Mixel has one integer Planck address
 * (its minimum corner), 3D integer extents in Plancks (width on X, height
 * on Y, length on Z) and a texture that carries the brightness of the
 * underlying Boxels, matched per boxel face. Its half-open box is
 * [x, x + width) x [y, y + height) x [z, z + length).
 * A Mixel is a record of volume, not a mesh: it has no faces or surface.
 */
import { PLANCK_METRES, PLANCK_VOLUME_M3 } from './constants.js';
import { CellAddress } from './CellAddress.js';
import { MixelTexture } from './MixelTexture.js';

export class Mixel {
  constructor(address, width, height, length, colour, texture) {
    if (!(address instanceof CellAddress) || address.level !== 0)
      throw new TypeError('Mixel address must be a Planck CellAddress');
    for (const extent of [width, height, length]) {
      if (!Number.isInteger(extent) || extent <= 0)
        throw new RangeError('Mixel extents must be positive integers');
    }
    if (!Number.isInteger(colour) || colour < 0 || colour > 0xffffff)
      throw new RangeError('Mixel colour must be an integer in [0, 0xFFFFFF]');
    if (!(texture instanceof MixelTexture))
      throw new TypeError('Mixel texture must be a MixelTexture');
    const step = texture.cellSize;
    const covers = (extent, texels) => texels * step >= extent && (texels - 1) * step < extent;
    if (!covers(width, texture.width) || !covers(height, texture.height) || !covers(length, texture.length))
      throw new RangeError('Mixel texture must be the smallest grid that covers the Mixel extents');
    this.address = address;
    this.width = width;
    this.height = height;
    this.length = length;
    this.colour = colour;
    this.texture = texture;
    Object.freeze(this);
  }

  /** Build a Mixel from half-open Planck bounds. */
  static fromBounds(minX, minY, minZ, maxX, maxY, maxZ, colour, texture) {
    return new Mixel(
      CellAddress.planck(minX, minY, minZ),
      maxX - minX,
      maxY - minY,
      maxZ - minZ,
      colour,
      texture
    );
  }

  get x() { return this.address.x; }
  get y() { return this.address.y; }
  get z() { return this.address.z; }
  get minX() { return this.address.x; }
  get minY() { return this.address.y; }
  get minZ() { return this.address.z; }
  get maxX() { return this.address.x + this.width; }
  get maxY() { return this.address.y + this.height; }
  get maxZ() { return this.address.z + this.length; }

  /** Number of Plancks this prism covers. */
  get planckCount() { return this.width * this.height * this.length; }
  get volumeM3() { return this.planckCount * PLANCK_VOLUME_M3; }

  /** Extent in metres on each axis. */
  get extentMetres() {
    return {
      width: this.width * PLANCK_METRES,
      height: this.height * PLANCK_METRES,
      length: this.length * PLANCK_METRES
    };
  }

  /** True when these integer Planck coordinates lie inside the prism. */
  contains(x, y, z) {
    return x >= this.minX && x < this.maxX
      && y >= this.minY && y < this.maxY
      && z >= this.minZ && z < this.maxZ;
  }

  /** Brightness of the underlying Boxel at one Planck inside this Mixel. */
  brightnessAt(x, y, z) {
    if (!this.contains(x, y, z)) throw new RangeError('Planck address is outside this Mixel');
    const size = this.texture.cellSize;
    const texel = (offset, count) => Math.min(count - 1, Math.floor(offset / size));
    return this.texture.at(
      texel(x - this.minX, this.texture.width),
      texel(y - this.minY, this.texture.height),
      texel(z - this.minZ, this.texture.length)
    );
  }

  equals(other) {
    return other instanceof Mixel
      && other.address.equals(this.address)
      && other.width === this.width
      && other.height === this.height
      && other.length === this.length
      && other.colour === this.colour
      && other.texture.equals(this.texture);
  }
}
