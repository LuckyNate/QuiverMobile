/**
 * Mixel and Boxel — exact occupied extents for the v0.2.0 path.
 *
 * A Mixel is an immutable rectangular occupied extent with half-open bounds
 * [x, x+w) x [y, y+h) x [z, z+l), a stable material identity and an optional
 * occupant state reference. A Boxel is the cubic special case (w = h = l).
 *
 * Exact Mixels are disjoint: none overlaps another, covers air or loses its
 * material/state identity. Two Mixels merge only when their union is one
 * rectangular extent and their material and state are compatible (same
 * material and same state reference/primitive). Different colours, materials
 * or independently moving occupants are never silently replaced.
 *
 * All geometry is in Planck units. Volume counts are exact BigInt values;
 * volumeM3 is a metric convenience value.
 */

import {SPATIAL} from './constants.js';
import {exactBounds, exactVolumeBigInt} from './spatial-address.js';

function failType(message) {
  throw new TypeError(message);
}

function failRange(message) {
  throw new RangeError(message);
}

function checkOccupant(material) {
  if (material === null || material === undefined)
    failType('Mixel material identity is required');
}

/** True when two records have the same material identity and state. */
export function sameOccupant(a, b) {
  return !!a && !!b && Object.is(a.material, b.material) && Object.is(a.state, b.state);
}

/** Half-open bounds intersection test on two bound records. */
export function boundsIntersect(a, b) {
  return a.min.x < b.max.x && b.min.x < a.max.x &&
    a.min.y < b.max.y && b.min.y < a.max.y &&
    a.min.z < b.max.z && b.min.z < a.max.z;
}

/** One immutable exact occupied extent. */
export class Mixel {
  constructor(x, y, z, w, h, l, material, state = null) {
    checkOccupant(material);
    const bounds = exactBounds(x, y, z, w, h, l);
    const volumePL = exactVolumeBigInt(w, h, l);
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
    this.h = h;
    this.l = l;
    this.material = material;
    this.state = state === undefined ? null : state;
    this.bounds = bounds;
    this.volumePL = volumePL;
    this.volumeM3 = Number(volumePL) * SPATIAL.PLANCK_VOLUME_M3;
    if (new.target === Mixel) Object.freeze(this);
  }

  get maxX() { return this.bounds.max.x; }
  get maxY() { return this.bounds.max.y; }
  get maxZ() { return this.bounds.max.z; }

  /** True when the Planck (px, py, pz) lies inside the half-open bounds. */
  contains(px, py, pz) {
    const b = this.bounds;
    return px >= b.min.x && px < b.max.x &&
      py >= b.min.y && py < b.max.y &&
      pz >= b.min.z && pz < b.max.z;
  }

  /** True when two extents share at least one Planck. */
  intersects(other) {
    const otherBounds = other && other.bounds ? other.bounds :
      exactBounds(other.x, other.y, other.z, other.w, other.h, other.l);
    return boundsIntersect(this.bounds, otherBounds);
  }

  toString() {
    return `MIXEL(${this.x}, ${this.y}, ${this.z} | ${this.w}x${this.h}x${this.l})`;
  }
}

/** One immutable cubic exact extent. It is also a Mixel. */
export class Boxel extends Mixel {
  constructor(x, y, z, edge, material, state = null) {
    super(x, y, z, edge, edge, edge, material, state);
    this.edge = edge;
    Object.freeze(this);
  }
}

/** Merged Mixel when two disjoint compatible extents touch face to face. */
export function canMerge(a, b) {
  if (!sameOccupant(a, b)) return null;
  if (boundsIntersect(a.bounds, b.bounds)) return null;
  if (a.y === b.y && a.h === b.h && a.z === b.z && a.l === b.l) {
    if (a.x + a.w === b.x)
      return new Mixel(a.x, a.y, a.z, a.w + b.w, a.h, a.l, a.material, a.state);
    if (b.x + b.w === a.x)
      return new Mixel(b.x, a.y, a.z, a.w + b.w, a.h, a.l, a.material, a.state);
  }
  if (a.x === b.x && a.w === b.w && a.z === b.z && a.l === b.l) {
    if (a.y + a.h === b.y)
      return new Mixel(a.x, a.y, a.z, a.w, a.h + b.h, a.l, a.material, a.state);
    if (b.y + b.h === a.y)
      return new Mixel(a.x, b.y, a.z, a.w, a.h + b.h, a.l, a.material, a.state);
  }
  if (a.x === b.x && a.w === b.w && a.y === b.y && a.h === b.h) {
    if (a.z + a.l === b.z)
      return new Mixel(a.x, a.y, a.z, a.w, a.h, a.l + b.l, a.material, a.state);
    if (b.z + b.l === a.z)
      return new Mixel(a.x, a.y, b.z, a.w, a.h, a.l + b.l, a.material, a.state);
  }
  return null;
}

/** Plain geometry bounds of a prism-like record. */
export function prismBounds(prism) {
  if (!prism || typeof prism !== 'object') failType('Prism must be an object');
  return exactBounds(prism.x, prism.y, prism.z, prism.w, prism.h, prism.l);
}

function sliceMixel(mixel, axis, sizeKey, from, to) {
  const x = axis === 'x' ? from : mixel.x;
  const y = axis === 'y' ? from : mixel.y;
  const z = axis === 'z' ? from : mixel.z;
  const w = sizeKey === 'w' ? to - from : mixel.w;
  const h = sizeKey === 'h' ? to - from : mixel.h;
  const l = sizeKey === 'l' ? to - from : mixel.l;
  return new Mixel(x, y, z, w, h, l, mixel.material, mixel.state);
}

/**
 * Subtract a rectangular prism from one Mixel without enumerating Plancks.
 * Returns up to six disjoint remainder Mixels that preserve material and
 * state. With no overlap, returns the input Mixel unchanged.
 */
export function cutMixel(mixel, prism) {
  if (!(mixel instanceof Mixel)) failType('cutMixel expects a Mixel or Boxel');
  const pBounds = prismBounds(prism);
  if (!boundsIntersect(mixel.bounds, pBounds)) return [mixel];
  const axes = [['x', 'w'], ['y', 'h'], ['z', 'l']];
  let mid = [mixel];
  const out = [];
  for (const [axis, sizeKey] of axes) {
    const p0 = prism[axis];
    const p1 = p0 + prism[sizeKey];
    const next = [];
    for (const piece of mid) {
      const b0 = piece[axis];
      const b1 = b0 + piece[sizeKey];
      if (p1 <= b0 || p0 >= b1) {
        out.push(piece);
        continue;
      }
      const lo = Math.max(b0, p0);
      const hi = Math.min(b1, p1);
      if (b0 < lo) out.push(sliceMixel(piece, axis, sizeKey, b0, lo));
      if (hi < b1) out.push(sliceMixel(piece, axis, sizeKey, hi, b1));
      next.push(sliceMixel(piece, axis, sizeKey, lo, hi));
    }
    mid = next;
  }
  return out;
}
