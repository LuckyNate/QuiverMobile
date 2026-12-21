import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Material, MaterialRegistry, BUILTIN_MATERIALS, createMaterialRegistry
} from '../../src/engine/core/material.js';

test('Material is a frozen record with view and collision parameters', () => {
  const stone = new Material({id: 'stone', name: 'Stone', color: 0x808080, roughness: 0.7, metalness: 0.1, opacity: 1, density: 2500, hardness: 6, solid: true});
  assert.equal(stone.id, 'stone');
  assert.equal(stone.name, 'Stone');
  assert.equal(stone.color, 0x808080);
  assert.equal(stone.roughness, 0.7);
  assert.equal(stone.metalness, 0.1);
  assert.equal(stone.opacity, 1);
  assert.equal(stone.density, 2500);
  assert.equal(stone.hardness, 6);
  assert.equal(stone.solid, true);
  assert.ok(Object.isFrozen(stone));
  assert.equal(stone.toString(), 'MATERIAL(stone)');
});

test('Material applies defaults and rejects invalid parameters', () => {
  const plain = new Material({id: 'clay'});
  assert.equal(plain.name, 'clay');
  assert.equal(plain.color, 0xffffff);
  assert.equal(plain.roughness, 1);
  assert.equal(plain.metalness, 0);
  assert.equal(plain.opacity, 1);
  assert.equal(plain.density, 0);
  assert.equal(plain.hardness, 0);
  assert.equal(plain.solid, true);

  assert.throws(() => new Material({}), TypeError);
  assert.throws(() => new Material({id: ''}), TypeError);
  assert.throws(() => new Material({id: 'x', name: ''}), TypeError);
  assert.throws(() => new Material({id: 'x', color: -1}), RangeError);
  assert.throws(() => new Material({id: 'x', color: 0x1000000}), RangeError);
  assert.throws(() => new Material({id: 'x', color: 1.5}), RangeError);
  assert.throws(() => new Material({id: 'x', roughness: 1.1}), RangeError);
  assert.throws(() => new Material({id: 'x', metalness: -0.1}), RangeError);
  assert.throws(() => new Material({id: 'x', opacity: 2}), RangeError);
  assert.throws(() => new Material({id: 'x', density: -1}), RangeError);
  assert.throws(() => new Material({id: 'x', density: NaN}), RangeError);
  assert.throws(() => new Material({id: 'x', hardness: -1}), RangeError);
  assert.throws(() => new Material({id: 'x', solid: 'yes'}), TypeError);
});

test('MaterialRegistry registers unique ids and resolves them by key', () => {
  const registry = new MaterialRegistry();
  assert.equal(registry.size, 0);
  assert.equal(registry.get('earth'), null);
  assert.equal(registry.has('earth'), false);

  const earth = registry.register({id: 'earth', color: 0xad835f, solid: true});
  assert.ok(earth instanceof Material);
  assert.equal(registry.size, 1);
  assert.equal(registry.has('earth'), true);
  assert.equal(registry.get('earth'), earth);
  assert.equal(registry.get('unknown'), null);
  assert.throws(() => registry.register({id: 'earth'}), /already registered/);

  const stone = new Material({id: 'stone', hardness: 6});
  assert.equal(registry.register(stone), stone);
  assert.equal(registry.registerAll([{id: 'sand'}, {id: 'gravel'}]).size, 4);
  assert.deepEqual(registry.ids(), ['earth', 'stone', 'sand', 'gravel']);
  assert.deepEqual(registry.list(), [earth, stone, ...registry.list().slice(2)]);
  assert.equal(registry.list().length, 4);
});

test('the default registry holds the built-in earth and water records', () => {
  assert.equal(BUILTIN_MATERIALS.length, 2);
  assert.ok(Object.isFrozen(BUILTIN_MATERIALS));
  const registry = createMaterialRegistry();
  assert.deepEqual(registry.ids(), ['earth', 'water']);
  const earth = registry.get('earth');
  const water = registry.get('water');
  assert.equal(earth.solid, true);
  assert.equal(water.solid, false);
  assert.equal(earth.color, 0xad835f);
  assert.equal(water.color, 0x2a8fb0);
  assert.equal(water.opacity, 0.78);
  assert.equal(water.density, 1000);
  assert.equal(water.roughness, 0.22);
  assert.equal(earth.roughness, 0.88);
  const second = createMaterialRegistry();
  assert.notEqual(second.get('earth'), earth, 'each world gets its own registry');
  assert.deepEqual(second.get('earth'), earth);
  assert.equal(second.get('air'), null, 'empty space has no material');
});
