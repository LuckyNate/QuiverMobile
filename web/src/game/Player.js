/**
 * Player — the third-person character body that walks on the terrain.
 *
 * The body is a metre-scale upright box tested against the Planck partition.
 * It steps up one terrain terrace at a time, falls under gravity, and jumps.
 * Animation and facing follow the measured movement each update.
 */
import { PLANCK_METRES } from '../core/constants.js';

export const PLAYER_HEIGHT_METRES = 1.76;
export const PLAYER_RADIUS_METRES = 0.32;
export const STEP_HEIGHT_METRES = 1.05;
export const WALK_SPEED_METRES_PER_SECOND = 3.3;
export const RUN_SPEED_METRES_PER_SECOND = 5.35;
export const JUMP_SPEED_METRES_PER_SECOND = 4.4;
export const GRAVITY_METRES_PER_SECOND2 = 9.8;

const GROUND_SCAN_TOP = 1024;
const EPSILON = 1e-4;

const wrapAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

export class Player {
  constructor(partition) {
    this.partition = partition;
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this.vy = 0;
    this.grounded = false;
    this.facing = 0;
    this.speed = 0;
  }

  /** Put the body on the terrain surface at (x, z). */
  spawn(x, z, facing = 0) {
    this.x = x;
    this.z = z;
    this.y = this.groundAt(x, z);
    this.vy = 0;
    this.grounded = true;
    this.facing = wrapAngle(facing);
    this.speed = 0;
    return this;
  }

  /** Top surface height in metres of the terrain column under (x, z). */
  groundAt(x, z) {
    const px = Math.floor(x / PLANCK_METRES);
    const pz = Math.floor(z / PLANCK_METRES);
    for (let py = GROUND_SCAN_TOP; py >= 0; py--) {
      if (this.partition.isOccupied(px, py, pz)) return (py + 1) * PLANCK_METRES;
    }
    return 0;
  }

  /**
   * Advance one step. `input` has world-space direction (x, z), `run`, and
   * `jump` (queued on press, consumed here).
   */
  update(deltaSeconds, { x = 0, z = 0, run = false, jump = false } = {}) {
    const dt = Math.max(0, deltaSeconds);
    if (dt === 0) return;

    const magnitude = Math.hypot(x, z);
    let dirX = 0;
    let dirZ = 0;
    if (magnitude > 0.05) {
      const scale = Math.max(1, magnitude);
      dirX = x / scale;
      dirZ = z / scale;
    }

    const wasGrounded = this.grounded;
    const beforeX = this.x;
    const beforeZ = this.z;

    if (jump && wasGrounded) {
      this.vy = JUMP_SPEED_METRES_PER_SECOND;
      this.grounded = false;
    }

    const speed = run ? RUN_SPEED_METRES_PER_SECOND : WALK_SPEED_METRES_PER_SECOND;
    const allowStep = wasGrounded && this.vy <= 0;
    this.#axisMove('x', dirX * speed * dt, allowStep);
    this.#axisMove('z', dirZ * speed * dt, allowStep);

    this.vy -= GRAVITY_METRES_PER_SECOND2 * dt;
    const movingDown = this.vy <= 0;
    let hit = this.#moveVertical(this.vy * dt);
    this.grounded = movingDown && hit;

    if (!this.grounded && wasGrounded && movingDown && this.vy < 0) {
      // A small downward probe keeps the body planted while walking down
      // gentle terrain changes.
      const slack = -Math.min(0.3, Math.hypot(this.x - beforeX, this.z - beforeZ) * 1.4 + 0.03);
      hit = this.#moveVertical(slack);
      if (hit) {
        this.grounded = true;
        this.vy = 0;
      }
    }

    const moved = Math.hypot(this.x - beforeX, this.z - beforeZ) / dt;
    this.speed = moved;
    if (moved > 0.06) {
      const targetFacing = Math.atan2(this.x - beforeX, this.z - beforeZ);
      const turn = wrapAngle(targetFacing - this.facing);
      this.facing = wrapAngle(this.facing + turn * Math.min(1, dt * 14));
    }
  }

  /** True when the body box overlaps any occupied Planck. */
  #collides(x, y, z) {
    const minX = Math.floor((x - PLAYER_RADIUS_METRES) / PLANCK_METRES);
    const maxX = Math.ceil((x + PLAYER_RADIUS_METRES) / PLANCK_METRES);
    const minY = Math.floor(y / PLANCK_METRES + EPSILON);
    const maxY = Math.ceil((y + PLAYER_HEIGHT_METRES) / PLANCK_METRES - EPSILON);
    const minZ = Math.floor((z - PLAYER_RADIUS_METRES) / PLANCK_METRES);
    const maxZ = Math.ceil((z + PLAYER_RADIUS_METRES) / PLANCK_METRES);
    for (let pz = minZ; pz < maxZ; pz++) {
      for (let py = minY; py < maxY; py++) {
        for (let px = minX; px < maxX; px++) {
          if (this.partition.isOccupied(px, py, pz)) return true;
        }
      }
    }
    return false;
  }

  #axisMove(axis, delta, allowStep) {
    if (!delta) return;
    const old = this[axis];
    this[axis] = old + delta;
    if (!this.#collides(this.x, this.y, this.z)) return;

    if (allowStep) {
      const oldY = this.y;
      const lift = STEP_HEIGHT_METRES + 0.02;
      this.y = oldY + lift;
      if (!this.#collides(this.x, this.y, this.z)) {
        let low = 0;
        let high = lift;
        for (let i = 0; i < 14; i++) {
          const mid = (low + high) / 2;
          this.y = oldY + mid;
          if (this.#collides(this.x, this.y, this.z)) low = mid;
          else high = mid;
        }
        this.y = oldY + high;
        return;
      }
      this.y = oldY;
    }

    this[axis] = old;
    let low = 0;
    let high = 1;
    for (let i = 0; i < 12; i++) {
      const mid = (low + high) / 2;
      this[axis] = old + delta * mid;
      if (this.#collides(this.x, this.y, this.z)) high = mid;
      else low = mid;
    }
    this[axis] = old + delta * low;
  }

  #moveVertical(delta) {
    const oldY = this.y;
    this.y = oldY + delta;
    if (!this.#collides(this.x, this.y, this.z)) return false;
    let low = 0;
    let high = 1;
    for (let i = 0; i < 14; i++) {
      const mid = (low + high) / 2;
      this.y = oldY + delta * mid;
      if (this.#collides(this.x, this.y, this.z)) high = mid;
      else low = mid;
    }
    this.y = oldY + delta * low;
    this.vy = 0;
    return true;
  }
}
