/**
 * AtomWorld — the pixel-atomic voxel world of the shipped experiment.
 *
 * Minecraft-style play, but the atom is a Planck: every cell of the world is
 * one voxel of `ATOM_METRES` (2 cm). There are no Mixels, no chunk records and
 * no per-Planck JavaScript objects. The world state is one dense byte volume
 * held in a toroidal ring that follows the player:
 *
 *   RING_X x RING_Y x RING_Z voxels (256 x 256 x 256 = 16 MB, 5.12 m cube)
 *   one byte per Planck: 0 air, 1 soil, 2 grass, 3 stone
 *
 * The ring wraps around the player. When the player crosses a voxel boundary
 * in X or Z, the newly exposed slice is refilled from the terrain function and
 * the edit map; no whole-volume rebuild happens for normal movement. Y is a
 * fixed world band (`RING_Y0` .. `RING_Y0 + RING_Y`), enough for the terrain,
 * jumps, building and a short flight.
 *
 * Edits (dig and place) are stored per world column in `editColumns`, so an
 * edited atom returns when the ring wraps past that place again. The CPU
 * mirror answers all queries (solidity, column tops, a voxel DDA raycast);
 * the renderer uploads changed slices/cells to a WebGL2 3D texture and ray
 * marches it per screen pixel.
 *
 * Terrain height in metres (shared with the far fallback in the shader):
 *   h(x, z) = 0.50 + 0.22*sin(0.55*x) + 0.15*cos(0.47*z + 0.7)
 *                  + 0.10*sin(0.31*(x + z) + 1.3)
 * Range is 0.03 m .. 0.97 m. Materials: the top solid voxel of a column is
 * grass, the next two below are soil, everything deeper is stone.
 */

/** One atomic voxel edge in metres: 2 cm. */
export const ATOM_METRES = 0.02;
/** Ring size in voxels along X, Y and Z (each <= 256 for WebGL2 minimums). */
export const RING_X = 256;
export const RING_Y = 256;
export const RING_Z = 256;
/** World voxel Y of the ring bottom (-0.80 m). */
export const RING_Y0 = -40;
/** Ring voxel count. */
export const RING_VOXELS = RING_X * RING_Y * RING_Z;
/** Material ids stored in the volume (one byte per Planck). */
export const AIR = 0;
export const SOIL = 1;
export const GRASS = 2;
export const STONE = 3;
/** Target material for a place edit. */
export const PLACE_MATERIAL = STONE;

/** Terrain height in metres at world metres (x, z); same formula as the shader. */
export function heightAt(x, z) {
  return 0.50 + 0.22 * Math.sin(0.55 * x) + 0.15 * Math.cos(0.47 * z + 0.7)
    + 0.10 * Math.sin(0.31 * (x + z) + 1.3);
}

/** Canonical positive remainder in [0, n). */
const mod = (a, n) => ((a % n) + n) % n;

/** Base material of world voxel `wy` in a column with `hVox` solid voxels. */
function baseMaterial(wy, hVox) {
  if (wy >= hVox) return AIR;
  if (wy === hVox - 1) return GRASS;
  if (wy >= hVox - 3) return SOIL;
  return STONE;
}

export class AtomWorld {
  constructor() {
    /** Flat mirror of the ring: x + RING_X * (y + RING_Y * z). */
    this.voxels = new Uint8Array(RING_VOXELS);
    /** Highest solid world voxel Y per ring column, or RING_Y0 - 1 when empty. */
    this.tops = new Int16Array(RING_X * RING_Z);
    /** World voxel coordinates of texel (0, 0, 0). Ring Y stays at RING_Y0. */
    this.rx = 0;
    this.rz = 0;
    /** Per-world-column edits: colKey -> Map(worldY -> material). */
    this.editColumns = new Map();
    /** Texture updates waiting for the renderer: full, x slice, z slice, cell. */
    this.updates = [];
    this.rebuild(Math.floor(0) - (RING_X >> 1), Math.floor(0) - (RING_Z >> 1));
  }

  /** Number of edited atoms stored in the persistent edit map. */
  get editCount() {
    let n = 0;
    for (const col of this.editColumns.values()) n += col.size;
    return n;
  }

  /** True when a world voxel lies inside the current ring. */
  inRing(wx, wy, wz) {
    return wy >= RING_Y0 && wy < RING_Y0 + RING_Y
      && wx >= this.rx && wx < this.rx + RING_X
      && wz >= this.rz && wz < this.rz + RING_Z;
  }

  /**
   * Fill one ring column from the terrain function and the edit map. Ring
   * texels are fixed to world residues: texel X = mod(worldX, RING_X) and
   * texel Z = mod(worldZ, RING_Z), so overlapping world columns keep their
   * texels when the ring window moves.
   */
  fillColumn(wx, wz) {
    const tx = mod(wx, RING_X), tz = mod(wz, RING_Z);
    const h = heightAt(wx * ATOM_METRES, wz * ATOM_METRES);
    const hVox = Math.floor(h / ATOM_METRES);
    const edits = this.editColumns.get(wx + ',' + wz);
    let top = RING_Y0 - 1;
    const base = tx + RING_X * (RING_Y * tz);
    for (let ly = 0; ly < RING_Y; ly++) {
      const wy = RING_Y0 + ly;
      let m = baseMaterial(wy, hVox);
      if (edits) {
        const e = edits.get(wy);
        if (e !== undefined) m = e;
      }
      this.voxels[base + RING_X * ly] = m;
      if (m) top = wy;
    }
    this.tops[tx + RING_X * tz] = top;
  }

  /** Recompute the highest solid world voxel Y of one ring column. */
  recomputeTop(tx, tz) {
    for (let ly = RING_Y - 1; ly >= 0; ly--) {
      if (this.voxels[tx + RING_X * (ly + RING_Y * tz)]) {
        this.tops[tx + RING_X * tz] = RING_Y0 + ly;
        return;
      }
    }
    this.tops[tx + RING_X * tz] = RING_Y0 - 1;
  }

  /** Rebuild the whole ring around world voxel origin (rx, rz). */
  rebuild(rx, rz) {
    this.rx = rx;
    this.rz = rz;
    for (let tz = 0; tz < RING_Z; tz++) {
      for (let tx = 0; tx < RING_X; tx++) this.fillColumn(rx + tx, rz + tz);
    }
    this.updates = [{type: 'full'}];
  }

  /** Refill one X slice (texture X = mod(wx, RING_X)) for world column `wx`. */
  refillX(wx) {
    for (let tz = 0; tz < RING_Z; tz++) this.fillColumn(wx, this.rz + tz);
    this.updates.push({type: 'x', index: mod(wx, RING_X)});
  }

  /** Refill one Z slice (texture Z = mod(wz, RING_Z)) for world column `wz`. */
  refillZ(wz) {
    for (let tx = 0; tx < RING_X; tx++) this.fillColumn(this.rx + tx, wz);
    this.updates.push({type: 'z', index: mod(wz, RING_Z)});
  }

  /**
   * Keep the ring centred around horizontal metres (x, z). Small moves shift
   * the ring one voxel at a time and refill only the exposed slices; a big
   * jump (teleport, home) rebuilds the volume.
   */
  follow(x, z) {
    const tx = Math.floor(x / ATOM_METRES) - (RING_X >> 1);
    const tz = Math.floor(z / ATOM_METRES) - (RING_Z >> 1);
    const dx = tx - this.rx, dz = tz - this.rz;
    if (Math.abs(dx) > 24 || Math.abs(dz) > 24) {
      this.rebuild(tx, tz);
      return;
    }
    while (this.rx < tx) {
      this.rx++;
      this.refillX(this.rx + RING_X - 1);
    }
    while (this.rx > tx) {
      this.rx--;
      this.refillX(this.rx);
    }
    while (this.rz < tz) {
      this.rz++;
      this.refillZ(this.rz + RING_Z - 1);
    }
    while (this.rz > tz) {
      this.rz--;
      this.refillZ(this.rz);
    }
  }

  /** Take the texture updates queued since the last call. */
  drainUpdates() {
    const out = this.updates;
    this.updates = [];
    return out;
  }

  /** Material id at a world voxel; outside the ring it answers the terrain only. */
  materialAt(wx, wy, wz) {
    if (wy < RING_Y0 || wy >= RING_Y0 + RING_Y) return AIR;
    if (wx >= this.rx && wx < this.rx + RING_X && wz >= this.rz && wz < this.rz + RING_Z) {
      const tx = mod(wx, RING_X), ty = wy - RING_Y0, tz = mod(wz, RING_Z);
      return this.voxels[tx + RING_X * (ty + RING_Y * tz)];
    }
    const h = heightAt(wx * ATOM_METRES, wz * ATOM_METRES);
    return baseMaterial(wy, Math.floor(h / ATOM_METRES));
  }

  /** True when the world voxel holds solid matter. */
  solidAt(wx, wy, wz) {
    return this.materialAt(wx, wy, wz) !== AIR;
  }

  /** Highest solid world voxel Y of a column, or RING_Y0 - 1 when empty. */
  columnTopY(wx, wz) {
    if (wx >= this.rx && wx < this.rx + RING_X && wz >= this.rz && wz < this.rz + RING_Z) {
      return this.tops[mod(wx, RING_X) + RING_X * mod(wz, RING_Z)];
    }
    const h = heightAt(wx * ATOM_METRES, wz * ATOM_METRES);
    return Math.floor(h / ATOM_METRES) - 1;
  }

  /** Top surface height of a column in metres. */
  columnTopMetres(wx, wz) {
    return (this.columnTopY(wx, wz) + 1) * ATOM_METRES;
  }

  /**
   * Dig or place one atom at a world voxel. Inside the ring it updates the
   * mirror, the column top and the edit map, and queues a one-cell texture
   * upload. Setting a voxel back to its terrain material removes the edit.
   * @returns {boolean} true when the voxel was inside the ring
   */
  setVoxel(wx, wy, wz, material) {
    if (!Number.isInteger(wx) || !Number.isInteger(wy) || !Number.isInteger(wz))
      throw new TypeError('Atom voxel coordinates must be integers');
    if (!Number.isInteger(material) || material < 0 || material > STONE)
      throw new RangeError('Atom material must be 0..3');
    if (!this.inRing(wx, wy, wz)) return false;
    const tx = mod(wx, RING_X), ty = wy - RING_Y0, tz = mod(wz, RING_Z);
    this.voxels[tx + RING_X * (ty + RING_Y * tz)] = material;
    const h = heightAt(wx * ATOM_METRES, wz * ATOM_METRES);
    const base = baseMaterial(wy, Math.floor(h / ATOM_METRES));
    const key = wx + ',' + wz;
    let col = this.editColumns.get(key);
    if (material === base) {
      if (col) {
        col.delete(wy);
        if (!col.size) this.editColumns.delete(key);
      }
    } else {
      if (!col) {
        col = new Map();
        this.editColumns.set(key, col);
      }
      col.set(wy, material);
    }
    this.recomputeTop(tx, tz);
    this.updates.push({type: 'cell', tx, ty, tz});
    return true;
  }

  /**
   * First solid world voxel along a straight ray in metres. Walks the ring
   * with a voxel DDA and reads the CPU mirror. Returns the hit voxel, its
   * material, the face normal and the distance in metres, or null.
   */
  raycast(origin, direction, maxDist = 12) {
    const A = ATOM_METRES;
    const len = Math.hypot(direction.x, direction.y, direction.z);
    if (!(len > 0)) return null;
    const dx = direction.x / len, dy = direction.y / len, dz = direction.z / len;
    const ox = origin.x / A, oy = origin.y / A, oz = origin.z / A;
    const minX = this.rx, maxX = this.rx + RING_X;
    const minY = RING_Y0, maxY = RING_Y0 + RING_Y;
    const minZ = this.rz, maxZ = this.rz + RING_Z;
    // Clip the ray to the ring box in voxel space.
    let tEnter = 0, tExit = maxDist / A;
    const bounds = [[ox, dx, minX, maxX], [oy, dy, minY, maxY], [oz, dz, minZ, maxZ]];
    for (const [o, d, lo, hi] of bounds) {
      if (Math.abs(d) < 1e-12) {
        if (o < lo || o >= hi) return null;
        continue;
      }
      let t0 = (lo - o) / d, t1 = (hi - o) / d;
      if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
      if (t0 > tEnter) tEnter = t0;
      if (t1 < tExit) tExit = t1;
    }
    if (tEnter >= tExit || tExit < 0) return null;
    const tStart = Math.max(tEnter, 0) + 1e-6;
    const qx = ox + dx * tStart, qy = oy + dy * tStart, qz = oz + dz * tStart;
    let cx = Math.floor(qx), cy = Math.floor(qy), cz = Math.floor(qz);
    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
    const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
    const deltaX = stepX ? 1 / Math.abs(dx) : Infinity;
    const deltaY = stepY ? 1 / Math.abs(dy) : Infinity;
    const deltaZ = stepZ ? 1 / Math.abs(dz) : Infinity;
    let tMaxX = stepX > 0 ? (cx + 1 - qx) / dx : stepX < 0 ? (cx - qx) / dx : Infinity;
    let tMaxY = stepY > 0 ? (cy + 1 - qy) / dy : stepY < 0 ? (cy - qy) / dy : Infinity;
    let tMaxZ = stepZ > 0 ? (cz + 1 - qz) / dz : stepZ < 0 ? (cz - qz) / dz : Infinity;
    let t = tStart;
    let nx = 0, ny = 0, nz = 0;
    if (tStart === 1e-6) {
      // Start cell hit: report the face opposite the largest ray axis.
      const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
      if (ax >= ay && ax >= az) nx = -stepX;
      else if (ay >= az) ny = -stepY;
      else nz = -stepZ;
    }
    while (t <= tExit) {
      if (cx >= minX && cx < maxX && cy >= minY && cy < maxY && cz >= minZ && cz < maxZ) {
        const tx = mod(cx, RING_X), ty = cy - RING_Y0, tz = mod(cz, RING_Z);
        const m = this.voxels[tx + RING_X * (ty + RING_Y * tz)];
        if (m !== AIR) {
          return {wx: cx, wy: cy, wz: cz, material: m, nx, ny, nz, distance: t * A};
        }
      } else if (t > tEnter) break;
      if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
        cx += stepX; t = tMaxX; tMaxX += deltaX;
        nx = -stepX; ny = 0; nz = 0;
      } else if (tMaxY <= tMaxZ) {
        cy += stepY; t = tMaxY; tMaxY += deltaY;
        nx = 0; ny = -stepY; nz = 0;
      } else {
        cz += stepZ; t = tMaxZ; tMaxZ += deltaZ;
        nx = 0; ny = 0; nz = -stepZ;
      }
    }
    return null;
  }
}

/** Eye height above the feet and the movement constants of the atom player. */
export const EYE = 1.65;
const FOOT_RADIUS = 0.25;
const HEAD = 0.15;
const WALK_SPEED = 6;
const FLY_SPEED = 14;
const GRAVITY = 9.81;
const JUMP_SPEED = 5.2;
const STEP_UP = 0.45;
const clamp = (n, a, b) => Math.max(a, Math.min(n, b));

/**
 * AtomPlayer — first-person movement on the atom world.
 *
 * Feet stand on the highest solid voxel under the 0.25 m footprint, so digging
 * lowers the ground and placing raises it. Walking, jumping, flying and the
 * step-up limit follow the simple sandbox numbers. Position is in metres;
 * there is no periodic wrap, the ring follows the player.
 */
export class AtomPlayer {
  constructor({world, x = 0, z = 0} = {}) {
    if (!world || typeof world.columnTopMetres !== 'function')
      throw new TypeError('AtomPlayer needs an AtomWorld');
    this.world = world;
    this.x = x;
    this.z = z;
    this.feet = 0;
    this.yaw = 0.6;
    this.pitch = -0.28;
    this.vy = 0;
    this.flying = false;
    this.grounded = true;
    this.home();
  }

  /** World Y of the feet (eye is `EYE` above it). */
  get y() { return this.feet + EYE; }
  set y(value) { this.feet = value - EYE; }

  /** Lowest and highest feet positions inside the ring. */
  get minFeet() { return RING_Y0 * ATOM_METRES; }
  get maxFeet() { return (RING_Y0 + RING_Y) * ATOM_METRES - (EYE + HEAD); }

  /** Return to the origin and the home look. */
  home() {
    this.x = 0;
    this.z = 0;
    this.yaw = 0.6;
    this.pitch = -0.28;
    this.flying = false;
    this.vy = 0;
    this.feet = this.floor(this.x, this.z);
    this.grounded = true;
    return this;
  }

  /** Highest solid voxel top under the footprint circle, in metres. */
  floor(x, z) {
    const A = ATOM_METRES;
    const w = this.world;
    let top = RING_Y0 * A;
    const i0 = Math.floor((x - FOOT_RADIUS) / A), i1 = Math.floor((x + FOOT_RADIUS) / A);
    const j0 = Math.floor((z - FOOT_RADIUS) / A), j1 = Math.floor((z + FOOT_RADIUS) / A);
    for (let wx = i0; wx <= i1; wx++) {
      const x0 = wx * A, x1 = x0 + A;
      const dx = x - clamp(x, x0, x1);
      for (let wz = j0; wz <= j1; wz++) {
        const z0 = wz * A, z1 = z0 + A;
        const dz = z - clamp(z, z0, z1);
        if (dx * dx + dz * dz > FOOT_RADIUS * FOOT_RADIUS) continue;
        const h = w.columnTopMetres(wx, wz);
        if (h > top) top = h;
      }
    }
    return top;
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

  /**
   * Advance one substep with a controls input snapshot (same keys as the
   * sandbox Controls snapshot).
   */
  step(dt, input = {}) {
    const moveX = input.moveX ?? 0, moveZ = input.moveZ ?? 0;
    this.yaw += (input.turn ?? 0) * dt * 1.8;
    this.pitch = clamp(this.pitch + (input.tilt ?? 0) * dt * 1.5, -1.56, 1.56);
    const ax = moveX + (input.strafe ?? 0), az = moveZ + (input.advance ?? 0);
    const speed = (this.flying ? FLY_SPEED : WALK_SPEED) * dt / Math.max(1, Math.hypot(ax, az));
    const dx = (ax * Math.cos(this.yaw) + az * Math.sin(this.yaw)) * speed;
    const dz = (az * Math.cos(this.yaw) - ax * Math.sin(this.yaw)) * speed;
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (ATOM_METRES * 2)));
    for (let i = 0; i < n; i++) {
      const limit = this.feet + (!this.flying && this.grounded ? STEP_UP : .001);
      if (this.floor(this.x + dx / n, this.z) <= limit) this.x += dx / n;
      if (this.floor(this.x, this.z + dz / n) <= limit) this.z += dz / n;
    }
    if (this.flying) this.vy = 10 * (input.rise ?? 0);
    else this.vy -= GRAVITY * dt;
    const ground = this.floor(this.x, this.z);
    this.feet = clamp(this.feet + this.vy * dt, ground, this.maxFeet);
    if (this.feet < this.minFeet) this.feet = this.minFeet;
    this.grounded = this.feet <= ground + .00001;
    if (this.grounded || this.feet >= this.maxFeet) this.vy = 0;
    return this;
  }

  /** Advance a frame in 1/60 s substeps. */
  advance(dt, input = {}) {
    const n = Math.ceil(dt * 60);
    for (let i = 0; i < n; i++) this.step(dt / n, input);
    return this;
  }
}
