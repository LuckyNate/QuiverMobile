/**
 * CellAddress — integer addressing for the fractal octal occupancy grid.
 *
 * Every aligned cubic cell has three integer coordinates and a level.
 * A cell at level L has an edge of 2^L Plancks; level 0 is one Planck and
 * level SPAN_BITS is a whole Span. Inside one Span the cell address is the
 * octal path from the Span root, packed into one integer key:
 *
 *   key = level * 8^SPAN_BITS + path
 *
 * The path has SPAN_BITS - level octal digits, one per subdivision. Each
 * digit is x + 2*y + 4*z for the chosen octant of that subdivision.
 * A Span coordinate triple is packed into one safe integer by packSpan.
 */
import { OCTREE_CHILDREN, SPAN_BITS } from './constants.js';

const LEVEL_STRIDE = OCTREE_CHILDREN ** SPAN_BITS; // 2^30
const SPAN_KEY_BITS = 17;
const SPAN_KEY_BIAS = 2 ** (SPAN_KEY_BITS - 1);
const SPAN_KEY_RADIX = 2 ** SPAN_KEY_BITS;

const floorDiv = (value, divisor) => Math.floor(value / divisor);
const positiveMod = (value, divisor) => value - divisor * Math.floor(value / divisor);

/** Pack a Span coordinate triple into one safe integer. */
export function packSpan(x, y, z) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
    throw new TypeError('Span coordinates must be integers');
  if (x < -SPAN_KEY_BIAS || x >= SPAN_KEY_BIAS || y < -SPAN_KEY_BIAS || y >= SPAN_KEY_BIAS
    || z < -SPAN_KEY_BIAS || z >= SPAN_KEY_BIAS)
    throw new RangeError('Span coordinate is outside the integer address range');
  return (x + SPAN_KEY_BIAS)
    + SPAN_KEY_RADIX * ((y + SPAN_KEY_BIAS) + SPAN_KEY_RADIX * (z + SPAN_KEY_BIAS));
}

export class CellAddress {
  constructor(level, x, y, z) {
    if (!Number.isInteger(level) || level < 0 || level > SPAN_BITS)
      throw new RangeError(`Cell level must be an integer in [0, ${SPAN_BITS}]`);
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z))
      throw new TypeError('Cell coordinates must be integers');
    this.level = level;
    this.x = x;
    this.y = y;
    this.z = z;
    this.size = 1 << level;
  }

  /** Address of the single Planck at integer world coordinates. */
  static planck(x, y, z) {
    return new CellAddress(0, x, y, z);
  }

  /** Address of the aligned cell at level that contains the Planck coordinates. */
  static fromPlanck(x, y, z, level = 0) {
    const size = 2 ** level;
    if (x % size !== 0 || y % size !== 0 || z % size !== 0)
      throw new RangeError('Planck address is not aligned to the cell level');
    return new CellAddress(level, x / size, y / size, z / size);
  }

  get minX() { return this.x * this.size; }
  get minY() { return this.y * this.size; }
  get minZ() { return this.z * this.size; }
  get maxX() { return (this.x + 1) * this.size; }
  get maxY() { return (this.y + 1) * this.size; }
  get maxZ() { return (this.z + 1) * this.size; }

  /** Span coordinate triple that holds this cell. */
  get span() {
    const cellsPerSpan = 2 ** (SPAN_BITS - this.level);
    return {
      x: floorDiv(this.x, cellsPerSpan),
      y: floorDiv(this.y, cellsPerSpan),
      z: floorDiv(this.z, cellsPerSpan)
    };
  }

  /** Cell coordinates inside the Span, each in [0, 2^(SPAN_BITS - level)). */
  get local() {
    const cellsPerSpan = 2 ** (SPAN_BITS - this.level);
    return {
      x: positiveMod(this.x, cellsPerSpan),
      y: positiveMod(this.y, cellsPerSpan),
      z: positiveMod(this.z, cellsPerSpan)
    };
  }

  /** Octal path from the Span root to this cell, as one integer. */
  get path() {
    const local = this.local;
    let path = 0;
    for (let bit = SPAN_BITS - this.level - 1; bit >= 0; bit--) {
      const digit = ((local.x >> bit) & 1)
        + 2 * ((local.y >> bit) & 1)
        + 4 * ((local.z >> bit) & 1);
      path = path * OCTREE_CHILDREN + digit;
    }
    return path;
  }

  /** Integer key of this cell inside one Span. */
  get key() { return this.level * LEVEL_STRIDE + this.path; }

  /** Integer key of the Span that holds this cell. */
  get spanKey() {
    const span = this.span;
    return packSpan(span.x, span.y, span.z);
  }

  /** True when the Planck coordinates lie inside this cell. */
  contains(x, y, z) {
    return x >= this.minX && x < this.maxX
      && y >= this.minY && y < this.maxY
      && z >= this.minZ && z < this.maxZ;
  }

  /** Child cell at octant index x + 2*y + 4*z. */
  child(index) {
    if (!Number.isInteger(index) || index < 0 || index >= OCTREE_CHILDREN)
      throw new RangeError('Octree child index must be an integer in [0, 8)');
    if (this.level === 0) throw new RangeError('A Planck cell has no children');
    return new CellAddress(
      this.level - 1,
      this.x * 2 + (index & 1),
      this.y * 2 + ((index >> 1) & 1),
      this.z * 2 + ((index >> 2) & 1)
    );
  }

  /** Parent cell one level up. */
  parent() {
    if (this.level === SPAN_BITS) throw new RangeError('A Span root has no parent');
    return new CellAddress(
      this.level + 1,
      floorDiv(this.x, 2),
      floorDiv(this.y, 2),
      floorDiv(this.z, 2)
    );
  }

  /** Octant index of this cell inside its parent. */
  childIndex() {
    if (this.level === SPAN_BITS) throw new RangeError('A Span root has no parent octant');
    return positiveMod(this.x, 2)
      + 2 * positiveMod(this.y, 2)
      + 4 * positiveMod(this.z, 2);
  }

  equals(other) {
    return other instanceof CellAddress
      && other.level === this.level
      && other.x === this.x
      && other.y === this.y
      && other.z === this.z;
  }
}
