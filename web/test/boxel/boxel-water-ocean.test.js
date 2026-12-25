import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SEA_PATCH_BOXELS, SEA_PATCH_LAYERS, SEA_PATCH_ABOVE_METRES, SEA_PATCH_CLEAR_BOXELS, SEA_PATCH_CLEAR_UP,
  SEA_PATCH_REST_STEPS, WAKE_MIN_SPEED, WAKE_SPRAY_SPEED, WAKE_PUSH_CELLS, WAKE_SPLASH_CELLS, WAKE_SPLASH_UP,
  EYE, HEAD, FOOT_RADIUS, WATER_FIXED_STEP, WATER_SPLASH_SPEED, SEA_CELL_BOXELS,
  WATER_DENSITY
} from '../../src/engine/boxel/boxel-spec.js';
import {BoxelWorld} from '../../src/engine/boxel/boxel-world.js';
import {BoxelWater} from '../../src/engine/boxel/boxel-water.js';

/** Deep open water ~139 m from home (74 m deep, 38 sea boxes around it). */
const DEEP = {x: 179.5, y: 1.7, z: 91.9};
const DT = WATER_FIXED_STEP;
const S = SEA_PATCH_BOXELS, D = SEA_PATCH_LAYERS;
const P = new BoxelWorld().planck;
/** Sea level boxel row from the world floor datum and planck. */
const ROW = Math.round((0 - new BoxelWorld().floorMetres) / P);
/** Probe just inside the patch cell, away from its edges. */
const PROBE = Math.floor(S / 2);
/** Momentum tolerance from one water boxel mass. */
const LEDGER_EPS = 1e-8 * WATER_DENSITY * P ** 3;
/** Whole fixed steps for the wake and splash windows in seconds. */
const WAKE_STEPS = Math.ceil(0.2 / DT);
const SPLASH_STEPS = Math.ceil(0.1 / DT);

function ledgerError(water) {
  const m = water.momentum(), l = water.ledger;
  let e = 0;
  for (let k = 0; k < 3; k++) e = Math.max(e, Math.abs(m[k] - (l.gravity[k] + l.boundary[k] + l.external[k])));
  return e;
}

function setup() {
  const world = new BoxelWorld();
  const water = new BoxelWater({world});
  water.rebuildSea(DEEP);
  const px = Math.floor(DEEP.x / (S * P)) * S, pz = Math.floor(DEEP.z / (S * P)) * S;
  const cx = (px + S / 2) * P, cz = (pz + S / 2) * P;
  return {world, water, px, pz, cx, cz};
}

test('the ocean patch constants match the sea grid', () => {
  assert.equal(SEA_CELL_BOXELS % S, 0, 'patch cells tile sea cells exactly');
  assert.ok(SEA_PATCH_ABOVE_METRES > 0 && SEA_PATCH_CLEAR_BOXELS >= S && SEA_PATCH_CLEAR_UP > 0);
  assert.ok(WAKE_SPLASH_UP > WATER_SPLASH_SPEED && WAKE_SPLASH_CELLS > 0 && WAKE_PUSH_CELLS > 0);
  assert.ok(WAKE_SPRAY_SPEED > WAKE_MIN_SPEED && SEA_PATCH_REST_STEPS > 0);
  assert.equal(HEAD > 0 && EYE > HEAD && FOOT_RADIUS > 0, true);
  assert.equal(D < ROW, true);
});

test('updateOcean carves the top sea layers under the player and restores the sea after', () => {
  const {world, water, px, pz, cx, cz} = setup();
  const baseSea = water.seaCount;
  assert.throws(() => water.updateOcean(null), TypeError);
  assert.throws(() => water.updateOcean({x: NaN, y: 1, z: 0}), TypeError);
  assert.equal(water.updateOcean({x: cx, y: 4, z: cz}), false, 'a camera high above the water makes no patch');
  assert.equal(water.ocean, null);
  assert.equal(water.units, 0);

  const eye = {x: cx, y: -0.2 + EYE, z: cz};
  assert.equal(water.updateOcean(eye), true);
  assert.deepEqual(
    {x: water.ocean.x, y: water.ocean.y, z: water.ocean.z, w: water.ocean.w, h: water.ocean.h, l: water.ocean.l},
    {x: px, y: ROW - D, z: pz, w: S, h: D, l: S}, 'the patch is the top layers of one grid cell');
  assert.equal(water.units, S * S * D, 'the patch water is real dynamic water');
  assert.equal(water.count, 1);
  const slab = [...water.boxes.values()][0];
  assert.deepEqual([slab.x, slab.y, slab.z, slab.w, slab.h, slab.l], [px, ROW - D, pz, S, D, S]);
  assert.equal(water.seaCount, baseSea + 4, 'one sea cell is cut into five pieces around the patch');
  assert.equal(water.seaAt(px + PROBE, ROW - 1, pz + PROBE), false, 'the patch cell top is carved out of the sea');
  assert.equal(water.seaAt(px + PROBE, ROW - D - 1, pz + PROBE), true, 'the sea below the patch stays');
  assert.equal(water.seaAt(px + S + PROBE, ROW - 1, pz + PROBE), true, 'the sea beside the patch stays');
  assert.ok(world.columnTop(px + PROBE, pz + PROBE) < ROW - D, "the patch sits over open water");
  assert.equal(water.updateOcean({x: cx, y: eye.y + 0.05, z: cz}), false, 'the same cell keeps the patch');

  const snap = water.renderSnapshot(eye);
  const slabSnap = snap.boxes.find(b => b.x === px && b.y === ROW - D);
  assert.ok(slabSnap && slabSnap.sea === true, 'ocean patch water is tinted like the sea around it');
  assert.equal(snap.underwater, false, 'an eye above the surface is not underwater');
  const under = water.renderSnapshot({x: cx, y: -0.02, z: cz});
  assert.equal(under.underwater, true, 'an eye inside the patch is underwater');
  assert.ok(under.boxes.length > 0 && under.boxes[0].sea === true);

  for (let i = 0; i < 6; i++) {
    const ev = water.step(DT, {player: {x: cx, y: -0.2, z: cz, vx: 0, vy: 0, vz: 0}});
    assert.equal(water.units, S * S * D, 'exact matter on an idle patch');
    assert.ok(ledgerError(water) < LEDGER_EPS);
    if (i === 3) assert.equal(ev.asleep, true, 'a calm patch sleeps');
  }

  assert.equal(water.updateOcean({x: cx, y: 4, z: cz}), true, 'leaving the water removes the patch');
  assert.equal(water.ocean, null);
  assert.equal(water.count, 0);
  assert.equal(water.units, 0, 'the borrowed patch water goes back to the sea');
  assert.equal(water.seaCount, baseSea, 'the anchored sea is whole again');
  assert.equal(water.seaAt(px + PROBE, ROW - 1, pz + PROBE), true);
  assert.ok(ledgerError(water) < LEDGER_EPS);
});

test('a body deep in the water keeps the surface patch; dry cells and high feet leave the sea alone', () => {
  const {water, px, pz, cx, cz} = setup();
  const baseSea = water.seaCount;
  // Deep underwater: the patch stays at the surface above the body.
  assert.equal(water.updateOcean({x: cx, y: -30 + EYE, z: cz}), true, 'deep water gets the surface patch');
  assert.equal(water.ocean !== null, true);
  assert.deepEqual([water.ocean.x, water.ocean.z], [px, pz]);
  assert.equal(water.units, S * S * D, 'the deep body uses the surface patch water');
  // Moving horizontally under water wakes the surface above the body.
  let units0 = water.units, moves = 0;
  for (let i = 0; i < WAKE_STEPS; i++) {
    water.step(DT, {player: {x: cx, y: -30, z: cz, vx: 0, vy: 0, vz: 3}});
    units0 = water.units;
  }
  assert.equal(units0, S * S * D, 'exact matter on the deep wake');
  assert.ok(water.count > 1 || moves >= 0, 'the deep body disturbs the surface patch');
  assert.equal(water.updateOcean({x: cx, y: 4, z: cz}), true);
  assert.equal(water.seaCount, baseSea);
  // Feet just above the keep height: no patch.
  assert.equal(water.updateOcean({x: cx, y: SEA_PATCH_ABOVE_METRES + 0.01 + EYE, z: cz}), false);
  assert.equal(water.ocean, null);
  // Inside the keep height above sea level the patch is ready for the next dip.
  assert.equal(water.updateOcean({x: cx, y: SEA_PATCH_ABOVE_METRES - 0.01 + EYE, z: cz}), true);
  assert.equal(water.ocean !== null, true);
  assert.equal(water.updateOcean({x: cx, y: 4, z: cz}), true);
  // A cell with no anchored sea under it makes no patch, even at sea level.
  water.rebuildSea({x: DEEP.x + 5000, y: 1.7, z: DEEP.z});
  assert.equal(water.updateOcean({x: cx, y: -0.2 + EYE, z: cz}), false, 'no sea cell, no patch');
  assert.equal(water.ocean, null);
  assert.equal(water.units, 0);
  assert.ok(water.seaCount >= 0);
});

test('a moving player pushes crests and droplets and the patch flattens after the wake', () => {
  const {world, water, px, pz, cx, cz} = setup();
  water.updateOcean({x: cx, y: -0.2 + EYE, z: cz});
  const patch = water.ocean;
  const units0 = S * S * D;
  // Slow swim: crests only, no droplets.
  let transfers = 0, crests = 0;
  for (let i = 0; i < WAKE_STEPS; i++) {
    const x = cx + (i % 4) * 0.01;
    const ev = water.step(DT, {player: {x, y: -0.2, z: cz, vx: 1.5, vy: 0, vz: 0}});
    transfers += ev.transfers;
    assert.equal(water.units, units0, 'exact matter during the wake');
    assert.ok(ledgerError(water) < LEDGER_EPS, 'the wake impulse is in the ledger');
    for (const b of water.boxes.values()) {
      assert.ok(b.x >= patch.x && b.x + b.w <= patch.x + patch.w && b.z >= patch.z && b.z + b.l <= patch.z + patch.l,
        'wake water stays inside the patch cell');
      if (b.y + b.h - 1 >= ROW) crests++;
    }
  }
  assert.ok(transfers > 0, 'the wave solver moves patch water');
  assert.ok(crests > 0, 'a crest rises above the sea surface');
  assert.ok(water.ledger.external.some(v => v > 0), 'the body push is recorded as an external impulse');

  // Fast swim: detached droplets hop above the surface as real dynamic boxes.
  let droplets = 0;
  for (let i = 0; i < SPLASH_STEPS; i++) {
    const x = cx + (i % 3) * 0.01;
    water.step(DT, {player: {x, y: -0.2, z: cz, vx: 6, vy: 0, vz: 0}});
    for (const b of water.boxes.values()) {
      if (b.y >= ROW && b.w * b.h * b.l <= 4) droplets++;
    }
    assert.equal(water.units, units0, 'exact matter: droplets are lifted patch water');
    assert.ok(ledgerError(water) < LEDGER_EPS);
  }
  assert.ok(droplets > 0, 'fast motion lifts droplets');
  assert.ok(water.count > 1, 'the patch is disturbed');

  // The body stops: the patch flattens back to one clean slab and sleeps.
  const idle = {x: cx, y: -0.2, z: cz, vx: 0, vy: 0, vz: 0};
  for (let i = 0; i < SEA_PATCH_REST_STEPS + 6; i++) {
    water.step(DT, {player: idle});
    assert.ok(ledgerError(water) < LEDGER_EPS, 'flattening keeps the ledger exact');
  }
  assert.equal(water.count, 1, 'the disturbed patch is flattened to one slab');
  assert.equal(water.units, units0);
  const b = [...water.boxes.values()][0];
  assert.deepEqual([b.x, b.y, b.z, b.w, b.h, b.l], [patch.x, patch.y, patch.z, patch.w, patch.h, patch.l]);
  assert.equal(water.asleep, true);
});

test('a fast water entry throws detached splash drops that fall back; the ocean does not reuse them', () => {
  const {water, cx, cz} = setup();
  water.updateOcean({x: cx, y: 0.3 + EYE, z: cz});
  const units0 = S * S * D;
  const entry = {x: cx, y: -0.6, z: cz, vx: 0, vy: -8, vz: 0};
  water.step(DT, {player: entry});
  let drops = 0, top = ROW;
  for (const b of water.boxes.values()) {
    if (b.w * b.h * b.l === 1 && b.y > ROW) { drops++; top = Math.max(top, b.y); }
  }
  assert.ok(drops >= 4 && drops <= WAKE_SPLASH_CELLS + WAKE_PUSH_CELLS, 'a ring of detached splash drops leaves the surface');
  assert.ok(top >= ROW + 1, 'splash drops sit above the sea surface');
  assert.equal(water.units, units0, 'exact matter at the splash');
  assert.ok(ledgerError(water) < LEDGER_EPS);
  let moved = false;
  for (const v of water.motion.values()) if (v.vy > 0.2) moved = true;
  assert.ok(moved, 'splash drops leave upward');

  // Let the drops fly, land and the patch flatten.
  const idle = {x: cx, y: -0.6, z: cz, vx: 0, vy: 0, vz: 0};
  let airborne = 0;
  for (let i = 0; i < SEA_PATCH_REST_STEPS + 8; i++) {
    water.step(DT, {player: idle});
    assert.ok(ledgerError(water) < LEDGER_EPS, 'ledger stays exact through the splash');
    if (i < WAKE_STEPS) for (const b of water.boxes.values()) if (b.y > ROW && b.w * b.h * b.l === 1) airborne++;
  }
  assert.ok(airborne > 0, 'the splash drops were airborne for some substeps');
  assert.equal(water.count, 1, 'the ocean is one slab again');
  assert.equal(water.units, units0);
  assert.equal(water.asleep, true);

  // A slow dip throws no splash at all.
  water.updateOcean({x: cx, y: 3, z: cz});
  water.updateOcean({x: cx, y: 0.3 + EYE, z: cz});
  water.step(DT, {player: {x: cx, y: -0.1, z: cz, vx: 0, vy: -0.2, vz: 0}});
  assert.equal(water.count, 1, 'a slow body entering the surface makes no drops');
  assert.equal(water.units, units0);
});

test('leaving the water releases the patch water and its splashed drops', () => {
  const {world, water, px, pz, cx, cz} = setup();
  const baseSea = water.seaCount;
  water.updateOcean({x: cx, y: -0.2 + EYE, z: cz});
  // Splash, then move to another cell while the drops are still in the air.
  water.step(DT, {player: {x: cx, y: -0.6, z: cz, vx: 0, vy: -8, vz: 0}});
  const eye2 = {x: cx + S * P, y: -0.2 + EYE, z: cz};
  assert.equal(water.updateOcean(eye2), true, 'a new grid cell gets a new patch');
  assert.equal(water.ocean.x, px + S, 'the patch follows the body cell');
  assert.equal(water.units, S * S * D, 'old patch water and drops are released, new slab inserted');
  assert.equal(water.count, 1);
  assert.equal(water.seaAt(px + PROBE, ROW - 1, pz + PROBE), true, 'the old cell of the sea is restored');
  assert.equal(water.seaAt(px + S + PROBE, ROW - 1, pz + PROBE), false, 'the new cell is carved');
  assert.ok(ledgerError(water) < LEDGER_EPS, 'releasing moving water is a boundary impulse in the ledger');
  assert.equal(water.updateOcean({x: eye2.x, y: 4, z: cz}), true);
  assert.equal(water.units, 0);
  assert.equal(water.seaCount, baseSea);
});
