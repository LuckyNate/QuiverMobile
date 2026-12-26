/**
 * GreedyPackers — exact extent compression for the v0.2.0 path.
 *
 * Two complementary packers:
 *   - packMask packs a small dense labelled mask (test/reference domains) by
 *     greedy maximal-volume prism selection. Per compatible occupant label
 *     the occupied cells are independent, so each label is packed by the same
 *     largest-volume-first rule. Ties choose the lower y, then lower z, then
 *     lower x, then smaller upper corner; the result is deterministic.
 *   - packExtents merges a sparse list of disjoint exact Mixels into larger
 *     compatible rectangular extents without enumerating Plancks. It prefers
 *     the merge with the largest resulting volume and breaks ties by the
 *     union geometry. Large uniform worlds stay as one extent.
 *
 * Packed records are disjoint, cover every occupied Planck exactly once,
 * cover no empty Planck and keep their material and state reference.
 */

import {Mixel, canMerge, boundsIntersect} from './mixel.js';
import {exactBounds, exactVolume} from './spatial-address.js';

function failType(message) {
  throw new TypeError(message);
}

function failRange(message) {
  throw new RangeError(message);
}

function betterCandidate(a, b) {
  if (a.v !== b.v) return a.v > b.v;
  if (a.y !== b.y) return a.y < b.y;
  if (a.z !== b.z) return a.z < b.z;
  if (a.x !== b.x) return a.x < b.x;
  if (a.Y !== b.Y) return a.Y < b.Y;
  if (a.Z !== b.Z) return a.Z < b.Z;
  return a.X < b.X;
}

/** Pack one binary occupied mask of a small domain into greedy Mixels. */
function packBinary({x, y, z, w, h, l, solid, material, state}) {
  const sx = w;
  const sy = h;
  const sz = l;
  const area = sx * sz;
  const total = solid.length;
  let count = 0;
  for (let i = 0; i < total; i++) if (solid[i]) count++;
  if (!count) return [];
  if (count === total) return [new Mixel(x, y, z, sx, sy, sz, material, state)];

  const indexOf = (px, py, pz) => px + sx * (pz + sz * py);
  const candidates = offer => {
    const runs = new Int32Array(area);
    const depths = new Int32Array(sx + 1);
    const stack = new Int32Array(sx + 1);
    const left = new Int32Array(sx + 1);
    const pitch = sx + 1;
    const plane = pitch * (sz + 1);
    const sums = new Int32Array(plane * sy);
    for (let yy = 0; yy < sy; yy++) for (let zz = 0; zz < sz; zz++) {
      let sum = 0;
      for (let xx = 0; xx < sx; xx++) {
        const i = plane * yy + (zz + 1) * pitch + xx + 1;
        sum += solid[xx + sx * (zz + sz * yy)] ? 1 : 0;
        sums[i] = sums[i - pitch] + sum;
      }
    }
    const filled = (yy, x0, z0, X, Z) => {
      if (yy < 0 || yy >= sy) return false;
      const lo = yy * plane + z0 * pitch;
      const hi = yy * plane + Z * pitch;
      return sums[hi + X] - sums[hi + x0] - sums[lo + X] + sums[lo + x0] === (X - x0) * (Z - z0);
    };
    for (let yy = sy - 1; yy >= 0; yy--) {
      let max = 0;
      for (let p = 0; p < area; p++) {
        const i = p + yy * area;
        runs[p] = solid[i] ? runs[p] + 1 : 0;
        if ((!yy || !solid[i - area]) && runs[p] > max) max = runs[p];
      }
      for (let hh = 1; hh <= max; hh++) {
        depths.fill(0);
        for (let zz = 0; zz < sz; zz++) {
          let t = 0;
          for (let xx = 0; xx <= sx; xx++) {
            const d = depths[xx] = xx < sx && runs[zz * sx + xx] >= hh ? depths[xx] + 1 : 0;
            let a = xx;
            while (t && stack[t - 1] > d) {
              const start = zz + 1 - stack[--t];
              a = left[t];
              if (filled(yy - 1, a, start, xx, zz + 1) || filled(yy + hh, a, start, xx, zz + 1)) continue;
              let k = a;
              if (zz + 1 < sz) while (k < xx && runs[(zz + 1) * sx + k] >= hh) k++;
              if (k < xx) offer(a, yy, start, xx, yy + hh, zz + 1);
            }
            if (d && (!t || stack[t - 1] < d)) {
              left[t] = a;
              stack[t++] = d;
            }
          }
        }
      }
    }
  };

  const owner = new Int32Array(total).fill(-1);
  const heap = [];
  const seen = new Set();
  const out = [];
  const bounds = [];
  function offer(x0, y0, z0, X, Y, Z) {
    if (x0 >= X || y0 >= Y || z0 >= Z) return;
    if (x0 < 0 || y0 < 0 || z0 < 0 || X > sx || Y > sy || Z > sz) return;
    const key = `${x0},${y0},${z0},${X},${Y},${Z}`;
    if (seen.has(key)) return;
    seen.add(key);
    const node = {x: x0, y: y0, z: z0, X, Y, Z, v: (X - x0) * (Y - y0) * (Z - z0)};
    let i = heap.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!betterCandidate(node, heap[parent])) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = node;
  }
  function pop() {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= heap.length) break;
        if (child + 1 < heap.length && betterCandidate(heap[child + 1], heap[child])) child++;
        if (!betterCandidate(heap[child], last)) break;
        heap[i] = heap[child];
        i = child;
      }
      heap[i] = last;
    }
    return top;
  }

  candidates(offer);
  let remaining = count;
  while (heap.length && remaining) {
    const {x: x0, y: y0, z: z0, X, Y, Z, v} = pop();
    let hit = -1;
    scan: for (let j = y0; j < Y; j++) for (let k = z0; k < Z; k++) {
      const p = indexOf(x0, j, k);
      for (let q = p; q < p + (X - x0); q++) if (owner[q] >= 0) {
        hit = owner[q];
        break scan;
      }
    }
    if (hit >= 0) {
      const [mx, my, mz, mw, mh, ml] = bounds[hit];
      offer(x0, y0, z0, mx, Y, Z);
      offer(mx + mw, y0, z0, X, Y, Z);
      offer(x0, y0, z0, X, my, Z);
      offer(x0, my + mh, z0, X, Y, Z);
      offer(x0, y0, z0, X, Y, mz);
      offer(x0, y0, mz + ml, X, Y, Z);
      continue;
    }
    const id = out.length;
    for (let j = y0; j < Y; j++) for (let k = z0; k < Z; k++) {
      const p = indexOf(x0, j, k);
      owner.fill(id, p, p + (X - x0));
    }
    out.push(new Mixel(x + x0, y + y0, z + z0, X - x0, Y - y0, Z - z0, material, state));
    bounds.push([x0, y0, z0, X - x0, Y - y0, Z - z0]);
    remaining -= v;
  }
  if (remaining) throw new Error('Greedy packer coverage mismatch');
  return out;
}

function comparePacked(a, b) {
  if (a.volumePL !== b.volumePL) return a.volumePL > b.volumePL ? -1 : 1;
  if (a.y !== b.y) return a.y - b.y;
  if (a.z !== b.z) return a.z - b.z;
  if (a.x !== b.x) return a.x - b.x;
  if (a.w !== b.w) return a.w - b.w;
  if (a.h !== b.h) return a.h - b.h;
  return a.l - b.l;
}

/**
 * Greedily pack a labelled rectangular mask into disjoint Mixels.
 *
 * `labels[i]` is 0 for empty and `k` (1..occupants.length) for the occupant
 * `occupants[k - 1]`, an object with `material` and optional `state`.
 * The dense mask is intended for small domains and reference tests.
 */
export function packMask({x = 0, y = 0, z = 0, w, h, l, labels, occupants}) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
    failType('Packing domain origin must be integers');
  if (!labels || typeof labels.length !== 'number')
    failType('Packing labels must be an array-like mask');
  if (!Array.isArray(occupants))
    failType('Packing occupants must be an array');
  exactBounds(x, y, z, w, h, l);
  const total = exactVolume(w, h, l);
  if (labels.length !== total) failType('Packing label length must equal w * h * l');
  const normalized = occupants.map((occupant, index) => {
    if (occupant === null || typeof occupant !== 'object')
      failType(`Packing occupant ${index} must be an object`);
    if (occupant.material === null || occupant.material === undefined)
      failType(`Packing occupant ${index} needs a material identity`);
    return {material: occupant.material, state: occupant.state === undefined ? null : occupant.state};
  });
  for (let i = 0; i < total; i++) {
    const label = labels[i];
    if (!Number.isInteger(label) || label < 0 || label > normalized.length)
      failRange(`Packing label at ${i} is out of range`);
  }
  const counts = new Uint32Array(normalized.length);
  for (let i = 0; i < total; i++) if (labels[i]) counts[labels[i] - 1]++;
  const out = [];
  for (let k = 0; k < normalized.length; k++) {
    if (!counts[k]) continue;
    const occ = normalized[k];
    if (counts[k] === total) {
      out.push(new Mixel(x, y, z, w, h, l, occ.material, occ.state));
      continue;
    }
    const binary = new Uint8Array(total);
    const label = k + 1;
    for (let i = 0; i < total; i++) if (labels[i] === label) binary[i] = 1;
    out.push(...packBinary({x, y, z, w, h, l, solid: binary, material: occ.material, state: occ.state}));
  }
  out.sort(comparePacked);
  return out;
}

/**
 * Greedily merge a list of disjoint exact Mixels without enumerating their
 * interiors. The union with the largest volume is preferred at each step;
 * ties use a deterministic geometry key. Unchanged records stay as they are.
 */
export function packExtents(extents) {
  if (!extents || typeof extents[Symbol.iterator] !== 'function')
    failType('packExtents expects an iterable of Mixels');
  let current = [...extents];
  for (const m of current) {
    if (!(m instanceof Mixel)) failType('packExtents expects Mixel or Boxel records');
  }
  for (let i = 0; i < current.length; i++)
    for (let j = i + 1; j < current.length; j++)
      if (boundsIntersect(current[i].bounds, current[j].bounds))
        throw new RangeError('Packing input Mixels overlap');
  if (current.length <= 1) return current;

  const keyOf = u => `${u.x},${u.y},${u.z},${u.w},${u.h},${u.l}`;
  for (;;) {
    let best = null;
    for (let i = 0; i < current.length; i++) {
      for (let j = i + 1; j < current.length; j++) {
        const union = canMerge(current[i], current[j]);
        if (!union) continue;
        if (!best || union.volumePL > best.union.volumePL ||
            (union.volumePL === best.union.volumePL && keyOf(union) < keyOf(best.union))) {
          best = {i, j, union};
        }
      }
    }
    if (!best) break;
    current.splice(best.j, 1);
    current.splice(best.i, 1, best.union);
  }
  current.sort(comparePacked);
  return current;
}

