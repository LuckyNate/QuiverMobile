import test from 'node:test';
import assert from 'node:assert/strict';

import {WorldStore} from '../../src/engine/volumetric/world-store.js';
import {Mixel} from '../../src/engine/volumetric/mixel.js';
import {AggregateBuilder} from '../../src/engine/volumetric/aggregate-builder.js';

const STONE = 1;
const DIRT = 2;
const WATER = 3;
const STILL = Object.freeze({phase: 'still'});
const MOVING = Object.freeze({phase: 'moving'});

function cellKey(x, y, z) {
  return `${x},${y},${z}`;
}

function paintReference(reference, mixel) {
  for (let x = mixel.x; x < mixel.x + mixel.w; x++) {
    for (let y = mixel.y; y < mixel.y + mixel.h; y++) {
      for (let z = mixel.z; z < mixel.z + mixel.l; z++) {
        reference.set(cellKey(x, y, z), {material: mixel.material, state: mixel.state});
      }
    }
  }
}

function referenceStats(reference, bounds) {
  let occupied = 0;
  const materialCounts = new Map();
  let uniform = true;
  let seen = false;
  let material = null;
  let state = null;
  for (let x = bounds.min.x; x < bounds.max.x; x++) {
    for (let y = bounds.min.y; y < bounds.max.y; y++) {
      for (let z = bounds.min.z; z < bounds.max.z; z++) {
        const cell = reference.get(cellKey(x, y, z));
        if (!cell) continue;
        occupied++;
        materialCounts.set(cell.material, (materialCounts.get(cell.material) || 0) + 1);
        if (!seen) {
          seen = true;
          material = cell.material;
          state = cell.state;
        } else if (uniform &&
                   (!Object.is(material, cell.material) || !Object.is(state, cell.state))) {
          uniform = false;
        }
      }
    }
  }
  return {occupied, materialCounts, uniform, material, state};
}

function assertMaterialCounts(actual, expected, message) {
  assert.equal(actual.size, expected.size, message);
  for (const [material, count] of expected)
    assert.equal(actual.get(material), BigInt(count), message);
}

function rootCell(level, cx = 0, cy = 0, cz = 0) {
  return {level, cx, cy, cz};
}

test('AggregateBuilder compares every node against an exhaustive reference', () => {
  const store = new WorldStore();
  const reference = new Map();
  const extents = [
    new Mixel(0, 0, 0, 2, 2, 2, STONE, STILL),
    new Mixel(2, 0, 0, 1, 2, 2, DIRT, STILL),
    new Mixel(0, 2, 0, 2, 1, 2, STONE, MOVING),
    new Mixel(5, 0, 0, 1, 3, 1, DIRT, MOVING),
    new Mixel(4, 4, 4, 2, 2, 2, WATER, STILL)
  ];
  for (const mixel of extents) {
    store.add(mixel, {repack: false});
    paintReference(reference, mixel);
  }
  const builder = new AggregateBuilder(store, {root: rootCell(3)});
  const snapshot = builder.update();
  assert.equal(snapshot.revision, store.revision);
  assert.ok(snapshot.aggregatedNodes > 0);
  assert.equal(builder.root.occupiedCount, store.volumePL);
  assert.equal(builder.lastStats.dirty, true);

  let fullNodes = 0;
  let mixedNodes = 0;
  for (const node of builder.allNodes()) {
    const edge = node.bounds.max.x - node.bounds.min.x;
    const capacity = BigInt(edge) * BigInt(edge) * BigInt(edge);
    const expected = referenceStats(reference, node.bounds);
    assert.equal(node.capacity, capacity, 'node capacity matches its edge');
    assert.equal(node.occupiedCount, BigInt(expected.occupied), 'node sum matches reference');
    assert.equal(node.occupancyFraction, expected.occupied / Number(capacity), 'fraction matches');
    assertMaterialCounts(node.materialCounts, expected.materialCounts, 'material sums match');
    const uniformFull = expected.occupied === Number(capacity) && expected.uniform;
    if (node.kind === 'full') {
      fullNodes++;
      assert.equal(uniformFull, true, 'full node is uniform and complete in the reference');
      assert.equal(node.occupiedCount, node.capacity);
      assert.equal(node.material, expected.material);
      assert.ok(Object.is(node.state, expected.state));
      assert.equal(node.children, null);
    } else {
      mixedNodes++;
      assert.equal(uniformFull, false, 'mixed node is not uniform and complete in the reference');
      if (node.children) {
        let childOccupied = 0n;
        const childMaterials = new Map();
        let present = 0;
        for (const child of node.children) {
          if (!child) continue;
          present++;
          childOccupied += child.occupiedCount;
          assert.equal(child.capacity, node.capacity / 8n);
          for (const [material, count] of child.materialCounts)
            childMaterials.set(material, (childMaterials.get(material) || 0n) + count);
        }
        assert.ok(present > 0);
        assert.equal(childOccupied, node.occupiedCount, 'parent sum is the sum of children');
        assert.equal(childMaterials.size, node.materialCounts.size);
        for (const [material, count] of node.materialCounts)
          assert.equal(childMaterials.get(material), count);
      } else {
        assert.ok(node.level <= builder.leafLevel || node.level === 0);
        assert.ok(Array.isArray(node.references) && node.references.length > 0);
      }
    }
  }
  assert.ok(fullNodes > 0 && mixedNodes > 0, 'fixture has full and mixed nodes');

  for (let x = 0; x < 8; x++) {
    for (let y = 0; y < 8; y++) {
      for (let z = 0; z < 8; z++) {
        const cell = reference.get(cellKey(x, y, z));
        const found = builder.nodeAt(0, x, y, z);
        if (!cell) {
          assert.equal(found, null, 'empty cell has no cached node');
        } else {
          assert.ok(found, 'occupied cell is represented');
          assert.equal(found.kind, 'full');
          assert.equal(found.material, cell.material);
          assert.ok(Object.is(found.state, cell.state));
        }
      }
    }
  }
  assert.equal(builder.nodeAt(0, 8, 0, 0), null);
  assert.equal(builder.nodeAt(0, -1, 0, 0), null);
  builder.dispose();
});

test('AggregateBuilder handles large uniform roots as one node and one coarse proxy', () => {
  const store = new WorldStore();
  const span = 1024;
  store.add(new Mixel(0, 0, 0, span, span, span, STONE, STILL));
  const builder = new AggregateBuilder(store, {root: rootCell(10)});
  builder.update();
  assert.equal(builder.lastStats.aggregatedNodes, 1);
  assert.equal(builder.root.kind, 'full');
  assert.equal(builder.root.occupiedCount, 1n << 30n);
  assert.equal(builder.root.capacity, 1n << 30n);
  assert.equal(builder.root.occupancyFraction, 1);

  const coarse = builder.coarseMixels(4);
  assert.equal(coarse.length, 1, 'full root is not broken into atomic or dense cells');
  const [proxy] = coarse;
  assert.equal(proxy.kind, 'full');
  assert.equal(proxy.proxy, false);
  assert.equal(proxy.level, 10);
  assert.equal(proxy.bounds.min.x, 0);
  assert.equal(proxy.bounds.max.x, span);
  assert.equal(proxy.capacity, 1n << 30n);
  assert.equal(proxy.occupiedCount, 1n << 30n);
  assert.equal(proxy.occupancyFraction, 1);
  assert.equal(proxy.material, STONE);
  assert.ok(Object.is(proxy.state, STILL));
  builder.dispose();
});

test('AggregateBuilder collapses a uniform root filled by separate Mixels', () => {
  const store = new WorldStore();
  for (let x = 0; x < 2; x++) {
    for (let y = 0; y < 2; y++) {
      for (let z = 0; z < 2; z++) {
        store.add(new Mixel(x * 4, y * 4, z * 4, 4, 4, 4, STONE, STILL), {repack: false});
      }
    }
  }
  const builder = new AggregateBuilder(store, {root: rootCell(3)});
  builder.update();
  assert.equal(builder.root.kind, 'full');
  assert.equal(builder.root.occupiedCount, 512n);
  assert.equal(builder.root.material, STONE);
  assert.ok(Object.is(builder.root.state, STILL));
  assert.equal([...builder.allNodes()].length, 1);
  builder.dispose();
});

test('coarseMixels greedily merges compatible mixed summaries and keeps aggregate sums', () => {
  const store = new WorldStore();
  for (const [x, z] of [[0, 0], [2, 0], [0, 2], [2, 2]])
    store.add(new Mixel(x, 0, z, 1, 1, 1, STONE, STILL), {repack: false});
  const builder = new AggregateBuilder(store, {root: rootCell(2)});
  builder.update();
  const coarse = builder.coarseMixels(1);
  assert.equal(builder.lastStats.aggregatedNodes > 0, true);
  assert.equal(coarse.length, 1, 'four compatible mixed cells merge into one proxy');
  const [proxy] = coarse;
  assert.equal(proxy.kind, 'mixed');
  assert.equal(proxy.proxy, true, 'mixed proxy never asserts full occupancy');
  assert.equal(proxy.level, 1);
  assert.equal(proxy.bounds.min.x, 0);
  assert.equal(proxy.bounds.min.y, 0);
  assert.equal(proxy.bounds.min.z, 0);
  assert.equal(proxy.bounds.max.x, 4);
  assert.equal(proxy.bounds.max.y, 2);
  assert.equal(proxy.bounds.max.z, 4);
  assert.equal(proxy.w, 4);
  assert.equal(proxy.h, 2);
  assert.equal(proxy.l, 4);
  assert.equal(proxy.capacity, 32n);
  assert.equal(proxy.occupiedCount, 4n);
  assert.equal(proxy.occupancyFraction, 4 / 32);
  assertMaterialCounts(proxy.materialCounts, new Map([[STONE, 4]]), 'merged aggregate sum');
  assertMaterialCounts(proxy.cellMaterialCounts, new Map([[STONE, 1]]), 'per-cell summary');
  assert.equal(proxy.cellOccupiedCount, 1n);
  assert.equal(builder.coarseMixels(1), coarse, 'coarse result is cached');
  assert.equal(proxy.material, null);
  assert.equal(proxy.state, null);
  builder.dispose();
});

test('dirty propagation rebuilds only affected branches and skips unchanged revisions', () => {
  const store = new WorldStore();
  const far = new Mixel(6, 6, 6, 1, 1, 1, DIRT, STILL);
  store.add(new Mixel(0, 0, 0, 1, 1, 1, STONE, STILL), {repack: false});
  store.add(far, {repack: false});
  const builder = new AggregateBuilder(store, {root: rootCell(3)});
  builder.update();
  const firstRoot = builder.root;
  assert.equal(firstRoot.occupiedCount, 2n);
  assert.equal(firstRoot.children[0].occupiedCount, 1n);
  assert.equal(firstRoot.children[7].occupiedCount, 1n);
  const leftBefore = firstRoot.children[0];
  const rightBefore = firstRoot.children[7];
  const coarseBefore = builder.coarseMixels(2);

  builder.update();
  assert.equal(builder.lastStats.aggregatedNodes, 0, 'unchanged revision aggregates nothing');
  assert.equal(builder.lastStats.dirty, false);
  assert.equal(builder.root, firstRoot, 'root object stays cached');
  assert.equal(builder.coarseMixels(2), coarseBefore, 'coarse cache survives an unchanged revision');

  const added = new Mixel(0, 1, 0, 1, 1, 1, STONE, STILL);
  store.add(added);
  builder.update();
  assert.ok(builder.lastStats.aggregatedNodes > 0, 'changed branch is updated');
  assert.ok(builder.root !== firstRoot);
  assert.equal(builder.root.children[7], rightBefore, 'far branch keeps its cached node object');
  assert.ok(builder.root.children[0] !== leftBefore, 'affected branch is new');
  assert.equal(builder.root.children[0].occupiedCount, 2n);
  const leftAfter = builder.root.children[0];
  assert.equal(builder.root.occupiedCount, 3n);

  assert.equal(store.removeRegion({x: 6, y: 6, z: 6, w: 1, h: 1, l: 1}), 1n);
  builder.update();
  assert.equal(builder.root.children[0], leftAfter, 'untouched left branch stays cached');
  assert.ok(builder.root.children[7] !== rightBefore, 'removed right branch is rebuilt empty');
  assert.equal(builder.root.children[7], null);
  assert.equal(builder.root.occupiedCount, 2n);
  assert.equal(builder.coarseMixels(2).reduce((sum, proxy) => sum + proxy.occupiedCount, 0n), 2n);

  store.add(new Mixel(20, 20, 20, 1, 1, 1, WATER, STILL));
  builder.update();
  assert.equal(builder.lastStats.aggregatedNodes, 0, 'change outside root does not aggregate');
  assert.equal(builder.root.children[0], leftAfter);
  builder.dispose();
});

test('representation-only neighbor merges do not dirty aggregate caches', () => {
  const store = new WorldStore();
  const leftId = store.add(new Mixel(0, 0, 0, 1, 1, 1, STONE, STILL), {repack: false});
  store.add(new Mixel(1, 0, 0, 1, 1, 1, STONE, STILL), {repack: false});
  const builder = new AggregateBuilder(store, {root: rootCell(2)});
  builder.update();
  const rootBefore = builder.root;
  assert.equal(rootBefore.occupiedCount, 2n);
  const result = store.mergeNeighbors(leftId);
  assert.equal(result.merged, true);
  const revisionBefore = builder.builtRevision;
  assert.ok(store.revision > revisionBefore);
  builder.update();
  assert.equal(builder.lastStats.aggregatedNodes, 0);
  assert.equal(builder.lastStats.dirty, false);
  assert.equal(builder.root, rootBefore, 'occupancy is unchanged by repacking');
  builder.dispose();
});

test('leafLevel stops mixed summaries at coarse leaves with exact references', () => {
  const store = new WorldStore();
  const extent = new Mixel(1, 1, 1, 3, 3, 3, STONE, STILL);
  store.add(extent);
  const builder = new AggregateBuilder(store, {root: rootCell(2), leafLevel: 1});
  builder.update();
  assert.equal(builder.root.occupiedCount, 27n);
  const levelOne = [...builder.allNodes()].filter(node => node.level === 1);
  const leafMixed = levelOne.filter(node => node.kind === 'mixed');
  assert.ok(leafMixed.length > 0);
  assert.ok(levelOne.some(node => node.kind === 'full'), 'fully covered leaf cell stays full');
  for (const node of leafMixed) {
    assert.equal(node.kind, 'mixed');
    assert.equal(node.children, null);
    assert.ok(node.references.includes(extent));
    assert.ok(node.occupiedCount <= node.capacity);
  }
  const coarse = builder.coarseMixels(1);
  assert.ok(coarse.length >= 1);
  assert.equal(coarse.reduce((sum, proxy) => sum + proxy.occupiedCount, 0n), 27n);
  builder.dispose();
});

test('AggregateBuilder validates its root, leaf level and source', () => {
  const store = new WorldStore();
  assert.throws(() => new AggregateBuilder(null, {root: rootCell(2)}), TypeError);
  assert.throws(() => new AggregateBuilder({}, {root: rootCell(2)}), TypeError);
  assert.throws(() => new AggregateBuilder(store, {}), TypeError);
  assert.throws(() => new AggregateBuilder(store, {root: {level: -1, cx: 0, cy: 0, cz: 0}}), RangeError);
  assert.throws(() => new AggregateBuilder(store, {root: {level: 1.5, cx: 0, cy: 0, cz: 0}}), TypeError);
  assert.throws(() => new AggregateBuilder(store, {root: rootCell(2), leafLevel: 3}), RangeError);
  const builder = new AggregateBuilder(store, {root: rootCell(2)});
  assert.throws(() => builder.coarseMixels(3), RangeError);
  assert.throws(() => builder.nodeAt(-1, 0, 0, 0), RangeError);
  assert.deepEqual(builder.update().root, null);
  assert.equal(builder.lastStats.aggregatedNodes, 0);
  assert.deepEqual(builder.coarseMixels(1), []);
  builder.dispose();
});
