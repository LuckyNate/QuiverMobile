import test from 'node:test';
import assert from 'node:assert/strict';
import {PER_METER, CHUNK, LIMIT} from '../../src/engine/core/planck.js';
import {
  PLANCK_EDGE, PLANCK_CENTIMETRES, CHUNK_PLANCKS, CHUNK_METRES, CHUNK_COLUMN_COUNT, FIRST_LAYER, LAST_LAYER,
  CHUNK_LAYER_COUNT, CLEAR_RADIUS, LOAD_RADIUS, LOAD_MARGIN, PREFETCH_RADIUS,
  LOAD_REACH_PLANCKS, PREFETCH_REACH_PLANCKS, PREFETCH_AHEAD_PLANCKS,
  MIST_NOISE_REACH, MIST_INNER, MIST_OUTER, MIST_WISP_AMPLITUDE,
  ANCHOR_WORDS, SLOT_TEXTURE_WIDTH, SLOT_TEXTURE_HEIGHT, SLOT_CAPACITY,
  GRASS_TINT_PLANCKS, GRASS_TINT_FREQUENCY, TerrainSpec
} from '../../src/engine/core/terrain-spec.js';

test('terrain spec constants keep the 10 cm / 10 m layout, wider mist band and GPU layout', () => {
  assert.equal(PER_METER, 10);
  assert.equal(PLANCK_EDGE, .1);
  assert.equal(PLANCK_CENTIMETRES, 10);
  assert.equal(CHUNK_PLANCKS, 100);
  assert.equal(CHUNK_METRES, 10);
  assert.equal(CHUNK_COLUMN_COUNT, 10000);
  assert.equal(FIRST_LAYER, -LIMIT / CHUNK);
  assert.equal(LAST_LAYER, LIMIT / CHUNK - 1);
  assert.equal(CHUNK_LAYER_COUNT, 2 * LIMIT / CHUNK);
  // The load circle and prefetch ring keep the settled radii.
  assert.equal(CLEAR_RADIUS, 5);
  assert.equal(LOAD_RADIUS, 10);
  assert.equal(LOAD_MARGIN, .75);
  assert.equal(PREFETCH_RADIUS, LOAD_RADIUS + CHUNK_METRES);
  assert.equal(LOAD_REACH_PLANCKS, (LOAD_RADIUS + LOAD_MARGIN) * PER_METER);
  assert.equal(PREFETCH_REACH_PLANCKS, (PREFETCH_RADIUS + LOAD_MARGIN) * PER_METER);
  assert.equal(PREFETCH_AHEAD_PLANCKS, 2 * PER_METER);
  // Mist stays outside the clear circle, fully opaque by the load circle and
  // over built terrain (reach = LOAD_RADIUS + LOAD_MARGIN).
  assert.equal(MIST_INNER - MIST_NOISE_REACH, CLEAR_RADIUS);
  assert.equal(MIST_OUTER + MIST_NOISE_REACH, LOAD_RADIUS);
  assert.ok(MIST_NOISE_REACH < LOAD_MARGIN);
  assert.equal(MIST_WISP_AMPLITUDE, 2 * MIST_NOISE_REACH);
  assert.ok(LOAD_RADIUS - CLEAR_RADIUS >= 5, 'mist band is at least 5 m wide');
  // GPU textures: anchor mask covers every layer level; slots per layer.
  assert.ok(ANCHOR_WORDS * 32 >= CHUNK_PLANCKS);
  assert.equal(SLOT_CAPACITY, SLOT_TEXTURE_WIDTH * SLOT_TEXTURE_HEIGHT);
  // Grass grain: one hash cell per Planck, so it scales with PER_METER.
  assert.equal(GRASS_TINT_PLANCKS, 1);
  assert.equal(GRASS_TINT_FREQUENCY, 10);
  assert.equal(GRASS_TINT_FREQUENCY, PER_METER / GRASS_TINT_PLANCKS);
  assert.equal(Object.isFrozen(TerrainSpec), true);
});
