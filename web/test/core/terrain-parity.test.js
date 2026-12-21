import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../../src/engine/core/world.js';
import {ElevationField} from '../../src/engine/core/elevation-field.js';
import {TerrainSource} from '../../src/engine/core/terrain-source.js';
import {WIDTH, CHUNK, LIMIT, PERIOD} from '../../src/engine/core/planck.js';
import {EARTH as LEGACY_EARTH, WIDTH as LEGACY_WIDTH, CHUNK as LEGACY_CHUNK} from '../../src/engine/space/mixel.js';
import {elevation as legacyElevation, makeTile, tileOccupied} from '../../src/engine/space/sandbox.js';

// Parity gate before any adapter replaces the working legacy terrain. The new
// elevation field, tile builder, tile roots and World install must agree with
// the shipped terrain (`elevation`, `makeTile`, `tileOccupied`) at every
// sampled Planck.

test('ElevationField matches the working legacy elevation at sampled columns', () => {
  const field = new ElevationField();
  let samples = 0;
  for (let z = -PERIOD; z <= 2 * PERIOD; z += 449) for (let x = -PERIOD; x <= 2 * PERIOD; x += 557) {
    assert.equal(field.height(x, z), legacyElevation(x, z), `elevation at (${x}, ${z})`);
    samples++;
  }
  for (const [x, z] of [[0, 0], [1, 0], [0, 1], [-1, -1], [PERIOD - 1, PERIOD - 1], [PERIOD, 0],
    [80, 40], [-80, -40], [5123, -4097], [WIDTH - 1, CHUNK - 1], [WIDTH, CHUNK], [CHUNK, CHUNK]])
    assert.equal(field.height(x, z), legacyElevation(x, z), `elevation at (${x}, ${z})`);
  assert.ok(samples > 3000);
});

test('new terrain tile heights match the working legacy tile over their shared columns', () => {
  const field = new ElevationField();
  const world = new World();
  const source = new TerrainSource({world, field});
  const tile = source.buildTile(0, 0);
  const legacy = makeTile(0, 0);
  assert.equal(tile.heights.length, WIDTH * CHUNK);
  assert.equal(legacy.heights.length, LEGACY_WIDTH * LEGACY_CHUNK);
  for (let z = 0; z < LEGACY_CHUNK; z++) for (let x = 0; x < LEGACY_WIDTH; x++)
    assert.equal(tile.heights[x + WIDTH * z], legacy.heights[x + LEGACY_WIDTH * z], `height at (${x}, ${z})`);
});

test('installed new terrain matches the working legacy tile occupancy at sampled Plancks', () => {
  const world = new World();
  const source = new TerrainSource({world});
  const tile = source.buildTile(0, 0);
  source.install(tile);
  const legacy = makeTile(0, 0);
  const earth = source.material;

  assert.equal(earth.color, LEGACY_EARTH.color);
  assert.equal(earth.roughness, LEGACY_EARTH.roughness);
  assert.equal(earth.metalness, LEGACY_EARTH.metalness);

  const extraY = [-LIMIT, -LIMIT + 1, -LIMIT / 2, -PERIOD / 4];
  const yStart = Math.max(-LIMIT, legacy.base - 2 * CHUNK);
  const yEnd = Math.min(LIMIT - 1, tile.top + CHUNK);
  let occupiedMismatches = 0, rootMismatches = 0, materialMismatches = 0, first = null;
  let checked = 0, solidSamples = 0;

  for (let x = 0; x < LEGACY_WIDTH; x += 3) for (let z = 0; z < LEGACY_CHUNK; z += 2) {
    for (let y = yStart; y <= yEnd; y++) {
      const expected = tileOccupied(legacy, x, y, z);
      const occupied = world.occupiedAt(x, y, z);
      const fromRoot = source.tileOccupied(tile, x, y, z);
      checked++;
      if (occupied !== expected) {
        occupiedMismatches++;
        first ??= {x, y, z, expected, occupied};
      }
      if (fromRoot !== expected) rootMismatches++;
      if (expected) {
        solidSamples++;
        if (world.materialAt(x, y, z) !== earth || world.occupantAt(x, y, z) !== earth) materialMismatches++;
      } else if (world.materialAt(x, y, z) !== null) materialMismatches++;
    }
    for (const y of extraY) {
      const expected = tileOccupied(legacy, x, y, z);
      assert.equal(world.occupiedAt(x, y, z), expected, `deep support parity at (${x}, ${y}, ${z})`);
      assert.equal(source.tileOccupied(tile, x, y, z), expected, `tile root parity at (${x}, ${y}, ${z})`);
      if (expected) {
        assert.equal(world.materialAt(x, y, z), earth);
        solidSamples++;
      }
    }
    assert.equal(world.occupiedAt(x, tile.top, z), false, 'above the built tile is empty');
    assert.equal(world.occupiedAt(x, LIMIT - 1, z), false, 'top of the world is empty');
    assert.equal(world.occupiedAt(x, LIMIT, z), false, 'outside the world is empty');
    assert.equal(world.occupiedAt(x, -LIMIT - 1, z), false, 'below the world is empty');
    assert.equal(tileOccupied(legacy, x, LIMIT, z), false);
    assert.equal(tileOccupied(legacy, x, -LIMIT - 1, z), false);
  }

  assert.equal(occupiedMismatches, 0, `World occupancy mismatch: ${JSON.stringify(first)}`);
  assert.equal(rootMismatches, 0, 'tile root query mismatch against legacy tile');
  assert.equal(materialMismatches, 0, 'every solid sample is shared earth; every empty sample has no material');
  assert.ok(solidSamples > 1000, 'parity sample includes real terrain solid');
  assert.ok(checked > 50000, 'parity sample covers the surface, support and air');
});
