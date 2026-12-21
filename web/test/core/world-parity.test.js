import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../../src/engine/core/world.js';
import {Mixel} from '../../src/engine/core/mixel.js';
import {EARTH as LEGACY_EARTH, WIDTH as LEGACY_WIDTH, CHUNK as LEGACY_CHUNK} from '../../src/engine/space/mixel.js';
import {WATER as LEGACY_WATER, makeTile, tileOccupied} from '../../src/engine/space/sandbox.js';

// Parity gate before any adapter replaces the working legacy path. The new
// registry and World must agree with the shipped sandbox palette and with the
// shipped terrain tile occupancy at every sampled Planck.

test('built-in earth and water records match the working sandbox palette', () => {
  const world = new World();
  const earth = world.materials.get('earth');
  const water = world.materials.get('water');
  assert.equal(earth.color, LEGACY_EARTH.color);
  assert.equal(earth.roughness, LEGACY_EARTH.roughness);
  assert.equal(earth.metalness, LEGACY_EARTH.metalness);
  assert.equal(earth.opacity, 1, 'legacy earth is opaque');
  assert.equal(earth.solid, true);

  assert.equal(water.color, LEGACY_WATER.color);
  assert.equal(water.roughness, LEGACY_WATER.roughness);
  assert.equal(water.metalness, LEGACY_WATER.metalness);
  assert.equal(water.opacity, LEGACY_WATER.opacity);
  assert.equal(water.solid, false);
});

test('World occupancy matches a working legacy terrain tile at every sampled Planck', () => {
  const tile = makeTile(0, 0);
  assert.ok(tile.high > tile.base, 'tile has a solid range');
  const world = new World();
  const earth = world.materials.get('earth');
  const x0 = tile.i * LEGACY_WIDTH, z0 = tile.k * LEGACY_CHUNK;
  let records = 0, volume = 0;
  for (const layer of tile.layers) {
    const r = layer.records;
    for (let j = 0; j < r.length; j += 6) {
      world.addMixel(new Mixel(x0 + r[j], layer.base + r[j + 1], z0 + r[j + 2], r[j + 3], r[j + 4], r[j + 5], earth));
      records++;
      volume += r[j + 3] * r[j + 4] * r[j + 5];
    }
  }
  assert.equal(world.mixelCount, records, 'every legacy record installs as one stored Mixel');
  assert.ok(records > 0 && volume > 0);

  let mismatches = 0, materialMismatches = 0, first = null, solidSamples = 0;
  for (let x = 0; x < LEGACY_WIDTH; x += 3) for (let z = 0; z < LEGACY_CHUNK; z += 2) {
    for (let y = tile.base; y <= tile.high; y++) {
      const legacy = tileOccupied(tile, x, y, z);
      const wx = x0 + x, wz = z0 + z;
      const occupied = world.occupiedAt(wx, y, wz);
      if (occupied !== legacy) {
        mismatches++;
        first ??= {x: wx, y, z: wz, legacy, occupied};
      }
      if (legacy) {
        solidSamples++;
        if (world.occupantAt(wx, y, wz) !== earth || world.materialAt(wx, y, wz) !== earth) materialMismatches++;
      } else if (world.occupantAt(wx, y, wz) !== null) materialMismatches++;
    }
  }
  assert.equal(mismatches, 0, `occupancy mismatch: ${JSON.stringify(first)}`);
  assert.equal(materialMismatches, 0, 'solid samples resolve the shared earth record; empty samples have no occupant');
  assert.ok(solidSamples > 1000, 'parity sample includes real terrain solid');
  assert.equal(world.materialAt(0, tile.high, 0), null, 'above the terrain height no Planck is occupied');
});
