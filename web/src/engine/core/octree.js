/**
 * Fixed-location octree partition.
 *
 * ============================================================================
 * WORLD MODEL vs CAMERA
 * ============================================================================
 *
 * The world stores full Plancks and full Mixels. A Mixel is one rectangular
 * prism record that marks its Plancks occupied by one occupant; it is not a
 * mesh and has no faces. This module never builds meshes or surfaces.
 *
 * Visibility is only a camera concern. A Mixel hidden inside other occupied
 * Mixels still exists, still occupies its Plancks and still answers occupant
 * queries. The renderer may skip drawing a fully hidden Mixel, but that skip
 * never removes it from the partition.
 *
 * ============================================================================
 * FIXED-LOCATION TREE
 * ============================================================================
 *
 * One octree root is fixed to one 40 x 40 x 40 Planck chunk. The root address
 * is the chunk coordinate (cx, cy, cz) = (floor(x/40), floor(y/40),
 * floor(z/40)). The tree follows the fractal split defined in planck.js:
 *
 *   size 40 -> 20 -> 10 -> 5 PL      (BRICK = 5 is the terminal leaf)
 *
 * Node representation:
 *   - boolean true                 uniformly full 40^3 / subvolume
 *   - boolean false                uniformly empty
 *   - Array(8)                     internal node, children indexed
 *                                  x + 2*y + 4*z (X is bit 0, Y bit 1, Z bit 2)
 *   - Uint32Array(4)               terminal 5 x 5 x 5 brick occupancy mask
 *
 * A terminal brick uses local bit b = rx + 5*rz + 25*ry, stored in word
 * floor(b / 32) at bit b mod 32. A uniform node answers a query before the
 * walk reaches individual Plancks.
 *
 * Each chunk tree is stored in a hash table keyed by its fixed chunk location.
 * Keys come from chunk coordinates only, never from matter or from tree
 * identity. A missing chunk entry answers empty. Adding or clearing Mixels
 * changes the tree contents, never the fixed location of any Planck.
 *
 * X and Z repeat with the world period SIDE = 256 chunks; Y is bounded to
 * chunk coordinates [-128, 128). The hash key packs the canonical chunk
 * coordinate into one integer:
 *
 *   key = wrap(cx, 256) + 256 * (wrap(cz, 256) + 256 * (cy + 128))
 *
 * ============================================================================
 * MIXEL OWNERSHIP
 * ============================================================================
 *
 * `Partition.addMixel` stores the full Mixel record and fills its Plancks into
 * the fixed chunk trees it overlaps. A Mixel may cross fixed chunk boundaries;
 * it is registered in every chunk it touches and every touched tree gets the
 * matching local cells. Queries:
 *
 *   occupiedAt(x, y, z)  -> boolean occupancy from the octrees
 *   mixelAt(x, y, z)     -> the Mixel record that owns this occupied Planck
 *   occupantAt(x, y, z)  -> material properties of that Mixel (null if empty)
 *   planck(x, y, z)      -> a Planck bound to this partition
 *
 * Stored Mixels must not overlap. This invariant holds for output of the
 * greedy packer (`packer.js`).
 */
import {
  Planck, CHUNK, BRICK, SIDE, wrap, localCoord
} from './planck.js';

const CHUNK_CELLS = CHUNK ** 3;
const BRICK_CELLS = BRICK ** 3;
const WORD3_FULL = (1 << (BRICK_CELLS - 96)) - 1; // bits 96..124 = 0x1fffffff

const validLocal = v => Number.isInteger(v) && v >= 0 && v < CHUNK;

/**
 * Build a chunk occupancy root from a local solid source.
 *
 * @param {Uint8Array|((x:number,y:number,z:number)=>boolean)} solid
 *   Either a dense CHUNK^3 mask indexed x + CHUNK*(z + CHUNK*y), or a
 *   predicate over chunk-local integer coordinates. Values are occupancy
 *   booleans; a dense mask is read as 0 = empty, nonzero = full.
 * @returns {boolean|Array|Uint32Array} root node for one fixed chunk
 */
export function buildChunk(solid) {
  let at;
  if (typeof solid === 'function') at = solid;
  else {
    if (!solid || solid.length !== CHUNK_CELLS)
      throw new TypeError(`Chunk mask must have ${CHUNK_CELLS} cells or be a predicate`);
    at = (x, y, z) => solid[x + CHUNK * (z + CHUNK * y)] !== 0;
  }
  const visit = (x, y, z, size) => {
    if (size === BRICK) {
      const bits = new Uint32Array(4);
      let n = 0;
      for (let j = 0; j < BRICK; j++) for (let k = 0; k < BRICK; k++) for (let i = 0; i < BRICK; i++) {
        if (!at(x + i, y + j, z + k)) continue;
        const b = i + BRICK * k + BRICK * BRICK * j;
        bits[b >>> 5] |= 1 << (b & 31);
        n++;
      }
      return n === 0 ? false : n === BRICK_CELLS ? true : bits;
    }
    const half = size / 2, children = [];
    for (let i = 0; i < 8; i++)
      children.push(visit(x + (i & 1) * half, y + ((i >> 1) & 1) * half, z + ((i >> 2) & 1) * half, half));
    return typeof children[0] === 'boolean' && children.every(c => c === children[0]) ? children[0] : children;
  };
  return visit(0, 0, 0, CHUNK);
}

/**
 * Occupancy query for a chunk-local Planck address.
 * @param {boolean|Array|Uint32Array} root fixed chunk octree root
 * @param {number} x local coordinate 0..39
 * @param {number} y local coordinate 0..39
 * @param {number} z local coordinate 0..39
 * @returns {boolean}
 */
export function chunkOccupied(root, x, y, z) {
  if (!validLocal(x) || !validLocal(y) || !validLocal(z))
    throw new RangeError(`Chunk-local Planck address out of range: (${x}, ${y}, ${z})`);
  if (!root) return false;
  if (typeof root === 'boolean') return root;
  for (let half = CHUNK / 2; half >= BRICK; half /= 2) {
    if (typeof root === 'boolean') return root;
    root = root[(x >= half ? 1 : 0) | (y >= half ? 2 : 0) | (z >= half ? 4 : 0)];
    x %= half; y %= half; z %= half;
  }
  if (typeof root === 'boolean') return root;
  const b = x + BRICK * z + BRICK * BRICK * y;
  return !!(root[b >>> 5] & (1 << (b & 31)));
}

function setNode(node, x, y, z, size, value) {
  if (typeof node === 'boolean' && node === value) return node;
  if (size === BRICK) {
    let bits;
    if (node === false) bits = new Uint32Array(4);
    else if (node === true) {
      bits = new Uint32Array(4).fill(0xffffffff);
      bits[3] = WORD3_FULL;
    } else bits = node;
    const b = x + BRICK * z + BRICK * BRICK * y;
    const w = b >>> 5, mask = 1 << (b & 31);
    if (value) bits[w] |= mask; else bits[w] &= ~mask;
    if (!(bits[0] | bits[1] | bits[2] | bits[3])) return false;
    if (bits[0] === 0xffffffff && bits[1] === 0xffffffff && bits[2] === 0xffffffff && bits[3] === WORD3_FULL) return true;
    return bits;
  }
  const half = size / 2;
  const index = (x >= half ? 1 : 0) | (y >= half ? 2 : 0) | (z >= half ? 4 : 0);
  const children = typeof node === 'boolean' ? new Array(8).fill(node) : node;
  children[index] = setNode(children[index], x % half, y % half, z % half, half, value);
  if (typeof children[0] === 'boolean' && children.every(c => c === children[0])) return children[0];
  return children;
}

/**
 * Set one chunk-local Planck occupied or empty and return the new root.
 * Uniform nodes expand only along the changed path and collapse again when a
 * whole node becomes uniform. Roots are owned by the caller/partition.
 */
export function setChunkOccupied(root, x, y, z, value = true) {
  if (!validLocal(x) || !validLocal(y) || !validLocal(z))
    throw new RangeError(`Chunk-local Planck address out of range: (${x}, ${y}, ${z})`);
  return setNode(root ?? false, x, y, z, CHUNK, Boolean(value));
}

/**
 * Canonical integer hash key for a fixed chunk location, or null when cy is
 * outside the vertical world range. X and Z wrap with SIDE chunks.
 */
export function chunkKey(cx, cy, cz) {
  if (!Number.isInteger(cx) || !Number.isInteger(cy) || !Number.isInteger(cz))
    throw new TypeError('Chunk coordinates must be integers');
  if (cy < -SIDE / 2 || cy >= SIDE / 2) return null;
  return wrap(cx, SIDE) + SIDE * (wrap(cz, SIDE) + SIDE * (cy + SIDE / 2));
}

/**
 * Hashed fixed-location octree partition holding full Mixel records.
 *
 * Each map entry is `{cx, cy, cz, root, mixels}` with canonical chunk
 * coordinates, the fixed chunk octree root, and the Set of Mixels overlapping
 * that chunk. All Mixels are also held in `this.mixels`.
 */
export class Partition {
  constructor() {
    this.chunks = new Map();
    this.mixels = new Set();
  }

  /** Number of fixed chunks currently present in the hash table. */
  get chunkCount() { return this.chunks.size; }

  /** Number of stored full Mixel records. */
  get mixelCount() { return this.mixels.size; }

  /** Entry for a fixed chunk location, or null when absent. */
  chunk(cx, cy, cz) {
    const key = chunkKey(cx, cy, cz);
    return key === null ? null : this.chunks.get(key) ?? null;
  }

  /** Occupancy query from the fixed chunk octrees. */
  occupiedAt(x, y, z) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
      throw new TypeError('Planck address must be integers');
    const cy = Math.floor(y / CHUNK);
    const key = chunkKey(Math.floor(x / CHUNK), cy, Math.floor(z / CHUNK));
    if (key === null) return false;
    const entry = this.chunks.get(key);
    if (!entry) return false;
    return chunkOccupied(entry.root, localCoord(x), localCoord(y), localCoord(z));
  }

  /** Mixel record that owns an occupied Planck, or null. */
  mixelAt(x, y, z) {
    if (!this.occupiedAt(x, y, z)) return null;
    const cy = Math.floor(y / CHUNK);
    const key = chunkKey(Math.floor(x / CHUNK), cy, Math.floor(z / CHUNK));
    const entry = this.chunks.get(key);
    if (!entry) return null;
    // Stored Mixels use canonical X/Z addresses; wrap the query to match.
    const qx = wrap(x), qz = wrap(z);
    for (const m of entry.mixels)
      if (qx >= m.x && qx < m.maxX && y >= m.y && y < m.maxY && qz >= m.z && qz < m.maxZ) return m;
    return null;
  }

  /** Material properties of the Mixel that owns this Planck, or null. */
  occupantAt(x, y, z) {
    return this.mixelAt(x, y, z)?.occupant ?? null;
  }

  /** A Planck bound to this partition (reads live occupancy on demand). */
  planck(x, y, z) {
    return new Planck(x, y, z, this);
  }

  /**
   * Store one full Mixel record: adds it to the world Mixel set, registers it
   * in every fixed chunk it overlaps, and fills the matching cells in those
   * chunk octree roots. Stored Mixels must not overlap.
   */
  addMixel(mixel) {
    if (!mixel || !Number.isInteger(mixel.x) || !Number.isInteger(mixel.y) || !Number.isInteger(mixel.z) ||
        !Number.isInteger(mixel.w) || !Number.isInteger(mixel.h) || !Number.isInteger(mixel.l) ||
        mixel.w <= 0 || mixel.h <= 0 || mixel.l <= 0)
      throw new TypeError('addMixel expects a Mixel record with integer address and positive integer extents');
    if (this.mixels.has(mixel)) return this;
    this.mixels.add(mixel);
    const cx0 = Math.floor(mixel.x / CHUNK), cx1 = Math.floor((mixel.maxX - 1) / CHUNK);
    const cy0 = Math.floor(mixel.y / CHUNK), cy1 = Math.floor((mixel.maxY - 1) / CHUNK);
    const cz0 = Math.floor(mixel.z / CHUNK), cz1 = Math.floor((mixel.maxZ - 1) / CHUNK);
    for (let cy = cy0; cy <= cy1; cy++) {
      if (cy < -SIDE / 2 || cy >= SIDE / 2) continue;
      for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
        const key = chunkKey(cx, cy, cz);
        let entry = this.chunks.get(key);
        if (!entry) {
          entry = {cx: wrap(cx, SIDE), cy, cz: wrap(cz, SIDE), root: false, mixels: new Set()};
          this.chunks.set(key, entry);
        }
        entry.mixels.add(mixel);
        const ox = cx * CHUNK, oy = cy * CHUNK, oz = cz * CHUNK;
        const x0 = Math.max(mixel.x, ox), x1 = Math.min(mixel.maxX, ox + CHUNK);
        const y0 = Math.max(mixel.y, oy), y1 = Math.min(mixel.maxY, oy + CHUNK);
        const z0 = Math.max(mixel.z, oz), z1 = Math.min(mixel.maxZ, oz + CHUNK);
        let root = entry.root;
        for (let y = y0; y < y1; y++) for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++)
          root = setChunkOccupied(root, x - ox, y - oy, z - oz, true);
        entry.root = root;
      }
    }
    return this;
  }

  /** Store several Mixels in order. */
  addMixels(mixels) {
    for (const mixel of mixels) this.addMixel(mixel);
    return this;
  }

  /** Remove every chunk tree and Mixel record. */
  clear() {
    this.chunks.clear();
    this.mixels.clear();
  }
}
