/**
 * Planck — the atomic volume handle bound to a PlanckPartition.
 *
 * A Planck has one fixed integer address. When it is occupied it holds
 * one Boxel, the filled volume of the Planck. The address never moves;
 * assigning a Boxel changes what lives at it.
 */
import { PLANCK_METRES, PLANCK_VOLUME_M3 } from './constants.js';
import { CellAddress } from './CellAddress.js';
import { Boxel } from './Boxel.js';

export class Planck {
  static EDGE_METRES = PLANCK_METRES;
  static VOLUME_M3 = PLANCK_VOLUME_M3;

  constructor(partition, x, y, z) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
      throw new TypeError('Planck address must be integers');
    this.partition = partition;
    this.address = CellAddress.planck(x, y, z);
  }

  get x() { return this.address.x; }
  get y() { return this.address.y; }
  get z() { return this.address.z; }

  /** The Boxel that fills this Planck, or null when the Planck is empty. */
  get boxel() { return this.partition.boxelAt(this.x, this.y, this.z); }
  get occupied() { return this.boxel !== null; }

  /** Centre of this Planck in metres. */
  get centreMetres() {
    return {
      x: (this.x + 0.5) * PLANCK_METRES,
      y: (this.y + 0.5) * PLANCK_METRES,
      z: (this.z + 0.5) * PLANCK_METRES
    };
  }

  /** Fill this Planck with a Boxel, or pass null to make it empty. */
  assign(boxel) {
    if (boxel !== null && !(boxel instanceof Boxel))
      throw new TypeError('Planck assignment must be a Boxel or null');
    this.partition.assignPlanck(this.x, this.y, this.z, boxel);
    return this;
  }

  /** Make this Planck empty. */
  clear() {
    return this.assign(null);
  }
}
