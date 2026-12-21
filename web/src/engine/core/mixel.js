/**
 * Mixel — a greedy rectangular prism of occupied Plancks.
 *
 * A Planck is the atomic volume. A Mixel is an occupant record over a
 * rectangular set of Plancks:
 *
 *   - PL address (x, y, z): the minimum corner, in integer Planck coordinates.
 *   - Three positive integer extents (w, h, l) along PL X, Y and Z.
 *   - An occupant: the material properties shared by every covered Planck.
 *
 * Bounds follow half-open integer addressing:
 *
 *   x <= px < x + w,   y <= py < y + h,   z <= pz < z + l
 *
 * The maximum corner (x + w, y + h, z + l) is exclusive. A Mixel at
 * (62, 2, 9) with extents (4, 4, 4) covers addresses 62..65 on X and crosses
 * the chunk boundary at 64 without splitting; a chunk is a partition, not a
 * shape constraint. Two Mixels that meet at a face share no Planck.
 *
 * Volume is w * h * l Plancks. At PER_METER = 10 PL/m the physical size is
 * (w, h, l) / 10 metres per axis and the volume is w * h * l / 1000 m^3.
 *
 * A Mixel is NOT a container and NOT a mesh. It has no boundary faces of its
 * own and no ownership of the space around it. It says only that the Plancks
 * inside its bounds are occupied by its occupant. Neighbouring Mixels form one
 * contiguous body. The greedy packer emits maximal-volume prisms; a valid
 * packing covers every occupied Planck exactly once and leaves every empty
 * Planck uncovered. Moving matter changes which Plancks are occupied and
 * which Mixels exist; it never moves the address grid.
 *
 * There is no shape tag, cube pass or square constraint: (1, 1, 1), (4, 4, 4)
 * and (133, 10, 240) are all valid extents.
 */
import {PER_METER} from './planck.js';

const positiveInteger = v => Number.isInteger(v) && v > 0;

export class Mixel {
  /**
   * @param {number} x integer minimum PL address on X
   * @param {number} y integer minimum PL address on Y
   * @param {number} z integer minimum PL address on Z
   * @param {number} w positive integer extent on X, in Plancks
   * @param {number} h positive integer extent on Y, in Plancks
   * @param {number} l positive integer extent on Z, in Plancks
   * @param {*} occupant material record or provider shared by covered Plancks
   */
  constructor(x, y, z, w, h, l, occupant = null) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
      throw new TypeError('Mixel address must be integers');
    if (!positiveInteger(w) || !positiveInteger(h) || !positiveInteger(l))
      throw new RangeError('Mixel extents must be positive integers');
    this.x = x; this.y = y; this.z = z;
    this.w = w; this.h = h; this.l = l;
    this.occupant = occupant;
    Object.freeze(this);
  }

  /** Exclusive maximum corner coordinates. */
  get maxX() { return this.x + this.w; }
  get maxY() { return this.y + this.h; }
  get maxZ() { return this.z + this.l; }

  /** Occupied volume in Plancks. */
  get volume() { return this.w * this.h * this.l; }

  /** Physical extents in metres (x, y, z). */
  get meters() { return {x: this.w / PER_METER, y: this.h / PER_METER, z: this.l / PER_METER}; }

  /**
   * True when a Planck (or any {x, y, z} address) lies inside the half-open
   * bounds of this Mixel.
   */
  contains(planck) {
    return !!planck &&
      planck.x >= this.x && planck.x < this.maxX &&
      planck.y >= this.y && planck.y < this.maxY &&
      planck.z >= this.z && planck.z < this.maxZ;
  }

  /**
   * Occupant query: returns the occupant when the Planck is inside this Mixel,
   * otherwise null. (The partition decides which Mixel owns an occupied PL.)
   */
  occupantAt(planck) {
    return this.contains(planck) ? this.occupant : null;
  }

  /**
   * True when two Mixels share at least one Planck. Face, edge and corner
   * contact without shared volume returns false (half-open bounds).
   */
  intersects(other) {
    return !!other &&
      this.x < other.maxX && other.x < this.maxX &&
      this.y < other.maxY && other.y < this.maxY &&
      this.z < other.maxZ && other.z < this.maxZ;
  }

  toString() {
    return `MIXEL(${this.x}, ${this.y}, ${this.z} | ${this.w}x${this.h}x${this.l})`;
  }
}
