import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLANCK_METRES, SCREEN_PIXEL_SIZE,
  LOD_LEVELS, CLEAR_METRES, BLUR_METRES, SOIL_DEPTH, ROCK_DEPTH,
  GRASS_COLOR, GRASS_DRY_COLOR, GRASS_LUSH_COLOR, SOIL_COLOR, STONE_COLOR, ROCK_COLOR,
  SAND_COLOR, SNOW_COLOR, PLACE_COLOR,
  AIR, SOIL, GRASS, STONE, ROCK, SAND, SNOW, GRASS_DRY, GRASS_LUSH, MAX_COLOR, materialColor, colorRgb,
  ROCK_SLOPE, ROCK_EDGE_AMOUNT, ROCK_EDGE_SCALE, ROCK_EDGE_SHIFT_X, ROCK_EDGE_SHIFT_Z,
  SAND_HEIGHT, SNOW_HEIGHT, TONE_DRY, TONE_LUSH,
  BRUSH_MAX, EDIT_BOX_CAPACITY, HOME_YAW, HOME_PITCH
} from '../../src/engine/boxel/boxel-spec.js';
import {
  DEFAULT_FIELD, heightAt, fieldHeightBoxels, fieldSurfaceAt, fieldSurfaceMaterial,
  fieldGradient, fieldColorAt, fieldSolidAt, fieldColumnTop, fieldColumnTopMetres, fieldGlsl
} from '../../src/engine/boxel/terrain-field.js';
import {BoxelEdits, Mixel} from '../../src/engine/boxel/boxel-edits.js';
import {BoxelWorld} from '../../src/engine/boxel/boxel-world.js';
import {BoxelPlayer} from '../../src/engine/boxel/boxel-player.js';

test('one Planck is a 1 cm atomic volume', () => {
  assert.equal(PLANCK_METRES, 0.01, 'the Planck cube is 1 cm on each edge');
  assert.ok(LOD_LEVELS >= 4, 'several boxel-averaged levels of detail');
  assert.ok(CLEAR_METRES > 0 && BLUR_METRES > CLEAR_METRES, 'clear near the camera, blurred far away');
  assert.equal(SCREEN_PIXEL_SIZE, 1, 'one cell covers about one screen pixel before it coarsens');
});

test('terrain layers give solid boxels a color property: material top, soil, stone, air is 0', () => {
  assert.equal(materialColor(GRASS), GRASS_COLOR);
  assert.equal(materialColor(GRASS_DRY), GRASS_DRY_COLOR);
  assert.equal(materialColor(GRASS_LUSH), GRASS_LUSH_COLOR);
  assert.equal(materialColor(SOIL), SOIL_COLOR);
  assert.equal(materialColor(STONE), STONE_COLOR);
  assert.equal(materialColor(ROCK), ROCK_COLOR);
  assert.equal(materialColor(SAND), SAND_COLOR);
  assert.equal(materialColor(SNOW), SNOW_COLOR);
  assert.equal(materialColor(AIR), 0, 'air has no boxel color');
  assert.equal(SOIL_DEPTH, 2);
  assert.equal(ROCK_DEPTH, 4);
  for (const c of [GRASS_COLOR, GRASS_DRY_COLOR, GRASS_LUSH_COLOR, SOIL_COLOR, STONE_COLOR,
    ROCK_COLOR, SAND_COLOR, SNOW_COLOR]) {
    assert.ok(Number.isInteger(c) && c > 0 && c <= MAX_COLOR, 'colors are 0xRRGGBB integers');
    assert.equal(colorRgb(c).length, 3);
    for (const v of colorRgb(c)) assert.ok(v >= 0 && v <= 1);
  }
  const f = DEFAULT_FIELD;
  for (const [wx, wz] of [[0, 0], [-37, 112], [400, -250], [-900, -700]]) {
    const cx = (wx + 0.5) * PLANCK_METRES, cz = (wz + 0.5) * PLANCK_METRES;
    const h = fieldHeightBoxels(f, wx, wz);
    assert.equal(h, Math.floor(heightAt(cx, cz) / PLANCK_METRES + 0.5));
    assert.ok(h > ROCK_DEPTH + 4, 'column is several boxels tall');
    const surface = fieldSurfaceAt(f, wx, wz);
    assert.equal(fieldColorAt(f, wx, h - 1, wz), materialColor(surface), 'top boxel has the surface material color');
    const band = surface === ROCK ? ROCK_DEPTH : SOIL_DEPTH;
    const bandColor = surface === ROCK ? ROCK_COLOR : SOIL_COLOR;
    for (let d = 1; d <= band; d++)
      assert.equal(fieldColorAt(f, wx, h - 1 - d, wz), bandColor, 'band boxel under the top');
    assert.equal(fieldColorAt(f, wx, h - 2 - band, wz), STONE_COLOR, 'stone below the band');
    assert.equal(fieldColorAt(f, wx, 0, wz), STONE_COLOR);
    assert.equal(fieldColorAt(f, wx, h, wz), 0, 'air has color 0');
    assert.equal(fieldColorAt(f, wx, h + 40, wz), 0);
    assert.equal(fieldSolidAt(f, wx, h - 1, wz), true);
    assert.equal(fieldSolidAt(f, wx, h, wz), false);
    assert.equal(fieldColumnTop(f, wx, wz), h - 1);
    assert.ok(Math.abs(fieldColumnTopMetres(f, wx, wz) - heightAt(cx, cz)) <= PLANCK_METRES * 0.5);
  }
  // The GLSL twin answers the same boxel colors from one color rule.
  const glsl = fieldGlsl(f);
  assert.match(glsl, /int baseColor\(ivec3 c\)/);
  assert.match(glsl, /vec2 terrainGrad\(vec2 p, float h0\)/);
  assert.match(glsl, /int surfaceMaterial\(vec2 p, float h, float slope\)/);
  assert.match(glsl, /int layerColor\(int surface, int depth, int level\)/);
  for (const [name, color] of [['GRASS_COLOR', GRASS_COLOR], ['GRASS_DRY_COLOR', GRASS_DRY_COLOR],
    ['GRASS_LUSH_COLOR', GRASS_LUSH_COLOR], ['SOIL_COLOR', SOIL_COLOR], ['STONE_COLOR', STONE_COLOR],
    ['ROCK_COLOR', ROCK_COLOR], ['SAND_COLOR', SAND_COLOR], ['SNOW_COLOR', SNOW_COLOR]])
    assert.ok(glsl.includes(`const int ${name} = ${color};`), name + ' is in the shader');
  const f1 = v => /[.eE]/.test(String(v)) ? String(v) : v + '.0';
  assert.ok(glsl.includes(`float rough = curveTone(p * ${f1(ROCK_EDGE_SCALE)} + vec2(${f1(ROCK_EDGE_SHIFT_X)}, ${f1(ROCK_EDGE_SHIFT_Z)}));`));
  assert.ok(glsl.includes(`if (slope + ${f1(ROCK_EDGE_AMOUNT)} * rough >= ${f1(ROCK_SLOPE)}) return ${ROCK};`));
  assert.ok(glsl.includes(`if (h >= ${f1(SNOW_HEIGHT)}) return ${SNOW};`));
  assert.ok(glsl.includes(`if (h <= ${f1(SAND_HEIGHT)}) return ${SAND};`));
  assert.ok(glsl.includes(`if (tone > ${f1(TONE_DRY)}) return ${GRASS_DRY};`));
  assert.ok(glsl.includes(`if (tone < ${f1(TONE_LUSH)}) return ${GRASS_LUSH};`));
});

test('terrain surface materials vary with height, slope and grass tone across the seeded world', () => {
  const f = DEFAULT_FIELD;
  const found = new Map();
  for (let z = -70; z <= 70; z += 1.5) for (let x = -70; x <= 70; x += 1.5) {
    const h = f.curve.heightMetres(x, z);
    const [gx, gz] = fieldGradient(f, x, z, h);
    const slope = Math.hypot(gx, gz);
    const tone = f.curve.tone(x, z);
    const rough = f.curve.tone(x * ROCK_EDGE_SCALE + ROCK_EDGE_SHIFT_X, z * ROCK_EDGE_SCALE + ROCK_EDGE_SHIFT_Z);
    const m = fieldSurfaceMaterial(f, x, z);
    if (slope + ROCK_EDGE_AMOUNT * rough >= ROCK_SLOPE) assert.equal(m, ROCK, 'steep ground is rock');
    else if (h >= SNOW_HEIGHT) assert.equal(m, SNOW, 'high gentle ground is snow');
    else if (h <= SAND_HEIGHT) assert.equal(m, SAND, 'low ground is sand');
    else if (tone > TONE_DRY) assert.equal(m, GRASS_DRY, 'dry grass tones');
    else if (tone < TONE_LUSH) assert.equal(m, GRASS_LUSH, 'lush grass tones');
    else assert.equal(m, GRASS, 'plain grass');
    if (!found.has(m)) found.set(m, {x, z, h, slope, tone});
  }
  for (const m of [GRASS, GRASS_DRY, GRASS_LUSH, ROCK, SAND, SNOW])
    assert.ok(found.has(m), 'the default world shows material ' + m);
  // A sampled column of each kind has the matching boxel colors and layers.
  for (const [m, p] of found) {
    const wx = Math.round(p.x / PLANCK_METRES), wz = Math.round(p.z / PLANCK_METRES);
    const surface = fieldSurfaceAt(f, wx, wz);
    const top = fieldColumnTop(f, wx, wz);
    assert.equal(fieldColorAt(f, wx, top, wz), materialColor(surface), 'top boxel color for material ' + m);
    if (surface === ROCK) {
      for (let d = 1; d <= ROCK_DEPTH; d++)
        assert.equal(fieldColorAt(f, wx, top - d, wz), ROCK_COLOR, 'rock band under a rock top');
      assert.equal(fieldColorAt(f, wx, top - 1 - ROCK_DEPTH, wz), STONE_COLOR, 'stone under the rock band');
    } else {
      for (let d = 1; d <= SOIL_DEPTH; d++)
        assert.equal(fieldColorAt(f, wx, top - d, wz), SOIL_COLOR, 'soil band under a soft top');
      assert.equal(fieldColorAt(f, wx, top - 1 - SOIL_DEPTH, wz), STONE_COLOR, 'stone under the soil band');
    }
  }
  // The default curve has a tone noise in GLSL too.
  assert.equal(f.curve.hasTone, true);
  assert.equal(f.hasTone, true);
  assert.match(fieldGlsl(f), /float curveTone\(vec2 p\)/);
  assert.ok(!fieldGlsl(f).includes('float curveTone(vec2 p) { return 0.0; }'));
});

test('BoxelWorld edits one cubic pixel color and removes edits back at the base color', () => {
  const w = new BoxelWorld();
  assert.equal(w.field, DEFAULT_FIELD, 'the world uses the shared frozen default field');
  const wx = 10, wz = 20;
  const top = fieldColumnTop(w.field, wx, wz);
  const topColor = w.colorAt(wx, top, wz);
  assert.notEqual(topColor, 0, 'top boxel is solid with a color');
  assert.equal(w.setVoxel(wx, top, wz, 0), true);
  assert.equal(w.colorAt(wx, top, wz), 0);
  assert.equal(w.columnTop(wx, wz), top - 1);
  assert.equal(w.editCount, 1);
  // Recolor the next boxel, then restore both edits.
  assert.equal(w.setVoxel(wx, top - 1, wz, PLACE_COLOR), true);
  assert.equal(w.colorAt(wx, top - 1, wz), PLACE_COLOR);
  assert.equal(w.editCount, 2);
  assert.equal(w.setVoxel(wx, top, wz, topColor), true); // base color -> edit removed
  assert.equal(w.colorAt(wx, top, wz), topColor);
  assert.equal(w.editCount, 1);
  // Placing a sandstone pixel above the ground.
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
  const top = fieldColumnTop(w.field, wx, wz);
  // Dig a 3 x 3 x 3 cube from two boxels under the top up to the top boxel.
  const x0 = wx - 1, y0 = top - 2, z0 = wz - 1, n = 3;
  assert.equal(w.setBlock(x0, y0, z0, n, 0), n * n * n);
  for (let y = 0; y < n; y++) for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    assert.equal(w.colorAt(x0 + x, y0 + y, z0 + z), 0, 'every boxel of the dug cube is air');
  }
  assert.equal(w.colorAt(x0 - 1, y0, z0), fieldColorAt(w.field, x0 - 1, y0, z0), 'boxels outside the cube stay the same');
  // Place a 2 x 2 x 2 sandstone-colored cube on top of the ground.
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
  const origin = {x: (px + 0.5) * PLANCK_METRES, y: 20, z: (pz + 0.5) * PLANCK_METRES};
  const hit = w.raycast(origin, {x: 0, y: -1, z: 0}, 20);
  assert.ok(hit, 'ray hits the ground');
  const top = fieldColumnTop(w.field, px, pz);
  assert.equal(hit.wy, top);
  assert.equal(hit.color, fieldColorAt(w.field, px, top, pz));
  assert.deepEqual([hit.nx, hit.ny, hit.nz], [0, 1, 0]);
  assert.ok(Math.abs(hit.distance - (20 - (top + 1) * PLANCK_METRES)) < PLANCK_METRES * 2);
  // Dig that pixel: the same ray now hits one boxel lower.
  w.setVoxel(hit.wx, hit.wy, hit.wz, 0);
  const hit2 = w.raycast(origin, {x: 0, y: -1, z: 0}, 20);
  assert.equal(hit2.wy, top - 1);
  assert.equal(hit2.color, fieldColorAt(w.field, px, top - 1, pz));
});

test('BoxelPlayer stands on the cubic-pixel column top and walks and jumps', () => {
  const w = new BoxelWorld();
  const p = new BoxelPlayer({world: w});
  assert.equal(p.yaw, HOME_YAW);
  assert.equal(p.pitch, HOME_PITCH);
  const wx = Math.floor(p.x / PLANCK_METRES), wz = Math.floor(p.z / PLANCK_METRES);
  assert.ok(p.feet > 0.3 && p.feet < 18, 'stands on the seeded hills, feet at ' + p.feet);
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
  assert.ok(p.grounded, 'lands after walking uphill or downhill');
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
