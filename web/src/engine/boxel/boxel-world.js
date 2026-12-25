/**
 * BoxelWorld — OOP consumer of the boxel data pipeline: the CPU mirror of the
 * cubic-pixel world, with spare BoxelEdits.
 *
 * The generator and streamer are a one-way data pipeline; this class is a
 * consumer. It owns the data records it was given (`field`, the `streamer`
 * state record set by `setStreamer`, and `edits`) and reads them through the
 * pure generator functions. It never builds tiles or steps the streamer.
 *
 * A Planck is the atomic volumetric spatial unit; it answers the color of the
 * solid boxel that fills a Planck (0 is air), solidity, column tops, boxel
 * edits and a fine boxel DDA raycast for digging and placing one Planck cube or
 * an n x n x n cube of boxels.
 *
 * Lookup order: a stored edit wins, then a loaded streamed tile, then the
 * field rule.
 */
import {
  PLANCK_METRES, MAX_COLOR, WORLD_TOP_METRES, AIR, SOIL, GRASS, STONE,
  GRASS_COLOR, SOIL_COLOR, STONE_COLOR, PLACE_COLOR,
  WORLD_RAYCAST_MAX_METRES, WORLD_BLOCK_MAX_BOXELS, WORLD_RAY_EPS
} from './boxel-spec.js';
import {
  DEFAULT_FIELD, createTerrainField, fieldColorAt, fieldColumnTop
} from './terrain-field.js';
import {streamerColorAt, streamerColumnTop} from './boxel-streamer.js';
import {BoxelEdits} from './boxel-edits.js';
import {BoxelStore} from './boxel-store.js';

/** Canonical positive remainder in [0, n). */
const mod = (a, n) => ((a % n) + n) % n;

export class BoxelWorld {
  /**
   * @param {object} [options]
   * @param {object} [options.field] terrain field record; default is the
   *   seeded field at `planck`
   * @param {BoxelEdits} [options.edits] colored boxel edits
   * @param {number} [options.planck=PLANCK_METRES] fine Planck edge in metres
   * @param {object|null} [options.streamer] streamer state record from
   *   `stepStreamer`; null means the field answers every column
   */
  constructor({field, edits, planck = PLANCK_METRES, streamer = null} = {}) {
    this.planck = planck;
    this.field = field ?? (planck === PLANCK_METRES ? DEFAULT_FIELD : createTerrainField(planck));
    /** The one boxel store: solid edit boxels, dynamic water, anchored sea and sand. */
    this.store = new BoxelStore({world: this});
    this.edits = edits ?? new BoxelEdits(undefined, this.store);
    /** Streamer state record (read only) or null; loaded tiles answer before the field does. */
    this.streamer = streamer;
    /** Elevation in metres of boxel row 0 (the field floor, -100 m for the seeded world). */
    this.floorMetres = Number.isFinite(this.field.floorMetres) ? this.field.floorMetres : 0;
    /** Highest elevation in metres a place edit or the flying player may reach. */
    this.topMetres = WORLD_TOP_METRES;
    /** Highest world Y a place edit may reach, in boxels. */
    this.maxBoxelY = Math.round((this.topMetres - this.floorMetres) / planck);
  }

  /** Number of stored boxel edits. */
  get editCount() {
    return this.store.solidCount;
  }

  /**
   * Attach or replace the streamed tile window. Pass the streamer record that
   * `stepStreamer` returned.
   */
  setStreamer(streamer) {
    this.streamer = streamer;
    this.store.streamer = streamer;
    return this;
  }

  /** Color at a world boxel: edit override, else a streamed tile, else the field; 0 is air. */
  colorAt(wx, wy, wz) {
    const e = this.store.solidColorAt(wx, wy, wz);
    if (e !== undefined) return e;
    if (this.streamer) {
      const s = streamerColorAt(this.streamer, wx, wy, wz);
      if (s !== undefined) return s;
    }
    return fieldColorAt(this.field, wx, wy, wz);
  }

  /** True when the boxel holds solid matter. */
  solidAt(wx, wy, wz) {
    return this.colorAt(wx, wy, wz) !== 0;
  }

  /** Highest solid boxel index of a column, or -1 when empty. */
  columnTop(wx, wz) {
    const streamed = this.streamer ? streamerColumnTop(this.streamer, wx, wz) : undefined;
    let top = streamed ?? fieldColumnTop(this.field, wx, wz);
    for (const [wy, color] of this.store.solidEntries(wx, wz)) if (color !== 0 && wy > top) top = wy;
    if (top >= 0 && this.colorAt(wx, top, wz) === 0) {
      while (top >= 0 && this.colorAt(wx, top, wz) === 0) top--;
    }
    return top;
  }

  /** Top surface elevation of a column in metres. */
  columnTopMetres(wx, wz) {
    return (this.columnTop(wx, wz) + 1) * this.planck + this.floorMetres;
  }

  /**
   * Dig or place one cubic pixel. `color` is the boxel color (`0` digs the
   * boxel to air). Stores the edit only when it differs from the base color.
   * @returns {boolean} true when the edit was stored
   */
  setVoxel(wx, wy, wz, color) {
    if (!Number.isInteger(wx) || !Number.isInteger(wy) || !Number.isInteger(wz))
      throw new TypeError('Boxel coordinates must be integers');
    if (!Number.isInteger(color) || color < 0 || color > MAX_COLOR)
      throw new RangeError(`Boxel color must be an integer 0..${MAX_COLOR}`);
    if (wy < 0 || wy > this.maxBoxelY) return false;
    const base = fieldColorAt(this.field, wx, wy, wz);
    return this.edits.set(wx, wy, wz, color, base);
  }

  /**
   * Dig or place an `n x n x n` cube of boxels with its minimum corner at
   * (wx, wy, wz). `color` 0 digs the cube. Returns the number of stored edits.
   */
  setBlock(wx, wy, wz, n, color) {
    if (!Number.isInteger(n) || n < 1 || n > WORLD_BLOCK_MAX_BOXELS)
      throw new RangeError(`Boxel block size must be an integer 1..${WORLD_BLOCK_MAX_BOXELS}`);
    if (!Number.isInteger(wx) || !Number.isInteger(wy) || !Number.isInteger(wz))
      throw new TypeError('Boxel coordinates must be integers');
    if (!Number.isInteger(color) || color < 0 || color > MAX_COLOR)
      throw new RangeError(`Boxel color must be an integer 0..${MAX_COLOR}`);
    let changed = 0;
    for (let dy = 0; dy < n; dy++) for (let dz = 0; dz < n; dz++) for (let dx = 0; dx < n; dx++) {
      if (this.setVoxel(wx + dx, wy + dy, wz + dz, color)) changed++;
    }
    return changed;
  }

  /**
   * First solid world boxel along a straight ray in metres. Walks the fine
   * 1x1x1 Planck grid with a boxel DDA and reads the CPU mirror. Returns the
   * hit boxel, its color, the face normal and the distance in metres.
   */
  raycast(origin, direction, maxDist = WORLD_RAYCAST_MAX_METRES) {
    const P = this.planck;
    const len = Math.hypot(direction.x, direction.y, direction.z);
    if (!(len > 0)) return null;
    const dx = direction.x / len, dy = direction.y / len, dz = direction.z / len;
    const ox = origin.x / P, oy = (origin.y - this.floorMetres) / P, oz = origin.z / P;
    const tStart = WORLD_RAY_EPS;
    const tExit = maxDist / P;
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
    while (t <= tExit) {
      if (cy >= 0 && cy <= this.maxBoxelY) {
        const color = this.colorAt(cx, cy, cz);
        if (color !== 0) return {wx: cx, wy: cy, wz: cz, color, nx, ny, nz, distance: t * P};
      }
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

export {mod, AIR, SOIL, GRASS, STONE, GRASS_COLOR, SOIL_COLOR, STONE_COLOR, PLACE_COLOR};
