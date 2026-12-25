import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLANCK_METRES, WATER_FIXED_STEP, WATER_RENDER_BOXES, WATER_DENSITY,
  SEA_CELL_BOXELS, SEA_BUILD_METRES, SEA_REBUILD_METRES, VIEW_METRES
} from '../../src/engine/boxel/boxel-spec.js';
import {createTerrainField, fieldSeaLevelBoxels, fieldGlsl} from '../../src/engine/boxel/terrain-field.js';
import {BoxelWorld} from '../../src/engine/boxel/boxel-world.js';
import {BoxelWater} from '../../src/engine/boxel/boxel-water.js';
import {boxelFragmentSource} from '../../src/game/boxel-renderer.js';

const P = PLANCK_METRES;
/** Whole boxels for a physical size in metres. */
const toBoxels = metres => Math.max(1, Math.round(metres / P));
/** Whole fixed steps for a physical time in seconds. */
const stepsFor = seconds => Math.max(1, Math.ceil(seconds / WATER_FIXED_STEP));
/** Probe at the centre of a sea cell, from its boxel count. */
const HALF_SEA_CELL = Math.floor(SEA_CELL_BOXELS / 2);
/** Momentum tolerance from one water boxel mass. */
const LEDGER_EPS = 1e-8 * WATER_DENSITY * P ** 3;
/** Deep open sea spot, about 74 m deep, away from land. */
const DEEP = {x: 179.5, y: 1.7, z: 91.9};
/** Home is inland on the first rise, far from the sea. */
const HOME = {x: 0, y: 12, z: 0};

const flatCurve = {
  slopeBound: 0,
  heightMetres: () => 1,
  glsl: () => 'float terrainHeight(vec2 p) { return 1.0; }'
};
const flatWorld = () => new BoxelWorld({field: createTerrainField(P, flatCurve)});

/** Nearest horizontal distance in metres from a sea box to a point. */
function boxDistance(box, x, z) {
  const dx = Math.max(box.x * P - x, 0, x - (box.x + box.w) * P);
  const dz = Math.max(box.z * P - z, 0, z - (box.z + box.l) * P);
  return Math.hypot(dx, dz);
}

test('rebuildSea builds anchored sea boxes near deep sea and clears them inland', () => {
  const world = new BoxelWorld();
  const water = new BoxelWater({world});
  assert.equal(water.rebuildSea(DEEP), true, 'the first call builds the sea');
  assert.ok(water.seaCount > 0, 'there is sea at the deep open spot');
  assert.ok(water.seaCount <= WATER_RENDER_BOXES, 'the built sea fits the render box budget');
  const seaBoxels = fieldSeaLevelBoxels(world.field);
  assert.equal(seaBoxels, Math.round((0 - world.floorMetres) / P), 'sea level row comes from the world floor and planck');
  const seaRow = seaBoxels;
  const R = SEA_BUILD_METRES + SEA_REBUILD_METRES;
  assert.ok(R > VIEW_METRES, 'the sea rebuild radius reaches past the view edge');
  for (const b of water.sea.values()) {
    assert.equal(b.anchored, true, 'a sea box is an anchored water boxel');
    assert.equal(b.y, 0, 'a sea box starts at the world floor row 0');
    assert.equal(b.h, seaBoxels, 'a sea box rises to sea level');
    assert.equal(b.w, SEA_CELL_BOXELS, 'the box is one coarse sea cell wide');
    assert.equal(b.l, SEA_CELL_BOXELS, 'the box is one coarse sea cell deep');
    assert.ok(b.x % SEA_CELL_BOXELS === 0, 'sea cell x sits on the sea cell grid');
    assert.ok(b.z % SEA_CELL_BOXELS === 0, 'sea cell z sits on the sea cell grid');
    assert.ok(boxDistance(b, DEEP.x, DEEP.z) <= R + 1e-9, 'every sea box is inside the build radius');
  }
  const s = [...water.sea.values()][0];
  const probeY = Math.round(seaRow / 2);
  assert.equal(water.seaAt(s.x + HALF_SEA_CELL, probeY, s.z + HALF_SEA_CELL), true, 'inside the sea volume');
  assert.equal(water.seaAt(s.x + HALF_SEA_CELL, seaBoxels, s.z + HALF_SEA_CELL), false, 'above the sea surface is air');
  assert.equal(water.seaAt(s.x - 1, probeY, s.z + HALF_SEA_CELL), false, 'outside the box is not sea');
  assert.equal(water.units, 0, 'anchored sea boxes are not simulated Plancks');
  assert.equal(water.count, 0, 'anchored sea boxes are not dynamic boxes');
  assert.equal(water.seaAt(1.5, 2, 3), false, 'a non-integer query is not sea');

  // The sea rebuilds only after the camera has moved SEA_REBUILD_METRES.
  const cells = [...water.sea.values()].map(b => b.x + ',' + b.z);
  assert.equal(water.rebuildSea({x: DEEP.x + 5, y: DEEP.y, z: DEEP.z}), false, 'a short move keeps the sea');
  assert.deepEqual([...water.sea.values()].map(b => b.x + ',' + b.z), cells);
  assert.equal(water.rebuildSea({x: DEEP.x + SEA_REBUILD_METRES + 1, y: DEEP.y, z: DEEP.z}), true,
    'a move past the rebuild distance rebuilds the sea');
  assert.ok(water.seaCount > 0);

  // On ground above sea level there is no sea, and dynamic water can still be added there.
  const dryWorld = flatWorld();
  const dryWater = new BoxelWater({world: dryWorld});
  assert.equal(dryWater.rebuildSea(HOME), true);
  assert.equal(dryWater.seaCount, 0, 'no sea boxes are built on ground above sea level');
  const dry = dryWorld.columnTop(0, 0) + 1;
  assert.ok(dryWater.addBox({x: 0, y: dry, z: 0, w: 2, h: 2, l: 2}) >= 1, 'inland water does not overlap any sea box');
  assert.throws(() => water.rebuildSea(null), TypeError);
  assert.throws(() => water.rebuildSea({x: NaN, y: 0, z: 0}), TypeError);
  assert.throws(() => water.rebuildSea({x: 0, y: 0, z: Infinity}), TypeError);
});

test('renderSnapshot lists sea boxes with a sea flag and reports when the camera is underwater', () => {
  const world = new BoxelWorld();
  const water = new BoxelWater({world});
  water.rebuildSea(DEEP);
  const snap = water.renderSnapshot(DEEP, {range: 1000, limit: 4096});
  assert.equal(snap.count, water.seaCount, 'a range past the build radius lists every built sea box');
  assert.ok(snap.boxes.length > 0);
  assert.ok(snap.boxes.every(b => b.sea === true), 'sea boxes carry sea: true');
  const seaRow = fieldSeaLevelBoxels(world.field);
  assert.ok(snap.boxes.every(b => b.y === 0 && b.h === seaRow), 'sea boxes show the sea volume from floor to sea level');
  assert.equal(snap.underwater, false, 'a camera 1.7 m above sea level is not underwater');
  assert.equal(water.renderSnapshot({x: DEEP.x, y: 8, z: DEEP.z}).underwater, false, 'high above the sea is not underwater');
  assert.equal(water.renderSnapshot({x: DEEP.x, y: -5, z: DEEP.z}).underwater, true,
    'inside the sea volume above the sea floor counts as underwater');
  const near = water.renderSnapshot(DEEP, {range: 5});
  assert.ok(near.count >= 1 && near.count < snap.count, 'range culls far sea cells');
  assert.ok(near.boxes.every(b => b.sea === true));

  // A dynamic box in the same snapshot has sea: false and makes its own volume underwater.
  const DYN = toBoxels(0.1);
  const s = [...water.sea.values()].find(b =>
    world.columnTop(b.x + HALF_SEA_CELL, b.z + HALF_SEA_CELL) < seaRow - toBoxels(5));
  assert.ok(s, 'one sea cell is open water');
  const dx = s.x + HALF_SEA_CELL, dy = seaRow + toBoxels(0.25), dz = s.z + HALF_SEA_CELL;
  const id = water.addBox({x: dx, y: dy, z: dz, w: DYN, h: DYN, l: DYN});
  assert.ok(id >= 1);
  const mixed = water.renderSnapshot(DEEP, {range: 1000, limit: 4096});
  assert.equal(mixed.count, water.seaCount + 1);
  const dynamic = mixed.boxes.filter(b => b.sea === false);
  assert.equal(dynamic.length, 1, 'one dynamic box and the rest are sea boxes');
  assert.deepEqual([dynamic[0].x, dynamic[0].y, dynamic[0].z, dynamic[0].w, dynamic[0].h, dynamic[0].l],
    [dx, dy, dz, DYN, DYN, DYN]);
  const inside = {x: (dx + 0.5) * P, y: (dy + 0.5) * P + world.floorMetres, z: (dz + 0.5) * P};
  assert.equal(water.renderSnapshot(inside).underwater, true, 'a camera inside a water box is underwater');
  assert.equal(water.seaAt(dx, dy, dz), false, 'dynamic water is not part of the anchored sea');

  // Flat world: inside a dynamic box is underwater; above and beside it is not.
  const flat = flatWorld();
  const pond = new BoxelWater({world: flat});
  const airY = Math.round(1 / P);
  const POND = toBoxels(0.2);
  const pondBottom = airY + toBoxels(0.5);
  pond.addBox({x: 0, y: pondBottom, z: 0, w: POND, h: POND, l: POND});
  const insidePond = {x: 0.01, y: (pondBottom + 1) * P, z: 0.01};
  const abovePond = {x: 0.01, y: (pondBottom + POND + 1) * P, z: 0.01};
  assert.equal(pond.renderSnapshot(insidePond).underwater, true);
  assert.equal(pond.renderSnapshot(abovePond).underwater, false);
  const psnap = pond.renderSnapshot(abovePond);
  assert.equal(psnap.boxes[0].sea, false, 'dynamic boxes carry sea: false');
  assert.equal(psnap.underwater, false);
});

test('anchored sea boxes reject overlapping water and absorb a falling drop', () => {
  const world = new BoxelWorld();
  const water = new BoxelWater({world});
  water.rebuildSea(DEEP);
  const seaRow = fieldSeaLevelBoxels(world.field);
  // Use a column in the sea cell that covers DEEP, with enough depth that the
  // rejected boxes sit in air inside the sea volume.
  const wx = Math.floor(DEEP.x / P), wz = Math.floor(DEEP.z / P);
  const s = [...water.sea.values()].find(b => wx >= b.x && wx < b.x + b.w && wz >= b.z && wz < b.z + b.l);
  assert.ok(s, 'one sea cell covers the deep open water');
  assert.ok(world.columnTop(wx, wz) < seaRow - toBoxels(60), 'the chosen column is deep open water');
  assert.throws(() => water.addBox({x: wx, y: seaRow - toBoxels(55), z: wz, w: 2, h: 2, l: 2}),
    /anchored sea/, 'a dynamic box cannot overlap an anchored sea box');
  assert.throws(() => water.addBox({x: wx, y: seaRow - toBoxels(5), z: wz, w: 2, h: toBoxels(10), l: 2}),
    /anchored sea/, 'even if it only enters the top of the sea box');
  assert.equal(water.units, 0);
  // A 4 cm cube (64 boxels) so the falling block counts as a detached drop.
  const DROP = toBoxels(0.04);
  const DROP_Y = seaRow + toBoxels(1);
  const id = water.addBox({x: wx, y: DROP_Y, z: wz, w: DROP, h: DROP, l: DROP});
  assert.ok(id >= 1, 'water above the sea surface is valid');
  assert.equal(water.units, DROP ** 3);
  const seaCount = water.seaCount;
  let joinStep = -1, lastY = DROP_Y;
  for (let i = 0; i < stepsFor(2); i++) {
    water.step(WATER_FIXED_STEP);
    assert.equal(water.seaCount, seaCount, 'step never changes the anchored sea');
    const m = water.momentum(), l = water.ledger;
    assert.ok(m.every((v, j) => Math.abs(v - (l.gravity[j] + l.boundary[j] + l.external[j])) < LEDGER_EPS),
      'momentum ledger stays exact against the sea');
    const b = [...water.boxes.values()][0];
    if (!b) { joinStep = i; break; }
    assert.ok(b.y >= seaRow, 'the drop never enters the sea volume');
    lastY = b.y;
  }
  assert.ok(joinStep > 0, 'the falling drop reaches the sea surface');
  assert.ok(lastY >= seaRow, 'the drop falls to the sea top row before it joins');
  assert.equal(water.units, 0, 'the drop is part of the sea again: exact dynamic count');
  assert.equal(water.count, 0);
  assert.ok(water.ledger.boundary[1] > WATER_DENSITY * P ** 3 * 0.01, 'the sea reaction points up');
  assert.ok(water.ledger.gravity[1] < 0, 'gravity impulse points down');
  assert.equal(water.seaCount, seaCount);
  water.step(WATER_FIXED_STEP);
  assert.equal(water.asleep, true, 'nothing is left in motion');
});

test('the renderer shader draws boxel sea boxes with a depth tint and an underwater filter', () => {
  const world = flatWorld();
  const src = boxelFragmentSource(world.field);
  assert.ok(!src.includes('seaHit'), 'no analytic sea ray test');
  assert.ok(!src.includes('SEA_BOXES'), 'no analytic sea volume constant');
  assert.ok(!src.includes('const float SEA ='), 'no sea plane constant');
  assert.ok(!src.includes('if (ro.y < SEA)'), 'underwater comes from the snapshot, not camera height');
  assert.ok(src.includes('uniform int uUnderwater;'));
  assert.ok(src.includes('if (uWaterMin[i].w > 0.5 && uUnderwater == 1) continue;'), 'underwater rays skip sea boxes');
  assert.ok(src.includes('bool waterHit(vec3 ro, vec3 rd, float tLimit, out float tHit, out vec3 nHit, out bool seaBox, out float topY)'));
  assert.ok(src.includes('seaBox = uWaterMin[i].w > 0.5;'));
  assert.ok(src.includes('topY = uWaterMax[i].y;'));
  assert.ok(src.includes('if (wSea) {'));
  assert.ok(src.includes('float seaDepth = max(0.0, wTop - heightAt(p.xz));'));
  assert.ok(src.includes('wc = mix(shallow, deep, smoothstep(0.0, SEA_DEPTH_METRES, seaDepth)) * litSea;'));
  assert.ok(src.includes('if (uUnderwater == 1) c *= UNDERWATER_TINT;'));
  const glsl = fieldGlsl(world.field);
  assert.ok(!glsl.includes('const float SEA'), 'the field GLSL no longer carries a sea plane');
  assert.ok(!glsl.includes('SEA_BOXELS'), 'the field GLSL no longer carries a sea volume');
});
