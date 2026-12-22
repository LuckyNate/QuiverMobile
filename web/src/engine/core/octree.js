/**
 * Fixed-location octree partition.
 *
 * ============================================================================
 * ONE SHARED FIXED PARTITION
 * ============================================================================
 *
 * This is the single spatial data source for every system:
 *
 *   rendering           asks which occupied Mixels/Plancks are visible
 *   physical solidity   asks whether a Planck is full for axial movement
 *   material collision  asks what occupant a Planck holds
 *
 * The octree is fixed in space. Matter moving through the world changes leaf
 * occupancy inside the same tree; it never moves a node or changes a Planck
 * address. Every query starts from a fixed chunk root found by location hash.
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
 * never removes it from the partition. Level of detail is a display smoothness
 * choice, not a second tree.
 *
 * ============================================================================
 * FIXED-LOCATION TREE
 * ============================================================================
 *
 * One octree root is fixed to one ROOT x ROOT x ROOT Planck chunk
 * (ROOT = 64 PL = 6.4 m). The root address is the chunk coordinate
 * (cx, cy, cz) = (floor(x / ROOT), floor(y / ROOT), floor(z / ROOT)).
 * The tree follows the self-similar fractal split in planck.js:
 *
 *   size 64 -> 32 -> 16 -> 8 -> 4 -> 2 -> 1 PL
 *
 * The leaf is one Planck. Node representation:
 *   - boolean true                 uniformly full node
 *   - boolean false                uniformly empty node
 *   - Array(8)                     internal node; children indexed
 *                                  x + 2*y + 4*z (X is bit 0, Y bit 1, Z bit 2)
 *
 * At size 1 the node is boolean true or false: one Planck, no bit mask.
 * A uniform node answers a query before the walk reaches individual Plancks.
 *
 * Each chunk tree is stored in a hash table keyed by its fixed chunk location.
 * Keys come from chunk coordinates only, never from matter or from tree
 * identity. A missing chunk entry answers empty. Adding or clearing Mixels
 * changes the tree contents, never the fixed location of any Planck.
 *
 * X and Z repeat with the world period SIDE = 160 chunks; Y is bounded to
 * chunk coordinates [-80, 80). The hash key packs the canonical chunk
 * coordinate into one integer:
 *
 *   key = wrap(cx, 160) + 160 * (wrap(cz, 160) + 160 * (cy + 80))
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
 *   raycast(origin, dir) -> first occupied Planck along a ray, walked over a
 *                           flattened stackless per-chunk layer cache
 *
 * Stored Mixels must not overlap. This invariant holds for output of the
 * greedy packer (`packer.js`).
 */
import {
  Planck, ROOT, SIDE, PERIOD, LIMIT, wrap, localCoord
} from './planck.js';
import {traceRay} from './raycast.js';

const CHUNK_CELLS = ROOT ** 3;
/** Octree root layers from y = 0 to LIMIT (LIMIT must be a multiple of ROOT). */
const HEIGHT = LIMIT / ROOT;

const validLocal = v => Number.isInteger(v) && v >= 0 && v < ROOT;

/**
 * Build a chunk occupancy root from a local solid source.
 *
 * Pure 8-way recursion ends at single-Planck leaves (boolean). Uniform nodes
 * at any depth collapse to one boolean.
 *
 * @param {Uint8Array|((x:number,y:number,z:number)=>boolean)} solid
 *   Either a dense ROOT^3 mask indexed x + ROOT*(z + ROOT*y), or a
 *   predicate over chunk-local integer coordinates. Values are occupancy
 *   booleans; a dense mask is read as 0 = empty, nonzero = full.
 * @returns {boolean|Array} root node for one fixed chunk
 */
export function buildChunk(solid) {
  let at;
  if (typeof solid === 'function') at = solid;
  else {
    if (!solid || solid.length !== CHUNK_CELLS)
      throw new TypeError(`Chunk mask must have ${CHUNK_CELLS} cells or be a predicate`);
    at = (x, y, z) => solid[x + ROOT * (z + ROOT * y)] !== 0;
  }
  const visit = (x, y, z, size) => {
    if (size === 1) return Boolean(at(x, y, z));
    const half = size >> 1, children = [];
    for (let i = 0; i < 8; i++)
      children.push(visit(x + (i & 1) * half, y + ((i >> 1) & 1) * half, z + ((i >> 2) & 1) * half, half));
    return typeof children[0] === 'boolean' && children.every(c => c === children[0]) ? children[0] : children;
  };
  return visit(0, 0, 0, ROOT);
}

/**
 * Occupancy query for a chunk-local Planck address. Follows one child per
 * octree level; a uniform node answers before the leaf.
 * @param {boolean|Array} root fixed chunk octree root
 * @param {number} x local coordinate 0..63
 * @param {number} y local coordinate 0..63
 * @param {number} z local coordinate 0..63
 * @returns {boolean}
 */
export function chunkOccupied(root, x, y, z) {
  if (!validLocal(x) || !validLocal(y) || !validLocal(z))
    throw new RangeError(`Chunk-local Planck address out of range: (${x}, ${y}, ${z})`);
  let node = root, size = ROOT;
  while (typeof node !== 'boolean') {
    if (!node) return false;
    const half = size >> 1;
    const index = (x >= half ? 1 : 0) | (y >= half ? 2 : 0) | (z >= half ? 4 : 0);
    if (x >= half) x -= half;
    if (y >= half) y -= half;
    if (z >= half) z -= half;
    node = node[index];
    size = half;
  }
  return node === true;
}

function setNode(node, x, y, z, size, value) {
  if (typeof node === 'boolean' && node === value) return node;
  if (size === 1) return value;
  const half = size >> 1;
  const index = (x >= half ? 1 : 0) | (y >= half ? 2 : 0) | (z >= half ? 4 : 0);
  const children = typeof node === 'boolean' ? new Array(8).fill(node) : node;
  children[index] = setNode(children[index] ?? false, x % half, y % half, z % half, half, value);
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
  return setNode(root ?? false, x, y, z, ROOT, Boolean(value));
}

function fillNode(node, x, y, z, size, x0, y0, z0, x1, y1, z1, value) {
  const covers = x0 <= x && y0 <= y && z0 <= z && x + size <= x1 && y + size <= y1 && z + size <= z1;
  if (covers) return value;
  if (typeof node === 'boolean' && node === value) return node;
  if (size === 1) return value;
  const half = size >> 1;
  const children = typeof node === 'boolean' ? new Array(8).fill(node) : node;
  for (let i = 0; i < 8; i++) {
    const cx = x + (i & 1) * half, cy = y + ((i >> 1) & 1) * half, cz = z + ((i >> 2) & 1) * half;
    if (x1 <= cx || x0 >= cx + half || y1 <= cy || y0 >= cy + half || z1 <= cz || z0 >= cz + half) continue;
    children[i] = fillNode(children[i] ?? false, cx, cy, cz, half, x0, y0, z0, x1, y1, z1, value);
  }
  if (typeof children[0] === 'boolean' && children.every(c => c === children[0])) return children[0];
  return children;
}

/**
 * Set every chunk-local Planck in the half-open box [x0,x1) x [y0,y1) x [z0,z1)
 * and return the new root. Whole covered subtrees collapse in one step, so a
 * large Mixel does not walk every Planck in the chunk.
 */
export function fillChunkBox(root, x0, y0, z0, x1, y1, z1, value = true) {
  if (![x0, y0, z0, x1, y1, z1].every(Number.isInteger) ||
      x0 < 0 || y0 < 0 || z0 < 0 || x1 > ROOT || y1 > ROOT || z1 > ROOT ||
      x0 >= x1 || y0 >= y1 || z0 >= z1)
    throw new RangeError(`Invalid chunk-local box: (${x0}, ${y0}, ${z0})..(${x1}, ${y1}, ${z1})`);
  return fillNode(root ?? false, 0, 0, 0, ROOT, x0, y0, z0, x1, y1, z1, Boolean(value));
}

/**
 * Canonical integer hash key for a fixed chunk location, or null when cy is
 * outside the vertical world range. X and Z wrap with SIDE chunks.
 */
export function chunkKey(cx, cy, cz) {
  if (!Number.isInteger(cx) || !Number.isInteger(cy) || !Number.isInteger(cz))
    throw new TypeError('Chunk coordinates must be integers');
  if (cy < -HEIGHT || cy >= HEIGHT) return null;
  return wrap(cx, SIDE) + SIDE * (wrap(cz, SIDE) + SIDE * (cy + HEIGHT));
}

/**
 * Highest occupied local Y in one column of a chunk tree at or below `limit`,
 * or -1 when the column is empty there. Uniform false/true nodes answer
 * before the walk reaches a leaf.
 */
function topInNodeColumn(node, x0, y0, z0, size, lx, lz, limit) {
  if (node === false || node == null || y0 > limit) return -1;
  if (node === true) return Math.min(y0 + size - 1, limit);
  const half = size >> 1;
  const cx = lx - x0 >= half ? 1 : 0;
  const cz = lz - z0 >= half ? 1 : 0;
  const childX = x0 + cx * half, childZ = z0 + cz * half;
  const upper = node[cx + 2 + 4 * cz];
  const top = topInNodeColumn(upper, childX, y0 + half, childZ, half, lx, lz, limit);
  if (top >= 0) return top;
  return topInNodeColumn(node[cx + 4 * cz], childX, y0, childZ, half, lx, lz, limit);
}

const validMixel = mixel => !!mixel &&
  Number.isInteger(mixel.x) && Number.isInteger(mixel.y) && Number.isInteger(mixel.z) &&
  Number.isInteger(mixel.w) && Number.isInteger(mixel.h) && Number.isInteger(mixel.l) &&
  mixel.w > 0 && mixel.h > 0 && mixel.l > 0;

/** Visit every fixed chunk coordinate that a Mixel overlaps (Y bounded). */
function forEachChunkOverlap(mixel, visit) {
  const cx0 = Math.floor(mixel.x / ROOT), cx1 = Math.floor((mixel.maxX - 1) / ROOT);
  const cy0 = Math.floor(mixel.y / ROOT), cy1 = Math.floor((mixel.maxY - 1) / ROOT);
  const cz0 = Math.floor(mixel.z / ROOT), cz1 = Math.floor((mixel.maxZ - 1) / ROOT);
  for (let cy = cy0; cy <= cy1; cy++) for (let cz = cz0; cz <= cz1; cz++)
    for (let cx = cx0; cx <= cx1; cx++) visit(cx, cy, cz);
}

/** Fill one stored Mixel into a chunk root, including wrapped X/Z copies. */
function fillEntry(root, entry, mixel) {
  const oy = entry.cy * ROOT;
  const y0 = Math.max(mixel.y, oy), y1 = Math.min(mixel.maxY, oy + ROOT);
  if (y0 >= y1) return root;
  for (const sx of [-SIDE, 0, SIDE]) for (const sz of [-SIDE, 0, SIDE]) {
    const ox = (entry.cx + sx) * ROOT, oz = (entry.cz + sz) * ROOT;
    const x0 = Math.max(mixel.x, ox), x1 = Math.min(mixel.maxX, ox + ROOT);
    const z0 = Math.max(mixel.z, oz), z1 = Math.min(mixel.maxZ, oz + ROOT);
    if (x0 < x1 && z0 < z1)
      root = fillChunkBox(root, x0 - ox, y0 - oy, z0 - oz, x1 - ox, y1 - oy, z1 - oz, true);
  }
  return root;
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
    // Conservative upper bound on occupied Planck Y. Queries start here
    // instead of scanning every empty chunk down from the top of the world.
    // It never decreases except on clear(), so removals stay correct.
    this.maxY = -LIMIT - 1;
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

  /**
   * First occupied Planck along a straight ray in Planck space. The ray is
   * walked over the fixed chunks with a flattened, stackless layer hierarchy
   * (`raycast.js`); the chunk octrees stay the source of truth.
   * @returns {null|{x:number,y:number,z:number,distance:number,mixel:object|null,occupant:*}}
   */
  raycast(origin, direction, options) {
    return traceRay(this, origin, direction, options);
  }

  /** Occupancy query from the fixed chunk octrees. */
  occupiedAt(x, y, z) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
      throw new TypeError('Planck address must be integers');
    const cy = Math.floor(y / ROOT);
    const key = chunkKey(Math.floor(x / ROOT), cy, Math.floor(z / ROOT));
    if (key === null) return false;
    const entry = this.chunks.get(key);
    if (!entry) return false;
    return chunkOccupied(entry.root, localCoord(x), localCoord(y), localCoord(z));
  }

  /**
   * Highest occupied Planck Y in a fixed horizontal column at or below
   * `fromY` (default top of the world), or null when the column is empty.
   * X and Z wrap; Y is bounded to [-LIMIT, LIMIT). Uniform nodes collapse, so
   * a deep solid column answers without walking every Planck.
   */
  topOccupiedAt(x, z, fromY = LIMIT - 1) {
    if (!Number.isInteger(x) || !Number.isInteger(z))
      throw new TypeError('Planck column address must be integers');
    if (!Number.isFinite(fromY))
      throw new TypeError('topOccupiedAt fromY must be a finite number');
    const start = Math.min(LIMIT - 1, Math.floor(fromY), this.maxY);
    if (start < -LIMIT) return null;
    const cx = Math.floor(x / ROOT), cz = Math.floor(z / ROOT);
    const lx = localCoord(x), lz = localCoord(z);
    const firstCy = Math.floor(start / ROOT);
    for (let cy = firstCy; cy >= -HEIGHT; cy--) {
      const entry = this.chunks.get(chunkKey(cx, cy, cz));
      if (!entry || entry.root === false) continue;
      const limit = cy === firstCy ? start - cy * ROOT : ROOT - 1;
      const found = topInNodeColumn(entry.root, 0, 0, 0, ROOT, lx, lz, limit);
      if (found >= 0) return cy * ROOT + found;
    }
    return null;
  }

  /**
   * Highest solid occupied Planck Y in a horizontal column at or below
   * `fromY`, or null when no solid matter is there. `isSolid(occupant)`
   * filters Mixels; the default treats an occupant as solid unless its
   * `solid` field is false (so water is skipped). X and Z wrap.
   */
  topSolidAt(x, z, fromY = LIMIT - 1, isSolid = occupant => occupant?.solid !== false) {
    if (!Number.isInteger(x) || !Number.isInteger(z))
      throw new TypeError('Planck column address must be integers');
    if (!Number.isFinite(fromY))
      throw new TypeError('topSolidAt fromY must be a finite number');
    const start = Math.min(LIMIT - 1, Math.floor(fromY), this.maxY);
    if (start < -LIMIT) return null;
    const cx = Math.floor(x / ROOT), cz = Math.floor(z / ROOT);
    const lx = localCoord(x), lz = localCoord(z);
    const qx = wrap(x), qz = wrap(z);
    const firstCy = Math.floor(start / ROOT);
    for (let cy = firstCy; cy >= -HEIGHT; cy--) {
      const entry = this.chunks.get(chunkKey(cx, cy, cz));
      if (!entry || entry.root === false) continue;
      const limit = cy === firstCy ? start - cy * ROOT : ROOT - 1;
      if (entry.mixels.size === 0) {
        if (entry.root === true) return cy * ROOT + limit;
        const found = topInNodeColumn(entry.root, 0, 0, 0, ROOT, lx, lz, limit);
        if (found >= 0) return cy * ROOT + found;
        continue;
      }
      const oy = cy * ROOT;
      let top = -1;
      for (const mixel of entry.mixels) {
        let dx = qx - mixel.x;
        if (dx < 0 || dx >= PERIOD) { dx %= PERIOD; if (dx < 0) dx += PERIOD; }
        if (dx >= mixel.w) continue;
        let dz = qz - mixel.z;
        if (dz < 0 || dz >= PERIOD) { dz %= PERIOD; if (dz < 0) dz += PERIOD; }
        if (dz >= mixel.l) continue;
        if (!isSolid(mixel.occupant)) continue;
        const upper = Math.min(limit, mixel.maxY - 1 - oy);
        const lower = Math.max(0, mixel.y - oy);
        if (upper >= lower && upper > top) top = upper;
      }
      if (top >= 0) return oy + top;
    }
    return null;
  }

  /** Mixel record that owns an occupied Planck, or null. */
  mixelAt(x, y, z) {
    if (!this.occupiedAt(x, y, z)) return null;
    const cy = Math.floor(y / ROOT);
    const key = chunkKey(Math.floor(x / ROOT), cy, Math.floor(z / ROOT));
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
    if (mixel.maxY - 1 > this.maxY) this.maxY = mixel.maxY - 1;
    const cx0 = Math.floor(mixel.x / ROOT), cx1 = Math.floor((mixel.maxX - 1) / ROOT);
    const cy0 = Math.floor(mixel.y / ROOT), cy1 = Math.floor((mixel.maxY - 1) / ROOT);
    const cz0 = Math.floor(mixel.z / ROOT), cz1 = Math.floor((mixel.maxZ - 1) / ROOT);
    for (let cy = cy0; cy <= cy1; cy++) {
      if (cy < -HEIGHT || cy >= HEIGHT) continue;
      for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
        const key = chunkKey(cx, cy, cz);
        let entry = this.chunks.get(key);
        if (!entry) {
          entry = {cx: wrap(cx, SIDE), cy, cz: wrap(cz, SIDE), root: false, mixels: new Set(), flat: null};
          this.chunks.set(key, entry);
        }
        entry.mixels.add(mixel);
        const ox = cx * ROOT, oy = cy * ROOT, oz = cz * ROOT;
        const x0 = Math.max(mixel.x, ox), x1 = Math.min(mixel.maxX, ox + ROOT);
        const y0 = Math.max(mixel.y, oy), y1 = Math.min(mixel.maxY, oy + ROOT);
        const z0 = Math.max(mixel.z, oz), z1 = Math.min(mixel.maxZ, oz + ROOT);
        entry.root = fillChunkBox(entry.root, x0 - ox, y0 - oy, z0 - oz, x1 - ox, y1 - oy, z1 - oz, true);
        entry.flat = null;
      }
    }
    return this;
  }

  /** Store several Mixels in order. */
  addMixels(mixels) {
    for (const mixel of mixels) this.addMixel(mixel);
    return this;
  }

  /**
   * Install prebuilt fixed chunk octree roots and their full Mixel records in
   * bulk. Terrain workers use this: roots are built off the main thread and
   * stored as given, without filling cells one by one. No installed chunk may
   * already exist, and every Mixel must lie inside the installed chunks.
   *
   * @param {{chunks?: Array<{cx:number,cy:number,cz:number,root:*}>, mixels?: Array}} input
   */
  install({chunks = [], mixels = []} = {}) {
    if (!Array.isArray(chunks) || !Array.isArray(mixels))
      throw new TypeError('install expects chunks and mixels arrays');
    const entries = new Map();
    for (const chunk of chunks) {
      if (!chunk || !Number.isInteger(chunk.cx) || !Number.isInteger(chunk.cy) || !Number.isInteger(chunk.cz))
        throw new TypeError('Installed chunk needs integer chunk coordinates');
      if (chunk.root === undefined)
        throw new TypeError('Installed chunk needs an octree root');
      const key = chunkKey(chunk.cx, chunk.cy, chunk.cz);
      if (key === null)
        throw new RangeError(`Installed chunk outside vertical world bounds: cy=${chunk.cy}`);
      if (entries.has(key) || this.chunks.has(key))
        throw new Error(`Chunk already exists at (${chunk.cx}, ${chunk.cy}, ${chunk.cz})`);
      entries.set(key, {
        cx: wrap(chunk.cx, SIDE), cy: chunk.cy, cz: wrap(chunk.cz, SIDE),
        root: chunk.root, mixels: new Set(), flat: null
      });
    }
    const seen = new Set();
    for (const mixel of mixels) {
      if (!validMixel(mixel))
        throw new TypeError('install expects Mixel records with integer address and positive integer extents');
      if (this.mixels.has(mixel) || seen.has(mixel))
        throw new Error('Installed Mixel is already stored');
      forEachChunkOverlap(mixel, (cx, cy, cz) => {
        const key = chunkKey(cx, cy, cz);
        if (key === null)
          throw new RangeError('Installed Mixel lies outside vertical world bounds');
        if (!entries.has(key))
          throw new Error(`Installed Mixel is not covered by an installed chunk at (${cx}, ${cy}, ${cz})`);
      });
      seen.add(mixel);
    }
    for (const entry of entries.values()) {
      if (entry.root !== false) {
        const chunkTop = (entry.cy + 1) * ROOT - 1;
        if (chunkTop > this.maxY) this.maxY = chunkTop;
      }
    }
    for (const [key, entry] of entries) this.chunks.set(key, entry);
    for (const mixel of mixels) {
      this.mixels.add(mixel);
      if (mixel.maxY - 1 > this.maxY) this.maxY = mixel.maxY - 1;
      forEachChunkOverlap(mixel, (cx, cy, cz) => {
        entries.get(chunkKey(cx, cy, cz)).mixels.add(mixel);
      });
    }
    return this;
  }

  /**
   * Remove stored Mixel records and rebuild each fixed chunk tree they touched
   * from the Mixels that remain. Chunks with no remaining Mixels are deleted.
   */
  removeMixels(mixels) {
    if (!mixels || typeof mixels[Symbol.iterator] !== 'function')
      throw new TypeError('removeMixels expects an iterable of Mixel records');
    const affected = new Map();
    for (const mixel of mixels) {
      if (!this.mixels.delete(mixel)) continue;
      forEachChunkOverlap(mixel, (cx, cy, cz) => {
        const key = chunkKey(cx, cy, cz);
        if (key === null) return;
        const entry = this.chunks.get(key);
        if (entry && entry.mixels.delete(mixel)) affected.set(key, entry);
      });
    }
    for (const [key, entry] of affected) {
      if (entry.mixels.size === 0) {
        this.chunks.delete(key);
        continue;
      }
      let root = false;
      for (const mixel of entry.mixels) root = fillEntry(root, entry, mixel);
      entry.root = root;
      entry.flat = null;
    }
    return this;
  }

  /** Remove one stored Mixel record. */
  removeMixel(mixel) {
    return this.removeMixels([mixel]);
  }

  /** Remove every chunk tree and Mixel record. */
  clear() {
    this.chunks.clear();
    this.mixels.clear();
    this.maxY = -LIMIT - 1;
  }
}
