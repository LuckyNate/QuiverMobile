/**
 * Inspector — tap query against the shared World.
 *
 * Walks the ray with the shared World's flattened hierarchical traversal
 * (`world.raycast`) and checks the water volume first, like the working
 * sandbox tap inspector. Hits resolve from the shared World and water volume,
 * not from a view batch copy:
 *
 *   water hit   the water volume is wet at the Planck
 *   Mixel hit   the Planck is occupied in the World; the owning Mixel record
 *               and its registry material come from the same partition
 *
 * It calls `world.occupiedAt`, `world.mixelAt` and `world.materialAt`, so the
 * inspected Planck is exactly the Planck solidity and collision see. The
 * result is a plain hit record plus the same text the sandbox shows.
 */
import {PERIOD, PER_METER, wrap} from '../core/planck.js';

export class Inspector {
  /**
   * @param {object} options
   * @param {object} options.world World that owns the shared partition
   * @param {object} options.camera camera used to unproject screen points
   * @param {object} [options.water] water volume for water hits
   * @param {number} [options.start=0.04] ray start distance in metres
   * @param {number} [options.step=0.035] ray step in metres
   * @param {number} [options.reach=24] ray reach in metres
   */
  constructor({world, camera, water = null, start = 0.04, step = 0.035, reach = 24} = {}) {
    if (!world || typeof world.raycast !== 'function' || typeof world.mixelAt !== 'function')
      throw new TypeError('Inspector needs a World');
    if (!camera || !camera.position || typeof camera.updateMatrixWorld !== 'function')
      throw new TypeError('Inspector needs a camera');
    this.world = world;
    this.camera = camera;
    this.water = water;
    this.start = start;
    this.step = step;
    this.reach = reach;
  }

  /** Unit ray direction through normalised device coordinates. */
  direction(ndcX, ndcY) {
    const camera = this.camera;
    camera.updateMatrixWorld();
    const dir = camera.position.clone();
    dir.set(ndcX, ndcY, 0.5).unproject(camera).sub(camera.position).normalize();
    return dir;
  }

  /**
   * March one ray from `origin` (player position in metres) and return the
   * first hit record, or null.
   *
   * @returns {null|{type:'water',x:number,y:number,z:number,amount:number,material:*}
   *   |{type:'mixel',x:number,y:number,z:number,mixel:object,material:*}}
   */
  pick(ndcX, ndcY, origin) {
    const dir = this.direction(ndcX, ndcY);
    const hit = this.world.raycast(
      {x: origin.x * PER_METER, y: origin.y * PER_METER, z: origin.z * PER_METER},
      dir,
      {start: this.start * PER_METER, reach: this.reach * PER_METER}
    );
    // Water is a column volume, not only Mixels in the World: sample it first
    // and do not look past the world hit by more than one sample.
    if (this.water) {
      const limit = hit ? Math.min(this.reach, hit.distance / PER_METER + this.step) : this.reach;
      for (let d = this.start; d < limit; d += this.step) {
        const a = wrap(Math.floor((origin.x + dir.x * d) * PER_METER), PERIOD);
        const b = Math.floor((origin.y + dir.y * d) * PER_METER);
        const c = wrap(Math.floor((origin.z + dir.z * d) * PER_METER), PERIOD);
        if (this.water.occupied(a, b, c)) {
          return {
            type: 'water', x: a, y: b, z: c, amount: this.water.amount(a, b, c),
            material: this.world.materials?.get?.('water') ?? null
          };
        }
      }
    }
    if (!hit || !hit.mixel) return null;
    return {
      type: 'mixel', x: hit.x, y: hit.y, z: hit.z,
      mixel: hit.mixel, material: hit.material
    };
  }

  /** Format a hit record for the HUD hint. */
  describe(hit) {
    if (!hit) return 'Tap nearby terrain to inspect a MIXEL';
    if (hit.type === 'water') return `Water [${hit.x}, ${hit.y}, ${hit.z}] · ${hit.amount}`;
    const m = hit.mixel;
    return `MIXEL [${m.x}, ${m.y}, ${m.z}] · ${m.w} × ${m.h} × ${m.l} P · ${m.volume} Plancks`;
  }

  /** Pick and format in one call. */
  inspect(ndcX, ndcY, origin) {
    return this.describe(this.pick(ndcX, ndcY, origin));
  }
}
