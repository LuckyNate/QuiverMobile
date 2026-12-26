/**
 * PlayerBody — the player avatar as exact Planck cubes in the world.
 *
 * The avatar is an exact object occupancy in the WorldStore: its template
 * parts are integer Planck boxes at a quarter-turn yaw, so every move is a
 * pure integer translation and every turn keeps exact volume. The body is
 * never resampled.
 *
 * For the volumetric renderer the same Planck boxes form an octree of full
 * cube nodes at Planck resolution, the same node shape the world chunks
 * use. The four quarter-turn trees are built once in local coordinates and
 * placed by the player's integer Planck pose.
 */

import {floorDiv} from './spatial-address.js';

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
