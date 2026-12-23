/**
 * Player — movement and ground contact on the shared World.
 *
 * The player is a point with an eye height, a small swept footprint radius and
 * a vertical velocity. It keeps no terrain copy and no collider copy: the
 * ground under the footprint is found by asking the shared fixed octree for
 * the highest solid Planck in each sampled column (`world.topSolidAt`), so
 * non-solid water in the same tree is never treated as ground and physical
 * solidity reads the same tree as rendering and material collision. Walking,
 * jumping, flying and the axis-separated wall check keep the working sandbox
 * behaviour and constants:
 *
 *   eye 1.65 m, head room 0.15 m, footprint radius 0.25 m
 *   walk 6 m/s, fly 14 m/s, gravity 9.81 m/s^2, jump 5.2 m/s
 *   step-up 0.41 m when grounded and walking
 *
 * Position (x, y, z) is in metres with y at eye height. X and Z wrap over the
 * 1000 m period; Y is clamped between the ground and the ceiling. `step`
 * returns the seam names crossed in that step so the shell can show the same
 * wrap hint as the working sandbox. `waterBody` holds the Planck-unit body
 * record for the water solver, in the same shape the working bridge sends.
 */
import {PER_METER, PERIOD, LIMIT, wrap} from '../core/planck.js';

/** Eye height above the feet, in metres. */
export const EYE = 1.65;
/** Head room kept below the ceiling, in metres. */
export const HEAD = .15;
/** Horizontal footprint radius for ground support, in metres. */
export const RADIUS = .25;
/** World horizontal size in metres. */
export const SIZE = PERIOD / PER_METER;
/** Ceiling height in metres. */
export const CEILING = LIMIT / PER_METER;
/** Home look yaw in radians (facing the seam corner). */
export const HOME_YAW = -3 * Math.PI / 4;

const clamp = (n, a, b) => Math.max(a, Math.min(n, b));

export class Player {
  /**
   * @param {object} options
   * @param {object} options.world World that answers column solidity
   */
  constructor({world} = {}) {
    if (!world || typeof world.occupiedAt !== 'function' || typeof world.topSolidAt !== 'function')
      throw new TypeError('Player needs a World with solidity queries');
    this.world = world;
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this.yaw = 0;
    this.pitch = 0;
    this.vy = 0;
    this.flying = false;
    this.grounded = false;
    this.waterBody = null;
    this.home();
  }

  /** Return to the home corner and walk stance, like the working sandbox. */
  home() {
    this.x = this.z = SIZE - 3;
    this.yaw = HOME_YAW;
    this.pitch = -.24;
    this.grounded = true;
    this.flying = false;
    this.vy = 0;
    this.y = this.floor(this.x, this.z) + EYE;
    this.waterBody = null;
    return this;
  }

  /**
   * Surface height in Plancks at one horizontal Planck column: the top of the
   * highest solid Planck read from the shared World, or -LIMIT when the
   * column holds no solid matter. The legacy terrain height equals this for
   * terrain stored as full Mixels, and water above it is skipped.
   */
  column(x, z) {
    const top = this.world.topSolidAt(x, z);
    return top === null ? -LIMIT : top + 1;
  }

  /**
   * Ground surface height in metres under the swept footprint: the highest
   * surface over a Planck grid of the footprint circle wins. Columns are
   * sampled every 10 cm (`STEP = PER_METER / 10`, one Planck at the 10 cm
   * Planck), which keeps the per-frame ground check cheap over the 0.25 m
   * footprint.
   */
  floor(x, z) {
    let top = -LIMIT;
    const STEP = Math.max(1, Math.round(PER_METER / 10));
    const i0 = Math.floor((x - RADIUS) * PER_METER), i1 = Math.floor((x + RADIUS) * PER_METER);
    const j0 = Math.floor((z - RADIUS) * PER_METER), j1 = Math.floor((z + RADIUS) * PER_METER);
    const sample = (i, j) => {
      const dx = x - clamp(x, i / PER_METER, (i + 1) / PER_METER);
      const dz = z - clamp(z, j / PER_METER, (j + 1) / PER_METER);
      if (dx * dx + dz * dz <= RADIUS * RADIUS) top = Math.max(top, this.column(i, j));
    };
    for (let i = i0; i <= i1; i += STEP) {
      for (let j = j0; j < j1; j += STEP) sample(i, j);
      sample(i, j1);
    }
    if ((i1 - i0) % STEP) for (let j = j0; j <= j1; j += STEP) sample(i1, j);
    return top / PER_METER;
  }

  /** Apply a pointer drag look delta in pixels. */
  look(dx, dy) {
    this.yaw -= dx * .005;
    this.pitch = clamp(this.pitch - dy * .005, -1.56, 1.56);
    return this;
  }

  /** Jump when standing on the ground and not flying. */
  jump() {
    if (!this.flying && this.grounded) {
      this.vy = 5.2;
      this.grounded = false;
    }
    return this;
  }

  /** Turn walking or flying on or off; vertical velocity resets. */
  flight(on) {
    this.flying = Boolean(on);
    this.vy = 0;
    return this;
  }

  /**
   * Advance one substep with a controls input snapshot:
   *   moveX, moveZ    joystick axes
   *   strafe          D - A
   *   advance         S - W
   *   turn            ArrowLeft - ArrowRight
   *   tilt            ArrowUp - ArrowDown
   *   rise            (up, Space, E) - (down, Shift, Q)
   * @returns {string[]} seam names crossed in this step ('X', 'Z')
   */
  step(dt, input = {}) {
    const moveX = input.moveX ?? 0, moveZ = input.moveZ ?? 0;
    this.yaw += (input.turn ?? 0) * dt * 1.8;
    this.pitch = clamp(this.pitch + (input.tilt ?? 0) * dt * 1.5, -1.56, 1.56);
    const ax = moveX + (input.strafe ?? 0), az = moveZ + (input.advance ?? 0);
    const speed = (this.flying ? 14 : 6) * dt / Math.max(1, Math.hypot(ax, az));
    const dx = (ax * Math.cos(this.yaw) + az * Math.sin(this.yaw)) * speed;
    const dz = (az * Math.cos(this.yaw) - ax * Math.sin(this.yaw)) * speed;
    const beforeX = this.x, beforeZ = this.z, beforeY = this.y;
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) * PER_METER));
    for (let i = 0; i < n; i++) {
      const limit = this.y - EYE + (!this.flying && this.grounded ? .41 : .001);
      if (this.floor(this.x + dx / n, this.z) <= limit) this.x = wrap(this.x + dx / n, SIZE);
      if (this.floor(this.x, this.z + dz / n) <= limit) this.z = wrap(this.z + dz / n, SIZE);
    }
    const seam = [Math.abs(beforeX - this.x) > SIZE / 2 ? 'X' : '', Math.abs(beforeZ - this.z) > SIZE / 2 ? 'Z' : '']
      .filter(Boolean);
    if (this.flying) this.vy = 10 * (input.rise ?? 0);
    else this.vy -= 9.81 * dt;
    const floor = this.floor(this.x, this.z) + EYE;
    this.y = clamp(this.y + this.vy * dt, floor, CEILING - HEAD);
    this.grounded = this.y <= floor + .00001;
    if (this.grounded || this.y >= CEILING - HEAD) this.vy = 0;
    this.waterBody = {
      x: Math.floor(this.x * PER_METER), z: Math.floor(this.z * PER_METER),
      feet: (this.y - EYE) * PER_METER, radius: RADIUS * PER_METER,
      vx: (wrap(this.x - beforeX + SIZE / 2, SIZE) - SIZE / 2) * PER_METER / dt,
      vz: (wrap(this.z - beforeZ + SIZE / 2, SIZE) - SIZE / 2) * PER_METER / dt,
      vy: (this.y - beforeY) * PER_METER / dt
    };
    return seam;
  }

  /**
   * Advance a frame of `dt` seconds in 1/60 s substeps, like the working
   * sandbox frame loop. Returns the seam names crossed by the last substep.
   */
  advance(dt, input = {}) {
    const n = Math.ceil(dt * 60);
    let seam = [];
    for (let i = 0; i < n; i++) seam = this.step(dt / n, input);
    return seam;
  }
}
