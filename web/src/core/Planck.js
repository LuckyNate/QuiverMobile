/**
 * Planck — one atomic address of the world grid.
 *
 * A Planck has two attributes: its address and one occupancy bit.
 * `occupied` is false when nothing fills it and true when a Boxel fills it.
 * A Planck has no colour and no material: the Boxel that fills an occupied
 * Planck is the PBR matter, and the Mixel is the prism of those Boxels.
 */
import { CellAddress } from './CellAddress.js';

export class Planck {
  constructor(address, occupied = false) {
    if (!(address instanceof CellAddress) || address.level !== 0)
      throw new TypeError('Planck address must be a level 0 CellAddress');
    if (typeof occupied !== 'boolean')
      throw new TypeError('Planck occupancy must be a boolean bit');
    this.address = address;
    this.occupied = occupied;
  }

  /** The Planck at integer world coordinates, with its occupancy bit. */
  static at(x, y, z, occupied = false) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
      throw new TypeError('Planck address must be integers');
    return new Planck(CellAddress.planck(x, y, z), occupied);
  }

  get x() { return this.address.x; }
  get y() { return this.address.y; }
  get z() { return this.address.z; }

  equals(other) {
    return other instanceof Planck
      && other.occupied === this.occupied
      && other.address.equals(this.address);
  }
}
