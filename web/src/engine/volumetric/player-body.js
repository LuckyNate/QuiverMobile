/**
 * PlayerBody — exact Planck occupancy and render tree for the player avatar.
 *
 * The avatar is part of world occupancy. Its template parts are rotated by
 * the facing yaw and sampled at cell centres on the world Planck grid, so
 * the body becomes disjoint exact axis-aligned Mixels that live in the
 * WorldStore. The same boxes are merged into aligned octree cubes for the
 * renderer actor root, so the drawn body is the physical body and never a
 * separate model over the terrain.
 */

import {Mixel} from './mixel.js';
import {floorDiv} from './spatial-address.js';

const EPS = 1e-9;

function cellStart(min, edge) {
  return Math.ceil((min - edge / 2) / edge);
}

function cellEnd(max, edge) {
  return Math.ceil((max - edge / 2) / edge);
}

/**
 * Rasterize the oriented body template at one pose into exact Mixels.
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
 * Merge exact body boxes into octree-aligned full cubes at `level` and
 * assemble one render tree root for the scene renderer.
 * @param {Mixel[]} mixels exact body boxes
 * @param {number} level octree cell level of the base presentation cubes
 * @returns {object|null} root node with flat Planck bounds
 */
export function buildBodyRenderTree(mixels, level = 2) {
  const edge = 2 ** level;
  const cells = new Map();
  for (const m of mixels) {
    const x0 = cellStart(m.x, edge), x1 = cellEnd(m.x + m.w, edge);
    const y0 = cellStart(m.y, edge), y1 = cellEnd(m.y + m.h, edge);
    const z0 = cellStart(m.z, edge), z1 = cellEnd(m.z + m.l, edge);
    for (let cz = z0; cz < z1; cz++)
      for (let cy = y0; cy < y1; cy++)
        for (let cx = x0; cx < x1; cx++)
          cells.set(`${cx},${cy},${cz}`, {cx, cy, cz, material: m.material});
  }
  if (cells.size === 0) return null;
  const fullNode = (cellLevel, cx, cy, cz, material) => {
    const e = 2 ** cellLevel;
    const minX = cx * e, minY = cy * e, minZ = cz * e;
    return {
      level: cellLevel, cx, cy, cz, minX, minY, minZ,
      maxX: minX + e, maxY: minY + e, maxZ: minZ + e,
      kind: 'full', material, children: null
    };
  };
  let current = [];
  for (const cell of cells.values())
    current.push(fullNode(level, cell.cx, cell.cy, cell.cz, cell.material));
  const done = [];
  let lvl = level;
  while (current.length) {
    const groups = new Map();
    for (const node of current) {
      const key = `${floorDiv(node.cx, 2)},${floorDiv(node.cy, 2)},${floorDiv(node.cz, 2)}`;
      const group = groups.get(key);
      if (group) group.push(node);
      else groups.set(key, [node]);
    }
    const parents = [];
    for (const group of groups.values()) {
      const first = group[0];
      let merge = group.length === 8;
      if (merge) {
        for (let i = 1; i < 8; i++)
          if (group[i].material !== first.material) { merge = false; break; }
      }
      if (!merge) {
        for (const node of group) done.push(node);
        continue;
      }
      parents.push(fullNode(lvl + 1,
        floorDiv(first.cx, 2), floorDiv(first.cy, 2), floorDiv(first.cz, 2), first.material));
    }
    current = parents;
    lvl++;
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let rootLevel = 0;
  for (const node of done) {
    if (node.minX < minX) minX = node.minX;
    if (node.minY < minY) minY = node.minY;
    if (node.minZ < minZ) minZ = node.minZ;
    if (node.maxX > maxX) maxX = node.maxX;
    if (node.maxY > maxY) maxY = node.maxY;
    if (node.maxZ > maxZ) maxZ = node.maxZ;
    if (node.level > rootLevel) rootLevel = node.level;
  }
  let rootEdge = 2 ** rootLevel;
  while (maxX - minX > rootEdge || maxY - minY > rootEdge || maxZ - minZ > rootEdge) {
    rootLevel++;
    rootEdge *= 2;
  }
  if (done.length === 1) return done[0];
  // The root cube starts on a half-edge grid line so its octant splits always
  // land on world-aligned power-of-two cells, even for bodies near zero.
  const halfRoot = rootEdge / 2;
  const rootMinX = floorDiv(minX, halfRoot) * halfRoot;
  const rootMinY = floorDiv(minY, halfRoot) * halfRoot;
  const rootMinZ = floorDiv(minZ, halfRoot) * halfRoot;
  const root = {
    level: rootLevel,
    cx: floorDiv(rootMinX, rootEdge), cy: floorDiv(rootMinY, rootEdge), cz: floorDiv(rootMinZ, rootEdge),
    minX: rootMinX, minY: rootMinY, minZ: rootMinZ,
    maxX: rootMinX + rootEdge, maxY: rootMinY + rootEdge, maxZ: rootMinZ + rootEdge,
    kind: 'mixed', material: null, children: new Array(8).fill(null)
  };
  for (const node of done) {
    let parent = root;
    for (let g = rootLevel; g > node.level; g--) {
      const half = 2 ** (g - 1);
      const dx = node.minX >= parent.minX + half ? 1 : 0;
      const dy = node.minY >= parent.minY + half ? 1 : 0;
      const dz = node.minZ >= parent.minZ + half ? 1 : 0;
      const idx = dx + 2 * dy + 4 * dz;
      if (g - 1 === node.level) {
        parent.children[idx] = node;
        break;
      }
      let child = parent.children[idx];
      if (!child) {
        const childMinX = parent.minX + dx * half;
        const childMinY = parent.minY + dy * half;
        const childMinZ = parent.minZ + dz * half;
        child = {
          level: g - 1, cx: floorDiv(childMinX, half), cy: floorDiv(childMinY, half),
          cz: floorDiv(childMinZ, half),
          minX: childMinX, minY: childMinY, minZ: childMinZ,
          maxX: childMinX + half, maxY: childMinY + half, maxZ: childMinZ + half,
          kind: 'mixed', material: null, children: new Array(8).fill(null)
        };
        parent.children[idx] = child;
      }
      parent = child;
    }
  }
  return root;
}
