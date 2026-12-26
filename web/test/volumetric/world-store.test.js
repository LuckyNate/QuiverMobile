import test from 'node:test';
import assert from 'node:assert/strict';
import {WorldStore} from '../../src/engine/volumetric/world-store.js';
import {Mixel, Boxel} from '../../src/engine/volumetric/mixel.js';
import {SPATIAL} from '../../src/engine/volumetric/constants.js';

test('WorldStore adds, merges compatible neighbors, rejects overlap and preserves state', () => {
  const store = new WorldStore();
  assert.equal(store.mixelCount, 0);
  assert.equal(store.volumePL, 0n);
  assert.equal(store.revision, 0);
  assert.equal(store.bounds(), null);
  const state = {kind: 'soil'};
  const id1 = store.add(new Mixel(0, 0, 0, 1, 1, 1, 1, state));
  assert.ok(store.mixels.has(id1));
  assert.equal(store.revision, 1);
  const id2 = store.add(new Mixel(1, 0, 0, 1, 1, 1, 1, state));
  assert.equal(store.mixelCount, 1, 'compatible touching extents repack into one extent');
  assert.ok(store.mixels.has(id2));
  const merged = store.mixels.get(id2);
  assert.deepEqual([merged.x, merged.y, merged.z, merged.w, merged.h, merged.l], [0, 0, 0, 2, 1, 1]);
  assert.equal(merged.material, 1);
  assert.equal(merged.state, state);
  assert.equal(store.volumePL, 2n);
  assert.equal(store.revision, 2);

  const id3 = store.add(new Mixel(2, 0, 0, 1, 1, 1, 1, {kind: 'soil'}));
  assert.equal(store.mixelCount, 2, 'separate state objects stay separate occupants');
  assert.equal(store.volumePL, 3n);
  const before = store.revision;
  assert.throws(() => store.add(new Mixel(0, 0, 0, 1, 1, 1, 2, state)), RangeError);
  assert.equal(store.revision, before, 'rejected overlap changes nothing');
  assert.equal(store.volumePL, 3n);
  assert.equal(store.mixelCount, 2);

  const idBox = store.add(new Boxel(0, 1, 0, 1, 1, state));
  assert.ok(store.mixels.get(idBox) instanceof Boxel);
  assert.equal(store.mixelCount, 3, 'different material does not merge');
  assert.deepEqual(store.bounds(), {
    min: {x: 0, y: 0, z: 0}, max: {x: 3, y: 2, z: 1}
  });
});

test('WorldStore explicit mergeNeighbors merges only the affected neighborhood', () => {
  const store = new WorldStore();
  const a = new Mixel(0, 0, 0, 1, 1, 1, 1);
  const b = new Mixel(1, 0, 0, 1, 1, 1, 1);
  const idA = store.add(a, {repack: false});
  const idB = store.add(b, {repack: false});
  assert.equal(store.mixelCount, 2);
  const rev = store.revision;
  const merged = store.mergeNeighbors(idA);
  assert.equal(merged.merged, true);
  assert.ok(store.mixels.has(merged.id));
  assert.equal(store.mixels.has(idA), false);
  assert.equal(store.mixels.has(idB), false);
  assert.equal(store.mixelCount, 1);
  assert.equal(store.volumePL, 2n);
  assert.equal(store.revision, rev + 1);
  const union = store.mixels.get(merged.id);
  assert.deepEqual([union.x, union.w], [0, 2]);
  const again = store.mergeNeighbors(merged.id);
  assert.equal(again.merged, false);
  assert.equal(again.id, merged.id);
  assert.equal(store.revision, rev + 1, 'no-op merge does not bump the revision');
});

test('WorldStore cut and removeRegion are exact and keep far unchanged extents', () => {
  const store = new WorldStore();
  const state = {kind: 'rock'};
  const big = new Mixel(-1, 2, 3, 4, 2, 2, 5, state);
  const bigId = store.add(big);
  const sentinel = new Mixel(100, 100, 100, 1, 1, 1, 5, state);
  const sentinelId = store.add(sentinel);
  assert.equal(store.mixelCount, 2);
  const rev = store.revision;

  const prism = {x: 0, y: 2, z: 3, w: 1, h: 1, l: 1};
  const partIds = store.cut(bigId, prism);
  assert.equal(store.revision, rev + 1);
  assert.ok(partIds.length > 0);
  for (const id of partIds) assert.ok(store.mixels.has(id));
  assert.equal(store.mixelAt(0, 2, 3), null);
  assert.equal(store.occupiedAt(-1, 2, 3), true);
  assert.equal(store.volumePL, big.volumePL, 'cut removes one Planck, the far sentinel adds one');
  assert.equal(store.mixels.get(sentinelId), sentinel, 'far unchanged extent keeps its record and id');
  assert.equal(store.revision, rev + 1);

  const noCut = store.cut(partIds[0], {x: 999, y: 999, z: 999, w: 1, h: 1, l: 1});
  assert.deepEqual(noCut, []);
  assert.equal(store.revision, rev + 1, 'cut with no overlap changes nothing');

  const beforeRemove = store.volumePL;
  const removed = store.removeRegion({x: -1, y: 2, z: 3, w: 4, h: 2, l: 2});
  assert.equal(store.volumePL, beforeRemove - removed);
  assert.equal(store.volumePL, 1n, 'only the far sentinel remains');
  assert.equal(store.mixelAt(-1, 3, 4), null);
  assert.equal(store.mixels.get(sentinelId), sentinel);
  assert.equal(store.removeRegion({x: 50, y: 50, z: 50, w: 1, h: 1, l: 1}), 0n);

  const removedRecord = store.remove(sentinelId);
  assert.equal(removedRecord, sentinel);
  assert.equal(store.mixelCount, 0);
  assert.equal(store.volumePL, 0n);
  assert.throws(() => store.remove(sentinelId), RangeError);
  assert.throws(() => store.cut(12345, prism), RangeError);
  assert.throws(() => store.add({x: 0, y: 0, z: 0}), TypeError);
  assert.throws(() => store.removeRegion({x: 0, y: 0, z: 0, w: 0, h: 1, l: 1}), RangeError);
});

test('SpatialIndex classifies empty, full and mixed nodes and invalidates cached state', () => {
  const store = new WorldStore();
  assert.equal(store.nodeState(0, 0, 0, 0).kind, 'empty');
  assert.equal(store.nodeState(2, 0, 0, 0).kind, 'empty');
  const cube = new Mixel(-4, -4, -4, 4, 4, 4, 1, {tag: 'cube'});
  store.add(cube);
  const full = store.nodeState(2, -1, -1, -1);
  assert.equal(full.kind, 'full');
  assert.equal(full.mixel, cube);
  assert.equal(store.nodeStateAt(2, -4, -4, -4).kind, 'full');
  assert.equal(store.nodeState(1, -1, -1, -1).kind, 'full', 'smaller node fully inside cube');
  assert.equal(store.nodeState(2, 0, 0, 0).kind, 'empty');
  assert.equal(store.nodeState(3, -1, -1, -1).kind, 'mixed', 'larger node partially covered');
  assert.equal(store.nodeStateAt(0, -4, -4, -4).kind, 'full');

  const before = store.volumePL;
  const removed = store.removeRegion({x: -4, y: -4, z: -4, w: 1, h: 1, l: 1});
  assert.equal(removed, 1n);
  assert.equal(store.volumePL, before - 1n);
  assert.equal(store.nodeStateAt(0, -4, -4, -4).kind, 'empty', 'cache is invalidated on change');
  assert.equal(store.nodeStateAt(0, -3, -4, -4).kind, 'full');
  assert.equal(store.nodeState(2, -1, -1, -1).kind, 'mixed');

  for (const id of [...store.mixels.keys()]) store.remove(id);
  assert.equal(store.nodeState(2, -1, -1, -1).kind, 'empty');
  assert.equal(store.occupiedAt(-3, -4, -4), false);

  const partial = new WorldStore();
  partial.add(new Mixel(1, 1, 1, 1, 1, 1, 1));
  assert.equal(partial.nodeStateAt(2, 0, 0, 0).kind, 'mixed');
  assert.equal(partial.nodeStateAt(0, 1, 1, 1).kind, 'full');
  assert.equal(partial.nodeStateAt(0, 2, 1, 1).kind, 'empty');
  assert.ok(Object.isFrozen(full) && Object.isFrozen(partial.nodeStateAt(0, 1, 1, 1)));
});

test('large uniform worlds stay one extent without allocating atomic arrays', () => {
  const store = new WorldStore();
  const edge = SPATIAL.SPAN_PLANCKS;
  const span = new Mixel(0, 0, 0, edge, edge, edge, 1, {tag: 'uniform'});
  store.add(span);
  assert.equal(store.mixelCount, 1);
  assert.equal(store.index.extentCount, 1);
  assert.equal(store.index.bucketCount, 1);
  assert.equal(store.volumePL, BigInt(SPATIAL.SPAN_PLANCK_CAPACITY));
  assert.equal(store.volumePL, BigInt(edge) ** 3n);
  assert.equal(store.nodeStateAt(SPATIAL.SPAN_BITS, 0, 0, 0).kind, 'full');
  assert.equal(store.occupiedAt(edge - 1, edge - 1, edge - 1), true);
  assert.equal(store.occupiedAt(edge, 0, 0), false);

  const removed = store.removeRegion({x: 0, y: 0, z: 0, w: 1, h: 1, l: 1});
  assert.equal(removed, 1n);
  assert.equal(store.volumePL, BigInt(SPATIAL.SPAN_PLANCK_CAPACITY) - 1n);
  assert.ok(store.mixelCount <= 3, 'a corner removal splits only into a few slabs');
  assert.equal(store.occupiedAt(0, 0, 0), false);
  assert.equal(store.occupiedAt(edge - 1, edge - 1, edge - 1), true);

  const giantStore = new WorldStore();
  const giga = SPATIAL.GIGAPLANCK_PLANCKS;
  const giant = new Mixel(0, 0, 0, giga, giga, giga, 2, {tag: 'giant'});
  giantStore.add(giant);
  assert.equal(giantStore.mixelCount, 1);
  assert.equal(giantStore.index.bucketCount, 1);
  assert.equal(giantStore.volumePL, SPATIAL.GIGAPLANCK_PLANCK_CAPACITY);
  assert.equal(giantStore.nodeState(SPATIAL.GIGAPLANCK_BITS, 0, 0, 0).kind, 'full');
  assert.equal(giantStore.occupiedAt(giga - 1, giga - 1, giga - 1), true);
  assert.equal(giantStore.occupiedAt(giga, 0, 0), false);
});

test('randomized add, remove, cut, merge and removal match a dense reference volume', () => {
  const N = 5;
  const OCCUPANTS = [
    null,
    {material: 1, state: null},
    {material: 2, state: {kind: 'stone'}},
    {material: 3, state: {kind: 'moving', owner: 'body'}}
  ];
  const at = (x, y, z) => x + N * (z + N * y);
  const store = new WorldStore();
  const ref = new Int8Array(N * N * N);
  let state = 13;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state;
  };
  const rand = n => next() % n;
  const randomBox = () => {
    const x = rand(N), y = rand(N), z = rand(N);
    return {
      x, y, z,
      w: 1 + rand(Math.min(3, N - x)),
      h: 1 + rand(Math.min(3, N - y)),
      l: 1 + rand(Math.min(3, N - z))
    };
  };
  const occupantIndex = (mixel) => {
    for (let k = 1; k < OCCUPANTS.length; k++) {
      const o = OCCUPANTS[k];
      if (mixel.material === o.material && Object.is(mixel.state, o.state)) return k;
    }
    return 0;
  };
  const refCount = () => {
    let count = 0;
    for (const v of ref) if (v) count++;
    return BigInt(count);
  };
  const verify = () => {
    assert.equal(store.volumePL, refCount(), 'store volume matches reference');
    let sum = 0n;
    const entries = [...store.mixels.entries()];
    for (const [, mixel] of entries) {
      assert.ok(mixel instanceof Mixel && Object.isFrozen(mixel));
      sum += mixel.volumePL;
      assert.ok(occupantIndex(mixel) > 0);
    }
    assert.equal(sum, store.volumePL);
    for (let i = 0; i < entries.length; i++)
      for (let j = i + 1; j < entries.length; j++)
        assert.equal(entries[i][1].intersects(entries[j][1]), false,
          'stored Mixels never overlap');
    for (let y = 0; y < N; y++) for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) {
      const expected = ref[at(x, y, z)];
      const found = store.mixelAt(x, y, z);
      if (!expected) {
        assert.equal(found, null);
        assert.equal(store.occupiedAt(x, y, z), false);
        assert.equal(store.nodeStateAt(0, x, y, z).kind, 'empty');
      } else {
        const occ = OCCUPANTS[expected];
        assert.ok(found);
        assert.equal(found.material, occ.material);
        assert.ok(Object.is(found.state, occ.state));
        assert.equal(store.occupiedAt(x, y, z), true);
        const leaf = store.nodeStateAt(0, x, y, z);
        assert.equal(leaf.kind, 'full');
        assert.equal(leaf.mixel.material, occ.material);
        assert.ok(Object.is(leaf.mixel.state, occ.state));
      }
    }
    assert.equal(store.mixelAt(-1, 0, 0), null);
    assert.equal(store.mixelAt(N, 0, 0), null);
    assert.equal(store.mixelAt(0, -1, 0), null);
    assert.equal(store.mixelAt(0, 0, N), null);
  };

  // Seed two disjoint regions so cut/remove operations have live extents.
  store.add(new Mixel(0, 0, 0, 2, 2, 2, OCCUPANTS[1].material, OCCUPANTS[1].state));
  store.add(new Mixel(3, 0, 0, 1, 2, 2, OCCUPANTS[2].material, OCCUPANTS[2].state));
  for (let y = 0; y < 2; y++) for (let z = 0; z < 2; z++) for (let x = 0; x < 2; x++) ref[at(x, y, z)] = 1;
  for (let y = 0; y < 2; y++) for (let z = 0; z < 2; z++) ref[at(3, y, z)] = 2;
  verify();

  let accepted = 0, rejected = 0, regionOps = 0, cutOps = 0, removeOps = 0, mergeCalls = 0;
  for (let step = 0; step < 120; step++) {
    const op = step % 6;
    if (op === 0 || op === 1) {
      const box = randomBox();
      let overlap = false;
      for (let y = box.y; y < box.y + box.h; y++)
        for (let z = box.z; z < box.z + box.l; z++)
          for (let x = box.x; x < box.x + box.w; x++)
            if (ref[at(x, y, z)]) overlap = true;
      const pick = 1 + rand(OCCUPANTS.length - 1);
      const occ = OCCUPANTS[pick];
      const mixel = new Mixel(box.x, box.y, box.z, box.w, box.h, box.l, occ.material, occ.state);
      const rev = store.revision;
      const count = store.mixelCount;
      if (overlap) {
        assert.throws(() => store.add(mixel), RangeError);
        assert.equal(store.revision, rev);
        assert.equal(store.mixelCount, count);
        rejected++;
      } else {
        store.add(mixel);
        assert.equal(store.revision, rev + 1);
        for (let y = box.y; y < box.y + box.h; y++)
          for (let z = box.z; z < box.z + box.l; z++)
            for (let x = box.x; x < box.x + box.w; x++) ref[at(x, y, z)] = pick;
        accepted++;
      }
    } else if (op === 2) {
      const box = randomBox();
      let expected = 0;
      for (let y = box.y; y < box.y + box.h; y++)
        for (let z = box.z; z < box.z + box.l; z++)
          for (let x = box.x; x < box.x + box.w; x++)
            if (ref[at(x, y, z)]) expected++;
      const rev = store.revision;
      const removed = store.removeRegion(box);
      assert.equal(removed, BigInt(expected));
      if (expected) {
        assert.equal(store.revision, rev + 1);
        for (let y = box.y; y < box.y + box.h; y++)
          for (let z = box.z; z < box.z + box.l; z++)
            for (let x = box.x; x < box.x + box.w; x++) ref[at(x, y, z)] = 0;
        regionOps++;
      } else {
        assert.equal(store.revision, rev);
      }
    } else if (op === 3) {
      const ids = [...store.mixels.keys()];
      if (ids.length) {
        const id = ids[rand(ids.length)];
        const mixel = store.mixels.get(id);
        const occIndex = occupantIndex(mixel);
        const box = randomBox();
        const x0 = Math.max(mixel.x, box.x), x1 = Math.min(mixel.maxX, box.x + box.w);
        const y0 = Math.max(mixel.y, box.y), y1 = Math.min(mixel.maxY, box.y + box.h);
        const z0 = Math.max(mixel.z, box.z), z1 = Math.min(mixel.maxZ, box.z + box.l);
        let expected = 0;
        for (let y = y0; y < y1; y++) for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++) {
          assert.equal(ref[at(x, y, z)], occIndex, 'reference agrees with the extent interior');
          expected++;
        }
        const rev = store.revision;
        const partIds = store.cut(id, box);
        if (expected) {
          assert.equal(store.revision, rev + 1);
          assert.ok(partIds.every(pid => store.mixels.has(pid)));
          for (let y = y0; y < y1; y++) for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++)
            ref[at(x, y, z)] = 0;
          cutOps++;
        } else {
          assert.deepEqual(partIds, []);
          assert.equal(store.revision, rev);
        }
      }
    } else if (op === 4) {
      const ids = [...store.mixels.keys()];
      if (ids.length) {
        const id = ids[rand(ids.length)];
        const width = store.volumePL;
        const count = store.mixelCount;
        const rev = store.revision;
        const result = store.mergeNeighbors(id);
        assert.ok(store.mixels.has(result.id));
        assert.equal(store.volumePL, width);
        if (result.merged) {
          assert.equal(store.revision, rev + 1);
          assert.ok(store.mixelCount < count);
        } else {
          assert.equal(store.revision, rev);
        }
        mergeCalls++;
      }
    } else {
      const ids = [...store.mixels.keys()];
      if (ids.length) {
        const id = ids[rand(ids.length)];
        const mixel = store.mixels.get(id);
        const occIndex = occupantIndex(mixel);
        for (let y = mixel.y; y < mixel.maxY; y++)
          for (let z = mixel.z; z < mixel.maxZ; z++)
            for (let x = mixel.x; x < mixel.maxX; x++)
              assert.equal(ref[at(x, y, z)], occIndex);
        for (let y = mixel.y; y < mixel.maxY; y++)
          for (let z = mixel.z; z < mixel.maxZ; z++)
            for (let x = mixel.x; x < mixel.maxX; x++) ref[at(x, y, z)] = 0;
        const volumeBefore = store.volumePL;
        const rev = store.revision;
        const removed = store.remove(id);
        assert.equal(removed, mixel);
        assert.equal(store.volumePL, volumeBefore - mixel.volumePL);
        assert.equal(store.revision, rev + 1);
        removeOps++;
      }
    }
    verify();
  }
  assert.ok(accepted > 0, 'random add succeeded');
  assert.ok(rejected > 0, 'random add rejected overlap');
  assert.ok(regionOps > 0, 'random region removal happened');
  assert.ok(cutOps > 0, 'random cut happened');
  assert.ok(removeOps > 0, 'random extent removal happened');
  assert.ok(mergeCalls > 0, 'random merge check happened');
});
