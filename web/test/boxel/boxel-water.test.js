import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLANCK_METRES, WATER_COLOR, WATER_CELL_BOXELS, WATER_RENDER_BOXES, STONE_COLOR
} from '../../src/engine/boxel/boxel-spec.js';
import {createTerrainField} from '../../src/engine/boxel/terrain-field.js';
import {BoxelWorld} from '../../src/engine/boxel/boxel-world.js';
import {
  BoxelWater, boxUnits, boxesIntersect, boxContains, cutBoxes, canMerge
} from '../../src/engine/boxel/boxel-water.js';
import {boxelFragmentSource} from '../../src/game/boxel-renderer.js';
import {DEMO_POND} from '../../src/game/boxel-sandbox.js';

/** Flat 1 m high test terrain: solid up to boxel 99, air from y = 100. */
const flatCurve = {
  slopeBound: 0,
  heightMetres: () => 1,
  glsl: () => 'float terrainHeight(vec2 p) { return 1.0; }'
};
const flatWorld = () => new BoxelWorld({field: createTerrainField(PLANCK_METRES, flatCurve)});

test('water constants and geometry helpers: units, overlap, merge and exact prism cut', () => {
  assert.equal(WATER_COLOR, 0x2a8fb0);
  assert.equal(WATER_CELL_BOXELS, 100);
  assert.equal(WATER_RENDER_BOXES, 64);
  assert.equal(boxUnits({x: 1, y: 2, z: 3, w: 2, h: 3, l: 4}), 24);
  const box = {x: 0, y: 0, z: 0, w: 5, h: 4, l: 3};
  assert.equal(boxesIntersect(box, {x: 5, y: 0, z: 0, w: 1, h: 4, l: 3}), false, 'touching faces do not intersect');
  assert.equal(boxesIntersect(box, {x: 4, y: 3, z: 2, w: 2, h: 2, l: 2}), true);
  assert.equal(boxesIntersect(box, {x: -2, y: -2, z: -2, w: 2, h: 2, l: 2}), false);
  assert.equal(boxContains(box, 0, 0, 0), true);
  assert.equal(boxContains(box, 5, 0, 0), false);

  // canMerge only for a shared face with equal ranges on the other two axes.
  assert.deepEqual(canMerge({x: 0, y: 0, z: 0, w: 2, h: 3, l: 4}, {x: 2, y: 0, z: 0, w: 3, h: 3, l: 4}),
    {x: 0, y: 0, z: 0, w: 5, h: 3, l: 4});
  assert.deepEqual(canMerge({x: 0, y: 0, z: 0, w: 2, h: 3, l: 4}, {x: 0, y: 3, z: 0, w: 2, h: 2, l: 4}),
    {x: 0, y: 0, z: 0, w: 2, h: 5, l: 4});
  assert.deepEqual(canMerge({x: 0, y: 0, z: 0, w: 2, h: 3, l: 4}, {x: 0, y: 0, z: 4, w: 2, h: 3, l: 2}),
    {x: 0, y: 0, z: 0, w: 2, h: 3, l: 6});
  assert.equal(canMerge({x: 0, y: 0, z: 0, w: 2, h: 3, l: 4}, {x: 2, y: 0, z: 0, w: 3, h: 3, l: 3}), null,
    'offset faces do not merge');
  assert.equal(canMerge({x: 0, y: 0, z: 0, w: 2, h: 3, l: 4}, {x: 1, y: 0, z: 0, w: 2, h: 3, l: 4}), null,
    'overlapping boxes do not merge');

  // cutBoxes: exact union of up to six disjoint remainders, checked on unit cells.
  const prisms = [
    {x: 1, y: 1, z: 1, w: 2, h: 2, l: 1},       // interior
    {x: -2, y: -2, z: -2, w: 3, h: 3, l: 3},    // corner overhang
    {x: 4, y: 0, z: 0, w: 5, h: 4, l: 3},       // covers the +X face
    {x: 0, y: 0, z: 0, w: 5, h: 4, l: 3},       // whole box
    {x: 6, y: 0, z: 0, w: 2, h: 2, l: 2}        // no overlap
  ];
  for (const prism of prisms) {
    const parts = cutBoxes(box, prism);
    assert.ok(parts.length <= 6, 'at most six remainders');
    const seen = new Set();
    for (const p of parts) {
      assert.ok(p.w > 0 && p.h > 0 && p.l > 0);
      assert.equal(boxesIntersect(p, prism), false, 'no remainder touches the prism');
      assert.ok(p.x >= box.x && p.y >= box.y && p.z >= box.z, 'remainder inside the box');
      assert.ok(p.x + p.w <= box.x + box.w && p.y + p.h <= box.y + box.h && p.z + p.l <= box.z + box.l);
      for (let z = p.z; z < p.z + p.l; z++) for (let y = p.y; y < p.y + p.h; y++) for (let x = p.x; x < p.x + p.w; x++) {
        const k = x + ',' + y + ',' + z;
        assert.equal(seen.has(k), false, 'remainders are disjoint');
        seen.add(k);
      }
    }
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++)
      assert.equal(boxesIntersect(parts[i], parts[j]), false);
    let expected = 0;
    for (let z = box.z; z < box.z + box.l; z++) for (let y = box.y; y < box.y + box.h; y++) for (let x = box.x; x < box.x + box.w; x++) {
      const inPrism = x >= prism.x && x < prism.x + prism.w &&
        y >= prism.y && y < prism.y + prism.h && z >= prism.z && z < prism.z + prism.l;
      if (inPrism) continue;
      expected++;
      assert.ok(seen.has(x + ',' + y + ',' + z), 'every kept unit cell is covered');
    }
    assert.equal(seen.size, expected, 'union equals box minus prism');
    assert.equal(parts.reduce((n, p) => n + p.w * p.h * p.l, 0), expected);
  }
});

test('BoxelWater stores, indexes, queries and rejects overlapping water or solids', () => {
  const world = flatWorld();
  const water = new BoxelWater({world, cellBoxels: 4});
  assert.equal(water.count, 0);
  assert.equal(water.units, 0);
  assert.equal(water.revision, 0);
  assert.throws(() => new BoxelWater({}), TypeError);
  assert.throws(() => new BoxelWater({world, cellBoxels: 0}), RangeError);

  // Spans several coarse cells (4 boxels each) and negative coordinates.
  const id = water.addBox({x: -2, y: 100, z: -3, w: 9, h: 3, l: 5});
  assert.equal(id, 1);
  assert.equal(water.count, 1);
  assert.equal(water.units, 9 * 3 * 5);
  assert.equal(water.revision, 1);
  for (const [wx, wy, wz, want] of [
    [-2, 100, -3, true], [6, 102, 1, true], [6, 102, 2, false], [-3, 100, -3, false],
    [0, 103, 0, false], [0, 99, 0, false], [0, 100, 1, true], [0, 100, 2, false], [-1, 101, -2, true],
    [0.5, 100, 0, false]
  ]) assert.equal(water.waterAt(wx, wy, wz), want, `waterAt(${wx},${wy},${wz})`);
  assert.equal(Object.isFrozen(water.boxes.get(id)), true, 'stored boxes are frozen records');

  // A water box overlapping water is rejected and changes nothing.
  assert.throws(() => water.addBox({x: 6, y: 102, z: 1, w: 1, h: 1, l: 1}), /overlaps water/);
  assert.equal(water.count, 1);
  assert.equal(water.units, 135);
  assert.equal(water.revision, 1);

  // A box in solid terrain is rejected; a placed solid edit above ground is solid too.
  assert.throws(() => water.addBox({x: 0, y: 99, z: 0, w: 1, h: 1, l: 1}), /overlaps solid/);
  world.setVoxel(3, 104, 2, STONE_COLOR);
  assert.throws(() => water.addBox({x: 2, y: 103, z: 1, w: 3, h: 3, l: 3}), /overlaps solid/);
  assert.equal(water.count, 1);
  assert.equal(water.units, 135);
  assert.equal(water.revision, 1);

  // Degenerate geometry is rejected.
  assert.throws(() => water.addBox({x: 0, y: 100, z: 0, w: 0, h: 1, l: 1}), RangeError);
  assert.throws(() => water.addBox({x: 0.5, y: 100, z: 0, w: 1, h: 1, l: 1}), TypeError);
  assert.throws(() => water.addBox(null), TypeError);
});

test('BoxelWater cuts a prism locally and merges compatible neighbors', () => {
  const world = flatWorld();
  const water = new BoxelWater({world, cellBoxels: 4});
  const id = water.addBox({x: 0, y: 100, z: 0, w: 6, h: 3, l: 2});   // 36 units
  const parts = water.cutBox(id, {x: 1, y: 100, z: 0, w: 2, h: 2, l: 1});
  assert.equal(parts.length, 4);
  assert.equal(water.units, 36 - 2 * 2 * 1);
  assert.equal(water.count, 4);
  assert.equal(water.boxes.has(id), false);
  assert.equal(water.waterAt(1, 100, 0), false);
  assert.equal(water.waterAt(2, 101, 0), false);
  assert.equal(water.waterAt(1, 102, 0), true, 'top remainder');
  assert.equal(water.waterAt(1, 100, 1), true, 'back remainder');
  assert.equal(water.waterAt(0, 100, 0), true, 'left remainder');
  assert.equal(water.waterAt(5, 102, 1), true, 'right remainder');

  const before = water.revision;
  assert.deepEqual(water.cutBox(parts[0], {x: 100, y: 100, z: 100, w: 1, h: 1, l: 1}), []);
  assert.equal(water.revision, before, 'a cut with no overlap changes nothing');
  assert.throws(() => water.cutBox(9999, {x: 0, y: 100, z: 0, w: 1, h: 1, l: 1}), RangeError);

  // Cutting the whole box removes it.
  const id2 = water.addBox({x: -8, y: 100, z: -8, w: 2, h: 2, l: 2});
  assert.deepEqual(water.cutBox(id2, {x: -8, y: 100, z: -8, w: 2, h: 2, l: 2}), []);
  assert.equal(water.waterAt(-8, 100, -8), false);
  assert.equal(water.boxes.has(id2), false);

  // Merge two boxes that form one rectangle.
  const a = water.addBox({x: 10, y: 100, z: 0, w: 3, h: 2, l: 2});
  const b = water.addBox({x: 13, y: 100, z: 0, w: 2, h: 2, l: 2});
  const units = water.units;
  const merged = water.mergeNeighbors(a);
  assert.notEqual(merged, a);
  assert.equal(water.boxes.has(a), false);
  assert.equal(water.boxes.has(b), false);
  assert.equal(water.units, units, 'a merge keeps the exact count');
  assert.equal(water.waterAt(14, 101, 1), true);
  assert.equal(water.waterAt(10, 100, 0), true);
  const box = water.boxes.get(merged);
  assert.deepEqual([box.x, box.y, box.z, box.w, box.h, box.l], [10, 100, 0, 5, 2, 2]);

  // A neighbor with a different cross-section does not merge and does not bump its own revision.
  water.addBox({x: 15, y: 100, z: 0, w: 2, h: 1, l: 2});
  const was = water.revision;
  assert.equal(water.mergeNeighbors(merged), merged);
  assert.equal(water.revision, was, 'no merge, no revision');

  // Vertical and Z merges chain into one box.
  const c = water.addBox({x: 20, y: 100, z: 0, w: 2, h: 2, l: 2});
  const d = water.addBox({x: 20, y: 102, z: 0, w: 2, h: 1, l: 2});
  const e = water.addBox({x: 20, y: 100, z: 2, w: 2, h: 3, l: 2});
  const chained = water.mergeNeighbors(c);
  assert.notEqual(chained, c);
  assert.equal(water.boxes.has(d), false);
  assert.equal(water.boxes.has(e), false);
  const chainBox = water.boxes.get(chained);
  assert.deepEqual([chainBox.x, chainBox.y, chainBox.z, chainBox.w, chainBox.h, chainBox.l], [20, 100, 0, 2, 3, 4]);
});

test('random legal local transfers keep the exact count and never overlap', () => {
  const world = flatWorld();
  const water = new BoxelWater({world, cellBoxels: 6});
  const X0 = -9, Y0 = 100, Z0 = -9, NX = 18, NY = 6, NZ = 18;
  const START = 8 * 4 * 8;
  const mirror = new Uint8Array(NX * NY * NZ);
  const idx = (x, y, z) => (x - X0) + NX * ((z - Z0) + NZ * (y - Y0));
  let seed = 1234567;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const mark = (x, y, z, w, h, l, value) => {
    for (let dy = 0; dy < h; dy++) for (let dz = 0; dz < l; dz++) for (let dx = 0; dx < w; dx++) {
      const i = idx(x + dx, y + dy, z + dz);
      assert.equal(mirror[i], 1 - value, 'mirror slot has the expected state');
      mirror[i] = value;
    }
  };
  water.addBox({x: X0, y: Y0, z: Z0, w: 8, h: 4, l: 8});
  mark(X0, Y0, Z0, 8, 4, 8, 1);
  assert.equal(water.units, START);

  for (let step = 0; step < 250; step++) {
    const ids = [...water.boxes.keys()];
    const id = ids[ri(0, ids.length - 1)];
    const box = water.boxes.get(id);
    const px = ri(box.x, box.x + box.w - 1), py = ri(box.y, box.y + box.h - 1), pz = ri(box.z, box.z + box.l - 1);
    const pw = ri(1, Math.min(3, box.x + box.w - px));
    const ph = ri(1, Math.min(3, box.y + box.h - py));
    const pl = ri(1, Math.min(3, box.z + box.l - pz));
    const prism = {x: px, y: py, z: pz, w: pw, h: ph, l: pl};
    water.cutBox(id, prism);
    mark(px, py, pz, pw, ph, pl, 0);
    assert.equal(water.units, START - pw * ph * pl, 'cut removes exactly the prism volume');

    // Put the same box shape back into a free slot of the tank (a local transfer).
    let placed = false;
    for (let tries = 0; tries < 120 && !placed; tries++) {
      const x = X0 + ri(0, NX - pw), y = Y0 + ri(0, NY - ph), z = Z0 + ri(0, NZ - pl);
      let free = true;
      scan: for (let dy = 0; dy < ph; dy++) for (let dz = 0; dz < pl; dz++) for (let dx = 0; dx < pw; dx++) {
        if (mirror[idx(x + dx, y + dy, z + dz)]) {
          free = false;
          break scan;
        }
      }
      if (!free) continue;
      water.addBox({x, y, z, w: pw, h: ph, l: pl});
      mark(x, y, z, pw, ph, pl, 1);
      placed = true;
    }
    if (!placed) {
      water.addBox(prism);
      mark(px, py, pz, pw, ph, pl, 1);
    }
    assert.equal(water.units, START, 'a paired cut and insert keeps the exact count');
    if (rnd() < 0.5) {
      const all = [...water.boxes.keys()];
      water.mergeNeighbors(all[ri(0, all.length - 1)]);
      assert.equal(water.units, START, 'a merge keeps the exact count');
    }
    assert.equal(water.count, water.boxes.size);
  }

  // The store and the unit-cell mirror agree everywhere in the tank.
  let covered = 0;
  for (let y = Y0; y < Y0 + NY; y++) for (let z = Z0; z < Z0 + NZ; z++) for (let x = X0; x < X0 + NX; x++) {
    const want = mirror[idx(x, y, z)] === 1;
    assert.equal(water.waterAt(x, y, z), want, `waterAt(${x},${y},${z}) matches the mirror`);
    if (want) covered++;
  }
  assert.equal(covered, START);
  assert.equal(water.units, START);

  // Every box is inside the tank and no two boxes overlap.
  const boxes = [...water.boxes.values()];
  for (const b of boxes) {
    assert.ok(b.x >= X0 && b.y >= Y0 && b.z >= Z0);
    assert.ok(b.x + b.w <= X0 + NX && b.y + b.h <= Y0 + NY && b.z + b.l <= Z0 + NZ);
  }
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++)
    assert.equal(boxesIntersect(boxes[i], boxes[j]), false, 'committed boxes never overlap');
});

test('BoxelWater render snapshot is frozen, nearest-first, capped and range-culled', () => {
  const world = flatWorld();
  const water = new BoxelWater({world, cellBoxels: 100});
  // Add far to near: the snapshot must sort by distance, not by id.
  const far = water.addBox({x: 60, y: 100, z: 0, w: 10, h: 10, l: 10});    // 0.60..0.70 m
  const near = water.addBox({x: 10, y: 100, z: 0, w: 10, h: 10, l: 10});   // 0.10..0.20 m
  const middle = water.addBox({x: 30, y: 100, z: 0, w: 10, h: 10, l: 10}); // 0.30..0.40 m
  const pose = {x: 0.05, y: 1.2, z: 0.05};

  const snap = water.renderSnapshot(pose);
  assert.equal(snap.revision, 3);
  assert.equal(snap.count, 3);
  assert.equal(Object.isFrozen(snap), true);
  assert.equal(Object.isFrozen(snap.boxes), true);
  for (const b of snap.boxes) assert.equal(Object.isFrozen(b), true);
  assert.deepEqual(snap.boxes.map(b => b.x), [10, 30, 60], 'nearest first');
  assert.deepEqual(Object.keys(snap.boxes[0]).sort(), ['h', 'l', 'sea', 'w', 'x', 'y', 'z']);
  assert.ok(snap.boxes.every(b => b.id === undefined), 'snapshot boxes carry geometry only');
  assert.ok(snap.boxes.every(b => b.sea === false), 'dynamic boxes are not sea boxes');
  assert.equal(snap.underwater, false, 'camera above the water is not underwater');

  assert.deepEqual(water.renderSnapshot(pose, {limit: 2}).boxes.map(b => b.x), [10, 30], 'limit caps the list');
  assert.deepEqual(water.renderSnapshot(pose, {range: 0.3}).boxes.map(b => b.x), [10, 30], 'range culls far boxes');
  assert.deepEqual(water.renderSnapshot(pose, {range: 0.15}).boxes.map(b => b.x), [10]);
  assert.equal(water.renderSnapshot(pose, {limit: 0}).count, 0);
  assert.equal(water.renderSnapshot(pose, {range: 0}).count, 0);

  // A camera inside a box is at distance zero; that box sorts first (the shader skips it).
  assert.deepEqual(water.renderSnapshot({x: 0.15, y: 1.05, z: 0.05}, {limit: 1}).boxes.map(b => b.x), [10]);

  assert.throws(() => water.renderSnapshot(null), TypeError);
  assert.throws(() => water.renderSnapshot({x: NaN, y: 1, z: 0}), TypeError);
  assert.throws(() => water.renderSnapshot(pose, {range: -1}), RangeError);
  assert.throws(() => water.renderSnapshot(pose, {limit: 1.5}), RangeError);

  // The snapshot carries the current revision and follows geometry changes.
  water.cutBox(far, {x: 60, y: 100, z: 0, w: 5, h: 10, l: 10});
  const after = water.renderSnapshot(pose);
  assert.equal(after.revision, water.revision);
  assert.equal(after.count, 3, 'the cut leaves one far remainder plus the near and middle boxes');
  assert.deepEqual(after.boxes.map(b => b.x), [10, 30, 65]);
  assert.equal(water.waterAt(60, 100, 0), false);
  assert.ok(near !== middle && middle !== far && near !== far);
});

test('the boxel renderer fragment source carries the water block from the snapshot contract', () => {
  const world = flatWorld();
  const src = boxelFragmentSource(world.field);
  assert.ok(src.includes(`const int WATER_BOXES = ${WATER_RENDER_BOXES};`));
  assert.ok(src.includes(`const int WATER_COLOR = ${WATER_COLOR};`));
  assert.ok(src.includes('uniform int uWaterCount;'));
  assert.ok(src.includes('uniform int uUnderwater;'));
  assert.ok(src.includes('uniform vec4 uWaterMin[WATER_BOXES];'));
  assert.ok(src.includes('uniform vec4 uWaterMax[WATER_BOXES];'));
  assert.ok(src.includes('bool waterHit(vec3 ro, vec3 rd, float tLimit, out float tHit, out vec3 nHit, out bool seaBox, out float topY)'));
  assert.ok(src.includes('uWaterCount > 0 && waterHit(ro, rd, tW, tBox, nW, wSea, wTop)'));
  assert.ok(src.includes('if (wSea) {'));
  assert.ok(src.includes('if (uUnderwater == 1) c *= vec3(0.30, 0.62, 0.78);'));
  assert.ok(!src.includes('seaHit'), 'no analytic sea in the shader');
  assert.ok(src.includes('Hit hit = marchBase(ro, rd, 0.0);'), 'terrain march stays in the shader');
  assert.ok(src.includes('c = mix(wc, HAZE, smoothstep(BLUR, HAZE_END, tBox));'));
  assert.ok(src.includes('cellCol *= 0.92 + 0.16 * hashCell(hit.cell, hit.level);'), 'per-cell grain at every distance');
  assert.ok(!src.includes('farCol'), 'terrain never blends to a smooth far color');
  assert.ok(src.includes('h = (h ^ uint(p.x)) * 0x85ebca6bu;'), 'grain uses the integer hash');
  assert.ok(!src.includes('43758'), 'grain hash never calls sin() on large coordinates');
});

test('the static demo pond is a valid water box on the default world', () => {
  const world = new BoxelWorld();
  const water = new BoxelWater({world});
  const id = water.addBox(DEMO_POND);
  assert.equal(id, 1);
  assert.equal(water.count, 1);
  assert.equal(water.units, DEMO_POND.w * DEMO_POND.h * DEMO_POND.l);
  assert.ok(water.units > 1000, 'a visible pond, not a single boxel');
  for (let wz = DEMO_POND.z; wz < DEMO_POND.z + DEMO_POND.l; wz++) {
    for (let wx = DEMO_POND.x; wx < DEMO_POND.x + DEMO_POND.w; wx++) {
      assert.ok(world.columnTop(wx, wz) < DEMO_POND.y, 'terrain top is below the pond bottom');
    }
  }
  assert.equal(water.waterAt(DEMO_POND.x, DEMO_POND.y, DEMO_POND.z), true);
  assert.equal(water.waterAt(DEMO_POND.x + DEMO_POND.w - 1, DEMO_POND.y + DEMO_POND.h - 1, DEMO_POND.z + DEMO_POND.l - 1), true);
  assert.equal(water.waterAt(DEMO_POND.x + DEMO_POND.w, DEMO_POND.y, DEMO_POND.z), false);
  assert.equal(water.waterAt(DEMO_POND.x, DEMO_POND.y + DEMO_POND.h, DEMO_POND.z), false);
  const snap = water.renderSnapshot({x: 4, y: 9.73, z: -4});
  assert.equal(snap.count, 1, 'the pond is in view range from the home rise');
  assert.equal(snap.boxes[0].x, DEMO_POND.x);
});
