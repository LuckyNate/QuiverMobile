/**
 * Mixel — a contiguous rectangular prism of Boxels of the same material.
 *
 * A Mixel is made of many Boxels that share one PBR material (for now one
 * colour). It has one Planck address (its minimum corner), that colour and
 * x, y, z extents in Plancks: width on X, height on Y and length on Z.
 * Its half-open box is [x, x + width) x [y, y + height) x [z, z + length).
 * Mixels greedily take the largest volumes of the Boxel grid so the fewest
 * Mixels are drawn. The smallest Mixel is a single leftover Boxel. A Mixel
 * is a volume of colour, with no albedo texture and no triangle surface.
 */
import { PLANCK_METRES, PLANCK_VOLUME_M3 } from './constants.js';
import { CellAddress } from './CellAddress.js';

export class Mixel {
  constructor(address, width, height, length, colour) {
    if (!(address instanceof CellAddress) || address.level !== 0)
      throw new TypeError('Mixel address must be a Planck CellAddress');
    for (const extent of [width, height, length]) {
      if (!Number.isInteger(extent) || extent <= 0)
        throw new RangeError('Mixel extents must be positive integers');
    }
    if (!Number.isInteger(colour) || colour < 0 || colour > 0xffffff)
      throw new RangeError('Mixel colour must be an integer in [0, 0xFFFFFF]');
    this.address = address;
    this.width = width;
    this.height = height;
    this.length = length;
    this.colour = colour;
    Object.freeze(this);
  }

  /** Build a Mixel from half-open Planck bounds. */
  static fromBounds(minX, minY, minZ, maxX, maxY, maxZ, colour) {
    return new Mixel(
      CellAddress.planck(minX, minY, minZ),
      maxX - minX,
      maxY - minY,
      maxZ - minZ,
      colour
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

  equals(other) {
    return other instanceof Mixel
      && other.address.equals(this.address)
      && other.width === this.width
      && other.height === this.height
      && other.length === this.length
      && other.colour === this.colour;
  }
}
