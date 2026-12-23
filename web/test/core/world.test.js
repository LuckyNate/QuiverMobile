import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../../src/engine/core/world.js';
import {MaterialRegistry} from '../../src/engine/core/material.js';
import {Mixel} from '../../src/engine/core/mixel.js';
import {Partition} from '../../src/engine/core/octree.js';
import {PERIOD} from '../../src/engine/core/planck.js';

test('a new World owns one empty partition and the built-in materials', () => {
  const world = new World();
  assert.ok(world.partition instanceof Partition);
  assert.equal(world.chunkCount, 0);
  assert.equal(world.mixelCount, 0);
  assert.equal(world.mixels.size, 0);
  assert.equal(world.materials.get('earth').id, 'earth');
  assert.equal(world.materials.get('water').id, 'water');
  assert.equal(world.occupiedAt(0, 0, 0), false);
  assert.equal(world.materialAt(0, 0, 0), null);
  assert.throws(() => new World({materials: {}}), TypeError);
  assert.throws(() => new World({partition: {}}), TypeError);
});

test('World queries delegate to the shared partition and resolve registry materials', () => {
  const materials = new MaterialRegistry([{id: 'earth', color: 0xad835f, density: 1600, solid: true}]);
  const world = new World({materials});
  const earth = materials.get('earth');
  const m = new Mixel(69, 16, 27, 3, 2, 4, earth);
  world.addMixel(m);

  assert.equal(world.mixelCount, 1);
  assert.equal(world.mixels.has(m), true);
  assert.equal(world.occupiedAt(69, 16, 27), true);
  assert.equal(world.mixelAt(70, 17, 30), m);
  assert.equal(world.occupantAt(70, 17, 30), earth);
  assert.equal(world.materialAt(70, 17, 30), earth, 'canonical registry record');
  assert.equal(world.planck(70, 17, 30).occupied, true);
  assert.equal(world.planck(70, 17, 30).occupant(), earth);
  assert.equal(world.chunk(Math.floor(69 / 8), Math.floor(16 / 8), Math.floor(27 / 8)).mixels.has(m), true);

  assert.equal(world.occupiedAt(72, 17, 30), false);
  assert.equal(world.materialAt(72, 17, 30), null);

  world.clear();
  assert.equal(world.mixelCount, 0);
  assert.equal(world.occupiedAt(69, 16, 27), false);
});

test('World.materialAt resolves ids and registered records, and keeps unknown occupants', () => {
  const materials = new MaterialRegistry([{id: 'stone', hardness: 6}, {id: 'water', density: 1000, solid: false}]);
  const world = new World({materials});
  const stone = materials.get('stone');
  const water = materials.get('water');
  const custom = {kind: 'custom', strength: 3};

  world.addMixel(new Mixel(0, 0, 0, 1, 1, 1, 'water'));
  world.addMixel(new Mixel(2, 0, 0, 1, 1, 1, stone));
  world.addMixel(new Mixel(4, 0, 0, 1, 1, 1, {id: 'stone'}));
  world.addMixel(new Mixel(6, 0, 0, 1, 1, 1, custom));
  world.addMixel(new Mixel(8, 0, 0, 1, 1, 1, {id: 'unregistered'}));

  assert.equal(world.occupantAt(0, 0, 0), 'water');
  assert.equal(world.materialAt(0, 0, 0), water, 'string id resolves through the registry');
  assert.equal(world.materialAt(2, 0, 0), stone, 'registered occupant returns the registry record');
  assert.equal(world.materialAt(4, 0, 0), stone, 'record with a registered id resolves to that record');
  assert.equal(world.materialAt(6, 0, 0), custom, 'unknown occupant is returned unchanged');
  assert.equal(world.materialAt(8, 0, 0).id, 'unregistered');
  assert.equal(world.materialAt(9, 0, 0), null);
});

test('Worlds do not share partitions or material registries', () => {
  const a = new World();
  const b = new World();
  a.addMixel(new Mixel(PERIOD - 2, 0, 0, 2, 1, 1, a.materials.get('earth')));
  assert.equal(a.occupiedAt(-2, 0, 0), true);
  assert.equal(b.occupiedAt(-2, 0, 0), false);
  assert.equal(b.mixelCount, 0);
  assert.notEqual(a.materials, b.materials);
  assert.notEqual(a.partition, b.partition);
});

test('World.topOccupiedAt answers column solidity from the shared partition', () => {
  const world = new World();
  const earth = world.materials.get('earth');
  assert.equal(world.topOccupiedAt(0, 0), null);
  world.addMixel(new Mixel(PERIOD - 2, 5, 1, 2, 4, 1, earth));
  assert.equal(world.topOccupiedAt(PERIOD - 1, 1), 8);
  assert.equal(world.topOccupiedAt(-1, 1), 8, 'wraps X to the same stored column');
  assert.equal(world.topOccupiedAt(-1, 1, 6), 6);
  assert.equal(world.topOccupiedAt(0, 1), null);
});

test('World.topSolidAt resolves the registry and ignores non-solid water', () => {
  const world = new World();
  const earth = world.materials.get('earth');
  const water = world.materials.get('water');
  world.addMixel(new Mixel(0, -5, 0, 2, 5, 2, earth));
  world.addMixel(new Mixel(0, 0, 0, 2, 3, 2, water));
  assert.equal(world.topOccupiedAt(0, 0), 2);
  assert.equal(world.topSolidAt(0, 0), -1, 'ground is below the water column');
  assert.equal(world.topSolidAt(1, 1, -2), -2);

  world.addMixel(new Mixel(5, -5, 0, 1, 3, 1, 'water'));
  assert.equal(world.topOccupiedAt(5, 0), -3);
  assert.equal(world.topSolidAt(5, 0), null, 'a string id resolves through the registry');
  assert.equal(world.topSolidAt(6, 0), null);
});

test('World stores every full Mixel, including hidden matter, and never skips records', () => {
  const world = new World();
  const water = world.materials.get('water');
  const core = new Mixel(1, 1, 1, 1, 1, 1, water);
  const skin = [
    new Mixel(0, 0, 0, 1, 3, 3, water), new Mixel(2, 0, 0, 1, 3, 3, water),
    new Mixel(1, 0, 0, 1, 1, 3, water), new Mixel(1, 2, 0, 1, 1, 3, water),
    new Mixel(1, 1, 0, 1, 1, 1, water), new Mixel(1, 1, 2, 1, 1, 1, water)
  ];
  world.addMixel(core).addMixels(skin);
  assert.equal(world.mixelCount, 7);
  assert.equal(world.mixels.has(core), true);
  assert.equal(world.materialAt(1, 1, 1), water);
  const before = [...world.mixels];
  world.materialAt(1, 1, 1);
  world.occupiedAt(1, 1, 1);
  assert.deepEqual([...world.mixels], before, 'queries never edit stored records');
});
