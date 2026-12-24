import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCREEN_PIXEL_SIZE, FOCUS_METRES, REFERENCE_VIEW_PIXELS, FOV_Y, PLANCK_METRES,
  LOD_LEVELS, CLEAR_METRES, BLUR_METRES, SOIL_DEPTH, GRASS_COLOR, SOIL_COLOR, STONE_COLOR, PLACE_COLOR,
  AIR, SOIL, GRASS, STONE, MAX_COLOR, materialColor, colorRgb, BRUSH_MAX, EDIT_BOX_CAPACITY
} from '../../src/engine/boxel/boxel-spec.js';
import {TerrainField, heightAt} from '../../src/engine/boxel/terrain-field.js';
import {BoxelEdits, Mixel} from '../../src/engine/boxel/boxel-edits.js';
import {BoxelWorld} from '../../src/engine/boxel/boxel-world.js';
import {BoxelPlayer} from '../../src/engine/boxel/boxel-player.js';

test('one cubic pixel is sized by the screen-space pixel constant', () => {
  const expected = SCREEN_PIXEL_SIZE * 2 * FOCUS_METRES * Math.tan(FOV_Y / 2) / REFERENCE_VIEW_PIXELS;
  assert.ok(Math.abs(PLANCK_METRES - expected) < 1e-12);
  assert.ok(PLANCK_METRES > 0.001 && PLANCK_METRES < 0.01, 'default pixel is about 2.5 mm');
  assert.ok(LOD_LEVELS >= 4, 'several boxel-averaged levels of detail');
  assert.ok(CLEAR_METRES > 0 && BLUR_METRES > CLEAR_METRES, 'clear near the camera, blurred far away');
  assert.equal(SCREEN_PIXEL_SIZE, 1);
});

test('terrain layers give solid boxels a color property: grass top, soil, stone, air is 0', () => {
  assert.equal(materialColor(GRASS), GRASS_COLOR);
  assert.equal(materialColor(SOIL), SOIL_COLOR);
  assert.equal(materialColor(STONE), STONE_COLOR);
  assert.equal(materialColor(AIR), 0, 'air has no boxel color');
  assert.equal(SOIL_DEPTH, 2);
  for (const c of [GRASS_COLOR, SOIL_COLOR, STONE_COLOR]) {
    assert.ok(Number.isInteger(c) && c > 0 && c <= MAX_COLOR, 'colors are 0xRRGGBB integers');
    assert.equal(colorRgb(c).length, 3);
    for (const v of colorRgb(c)) assert.ok(v >= 0 && v <= 1);
  }
  const f = new TerrainField();
  for (const [wx, wz] of [[0, 0], [-37, 112], [400, -250], [-900, -700]]) {
    const h = f.heightBoxels(wx, wz);
    assert.equal(h, Math.floor(heightAt((wx + 0.5) * PLANCK_METRES, (wz + 0.5) * PLANCK_METRES) / PLANCK_METRES + 0.5));
    assert.ok(h > 5, 'column is several boxels tall');
    assert.equal(f.colorAt(wx, h - 1, wz), GRASS_COLOR, 'top boxel has the grass color');
    assert.equal(f.colorAt(wx, h - 2, wz), SOIL_COLOR);
    assert.equal(f.colorAt(wx, h - 3, wz), SOIL_COLOR);
    assert.equal(f.colorAt(wx, h - 4, wz), STONE_COLOR);
    assert.equal(f.colorAt(wx, 0, wz), STONE_COLOR);
    assert.equal(f.colorAt(wx, h, wz), 0, 'air has color 0');
    assert.equal(f.colorAt(wx, h + 40, wz), 0);
    assert.equal(f.solidAt(wx, h - 1, wz), true);
    assert.equal(f.solidAt(wx, h, wz), false);
    assert.equal(f.columnTop(wx, wz), h - 1);
    assert.ok(Math.abs(f.columnTopMetres(wx, wz) - heightAt((wx + 0.5) * PLANCK_METRES, (wz + 0.5) * PLANCK_METRES)) <= PLANCK_METRES * 0.5);
  }
  // The GLSL twin answers the same boxel colors from one color rule.
  const glsl = f.glsl();
  assert.match(glsl, /int baseColor\(ivec3 c\)/);
  assert.ok(glsl.includes(`const int GRASS_COLOR = ${GRASS_COLOR};`));
  assert.ok(glsl.includes(`const int SOIL_COLOR = ${SOIL_COLOR};`));
  assert.ok(glsl.includes(`const int STONE_COLOR = ${STONE_COLOR};`));
  assert.ok(glsl.includes(`if (depth <= ${SOIL_DEPTH}) return SOIL_COLOR;`));
});

test('BoxelWorld edits one cubic pixel color and removes edits back at the base color', () => {
  const w = new BoxelWorld();
  const wx = 10, wz = 20;
  const top = w.field.columnTop(wx, wz);
  assert.equal(w.colorAt(wx, top, wz), GRASS_COLOR);
  assert.equal(w.setVoxel(wx, top, wz, 0), true);
  assert.equal(w.colorAt(wx, top, wz), 0);
  assert.equal(w.columnTop(wx, wz), top - 1);
  assert.equal(w.editCount, 1);
  // Digging again to the base of the next boxel, then restoring both.
  assert.equal(w.setVoxel(wx, top - 1, wz, STONE_COLOR), true);
  assert.equal(w.colorAt(wx, top - 1, wz), STONE_COLOR);
  assert.equal(w.editCount, 2);
  assert.equal(w.setVoxel(wx, top, wz, GRASS_COLOR), true); // base color -> edit removed
  assert.equal(w.colorAt(wx, top, wz), GRASS_COLOR);
  assert.equal(w.editCount, 1);
  // Placing a stone-colored pixel above the ground.
  assert.equal(w.setVoxel(wx, top + 1, wz, PLACE_COLOR), true);
  assert.equal(w.columnTop(wx, wz), top + 1);
  assert.equal(w.columnTopMetres(wx, wz), (top + 2) * PLANCK_METRES);
  assert.equal(w.setVoxel(wx, top + 1, wz, PLACE_COLOR), false, 'same edit is not stored twice');
  assert.equal(w.setVoxel(wx, top + 1, wz, SOIL_COLOR), true, 'a new color replaces the edit');
  assert.equal(w.colorAt(wx, top + 1, wz), SOIL_COLOR);
  assert.throws(() => w.setVoxel(wx, top + 1, wz, -1), RangeError);
  assert.throws(() => w.setVoxel(wx, top + 1, wz, MAX_COLOR + 1), RangeError);
});

test('BoxelWorld setBlock edits a whole n x n x n cube of boxels', () => {
  assert.ok(BRUSH_MAX >= 16, 'the size slider reaches blocks of many boxels per edge');
  const w = new BoxelWorld();
  const wx = 30, wz = -12;
  const top = w.field.columnTop(wx, wz);
  // Dig a 3 x 3 x 3 cube from two boxels under the top up to the top boxel.
  const x0 = wx - 1, y0 = top - 2, z0 = wz - 1, n = 3;
  assert.equal(w.setBlock(x0, y0, z0, n, 0), n * n * n);
  for (let y = 0; y < n; y++) for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    assert.equal(w.colorAt(x0 + x, y0 + y, z0 + z), 0, 'every boxel of the dug cube is air');
  }
  assert.equal(w.colorAt(x0 - 1, y0, z0), w.field.colorAt(x0 - 1, y0, z0), 'boxels outside the cube stay the same');
  // Place a 2 x 2 x 2 stone-colored cube on top of the ground.
  const up = top + 1;
  assert.equal(w.setBlock(wx, up, wz, 2, PLACE_COLOR), 8);
  for (let y = 0; y < 2; y++) for (let z = 0; z < 2; z++) for (let x = 0; x < 2; x++) {
    assert.equal(w.colorAt(wx + x, up + y, wz + z), PLACE_COLOR);
    assert.equal(w.solidAt(wx + x, up + y, wz + z), true);
  }
  // Placing the same cube again changes nothing.
  assert.equal(w.setBlock(wx, up, wz, 2, PLACE_COLOR), 0);
  assert.throws(() => w.setBlock(0, 0, 0, 0, 0), RangeError);
  assert.throws(() => w.setBlock(0, 0, 0, 1.5, 0), RangeError);
});

test('BoxelEdits greedily merges colored boxels into Mixel boxes with a color property', () => {
  const e = new BoxelEdits();
  // Three placed boxels in a row merge into one 3x1x1 Mixel of one color.
  for (let x = 0; x < 3; x++) e.set(x, 50, 0, STONE_COLOR, 0);
  // A 2x2 dug slab at another height merges into one 2x1x2 air Mixel (color 0).
  for (let x = 10; x < 12; x++) for (let z = 4; z < 6; z++) e.set(x, 40, z, 0, GRASS_COLOR);
  // A 1x2x1 stack of soil-colored boxels at one column merges vertically.
  e.set(20, 41, 9, SOIL_COLOR, 0);
  e.set(20, 42, 9, SOIL_COLOR, 0);
  const boxes = e.mixels();
  assert.equal(boxes.length, 3);
  assert.ok(boxes.every(b => b instanceof Mixel));
  const row = boxes.find(b => b.color === STONE_COLOR);
  assert.deepEqual([row.x, row.y, row.z, row.w, row.h, row.l], [0, 50, 0, 3, 1, 1]);
  const slab = boxes.find(b => b.color === 0);
  assert.deepEqual([slab.x, slab.y, slab.z, slab.w, slab.h, slab.l], [10, 40, 4, 2, 1, 2]);
  const stack = boxes.find(b => b.color === SOIL_COLOR);
  assert.deepEqual([stack.x, stack.y, stack.z, stack.w, stack.h, stack.l], [20, 41, 9, 1, 2, 1]);
  const packed = e.pack();
  assert.equal(packed.count, 3);
  assert.equal(packed.data.length, EDIT_BOX_CAPACITY * 2 * 4);
  assert.deepEqual(packed.min, [0, 40, 0]);
  assert.deepEqual(packed.max, [21, 51, 10]);
  // The packed rows hold (x, y, z, color) and (w, h, l, 0), Mixels sorted by y.
  assert.deepEqual([...packed.data.slice(0, 4)], [10, 40, 4, 0]);
  assert.deepEqual([...packed.data.slice(EDIT_BOX_CAPACITY * 4, EDIT_BOX_CAPACITY * 4 + 3)], [2, 1, 2]);
  assert.deepEqual([...packed.data.slice(8, 12)], [0, 50, 0, STONE_COLOR]);
  assert.deepEqual([...packed.data.slice(EDIT_BOX_CAPACITY * 4 + 8, EDIT_BOX_CAPACITY * 4 + 11)], [3, 1, 1]);
  // No box overlaps another and every edited boxel is covered exactly once.
  let volume = 0;
  for (const b of boxes) volume += b.w * b.h * b.l;
  assert.equal(volume, e.count);
  // Boxels of different colors never merge.
  const two = new BoxelEdits();
  two.set(0, 0, 0, STONE_COLOR, 0);
  two.set(1, 0, 0, SOIL_COLOR, 0);
  assert.equal(two.mixels().length, 2);
});

test('BoxelWorld raycast hits the top cubic pixel and respects colored edits', () => {
  const w = new BoxelWorld();
  const px = 4, pz = -6;
  const origin = {x: (px + 0.5) * PLANCK_METRES, y: 3, z: (pz + 0.5) * PLANCK_METRES};
  const hit = w.raycast(origin, {x: 0, y: -1, z: 0}, 6);
  assert.ok(hit, 'ray hits the ground');
  const top = w.field.columnTop(px, pz);
  assert.equal(hit.wy, top);
  assert.equal(hit.color, GRASS_COLOR);
  assert.deepEqual([hit.nx, hit.ny, hit.nz], [0, 1, 0]);
  assert.ok(Math.abs(hit.distance - (3 - (top + 1) * PLANCK_METRES)) < PLANCK_METRES * 2);
  // Dig that pixel: the same ray now hits one boxel lower.
  w.setVoxel(hit.wx, hit.wy, hit.wz, 0);
  const hit2 = w.raycast(origin, {x: 0, y: -1, z: 0}, 6);
  assert.equal(hit2.wy, top - 1);
  assert.equal(hit2.color, SOIL_COLOR);
});

test('BoxelPlayer stands on the cubic-pixel column top and walks and jumps', () => {
  const w = new BoxelWorld();
  const p = new BoxelPlayer({world: w});
  const wx = Math.floor(p.x / PLANCK_METRES), wz = Math.floor(p.z / PLANCK_METRES);
  assert.ok(p.feet > 0.1 && p.feet < 1.0);
  assert.ok(Math.abs(p.feet - w.columnTopMetres(wx, wz)) < 0.1);
  assert.ok(p.grounded);
  // Walk forward with W (advance = -1).
  const input = {moveX: 0, moveZ: 0, strafe: 0, advance: -1, turn: 0, tilt: 0, rise: 0};
  const x0 = p.x, z0 = p.z;
  for (let i = 0; i < 30; i++) p.advance(1 / 60, input);
  const moved = Math.hypot(p.x - x0, p.z - z0);
  assert.ok(moved > 1 && moved < 4, 'walks about 3 m in half a second, moved ' + moved);
  // Settle on the ground, then jump: it rises and lands again.
  for (let i = 0; i < 10; i++) p.advance(1 / 60, {});
  assert.ok(p.grounded, 'lands after walking downhill');
  const from = p.feet;
  p.jump();
  let peak = p.feet;
  for (let i = 0; i < 90; i++) {
    p.advance(1 / 60, {});
    peak = Math.max(peak, p.feet);
  }
  assert.ok(peak > from + 0.8, 'jump lifts the feet, peak ' + peak + ' from ' + from);
  assert.ok(p.grounded);
});
