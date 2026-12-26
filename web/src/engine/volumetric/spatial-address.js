/**
 * SpatialAddress — Planck-unit addressing for the v0.2.0 volumetric path.
 *
 * Responsibilities: signed world-address decomposition and composition,
 * Span alignment, exact half-open bounds and occupancy-count validation.
 * All spatial inputs and outputs are integer Plancks; metric conversion
 * happens at the constants boundary.
 *
 * Signed world addresses use Euclidean floor division. Span coordinates are
 * independent integer keys; a world address is:
 *
 *   span = floorDiv(a, SPAN_PLANCKS)
 *   local = a - span * SPAN_PLANCKS        in [0, SPAN_PLANCKS)
 *   a = span * SPAN_PLANCKS + local
 *
 * Inside a Span the local Morton code interleaves SPAN_BITS octree digits:
 * digit(i) = bit(x, i) + 2 * bit(y, i) + 4 * bit(z, i), and
 * Morton = sum(digit(i) * OCTREE_CHILDREN ** i). Morton arithmetic uses
 * explicit integer arithmetic, never 32-bit bitwise coercion, so coordinates
 * and codes above 2^31 stay exact. Values outside safe integer range throw
 * RangeError; large volume counts use BigInt helpers or independently keyed
 * Span coordinates instead of silent truncation.
 */

import {SPATIAL} from './constants.js';

const {
  SPAN_PLANCKS,
  SPAN_BITS,
  SPAN_MORTON_LIMIT,
  OCTREE_AXIS_FACTOR,
  OCTREE_CHILDREN
} = SPATIAL;

const Y_BIT_WEIGHT = OCTREE_AXIS_FACTOR;
const Z_BIT_WEIGHT = OCTREE_AXIS_FACTOR ** 2;

/** Largest octree level whose cell edge 2^level is a safe integer. */
export const MAX_SAFE_OCTREE_LEVEL = (() => {
  let level = Math.floor(Math.log2(Number.MAX_SAFE_INTEGER));
  while (2 ** level > Number.MAX_SAFE_INTEGER) level--;
  return level;
})();

function failType(message) {
  throw new TypeError(message);
}

function failRange(message) {
  throw new RangeError(message);
}

function assertInteger(value, name) {
  if (typeof value !== 'number' || !Number.isInteger(value))
    failType(`${name} must be an integer`);
  if (!Number.isSafeInteger(value))
    failRange(`${name} exceeds safe integer precision`);
  return value;
}

function assertPositiveInteger(value, name) {
  assertInteger(value, name);
  if (value <= 0) failRange(`${name} must be a positive integer`);
  return value;
}

function assertLocal(value, axis) {
  assertInteger(value, `Local ${axis}`);
  if (value < 0 || value >= SPAN_PLANCKS)
    failRange(`Local ${axis} must be in [0, ${SPAN_PLANCKS})`);
  return value;
}

function assertMorton(morton) {
  assertInteger(morton, 'Morton code');
  if (morton < 0 || morton >= SPAN_MORTON_LIMIT)
    failRange(`Morton code must be in [0, ${SPAN_MORTON_LIMIT})`);
  return morton;
}

function safeSum(a, b, name) {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) failRange(`${name} exceeds safe integer precision`);
  return sum;
}

function floorDivUnchecked(value, divisor) {
  let quotient = Math.trunc(value / divisor);
  let remainder = value - quotient * divisor;
  while (remainder < 0) {
    quotient -= 1;
    remainder += divisor;
  }
  while (remainder >= divisor) {
    quotient += 1;
    remainder -= divisor;
  }
  return quotient;
}

/** Euclidean floor division of two safe integers; divisor must be positive. */
export function floorDiv(value, divisor) {
  assertInteger(value, 'Dividend');
  assertPositiveInteger(divisor, 'Divisor');
  return floorDivUnchecked(value, divisor);
}

/** Fixed Span coordinate containing one signed world axis address. */
export function spanOfAxis(address) {
  assertInteger(address, 'Address');
  return floorDivUnchecked(address, SPAN_PLANCKS);
}

/** Local coordinate in [0, SPAN_PLANCKS) inside the containing Span. */
export function localOfAxis(address) {
  assertInteger(address, 'Address');
  const span = floorDivUnchecked(address, SPAN_PLANCKS);
  return address - span * SPAN_PLANCKS;
}

/** True when one axis address sits on a Span boundary. */
export function isSpanAligned(address) {
  return localOfAxis(address) === 0;
}

/** Largest Span boundary at or below one signed axis address. */
export function alignDownToSpan(address) {
  assertInteger(address, 'Address');
  const span = floorDivUnchecked(address, SPAN_PLANCKS);
  const aligned = span * SPAN_PLANCKS;
  if (!Number.isSafeInteger(aligned))
    failRange('Aligned address exceeds safe integer precision');
  return aligned;
}

/** Smallest Span boundary at or above one signed axis address. */
export function alignUpToSpan(address) {
  assertInteger(address, 'Address');
  const span = floorDivUnchecked(address, SPAN_PLANCKS);
  const local = address - span * SPAN_PLANCKS;
  if (local === 0) return address;
  return safeSum((span + 1) * SPAN_PLANCKS, 0, 'Aligned address');
}

/** Local Morton code for local coordinates in [0, SPAN_PLANCKS). */
export function mortonFromLocal(lx, ly, lz) {
  assertLocal(lx, 'x');
  assertLocal(ly, 'y');
  assertLocal(lz, 'z');
  let x = lx;
  let y = ly;
  let z = lz;
  let morton = 0;
  let place = 1;
  for (let i = 0; i < SPAN_BITS; i++) {
    const bx = x % OCTREE_AXIS_FACTOR;
    const by = y % OCTREE_AXIS_FACTOR;
    const bz = z % OCTREE_AXIS_FACTOR;
    const digit = bx + Y_BIT_WEIGHT * by + Z_BIT_WEIGHT * bz;
    morton += digit * place;
    place *= OCTREE_CHILDREN;
    x = (x - bx) / OCTREE_AXIS_FACTOR;
    y = (y - by) / OCTREE_AXIS_FACTOR;
    z = (z - bz) / OCTREE_AXIS_FACTOR;
  }
  return morton;
}

/** Local coordinates for a Morton code in [0, SPAN_MORTON_LIMIT). */
export function localFromMorton(morton) {
  assertMorton(morton);
  let code = morton;
  let x = 0;
  let y = 0;
  let z = 0;
  let place = 1;
  for (let i = 0; i < SPAN_BITS; i++) {
    const digit = code % OCTREE_CHILDREN;
    code = (code - digit) / OCTREE_CHILDREN;
    const bx = digit % OCTREE_AXIS_FACTOR;
    const rest = (digit - bx) / OCTREE_AXIS_FACTOR;
    const by = rest % OCTREE_AXIS_FACTOR;
    const bz = (rest - by) / OCTREE_AXIS_FACTOR;
    x += bx * place;
    y += by * place;
    z += bz * place;
    place *= OCTREE_AXIS_FACTOR;
  }
  return Object.freeze({x, y, z});
}

/**
 * Decompose one signed world address into its Span coordinate, local
 * coordinate and local Morton code.
 */
export function decomposeWorld(x, y, z) {
  assertInteger(x, 'World x');
  assertInteger(y, 'World y');
  assertInteger(z, 'World z');
  const sx = floorDivUnchecked(x, SPAN_PLANCKS);
  const sy = floorDivUnchecked(y, SPAN_PLANCKS);
  const sz = floorDivUnchecked(z, SPAN_PLANCKS);
  const lx = x - sx * SPAN_PLANCKS;
  const ly = y - sy * SPAN_PLANCKS;
  const lz = z - sz * SPAN_PLANCKS;
  return Object.freeze({
    span: Object.freeze({x: sx, y: sy, z: sz}),
    local: Object.freeze({x: lx, y: ly, z: lz}),
    morton: mortonFromLocal(lx, ly, lz)
  });
}

function composeAxis(spanAxis, localAxis, name) {
  assertInteger(spanAxis, `${name} Span`);
  const base = spanAxis * SPAN_PLANCKS;
  if (!Number.isSafeInteger(base))
    failRange(`${name} Span coordinate exceeds safe integer precision`);
  const world = base + localAxis;
  if (!Number.isSafeInteger(world))
    failRange(`${name} world address exceeds safe integer precision`);
  return world;
}

/**
 * Compose a signed world address from Span coordinates and a local Morton
 * code. The inverse of `decomposeWorld`.
 */
export function composeWorld(sx, sy, sz, morton) {
  const local = localFromMorton(morton);
  return new SpatialAddress(
    composeAxis(sx, local.x, 'World x'),
    composeAxis(sy, local.y, 'World y'),
    composeAxis(sz, local.z, 'World z')
  );
}

/** Exact half-open bounds of one aligned Span cube. */
export function spanBounds(sx, sy, sz) {
  assertInteger(sx, 'Span x');
  assertInteger(sy, 'Span y');
  assertInteger(sz, 'Span z');
  const min = Object.freeze({
    x: composeAxis(sx, 0, 'Span min x'),
    y: composeAxis(sy, 0, 'Span min y'),
    z: composeAxis(sz, 0, 'Span min z')
  });
  const max = Object.freeze({
    x: composeAxis(sx, SPAN_PLANCKS, 'Span max x'),
    y: composeAxis(sy, SPAN_PLANCKS, 'Span max y'),
    z: composeAxis(sz, SPAN_PLANCKS, 'Span max z')
  });
  return Object.freeze({min, max});
}

/** Exact half-open bounds [min, max) of an integer-addressed extent. */
export function exactBounds(x, y, z, w, h, l) {
  assertInteger(x, 'Origin x');
  assertInteger(y, 'Origin y');
  assertInteger(z, 'Origin z');
  assertPositiveInteger(w, 'Extent w');
  assertPositiveInteger(h, 'Extent h');
  assertPositiveInteger(l, 'Extent l');
  const min = Object.freeze({x, y, z});
  const max = Object.freeze({
    x: safeSum(x, w, 'Bounds max x'),
    y: safeSum(y, h, 'Bounds max y'),
    z: safeSum(z, l, 'Bounds max z')
  });
  return Object.freeze({min, max});
}

/** Exact Planck count of an extent; throws when the Number overflows. */
export function exactVolume(w, h, l) {
  assertPositiveInteger(w, 'Extent w');
  assertPositiveInteger(h, 'Extent h');
  assertPositiveInteger(l, 'Extent l');
  const volume = w * h * l;
  if (!Number.isSafeInteger(volume))
    failRange('Extent volume exceeds safe integer precision');
  return volume;
}

/** Exact BigInt Planck count of an extent for volumes above safe integers. */
export function exactVolumeBigInt(w, h, l) {
  assertPositiveInteger(w, 'Extent w');
  assertPositiveInteger(h, 'Extent h');
  assertPositiveInteger(l, 'Extent l');
  return BigInt(w) * BigInt(h) * BigInt(l);
}

/** Immutable signed integer Planck address. */
export class SpatialAddress {
  constructor(x, y, z) {
    assertInteger(x, 'Address x');
    assertInteger(y, 'Address y');
    assertInteger(z, 'Address z');
    this.x = x;
    this.y = y;
    this.z = z;
    Object.freeze(this);
  }

  /** Same address built from Span coordinates and a local Morton code. */
  static fromSpanMorton(sx, sy, sz, morton) {
    return composeWorld(sx, sy, sz, morton);
  }

  span() {
    return decomposeWorld(this.x, this.y, this.z).span;
  }

  local() {
    return decomposeWorld(this.x, this.y, this.z).local;
  }

  morton() {
    return decomposeWorld(this.x, this.y, this.z).morton;
  }

  decompose() {
    return decomposeWorld(this.x, this.y, this.z);
  }

  /** Integer axis offset with overflow validation. */
  offset(dx, dy, dz) {
    assertInteger(dx, 'Offset x');
    assertInteger(dy, 'Offset y');
    assertInteger(dz, 'Offset z');
    return new SpatialAddress(
      safeSum(this.x, dx, 'Address x'),
      safeSum(this.y, dy, 'Address y'),
      safeSum(this.z, dz, 'Address z')
    );
  }

  equals(other) {
    return !!other && this.x === other.x && this.y === other.y && this.z === other.z;
  }

  toString() {
    return `SA(${this.x}, ${this.y}, ${this.z})`;
  }
}
