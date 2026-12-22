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
 * One octree root is fixed to one CHUNK x CHUNK x CHUNK cell chunk, shared by
 * every LOD level: at LOD 0 a cell is 1 PL (chunk edge 0.64 m), at LOD 1 it is
 * 2 PL, at LOD 2 4 PL and at LOD 3 8 PL (chunk edge 5.12 m). The root address
 * is the chunk coordinate at its LOD level:
 * (cx, cy, cz) = (floor(x / edge), floor(y / edge), floor(z / edge)).
 * The tree follows the self-similar fractal split in planck.js:
 *
 *   size 64 -> 32 -> 16 -> 8 -> 4 -> 2 -> 1 cell
 *
 * The leaf is one cell (one Planck at LOD 0). Node representation:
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
  Planck, CHUNK, SIDE, PERIOD, LIMIT, wrap, localCoord,
  LODS, LOD_COUNT, MAX_LOD, lodEdge, lodChunkId
} from './planck.js';
import {traceRay} from './raycast.js';

const CHUNK_CELLS = CHUNK ** 3;

const validLocal = v => Number.isInteger(v) && v >= 0 && v < CHUNK;

/**
 * Build a chunk occupancy root from a local solid source.
 *
 * Pure 8-way recursion ends at single-Planck leaves (boolean). Uniform nodes
 * at any depth collapse to one boolean.
 *
 * @param {Uint8Array|((x:number,y:number,z:number)=>boolean)} solid
 *   Either a dense CHUNK^3 mask indexed x + CHUNK*(z + CHUNK*y), or a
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
    at = (x, y, z) => solid[x + CHUNK * (z + CHUNK * y)] !== 0;
  }
  const visit = (x, y, z, size) => {
    if (size === 1) return Boolean(at(x, y, z));
    const half = size >> 1, children = [];
    for (let i = 0; i < 8; i++)
      children.push(visit(x + (i & 1) * half, y + ((i >> 1) & 1) * half, z + ((i >> 2) & 1) * half, half));
    return typeof children[0] === 'boolean' && children.every(c => c === children[0]) ? children[0] : children;
  };
  return visit(0, 0, 0, CHUNK);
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
  let node = root, size = CHUNK;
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
  return setNode(root ?? false, x, y, z, CHUNK, Boolean(value));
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
      x0 < 0 || y0 < 0 || z0 < 0 || x1 > CHUNK || y1 > CHUNK || z1 > CHUNK ||
      x0 >= x1 || y0 >= y1 || z0 >= z1)
    throw new RangeError(`Invalid chunk-local box: (${x0}, ${y0}, ${z0})..(${x1}, ${y1}, ${z1})`);
  return fillNode(root ?? false, 0, 0, 0, CHUNK, x0, y0, z0, x1, y1, z1, Boolean(value));
}

/**
 * Canonical integer hash key for a fixed chunk location at one LOD level, or
 * null when cy is outside the vertical world range. X and Z wrap with the
 * number of chunks of that level. LOD 0 is the finest 64 PL chunk grid.
 */
export function chunkKey(cx, cy, cz, lod = 0) {
  if (!Number.isInteger(cx) || !Number.isInteger(cy) || !Number.isInteger(cz))
    throw new TypeError('Chunk coordinates must be integers');
  if (!Number.isInteger(lod) || lod < 0 || lod >= LOD_COUNT)
    throw new RangeError(`Chunk LOD must be an integer in [0, ${LOD_COUNT})`);
  const {base, side, height} = LOD_LAYOUT[lod];
  if (cy < -height || cy >= height) return null;
  return base + wrap(cx, side) + side * (wrap(cz, side) + side * (cy + height));
}

// Per-level key layout: level l has `side` chunks per horizontal period and
// `height` chunk layers from y = 0 to LIMIT. Key ranges of the levels do not
// overlap, so the same map holds every LOD.
const LOD_LAYOUT = (() => {
  const layout = [];
  let base = 0;
  for (let lod = 0; lod < LOD_COUNT; lod++) {
    const cell = LODS[lod];
    const side = SIDE / cell;
    const height = LIMIT / (CHUNK * cell);
    layout.push({base, side, height, cell, edge: CHUNK * cell});
    base += side * side * 2 * height;
  }
  return layout;
})();

/** Add one vertical layer to the column index of a chunk column. */
function indexColumn(columns, lod, cx, cz, cy) {
  const id = lodChunkId(lod, cx, cz);
  let set = columns.get(id);
  if (!set) { set = new Set(); columns.set(id, set); }
  set.add(cy);
}

function unindexColumn(columns, lod, cx, cz, cy) {
  const id = lodChunkId(lod, cx, cz);
  const set = columns.get(id);
  if (!set || !set.delete(cy) || set.size) return;
  columns.delete(id);
}

/**
 * Entries of `entries` (a Map keyed by chunkKey) that cover every Planck of
 * a Mixel at the finest LOD where its whole volume is present, or null. A
 * Mixel built for one chunk level is contained in chunks of that level.
 */
function coverEntries(entries, mixel) {
  for (let lod = 0; lod < LOD_COUNT; lod++) {
    const edge = LOD_LAYOUT[lod].edge;
    const cx0 = Math.floor(mixel.x / edge), cx1 = Math.floor((mixel.maxX - 1) / edge);
    const cy0 = Math.floor(mixel.y / edge), cy1 = Math.floor((mixel.maxY - 1) / edge);
    const cz0 = Math.floor(mixel.z / edge), cz1 = Math.floor((mixel.maxZ - 1) / edge);
    const list = [];
    let ok = true;
    scan: for (let cy = cy0; cy <= cy1; cy++) for (let cz = cz0; cz <= cz1; cz++)
      for (let cx = cx0; cx <= cx1; cx++) {
        const key = chunkKey(cx, cy, cz, lod);
        const entry = key === null ? null : entries.get(key);
        if (!entry) { ok = false; break scan; }
        list.push(entry);
      }
    if (ok) return list;
  }
  return null;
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
  const cx0 = Math.floor(mixel.x / CHUNK), cx1 = Math.floor((mixel.maxX - 1) / CHUNK);
  const cy0 = Math.floor(mixel.y / CHUNK), cy1 = Math.floor((mixel.maxY - 1) / CHUNK);
  const cz0 = Math.floor(mixel.z / CHUNK), cz1 = Math.floor((mixel.maxZ - 1) / CHUNK);
  for (let cy = cy0; cy <= cy1; cy++) for (let cz = cz0; cz <= cz1; cz++)
    for (let cx = cx0; cx <= cx1; cx++) visit(cx, cy, cz);
}

/** Fill one stored Mixel into a chunk root, including wrapped X/Z copies. */
function fillEntry(root, entry, mixel) {
  const edge = entry.edge, cell = entry.cell, side = LOD_LAYOUT[entry.lod].side;
  const oy = entry.cy * edge;
  const y0 = Math.max(mixel.y, oy), y1 = Math.min(mixel.maxY, oy + edge);
  if (y0 >= y1) return root;
  for (const sx of [-side, 0, side]) for (const sz of [-side, 0, side]) {
    const ox = (entry.cx + sx) * edge, oz = (entry.cz + sz) * edge;
    const x0 = Math.max(mixel.x, ox), x1 = Math.min(mixel.maxX, ox + edge);
    const z0 = Math.max(mixel.z, oz), z1 = Math.min(mixel.maxZ, oz + edge);
    if (x0 < x1 && z0 < z1)
      root = fillChunkBox(root,
        (x0 - ox) / cell, (y0 - oy) / cell, (z0 - oz) / cell,
        (x1 - ox) / cell, (y1 - oy) / cell, (z1 - oz) / cell, true);
  }
  return root;
}

/** Vertical chunk layers from y = 0 to LIMIT at a LOD level. */
const levelHeight = lod => LOD_LAYOUT[lod].height;
const levelEdge = lod => LOD_LAYOUT[lod].edge;
const levelCell = lod => LOD_LAYOUT[lod].cell;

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
    // Chunk columns indexed by lodChunkId: column id -> Set of chunk cy.
    this.columns = new Map();
    // Conservative upper bound on occupied Planck Y. Queries start here
    // instead of scanning every empty chunk down from the top of the world.
    // It never decreases except on clear(), so removals stay correct.
    this.maxY = -LIMIT - 1;
  }

  /** Number of fixed chunks currently present in the hash table. */
  get chunkCount() { return this.chunks.size; }

  /** Number of stored full Mixel records. */
  get mixelCount() { return this.mixels.size; }

  /** Entry for a fixed chunk location at one LOD, or null when absent. */
  chunk(cx, cy, cz, lod = 0) {
    const key = chunkKey(cx, cy, cz, lod);
    return key === null ? null : this.chunks.get(key) ?? null;
  }

  /**
   * Chunk entry covering a world Planck, checked from the finest LOD up, or
   * null. One shared partition stores chunks at every LOD; the streaming
   * court keeps them from overlapping, and the finest entry answers first.
   */
  entryAt(x, y, z) {
    if (y < -LIMIT || y >= LIMIT) return null;
    const wx = wrap(x, PERIOD), wz = wrap(z, PERIOD);
    for (let lod = 0; lod < LOD_COUNT; lod++) {
      const edge = levelEdge(lod);
      const key = chunkKey(Math.floor(wx / edge), Math.floor(y / edge), Math.floor(wz / edge), lod);
      const entry = key === null ? null : this.chunks.get(key);
      if (entry) return entry;
    }
    return null;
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

  /** Occupancy query from the fixed chunk octrees at the covering LOD. */
  occupiedAt(x, y, z) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
      throw new TypeError('Planck address must be integers');
    if (y < -LIMIT || y >= LIMIT) return false;
    const wx = wrap(x, PERIOD), wz = wrap(z, PERIOD);
    const entry = this.entryAt(wx, y, wz);
    if (!entry) return false;
    const edge = entry.edge, cell = entry.cell;
    return chunkOccupied(entry.root,
      Math.floor((wx - entry.cx * edge) / cell),
      Math.floor((y - entry.cy * edge) / cell),
      Math.floor((wz - entry.cz * edge) / cell));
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
    const wx = wrap(x, PERIOD), wz = wrap(z, PERIOD);
    for (let lod = 0; lod < LOD_COUNT; lod++) {
      const edge = levelEdge(lod), cell = levelCell(lod), h = levelHeight(lod);
      const cx = Math.floor(wx / edge), cz = Math.floor(wz / edge);
      const levels = this.columns.get(lodChunkId(lod, cx, cz));
      if (!levels) continue;
      const lx = Math.floor((wx - cx * edge) / cell), lz = Math.floor((wz - cz * edge) / cell);
      const firstCy = Math.min(Math.floor(start / edge), h - 1);
      for (let cy = firstCy; cy >= -h; cy--) {
        if (!levels.has(cy)) continue;
        const entry = this.chunks.get(chunkKey(cx, cy, cz, lod));
        if (!entry || entry.root === false) continue;
        const limit = cy === Math.floor(start / edge)
          ? Math.floor((start - cy * edge) / cell) : CHUNK - 1;
        const found = topInNodeColumn(entry.root, 0, 0, 0, CHUNK, lx, lz, Math.min(CHUNK - 1, limit));
        // A coarse cell occupies the whole Planck span up to its upper corner.
        if (found >= 0) return cy * edge + (found + 1) * cell - 1;
      }
      return null;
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
    const qx = wrap(x, PERIOD), qz = wrap(z, PERIOD);
    for (let lod = 0; lod < LOD_COUNT; lod++) {
      const edge = levelEdge(lod), cell = levelCell(lod), h = levelHeight(lod);
      const cx = Math.floor(qx / edge), cz = Math.floor(qz / edge);
      const levels = this.columns.get(lodChunkId(lod, cx, cz));
      if (!levels) continue;
      const lx = Math.floor((qx - cx * edge) / cell), lz = Math.floor((qz - cz * edge) / cell);
      const firstCy = Math.min(Math.floor(start / edge), h - 1);
      for (let cy = firstCy; cy >= -h; cy--) {
        if (!levels.has(cy)) continue;
        const entry = this.chunks.get(chunkKey(cx, cy, cz, lod));
        if (!entry || entry.root === false) continue;
        const oy = cy * edge;
        const limit = cy === Math.floor(start / edge)
          ? Math.floor((start - oy) / cell) : CHUNK - 1;
        const limitCells = Math.min(CHUNK - 1, limit);
        if (entry.mixels.size === 0) {
          if (entry.root === true) return oy + (limitCells + 1) * cell - 1;
          const found = topInNodeColumn(entry.root, 0, 0, 0, CHUNK, lx, lz, limitCells);
          if (found >= 0) return oy + (found + 1) * cell - 1;
          continue;
        }
        let top = -Infinity;
        const ceiling = oy + (limitCells + 1) * cell - 1;
        for (const mixel of entry.mixels) {
          let dx = qx - mixel.x;
          if (dx < 0 || dx >= PERIOD) { dx %= PERIOD; if (dx < 0) dx += PERIOD; }
          if (dx >= mixel.w) continue;
          let dz = qz - mixel.z;
          if (dz < 0 || dz >= PERIOD) { dz %= PERIOD; if (dz < 0) dz += PERIOD; }
          if (dz >= mixel.l) continue;
          if (!isSolid(mixel.occupant)) continue;
          const upper = Math.min(ceiling, mixel.maxY - 1);
          const lower = Math.max(oy, mixel.y);
          if (upper >= lower && upper > top) top = upper;
        }
        if (top > -Infinity) return top;
      }
      return null;
    }
    return null;
  }

  /** Mixel record that owns an occupied Planck, or null. */
  mixelAt(x, y, z) {
    if (!this.occupiedAt(x, y, z)) return null;
    const qx = wrap(x, PERIOD), qz = wrap(z, PERIOD);
    const entry = this.entryAt(qx, y, qz);
    if (!entry) return null;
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
   * Store one full Mixel record at LOD 0: adds it to the world Mixel set,
   * registers it in every finest fixed chunk it overlaps, and fills the
   * matching cells in those chunk octree roots. Stored Mixels must not
   * overlap.
   */
  addMixel(mixel) { return this.addMixelAt(mixel, 0); }

  /**
   * Store one full Mixel record into chunks of one LOD level. Mixel extents
   * and address must be aligned to that level's cell edge; terrain and water
   * chunks publish their own Mixels at their chunk LOD.
   */
  addMixelAt(mixel, lod = 0) {
    if (!mixel || !Number.isInteger(mixel.x) || !Number.isInteger(mixel.y) || !Number.isInteger(mixel.z) ||
        !Number.isInteger(mixel.w) || !Number.isInteger(mixel.h) || !Number.isInteger(mixel.l) ||
        mixel.w <= 0 || mixel.h <= 0 || mixel.l <= 0)
      throw new TypeError('addMixel expects a Mixel record with integer address and positive integer extents');
    if (!Number.isInteger(lod) || lod < 0 || lod >= LOD_COUNT)
      throw new RangeError(`Mixel LOD must be an integer in [0, ${LOD_COUNT})`);
    if (this.mixels.has(mixel)) return this;
    const {side, height, cell, edge} = LOD_LAYOUT[lod];
    this.mixels.add(mixel);
    if (mixel.maxY - 1 > this.maxY) this.maxY = mixel.maxY - 1;
    const cx0 = Math.floor(mixel.x / edge), cx1 = Math.floor((mixel.maxX - 1) / edge);
    const cy0 = Math.floor(mixel.y / edge), cy1 = Math.floor((mixel.maxY - 1) / edge);
    const cz0 = Math.floor(mixel.z / edge), cz1 = Math.floor((mixel.maxZ - 1) / edge);
    for (let cy = cy0; cy <= cy1; cy++) {
      if (cy < -height || cy >= height) continue;
      for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
        const key = chunkKey(cx, cy, cz, lod);
        let entry = this.chunks.get(key);
        if (!entry) {
          entry = {
            cx: wrap(cx, side), cy, cz: wrap(cz, side),
            lod, cell, edge, root: false, mixels: new Set(), flat: null
          };
          this.chunks.set(key, entry);
          indexColumn(this.columns, lod, entry.cx, entry.cz, cy);
        }
        entry.mixels.add(mixel);
        const ox = cx * edge, oy = cy * edge, oz = cz * edge;
        const x0 = Math.max(mixel.x, ox), x1 = Math.min(mixel.maxX, ox + edge);
        const y0 = Math.max(mixel.y, oy), y1 = Math.min(mixel.maxY, oy + edge);
        const z0 = Math.max(mixel.z, oz), z1 = Math.min(mixel.maxZ, oz + edge);
        entry.root = fillChunkBox(entry.root,
          (x0 - ox) / cell, (y0 - oy) / cell, (z0 - oz) / cell,
          (x1 - ox) / cell, (y1 - oy) / cell, (z1 - oz) / cell, true);
        entry.flat = null;
      }
    }
    return this;
  }

  /** Store several Mixels in order at one LOD level (default 0). */
  addMixels(mixels, lod = 0) {
    for (const mixel of mixels) this.addMixelAt(mixel, lod);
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
      const lod = chunk.lod ?? 0;
      if (!Number.isInteger(lod) || lod < 0 || lod >= LOD_COUNT)
        throw new RangeError(`Installed chunk LOD must be an integer in [0, ${LOD_COUNT})`);
      const key = chunkKey(chunk.cx, chunk.cy, chunk.cz, lod);
      if (key === null)
        throw new RangeError(`Installed chunk outside vertical world bounds: cy=${chunk.cy}`);
      if (entries.has(key) || this.chunks.has(key))
        throw new Error(`Chunk already exists at (${chunk.cx}, ${chunk.cy}, ${chunk.cz})`);
      const {side, cell, edge} = LOD_LAYOUT[lod];
      entries.set(key, {
        cx: wrap(chunk.cx, side), cy: chunk.cy, cz: wrap(chunk.cz, side),
        lod, cell, edge, root: chunk.root, mixels: new Set(), flat: null
      });
    }
    const seen = new Set(), cover = new Map();
    for (const mixel of mixels) {
      if (!validMixel(mixel))
        throw new TypeError('install expects Mixel records with integer address and positive integer extents');
      if (mixel.y < -LIMIT || mixel.maxY > LIMIT)
        throw new RangeError('Installed Mixel lies outside vertical world bounds');
      if (this.mixels.has(mixel) || seen.has(mixel))
        throw new Error('Installed Mixel is already stored');
      const list = coverEntries(entries, mixel);
      if (!list)
        throw new Error(`Installed Mixel is not covered by an installed chunk at (${mixel.x}, ${mixel.y}, ${mixel.z})`);
      cover.set(mixel, list);
      seen.add(mixel);
    }
    for (const entry of entries.values()) {
      if (entry.root !== false) {
        const chunkTop = (entry.cy + 1) * entry.edge - 1;
        if (chunkTop > this.maxY) this.maxY = chunkTop;
      }
    }
    for (const [key, entry] of entries) {
      this.chunks.set(key, entry);
      indexColumn(this.columns, entry.lod, entry.cx, entry.cz, entry.cy);
    }
    for (const mixel of mixels) {
      this.mixels.add(mixel);
      if (mixel.maxY - 1 > this.maxY) this.maxY = mixel.maxY - 1;
      for (const entry of cover.get(mixel)) entry.mixels.add(mixel);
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
      for (let lod = 0; lod < LOD_COUNT; lod++) {
        const {edge, height} = LOD_LAYOUT[lod];
        const cx0 = Math.floor(mixel.x / edge), cx1 = Math.floor((mixel.maxX - 1) / edge);
        const cy0 = Math.max(-height, Math.floor(mixel.y / edge)), cy1 = Math.min(height - 1, Math.floor((mixel.maxY - 1) / edge));
        const cz0 = Math.floor(mixel.z / edge), cz1 = Math.floor((mixel.maxZ - 1) / edge);
        for (let cy = cy0; cy <= cy1; cy++) for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
          const key = chunkKey(cx, cy, cz, lod);
          if (key === null) continue;
          const entry = this.chunks.get(key);
          if (entry && entry.mixels.has(mixel) && entry.mixels.delete(mixel)) affected.set(key, entry);
        }
      }
    }
    for (const [key, entry] of affected) {
      if (entry.mixels.size === 0) {
        this.chunks.delete(key);
        unindexColumn(this.columns, entry.lod, entry.cx, entry.cz, entry.cy);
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
    this.columns.clear();
    this.mixels.clear();
    this.maxY = -LIMIT - 1;
  }
}
