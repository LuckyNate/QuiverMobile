/**
 * Column ray traversal for the water volume.
 *
 * Water is stored as 1-Planck horizontal columns: each column `(x, z)` has a
 * terrain floor and an exclusive surface, and is wet over the integer
 * Planck cells `[floor, surface)` (clamped to the bounded world Y slab).
 * A ray walks horizontal columns with an Amanatides-Woo DDA in X and Z, and
 * in each column it intersects the vertical wet range directly. The first
 * column whose wet range contains the ray answers with its first wet Planck.
 *
 * This replaces sampling every 0.035 m: a vertical tap asks one column, and
 * an angled ray asks one column per Planck column it crosses. X and Z wrap
 * over the fixed world period; the ray starts at `start` and stops before
 * `reach`, both in Plancks.
 */
import {PERIOD, LIMIT, wrap} from '../core/planck.js';

/**
 * Trace one straight ray in Planck space through a column water volume.
 *
 * @param {object} volume water volume with `column(x, z)` returning
 *   `{floor, surface}`; `occupied(x, y, z, floor)` and `amount(x, y, z, floor)`
 *   are used to confirm the Planck and report its amount when present
 * @param {{x:number,y:number,z:number}} origin ray origin in Plancks
 * @param {{x:number,y:number,z:number}} direction ray direction in Plancks
 * @param {object} [options]
 * @param {number} [options.start=0] distance skipped from origin, in Plancks
 * @param {number} [options.reach=Infinity] maximum distance from origin, in Plancks
 * @returns {null|{x:number,y:number,z:number,distance:number,amount:number}}
 *   first wet Planck (X/Z wrapped), distance in Plancks, water amount
 */
export function traceWaterColumns(volume, origin, direction, {start = 0, reach = Infinity} = {}) {
  if (!volume || typeof volume.column !== 'function')
    throw new TypeError('Water ray traversal needs a column water volume');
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

  // First wet Planck inside one column during ray distance [segStart, segEnd).
  const hitInColumn = (ix, iz, segStart, segEnd) => {
    const x = wrap(ix, PERIOD), z = wrap(iz, PERIOD);
    const column = volume.column(x, z);
    if (!column) return null;
    const floor = column.floor;
    if (floor === -LIMIT) return null;
    const yLo = Math.max(floor, -LIMIT);
    const yHi = Math.min(column.surface, LIMIT);
    if (!(yHi > yLo)) return null;
    let enter = segStart, exit = segEnd;
    if (dy === 0) {
      if (oy < yLo || oy >= yHi) return null;
    } else {
      let tYin, tYout;
      if (dy > 0) {
        tYin = (yLo - oy) / dy;
        tYout = (yHi - oy) / dy;
      } else {
        tYin = (yHi - oy) / dy;
        tYout = (yLo - oy) / dy;
      }
      if (tYin > enter) enter = tYin;
      if (tYout < exit) exit = tYout;
      if (!(enter < exit)) return null;
    }
    let y = Math.floor(oy + dy * enter);
    // At a wet boundary, pick the cell just inside the wet range.
    if (dy > 0 && y < yLo) y = yLo;
    else if (dy < 0 && y >= yHi) y = yHi - 1;
    if (y < yLo || y >= yHi) return null;
    if (typeof volume.occupied === 'function' && !volume.occupied(x, y, z, floor)) return null;
    const amount = typeof volume.amount === 'function' ? volume.amount(x, y, z, floor) : 1;
    return {x, y, z, distance: enter, amount};
  };

  // Walk the 1-Planck horizontal columns in ray order.
  const px0 = ox + dx * tStart, pz0 = oz + dz * tStart;
  let ix = Math.floor(px0), iz = Math.floor(pz0);
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
  const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
  const tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : Infinity;
  let tMaxX = dx > 0 ? (ix + 1 - ox) / dx : dx < 0 ? (ix - ox) / dx : Infinity;
  let tMaxZ = dz > 0 ? (iz + 1 - oz) / dz : dz < 0 ? (iz - oz) / dz : Infinity;

  let tCur = tStart;
  for (;;) {
    const tNext = Math.min(tMaxX, tMaxZ, tEnd);
    if (tNext > tCur) {
      const hit = hitInColumn(ix, iz, tCur, tNext);
      if (hit) return hit;
    }
    if (tNext >= tEnd) break;
    if (tMaxX <= tNext) { ix += stepX; tMaxX += tDeltaX; }
    if (tMaxZ <= tNext) { iz += stepZ; tMaxZ += tDeltaZ; }
    tCur = tNext;
  }
  return null;
}
