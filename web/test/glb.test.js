import test from 'node:test';
import assert from 'node:assert/strict';
import { glbToVolume, glbTriangles, parseGlb } from '../src/world/GlbVoxel.js';

/** Build a tiny GLB of one unit cube with one red material. */
function buildBoxGlb() {
  const positions = new Float32Array([
    -0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5,
    -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5
  ]);
  const indices = new Uint16Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5
  ]);
  const positionBytes = new Uint8Array(positions.buffer);
  const indexBytes = new Uint8Array(indices.buffer);
  const binLength = positionBytes.byteLength + indexBytes.byteLength;
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0, mode: 4 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 36, type: 'SCALAR' }
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positionBytes.byteLength },
      { buffer: 0, byteOffset: positionBytes.byteLength, byteLength: indexBytes.byteLength }
    ],
    buffers: [{ byteLength: binLength }]
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = (jsonBytes.byteLength + 3) & ~3;
  const total = 12 + 8 + jsonLength + 8 + binLength;
  const glb = new Uint8Array(total);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  glb.set(jsonBytes, 20);
  glb.fill(0x20, 20 + jsonBytes.byteLength, 20 + jsonLength);
  let at = 20 + jsonLength;
  view.setUint32(at, binLength, true);
  view.setUint32(at + 4, 0x004e4942, true);
  at += 8;
  glb.set(positionBytes, at);
  glb.set(indexBytes, at + positionBytes.byteLength);
  return glb.buffer;
}

test('parseGlb rejects files that are not GLB', () => {
  assert.throws(() => parseGlb(new ArrayBuffer(4)), /too small/);
  const junk = new ArrayBuffer(16);
  assert.throws(() => parseGlb(junk), /Not a GLB/);
});

test('glbTriangles reads the cube triangles and material colour', () => {
  const model = glbTriangles(buildBoxGlb());
  assert.equal(model.count, 12);
  assert.ok(model.colours.every(colour => colour === 0xff0000));
});

test('glbToVolume voxelises the cube into a placed cell grid', () => {
  const volume = glbToVolume(buildBoxGlb(), { cellCm: 10, x: 2, z: -3, groundY: 0.4 });
  assert.equal(volume.cellCm, 10);
  assert.equal(volume.nx, 10);
  assert.equal(volume.ny, 10);
  assert.equal(volume.nz, 10);
  assert.ok(volume.count > 0);
  // Centred on (x, z), bottom on groundY, origin in 1 cm world cells.
  assert.equal(volume.ox, 200);
  assert.equal(volume.oz, -300);
  assert.equal(volume.oy, 40);
  let occupied = 0;
  for (let i = 0; i < volume.data.length; i += 4) {
    if (volume.data[i + 3] === 0) continue;
    occupied++;
    assert.deepEqual([volume.data[i], volume.data[i + 1], volume.data[i + 2]], [255, 0, 0]);
  }
  assert.equal(occupied, volume.count);
});

test('glbToVolume rotates with heading and keeps a positive extent', () => {
  const straight = glbToVolume(buildBoxGlb(), { cellCm: 10, x: 0, z: 0, groundY: 0 });
  const turned = glbToVolume(buildBoxGlb(), { cellCm: 10, x: 0, z: 0, groundY: 0, heading: Math.PI / 4 });
  assert.equal(straight.nx, 10);
  // A unit cube turned 45 degrees needs about sqrt(2) m across: 15 cells at 10 cm.
  assert.ok(turned.nx > straight.nx && turned.nx <= 15);
  assert.ok(turned.nz > straight.nz && turned.nz <= 15);
});
