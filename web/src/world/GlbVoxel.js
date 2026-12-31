/**
 * GlbVoxel — turn a .glb model into a splat voxel volume.
 *
 * A .glb is a binary glTF 2.0 file: a JSON chunk and a BIN chunk that holds
 * the geometry. This module reads the triangle meshes of the default scene
 * (node transforms applied, POSITION and optional COLOR_0, material base
 * colours), then voxelises their surface shell into a regular grid of
 * cells. Each cell takes the colour of the triangle that touches it with the
 * largest weight.
 *
 * The result is the same volume format the avatar uses (RGBA bytes, x
 * fastest, then y, then z; A = 1 for an occupied cell) plus the cell size in
 * cm and the volume origin in 1 cm world cells, so the renderer can draw it
 * as sharp coloured splats that get softer with distance.
 *
 * Only triangles are supported. Skinned meshes are read in their bind pose.
 */

const COMPONENT_SIZE = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COUNT = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

/** Read a .glb file into its glTF JSON and a view of its binary chunk. */
export function parseGlb(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 12) {
    throw new Error('GLB file is too small');
  }
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error('Not a GLB file');
  if (view.getUint32(4, true) !== 2) throw new Error('Only glTF 2.0 GLB files are supported');
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= buffer.byteLength) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + length > buffer.byteLength) break;
    if (type === 0x4e4f534a) {
      json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, start, length)));
    } else if (type === 0x004e4942) {
      bin = new DataView(buffer, start, length);
    }
    offset = start + length;
  }
  if (!json) throw new Error('GLB file has no JSON chunk');
  return { json, bin };
}

function readComponent(bin, at, type) {
  switch (type) {
    case 5120: return bin.getInt8(at);
    case 5121: return bin.getUint8(at);
    case 5122: return bin.getInt16(at, true);
    case 5123: return bin.getUint16(at, true);
    case 5125: return bin.getUint32(at, true);
    case 5126: return bin.getFloat32(at, true);
    default: throw new Error(`GLB component type ${type} is not supported`);
  }
}

/** Read one accessor into plain numbers; normalized integers become 0..1. */
function readAccessor(json, bin, index) {
  const accessor = json.accessors?.[index];
  if (!accessor) throw new Error('GLB accessor is missing');
  const bufferView = json.bufferViews?.[accessor.bufferView];
  if (!bufferView) throw new Error('GLB accessor has no bufferView');
  const componentSize = COMPONENT_SIZE[accessor.componentType];
  const count = TYPE_COUNT[accessor.type];
  if (!componentSize || !count) throw new Error('GLB accessor type is not supported');
  const stride = bufferView.byteStride || count * componentSize;
  const start = (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const max = accessor.componentType === 5121 ? 255 : accessor.componentType === 5123 ? 65535 : 0;
  const normalized = max > 0 && (accessor.normalized || accessor.type.startsWith('COLOR'));
  const values = new Float64Array(accessor.count * count);
  for (let i = 0; i < accessor.count; i++) {
    const at = start + i * stride;
    for (let c = 0; c < count; c++) {
      const value = readComponent(bin, at + c * componentSize, accessor.componentType);
      values[i * count + c] = normalized ? value / max : value;
    }
  }
  return { count: accessor.count, count3: count >= 3 ? 3 : count, values };
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function multiply(a, b) {
  const out = new Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = sum;
    }
  }
  return out;
}

function nodeMatrix(node) {
  if (node.matrix) return node.matrix;
  const [tx, ty, tz] = node.translation || [0, 0, 0];
  const [x, y, z, w] = node.rotation || [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale || [1, 1, 1];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1
  ];
}

/** glTF colours are linear; the splat palette is sRGB. */
function linearToSrgb(value) {
  const c = Math.max(0, Math.min(1, value));
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

const hex = (r, g, b) => (linearToSrgb(r) << 16) | (linearToSrgb(g) << 8) | linearToSrgb(b);

/**
 * World-space triangles of the default scene of a .glb file:
 * positions holds 9 floats per triangle (3 corners in metres), colours one
 * 0xRRGGBB colour per triangle.
 */
export function glbTriangles(buffer) {
  const { json, bin } = parseGlb(buffer);
  const positions = [];
  const colours = [];

  const visit = (nodeIndex, parent) => {
    const node = json.nodes?.[nodeIndex];
    if (!node) return;
    const matrix = multiply(parent, nodeMatrix(node));
    if (node.mesh != null) {
      const mesh = json.meshes?.[node.mesh];
      for (const primitive of mesh?.primitives ?? []) {
        if ((primitive.mode ?? 4) !== 4) continue;
        const positionIndex = primitive.attributes?.POSITION;
        if (positionIndex == null) continue;
        const position = readAccessor(json, bin, positionIndex);
        const colourAccessor = primitive.attributes?.COLOR_0 != null
          ? readAccessor(json, bin, primitive.attributes.COLOR_0)
          : null;
        const material = primitive.material != null ? json.materials?.[primitive.material] : null;
        const factor = material?.pbrMetallicRoughness?.baseColorFactor || [1, 1, 1, 1];
        const materialColour = hex(factor[0], factor[1], factor[2]);
        const indices = primitive.indices != null
          ? readAccessor(json, bin, primitive.indices).values
          : null;
        const vertexCount = position.count;
        const indexCount = indices ? indices.length : vertexCount;
        const world = new Float64Array(vertexCount * 3);
        for (let i = 0; i < vertexCount; i++) {
          const x = position.values[i * position.count3];
          const y = position.values[i * position.count3 + 1];
          const z = position.values[i * position.count3 + 2];
          world[i * 3] = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
          world[i * 3 + 1] = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
          world[i * 3 + 2] = matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14];
        }
        for (let t = 0; t + 2 < indexCount; t += 3) {
          const ia = indices ? indices[t] : t;
          const ib = indices ? indices[t + 1] : t + 1;
          const ic = indices ? indices[t + 2] : t + 2;
          positions.push(
            world[ia * 3], world[ia * 3 + 1], world[ia * 3 + 2],
            world[ib * 3], world[ib * 3 + 1], world[ib * 3 + 2],
            world[ic * 3], world[ic * 3 + 1], world[ic * 3 + 2]
          );
          if (colourAccessor) {
            const n = colourAccessor.n;
            const r = (colourAccessor.values[ia * n] + colourAccessor.values[ib * n] + colourAccessor.values[ic * n]) / 3;
            const g = (colourAccessor.values[ia * n + 1] + colourAccessor.values[ib * n + 1] + colourAccessor.values[ic * n + 1]) / 3;
            const b = (colourAccessor.values[ia * n + 2] + colourAccessor.values[ib * n + 2] + colourAccessor.values[ic * n + 2]) / 3;
            colours.push(hex(r, g, b));
          } else {
            colours.push(materialColour);
          }
        }
      }
    }
    for (const child of node.children ?? []) visit(child, matrix);
  };

  const scene = json.scenes?.[json.scene ?? 0];
  if (scene) {
    for (const nodeIndex of scene.nodes ?? []) visit(nodeIndex, IDENTITY);
  } else {
    for (let i = 0; i < (json.nodes?.length ?? 0); i++) visit(i, IDENTITY);
  }
  if (colours.length === 0) throw new Error('GLB model has no triangles');
  return { positions: Float64Array.from(positions), colours, count: colours.length };
}

function separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, ux, uy, uz) {
  const radius = 0.5 * (Math.abs(ux) + Math.abs(uy) + Math.abs(uz));
  const p0 = v0x * ux + v0y * uy + v0z * uz;
  const p1 = v1x * ux + v1y * uy + v1z * uz;
  const p2 = v2x * ux + v2y * uy + v2z * uz;
  return Math.min(p0, p1, p2) > radius || Math.max(p0, p1, p2) < -radius;
}

/** True when triangle (ia, ib, ic) touches the unit cell cube around (cx, cy, cz). */
function triangleTouchesCell(vertices, ia, ib, ic, cx, cy, cz) {
  const a = ia * 3, b = ib * 3, c = ic * 3;
  const v0x = vertices[a] - cx, v0y = vertices[a + 1] - cy, v0z = vertices[a + 2] - cz;
  const v1x = vertices[b] - cx, v1y = vertices[b + 1] - cy, v1z = vertices[b + 2] - cz;
  const v2x = vertices[c] - cx, v2y = vertices[c + 1] - cy, v2z = vertices[c + 2] - cz;
  const e0x = v1x - v0x, e0y = v1y - v0y, e0z = v1z - v0z;
  const e1x = v2x - v1x, e1y = v2y - v1y, e1z = v2z - v1z;
  const e2x = v0x - v2x, e2y = v0y - v2y, e2z = v0z - v2z;
  const nx = e0y * e1z - e0z * e1y;
  const ny = e0z * e1x - e0x * e1z;
  const nz = e0x * e1y - e0y * e1x;
  const planeDistance = nx * v0x + ny * v0y + nz * v0z;
  const planeRadius = 0.5 * (Math.abs(nx) + Math.abs(ny) + Math.abs(nz));
  if (planeDistance > planeRadius || planeDistance < -planeRadius) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, 0, e0z, -e0y)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, -e0z, 0, e0x)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, e0y, -e0x, 0)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, 0, e1z, -e1y)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, -e1z, 0, e1x)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, e1y, -e1x, 0)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, 0, e2z, -e2y)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, -e2z, 0, e2x)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, e2y, -e2x, 0)) return false;
  return true;
}

/**
 * Voxelise a triangle list into a splat volume placed in the world.
 *   positions   9 floats per triangle, metres, model origin at 0 / 0 / 0
 *   colours     0xRRGGBB per triangle
 *   cellCm      cell size in cm; picked automatically when left out
 *   heading     rotation around Y in radians
 *   x, z        world position in metres (model footprint centred there)
 *   groundY     world height in metres where the model's bottom sits
 */
export function voxelizeTriangles(positions, colours, count, options = {}) {
  const { heading = 0, x = 0, z = 0, groundY = 0, maxCells = 150, maxVolumeCells = 2500000 } = options;
  const cos = Math.cos(heading);
  const sin = Math.sin(heading);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const rotated = new Float64Array(count * 9);
  for (let i = 0; i < count * 9; i += 3) {
    const px = positions[i], py = positions[i + 1], pz = positions[i + 2];
    const rx = cos * px + sin * pz;
    const rz = -sin * px + cos * pz;
    rotated[i] = rx;
    rotated[i + 1] = py;
    rotated[i + 2] = rz;
    if (rx < minX) minX = rx;
    if (rx > maxX) maxX = rx;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
    if (rz < minZ) minZ = rz;
    if (rz > maxZ) maxZ = rz;
  }
  const spanX = maxX - minX, spanY = maxY - minY, spanZ = maxZ - minZ;
  const longestCm = Math.max(spanX, spanY, spanZ) * 100;
  let cellCm = options.cellCm ? Math.max(1, Math.round(options.cellCm)) : Math.max(1, Math.ceil(longestCm / maxCells));
  let nx, ny, nz, cellM;
  for (let attempt = 0; attempt < 8; attempt++) {
    cellM = cellCm / 100;
    nx = Math.max(1, Math.ceil(spanX / cellM));
    ny = Math.max(1, Math.ceil(spanY / cellM));
    nz = Math.max(1, Math.ceil(spanZ / cellM));
    if (nx * ny * nz <= maxVolumeCells) break;
    cellCm += 1;
  }
  // Cell-unit vertices relative to the grid corner (grid covers the model).
  const vertices = new Float64Array(rotated.length);
  for (let i = 0; i < rotated.length; i += 3) {
    vertices[i] = (rotated[i] - minX) / cellM;
    vertices[i + 1] = (rotated[i + 1] - minY) / cellM;
    vertices[i + 2] = (rotated[i + 2] - minZ) / cellM;
  }
  const cells = nx * ny * nz;
  const weights = new Float32Array(cells);
  const cellColour = new Uint32Array(cells);
  const touched = new Int32Array(cells);
  const slice = nx * ny;
  let touchCount = 0;
  for (let t = 0; t < count; t++) {
    const a = t * 9, b = a + 3, c = a + 6;
    const ax = vertices[a], ay = vertices[a + 1], az = vertices[a + 2];
    const bx = vertices[b], by = vertices[b + 1], bz = vertices[b + 2];
    const cx = vertices[c], cy = vertices[c + 1], cz = vertices[c + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nX = e1y * e2z - e1z * e2y;
    const nY = e1z * e2x - e1x * e2z;
    const nZ = e1x * e2y - e1y * e2x;
    const normalLength = Math.hypot(nX, nY, nZ);
    if (!(normalLength > 1e-12)) continue;
    const area = 0.5 * normalLength;
    const centreX = (ax + bx + cx) / 3;
    const centreY = (ay + by + cy) / 3;
    const centreZ = (az + bz + cz) / 3;
    const colour = colours[t];
    const x0 = Math.floor(Math.min(ax, bx, cx));
    const x1 = Math.max(x0, Math.floor(Math.max(ax, bx, cx) - 1e-9));
    const y0 = Math.floor(Math.min(ay, by, cy));
    const y1 = Math.max(y0, Math.floor(Math.max(ay, by, cy) - 1e-9));
    const z0 = Math.floor(Math.min(az, bz, cz));
    const z1 = Math.max(z0, Math.floor(Math.max(az, bz, cz) - 1e-9));
    const ia = t * 3, ib = ia + 1, ic = ia + 2;
    for (let iz = Math.max(0, z0); iz <= Math.min(nz - 1, z1); iz++) {
      for (let iy = Math.max(0, y0); iy <= Math.min(ny - 1, y1); iy++) {
        const rowBase = iz * slice + iy * nx;
        for (let ix = Math.max(0, x0); ix <= Math.min(nx - 1, x1); ix++) {
          const px = ix + 0.5, py = iy + 0.5, pz = iz + 0.5;
          if (!triangleTouchesCell(vertices, ia, ib, ic, px, py, pz)) continue;
          const dx = px - centreX, dy = py - centreY, dz = pz - centreZ;
          const weight = area / (0.05 + dx * dx + dy * dy + dz * dz);
          const g = rowBase + ix;
          if (weight > weights[g]) {
            if (weights[g] === 0) touched[touchCount++] = g;
            weights[g] = weight;
            cellColour[g] = colour;
          }
        }
      }
    }
  }
  const data = new Uint8Array(cells * 4);
  for (let i = 0; i < touchCount; i++) {
    const g = touched[i];
    const colour = cellColour[g];
    const at = g * 4;
    data[at] = (colour >> 16) & 255;
    data[at + 1] = (colour >> 8) & 255;
    data[at + 2] = colour & 255;
    data[at + 3] = 1;
  }
  const centreX = (minX + maxX) / 2;
  const centreZ = (minZ + maxZ) / 2;
  return {
    data,
    nx,
    ny,
    nz,
    cellCm,
    // Volume origin in 1 cm world cells: the model is centred on (x, z) and
    // its bottom sits at groundY.
    ox: Math.round((x - centreX) * 100),
    oy: Math.round(groundY * 100),
    oz: Math.round((z - centreZ) * 100),
    count: touchCount
  };
}

/** .glb file buffer -> splat volume placed in the world (see voxelizeTriangles). */
export function glbToVolume(buffer, options = {}) {
  const { positions, colours, count } = glbTriangles(buffer);
  return voxelizeTriangles(positions, colours, count, options);
}
