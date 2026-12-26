import test from 'node:test';
import assert from 'node:assert/strict';
import {GENERATION} from '../../src/engine/volumetric/constants.js';
import {TerrainGenerator} from '../../src/engine/volumetric/terrain-generator.js';
import {LodView} from '../../src/engine/volumetric/lod-view.js';
import {SceneTreeBuilder} from '../../src/engine/volumetric/scene.js';

const HOME = {x: 4.0, y: 9.70, z: -4.0};

function walkNode(node, visit, parent = null) {
  if (!node) return;
  visit(node, parent);
  if (node.children) {
    for (let i = 0; i < 8; i++) {
      const child = node.children[i];
      if (!child) continue;
      assert.ok(child.minX >= node.minX && child.maxX <= node.maxX);
      assert.ok(child.minY >= node.minY && child.maxY <= node.maxY);
      assert.ok(child.minZ >= node.minZ && child.maxZ <= node.maxZ);
      walkNode(child, visit, node);
    }
  }
}

function nodeVolumePL(node) {
  return (node.occupancyFraction ?? 0) * (2 ** node.level) ** 3;
}

function leafMaterialVolumes(node, out = new Map()) {
  if (!node) return out;
  if (node.children) {
    for (const child of node.children) if (child) leafMaterialVolumes(child, out);
    return out;
  }
  if (node.kind === 'full') {
    const volume = (2 ** node.level) ** 3;
    out.set(node.material, (out.get(node.material) || 0) + volume);
  } else {
    // Approximate leaf cells at level 0 only for exact comparison.
    out.set('mixed', (out.get('mixed') || 0) + nodeVolumePL(node));
  }
  return out;
}

function boxesOverlap(a, b) {
  return a.minX < b.maxX && b.minX < a.maxX &&
    a.minY < b.maxY && b.minY < a.maxY &&
    a.minZ < b.maxZ && b.minZ < a.maxZ;
}

function fillView(lod, options = {}, maxSteps = 60) {
  let update = null;
  for (let i = 0; i < maxSteps; i++) {
    update = lod.update(options);
    if (update.pending === 0) break;
  }
  return update;
}

test('LOD cell level 0 chunk matches the exact level-4 generator region', () => {
  const regionGen = new TerrainGenerator({includeWater: true, regionLevel: 4});
  const chunkGen = new TerrainGenerator({includeWater: true});
  const tx = Math.floor(400 / 16), ty = Math.floor(805 / 16), tz = Math.floor(-400 / 16);
  const region = regionGen.generateRegion(tx, ty, tz);
  const chunk = chunkGen.generateLodChunk(0, tx, ty, tz);
  assert.equal(chunk.kind, 'lod-chunk');
  assert.equal(chunk.approximate, false);
  assert.equal(chunk.node.level, 4);
  assert.equal(BigInt(chunk.occupiedCells), region.volumePL);

  const expected = new Map();
  for (const mixel of region.mixels) {
    expected.set(mixel.material,
      (expected.get(mixel.material) || 0) + Number(mixel.volumePL));
  }
  const actual = leafMaterialVolumes(chunk.node);
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort());
  for (const [material, volume] of expected) assert.equal(actual.get(material), volume);

  walkNode(chunk.node, node => {
    if (node.kind === 'full') {
      assert.equal(node.occupancyFraction, 1);
      assert.equal(node.occupiedCells, node.cellCapacity);
      assert.equal(node.children, null);
    } else {
      assert.ok(node.children);
      assert.ok(Math.abs(node.occupancyFraction - node.occupiedCells / node.cellCapacity) < 1e-12);
      assert.ok(node.occupancyFraction > 0 && node.occupancyFraction <= 1);
    }
  });
});

test('LOD chunks are deterministic, hierarchical and empty above the surface', () => {
  const generator = new TerrainGenerator({includeWater: true});
  const cx = Math.floor(400 / (16 * 4)), cz = Math.floor(-400 / (16 * 4));
  const range = generator.lodChunkColumnRange(2, cx, cz);
  const a = generator.generateLodChunk(2, cx, range.firstCy, cz);
  const b = generator.generateLodChunk(2, cx, range.firstCy, cz);
  assert.equal(a.key, b.key);
  assert.equal(a.occupiedCells, b.occupiedCells);
  assert.equal(a.approximate, true);
  assert.ok(a.occupiedCells > 0);
  walkNode(a.node, () => {});
  const empty = generator.generateLodChunk(2, cx, 9000, cz);
  assert.equal(empty.node, null);
  assert.equal(empty.occupiedCells, 0);
  const waterColumn = generator.generateLodChunk(6,
    Math.floor(400 / 1024), Math.floor(0 / 1024), Math.floor(-400 / 1024));
  assert.ok(waterColumn.cellCapacity > 0);
});

test('LodView fills within budget, is stationary afterwards and keeps an antichain', () => {
  const generator = new TerrainGenerator({includeWater: true});
  const options = {
    position: HOME,
    yaw: GENERATION.HOME_YAW,
    aspect: 2,
    samplingHeight: 50,
    budget: 200
  };
  const lod = new LodView({generator, rootCellLevel: 4, minCellLevel: 1,
    viewMetres: 12, marginMetres: 1, cacheLimit: 1024});
  const firstBudgeted = lod.update({...options, budget: 3});
  assert.ok(firstBudgeted.pending > 0);
  assert.ok(firstBudgeted.generated <= 3);
  assert.equal(firstBudgeted.loading, true);

  const filled = fillView(lod, options);
  assert.equal(filled.pending, 0);
  assert.equal(filled.loading, false);
  assert.ok(filled.activeCount > 0);
  for (const leaf of filled.leaves) {
    assert.ok(leaf.node, 'active leaves must be nonempty');
    assert.equal(leaf.node.level, leaf.chunkLevel);
  }
  for (let i = 0; i < filled.leaves.length; i++) {
    for (let j = i + 1; j < filled.leaves.length; j++) {
      assert.equal(boxesOverlap(filled.leaves[i].node, filled.leaves[j].node), false,
        'active leaves overlap');
    }
  }
  const before = lod.generated;
  const second = lod.update(options);
  assert.equal(second.generated, 0);
  assert.equal(lod.generated, before);
  assert.equal(second.pending, 0);
  assert.ok(second.cacheHits > 0);
  assert.equal(second.version, filled.version);

  const exactBox = {minX: 384, minY: 880, minZ: -416, maxX: 416, maxY: 960, maxZ: -384};
  const holed = fillView(lod, {...options, exactBox, budget: 300});
  assert.equal(holed.pending, 0);
  for (const leaf of holed.leaves) {
    assert.equal(boxesOverlap(leaf.node, exactBox), false,
      'leaf inside exact authoritative window');
  }
});

test('SceneTreeBuilder assembles one hierarchy and rejects overlapping chunks', () => {
  const generator = new TerrainGenerator({includeWater: true});
  const lod = new LodView({generator, rootCellLevel: 4, minCellLevel: 1,
    viewMetres: 12, marginMetres: 1, cacheLimit: 1024});
  const update = fillView(lod, {position: HOME, yaw: GENERATION.HOME_YAW,
    aspect: 2, samplingHeight: 50, budget: 300});
  const camera = {x: HOME.x, y: HOME.y, z: HOME.z};
  const builder = new SceneTreeBuilder();
  const scene = builder.build({camera, chunks: update.leaves});
  assert.equal(scene.stats.leaves, update.leaves.length);
  assert.ok(scene.stats.connectors > 0);
  assert.ok(scene.rootLevel >= 5);
  // Cameras are metres; root bounds are Plancks.
  const camP = {x: camera.x * 100, y: camera.y * 100, z: camera.z * 100};
  assert.ok(camP.x >= scene.root.minX && camP.x < scene.root.maxX);
  assert.ok(camP.y >= scene.root.minY && camP.y < scene.root.maxY);
  assert.ok(camP.z >= scene.root.minZ && camP.z < scene.root.maxZ);

  const seenLeaves = new Set();
  walkNode(scene.root, (node, parent) => {
    if (parent && node.group) {
      assert.ok(node.occupancyFraction >= 0 && node.occupancyFraction <= 1);
    }
    if (node === scene.root) return;
    if (!node.group) seenLeaves.add(node);
  });
  for (const leaf of update.leaves) assert.ok(seenLeaves.has(leaf.node));

  const sample = update.leaves[0].node;
  const overlap = {
    key: 'synthetic', level: sample.level, minX: sample.minX, minY: sample.minY,
    minZ: sample.minZ, maxX: sample.maxX, maxY: sample.maxY, maxZ: sample.maxZ,
    kind: 'full', material: sample.kind === 'full' ? sample.material : 1,
    occupancyFraction: 1, children: null
  };
  assert.throws(() => builder.build({camera, chunks: [{node: sample}, {node: overlap}]}),
    /overlap/i);
});
