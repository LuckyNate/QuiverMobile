/**
 * Planck — the atomic volume of the world, and the addressing system.
 *
 * A Planck (PL) is the smallest space cell. It has one fixed integer address
 * (x, y, z), a boolean `occupied` query, and an `occupant()` material query.
 * Matter moving through the world changes which Plancks are occupied. It never
 * moves the address grid and never moves the partition that holds it.
 *
 * Empty Plancks are not stored and not acknowledged. There is no mesh, no
 * surface and no triangle anywhere in the world model: matter is a set of
 * fully occupied Plancks. A Mixel is one packed rectangular prism of full
 * Plancks, with a PL address, three PL extents and one occupant.
 *
 * ============================================================================
 * ADDRESSING SYSTEM
 * ============================================================================
 *
 * Units and world box
 * -------------------
 *   PER_METER = 100 PL      one Planck edge is 1 cm (0.01 m)
 *   CHUNK     = 64 cells    one finest chunk edge is 64 PL = 64 cm at LOD 0
 *   DEPTH     = 6           pure binary octree: 64 -> 32 -> 16 -> 8 -> 4 -> 2 -> 1 cell
 *   SIDE      = 1600        finest chunks along X and Z in the periodic sandbox
 *   PERIOD    = SIDE * CHUNK = 102400 PL = 1024 m
 *   LIMIT     = 5120 PL = 51.2 m vertical half-extent; Y is in [-LIMIT, LIMIT)
 *   WIDTH     = 2 * CHUNK = 128 PL (1.28 m): streamed tile pairs two X chunks
 *
 * Level of detail
 * ---------------
 * One chunk octree always has 64 cells per edge. Its LOD level chooses the
 * cell edge in base Plancks:
 *
 *   LOD 0: 1 PL (1 cm)   chunk edge 64 PL  (0.64 m)
 *   LOD 1: 2 PL (2 cm)   chunk edge 128 PL (1.28 m)
 *   LOD 2: 4 PL (4 cm)   chunk edge 256 PL (2.56 m)
 *   LOD 3: 8 PL (8 cm)   chunk edge 512 PL (5.12 m)
 *
 * Every LOD cell edge is a power of two Plancks, so the same 64^3 octree
 * reaches one cell at its leaf. A coarse cell covers an aligned cube of that
 * many base Plancks. The shared fixed partition stores chunks of every LOD;
 * the streaming court chooses one LOD per chunk column by square rings around
 * the player.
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
 * Fixed chunk partition
 * ---------------------
 * Divide each world coordinate by the chunk edge with floor (Euclidean
 * division), not truncation. This gives the fixed chunk coordinate c and the
 * local coordinate l inside that chunk:
 *
 *   c = floor(u / (CHUNK * cell))
 *   l = u - edge * floor(u / edge)         in [0, edge)
 *
 * Negative addresses stay ordered: u = -1 maps to chunk -1.
 *
 * ============================================================================
 * FRACTAL OCTREE EQUATION
 * ============================================================================
 *
 * Every fixed CHUNK x CHUNK x CHUNK root is a self-similar nested octree. One
 * node of edge s splits into eight equal children of edge s/2:
 *
 *   s_0 = 64,   s_{k+1} = s_k / 2,   k = 0 .. DEPTH - 1
 *   sizes:      64 -> 32 -> 16 -> 8 -> 4 -> 2 -> 1 PL
 *
 * The terminal node, s_DEPTH = 1, is a single Planck leaf: it is boolean true
 * (occupied) or false (empty). There is no intermediate brick or bit mask.
 * Every uniform node at any depth collapses to boolean true or false, so a
 * query can stop early before it reaches a leaf.
 *
 * A Planck address selects its leaf by one child digit per level. With local
 * coordinates (lx, ly, lz) in [0, 64) and bit(l, i) = floor(l / 2^i) mod 2:
 *
 *   digit(i) = bit(lx, i) + 2 * bit(ly, i) + 4 * bit(lz, i)      in [0, 8)
 *
 * The tree descends most significant digit first: i = DEPTH - 1, ..., 0.
 * X is bit 0 of the digit, Y is bit 1 and Z is bit 2, so child index
 * x + 2*y + 4*z matches the geometric octant of the child.
 *
 * Pack the path as the Morton code M of the Planck:
 *
 *   M = sum over i = 0 .. DEPTH-1 of digit(i) * 8^i             in [0, 8^DEPTH)
 *   M in [0, 262144) for DEPTH = 6
 *
 * Prefix form: start with P = 0 at the root. Appending child c gives
 * P' = 8 * P + c. The parent is floor(P / 8) and the last child is P mod 8.
 * Keep the depth because leading zero digits are significant.
 *
 * Inverse map
 * -----------
 * Given chunk (cx, cy, cz) and Morton code M, recover the local address:
 *
 *   digit(i) = floor(M / 8^i) mod 8 = (M >> (3*i)) & 7
 *   lx = sum bit(digit(i), 0) * 2^i
 *   ly = sum bit(digit(i), 1) * 2^i
 *   lz = sum bit(digit(i), 2) * 2^i
 *   x = CHUNK * cx + lx        (same form for y and z)
 *
 * Worked example: address (75, 16, 27) lies in chunk (1, 0, 0) at local
 * (11, 16, 27). The path digits are 0 -> 6 -> 5 -> 0 -> 5 -> 5, so
 * M = 6*8^4 + 5*8^3 + 5*8 + 5 = 27181. addressFrom(1, 0, 0, 27181) returns
 * Planck(75, 16, 27).
 *
 * ============================================================================
 * HASHED SPATIAL PARTITION
 * ============================================================================
 *
 * One octree root is fixed to one chunk address (cx, cy, cz). Roots live in a
 * hash table keyed by that fixed location. The key comes from chunk
 * coordinates only, never from occupied content. Adding or clearing matter
 * changes the tree contents, never which tree a Planck belongs to. A missing
 * root answers empty.
 *
 *   chunkKey = wrap(cx, SIDE) + SIDE * (wrap(cz, SIDE) + SIDE * (cy + SIDE/2))
 *
 * cy is bounded to [-SIDE/2, SIDE/2) = [-80, 80). X and Z wrap over SIDE.
 *
 * The sandbox streamer tiles two X-adjacent chunk columns (WIDTH = 2 * CHUNK
 * = 128 PL) with vertical layers of CHUNK height. Their fixed horizontal hash
 * is only a lookup detail for the streamer:
 *
 *   tileHash(i, k) = wrap(i, PERIOD / WIDTH) + (PERIOD / WIDTH) * wrap(k, SIDE)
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
/** Cells per edge in one chunk octree (64 cells at every LOD). */
export const CHUNK = 64;
/** Number of equal binary octree splits from chunk root to one cell leaf. */
export const DEPTH = 6;
/** Finest chunks along X and Z in the periodic sandbox world. */
export const SIDE = 1600;
/** World period in Plancks along X and Z (1024 m). */
export const PERIOD = SIDE * CHUNK;
/** Vertical half-extent in Plancks (51.2 m): Y is in [-LIMIT, LIMIT). */
export const LIMIT = 5120;
/** Tile width used by the sandbox streamer: two X-adjacent chunk columns. */
export const WIDTH = 2 * CHUNK;

/** LOD levels: cell edge in base Plancks (1, 2, 4 and 8 cm). */
export const LODS = Object.freeze([1, 2, 4, 8]);
/** Number of LOD levels. */
export const LOD_COUNT = LODS.length;
/** Coarsest LOD index. */
export const MAX_LOD = LOD_COUNT - 1;
const checkLod = lod => {
  if (!Number.isInteger(lod) || lod < 0 || lod >= LOD_COUNT)
    throw new RangeError(`LOD level must be an integer in [0, ${LOD_COUNT})`);
  return lod;
};
/** Cell edge in Plancks for one LOD level. */
export const lodCell = lod => LODS[checkLod(lod)];
/** Chunk edge in Plancks for one LOD level (CHUNK cells). */
export const lodEdge = lod => CHUNK * LODS[checkLod(lod)];
/** Chunks per horizontal world period at one LOD level. */
export const lodSIDE = lod => SIDE / LODS[checkLod(lod)];
/** Vertical chunk layers from y = 0 to LIMIT at one LOD level. */
export const lodHeight = lod => LIMIT / lodEdge(lod);

/** Canonical positive remainder in [0, n). */
export const wrap = (v, n = PERIOD) => v - n * Math.floor(v / n);

/** Fixed chunk coordinate containing a single axis address. */
export const chunkCoord = u => Math.floor(u / CHUNK);

/** Local coordinate in [0, CHUNK) inside the fixed chunk. */
export const localCoord = u => u - CHUNK * Math.floor(u / CHUNK);

/** Sandbox tile hash for a fixed pair of horizontal chunk columns. */
export const tileHash = (i, k) => wrap(i, PERIOD / WIDTH) + (PERIOD / WIDTH) * wrap(k, SIDE);

/**
 * Canonical streaming id for one chunk at one LOD level. Distinct LODs and
 * locations give distinct ids; horizontal coordinates wrap on the period.
 */
export const lodChunkId = (lod, cx, cz) => {
  if (!Number.isInteger(lod) || lod < 0 || lod >= LOD_COUNT)
    throw new RangeError(`LOD level must be an integer in [0, ${LOD_COUNT})`);
  const n = lodSIDE(lod);
  return lod * SIDE * SIDE + wrap(cx, n) + n * wrap(cz, n);
};

/**
 * Decompose a world Planck address into its fixed chunk, chunk-local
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
  const cx = Math.floor(x / CHUNK), cy = Math.floor(y / CHUNK), cz = Math.floor(z / CHUNK);
  const lx = x - cx * CHUNK, ly = y - cy * CHUNK, lz = z - cz * CHUNK;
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
 * Rebuild a Planck address from its fixed chunk and Morton code. Inverse of
 * `decompose`. The returned Planck has no partition.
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
  return new Planck(CHUNK * cx + lx, CHUNK * cy + ly, CHUNK * cz + lz);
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
