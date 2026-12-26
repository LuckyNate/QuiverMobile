/**
 * Player — first-person controller on exact world occupancy.
 *
 * The player is a Planck-resolution body box: 2 * footRadius wide and
 * eye + head tall. Movement is swept against the authoritative store
 * (through SpatialQuery), with small whole-Planck steps and residuals kept
 * as metadata. The store is never modified by the player.
 */

import {PLAYER, SPATIAL, SIMULATION, MATERIAL_WATER, MATERIAL_AIR} from './constants.js';
import {SpatialQuery} from './spatial-query.js';

function failType(message) {
  throw new TypeError(message);
}
function failRange(message) {
  throw new RangeError(message);
}
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

const P = SPATIAL.PLANCK_METRES;
const HALF = Math.max(1, Math.round(PLAYER.PLAYER_FOOT_RADIUS_METRES / P));
const HEIGHT = Math.round((PLAYER.PLAYER_EYE_METRES + PLAYER.PLAYER_HEAD_METRES) / P);
const STEP_UP = Math.max(1, Math.round(PLAYER.PLAYER_STEP_UP_METRES / P));
const MAX_PLANCK_STEP = Math.max(1, Math.round(PLAYER.PLAYER_MOVE_STEP_METRES / P));

function playerBounds(px, py, pz) {
  return {
    min: {x: px - HALF, y: py, z: pz - HALF},
    max: {x: px + HALF, y: py + HEIGHT, z: pz + HALF}
  };
}

function unionBox(a, b) {
  return {
    min: {
      x: Math.min(a.min.x, b.min.x),
      y: Math.min(a.min.y, b.min.y),
      z: Math.min(a.min.z, b.min.z)
    },
    max: {
      x: Math.max(a.max.x, b.max.x),
      y: Math.max(a.max.y, b.max.y),
      z: Math.max(a.max.z, b.max.z)
    }
  };
}

export class Player {
  /**
   * @param {{query?: SpatialQuery, store?: object, position?: {x,y,z}, yaw?: number, pitch?: number, flying?: boolean, ignoreOwner?: string|null}} options
   *   position is the feet position in world metres. ignoreOwner skips the
   *   player's own occupancy (its avatar body) in physics and water tests.
   */
  constructor({query = null, store = null, position = {x: 0, y: 0, z: 0}, yaw = 0, pitch = 0, flying = false, ignoreOwner = null} = {}) {
    this.query = query || new SpatialQuery(store);
    if (!this.query || typeof this.query.extentsIn !== 'function')
      failType('Player needs a SpatialQuery or WorldStore');
    this.px = Math.round(position.x / P);
    this.py = Math.round(position.y / P);
    this.pz = Math.round(position.z / P);
    this.residualX = 0;
    this.residualY = 0;
    this.residualZ = 0;
    this.vy = 0;
    this.yaw = yaw;
    this.pitch = clamp(pitch, -PLAYER.PLAYER_PITCH_LIMIT, PLAYER.PLAYER_PITCH_LIMIT);
    this.flying = Boolean(flying);
    this.ignoreOwner = ignoreOwner;
    this.onGround = false;
    this.inWater = false;
    this.stepCount = 0;
    this.accumulator = 0;
  }

  get halfWidth() { return HALF; }
  get height() { return HEIGHT; }

  boxAt(px = this.px, py = this.py, pz = this.pz) {
    return playerBounds(px, py, pz);
  }

  eyePosition() {
    return {
      x: this.px * P,
      y: (this.py + Math.round(PLAYER.PLAYER_EYE_METRES / P)) * P,
      z: this.pz * P
    };
  }

  feetPosition() {
    return {x: this.px * P, y: this.py * P, z: this.pz * P};
  }

  state() {
    const feet = this.feetPosition();
    return Object.freeze({
      position: Object.freeze(feet),
      eye: Object.freeze(this.eyePosition()),
      px: this.px, py: this.py, pz: this.pz,
      yaw: this.yaw,
      pitch: this.pitch,
      onGround: this.onGround,
      flying: this.flying,
      inWater: this.inWater,
      vy: this.vy
    });
  }

  teleport(position, {yaw = this.yaw, pitch = this.pitch, flying = this.flying} = {}) {
    if (!position || typeof position.x !== 'number' || typeof position.y !== 'number' ||
        typeof position.z !== 'number')
      failType('Player.teleport needs a position in metres');
    this.px = Math.round(position.x / P);
    this.py = Math.round(position.y / P);
    this.pz = Math.round(position.z / P);
    this.residualX = 0;
    this.residualY = 0;
    this.residualZ = 0;
    this.vy = 0;
    this.yaw = yaw;
    this.pitch = clamp(pitch, -PLAYER.PLAYER_PITCH_LIMIT, PLAYER.PLAYER_PITCH_LIMIT);
    this.flying = Boolean(flying);
    return this.state();
  }

  setFlying(value) {
    this.flying = Boolean(value);
    if (this.flying) this.vy = 0;
    return this.flying;
  }

  /** Solid extents (water is swimmable, not a body obstacle). */
  _solidHits(bounds) {
    if (this.query.ensure) this.query.ensure(bounds);
    const hits = [];
    for (const extent of this.query.extentsIn(bounds)) {
      if (extent.material === MATERIAL_WATER) continue;
      if (this.ignoreOwner !== null && extent.state && extent.state.owner === this.ignoreOwner)
        continue;
      hits.push(extent);
    }
    return hits;
  }

  _collides(bounds) {
    return this._solidHits(bounds).length > 0;
  }

  /** True when the body box at (px,py,pz) is free of occupancy. */
  isFreeAt(px, py, pz) {
    return !this._collides(playerBounds(px, py, pz));
  }

  _sweep(axis, delta) {
    if (!delta) return {moved: 0, blocked: false};
    const dir = delta > 0 ? 1 : -1;
    const cur = axis === 'x' ? this.px : axis === 'y' ? this.py : this.pz;
    const target = cur + delta;
    const curBox = playerBounds(this.px, this.py, this.pz);
    const targetBox = axis === 'x' ? playerBounds(target, this.py, this.pz)
      : axis === 'y' ? playerBounds(this.px, target, this.pz)
        : playerBounds(this.px, this.py, target);
    const swept = unionBox(curBox, targetBox);
    const hits = this._solidHits(swept);
    let allowed = target;
    if (hits.length) {
      const minOffset = curBox.min[axis] - cur;
      const maxOffset = curBox.max[axis] - cur;
      for (const extent of hits) {
        const b = extent.bounds;
        if (dir > 0) {
          const limit = b.min[axis] - maxOffset;
          if (limit < allowed) allowed = limit;
        } else {
          const limit = b.max[axis] - minOffset;
          if (limit > allowed) allowed = limit;
        }
      }
      if (dir > 0) allowed = Math.max(cur, Math.min(allowed, target));
      else allowed = Math.min(cur, Math.max(allowed, target));
    }
    if (allowed === cur) return {moved: 0, blocked: true};
    if (axis === 'x') this.px = allowed;
    else if (axis === 'y') this.py = allowed;
    else this.pz = allowed;
    return {moved: allowed - cur, blocked: allowed !== target};
  }

  /** Move along one axis in small swept chunks; returns blocked flag. */
  _moveAxis(axis, delta) {
    let remaining = delta;
    let blocked = false;
    let guard = 0;
    while (remaining !== 0 && guard++ < 4096) {
      const step = Math.sign(remaining) * Math.min(Math.abs(remaining), MAX_PLANCK_STEP);
      const result = this._sweep(axis, step);
      remaining -= step;
      if (result.blocked) {
        blocked = true;
        break;
      }
    }
    return blocked;
  }

  _grounded() {
    const py = this.py;
    const below = playerBounds(this.px, py - 1, this.pz);
    const hits = this._solidHits(below);
    let top = null;
    const box = playerBounds(this.px, py, this.pz);
    for (const extent of hits) {
      const b = extent.bounds;
      if (b.max.y <= py && b.max.y > py - 2 &&
          b.min.x < box.max.x && b.max.x > box.min.x &&
          b.min.z < box.max.z && b.max.z > box.min.z) {
        if (top === null || b.max.y > top) top = b.max.y;
      }
    }
    if (top !== null) {
      this.py = top;
      return true;
    }
    return false;
  }

  /** Lift just enough (up to PLAYER_STEP_UP_METRES) to clear a low obstacle. */
  _tryStepUp(stepX, stepZ) {
    if (this.flying) return false;
    for (let lift = 1; lift <= STEP_UP; lift++) {
      const upY = this.py + lift;
      if (!this.isFreeAt(this.px, upY, this.pz)) return false;
      const tx = this.px + (stepX ? Math.sign(stepX) : 0);
      const tz = this.pz + (stepZ ? Math.sign(stepZ) : 0);
      if (!this.isFreeAt(tx, upY, tz)) continue;
      this.py = upY;
      return true;
    }
    return false;
  }

  _materialIgnoringOwn(x, y, z) {
    const mixel = this.query.mixelAt(x, y, z);
    if (!mixel) return MATERIAL_AIR;
    if (this.ignoreOwner !== null && mixel.state && mixel.state.owner === this.ignoreOwner)
      return MATERIAL_AIR;
    return mixel.material;
  }

  _checkWater() {
    const midY = this.py + Math.floor(HEIGHT / 2);
    if (this.ignoreOwner === null) {
      const mat = this.query.materialAt(this.px, midY, this.pz);
      const footMat = this.query.materialAt(this.px, this.py, this.pz);
      this.inWater = mat === MATERIAL_WATER || footMat === MATERIAL_WATER;
      return;
    }
    // Sample the body column and points just outside the avatar's widest
    // part, so the player's own occupancy never hides the water around it.
    const r = HALF + 5;
    const samples = [
      [this.px, midY, this.pz], [this.px, this.py, this.pz],
      [this.px + r, midY, this.pz], [this.px - r, midY, this.pz],
      [this.px, midY, this.pz + r], [this.px, midY, this.pz - r],
      [this.px + r, this.py, this.pz], [this.px - r, this.py, this.pz],
      [this.px, this.py, this.pz + r], [this.px, this.py, this.pz - r]
    ];
    this.inWater = false;
    for (const [x, y, z] of samples) {
      if (this._materialIgnoringOwn(x, y, z) === MATERIAL_WATER) {
        this.inWater = true;
        break;
      }
    }
  }

  /**
   * Advance one fixed step. Input: {moveX, moveZ, lookYaw, lookPitch, jump,
   * up, down} in local strafing/forward (-1..1), radians and booleans.
   */
  _step(dt, input) {
    this.stepCount++;
    if (input.lookYaw) this.yaw += input.lookYaw;
    if (input.lookPitch) this.pitch = clamp(this.pitch + input.lookPitch,
      -PLAYER.PLAYER_PITCH_LIMIT, PLAYER.PLAYER_PITCH_LIMIT);
    if (input.toggleFly) this.setFlying(!this.flying);
    if (typeof input.flying === 'boolean' && input.flying !== this.flying)
      this.setFlying(input.flying);

    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    const fwdX = -sy, fwdZ = -cy;
    const rightX = cy, rightZ = -sy;
    let mx = (input.moveX || 0), mz = (input.moveZ || 0);
    const inputLen = Math.hypot(mx, mz);
    if (inputLen > 1) { mx /= inputLen; mz /= inputLen; }
    let speed = this.flying ? PLAYER.PLAYER_FLY_SPEED : PLAYER.PLAYER_WALK_SPEED;
    if (this.inWater && !this.flying) speed *= 0.55;
    const metresX = (rightX * mx + fwdX * mz) * speed * dt;
    const metresZ = (rightZ * mx + fwdZ * mz) * speed * dt;

    this._checkWater();
    this.onGround = this._grounded();

    // Vertical velocity.
    if (this.flying) {
      this.vy = 0;
      const vertical = ((input.up ? 1 : 0) - (input.down ? 1 : 0)) * PLAYER.PLAYER_FLY_SPEED * dt;
      this.residualY += vertical / P;
    } else {
      if (this.inWater) {
        if (input.jump || input.up) this.vy = Math.max(this.vy, 3.2);
        this.vy -= PLAYER.PLAYER_GRAVITY * 0.22 * dt;
        if (this.vy < -2.2) this.vy = -2.2;
      } else {
        if (input.jump && this.onGround) this.vy = PLAYER.PLAYER_JUMP_SPEED;
        this.vy -= PLAYER.PLAYER_GRAVITY * dt;
        if (this.vy < -60) this.vy = -60;
      }
      this.residualY += this.vy * dt / P;
    }

    // Horizontal movement in whole Plancks with fractional residuals.
    this.residualX += metresX / P;
    this.residualZ += metresZ / P;
    let stepX = Math.trunc(this.residualX);
    let stepZ = Math.trunc(this.residualZ);
    this.residualX -= stepX;
    this.residualZ -= stepZ;

    const beforeX = this.px, beforeZ = this.pz;
    const blockedX = this._moveAxis('x', stepX);
    const blockedZ = this._moveAxis('z', stepZ);
    if ((blockedX || blockedZ) && (stepX || stepZ) && this.onGround && !this.flying) {
      if (this._tryStepUp(blockedX ? stepX : 0, blockedZ ? stepZ : 0)) {
        if (blockedX) this._moveAxis('x', stepX);
        if (blockedZ) this._moveAxis('z', stepZ);
      }
    }
    if (this.px === beforeX && this.pz === beforeZ) {
      // No horizontal progress.
    }

    // Vertical movement in whole Plancks.
    let stepY = Math.trunc(this.residualY);
    this.residualY -= stepY;
    if (stepY !== 0) {
      const blockedY = this._moveAxis('y', stepY);
      if (blockedY && stepY < 0) this.vy = 0;
      if (blockedY && stepY > 0) this.vy = 0;
    }
    this.onGround = this._grounded();
    if (this.onGround && this.vy < 0) this.vy = 0;
    this._checkWater();
    return this.state();
  }

  /**
   * Advance by dt seconds with fixed steps and bounded catch-up.
   * @param {number} dt seconds (<= SIMULATION.SIM_FRAME_MAX_DT)
   * @param {object} input see _step
   */
  update(dt, input = {}) {
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt < 0)
      failRange('Player.update needs a finite non-negative dt');
    const maxDt = SIMULATION.SIM_FRAME_MAX_DT;
    let remaining = Math.min(dt, maxDt);
    const step = PLAYER.PLAYER_FIXED_STEP;
    const maxSteps = SIMULATION.SIM_MAX_SUBSTEPS * 4;
    let steps = 0;
    this.accumulator += remaining;
    while (this.accumulator >= step && steps < maxSteps) {
      this._step(step, input);
      this.accumulator -= step;
      steps++;
    }
    if (steps === maxSteps) this.accumulator = 0;
    return this.state();
  }
}
