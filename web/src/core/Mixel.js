/**
 * Mixel — a greedy contiguous rectangular prism of occupied Plancks that
 * share one Boxel (one colour and one brightness), a 3D block of pixels.
 *
 * A Mixel is one address (the minimum corner Planck) plus 3D integer
 * extents in Plancks: width on X, height on Y, length on Z. Its half-open
 * box is [x, x + width) x [y, y + height) x [z, z + length).
 * A Mixel is a record of volume, not a mesh: it has no faces or surface.
 */
import { PLANCK_METRES, PLANCK_VOLUME_M3 } from './constants.js';
import { CellAddress } from './CellAddress.js';
import { Boxel } from './Boxel.js';

export class Mixel {
  constructor(address, width, height, length, boxel) {
    if (!(address instanceof CellAddress) || address.level !== 0)
      throw new TypeError('Mixel address must be a Planck CellAddress');
    for (const extent of [width, height, length]) {
      if (!Number.isInteger(extent) || extent <= 0)
        throw new RangeError('Mixel extents must be positive integers');
    }
    if (!(boxel instanceof Boxel)) throw new TypeError('Mixel material must be a Boxel');
    this.address = address;
    this.width = width;
    this.height = height;
    this.length = length;
    this.boxel = boxel;
    Object.freeze(this);
  }

  /** Build a Mixel from half-open Planck bounds. */
  static fromBounds(minX, minY, minZ, maxX, maxY, maxZ, boxel) {
    return new Mixel(
      CellAddress.planck(minX, minY, minZ),
      maxX - minX,
      maxY - minY,
      maxZ - minZ,
      boxel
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
      && other.boxel.equals(this.boxel);
  }
}
