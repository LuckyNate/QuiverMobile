/**
 * Greedy Mixel packer.
 *
 * Turns a rectangular occupancy mask into a set of full Mixel records. This
 * is world state, not rendering: the packer emits solid rectangular prisms
 * over occupied Plancks and stores every one, including prisms the camera may
 * later choose to skip because they are fully hidden behind other occupied
 * matter. It never extracts a surface, a face list or a mesh.
 *
 * ============================================================================
 * PACKING RULE
 * ============================================================================
 *
 * A packing domain is a box of w x h x l Plancks. The input mask is dense,
 * indexed `x + w * (z + l * y)` with 0 = empty and nonzero = occupied. Every
 * emitted Mixel has positive integer extents and its minimum corner at
 * (originX + localX, originY + localY, originZ + localZ).
 *
 * Selection is greedy by volume:
 *   1. No cell is claimed at first.
 *   2. Consider axis-aligned prisms fully inside unclaimed occupied cells.
 *      The candidate generator offers maximal prisms: a prism that can still
 *      grow along any face is represented by its larger container.
 *   3. Pick the candidate with maximum volume V = W * H * L. No other tie
 *      breaker overrides volume.
 *   4. Emit one Mixel, claim every Planck in its bounds, and discard
 *      candidates that intersect the claim. Remaining candidates are split
 *      around the claim so no possible fit is lost.
 *   5. Repeat until the occupied volume is exhausted.
 *
 * A valid packing covers each occupied Planck exactly once, covers no empty
 * Planck, and resolves each occupied address to exactly one Mixel. Skipping
 * hidden Mixels at draw time does not change this packing or the stored
 * records.
 */
import {Mixel} from './mixel.js';

/**
 * Greedily pack a rectangular occupancy domain into Mixels.
 *
 * @param {object} domain
 * @param {number} [domain.x=0] world PL address of the domain minimum on X
 * @param {number} [domain.y=0] world PL address of the domain minimum on Y
 * @param {number} [domain.z=0] world PL address of the domain minimum on Z
 * @param {number} domain.w positive integer extent on X in Plancks
 * @param {number} domain.h positive integer extent on Y in Plancks
 * @param {number} domain.l positive integer extent on Z in Plancks
 * @param {Uint8Array} domain.solid dense mask, 0 = empty, nonzero = occupied
 * @param {*} [domain.occupant=null] occupant shared by every emitted Mixel
 * @returns {Mixel[]} disjoint full Mixel records covering all occupied Plancks
 */
export function packMixels({x: originX = 0, y: originY = 0, z: originZ = 0, w, h, l, solid, occupant = null}) {
  if (!Number.isInteger(originX) || !Number.isInteger(originY) || !Number.isInteger(originZ))
    throw new TypeError('Packing domain origin must be integers');
  if (!Number.isInteger(w) || !Number.isInteger(h) || !Number.isInteger(l) || w <= 0 || h <= 0 || l <= 0)
    throw new RangeError('Packing domain extents must be positive integers');
  if (!solid || solid.length !== w * h * l)
    throw new TypeError('Solid mask length must equal w * h * l');
  const sx = w, sy = h, sz = l, area = sx * sz;
  let count = 0;
  for (let i = 0; i < solid.length; i++) if (solid[i]) count++;
  if (!count) return [];
  if (count === solid.length) return [new Mixel(originX, originY, originZ, sx, sy, sz, occupant)];

  const indexOf = (x, y, z) => x + sx * (z + sz * y);
  const candidates = offer => {
    const runs = new Int32Array(area);
    const depths = new Int32Array(sx + 1), stack = new Int32Array(sx + 1), left = new Int32Array(sx + 1);
    const pitch = sx + 1, plane = pitch * (sz + 1);
    const sums = new Int32Array(plane * sy);
    for (let y = 0; y < sy; y++) for (let z = 0; z < sz; z++) {
      let sum = 0;
      for (let x = 0; x < sx; x++) {
        const i = plane * y + (z + 1) * pitch + x + 1;
        sum += solid[x + sx * (z + sz * y)] ? 1 : 0;
        sums[i] = sums[i - pitch] + sum;
      }
    }
    const filled = (y, x, z, X, Z) => {
      if (y < 0 || y >= sy) return false;
      const lo = y * plane + z * pitch, hi = y * plane + Z * pitch;
      return sums[hi + X] - sums[hi + x] - sums[lo + X] + sums[lo + x] === (X - x) * (Z - z);
    };
    for (let y = sy - 1; y >= 0; y--) {
      let max = 0;
      for (let p = 0; p < area; p++) {
        const i = p + y * area;
        runs[p] = solid[i] ? runs[p] + 1 : 0;
        // A maximal prism must include at least one cell unsupported below.
        if ((!y || !solid[i - area]) && runs[p] > max) max = runs[p];
      }
      for (let hh = 1; hh <= max; hh++) {
        depths.fill(0);
        for (let z = 0; z < sz; z++) {
          let t = 0;
          for (let x = 0; x <= sx; x++) {
            const d = depths[x] = x < sx && runs[z * sx + x] >= hh ? depths[x] + 1 : 0;
            let a = x;
            while (t && stack[t - 1] > d) {
              const start = z + 1 - stack[--t];
              a = left[t];
              if (filled(y - 1, a, start, x, z + 1) || filled(y + hh, a, start, x, z + 1)) continue;
              let k = a;
              if (z + 1 < sz) while (k < x && runs[(z + 1) * sx + k] >= hh) k++;
              if (k < x) offer(a, y, start, x, y + hh, z + 1);
            }
            if (d && (!t || stack[t - 1] < d)) { left[t] = a; stack[t++] = d; }
          }
        }
      }
    }
  };

  const owner = new Int32Array(sx * sy * sz).fill(-1);
  const heap = [], seen = new Set(), out = [];
  const bounds = [];
  function offer(x, y, z, X, Y, Z) {
    if (x >= X || y >= Y || z >= Z) return;
    if (x < 0 || y < 0 || z < 0 || X > sx || Y > sy || Z > sz) return;
    const key = `${x},${y},${z},${X},${Y},${Z}`;
    if (seen.has(key)) return;
    seen.add(key);
    const v = (X - x) * (Y - y) * (Z - z);
    let i = heap.length;
    while (i) {
      const parent = (i - 1) >> 1;
      if (heap[parent].v >= v) break;
      heap[i] = heap[parent]; i = parent;
    }
    heap[i] = {x, y, z, X, Y, Z, v};
  }
  function pop() {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      let i = 0;
      while (2 * i + 1 < heap.length) {
        let c = 2 * i + 1;
        if (c + 1 < heap.length && heap[c + 1].v > heap[c].v) c++;
        if (heap[c].v <= last.v) break;
        heap[i] = heap[c]; i = c;
      }
      heap[i] = last;
    }
    return top;
  }

  candidates(offer);
  let remaining = count;
  while (heap.length && remaining) {
    const {x, y, z, X, Y, Z, v} = pop();
    let hit = -1;
    scan: for (let j = y; j < Y; j++) for (let k = z; k < Z; k++) {
      const p = indexOf(x, j, k);
      for (let q = p; q < p + (X - x); q++) if (owner[q] >= 0) { hit = owner[q]; break scan; }
    }
    if (hit >= 0) {
      // A disjoint prism must lie beyond at least one of the six faces.
      const [mx, my, mz, mw, mh, ml] = bounds[hit];
      offer(x, y, z, mx, Y, Z);
      offer(mx + mw, y, z, X, Y, Z);
      offer(x, y, z, X, my, Z);
      offer(x, my + mh, z, X, Y, Z);
      offer(x, y, z, X, Y, mz);
      offer(x, y, mz + ml, X, Y, Z);
      continue;
    }
    const id = out.length;
    for (let j = y; j < Y; j++) for (let k = z; k < Z; k++) {
      const p = indexOf(x, j, k);
      owner.fill(id, p, p + (X - x));
    }
    out.push(new Mixel(originX + x, originY + y, originZ + z, X - x, Y - y, Z - z, occupant));
    bounds.push([x, y, z, X - x, Y - y, Z - z]);
    remaining -= v;
  }
  if (remaining) throw new Error('MIXEL coverage mismatch');
  return out;
}

const COLUMN_SPAN = 65; // local starts in [0, 64), ends in (start, 64]

/**
 * Fast column-wise greedy packing for 1-Planck column water and heightfields.
 *
 * The mask is a `w*l` array of column codes: 0 is empty, else
 * `start * 65 + end`, where every Planck in the column from `start` up to
 * `end` (exclusive, 0..64) is occupied. Equal columns merge greedily along X,
 * then along Z. Every emitted prism is a full Mixel and covers every occupied
 * column cell exactly once. Unlike `packMixels` it does not search all 3D
 * maximal-volume prisms, so it is much faster for heightfield and water data.
 *
 * @param {object} domain
 * @param {number} [domain.x=0] world PL origin X
 * @param {number} [domain.y=0] world PL origin Y
 * @param {number} [domain.z=0] world PL origin Z
 * @param {number} domain.w positive integer X extent
 * @param {number} domain.l positive integer Z extent
 * @param {ArrayLike<number>} domain.codes column codes in x + w*z order
 * @param {*} [domain.occupant=null] occupant shared by every emitted Mixel
 * @returns {Mixel[]}
 */
export function packColumnCodes({x: originX = 0, y: originY = 0, z: originZ = 0, w, l, codes, occupant = null, span = COLUMN_SPAN}) {
  if (!Number.isInteger(originX) || !Number.isInteger(originY) || !Number.isInteger(originZ))
    throw new TypeError('Packing domain origin must be integers');
  if (!Number.isInteger(w) || !Number.isInteger(l) || w <= 0 || l <= 0)
    throw new RangeError('Packing domain extents must be positive integers');
  if (!Number.isInteger(span) || span <= 1)
    throw new RangeError('Column code span must be an integer greater than 1');
  if (!codes || codes.length !== w * l)
    throw new TypeError('Column code length must equal w * l');
  const host = new Uint32Array(w * l);
  let remaining = 0;
  for (let n = 0; n < codes.length; n++) {
    const code = codes[n];
    if (!Number.isInteger(code) || code < 0 || code >= span * span)
      throw new RangeError('Column code out of range');
    host[n] = code;
    if (code) remaining++;
  }
  const out = [];
  let col = 0;
  while (remaining) {
    while (!host[col]) col++;
    const code = host[col];
    const lx = col % w, lz = (col / w) | 0;
    let run = 1;
    while (lx + run < w && host[col + run] === code) run++;
    let depth = 1;
    while (lz + depth < l) {
      const row = (lz + depth) * w + lx;
      let same = true;
      for (let i = 0; i < run; i++) if (host[row + i] !== code) { same = false; break; }
      if (!same) break;
      depth++;
    }
    for (let dz = 0; dz < depth; dz++) {
      const row = (lz + dz) * w + lx;
      for (let i = 0; i < run; i++) host[row + i] = 0;
    }
    remaining -= run * depth;
    const hi = code % span, lo = (code - hi) / span;
    if (hi <= lo) throw new RangeError('Column code has an empty range');
    out.push(new Mixel(originX + lx, originY + lo, originZ + lz, run, hi - lo, depth, occupant));
  }
  return out;
}

/**
 * Pack a heightfield layer: every column is filled from the layer base up to
 * `heights[col]` (local, 0..h). Used by terrain surface layers.
 *
 * Greedy voxel meshing: scan bottom-up, merge an X run of free cells at the
 * same layer, raise the run while every column in it is solid at that height,
 * then extend along Z while the whole X/Y slice is free. Emits disjoint full
 * Mixels with exact coverage and far fewer prisms than per-height rectangles.
 */
export function packHeightfield({x: originX = 0, y: originY = 0, z: originZ = 0, w, h, l, heights, occupant = null}) {
  if (!Number.isInteger(originX) || !Number.isInteger(originY) || !Number.isInteger(originZ))
    throw new TypeError('Packing domain origin must be integers');
  if (!Number.isInteger(w) || !Number.isInteger(l) || w <= 0 || l <= 0)
    throw new RangeError('Packing domain extents must be positive integers');
  if (!Number.isInteger(h) || h <= 0 || h > 64)
    throw new RangeError('Heightfield layer height must be an integer in 1..64');
  if (!heights || heights.length !== w * l)
    throw new TypeError('Heightfield length must equal w * l');
  const local = new Int32Array(w * l);
  for (let n = 0; n < heights.length; n++) {
    const value = heights[n];
    if (!Number.isInteger(value) || value < 0 || value > h)
      throw new RangeError('Heightfield extent out of range');
    local[n] = value;
  }
  const owned = new Uint8Array(w * l * h);
  const out = [];
  for (let y = 0; y < h; y++) for (let z = 0; z < l; z++) for (let x = 0; x < w; x++) {
    const idx = x + w * (z + l * y);
    if (owned[idx] || local[x + w * z] <= y) continue;
    let runX = 1;
    while (x + runX < w && local[x + runX + w * z] > y && !owned[idx + runX]) runX++;
    let runY = 1;
    scanY: while (y + runY < h) {
      const row = x + w * (z + l * (y + runY));
      for (let dx = 0; dx < runX; dx++)
        if (local[x + dx + w * z] <= y + runY || owned[row + dx]) break scanY;
      runY++;
    }
    let runZ = 1;
    scanZ: while (z + runZ < l) {
      const zz = z + runZ;
      for (let dy = 0; dy < runY; dy++) for (let dx = 0; dx < runX; dx++) {
        if (local[x + dx + w * zz] <= y + dy) break scanZ;
        if (owned[x + dx + w * (zz + l * (y + dy))]) break scanZ;
      }
      runZ++;
    }
    for (let dy = 0; dy < runY; dy++) for (let dz = 0; dz < runZ; dz++) {
      const row = x + w * (z + dz + l * (y + dy));
      for (let dx = 0; dx < runX; dx++) owned[row + dx] = 1;
    }
    out.push(new Mixel(originX + x, originY + y, originZ + z, runX, runY, runZ, occupant));
  }
  return out;
}

/**
 * Greedy slab packer for a tall heightfield (chunk edge up to 400 Plancks).
 *
 * Each column is filled from 0 up to `heights[col]` (local, 0..h). The
 * packer scans columns in Z/X order and emits one full Mixel per slab:
 *
 *   1. Start at the lowest uncovered cell of the column.
 *   2. Extend along X while neighbours share that base and have solid cells.
 *   3. Raise the slab to the lowest column top in the run, so the slab is
 *      full for every column in it.
 *   4. Extend along Z while every column of the next row still covers the
 *      whole slab.
 *
 * A per-column covered height keeps coverage contiguous from the bottom, so
 * memory is O(w*l) rather than a dense w*l*h volume. Smooth terrain packs
 * into a small number of big slabs, which keeps the stored Mixel count low
 * while every emitted prism is a disjoint set of full Plancks.
 */
export function packHeightSlabs({x: originX = 0, y: originY = 0, z: originZ = 0, w, h, l, heights, occupant = null}) {
  if (!Number.isInteger(originX) || !Number.isInteger(originY) || !Number.isInteger(originZ))
    throw new TypeError('Packing domain origin must be integers');
  if (!Number.isInteger(w) || !Number.isInteger(l) || w <= 0 || l <= 0)
    throw new RangeError('Packing domain extents must be positive integers');
  if (!Number.isInteger(h) || h <= 0)
    throw new RangeError('Heightfield layer height must be a positive integer');
  if (!heights || heights.length !== w * l)
    throw new TypeError('Heightfield length must equal w * l');
  const H = new Int32Array(w * l);
  let any = 0, full = true, min = h;
  for (let n = 0; n < heights.length; n++) {
    const v = heights[n];
    if (!Number.isInteger(v) || v < 0 || v > h)
      throw new RangeError('Heightfield extent out of range');
    H[n] = v;
    if (v > 0) any++;
    if (v < h) full = false;
    if (v < min) min = v;
  }
  if (!any) return [];
  if (full) return [new Mixel(originX, originY, originZ, w, h, l, occupant)];
  const cover = new Int32Array(w * l);
  const out = [];
  for (let z0 = 0; z0 < l; z0++) for (let x0 = 0; x0 < w; x0++) {
    const col = x0 + w * z0;
    while (cover[col] < H[col]) {
      const y0 = cover[col];
      let rx = 1;
      while (x0 + rx < w) {
        const c = col + rx;
        if (cover[c] !== y0 || H[c] <= y0) break;
        rx++;
      }
      let minH = y0 + 1;
      for (let i = 0; i < rx; i++) {
        const v = H[col + i];
        if (v < minH) minH = v;
      }
      const ry = minH - y0;
      let rz = 1;
      scanZ: while (z0 + rz < l) {
        const row = (z0 + rz) * w + x0;
        for (let i = 0; i < rx; i++) {
          const c = row + i;
          if (cover[c] !== y0 || H[c] < y0 + ry) break scanZ;
        }
        rz++;
      }
      const top = y0 + ry;
      for (let dz = 0; dz < rz; dz++) {
        const row = (z0 + dz) * w + x0;
        cover.fill(top, row, row + rx);
      }
      out.push(new Mixel(originX + x0, originY + y0, originZ + z0, rx, ry, rz, occupant));
    }
  }
  return out;
}

/**
 * Pack a layer of 1-Planck columns, each occupied from `starts[col]` up to
 * `ends[col]` (local, 0..64). Columns with start >= end are dry.
 */
export function packColumnRanges({x = 0, y = 0, z = 0, w, l, starts, ends, occupant = null}) {
  if (!starts || !ends || starts.length !== w * l || ends.length !== w * l)
    throw new TypeError('Column range arrays must equal w * l');
  const codes = new Uint16Array(w * l);
  for (let n = 0; n < starts.length; n++) {
    const a = starts[n], b = ends[n];
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b > 64 || b < a)
      throw new RangeError('Column range out of bounds');
    if (b > a) codes[n] = a * COLUMN_SPAN + b;
  }
  return packColumnCodes({x, y, z, w, l, codes, occupant});
}
