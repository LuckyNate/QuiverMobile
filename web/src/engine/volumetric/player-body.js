/**
 * PlayerBody — the player avatar as a shape drawn by occupancy.
 *
 * The avatar is a parameterized shape: oriented part boxes at a pose and
 * yaw. A Planck is occupied when the shape intersects it. Every occupied
 * Planck is one boxel at Planck resolution.
 *
 * The occupied Plancks are committed to the WorldStore as disjoint Mixels
 * and drawn by an octree of full 1 cm cubes, the same node shape the world
 * chunks use. Control of the character (move, turn, facing) is a separate
 * operation and never reads these cells.
 */

import {Mixel} from './mixel.js';
import {floorDiv} from './spatial-address.js';

/**
 * Give the occupied Plancks and their Mixels for the body shape at one pose.
 * A Planck is occupied when any part box intersects it.
 * @param {ObjectOccupancy} occupancy
 * @param {{x:number, y:number, z:number, yaw?:number}} pose Planck feet pose and yaw in radians
 * @returns {Mixel[]} disjoint exact boxes with per-part state
 */
export function voxelizePlayerBody(occupancy, {x, y, z, yaw = 0}) {
  const snap = v => Math.abs(v) < 1e-12 ? 0 :
    Math.abs(Math.abs(v) - 1) < 1e-12 ? Math.sign(v) : v;
  const c = snap(Math.cos(yaw)), s = snap(Math.sin(yaw));
  const ac = Math.abs(c), as = Math.abs(s);
  const reach = 0.5 * (ac + as);
  const shapes = [];
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  for (const part of occupancy.parts) {
    const lx = part.x + part.w / 2, lz = part.z + part.l / 2;
    const hw = part.w / 2, hl = part.l / 2;
    // World XZ rectangle of the part: centre, half extents and bounds.
    const cx = x + c * lx + s * lz;
    const cz = z - s * lx + c * lz;
    const extX = hw * ac + hl * as;
    const extZ = hw * as + hl * ac;
    const shape = {
      part, material: part.material, state: occupancy.states[part.index],
      cx, cz, hw, hl, extX, extZ,
      y0: y + part.y, y1: y + part.y + part.h,
      ix0: Math.floor(cx - extX), ix1: Math.ceil(cx + extX),
      iz0: Math.floor(cz - extZ), iz1: Math.ceil(cz + extZ)
    };
    shapes.push(shape);
    if (shape.ix0 < minX) minX = shape.ix0;
    if (shape.ix1 > maxX) maxX = shape.ix1;
    if (shape.iz0 < minZ) minZ = shape.iz0;
    if (shape.iz1 > maxZ) maxZ = shape.iz1;
    if (shape.y0 < minY) minY = Math.floor(shape.y0);
    if (shape.y1 > maxY) maxY = Math.ceil(shape.y1);
  }
  const nx = maxX - minX, nz = maxZ - minZ;
  const mixels = [];
  let open = new Map();
  const flush = rect => mixels.push(new Mixel(
    rect.x, rect.y, rect.z, rect.w, rect.h, rect.l, rect.material, rect.state));
  for (let iy = minY; iy < maxY; iy++) {
    const layer = new Int16Array(nx * nz).fill(-1);
    for (let pi = 0; pi < shapes.length; pi++) {
      const sh = shapes[pi];
      if (iy + 1 <= sh.y0 || iy >= sh.y1) continue;
      for (let iz = sh.iz0; iz < sh.iz1; iz++) {
        for (let ix = sh.ix0; ix < sh.ix1; ix++) {
          const g = (iz - minZ) * nx + (ix - minX);
          if (layer[g] !== -1) continue;
          const dx = ix + 0.5 - sh.cx, dz = iz + 0.5 - sh.cz;
          // Oriented rectangle against Planck cell: separate on the world
          // axes and on the part's own two XZ axes.
          if (Math.abs(dx) >= sh.extX + 0.5 || Math.abs(dz) >= sh.extZ + 0.5) continue;
          if (Math.abs(dx * c - dz * s) >= sh.hw + reach) continue;
          if (Math.abs(dx * s + dz * c) >= sh.hl + reach) continue;
          layer[g] = pi;
        }
      }
    }
    const next = new Map();
    for (let k = 0; k < nz; k++) {
      for (let i = 0; i < nx; i++) {
        const p = layer[k * nx + i];
        if (p === -1) continue;
        let w = 1;
        while (i + w < nx && layer[k * nx + i + w] === p) w++;
        let l = 1;
        grow: while (k + l < nz) {
          for (let t = 0; t < w; t++)
            if (layer[(k + l) * nx + i + t] !== p) break grow;
          l++;
        }
        for (let dk = 0; dk < l; dk++)
          for (let t = 0; t < w; t++) layer[(k + dk) * nx + i + t] = -1;
        const key = `${p},${i},${k},${w},${l}`;
        const prev = open.get(key);
        if (prev && prev.y + prev.h === iy) {
          prev.h++;
          next.set(key, prev);
        } else {
          const sh = shapes[p];
          next.set(key, {
            x: minX + i, y: iy, z: minZ + k, w, h: 1, l,
            material: sh.material, state: sh.state
          });
        }
      }
    }
    for (const [key, rect] of open)
      if (next.get(key) !== rect) flush(rect);
    open = next;
  }
  for (const rect of open.values()) flush(rect);
  return mixels;
}

/**
 * Build one octree cube root for local Planck boxes.
 * @param {readonly object[]} parts boxes {x,y,z,w,h,l,material} in Plancks
 * @returns {object|null} root node with flat Planck bounds
 */
export function buildBodyRenderTree(parts) {
  if (!parts || parts.length === 0) return null;
  const boxes = parts.map(part => ({
    x0: part.x, x1: part.x + part.w,
    y0: part.y, y1: part.y + part.h,
    z0: part.z, z1: part.z + part.l,
    material: part.material
  }));
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const b of boxes) {
    if (b.x0 < minX) minX = b.x0;
    if (b.y0 < minY) minY = b.y0;
    if (b.z0 < minZ) minZ = b.z0;
    if (b.x1 > maxX) maxX = b.x1;
    if (b.y1 > maxY) maxY = b.y1;
    if (b.z1 > maxZ) maxZ = b.z1;
  }
  let level = 0, edge = 1;
  while (maxX - minX > edge || maxY - minY > edge || maxZ - minZ > edge) {
    level++;
    edge *= 2;
  }
  let half, rootMinX, rootMinY, rootMinZ;
  for (;;) {
    half = edge / 2;
    rootMinX = floorDiv(minX, half) * half;
    rootMinY = floorDiv(minY, half) * half;
    rootMinZ = floorDiv(minZ, half) * half;
    if (maxX <= rootMinX + edge && maxY <= rootMinY + edge && maxZ <= rootMinZ + edge) break;
    level++;
    edge *= 2;
  }
  const full = (lvl, x, y, z, material) => {
    const e = 2 ** lvl;
    return {
      level: lvl, cx: floorDiv(x, e), cy: floorDiv(y, e), cz: floorDiv(z, e),
      minX: x, minY: y, minZ: z, maxX: x + e, maxY: y + e, maxZ: z + e,
      kind: 'full', material, children: null
    };
  };
  const build = (lvl, x, y, z, list) => {
    const e = 2 ** lvl;
    const x1 = x + e, y1 = y + e, z1 = z + e;
    for (const b of list) {
      if (b.x0 <= x && b.x1 >= x1 && b.y0 <= y && b.y1 >= y1 &&
          b.z0 <= z && b.z1 >= z1) return full(lvl, x, y, z, b.material);
    }
    if (lvl === 0) return full(0, x, y, z, list[0].material);
    const halfEdge = e / 2;
    const children = new Array(8).fill(null);
    let any = false;
    let uniform = true;
    let firstMaterial = -1;
    for (let i = 0; i < 8; i++) {
      const dx = i & 1, dy = (i >> 1) & 1, dz = (i >> 2) & 1;
      const cx = x + dx * halfEdge, cy = y + dy * halfEdge, cz = z + dz * halfEdge;
      const sub = [];
      for (const b of list) {
        if (b.x0 < cx + halfEdge && b.x1 > cx && b.y0 < cy + halfEdge && b.y1 > cy &&
            b.z0 < cz + halfEdge && b.z1 > cz) sub.push(b);
      }
      if (sub.length === 0) {
        uniform = false;
        continue;
      }
      const child = build(lvl - 1, cx, cy, cz, sub);
      children[i] = child;
      any = true;
      if (child.kind === 'full') {
        if (firstMaterial === -1) firstMaterial = child.material;
        else if (child.material !== firstMaterial) uniform = false;
      } else {
        uniform = false;
      }
    }
    if (!any) return null;
    if (uniform) return full(lvl, x, y, z, firstMaterial);
    return {
      level: lvl, cx: floorDiv(x, e), cy: floorDiv(y, e), cz: floorDiv(z, e),
      minX: x, minY: y, minZ: z, maxX: x1, maxY: y1, maxZ: z1,
      kind: 'mixed', material: null, children
    };
  };
  return build(level, rootMinX, rootMinY, rootMinZ, boxes);
}
