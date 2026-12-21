/**
 * Planck — the atomic volume of the world.
 *
 * A Planck (PL) is the smallest space cell whose occupancy can change on its
 * own. It has one fixed integer address (x, y, z). Matter moving through the
 * world changes which Plancks are occupied; it never changes the address of a
 * Planck and never moves the partition that holds it.
 *
 * ============================================================================
 * ADDRESSING SYSTEM
 * ============================================================================
 *
 * Units and world box
 * -------------------
 *   PER_METER = 10 PL       one Planck edge is 10 cm (0.1 m)
 *   CHUNK     = 40 PL       one chunk edge is 4 m
 *   BRICK     = 5 PL        terminal leaf edge inside a chunk
 *   DEPTH     = 3           CHUNK = BRICK * 2^DEPTH (40 = 5 * 2^3)
 *   SIDE      = 256         chunks along X and Z in the periodic sandbox
 *   PERIOD    = SIDE * CHUNK = 10240 PL = 1024 m
 *   LIMIT     = PERIOD / 2 = 5120 PL = 512 m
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
 * For each coordinate u, Euclidean division by CHUNK gives the fixed chunk
 * coordinate and the local coordinate inside that chunk:
 *
 *   c = floor(u / CHUNK)
 *   l = u - CHUNK * floor(u / CHUNK)      in [0, 40)
 *
 * floor/remainder (not truncation) keeps negative addresses ordered: u = -1
 * maps to chunk -1, local 39.
 *
 * ============================================================================
 * FRACTAL OCTREE EQUATION
 * ============================================================================
 *
 * Each fixed 40 x 40 x 40 chunk is the root of a nested octree. The recursion
 * halves the node edge three times down to the terminal brick:
 *
 *   s_0 = 40,  s_{k+1} = s_k / 2  ->  40, 20, 10, 5
 *
 * Splitting stops at s_3 = 5 because 5 is the atomic brick; a non-uniform
 * terminal node stores its 125 occupancy bits in four 32-bit words. A uniform
 * node collapses to boolean true (full) or false (empty), so a query can stop
 * before reaching individual Plancks.
 *
 * Brick coordinates and title remainders
 * ---------------------------------------
 * Decompose each chunk-local coordinate l into a brick coordinate q and a
 * remainder r inside the 5 x 5 x 5 terminal brick:
 *
 *   l = 5 * q + r,   q = floor(l / 5) in [0, 8),   r = l mod 5 in [0, 5)
 *
 * Only q takes part in the three binary splits. Let bit(q, i) be bit i of q:
 *
 *   bit(q, i) = floor(q / 2^i) mod 2,   i in {2, 1, 0}
 *
 * Child index at depth i (X is bit 0, Y is bit 1, Z is bit 2):
 *
 *   digit(i) = bit(qx, i) + 2 * bit(qy, i) + 4 * bit(qz, i)   in [0, 8)
 *
 * The path descends most significant digit first: digit(2), digit(1),
 * digit(0). Packed as the Morton code M of the brick:
 *
 *   M = 64 * digit(2) + 8 * digit(1) + digit(0)                 in [0, 512)
 *
 * Prefix form: start with P = 0 at the root. Appending child c gives
 * P' = 8 * P + c. The parent is floor(P / 8) and the last child is P mod 8.
 * Keep the depth because leading zero digits are significant.
 *
 * Terminal brick bit
 * ------------------
 * Inside the 5 x 5 x 5 leaf, with remainders (rx, ry, rz):
 *
 *   b = rx + 5 * rz + 25 * ry                                  in [0, 125)
 *   word = floor(b / 32)                                       in [0, 4)
 *   bit  = b mod 32
 *
 * Four 32-bit words hold 128 bits; three are unused.
 *
 * Inverse map
 * -----------
 * Given chunk (cx, cy, cz), Morton code M and brick bit b:
 *
 *   digit(2) = floor(M / 64), digit(1) = floor(M / 8) mod 8,
 *   digit(0) = M mod 8
 *   qx = sum(bit(digit(i), 0) * 2^i), qy uses bit 1, qz uses bit 2
 *   rx = b mod 5, rz = floor(b / 5) mod 5, ry = floor(b / 25)
 *   x = 40 * cx + 5 * qx + rx   (same form for y and z)
 *
 * Worked example (docs/DESIGN.md section 4.3): address (53, 16, 27) lies in
 * chunk (1, 0, 0) at local (13, 16, 27). Then q = (2, 3, 5) and r = (3, 1, 2),
 * path digits are 4 -> 3 -> 6, M = 286 (in [0, 512)), b = 38, word 1, bit 6.
 *
 * ============================================================================
 * HASHED SPATIAL PARTITION
 * ============================================================================
 *
 * Each root is one fixed 40^3 chunk octree at its fixed chunk address
 * (cx, cy, cz). Roots are stored in a hash table keyed by that fixed location:
 * the key comes from the chunk coordinates, never from occupied content, and
 * inserting or clearing matter never changes which tree a Planck belongs to.
 *
 * The current sandbox streams tiles that pair two X-adjacent chunk columns
 * (WIDTH = 2 * CHUNK = 80 PL) with vertical layers of CHUNK height. Their
 * horizontal hash key is:
 *
 *   tileId(i, k) = wrap(i, PERIOD / WIDTH) + (PERIOD / WIDTH) * wrap(k, SIDE)
 *
 * where i is the chunk-pair column on X and k is the chunk column on Z; the
 * vertical layer base y selects the layer inside the tile. A missing root
 * answers empty. This hash is a lookup detail only; the Planck address stays
 * absolute.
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

/** Plancks per metre. One Planck edge is 10 cm. */
export const PER_METER = 10;
/** Edge of one terminal fractal brick in Plancks. */
export const BRICK = 5;
/** Edge of one fixed chunk octree root in Plancks. */
export const CHUNK = 40;
/** Number of binary splits from chunk root to terminal brick (40 -> 20 -> 10 -> 5). */
export const DEPTH = 3;
/** Chunks along X and Z in the periodic sandbox world. */
export const SIDE = 256;
/** World period in Plancks along X and Z (1024 m). */
export const PERIOD = SIDE * CHUNK;
/** Vertical half-extent in Plancks: Y is in [-LIMIT, LIMIT). */
export const LIMIT = PERIOD / 2;
/** Tile width used by the sandbox streamer: two X-adjacent chunk columns. */
export const WIDTH = 2 * CHUNK;

/** Canonical positive remainder in [0, n). */
export const wrap = (v, n = PERIOD) => v - n * Math.floor(v / n);

/** Fixed chunk coordinate containing a single axis address. */
export const chunkCoord = u => Math.floor(u / CHUNK);

/** Local coordinate in [0, CHUNK) inside the fixed chunk. */
export const localCoord = u => u - CHUNK * Math.floor(u / CHUNK);

/** Sandbox tile hash for a fixed pair of horizontal chunk columns. */
export const tileHash = (i, k) => wrap(i, PERIOD / WIDTH) + (PERIOD / WIDTH) * wrap(k, SIDE);

/**
 * Decompose a world Planck address into its fixed chunk, chunk-local
 * coordinates, terminal brick coordinates and remainders, octree path,
 * Morton code, and terminal occupancy bit.
 *
 * @param {number} x integer world address
 * @param {number} y integer world address
 * @param {number} z integer world address
 * @returns {{
 *   chunk:{x:number,y:number,z:number},
 *   local:{x:number,y:number,z:number},
 *   brick:{x:number,y:number,z:number},
 *   remainder:{x:number,y:number,z:number},
 *   path:number[],
 *   morton:number,
 *   bit:number, word:number, mask:number
 * }}
 */
export function decompose(x, y, z) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
    throw new TypeError('Planck address must be integers');
  const cx = Math.floor(x / CHUNK), cy = Math.floor(y / CHUNK), cz = Math.floor(z / CHUNK);
  const lx = x - cx * CHUNK, ly = y - cy * CHUNK, lz = z - cz * CHUNK;
  const qx = Math.floor(lx / BRICK), qy = Math.floor(ly / BRICK), qz = Math.floor(lz / BRICK);
  const rx = lx - qx * BRICK, ry = ly - qy * BRICK, rz = lz - qz * BRICK;
  const digit = i => ((qx >> i) & 1) + 2 * ((qy >> i) & 1) + 4 * ((qz >> i) & 1);
  const path = [digit(2), digit(1), digit(0)];
  const morton = 64 * path[0] + 8 * path[1] + path[2];
  const bit = rx + BRICK * rz + BRICK * BRICK * ry;
  return {
    chunk: {x: cx, y: cy, z: cz},
    local: {x: lx, y: ly, z: lz},
    brick: {x: qx, y: qy, z: qz},
    remainder: {x: rx, y: ry, z: rz},
    path, morton,
    bit, word: bit >>> 5, mask: 1 << (bit & 31)
  };
}

/**
 * Rebuild a Planck address from its fixed chunk, Morton brick code and
 * terminal bit. Inverse of `decompose`. The returned Planck has no partition.
 */
export function addressFrom(cx, cy, cz, morton, bit) {
  if (!Number.isInteger(cx) || !Number.isInteger(cy) || !Number.isInteger(cz))
    throw new TypeError('Chunk coordinates must be integers');
  if (!Number.isInteger(morton) || morton < 0 || morton >= 512)
    throw new RangeError('Morton code must be an integer in [0, 512)');
  if (!Number.isInteger(bit) || bit < 0 || bit >= BRICK ** 3)
    throw new RangeError('Brick bit must be an integer in [0, 125)');
  const d2 = Math.floor(morton / 64), d1 = Math.floor(morton / 8) % 8, d0 = morton % 8;
  const digits = [d0, d1, d2];
  let qx = 0, qy = 0, qz = 0;
  for (let i = 0; i < DEPTH; i++) {
    qx |= (digits[i] & 1) << i;
    qy |= ((digits[i] >> 1) & 1) << i;
    qz |= ((digits[i] >> 2) & 1) << i;
  }
  const rx = bit % BRICK, ry = Math.floor(bit / (BRICK * BRICK)), rz = Math.floor(bit / BRICK) % BRICK;
  return new Planck(
    CHUNK * cx + BRICK * qx + rx,
    CHUNK * cy + BRICK * qy + ry,
    CHUNK * cz + BRICK * qz + rz
  );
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
