/**
 * Mixel ray traversal — flattened, stackless hierarchy over the fixed chunks.
 *
 * A ray does not walk every Planck. Each mixed fixed chunk is flattened into
 * flat bit layers at three cell sizes:
 *
 *   chunk   ROOT PL       fixed chunk root (boolean true/false or mixed)
 *   coarse  ROOT/2 PL     2^3 coarse blocks (one byte mask)
 *   brick   8 PL          (ROOT/8)^3 bricks (one bit each)
 *   Planck  1 PL          ROOT^3 Planck occupancy
 *
 * With ROOT = 16 this is 16 / 8 / 8 PL layers and a 16^3 Planck bit layer
 * (4096 bits = 128 words).
 *
 * The layers are a cache derived from the chunk octree root. The octree stays
 * the one source of truth for occupancy, solidity and collision; a change to
 * a chunk root clears its layer cache, and the next ray rebuilds it. Uniform
 * full or empty chunks need no cache and are skipped at chunk size.
 *
 * Traversal is an Amanatides-Woo DDA over those layers. At the current
 * position the ray looks up the largest layer cell; an empty cell is left in
 * one jump to its exit face, and a non-empty Planck is the first hit. There
 * is no recursion and no stack. X and Z wrap over the fixed world period; the
 * ray starts at `start` and stops before `reach`, both in Plancks.
 *
 * This is the flattened pseudo-octree hierarchy described in Sam Miller's
 * voxel ray traversal research, scaled to the fixed chunk root.
 */
import {ROOT, DEPTH, PERIOD, LIMIT, wrap} from './planck.js';

/** Bits per axis of the coarse block layer (ROOT/2 PL cells). */
const COARSE_SHIFT = DEPTH - 1;
/** Bits per axis of the brick layer (8 PL bricks). */
const BRICK_SHIFT = DEPTH - 3;
/** Planck bits in one fixed chunk: ROOT^3 bits. */
const VOXEL_WORDS = Math.ceil(ROOT ** 3 / 32);
/** Bits of the brick layer: (ROOT/8)^3 bits, at least one 32-bit word. */
const BRICK_WORDS = Math.max(1, Math.ceil((ROOT / 8) ** 3 / 32));

/** Small step past a cell face so the next lookup lands in the next cell. */
const FACE_EPSILON = 1e-7; // Plancks

/**
 * Flatten one mixed chunk octree root into its ray traversal layers.
 * Uniform boolean roots have no layers and return null.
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
  // of two, so a run never crosses a row boundary.
  const setRun = (x, y, z, len) => {
    let at = x + (y << DEPTH) + (z << (2 * DEPTH)), left = len;
    while (left > 0) {
      const word = at >>> 5, bit = at & 31;
      const take = Math.min(left, 32 - bit);
      voxels[word] |= (take === 32 ? 0xffffffff : (1 << take) - 1) << bit;
      at += take; left -= take;
    }
  };

  // Mark an aligned full box of edge size in every layer that it touches.
  const mark = (x, y, z, size) => {
    if (size === ROOT) coarse = 0xff;
    else coarse |= 1 << ((x >> COARSE_SHIFT) | ((y >> COARSE_SHIFT) << 1) | ((z >> COARSE_SHIFT) << 2));
    const span = size < 8 ? 1 : size >> 3;
    const bx0 = x >> 3, by0 = y >> 3, bz0 = z >> 3;
    for (let bz = 0; bz < span; bz++) for (let by = 0; by < span; by++) for (let bx = 0; bx < span; bx++) {
      const bit = (bx0 + bx) | ((by0 + by) << BRICK_SHIFT) | ((bz0 + bz) << (2 * BRICK_SHIFT));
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
  visit(root, 0, 0, 0, ROOT);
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

  const coarseSize = ROOT >> 1;
  let t = tStart;
  while (t < tEnd) {
    const px = ox + dx * t, py = oy + dy * t, pz = oz + dz * t;
    const fx = Math.floor(px), fy = Math.floor(py), fz = Math.floor(pz);
    if (fy < -LIMIT || fy >= LIMIT) return null;
    const cx = Math.floor(fx / ROOT), cy = Math.floor(fy / ROOT), cz = Math.floor(fz / ROOT);
    const entry = partition.chunk(cx, cy, cz);
    if (!entry || entry.root === false) {
      t += Math.max(0, exitDistance(px, py, pz, ROOT, dx, dy, dz)) + FACE_EPSILON;
      continue;
    }
    if (entry.root === true) return hitAt(fx, fy, fz, t);

    let flat = entry.flat;
    if (!flat) flat = entry.flat = flattenChunk(entry.root);
    if (!flat) {
      t += Math.max(0, exitDistance(px, py, pz, ROOT, dx, dy, dz)) + FACE_EPSILON;
      continue;
    }
    const lx = fx - cx * ROOT, ly = fy - cy * ROOT, lz = fz - cz * ROOT;

    const coarse = (lx >> COARSE_SHIFT) | ((ly >> COARSE_SHIFT) << 1) | ((lz >> COARSE_SHIFT) << 2);
    if (((flat.coarse >>> coarse) & 1) === 0) {
      t += Math.max(0, exitDistance(px, py, pz, coarseSize, dx, dy, dz)) + FACE_EPSILON;
      continue;
    }
    const brick = (lx >> 3) | ((ly >> 3) << BRICK_SHIFT) | ((lz >> 3) << (2 * BRICK_SHIFT));
    if (((flat.bricks[brick >>> 5] >>> (brick & 31)) & 1) === 0) {
      t += Math.max(0, exitDistance(px, py, pz, 8, dx, dy, dz)) + FACE_EPSILON;
      continue;
    }
    const voxel = lx | (ly << DEPTH) | (lz << (2 * DEPTH));
    if (((flat.voxels[voxel >>> 5] >>> (voxel & 31)) & 1) !== 0) return hitAt(fx, fy, fz, t);
    t += Math.max(0, exitDistance(px, py, pz, 1, dx, dy, dz)) + FACE_EPSILON;
  }
  return null;
}
