/**
 * Mixel ray traversal — flattened, stackless hierarchy over the fixed chunks.
 *
 * A ray does not walk every cell. Each mixed chunk is flattened into flat bit
 * layers over its 64^3 cells:
 *
 *   chunk   64 cells   fixed chunk root (boolean true/false or mixed)
 *   coarse  32 cells   2^3 coarse blocks (one byte mask)
 *   brick    8 cells   8^3 bricks (512 bits = 16 words)
 *   cell     1 cell    64^3 cell occupancy (262144 bits = 8192 words)
 *
 * The layers are indexed in chunk cells, so one cache serves every LOD: the
 * cell edge in base Plancks is the chunk's LOD cell size (1, 2, 4 or 8 cm).
 * The layers are a cache derived from the chunk octree root. The octree stays
 * the one source of truth for occupancy, solidity and collision; a change to
 * a chunk root clears its layer cache, and the next ray rebuilds it. Uniform
 * full or empty chunks need no cache and are skipped at chunk size.
 *
 * Traversal is an Amanatides-Woo DDA over those layers. At the current
 * position the ray looks up the largest layer cell; an empty cell is left in
 * one jump to its exit face, and a non-empty cell is the first hit. There is
 * no recursion and no stack. X and Z wrap over the fixed world period; the
 * ray starts at `start` and stops before `reach`, both in Plancks.
 *
 * This is the flattened pseudo-octree hierarchy described in Sam Miller's
 * voxel ray traversal research, scaled to the fixed chunk.
 */
import {CHUNK, PERIOD, LIMIT, wrap} from './planck.js';

/** Planck bits in one 64^3 fixed chunk: 262144 bits = 8192 words. */
const VOXEL_WORDS = (CHUNK ** 3) >>> 5;
/** 8^3 bricks in one fixed chunk: 512 bits = 16 words. */
const BRICK_WORDS = ((CHUNK / 8) ** 3) >>> 5;

/** Small step past a cell face so the next lookup lands in the next cell. */
const FACE_EPSILON = 1e-7; // Plancks

/**
 * Flatten one mixed chunk octree root into its ray traversal layers.
 * Uniform boolean roots have no layers and return null.
 *
 * Indexing:
 *   coarse block (32 PL) bit = bx | by << 1 | bz << 2
 *   brick (8 PL) bit         = bx | by << 3 | bz << 6
 *   Planck bit               = lx | ly << 6 | lz << 12
 *
 * @param {boolean|Array} root fixed chunk octree root
 * @returns {null|{coarse:number,bricks:Uint32Array,voxels:Uint32Array}}
 */
export function flattenChunk(root) {
  if (typeof root === 'boolean' || !root) return null;
  const voxels = new Uint32Array(VOXEL_WORDS);
  const bricks = new Uint32Array(BRICK_WORDS);
  let coarse = 0;

  // Set a run of len Plancks along X in one row. len and x are aligned powers
  // of two, so a run never crosses a 32-bit word boundary.
  const setRun = (x, y, z, len) => {
    const base = x + (y << 6) + (z << 12);
    const word = base >>> 5;
    if (len === 64) {
      voxels[word] = 0xffffffff;
      voxels[word + 1] = 0xffffffff;
      return;
    }
    const mask = len === 32 ? 0xffffffff : (1 << len) - 1;
    voxels[word] |= mask << (x & 31);
  };

  // Mark an aligned full box of edge size in every layer that it touches.
  const mark = (x, y, z, size) => {
    if (size === CHUNK) coarse = 0xff;
    else coarse |= 1 << ((x >> 5) | ((y >> 5) << 1) | ((z >> 5) << 2));
    const span = size < 8 ? 1 : size >> 3;
    const bx0 = x >> 3, by0 = y >> 3, bz0 = z >> 3;
    for (let bz = 0; bz < span; bz++) for (let by = 0; by < span; by++) for (let bx = 0; bx < span; bx++) {
      const bit = (bx0 + bx) | ((by0 + by) << 3) | ((bz0 + bz) << 6);
      bricks[bit >>> 5] |= 1 << (bit & 31);
    }
    for (let dz = 0; dz < size; dz++) for (let dy = 0; dy < size; dy++) setRun(x, y + dy, z + dz, size);
  };

  const visit = (node, x, y, z, size) => {
    if (node === false || node == null) return;
    if (node === true || size === 1) {
      mark(x, y, z, size);
      return;
    }
    const half = size >> 1;
    for (let i = 0; i < 8; i++) {
      const child = node[i];
      if (child === false || child == null) continue;
      visit(
        child,
        x + (i & 1) * half,
        y + ((i >> 1) & 1) * half,
        z + ((i >> 2) & 1) * half,
        half
      );
    }
  };
  visit(root, 0, 0, 0, CHUNK);
  return {coarse, bricks, voxels};
}

/** Lower corner of the size-aligned cell that holds coordinate p. */
const cellBase = (p, size) => Math.floor(p / size) * size;

/** Distance from one position to the exit face of its cell at `size`. */
function exitDistance(px, py, pz, size, dx, dy, dz) {
  let dt = Infinity;
  if (dx > 0) dt = Math.min(dt, (cellBase(px, size) + size - px) / dx);
  else if (dx < 0) dt = Math.min(dt, (cellBase(px, size) - px) / dx);
  if (dy > 0) dt = Math.min(dt, (cellBase(py, size) + size - py) / dy);
  else if (dy < 0) dt = Math.min(dt, (cellBase(py, size) - py) / dy);
  if (dz > 0) dt = Math.min(dt, (cellBase(pz, size) + size - pz) / dz);
  else if (dz < 0) dt = Math.min(dt, (cellBase(pz, size) - pz) / dz);
  return dt;
}

/**
 * Trace one straight ray through a Partition in Planck space.
 *
 * @param {object} partition Partition with a `chunk(cx, cy, cz)` lookup
 * @param {{x:number,y:number,z:number}} origin ray origin in Plancks
 * @param {{x:number,y:number,z:number}} direction ray direction in Plancks
 * @param {object} [options]
 * @param {number} [options.start=0] distance skipped from origin, in Plancks
 * @param {number} [options.reach=Infinity] maximum distance from origin, in Plancks
 * @returns {null|{x:number,y:number,z:number,distance:number,mixel:object|null,occupant:*}}
 *   first occupied Planck (X/Z wrapped), distance in Plancks, owning Mixel
 */
export function traceRay(partition, origin, direction, {start = 0, reach = Infinity} = {}) {
  if (!partition || typeof partition.chunk !== 'function')
    throw new TypeError('Ray traversal needs a Partition');
  if (!origin || !Number.isFinite(origin.x) || !Number.isFinite(origin.y) || !Number.isFinite(origin.z))
    throw new TypeError('Ray origin must be finite numbers');
  if (!direction || !Number.isFinite(direction.x) || !Number.isFinite(direction.y) || !Number.isFinite(direction.z))
    throw new TypeError('Ray direction must be finite numbers');
  const length = Math.hypot(direction.x, direction.y, direction.z);
  if (!(length > 0)) throw new RangeError('Ray direction must be non-zero');
  if (!Number.isFinite(start) || start < 0)
    throw new RangeError('Ray start must be a non-negative finite number');
  if (typeof reach !== 'number' || Number.isNaN(reach) || reach < 0)
    throw new RangeError('Ray reach must be a non-negative number');

  const dx = direction.x / length, dy = direction.y / length, dz = direction.z / length;
  const ox = origin.x, oy = origin.y, oz = origin.z;

  // Clip to the bounded Y slab and the requested interval. X and Z wrap.
  let tStart = start;
  let tEnd = reach;
  if (dy !== 0) {
    let y0 = (-LIMIT - oy) / dy, y1 = (LIMIT - oy) / dy;
    if (y0 > y1) { const swap = y0; y0 = y1; y1 = swap; }
    if (y0 > tStart) tStart = y0;
    if (y1 < tEnd) tEnd = y1;
  } else if (oy < -LIMIT || oy >= LIMIT) return null;
  if (!(tStart < tEnd)) return null;

  const hitAt = (fx, fy, fz, t) => {
    const x = wrap(fx, PERIOD), z = wrap(fz, PERIOD);
    const mixel = partition.mixelAt(x, fy, z);
    return {x, y: fy, z, distance: t, mixel, occupant: mixel?.occupant ?? null};
  };

  let t = tStart;
  while (t < tEnd) {
    const px = ox + dx * t, py = oy + dy * t, pz = oz + dz * t;
    const fx = Math.floor(px), fy = Math.floor(py), fz = Math.floor(pz);
    if (fy < -LIMIT || fy >= LIMIT) return null;
    const entry = partition.entryAt
      ? partition.entryAt(wrap(fx, PERIOD), fy, wrap(fz, PERIOD))
      : partition.chunk(Math.floor(fx / CHUNK), Math.floor(fy / CHUNK), Math.floor(fz / CHUNK));
    if (!entry || entry.root === false) {
      t += Math.max(0, exitDistance(px, py, pz, CHUNK, dx, dy, dz)) + FACE_EPSILON;
      continue;
    }
    const cell = entry.cell ?? 1;
    const edge = (entry.edge ?? CHUNK * cell);
    const wx = wrap(px, PERIOD), wz = wrap(pz, PERIOD);
    if (entry.root === true) return hitAt(fx, fy, fz, t);

    let flat = entry.flat;
    if (!flat) flat = entry.flat = flattenChunk(entry.root);
    if (!flat) {
      t += Math.max(0, exitDistance(px, py, pz, edge, dx, dy, dz)) + FACE_EPSILON;
      continue;
    }
    // Local position in base Plancks inside the chunk cube (X/Z wrapped).
    const lpx = wx - entry.cx * edge, lpy = py - entry.cy * edge, lpz = wz - entry.cz * edge;
    const lx = Math.floor(lpx / cell), ly = Math.floor(lpy / cell), lz = Math.floor(lpz / cell);
    if (lx < 0 || lx >= CHUNK || ly < 0 || ly >= CHUNK || lz < 0 || lz >= CHUNK ||
        lpx < 0 || lpy < 0 || lpz < 0) {
      t += Math.max(0, exitDistance(px, py, pz, edge, dx, dy, dz)) + FACE_EPSILON;
      continue;
    }

    const coarse = (lx >> 5) | ((ly >> 5) << 1) | ((lz >> 5) << 2);
    if (((flat.coarse >>> coarse) & 1) === 0) {
      t += Math.max(0, exitDistance(lpx, lpy, lpz, 32 * cell, dx, dy, dz)) + FACE_EPSILON;
      continue;
    }
    const brick = (lx >> 3) | ((ly >> 3) << 3) | ((lz >> 3) << 6);
    if (((flat.bricks[brick >>> 5] >>> (brick & 31)) & 1) === 0) {
      t += Math.max(0, exitDistance(lpx, lpy, lpz, 8 * cell, dx, dy, dz)) + FACE_EPSILON;
      continue;
    }
    const voxel = lx | (ly << 6) | (lz << 12);
    if (((flat.voxels[voxel >>> 5] >>> (voxel & 31)) & 1) !== 0) return hitAt(fx, fy, fz, t);
    t += Math.max(0, exitDistance(lpx, lpy, lpz, cell, dx, dy, dz)) + FACE_EPSILON;
  }
  return null;
}
