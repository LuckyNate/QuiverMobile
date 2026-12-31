/**
 * Fixed cell address.
 *
 * A cell at integer coordinates (ix, iy, iz) has one address for life: the
 * bits of the three coordinates interleaved, three bits per octree level.
 * The low three bits pick the finest octant, the next three its parent, and
 * so on up to the root. The address is self-similar: every level uses the
 * same rule, only larger. Descent to a parent is a division by 8, and a
 * neighbour is a small change of the coordinates. No pointer is followed.
 */
import { BOXEL_METRES, MAX_LEVEL, COORD_LIMIT } from './constants.js';

const OCTANT_RADIX = 8;

/** Fixed address of the cell at integer coordinates. */
export function addressOf(ix, iy, iz) {
  if (!Number.isInteger(ix) || !Number.isInteger(iy) || !Number.isInteger(iz))
    throw new TypeError('Cell coordinates must be integers');
  if (ix < -COORD_LIMIT || ix >= COORD_LIMIT || iy < -COORD_LIMIT || iy >= COORD_LIMIT
    || iz < -COORD_LIMIT || iz >= COORD_LIMIT) {
    throw new RangeError(`Cell coordinate is outside [-${COORD_LIMIT}, ${COORD_LIMIT})`);
  }
  let x = ix + COORD_LIMIT;
  let y = iy + COORD_LIMIT;
  let z = iz + COORD_LIMIT;
  let address = 0;
  let place = 1;
  for (let level = 0; level < MAX_LEVEL; level++) {
    address += ((x & 1) | ((y & 1) << 1) | ((z & 1) << 2)) * place;
    x = Math.floor(x / 2);
    y = Math.floor(y / 2);
    z = Math.floor(z / 2);
    place *= OCTANT_RADIX;
  }
  return address;
}

/**
 * Address of the ancestor cell at `level` that holds the cell (ix, iy, iz).
 * Level 0 is the finest cell, level MAX_LEVEL is the whole world. Dropping
 * fine digits is the whole of the descent.
 */
export function ancestorAddress(ix, iy, iz, level) {
  if (!Number.isInteger(level) || level < 0 || level > MAX_LEVEL)
    throw new RangeError(`Level must be an integer in [0, ${MAX_LEVEL}]`);
  return Math.floor(addressOf(ix, iy, iz) / OCTANT_RADIX ** (MAX_LEVEL - level));
}

/** Integer cell coordinate that holds a position in metres. */
export function cellOfMetres(value) {
  return Math.floor(value / BOXEL_METRES + 1e-9);
}
