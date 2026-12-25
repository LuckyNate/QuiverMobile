/**
 * BoxelPlayer — first-person movement on the cubic-pixel world.
 *
 * Feet stand on the highest solid boxel under the 0.25 m footprint, so the
 * player walks over the hills and ridges of the terrain curve. Movement
 * numbers are the simple sandbox numbers; position is in metres.
 */

import {
  EYE, FOOT_RADIUS, HEAD, WALK_SPEED, FLY_SPEED, GRAVITY, JUMP_SPEED, STEP_UP,
  HOME_X, HOME_Z, HOME_YAW, HOME_PITCH, WORLD_TOP_METRES,
  PLAYER_FIXED_STEP, PLAYER_FOOT_STEP_METRES, PLAYER_MOVE_STEP_METRES,
  PLAYER_LOOK_SENSITIVITY, PLAYER_TURN_SPEED, PLAYER_TILT_SPEED, PLAYER_PITCH_LIMIT,
  PLAYER_FLY_RISE_SPEED, PLAYER_GROUND_TOLERANCE_METRES, PLAYER_AIR_STEP_SLOP_METRES
} from './boxel-spec.js';

const clamp = (n, a, b) => Math.max(a, Math.min(n, b));

export class BoxelPlayer {
  constructor({world, x = HOME_X, z = HOME_Z} = {}) {
    if (!world || typeof world.columnTopMetres !== 'function')
      throw new TypeError('BoxelPlayer needs a BoxelWorld');
    this.world = world;
    this.x = x;
    this.z = z;
    this.feet = 0;
    this.yaw = HOME_YAW;
    this.pitch = HOME_PITCH;
    this.vy = 0;
    this.flying = false;
    this.grounded = true;
    this.home();
  }

  /** World Y of the feet (eye is `EYE` above it). */
  get y() { return this.feet + EYE; }
  set y(value) { this.feet = value - EYE; }

  /** Lowest feet elevation: the world floor (below sea level). */
  get minFeet() { return this.world.floorMetres ?? 0; }
  /** Highest feet elevation a flight may reach: the world top. */
  get maxFeet() { return this.world.topMetres ?? WORLD_TOP_METRES; }

  /** Return to the home spot and the home look (facing the rocky hill). */
  home() {
    this.x = HOME_X;
    this.z = HOME_Z;
    this.yaw = HOME_YAW;
    this.pitch = HOME_PITCH;
    this.flying = false;
    this.vy = 0;
    this.feet = this.floor(this.x, this.z);
    this.grounded = true;
    return this;
  }

  /**
   * Highest solid column top under the footprint circle, in metres. Samples
   * the circle on the boxel grid: the terrain slope is below 1.1, so the top
   * found is within one footprint sample step of the highest boxel touching it.
   */
  floor(x, z) {
    const P = this.world.planck;
    const j0 = Math.floor((z - FOOT_RADIUS) / P), j1 = Math.floor((z + FOOT_RADIUS) / P);
    const di = Math.max(1, Math.round(PLAYER_FOOT_STEP_METRES / P));
    let top = -Infinity;
    const i0 = Math.floor((x - FOOT_RADIUS) / P), i1 = Math.floor((x + FOOT_RADIUS) / P);
    for (let wz = j0 + Math.floor(di / 2); wz <= j1; wz += di) {
      const cz = (wz + 0.5) * P - z;
      for (let wx = i0 + Math.floor(di / 2); wx <= i1; wx += di) {
        const cx = (wx + 0.5) * P - x;
        if (cx * cx + cz * cz > FOOT_RADIUS * FOOT_RADIUS) continue;
        const h = this.world.columnTopMetres(wx, wz);
        if (h > top) top = h;
      }
    }
    return top === -Infinity ? this.minFeet : top;
  }

  /** Apply a pointer drag look delta in pixels. */
  look(dx, dy) {
    this.yaw -= dx * PLAYER_LOOK_SENSITIVITY;
    this.pitch = clamp(this.pitch - dy * PLAYER_LOOK_SENSITIVITY, -PLAYER_PITCH_LIMIT, PLAYER_PITCH_LIMIT);
    return this;
  }

  /** Jump when standing on the ground and not flying. */
  jump() {
    if (!this.flying && this.grounded) {
      this.vy = JUMP_SPEED;
      this.grounded = false;
    }
    return this;
  }

  /** Turn walking or flying on or off. */
  flight(on) {
    this.flying = Boolean(on);
    this.vy = 0;
    return this;
  }

  /** Advance one substep with a controls input snapshot. */
  step(dt, input = {}) {
    const moveX = input.moveX ?? 0, moveZ = input.moveZ ?? 0;
    this.yaw += (input.turn ?? 0) * dt * PLAYER_TURN_SPEED;
    this.pitch = clamp(this.pitch + (input.tilt ?? 0) * dt * PLAYER_TILT_SPEED, -PLAYER_PITCH_LIMIT, PLAYER_PITCH_LIMIT);
    const ax = moveX + (input.strafe ?? 0), az = moveZ + (input.advance ?? 0);
    const speed = (this.flying ? FLY_SPEED : WALK_SPEED) * dt / Math.max(1, Math.hypot(ax, az));
    const dx = (ax * Math.cos(this.yaw) + az * Math.sin(this.yaw)) * speed;
    const dz = (az * Math.cos(this.yaw) - ax * Math.sin(this.yaw)) * speed;
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / PLAYER_MOVE_STEP_METRES));
    for (let i = 0; i < n; i++) {
      const limit = this.feet + (!this.flying && this.grounded ? STEP_UP : PLAYER_AIR_STEP_SLOP_METRES);
      if (this.floor(this.x + dx / n, this.z) <= limit) this.x += dx / n;
      if (this.floor(this.x, this.z + dz / n) <= limit) this.z += dz / n;
    }
    if (this.flying) this.vy = PLAYER_FLY_RISE_SPEED * (input.rise ?? 0);
    else this.vy -= GRAVITY * dt;
    const ground = this.floor(this.x, this.z);
    this.feet = clamp(this.feet + this.vy * dt, ground, this.maxFeet);
    if (this.feet < this.minFeet) this.feet = this.minFeet;
    this.grounded = this.feet <= ground + PLAYER_GROUND_TOLERANCE_METRES;
    if (this.grounded || this.feet >= this.maxFeet) this.vy = 0;
    return this;
  }

  /** Advance a frame in fixed substeps. */
  advance(dt, input = {}) {
    const n = Math.max(1, Math.ceil(dt / PLAYER_FIXED_STEP));
    for (let i = 0; i < n; i++) this.step(dt / n, input);
    return this;
  }
}

export {EYE, FOOT_RADIUS, HEAD};
