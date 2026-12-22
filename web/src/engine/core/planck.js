/**
 * Planck — the atomic volume of the world, and the addressing system.
 *
 * A Planck (PL) is the smallest space cell: 1 cm cubes. Matter moving through
 * the world changes which Plancks are occupied. It never moves the address
 * grid and never moves the partition that holds it.
 *
 * Units and world box
 * -------------------
 *   PER_METER  = 100 PL      one Planck edge is 1 cm (0.01 m)
 *   CHUNK      = 400 PL      one streamed terrain chunk edge is 400 PL (4 m)
 *   ROOT       = 64 PL       one fixed octree root cube: 64^3 cells (0.64 m)
 *   DEPTH      = 6           64 -> 32 -> 16 -> 8 -> 4 -> 2 -> 1 cell per root
 *   SIDE       = 1600        octree roots along X and Z in the periodic world
 *   CHUNK_SIDE = 256         streamed 4 m chunks along X and Z
 *   PERIOD     = 102400 PL   = 1024 m period along X and Z
 *   LIMIT      = 6400 PL     vertical half-extent; Y in [-64 m, 64 m)
 *   WIDTH      = 2 * ROOT    legacy streamed tile width (1.28 m)
 *
 * Terrain is streamed and drawn in 4 m chunks of 400 x 400 full-resolution
 * 1 cm columns. A terrain chunk record holds the column heights and its full
 * Mixel records. Those Mixels live in the same fixed octree partition as
 * every other Mixel: the partition fills the fixed 64 PL octree roots that a
 * Mixel overlaps, so rendering, solidity and material collision still read
 * one shared tree. A 3 x 3 court of 4 m chunks (12 m square) stays loaded
 * around the player; beyond it the view dithers to the smooth heightfield.
 *
 * X and Z repeat with period PERIOD. Y is bounded to [-LIMIT, LIMIT) and does
 * not wrap. Canonical horizontal address:
 *
 *   wrap(u) = u - PERIOD * floor(u / PERIOD)        in [0, PERIOD)
 *
 * The identity of a Planck is its integer triple (x, y, z) in world space.
 * Array offsets and instance indices are temporary views and are never
 * addresses.
 *
 * Fixed octree roots
 * ------------------
 * Divide each world coordinate by ROOT with floor (Euclidean division), not
 * truncation. This gives the fixed root coordinate c and the local coordinate
 * l inside that root:
 *
 *   c = floor(u / ROOT)
 *   l = u - ROOT * floor(u / ROOT)         in [0, ROOT)
 *
 * Every root has DEPTH equal binary splits to one Planck leaf. Child index is
 * x + 2*y + 4*z and the Morton code is built least significant digit last.
 *
 * A Planck can be bound to any partition object that implements:
 *
 *   occupiedAt(x, y, z) -> boolean
 *   occupantAt(x, y, z) -> material properties (or null/undefined)
 *
 * `occupied` is a boolean property. `occupant()` is the material query and
 * returns null for empty space. An unbound Planck is pure address math and
 * reports empty.
 */

/** Plancks per metre. One Planck edge is 1 cm. */
export const PER_METER = 100;
/** Cells per edge in one fixed octree root (64 cells, 6 binary splits). */
export const ROOT = 64;
/** Number of equal binary octree splits from root to one Planck leaf. */
export const DEPTH = 6;
/** Streamed terrain chunk edge in Plancks: 400 PL = 4 m. */
export const CHUNK = 400;
/** Octree roots along X and Z in the periodic world. */
export const SIDE = 1600;
/** World period in Plancks along X and Z (1024 m). */
export const PERIOD = SIDE * ROOT;
/** Streamed terrain chunks along X and Z in the periodic world. */
export const CHUNK_SIDE = PERIOD / CHUNK;
/** Vertical half-extent in Plancks (64 m): Y is in [-LIMIT, LIMIT). */
export const LIMIT = 6400;
/** Tile width used by the legacy streamer: two X-adjacent octree roots. */
export const WIDTH = 2 * ROOT;

/** Canonical positive remainder in [0, n). */
export const wrap = (v, n = PERIOD) => v - n * Math.floor(v / n);

/** Fixed octree root coordinate containing a single axis address. */
export const chunkCoord = u => Math.floor(u / ROOT);

/** Local coordinate in [0, ROOT) inside the fixed octree root. */
export const localCoord = u => u - ROOT * Math.floor(u / ROOT);

/** Streamed terrain chunk coordinate containing a single axis address. */
export const terrainChunkCoord = u => Math.floor(u / CHUNK);

/** Canonical streaming id for one 4 m terrain chunk column. */
export const chunkId = (cx, cz) => {
  if (!Number.isInteger(cx) || !Number.isInteger(cz))
    throw new TypeError('Chunk coordinates must be integers');
  return wrap(cx, CHUNK_SIDE) + CHUNK_SIDE * wrap(cz, CHUNK_SIDE);
};

/** Legacy sandbox tile hash for a fixed pair of horizontal octree columns. */
export const tileHash = (i, k) => wrap(i, PERIOD / WIDTH) + (PERIOD / WIDTH) * wrap(k, SIDE);

/**
 * Decompose a world Planck address into its fixed octree root, root-local
 * coordinates, octree path from the root and Morton code of its leaf.
 *
 * @param {number} x integer world address
 * @param {number} y integer world address
 * @param {number} z integer world address
 * @returns {{
 *   chunk:{x:number,y:number,z:number},
 *   local:{x:number,y:number,z:number},
 *   path:number[],
 *   morton:number
 * }}
 */
export function decompose(x, y, z) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
    throw new TypeError('Planck address must be integers');
  const cx = Math.floor(x / ROOT), cy = Math.floor(y / ROOT), cz = Math.floor(z / ROOT);
  const lx = x - cx * ROOT, ly = y - cy * ROOT, lz = z - cz * ROOT;
  const digit = i => ((lx >> i) & 1) + 2 * ((ly >> i) & 1) + 4 * ((lz >> i) & 1);
  const path = [];
  let morton = 0;
  for (let i = DEPTH - 1; i >= 0; i--) {
    const d = digit(i);
    path.push(d);
    morton = morton * 8 + d;
  }
  return {
    chunk: {x: cx, y: cy, z: cz},
    local: {x: lx, y: ly, z: lz},
    path, morton
  };
}

/**
 * Rebuild a Planck address from its fixed octree root and Morton code.
 * Inverse of `decompose`. The returned Planck has no partition.
 */
export function addressFrom(cx, cy, cz, morton) {
  if (!Number.isInteger(cx) || !Number.isInteger(cy) || !Number.isInteger(cz))
    throw new TypeError('Chunk coordinates must be integers');
  if (!Number.isInteger(morton) || morton < 0 || morton >= 8 ** DEPTH)
    throw new RangeError(`Morton code must be an integer in [0, ${8 ** DEPTH})`);
  let lx = 0, ly = 0, lz = 0;
  for (let i = 0; i < DEPTH; i++) {
    const digit = (morton >> (3 * i)) & 7;
    lx |= (digit & 1) << i;
    ly |= ((digit >> 1) & 1) << i;
    lz |= ((digit >> 2) & 1) << i;
  }
  return new Planck(ROOT * cx + lx, ROOT * cy + ly, ROOT * cz + lz);
}

/**
 * A Planck address bound (optionally) to its spatial partition.
 *
 * The address is immutable and fixed in world space. Occupancy is not stored
 * on the Planck record; it is read from the fixed-location partition so every
 * query sees the current state of the same cell.
 */
export class Planck {
  /**
   * @param {number} x integer world address
   * @param {number} y integer world address
   * @param {number} z integer world address
   * @param {{occupiedAt:Function, occupantAt?:Function}|null} partition
   */
  constructor(x, y, z, partition = null) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
      throw new TypeError('Planck address must be integers');
    this.x = x; this.y = y; this.z = z;
    this.partition = partition;
    Object.freeze(this);
  }

  /** True when this Planck holds matter. Empty when no partition is bound. */
  get occupied() {
    return this.partition ? Boolean(this.partition.occupiedAt(this.x, this.y, this.z)) : false;
  }

  /**
   * Occupant query for material properties. Returns null for empty space or
   * when the partition has no occupant record for this cell.
   */
  occupant() {
    if (!this.occupied) return null;
    return this.partition.occupantAt?.(this.x, this.y, this.z) ?? null;
  }

  /** Same fixed address, bound to another partition. */
  withPartition(partition) {
    return new Planck(this.x, this.y, this.z, partition);
  }

  /** Address equality, independent of partition. */
  equals(other) {
    return !!other && this.x === other.x && this.y === other.y && this.z === other.z;
  }

  toString() {
    return `PL(${this.x}, ${this.y}, ${this.z})`;
  }
}
