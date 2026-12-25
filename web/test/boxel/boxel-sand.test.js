import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLANCK_METRES, SAND_COLOR, SAND_FIXED_STEP, STONE_COLOR
} from '../../src/engine/boxel/boxel-spec.js';
import {createTerrainField} from '../../src/engine/boxel/terrain-field.js';
import {BoxelWorld} from '../../src/engine/boxel/boxel-world.js';
import {BoxelStore} from '../../src/engine/boxel/boxel-store.js';
import {BoxelWater} from '../../src/engine/boxel/boxel-water.js';
import {BoxelSand} from '../../src/engine/boxel/boxel-sand.js';
import {boxelFragmentSource} from '../../src/game/boxel-renderer.js';

const P = PLANCK_METRES;
const AIR_Y = Math.round(1 / P);
const flatCurve = {
  slopeBound: 0,
  heightMetres: () => 1,
  glsl: () => 'float terrainHeight(vec2 p) { return 1.0; }'
};
const flatWorld = () => new BoxelWorld({field: createTerrainField(P, flatCurve)});

/** All sand cells as "x,y,z" strings, sorted. */
function sandCells(sand) {
  const cells = [];
  for (const b of sand.boxes.values()) {
    for (let y = b.y; y < b.y + b.h; y++) for (let z = b.z; z < b.z + b.l; z++) for (let x = b.x; x < b.x + b.w; x++)
      cells.push(x + ',' + y + ',' + z);
  }
  cells.sort();
  return cells;
}

/** Run fixed sand steps until the solver sleeps. */
function settle(sand, maxSteps = 4000) {
  for (let i = 0; i < maxSteps; i++) {
    sand.step(SAND_FIXED_STEP);
    if (sand.asleep) return i + 1;
  }
  return maxSteps;
}

test('sand is the third kind in the one store and in the water render snapshot', () => {
  const world = flatWorld();
  const water = new BoxelWater({world});
  const sand = new BoxelSand({world});
  assert.equal(sand.store, world.store);
  assert.equal(water.store, world.store);
  assert.equal(sand.units, 0);
  assert.equal(sand.asleep, true);

  const y = AIR_Y + 20;
  const id = sand.addBox({x: 0, y, z: 0, w: 2, h: 1, l: 1});
  assert.ok(id >= 1);
  assert.equal(sand.units, 2);
  assert.equal(world.store.sandUnits, 2);
  const box = world.store.boxels.get(id);
  assert.equal(box.kind, 'sand');
  assert.equal(box.color, SAND_COLOR);
  assert.equal(box.anchored, false);
  assert.equal(sand.asleep, false);
  assert.ok(world.store.sandAt(1, y, 0));

  // The store owns the rules for every kind.
  assert.throws(() => sand.addBox({x: 0, y, z: 0, w: 1, h: 1, l: 1}), /overlaps sand/);
  assert.throws(() => sand.addBox({x: 0, y: 0, z: 0, w: 1, h: 1, l: 1}), /overlaps solid/);
  assert.throws(() => sand.addBox({x: 0, y, z: 0, w: 1, h: 1, l: 1}, 0), RangeError);

  // A custom colour is stored on the sand boxel and lands in the snapshot.
  const custom = sand.addBox({x: 10, y, z: 0, w: 1, h: 1, l: 1}, 0xc2a46b);
  assert.equal(world.store.boxels.get(custom).color, 0xc2a46b);

  // Water and sand reject each other's cells.
  const waterId = water.addBox({x: 20, y, z: 0, w: 1, h: 1, l: 1});
  assert.equal(water.units, 1);
  assert.throws(() => sand.addBox({x: 20, y, z: 0, w: 1, h: 1, l: 1}), /overlaps water/);
  assert.throws(() => water.addBox({x: 0, y, z: 0, w: 1, h: 1, l: 1}), /overlaps sand/);
  assert.throws(() => water.addBox({x: 0, y, z: 0, w: 1, h: 1, l: 1}), /overlaps water|overlaps sand/);
  assert.ok(waterId >= 1);

  const snap = water.renderSnapshot({x: 0.01, y: (y + 3) * P, z: 0.01}, {range: 1000});
  assert.equal(snap.revision, water.revision + world.store.sandRevision);
  const sandBoxes = snap.boxes.filter(b => b.kind === 'sand');
  assert.equal(sandBoxes.length, 2, 'both sand boxes appear in the shared snapshot');
  const main = sandBoxes.find(b => b.color === SAND_COLOR);
  const alt = sandBoxes.find(b => b.color === 0xc2a46b);
  assert.ok(main && alt);
  assert.equal(main.sea, false);
  assert.equal(main.kind, 'sand');
  assert.deepEqual([main.x, main.y, main.z, main.w, main.h, main.l], [0, y, 0, 2, 1, 1]);
  assert.equal(alt.color, 0xc2a46b);
  assert.equal(snap.underwater, false);
});

test('the shader draws sand boxes as opaque coloured boxes', () => {
  const world = flatWorld();
  const src = boxelFragmentSource(world.field, P);
  assert.ok(src.includes('if (uWaterMax[i].w > 0.5) topY = -uWaterMax[i].w;'), 'sand colour rides in uWaterMax.w');
  assert.ok(src.includes('} else if (wTop < -0.5) {'), 'sand branch before water shading');
  assert.ok(src.includes('wc = colorRgb(int(-wTop + 0.5)) * litSand;'), 'sand uses its own colour property');
  assert.ok(src.includes('float litSand = mix(SAND_LIGHT_NIGHT_BASE, SAND_LIGHT_DAY_BASE, day) + mix(SAND_LIGHT_NIGHT_DIR, SAND_LIGHT_DAY_DIR, day) * max(dot(nW, L), 0.0);'));
  assert.ok(src.includes('if (uWaterMin[i].w > 0.5 && uUnderwater == 1) continue;'), 'underwater still skips sea only');
  assert.ok(src.includes('outColor = vec4(c, 1.0);'), 'the single pass writes opaque colour straight to the canvas');
  assert.ok(!src.includes('blurMask') && !src.includes('uScene'), 'no offscreen screen-space blur pass');
  assert.ok(src.includes('c = mix(wc, hz, hazeAmount(tBox));'), 'sand lerps into haze by the normalized amount');
});

test('unsupported sand falls to the ground with an exact count', () => {
  const world = flatWorld();
  const sand = new BoxelSand({world});
  sand.addBox({x: 0, y: AIR_Y + 30, z: 0, w: 2, h: 2, l: 2});
  assert.equal(sand.units, 8);
  let sawFall = false;
  for (let i = 0; i < 200; i++) {
    const ev = sand.step(SAND_FIXED_STEP);
    assert.equal(ev.units, 8, 'mass is exact at every step');
    assert.equal(sand.units, 8);
    if (ev.moves > 0) sawFall = true;
    assert.ok(ev.asleep === sand.asleep);
    if (ev.asleep) break;
  }
  assert.ok(sawFall, 'the block fell');
  assert.equal(sand.asleep, true, 'the landed sand sleeps');
  const cells = sandCells(sand);
  assert.equal(cells.length, 8);
  for (const c of cells) {
    const [x, y, z] = c.split(',').map(Number);
    assert.ok(y >= AIR_Y, 'sand never enters the ground');
    const below = world.colorAt(x, y - 1, z) !== 0 || sand.store.sandAt(x, y - 1, z) !== null;
    assert.ok(y === AIR_Y || below, 'no sand cell floats');
  }
  assert.ok(cells.every(c => +c.split(',')[1] <= AIR_Y + 3), 'the pile is a low mound');
});

test('sand slides to an angle of repose and piles into a mound, conserving mass', () => {
  const world = flatWorld();
  const sand = new BoxelSand({world});
  sand.addBox({x: 0, y: AIR_Y, z: 0, w: 3, h: 4, l: 3});
  const UNITS = 36;
  assert.equal(sand.units, UNITS);
  let moves = 0;
  for (let i = 0; i < 4000; i++) {
    const ev = sand.step(SAND_FIXED_STEP);
    moves += ev.moves;
    assert.equal(ev.units, UNITS, 'mass is exact at every step');
    assert.equal(ev.moves, ev.unitsMoved);
    if (ev.asleep) break;
  }
  assert.equal(sand.asleep, true, 'the mound comes to rest');
  assert.ok(moves > 20, 'sand slid and spread');
  assert.equal(sand.units, UNITS);

  const cells = sandCells(sand);
  assert.equal(cells.length, UNITS);
  const heights = new Map();
  for (const c of cells) {
    const [x, y, z] = c.split(',').map(Number);
    const k = x + ',' + z;
    heights.set(k, Math.max(heights.get(k) || 0, y - AIR_Y + 1));
  }
  const coords = [...heights.keys()].map(k => k.split(',').map(Number));
  const minX = Math.min(...coords.map(c => c[0])), maxX = Math.max(...coords.map(c => c[0]));
  const minZ = Math.min(...coords.map(c => c[1])), maxZ = Math.max(...coords.map(c => c[1]));
  assert.ok(maxX - minX + 1 > 3 || maxZ - minZ + 1 > 3, 'the pile spreads wider than the tower');

  // Angle of repose: every lower diagonal of every resting cell is supported,
  // so adjacent column heights differ by at most one boxel.
  for (const c of cells) {
    const [x, y, z] = c.split(',').map(Number);
    if (y === AIR_Y) continue;
    const support = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) =>
      sand.store.sandAt(x + dx, y - 1, z + dz) !== null || world.colorAt(x + dx, y - 1, z + dz) !== 0);
    assert.ok(support, 'every raised cell has a diagonal support');
  }
  const hAt = (x, z) => heights.get(x + ',' + z) || 0;
  for (let x = minX - 1; x <= maxX + 1; x++) for (let z = minZ - 1; z <= maxZ + 1; z++) {
    for (const [dx, dz] of [[1, 0], [0, 1]]) {
      assert.ok(Math.abs(hAt(x, z) - hAt(x + dx, z + dz)) <= 1, 'slope never exceeds the resting angle');
    }
  }
  const peak = Math.max(...heights.values());
  const edge = hAt(minX, Math.round((minZ + maxZ) / 2));
  assert.ok(peak >= 2, 'the mound keeps height at the centre');
  assert.ok(peak > edge, 'the centre stands above the edge');
});

test('sand sleeps at rest and wakes on disturbance', () => {
  const world = flatWorld();
  const sand = new BoxelSand({world});
  sand.addBox({x: 0, y: AIR_Y + 8, z: 0, w: 2, h: 2, l: 2});
  settle(sand);
  assert.equal(sand.asleep, true);
  assert.equal(sand.units, 8);
  const restCells = sandCells(sand);
  const restRevision = sand.revision;
  for (let i = 0; i < 30; i++) {
    const ev = sand.step(SAND_FIXED_STEP);
    assert.equal(ev.moves, 0, 'resting sand does not move');
    assert.equal(ev.asleep, true);
    assert.equal(sand.revision, restRevision);
  }
  assert.deepEqual(sandCells(sand), restCells);

  // Disturbance 1: add a grain above the pile.
  const maxY = Math.max(...restCells.map(c => +c.split(',')[1]));
  sand.addBox({x: 0, y: maxY + 4, z: 0, w: 1, h: 1, l: 1});
  assert.equal(sand.asleep, false, 'adding sand wakes the solver');
  const ev = sand.step(SAND_FIXED_STEP);
  assert.ok(ev.moves > 0, 'the new grain falls');
  assert.equal(ev.asleep, false);
  assert.equal(sand.units, 9);
  settle(sand);
  assert.equal(sand.asleep, true);

  // Disturbance 2: dig the ground under a bottom sand cell.
  const bottom = sandCells(sand).map(c => c.split(',').map(Number)).find(([, y]) => y === AIR_Y);
  const [bx, , bz] = bottom;
  world.setVoxel(bx, AIR_Y - 1, bz, 0);
  const digEv = sand.step(SAND_FIXED_STEP);
  assert.ok(digEv.moves > 0, 'digging the support wakes and drops the sand');
  assert.equal(digEv.units, 9, 'mass is exact after the disturbance');
  settle(sand);
  assert.equal(sand.asleep, true);
  assert.equal(sand.units, 9);
});

test('sand sinks in water by displacing water boxels, conserving both counts', () => {
  const world = flatWorld();
  const water = new BoxelWater({world});
  const sand = new BoxelSand({world});
  const WATER_UNITS = 3 * 3 * 4;
  const SAND_UNITS = 1;
  water.addBox({x: 1, y: AIR_Y, z: 1, w: 3, h: 4, l: 3});
  sand.addBox({x: 2, y: AIR_Y + 8, z: 2, w: 1, h: 1, l: 1});
  assert.equal(water.units, WATER_UNITS);
  assert.equal(sand.units, SAND_UNITS);
  let sawSink = false;
  for (let i = 0; i < 60; i++) {
    const ev = sand.step(SAND_FIXED_STEP);
    assert.equal(ev.units, SAND_UNITS, 'sand mass is exact');
    assert.equal(water.units, WATER_UNITS, 'water mass is exact');
    assert.equal(sand.units, SAND_UNITS);
    assert.equal(water.units, WATER_UNITS);
    for (const c of sandCells(sand)) {
      const [x, y, z] = c.split(',').map(Number);
      assert.equal(water.waterAt(x, y, z), false, 'sand and water never overlap');
      assert.equal(world.colorAt(x, y, z), 0, 'sand never overlaps solid');
    }
    if (ev.moves > 0) sawSink = true;
    if (ev.asleep) break;
  }
  assert.ok(sawSink, 'the sand fell and sank');
  assert.equal(sand.asleep, true);
  assert.equal(sand.units, SAND_UNITS);
  assert.equal(water.units, WATER_UNITS);
  const finalSand = sandCells(sand).map(c => c.split(',').map(Number));
  assert.equal(finalSand.length, 1);
  assert.equal(finalSand[0][1], AIR_Y, 'the sand reached the bottom');
  assert.deepEqual([finalSand[0][0], finalSand[0][2]], [2, 2]);
  assert.equal(water.waterAt(2, AIR_Y, 2), false, 'water was displaced from the bottom cell');
  assert.equal(water.waterAt(2, AIR_Y + 4, 2), true, 'a displaced water boxel rose above the surface');
  assert.equal(water.waterAt(2, AIR_Y + 3, 2), true);
  assert.equal(world.store.waterOverlap({x: 2, y: AIR_Y, z: 2, w: 1, h: 1, l: 1}), -1);
});

test('a stone block and a sand boxel share one store with no overlaps', () => {
  const world = flatWorld();
  const store = world.store;
  assert.ok(store instanceof BoxelStore);
  const sand = new BoxelSand({world});
  const id = sand.addBox({x: 0, y: AIR_Y + 10, z: 0, w: 2, h: 2, l: 2});
  world.setVoxel(0, AIR_Y + 9, 0, STONE_COLOR);
  assert.equal(world.store.boxels.get(id).kind, 'sand');
  assert.equal(world.colorAt(0, AIR_Y + 9, 0), STONE_COLOR);
  // Stored sand records are frozen boxels with extents, kind, colour and anchor flag.
  for (const b of store.sand.values()) {
    assert.ok(Object.isFrozen(b));
    assert.equal(b.kind, 'sand');
    assert.equal(b.anchored, false);
    assert.ok(b.color >= 1);
  }
});
