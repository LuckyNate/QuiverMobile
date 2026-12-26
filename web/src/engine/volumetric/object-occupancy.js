/**
 * ObjectOccupancy — exact Planck-resolution object templates and poses.
 *
 * The template is only a source description. A pose resolves it into
 * disjoint exact Mixels in the same grid as terrain, with stable material
 * and state identities per part so a move preserves identity. Rotations
 * are four-way yaw quarter turns around the object's vertical axis, so
 * every part remains an exact integer box of unchanged volume.
 */

import {SPATIAL, OBJECT} from './constants.js';
import {Mixel} from './mixel.js';
import {exactBounds} from './spatial-address.js';

function failType(message) {
  throw new TypeError(message);
}
function failRange(message) {
  throw new RangeError(message);
}

export function metresToPlancks(metres) {
  return Math.round(metres * SPATIAL.PLANCKS_PER_METRE);
}

export function normalizeYawQuarter(yaw = 0) {
  if (typeof yaw !== 'number' || !Number.isFinite(yaw))
    failType('Object yaw must be a finite number');
  return ((Math.round(yaw) % 4) + 4) % 4;
}

function boxesOverlap(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w &&
    a.y < b.y + b.h && b.y < a.y + a.h &&
    a.z < b.z + b.l && b.z < a.z + a.l;
}

/** Rotate one local part box by quarter turns around the Y axis. */
export function rotatePart(part, quarter) {
  const q = normalizeYawQuarter(quarter);
  const {x, y, z, w, h, l} = part;
  if (q === 0) return {x, y, z, w, h, l};
  if (q === 1) return {x: z, y, z: -(x + w), w: l, h, l: w};
  if (q === 2) return {x: -(x + w), y, z: -(z + l), w, h, l};
  return {x: -(z + l), y, z: x, w: l, h, l: w};
}

function unionBounds(list) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const b of list) {
    if (b.min.x < minX) minX = b.min.x;
    if (b.min.y < minY) minY = b.min.y;
    if (b.min.z < minZ) minZ = b.min.z;
    if (b.max.x > maxX) maxX = b.max.x;
    if (b.max.y > maxY) maxY = b.max.y;
    if (b.max.z > maxZ) maxZ = b.max.z;
  }
  return Object.freeze({
    min: Object.freeze({x: minX, y: minY, z: minZ}),
    max: Object.freeze({x: maxX, y: maxY, z: maxZ})
  });
}

export class ObjectOccupancy {
  /**
   * @param {{owner: string|number, parts?: readonly object[]}} options
   *   parts are metre boxes {part, x, y, z, w, h, l, material} relative to
   *   the object's feet origin, like OBJECT.CHARACTER_PARTS.
   */
  constructor({owner, parts = OBJECT.OBJECT_CHARACTER_PARTS} = {}) {
    if (owner === undefined || owner === null || owner === '')
      failType('ObjectOccupancy needs an owner identity');
    if (!Array.isArray(parts) || parts.length === 0)
      failType('ObjectOccupancy needs a non-empty template');
    this.owner = owner;
    const local = [];
    for (let index = 0; index < parts.length; index++) {
      const source = parts[index];
      if (!source || typeof source !== 'object')
        failType('Object template part must be an object');
      const x = metresToPlancks(source.x), y = metresToPlancks(source.y), z = metresToPlancks(source.z);
      const w = metresToPlancks(source.w), h = metresToPlancks(source.h), l = metresToPlancks(source.l);
      if (!(w > 0) || !(h > 0) || !(l > 0))
        failRange('Object template part must have positive size');
      if (source.material === null || source.material === undefined)
        failType('Object template part needs a material');
      local.push(Object.freeze({
        part: String(source.part ?? `part${index}`),
        index, x, y, z, w, h, l, material: source.material
      }));
    }
    for (let i = 0; i < local.length; i++)
      for (let j = i + 1; j < local.length; j++)
        if (boxesOverlap(local[i], local[j]))
          failRange('Object template parts overlap');
    this.parts = Object.freeze(local);
    this.states = Object.freeze(local.map(part => Object.freeze({
      owner: this.owner, part: part.part, index: part.index
    })));
    let volume = 0;
    for (const part of local) volume += part.w * part.h * part.l;
    this.volumePL = volume;
  }

  rotateQuarter(yaw = 0) {
    return normalizeYawQuarter(yaw);
  }

  /**
   * Resolve the template at an integer Planck pose into world parts.
   * @param {{x:number,y:number,z:number,yaw?:number}} pose
   */
  partsAt({x, y, z, yaw = 0} = {}) {
    for (const [name, value] of [['x', x], ['y', y], ['z', z]]) {
      if (!Number.isInteger(value))
        failType(`Object pose ${name} must be an integer Planck coordinate`);
    }
    const quarter = this.rotateQuarter(yaw);
    return Object.freeze(this.parts.map(part => {
      const r = rotatePart(part, quarter);
      const wx = x + r.x, wy = y + r.y, wz = z + r.z;
      return Object.freeze({
        part: part.part,
        index: part.index,
        material: part.material,
        state: this.states[part.index],
        x: wx, y: wy, z: wz, w: r.w, h: r.h, l: r.l,
        bounds: exactBounds(wx, wy, wz, r.w, r.h, r.l)
      });
    }));
  }

  /** Stable Mixel array for a pose (state identities preserved). */
  mixelsAt(pose) {
    return this.partsAt(pose).map(part =>
      new Mixel(part.x, part.y, part.z, part.w, part.h, part.l, part.material, part.state));
  }

  /** Union bounds of the posed object. */
  boundsAt(pose) {
    const parts = this.partsAt(pose);
    return unionBounds(parts.map(part => part.bounds));
  }

  /** Volume in Planck³; the same for every quarter-turn pose. */
  volumeAt(pose) {
    void pose;
    return this.volumePL;
  }
}
