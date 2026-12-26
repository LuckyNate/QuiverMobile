import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLANCK_METRES, SPAN_PLANCKS, OCTREE_AXIS_FACTOR, TARGET_FPS,
  WORLD_DATUM_METRES, SEA_LEVEL_METRES, WORLD_FLOOR_METRES, WORLD_TOP_METRES,
  CONSTANTS, SPATIAL, WORLD, DISPLAY, createConstants,
  PLANCKS_PER_METRE, PLANCK_VOLUME_M3, SPAN_BITS, SPAN_METRES, SPAN_PLANCK_CAPACITY,
  OCTREE_CHILDREN, SPAN_OCTREE_DEPTH, SPAN_MORTON_BITS, SPAN_MORTON_LIMIT,
  MEGAPLANCK_PLANCKS, MEGAPLANCK_BITS, MEGAPLANCK_METRES, MEGAPLANCK_PLANCK_CAPACITY,
  GIGAPLANCK_PLANCKS, GIGAPLANCK_BITS, GIGAPLANCK_METRES, GIGAPLANCK_PLANCK_CAPACITY,
  TARGET_FRAME_MS, WORLD_FLOOR_PLANCKS, WORLD_TOP_PLANCKS, SEA_LEVEL_PLANCKS
} from '../../src/engine/volumetric/constants.js';

test('spatial constants derive from one Planck edge and one power-of-two Span edge', () => {
  assert.ok(PLANCK_METRES > 0 && Number.isFinite(PLANCK_METRES));
  assert.equal(PLANCKS_PER_METRE, 1 / PLANCK_METRES);
  assert.equal(PLANCK_VOLUME_M3, PLANCK_METRES ** 3);
  assert.equal(SPAN_BITS, Math.log2(SPAN_PLANCKS));
  assert.equal(OCTREE_AXIS_FACTOR ** SPAN_BITS, SPAN_PLANCKS);
  assert.equal(SPAN_METRES, SPAN_PLANCKS * PLANCK_METRES);
  assert.equal(SPAN_PLANCK_CAPACITY, SPAN_PLANCKS ** 3);
  assert.equal(SPAN_OCTREE_DEPTH, SPAN_BITS);
  assert.equal(OCTREE_CHILDREN, OCTREE_AXIS_FACTOR ** 3);
  assert.equal(SPAN_MORTON_BITS, 3 * SPAN_BITS);
  assert.equal(SPAN_MORTON_LIMIT, OCTREE_CHILDREN ** SPAN_OCTREE_DEPTH);
  assert.equal(SPAN_MORTON_LIMIT, SPAN_PLANCK_CAPACITY);
  assert.ok(Number.isSafeInteger(SPAN_PLANCK_CAPACITY));

  assert.equal(MEGAPLANCK_PLANCKS, SPAN_PLANCKS ** 2);
  assert.equal(MEGAPLANCK_BITS, 2 * SPAN_BITS);
  assert.equal(MEGAPLANCK_METRES, MEGAPLANCK_PLANCKS * PLANCK_METRES);
  assert.equal(MEGAPLANCK_PLANCK_CAPACITY, BigInt(SPAN_PLANCKS) ** 6n);
  assert.equal(GIGAPLANCK_PLANCKS, SPAN_PLANCKS ** 3);
  assert.equal(GIGAPLANCK_BITS, 3 * SPAN_BITS);
  assert.equal(GIGAPLANCK_METRES, GIGAPLANCK_PLANCKS * PLANCK_METRES);
  assert.equal(GIGAPLANCK_PLANCK_CAPACITY, BigInt(SPAN_PLANCKS) ** 9n);
  assert.ok(MEGAPLANCK_PLANCK_CAPACITY > BigInt(Number.MAX_SAFE_INTEGER));
  assert.ok(GIGAPLANCK_PLANCK_CAPACITY > BigInt(Number.MAX_SAFE_INTEGER));
  assert.equal(SPATIAL.PLANCK_METRES, PLANCK_METRES);
  assert.equal(SPATIAL.SPAN_PLANCKS, SPAN_PLANCKS);
  assert.equal(SPATIAL.OCTREE_CHILDREN, OCTREE_CHILDREN);
});

test('display and world constants derive from their metric source settings', () => {
  assert.equal(TARGET_FRAME_MS, DISPLAY.TARGET_FRAME_MS);
  assert.equal(TARGET_FRAME_MS, 1000 / TARGET_FPS);
  assert.ok(TARGET_FPS > 0 && TARGET_FRAME_MS > 0);
  assert.ok(WORLD_FLOOR_METRES < WORLD_TOP_METRES);
  assert.ok(SEA_LEVEL_METRES >= WORLD_FLOOR_METRES && SEA_LEVEL_METRES <= WORLD_TOP_METRES);
  assert.deepEqual(WORLD_DATUM_METRES, {x: 0, y: 0, z: 0});
  assert.deepEqual(WORLD.WORLD_DATUM_METRES, WORLD_DATUM_METRES);
  assert.equal(WORLD_FLOOR_PLANCKS,
    Math.floor((WORLD_FLOOR_METRES - WORLD_DATUM_METRES.y) / PLANCK_METRES));
  assert.equal(WORLD_TOP_PLANCKS,
    Math.ceil((WORLD_TOP_METRES - WORLD_DATUM_METRES.y) / PLANCK_METRES));
  assert.equal(SEA_LEVEL_PLANCKS,
    Math.floor((SEA_LEVEL_METRES - WORLD_DATUM_METRES.y) / PLANCK_METRES));
  assert.ok(Number.isSafeInteger(WORLD_FLOOR_PLANCKS));
  assert.ok(Number.isSafeInteger(WORLD_TOP_PLANCKS));
  assert.ok(Number.isSafeInteger(SEA_LEVEL_PLANCKS));
  assert.ok(WORLD_FLOOR_PLANCKS < SEA_LEVEL_PLANCKS && SEA_LEVEL_PLANCKS < WORLD_TOP_PLANCKS);
});

test('constants records are frozen and complete', () => {
  assert.equal(CONSTANTS.spatial, SPATIAL);
  assert.equal(CONSTANTS.world, WORLD);
  assert.equal(CONSTANTS.display, DISPLAY);
  for (const record of [CONSTANTS, SPATIAL, WORLD, DISPLAY, WORLD_DATUM_METRES])
    assert.ok(Object.isFrozen(record));
  assert.throws(() => { CONSTANTS.spatial = null; }, TypeError);
  assert.throws(() => { SPATIAL.PLANCK_METRES = 1; }, TypeError);
  assert.throws(() => { WORLD.WORLD_DATUM_METRES.x = 1; }, TypeError);
});

test('alternate Planck scales propagate to every derived measurement', () => {
  const scale = PLANCK_METRES * 2;
  const alt = createConstants({planckMetres: scale});
  assert.equal(alt.spatial.PLANCK_METRES, scale);
  assert.equal(alt.spatial.PLANCKS_PER_METRE, 1 / scale);
  assert.equal(alt.spatial.PLANCK_VOLUME_M3, scale ** 3);
  assert.equal(alt.spatial.SPAN_METRES, SPAN_PLANCKS * scale);
  assert.equal(alt.spatial.MEGAPLANCK_METRES, MEGAPLANCK_PLANCKS * scale);
  assert.equal(alt.spatial.GIGAPLANCK_METRES, GIGAPLANCK_PLANCKS * scale);
  assert.equal(alt.spatial.SPAN_BITS, SPAN_BITS);
  assert.equal(alt.spatial.SPAN_PLANCK_CAPACITY, SPAN_PLANCK_CAPACITY);
  assert.equal(alt.world.WORLD_FLOOR_PLANCKS,
    Math.floor((WORLD_FLOOR_METRES - WORLD_DATUM_METRES.y) / scale));
  assert.equal(alt.world.WORLD_TOP_PLANCKS,
    Math.ceil((WORLD_TOP_METRES - WORLD_DATUM_METRES.y) / scale));
  assert.equal(alt.world.SEA_LEVEL_PLANCKS,
    Math.floor((SEA_LEVEL_METRES - WORLD_DATUM_METRES.y) / scale));
  assert.equal(alt.display.TARGET_FRAME_MS, TARGET_FRAME_MS);

  const fineScale = PLANCK_METRES / 4;
  const fine = createConstants({planckMetres: fineScale});
  assert.equal(fine.spatial.PLANCKS_PER_METRE, 1 / fineScale);
  assert.equal(fine.spatial.SPAN_METRES, SPAN_PLANCKS * fineScale);
  assert.equal(fine.world.WORLD_FLOOR_PLANCKS,
    Math.floor((WORLD_FLOOR_METRES - WORLD_DATUM_METRES.y) / fineScale));
  assert.equal(fine.world.WORLD_TOP_PLANCKS,
    Math.ceil((WORLD_TOP_METRES - WORLD_DATUM_METRES.y) / fineScale));
  assert.equal(fine.world.WORLD_FLOOR_PLANCKS, WORLD_FLOOR_PLANCKS * 4);
  assert.equal(fine.world.WORLD_TOP_PLANCKS, WORLD_TOP_PLANCKS * 4);

  assert.equal(PLANCK_METRES, SPATIAL.PLANCK_METRES, 'default constants stay unchanged');
  assert.equal(WORLD_FLOOR_PLANCKS, WORLD.WORLD_FLOOR_PLANCKS);
  assert.ok(Object.isFrozen(alt.spatial) && Object.isFrozen(alt.world) && Object.isFrozen(alt.display));
});

test('span edge must stay a power of two and fit safe integer capacity', () => {
  const doubled = createConstants({spanPlancks: SPAN_PLANCKS * 2});
  assert.equal(doubled.spatial.SPAN_BITS, SPAN_BITS + 1);
  assert.equal(doubled.spatial.SPAN_PLANCKS, SPAN_PLANCKS * 2);
  assert.equal(doubled.spatial.SPAN_PLANCK_CAPACITY, (SPAN_PLANCKS * 2) ** 3);
  for (const bad of [0, -SPAN_PLANCKS, 1, SPAN_PLANCKS + 1, NaN, Infinity, '1024', null])
    assert.throws(() => createConstants({spanPlancks: bad}), 'spanPlancks=' + String(bad));
  assert.throws(() => createConstants({spanPlancks: SPAN_PLANCKS + 0.5}), TypeError);
  assert.throws(() => createConstants({spanPlancks: SPAN_PLANCKS ** 2}), RangeError,
    'Span capacity must not exceed safe integers');
});

test('invalid settings are rejected instead of silently changed', () => {
  for (const bad of [0, -PLANCK_METRES, NaN, Infinity, -Infinity])
    assert.throws(() => createConstants({planckMetres: bad}), RangeError);
  for (const bad of ['0.01', true, {}, []])
    assert.throws(() => createConstants({planckMetres: bad}), TypeError);
  assert.throws(() => createConstants({planckMetres: Number.MIN_VALUE}), RangeError);
  assert.throws(() => createConstants({planckMetres: 1e300}), RangeError);
  for (const bad of [0, -TARGET_FPS, NaN, Infinity, '90'])
    assert.throws(() => createConstants({targetFps: bad}));
  assert.throws(() => createConstants({unknownSetting: 1}), TypeError);
  assert.throws(() => createConstants(null), TypeError);
  assert.throws(() => createConstants({worldDatumMetres: {x: 0, y: 0}}), TypeError);
  assert.throws(() => createConstants({worldDatumMetres: {x: 0, y: NaN, z: 0}}), RangeError);
  assert.throws(() => createConstants({worldDatumMetres: {x: 0, y: 0, z: 0, w: 0}}), TypeError);
  assert.throws(() => createConstants({worldTopMetres: WORLD_FLOOR_METRES}), RangeError);
  assert.throws(() => createConstants({seaLevelMetres: WORLD_TOP_METRES + 1}), RangeError);
  assert.throws(() => createConstants({worldFloorMetres: 'low'}), TypeError);
});
