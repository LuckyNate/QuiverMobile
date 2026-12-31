/**
 * make-sample-glb.mjs — build a small example model (a boxy car) as a binary
 * glTF 2.0 (.glb) file in public/models/car.glb.
 *
 * Run: node scripts/make-sample-glb.mjs
 *
 * The game does not need this script: it only reads .glb files that sit in
 * public/models/ and are listed in public/models/objects.json. This is a
 * ready-made sample to test the model workflow, and a template for making
 * more sample models without a 3D editor.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'models');

// Boxes in metres: [minX, minY, minZ, maxX, maxY, maxZ, sRGB colour].
const BOXES = [
  // body
  [-0.86, 0.30, -2.10, 0.86, 0.95, 2.10, 0xc0392b],
  // dark windows (cabin) and roof
  [-0.76, 0.95, -0.90, 0.76, 1.44, 0.80, 0x2e3b47],
  [-0.80, 1.44, -0.98, 0.80, 1.52, 0.88, 0xc0392b],
  // bumpers
  [-0.88, 0.34, -2.20, 0.88, 0.62, -2.08, 0x2b2b2e],
  [-0.88, 0.34, 2.08, 0.88, 0.62, 2.20, 0x2b2b2e],
  // wheels
  [-0.94, 0.02, -1.68, -0.72, 0.64, -1.06, 0x1b1b1f],
  [0.72, 0.02, -1.68, 0.94, 0.64, -1.06, 0x1b1b1f],
  [-0.94, 0.02, 1.06, -0.72, 0.64, 1.68, 0x1b1b1f],
  [0.72, 0.02, 1.06, 0.94, 0.64, 1.68, 0x1b1b1f],
  // headlights (front is +Z)
  [-0.72, 0.68, 2.06, -0.42, 0.86, 2.12, 0xf5e6a8],
  [0.42, 0.68, 2.06, 0.72, 0.86, 2.12, 0xf5e6a8],
  // tail lights
  [-0.72, 0.68, -2.12, -0.42, 0.84, -2.06, 0xd94b3a],
  [0.42, 0.68, -2.12, 0.72, 0.84, -2.06, 0xd94b3a]
];

const toLinear = value => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

function boxGeometry([x0, y0, z0, x1, y1, z1]) {
  const positions = [
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1
  ];
  const faces = [
    0, 2, 1, 0, 3, 2, // -Z
    4, 5, 6, 4, 6, 7, // +Z
    0, 1, 5, 0, 5, 4, // -Y
    3, 7, 6, 3, 6, 2, // +Y
    0, 4, 7, 0, 7, 3, // -X
    1, 2, 6, 1, 6, 5  // +X
  ];
  return { positions, faces };
}

// Group the boxes by colour, one glTF primitive per colour.
const groups = new Map();
for (const box of BOXES) {
  const colour = box[6];
  if (!groups.has(colour)) groups.set(colour, { positions: [], indices: [] });
  const group = groups.get(colour);
  const { positions, faces } = boxGeometry(box);
  const base = group.positions.length / 3;
  group.positions.push(...positions);
  for (const f of faces) group.indices.push(base + f);
}

const binParts = [];
const bufferViews = [];
const accessors = [];
const primitives = [];
const materials = [];
let binLength = 0;

function pushView(buffer, target) {
  const padded = (buffer.byteLength + 3) & ~3;
  const out = new Uint8Array(padded);
  out.set(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength));
  binParts.push(out);
  bufferViews.push({ buffer: 0, byteOffset: binLength, byteLength: buffer.byteLength, target });
  binLength += padded;
  return bufferViews.length - 1;
}

for (const [colour, group] of groups) {
  const positions = new Float32Array(group.positions);
  const indices = new Uint16Array(group.indices);
  const positionView = pushView(positions, 34962);
  const indexView = pushView(indices, 34963);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const axis = i % 3;
    if (positions[i] < min[axis]) min[axis] = positions[i];
    if (positions[i] > max[axis]) max[axis] = positions[i];
  }
  accessors.push({
    bufferView: positionView, componentType: 5126, count: positions.length / 3, type: 'VEC3', min, max
  });
  accessors.push({ bufferView: indexView, componentType: 5123, count: indices.length, type: 'SCALAR' });
  materials.push({
    name: `Colour_${colour.toString(16).padStart(6, '0')}`,
    pbrMetallicRoughness: {
      baseColorFactor: [
        toLinear((colour >> 16) & 255), toLinear((colour >> 8) & 255), toLinear(colour & 255), 1
      ],
      metallicFactor: 0,
      roughnessFactor: 1
    }
  });
  primitives.push({
    attributes: { POSITION: accessors.length - 2 },
    indices: accessors.length - 1,
    material: materials.length - 1,
    mode: 4
  });
}

const json = {
  asset: { version: '2.0', generator: 'QuiverMobile make-sample-glb.mjs' },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0, name: 'Car' }],
  meshes: [{ name: 'Car', primitives }],
  materials,
  accessors,
  bufferViews,
  buffers: [{ byteLength: binLength }]
};

const encoder = new TextEncoder();
const jsonBytes = encoder.encode(JSON.stringify(json));
const jsonLength = (jsonBytes.byteLength + 3) & ~3;
const totalLength = 12 + 8 + jsonLength + 8 + binLength;
const glb = new Uint8Array(totalLength);
const view = new DataView(glb.buffer);
view.setUint32(0, 0x46546c67, true);
view.setUint32(4, 2, true);
view.setUint32(8, totalLength, true);
view.setUint32(12, jsonLength, true);
view.setUint32(16, 0x4e4f534a, true);
glb.set(jsonBytes, 20);
glb.fill(0x20, 20 + jsonBytes.byteLength, 20 + jsonLength);
let at = 20 + jsonLength;
view.setUint32(at, binLength, true);
view.setUint32(at + 4, 0x004e4942, true);
at += 8;
for (const part of binParts) {
  glb.set(part, at);
  at += part.byteLength;
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'car.glb'), glb);
console.log(`Wrote ${join(outDir, 'car.glb')} (${totalLength} bytes, ${materials.length} colours)`);
