/**
 * Planck — the atomic volume handle bound to a PlanckPartition.
 *
 * A Planck has one fixed integer address and one assigned Volume. The
 * address never moves; assigning a volume changes what lives at it.
 */
import { PLANCK_METRES, PLANCK_VOLUME_M3 } from './constants.js';
import { CellAddress } from './CellAddress.js';
import { Volume } from './Volume.js';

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

  /** The Volume currently assigned to this Planck. */
  get volume() { return this.partition.volumeAt(this.x, this.y, this.z); }
  get occupied() { return this.volume.isSolid; }

  /** Centre of this Planck in metres. */
  get centreMetres() {
    return {
      x: (this.x + 0.5) * PLANCK_METRES,
      y: (this.y + 0.5) * PLANCK_METRES,
      z: (this.z + 0.5) * PLANCK_METRES
    };
  }

  /** Assign a Volume to this Planck. */
  assign(volume) {
    if (!(volume instanceof Volume)) throw new TypeError('Planck assignment must be a Volume');
    this.partition.assignPlanck(this.x, this.y, this.z, volume);
    return this;
  }
}
