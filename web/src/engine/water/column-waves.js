/**
 * ColumnWaveSolver — columnar water wave simulation on 1-Planck columns.
 *
 * Water is treated as an array of vertical Planck columns. Each active column
 * stores a surface height offset from sea level (Plancks) and a vertical
 * velocity (Plancks per second). Waves follow the height-field wave equation
 * used by column water simulators:
 *
 *   a[i] = speed^2 * (hL + hR + hU + hD - 4 h[i]) / spacing^2
 *   v[i] += a[i] * dt
 *   h[i] += v[i] * dt
 *
 * A column is active when its terrain floor lies below sea level. Dry land
 * and unloaded columns are reflecting walls: a neighbour that is not active
 * contributes the column's own height, so waves bounce off the shore. A
 * sponge band at the window border absorbs waves so they do not echo back.
 *
 * The simulation window is a square of columns that follows the player. When
 * the player moves past a small margin the window shifts and the overlapping
 * heights and velocities are copied, so existing waves keep moving. Columns
 * outside the window have offset zero (flat sea level).
 *
 * Two forces excite waves:
 *
 *   wind   small deterministic gusts poke wet columns now and then, so open
 *          water moves by itself
 *   body   a submerged moving body (the player) pushes water down under its
 *          footprint and lifts a rim in front of it, leaving a wake
 *
 * The solver never builds a mesh. It answers `offset(x, z)` for a horizontal
 * Planck column; `WaterVolume` turns that offset into an integer wet Planck
 * top height, and the shared `WetPlanckPublisher` writes the changed full
 * water Mixels into the one `World`.
 */
import {LIMIT, PERIOD, wrap} from '../core/planck.js';

/** Fixed simulation step in seconds. */
export const WAVE_STEP = 1 / 60;

/** Shortest signed periodic offset of two coordinates. */
const wrapDelta = (v, n = PERIOD) => wrap(v + n / 2, n) - n / 2;

export class ColumnWaveSolver {
  /**
   * @param {object} [options]
   * @param {number} [options.radius=24] half window size in Planck columns
   * @param {number} [options.speed=12] wave speed in Planck columns per second
   * @param {number} [options.damping=0.35] velocity damping per second
   * @param {number} [options.maxRise=5] highest surface offset above sea level, in Plancks
   * @param {number} [options.seaLevel=0] resting water surface in Planck Y
   * @param {number} [options.follow=6] player travel before the window recentres, in Plancks
   * @param {number} [options.wind=6] wind gust height in Plancks (0 turns wind off)
   * @param {number} [options.gustInterval=0.2] seconds between wind gusts
   * @param {number} [options.bodyPush=180] body push acceleration, Plancks/s^2
   */
  constructor({
    radius = 24, speed = 12, damping = 0.35, maxRise = 5, seaLevel = 0,
    follow = 6, wind = 6, gustInterval = 0.2, bodyPush = 180
  } = {}) {
    if (!Number.isInteger(radius) || radius < 4)
      throw new RangeError('ColumnWaveSolver radius must be an integer of at least 4');
    if (!Number.isFinite(speed) || speed <= 0 || speed > 50)
      throw new RangeError('ColumnWaveSolver speed must be finite in (0, 50]');
    if (!Number.isFinite(damping) || damping < 0)
      throw new RangeError('ColumnWaveSolver damping must be a non-negative number');
    if (!Number.isInteger(maxRise) || maxRise < 1 || maxRise > 32)
      throw new RangeError('ColumnWaveSolver maxRise must be an integer in 1..32');
    if (!Number.isInteger(seaLevel) || seaLevel <= -LIMIT || seaLevel >= LIMIT)
      throw new RangeError(`ColumnWaveSolver seaLevel must be an integer in (${-LIMIT}, ${LIMIT})`);
    if (!Number.isFinite(follow) || follow < 1 || follow > radius)
      throw new RangeError('ColumnWaveSolver follow must be in [1, radius]');
    if (!Number.isFinite(wind) || wind < 0)
      throw new RangeError('ColumnWaveSolver wind must be a non-negative number');
    if (!Number.isFinite(gustInterval) || gustInterval <= 0)
      throw new RangeError('ColumnWaveSolver gustInterval must be positive');
    if (!Number.isFinite(bodyPush) || bodyPush < 0)
      throw new RangeError('ColumnWaveSolver bodyPush must be a non-negative number');

    this.radius = radius;
    this.size = radius * 2 + 1;
    this.speed = speed;
    this.damping = damping;
    this.maxRise = maxRise;
    this.seaLevel = seaLevel;
    this.followDistance = follow;
    this.wind = wind;
    this.gustInterval = gustInterval;
    this.bodyPush = bodyPush;

    const cells = this.size * this.size;
    /** Surface offset from sea level in Plancks, continuous. */
    this.height = new Float32Array(cells);
    /** Vertical surface velocity in Plancks per second. */
    this.velocity = new Float32Array(cells);
    /** Terrain floor height in Plancks for each active column. */
    this.floor = new Int32Array(cells).fill(-LIMIT);
    /** 1 when the column holds water at rest (floor below sea level). */
    this.wet = new Uint8Array(cells);
    /** Number of active wet columns in the window. */
    this.wetCount = 0;

    this.ready = false;
    /** Window centre in Plancks (wrapped horizontal address). */
    this.cx = 0;
    this.cz = 0;
    /** Accumulated time not yet stepped. */
    this.pending = 0;
    this.time = 0;
    this.gustTimer = 0;
    this.seed = 0x9e3779b9;
    /** Total substeps run, for tests and diagnostics. */
    this.steps = 0;
  }

  /** Local cell index of a horizontal Planck column, or -1 outside the window. */
  indexOf(x, z) {
    if (!this.ready) return -1;
    const dx = wrapDelta(x - this.cx), dz = wrapDelta(z - this.cz);
    if (dx < -this.radius || dx > this.radius || dz < -this.radius || dz > this.radius) return -1;
    return (dx + this.radius) + this.size * (dz + this.radius);
  }

  /** Continuous surface offset in Plancks for a world column (0 outside). */
  offset(x, z) {
    const i = this.indexOf(x, z);
    return i < 0 ? 0 : this.height[i];
  }

  /** Window horizontal bounds in (unwrapped around centre) Planck columns. */
  bounds() {
    return {
      minX: this.cx - this.radius, maxX: this.cx + this.radius,
      minZ: this.cz - this.radius, maxZ: this.cz + this.radius
    };
  }

  /**
   * Follow a horizontal Planck column and refresh the terrain floor mask.
   * The window recentres when the point moves more than `followDistance`
   * from the current centre; overlapping heights and velocities are copied.
   *
   * @param {number} x wrapped horizontal Planck address
   * @param {number} z wrapped horizontal Planck address
   * @param {(x:number, z:number) => number} floorAt terrain floor query
   * @param {boolean} [reload=true] re-read floors when the window stays put
   */
  follow(x, z, floorAt, reload = true) {
    if (!Number.isFinite(x) || !Number.isFinite(z))
      throw new TypeError('ColumnWaveSolver.follow needs finite Planck coordinates');
    if (typeof floorAt !== 'function')
      throw new TypeError('ColumnWaveSolver.follow needs a floor query');
    const px = wrap(Math.floor(x)), pz = wrap(Math.floor(z));
    const recenter = !this.ready ||
      Math.abs(wrapDelta(px - this.cx)) > this.followDistance ||
      Math.abs(wrapDelta(pz - this.cz)) > this.followDistance;
    if (recenter) this.recenter(px, pz, floorAt, !this.ready);
    else if (reload) this.refreshFloors(floorAt);
  }

  recenter(px, pz, floorAt, first) {
    const n = this.size, r = this.radius;
    const newH = new Float32Array(n * n);
    const newV = new Float32Array(n * n);
    const newFloor = new Int32Array(n * n).fill(-LIMIT);
    const newWet = new Uint8Array(n * n);
    const oldH = this.height, oldV = this.velocity;
    const oldCx = this.cx, oldCz = this.cz, had = this.ready && !first;
    let wetCount = 0;
    for (let lz = 0; lz < n; lz++) {
      const wz = wrap(pz + lz - r);
      for (let lx = 0; lx < n; lx++) {
        const i = lx + n * lz, wx = wrap(px + lx - r);
        const floor = floorAt(wx, wz);
        newFloor[i] = floor;
        if (floor !== -LIMIT && floor < this.seaLevel) { newWet[i] = 1; wetCount++; }
        if (had && newWet[i]) {
          const dx = wrapDelta(wx - oldCx), dz = wrapDelta(wz - oldCz);
          if (dx >= -r && dx <= r && dz >= -r && dz <= r) {
            const oi = (dx + r) + n * (dz + r);
            newH[i] = oldH[oi];
            newV[i] = oldV[oi];
          }
        }
      }
    }
    this.height = newH;
    this.velocity = newV;
    this.floor = newFloor;
    this.wet = newWet;
    this.wetCount = wetCount;
    this.cx = px;
    this.cz = pz;
    this.ready = true;
  }

  /** Re-read the terrain floor under the current window. */
  refreshFloors(floorAt) {
    const n = this.size, r = this.radius, h = this.height, v = this.velocity;
    const floors = this.floor, wet = this.wet, seaLevel = this.seaLevel;
    let wetCount = 0;
    for (let lz = 0; lz < n; lz++) {
      const wz = wrap(this.cz + lz - r);
      for (let lx = 0; lx < n; lx++) {
        const i = lx + n * lz, floor = floorAt(wrap(this.cx + lx - r), wz);
        if (floor === floors[i]) continue;
        floors[i] = floor;
        const active = floor !== -LIMIT && floor < seaLevel;
        wet[i] = active ? 1 : 0;
        if (!active) { h[i] = 0; v[i] = 0; }
      }
    }
    for (let i = 0; i < wet.length; i++) wetCount += wet[i];
    this.wetCount = wetCount;
  }

  /** True when any column still carries a wave of at least 0.25 Planck. */
  get active() {
    const h = this.height;
    for (let i = 0; i < h.length; i++) if (Math.abs(h[i]) >= 0.25) return true;
    return false;
  }

  /**
   * Advance the wave simulation by `dt` seconds and apply wind and an
   * optional submerged body. Large dt is split into fixed substeps (at most
   * four per call so a stalled frame cannot spiral).
   *
   * @param {number} dt elapsed seconds
   * @param {object|null} [body] player water body in Planck units
   * @returns {number} number of substeps run
   */
  advance(dt, body = null) {
    if (!Number.isFinite(dt) || dt < 0) throw new RangeError('ColumnWaveSolver dt must be non-negative');
    if (!this.ready) return 0;
    this.pending = Math.min(this.pending + dt, WAVE_STEP * 4);
    let ran = 0;
    while (this.pending >= WAVE_STEP && ran < 4) {
      this.step(WAVE_STEP, body);
      this.pending -= WAVE_STEP;
      ran++;
    }
    return ran;
  }

  /** Next deterministic pseudo-random 32-bit word (xorshift32). */
  random() {
    let x = this.seed;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed;
  }

  step(dt, body) {
    const n = this.size, r = this.radius, h = this.height, v = this.velocity;
    const wet = this.wet, floors = this.floor, seaLevel = this.seaLevel;
    const k = this.speed * this.speed;
    const damp = Math.exp(-this.damping * dt);

    // Wind: raise or dip a wet column now and then, so ripples spread.
    if (this.wind > 0) {
      this.gustTimer -= dt;
      while (this.gustTimer <= 0) {
        this.gustTimer += this.gustInterval;
        const span = n - 2 * 5;
        const r1 = this.random(), r2 = this.random(), r3 = this.random();
        if (span > 0) {
          const lx = 5 + (r1 % span);
          const lz = 5 + (r2 % span);
          const i = lx + n * lz;
          if (wet[i]) {
            const strength = this.wind * (1 + ((r3 & 3) * 0.25));
            h[i] += (r3 & 4 ? 1 : -1) * strength;
          }
        }
      }
    }

    // Body wake: a submerged body pushes water down under itself, lifts a
    // rim around its footprint and raises a bow wave ahead when it moves.
    if (body && body.feet < seaLevel && this.bodyPush > 0) {
      const bx = wrapDelta(body.x - this.cx), bz = wrapDelta(body.z - this.cz);
      const rad = body.radius, rim = rad + 3, reach = Math.ceil(rim);
      if (Math.abs(bx) <= r + reach && Math.abs(bz) <= r + reach) {
        const vx = body.vx ?? 0, vz = body.vz ?? 0;
        const speed = Math.hypot(vx, vz);
        const motion = Math.min(1, speed / 50);
        const push = this.bodyPush * (0.2 + 0.8 * motion) * dt;
        const x0 = Math.max(0, Math.floor(bx + r - reach)), x1 = Math.min(n - 1, Math.ceil(bx + r + reach));
        const z0 = Math.max(0, Math.floor(bz + r - reach)), z1 = Math.min(n - 1, Math.ceil(bz + r + reach));
        for (let lz = z0; lz <= z1; lz++) for (let lx = x0; lx <= x1; lx++) {
          const i = lx + n * lz;
          if (!wet[i]) continue;
          const dx = lx - r - bx, dz = lz - r - bz, d = Math.hypot(dx, dz);
          if (d <= rad) v[i] -= push;
          else if (d <= rim) v[i] += push * 0.8 * (1 - (d - rad) / (rim - rad));
        }
        if (speed > 2) {
          const ax = bx + (vx / speed) * rad, az = bz + (vz / speed) * rad;
          const ax0 = Math.max(0, Math.floor(ax + r - rad)), ax1 = Math.min(n - 1, Math.ceil(ax + r + rad));
          const az0 = Math.max(0, Math.floor(az + r - rad)), az1 = Math.min(n - 1, Math.ceil(az + r + rad));
          for (let lz = az0; lz <= az1; lz++) for (let lx = ax0; lx <= ax1; lx++) {
            const i = lx + n * lz;
            if (!wet[i]) continue;
            const dx = lx - r - ax, dz = lz - r - az, d = Math.hypot(dx, dz);
            if (d <= rad) v[i] += push * 0.55 * (1 - d / (rad + 0.5));
          }
        }
      }
    }

    // Pass 1: vertical velocity from the height curvature. Dry land and the
    // window edge reflect: a missing neighbour contributes the cell height.
    for (let lz = 0; lz < n; lz++) {
      const row = lz * n;
      for (let lx = 0; lx < n; lx++) {
        const i = row + lx;
        if (!wet[i]) { v[i] = 0; h[i] = 0; continue; }
        const hc = h[i];
        const hl = lx > 0 && wet[i - 1] ? h[i - 1] : hc;
        const hr = lx < n - 1 && wet[i + 1] ? h[i + 1] : hc;
        const hu = lz > 0 && wet[i - n] ? h[i - n] : hc;
        const hd = lz < n - 1 && wet[i + n] ? h[i + n] : hc;
        v[i] = (v[i] + k * (hl + hr + hu + hd - 4 * hc) * dt) * damp;
      }
    }

    // Pass 2: integrate the surface and keep it between the bed and maxRise.
    // A sponge band near the window border absorbs waves.
    const sponge = 4;
    for (let lz = 0; lz < n; lz++) {
      const row = lz * n;
      const ez = Math.min(lz, n - 1 - lz);
      for (let lx = 0; lx < n; lx++) {
        const i = row + lx;
        if (!wet[i]) continue;
        let nh = h[i] + v[i] * dt;
        const low = floors[i] - seaLevel;
        if (nh < low) { nh = low; if (v[i] < 0) v[i] = 0; }
        else if (nh > this.maxRise) { nh = this.maxRise; if (v[i] > 0) v[i] = 0; }
        const edge = Math.min(lx, n - 1 - lx, ez);
        if (edge < sponge) {
          const f = 0.9 + 0.025 * edge;
          nh *= f;
          v[i] *= f;
        }
        if (Math.abs(nh) < 1e-5 && Math.abs(v[i]) < 1e-4) { nh = 0; v[i] = 0; }
        h[i] = nh;
      }
    }
    this.time += dt;
    this.steps++;
  }

  /** Clear every wave and velocity, keeping the window and floors. */
  calm() {
    this.height.fill(0);
    this.velocity.fill(0);
  }
}
