/**
 * Player — the third-person character body that walks on the boxel world.
 *
 * The body is a metre-scale upright box in the PhysicsWorld. Input sets a
 * steady velocity on the ground plane; gravity acts on y; the physics step
 * stops the body on full boxels and steps it up small ledges. Animation and
 * facing follow the measured movement each update.
 */
import { createBody } from '../base/PhysicsWorld.js';

export const PLAYER_HEIGHT_METRES = 1.76;
export const PLAYER_HALF_WIDTH_METRES = 0.30;
export const STEP_HEIGHT_METRES = 0.08;
export const WALK_SPEED_METRES_PER_SECOND = 3.3;
export const RUN_SPEED_METRES_PER_SECOND = 5.35;
export const JUMP_SPEED_METRES_PER_SECOND = 4.4;
export const GRAVITY_METRES_PER_SECOND2 = 9.8;
/** Short grace after leaving the ground so downhill steps keep the walk pose. */
export const GROUND_GRACE_SECONDS = 0.12;

const wrapAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

export class Player {
  constructor(physics) {
    this.physics = physics;
    this.body = physics.addBody(createBody({
      hx: PLAYER_HALF_WIDTH_METRES,
      hy: PLAYER_HEIGHT_METRES / 2,
      hz: PLAYER_HALF_WIDTH_METRES,
      stepHeight: STEP_HEIGHT_METRES,
      tag: 'player'
    }));
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this.vy = 0;
    this.grounded = false;
    this.airTime = GROUND_GRACE_SECONDS;
    this.facing = 0;
    this.speed = 0;
    this.previousX = 0;
    this.previousZ = 0;
  }

  /** Put the body on the ground at (x, y, z) metres, y at the feet. */
  spawn(x, y, z, facing = 0) {
    const body = this.body;
    body.x = x;
    body.y = y + body.hy + 0.0005;
    body.z = z;
    body.vx = 0;
    body.vy = 0;
    body.vz = 0;
    body.onGround = true;
    this.x = x;
    this.y = y;
    this.z = z;
    this.vy = 0;
    this.grounded = true;
    this.airTime = 0;
    this.facing = wrapAngle(facing);
    this.speed = 0;
    return this;
  }

  /** Set velocity for this step from world-space input direction (x, z). Returns true if a jump started. */
  control(dt, { x = 0, z = 0, run = false, jump = false } = {}) {
    const body = this.body;
    this.previousX = body.x;
    this.previousZ = body.z;
    const magnitude = Math.hypot(x, z);
    let dirX = 0;
    let dirZ = 0;
    if (magnitude > 0.05) {
      const scale = Math.max(1, magnitude);
      dirX = x / scale;
      dirZ = z / scale;
    }
    const speed = run ? RUN_SPEED_METRES_PER_SECOND : WALK_SPEED_METRES_PER_SECOND;
    body.vx = dirX * speed;
    body.vz = dirZ * speed;
    let jumped = false;
    if (jump && (body.onGround || this.grounded)) {
      body.vy = JUMP_SPEED_METRES_PER_SECOND;
      body.onGround = false;
      this.grounded = false;
      this.airTime = GROUND_GRACE_SECONDS;
      jumped = true;
    }
    body.vy = Math.max(body.vy - GRAVITY_METRES_PER_SECOND2 * dt, -40);
    return jumped;
  }

  /** Read the body back after PhysicsWorld.step. */
  afterStep(dt) {
    const body = this.body;
    this.x = body.x;
    this.y = body.y - body.hy;
    this.z = body.z;
    this.vy = body.vy;
    // A step down a slope takes a few frames to fall 2 cm. Hold the grounded
    // flag for a short grace time so the fall pose does not cut in on every
    // step. Rising after a jump and long falls still count as airborne.
    if (body.onGround) {
      this.airTime = 0;
      this.grounded = true;
    } else if (this.vy > 0 || dt <= 0) {
      this.grounded = false;
    } else {
      this.airTime += dt;
      this.grounded = this.airTime < GROUND_GRACE_SECONDS;
    }
    if (!(dt > 0)) return;
    const movedX = this.x - this.previousX;
    const movedZ = this.z - this.previousZ;
    this.speed = Math.hypot(movedX, movedZ) / dt;
    if (this.speed > 0.06) {
      const targetFacing = Math.atan2(movedX, movedZ);
      const turn = wrapAngle(targetFacing - this.facing);
      this.facing = wrapAngle(this.facing + turn * Math.min(1, dt * 14));
    }
  }
}
