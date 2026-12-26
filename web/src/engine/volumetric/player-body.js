/**
 * PlayerBody — the player avatar as exact Planck cubes in the world.
 *
 * The avatar is part of world occupancy. Its template parts are oriented at
 * the pose yaw and resolved into exact disjoint Mixels of whole 1 cm Planck
 * cells on the world grid (a Planck belongs to the body when its centre is
 * inside a part). Those Mixels live in the WorldStore, so the physical body
 * occupies world Plancks at every facing, and an integer Planck translation
 * moves exact extents without resampling.
 *
 * The same Mixels form an octree of full cubes at Planck resolution, the
 * same node shape the world chunks use. The renderer draws that tree in the
 * same ray traversal as the terrain, so the drawn body is the physical body:
 * every drawn cube is a 1 cm world cube and nothing is drawn at a coarser
 * presentation resolution.
 */

import {Mixel} from './mixel.js';
import {floorDiv} from './spatial-address.js';

const EPS = 1e-9;

/**
 * Resolve the oriented body template at one pose into exact Mixels.
 * @param {ObjectOccupancy} occupancy
 * @param {{x:number, y:number, z:number, yaw?:number}} pose Planck feet pose and yaw in radians
 * @returns {Mixel[]} disjoint exact boxes with per-part state
 */
export function voxelizePlayerBody(occupancy, {x, y, z, yaw = 0}) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const ac = Math.abs(c), as = Math.abs(s);
  const mixels = [];
  for (const part of occupancy.parts) {
    const lx0 = part.x, lx1 = part.x + part.w;
    const lz0 = part.z, lz1 = part.z + part.l;
    const wy0 = y + part.y, wy1 = wy0 + part.h;
    const state = occupancy.states[part.index];
    let minWz = Infinity, maxWz = -Infinity;
    for (const lx of [lx0, lx1]) {
      for (const lz of [lz0, lz1]) {
        const wz = -lx * s + lz * c;
        if (wz < minWz) minWz = wz;
        if (wz > maxWz) maxWz = wz;
      }
    }
    const z0 = Math.floor(z + minWz), z1 = Math.ceil(z + maxWz);
    let rx0 = 0, rx1 = 0, rz0 = 0, rz1 = 0;
    const emit = () => {
      if (rx1 > rx0)
        mixels.push(new Mixel(rx0, wy0, rz0, rx1 - rx0, wy1 - wy0, rz1 - rz0, part.material, state));
      rx1 = rx0 = 0;
    };
    for (let iz = z0; iz < z1; iz++) {
      const wz = iz + 0.5 - z;
      let lo = -Infinity, hi = Infinity;
      let empty = false;
      if (ac > EPS) {
        let a = (lx0 + s * wz) / c, b = (lx1 + s * wz) / c;
        if (a > b) { const t = a; a = b; b = t; }
        if (a > lo) lo = a;
        if (b < hi) hi = b;
      } else if (!(lx0 < -s * wz && -s * wz < lx1)) {
        empty = true;
      }
      if (!empty) {
        if (as > EPS) {
          let a = (lz0 - c * wz) / s, b = (lz1 - c * wz) / s;
          if (a > b) { const t = a; a = b; b = t; }
          if (a > lo) lo = a;
          if (b < hi) hi = b;
        } else if (!(lz0 < c * wz && c * wz < lz1)) {
          empty = true;
        }
      }
      let x0 = 0, x1 = 0;
      if (!empty && hi > lo) {
        x0 = Math.floor(lo + x - 0.5) + 1;
        x1 = Math.ceil(hi + x - 0.5);
      }
      if (x1 > x0 && rx1 > rx0 && x0 === rx0 && x1 === rx1) {
        rz1 = iz + 1;
      } else {
        emit();
        if (x1 > x0) { rx0 = x0; rx1 = x1; rz0 = iz; rz1 = iz + 1; }
      }
    }
    emit();
  }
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
