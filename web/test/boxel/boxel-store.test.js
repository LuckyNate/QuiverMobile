import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLANCK_METRES, GRASS_COLOR, SOIL_COLOR, STONE_COLOR, WATER_COLOR, WORLD_FLOOR_METRES, SEA_CELL_BOXELS
} from '../../src/engine/boxel/boxel-spec.js';
import {fieldSeaLevelBoxels} from '../../src/engine/boxel/terrain-field.js';
import {createTerrainField} from '../../src/engine/boxel/terrain-field.js';
import {BoxelWorld} from '../../src/engine/boxel/boxel-world.js';
import {BoxelStore, Boxel, Mixel, boxesIntersect} from '../../src/engine/boxel/boxel-store.js';
import {BoxelEdits} from '../../src/engine/boxel/boxel-edits.js';
import {BoxelWater} from '../../src/engine/boxel/boxel-water.js';

const flatCurve = {
  slopeBound: 0,
  heightMetres: () => 1,
  glsl: () => 'float terrainHeight(vec2 p) { return 1.0; }'
};
const flatWorld = () => new BoxelWorld({field: createTerrainField(PLANCK_METRES, flatCurve)});

test('one Boxel record carries extents, kind, color and anchored flag; the store owns identity and overlap', () => {
  const store = new BoxelStore();
  const id = store.addWater({x: 0, y: 10, z: 0, w: 2, h: 2, l: 2});
  assert.equal(id, 1);
  const box = store.boxels.get(id);
  assert.ok(box instanceof Boxel);
  assert.ok(Object.isFrozen(box));
  assert.deepEqual(
    {x: box.x, y: box.y, z: box.z, w: box.w, h: box.h, l: box.l, kind: box.kind, color: box.color, anchored: box.anchored},
    {x: 0, y: 10, z: 0, w: 2, h: 2, l: 2, kind: 'water', color: WATER_COLOR, anchored: false});
  assert.equal(store.activeWaterUnits, 8);
  assert.equal(store.waterAt(1, 11, 1), true);
  // Overlap and identity rules reject a second water box on the same cells.
  assert.throws(() => store.addWater({x: 1, y: 11, z: 1, w: 1, h: 1, l: 1}), /overlaps water/);
  assert.equal(store.activeWater.size, 1);
  // Cut and merge stay in the store and keep exact volume.
  const parts = store.cutBox(id, {x: 0, y: 10, z: 0, w: 1, h: 2, l: 2});
  assert.equal(parts.length, 1);
  assert.equal(store.activeWaterUnits, 4);
  store.removeBox(parts[0]);
  assert.equal(store.activeWater.size, 0);
  assert.equal(store.activeWaterUnits, 0);
  // Anchor flag is a water boxel property.
  store.replaceAnchoredWater([{x: 0, y: 0, z: 0, w: 4, h: 4, l: 4}], null, 4);
  assert.equal(store.sea.size, 1);
  assert.equal([...store.sea.values()][0].anchored, true);
  assert.equal(store.seaAt(1, 1, 1), true);
  assert.equal(store.waterAt(1, 1, 1), false, 'anchored sea is not dynamic water');
  assert.throws(() => store.addWater({x: 0, y: 0, z: 0, w: 1, h: 1, l: 1}), /anchored sea/);
});

test('BoxelEdits solid boxels live in the one store and mixels merge from that store', () => {
  const world = flatWorld();
  assert.equal(world.edits.store, world.store);
  const top = world.columnTop(3, 4);
  assert.equal(world.setVoxel(3, top + 1, 4, STONE_COLOR), true);
  assert.equal(world.store.solidCount, 1);
  const [box] = world.store.solid.values();
  assert.equal(box.kind, 'solid');
  assert.equal(box.color, STONE_COLOR);
  assert.equal(box.w * box.h * box.l, 1);
  assert.equal(world.store.solidColorAt(3, top + 1, 4), STONE_COLOR);
  world.setBlock(3, top + 2, 4, 2, SOIL_COLOR);
  assert.equal(world.store.solidCount, 9);
  const mixels = world.edits.mixels();
  assert.ok(mixels.every(b => b instanceof Mixel));
  assert.equal(mixels.reduce((n, b) => n + b.w * b.h * b.l, 0), 9);
  // A standalone edits facade still owns its own store.
  const edits = new BoxelEdits();
  edits.set(0, 0, 0, GRASS_COLOR, 0);
  assert.equal(edits.store.solidCount, 1);
  assert.equal(edits.mixels()[0].color, GRASS_COLOR);
  assert.equal(edits.colorAt(0, 0, 0), GRASS_COLOR);
});

test('BoxelWater boxes, sea, ocean patch and render snapshot all read the one store', () => {
  const world = flatWorld();
  const water = new BoxelWater({world});
  assert.equal(water.store, world.store);
  const y = world.columnTop(0, 0) + Math.round(1 / PLANCK_METRES);
  const id = water.addBox({x: 0, y, z: 0, w: 2, h: 2, l: 2});
  assert.equal(water.boxes, world.store.activeWater);
  assert.equal(world.store.boxels.get(id).kind, 'water');
  assert.equal(world.store.activeWaterUnits, 8);
  const snap = water.renderSnapshot({x: 0, y: 1.2, z: 0}, {range: 1000});
  assert.equal(snap.count, 1);
  assert.equal(snap.boxes[0].sea, false);
  // Sea build inserts anchored water boxels in the same store.
  const deep = new BoxelWorld();
  const sea = new BoxelWater({world: deep});
  sea.rebuildSea({x: 179.5, y: 1.7, z: 91.9});
  assert.ok(sea.seaCount > 0);
  assert.equal(deep.store.sea, sea.sea);
  assert.ok([...deep.store.sea.values()].every(b => b.kind === 'water' && b.anchored === true));
  assert.equal(deep.store.waterAt(0, 0, 0), false);
  // A water box that would overlap an anchored sea box is rejected by the store.
  const seaRow = fieldSeaLevelBoxels(deep.field);
  const deepRow = seaRow - Math.round(50 / PLANCK_METRES);
  const half = Math.floor(SEA_CELL_BOXELS / 2);
  const s = [...deep.store.sea.values()].find(b => deep.columnTop(b.x + half, b.z + half) < deepRow);
  assert.ok(s);
  const side = Math.max(1, Math.round(0.1 / PLANCK_METRES));
  assert.throws(() => sea.addBox({x: s.x + half, y: deepRow, z: s.z + half, w: side, h: side, l: side}), /anchored sea/);
});

test('store boxels never overlap and every size conversion uses world.planck', () => {
  const world = flatWorld();
  const water = new BoxelWater({world, cellBoxels: 4});
  const y = Math.round(1 / PLANCK_METRES) + 10;
  water.addBox({x: 0, y, z: 0, w: 3, h: 2, l: 2});
  water.addBox({x: 10, y, z: 0, w: 2, h: 2, l: 2});
  const boxes = [...world.store.activeWater.values()];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++)
    assert.equal(boxesIntersect(boxes[i], boxes[j]), false);
  assert.equal(world.planck, PLANCK_METRES);
  assert.equal(new BoxelWorld().floorMetres, WORLD_FLOOR_METRES);
  assert.throws(() => world.store.addWater({x: 0, y, z: 0, w: 1, h: 1, l: 1}), /overlaps water/);
  assert.throws(() => world.store.addWater({x: 0, y: 0, z: 0, w: 1, h: 1, l: 1}), /overlaps solid/);
});
