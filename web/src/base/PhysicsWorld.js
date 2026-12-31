/**
 * PhysicsWorld — linear x/y/z motion and two-filter collision on the
 * fixed-address occupancy grid.
 *
 * A body is an axis-aligned box that moves in a straight line on each axis
 * at a steady velocity. Collision runs in filter order:
 *
 *   1. Coarse: only neighbour cells that are full (one occupancy bit) and
 *      ahead of the leading face the body is moving toward.
 *   2. Bounding boxes: skip unless the cell box and the body box overlap.
 *   3. Exact bump: clamp the body against the nearest blocking face, stop
 *      that axis and report one event (body, axis, cell).
 *
 * Only the thin slab the leading face sweeps through is visited, one ray at
 * a time, so the cost follows the distance moved, not the body volume.
 * A grounded body may step up a small ledge: if a horizontal move is blocked,
 * the smallest lift that clears the ledge is tried first. On the way down a
 * planted body probes below by its step height and snaps onto the floor, so
 * small drops keep it grounded.
 */
import { BOXEL_METRES } from './constants.js';

const EPSILON = 1e-7;
const NAMES = ['x', 'y', 'z'];
const HALVES = ['hx', 'hy', 'hz'];
const VELOCITIES = ['vx', 'vy', 'vz'];

/** A body: centre position, half extents and velocity in metres. */
export function createBody({
  x = 0, y = 0, z = 0,
  hx = 0.3, hy = 0.8, hz = 0.3,
  vx = 0, vy = 0, vz = 0,
  stepHeight = 0, tag = null
} = {}) {
  return { x, y, z, hx, hy, hz, vx, vy, vz, onGround: false, enabled: true, stepHeight, tag };
}

export class PhysicsWorld {
  constructor(store) {
    if (!store || typeof store.isFull !== 'function')
      throw new TypeError('PhysicsWorld needs an OccupancyStore');
    this.store = store;
    this.bodies = [];
    this.stats = { coarse: 0, exact: 0, bumps: 0 };
    this.scratch = [];
  }

  addBody(body) {
    this.bodies.push(body);
    return body;
  }

  removeBody(body) {
    const index = this.bodies.indexOf(body);
    if (index >= 0) this.bodies.splice(index, 1);
  }

  /** Advance every body by dt seconds. Returns the collision events. */
  step(dt) {
    const events = [];
    this.stats.coarse = 0;
    this.stats.exact = 0;
    this.stats.bumps = 0;
    if (!(dt > 0)) return events;
    for (const body of this.bodies) {
      if (!body.enabled) continue;
      const wasPlanted = body.onGround;
      body.onGround = false;
      this.#moveAxis(body, 0, body.vx * dt, 0, wasPlanted, events);
      this.#moveAxis(body, 2, body.vz * dt, 2, wasPlanted, events);
      const falling = body.vy <= 0;
      const hitY = this.#moveAxis(body, 1, body.vy * dt, 1, false, events);
      if (hitY) {
        if (falling) body.onGround = true;
        body.vy = 0;
      } else if (wasPlanted && body.vy <= 0 && body.stepHeight > 0) {
        // Stick to the ground on the way down: if the floor is within a step
        // height below, snap onto it instead of hopping off every 2 cm drop.
        this.scratch.length = 0;
        if (this.#sweep(body, 1, -body.stepHeight, this.scratch, true)) {
          body.vy = 0;
          body.onGround = true;
        }
      }
    }
    return events;
  }

  #moveAxis(body, axis, delta, moveAxis, canStep, events) {
    if (delta === 0) return false;
    const name = NAMES[axis];
    const start = body[name];
    if (!this.#sweep(body, axis, delta, events, true)) return false;
    if (moveAxis !== 1 && canStep && body.stepHeight > 0) {
      const baseY = body.y;
      const blocked = body[name];
      for (let lift = BOXEL_METRES; lift <= body.stepHeight + 1e-9; lift += BOXEL_METRES) {
        // Step up from the position before the wall so the move stays one
        // full step long, not the clamped part plus another step.
        body[name] = start;
        body.y = baseY + lift;
        if (!this.#sweep(body, axis, delta, null, false)) return false;
      }
      body.y = baseY;
      body[name] = blocked;
    }
    return true;
  }

  /**
   * Sweep the body's leading face along one axis by delta. On a block the
   * body is clamped against the nearest blocking face (when record is true)
   * and an event is reported. Returns true when blocked.
   */
  #sweep(body, axis, delta, events, record) {
    const name = NAMES[axis];
    const half = body[HALVES[axis]];
    const old = body[name];
    const target = old + delta;
    const oldMin = old - half;
    const oldMax = old + half;
    const newMin = target - half;
    const newMax = target + half;

    // Candidate slab: from the old leading face to the new leading face.
    const slabLo = delta > 0 ? oldMax - 2 * EPSILON : newMin;
    const slabHi = delta > 0 ? newMax : oldMin + 2 * EPSILON;

    const ext = [
      body.x - body.hx, body.y - body.hy, body.z - body.hz,
      body.x + body.hx, body.y + body.hy, body.z + body.hz
    ];
    const minC = [0, 0, 0];
    const maxC = [0, 0, 0];
    for (let a = 0; a < 3; a++) {
      const lo = a === axis ? slabLo : ext[a];
      const hi = a === axis ? slabHi : ext[a + 3];
      minC[a] = Math.floor((lo + EPSILON) / BOXEL_METRES);
      maxC[a] = Math.floor((hi - EPSILON) / BOXEL_METRES);
    }

    // Swept body box, for the bounding-box overlap filter.
    const boxLo = [ext[0], ext[1], ext[2]];
    const boxHi = [ext[3], ext[4], ext[5]];
    boxLo[axis] = Math.min(oldMin, newMin);
    boxHi[axis] = Math.max(oldMax, newMax);

    const other1 = (axis + 1) % 3;
    const other2 = (axis + 2) % 3;
    const direction = delta > 0 ? 1 : -1;
    const first = delta > 0 ? minC[axis] : maxC[axis];
    const last = delta > 0 ? maxC[axis] : minC[axis];
    const cell = [0, 0, 0];
    let face = null;
    let hitCell = null;

    for (let c2 = minC[other2]; c2 <= maxC[other2]; c2++) {
      for (let c1 = minC[other1]; c1 <= maxC[other1]; c1++) {
        // Walk this ray from the near side; the first bump is the nearest.
        for (let c0 = first; c0 !== last + direction; c0 += direction) {
          cell[axis] = c0;
          cell[other1] = c1;
          cell[other2] = c2;
          const cx = cell[0];
          const cy = cell[1];
          const cz = cell[2];

          // Filter 1 (coarse): binary occupancy, then convergence. The cell
          // is static, so converging means the body moves toward it.
          if (!this.store.isFull(cx, cy, cz)) continue;
          this.stats.coarse++;
          const cellMinX = cx * BOXEL_METRES;
          const cellMinY = cy * BOXEL_METRES;
          const cellMinZ = cz * BOXEL_METRES;
          const cellLo = axis === 0 ? cellMinX : axis === 1 ? cellMinY : cellMinZ;
          const cellHi = cellLo + BOXEL_METRES;
          if (delta > 0 ? cellHi <= oldMin + EPSILON : cellLo >= oldMax - EPSILON) continue;

          // Filter 2: the cell box and the body box already overlap.
          if (cellMinX + BOXEL_METRES <= boxLo[0] + EPSILON || cellMinX >= boxHi[0] - EPSILON) continue;
          if (cellMinY + BOXEL_METRES <= boxLo[1] + EPSILON || cellMinY >= boxHi[1] - EPSILON) continue;
          if (cellMinZ + BOXEL_METRES <= boxLo[2] + EPSILON || cellMinZ >= boxHi[2] - EPSILON) continue;
          this.stats.exact++;

          // Filter 3 (exact bump): keep the nearest blocking face.
          if (delta > 0) {
            if (face === null || cellLo < face) {
              face = cellLo;
              hitCell = [cx, cy, cz];
            }
          } else if (face === null || cellHi > face) {
            face = cellHi;
            hitCell = [cx, cy, cz];
          }
          break;
        }
      }
    }

    if (face === null) {
      body[name] = target;
      return false;
    }
    if (record) {
      const placed = delta > 0 ? face - half : face + half;
      body[name] = delta > 0
        ? Math.max(old, Math.min(target, placed))
        : Math.min(old, Math.max(target, placed));
      body[VELOCITIES[axis]] = 0;
      this.stats.bumps++;
      events.push({ body, axis: name, cell: hitCell, face });
    }
    return true;
  }
}
