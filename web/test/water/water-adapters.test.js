import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../../src/engine/core/world.js';
import {MaterialRegistry} from '../../src/engine/core/material.js';
import {Mixel} from '../../src/engine/core/mixel.js';
import {LIMIT, PERIOD, ROOT, WIDTH, tileHash} from '../../src/engine/core/planck.js';
import {Player} from '../../src/engine/play/player.js';
import {WaterSettings, WATER_DEFAULTS} from '../../src/engine/water/settings.js';
import {SurfaceSolver} from '../../src/engine/water/surface-solver.js';
import {WaterVolume, waterAddress} from '../../src/engine/water/water-volume.js';
import {WetPlanckPublisher} from '../../src/engine/water/wet-plancks.js';

const TILE = Object.freeze({i: 0, k: 0, x: 0, z: 0});

// Ground above sea level (floor 10), a shelf at floor -10, a deep basin at
// floor -20 and a shallow basin at floor -15. The ground and the shelf start
// of tile (0, 0); the basins sit nearby for the world queries.
function basinWorld() {
  const world = new World();
  const earth = world.materials.get('earth');
  world.addMixel(new Mixel(0, 0, 0, 4, 10, ROOT, earth));
  world.addMixel(new Mixel(8, -20, 0, 8, 10, 2 * ROOT, earth));
  world.addMixel(new Mixel(20, -30, 10, 4, 10, 4, earth));
  world.addMixel(new Mixel(24, -25, 10, 4, 10, 4, earth));
  return world;
}

const sumVolume = mixels => mixels.reduce((n, m) => n + m.w * m.h * m.l, 0);

test('WaterSettings defaults, freezes and validates its values', () => {
  const settings = new WaterSettings();
  assert.equal(settings.seaLevel, 0);
  assert.equal(settings.wetThreshold, 1e-7);
  assert.equal(WATER_DEFAULTS.seaLevel, 0);
  assert.ok(Object.isFrozen(settings));
  assert.ok(Object.isFrozen(WATER_DEFAULTS));
  const custom = new WaterSettings({seaLevel: -20, wetThreshold: 0.5});
  assert.equal(custom.seaLevel, -20);
  assert.equal(custom.wetThreshold, 0.5);
  assert.throws(() => new WaterSettings({seaLevel: 0.5}), RangeError);
  assert.throws(() => new WaterSettings({seaLevel: -LIMIT}), RangeError);
  assert.throws(() => new WaterSettings({seaLevel: LIMIT}), RangeError);
  assert.throws(() => new WaterSettings({wetThreshold: -1}), RangeError);
  assert.throws(() => new WaterSettings({wetThreshold: NaN}), RangeError);
});

test('SurfaceSolver gives one integer surface Planck per column from World solid ground', () => {
  const world = basinWorld();
  const solver = new SurfaceSolver({world});
  assert.equal(solver.floor(10, 10), -10);
  assert.equal(solver.surface(10, 10), 0);
  assert.deepEqual(solver.wetRange(10, 10), {floor: -10, top: 0});
  assert.equal(solver.wet(10, -10, 10), true, 'lowest wet Planck');
  assert.equal(solver.wet(10, -1, 10), true, 'highest wet Planck');
  assert.equal(solver.wet(10, 0, 10), false, 'sea level is exclusive');
  assert.equal(solver.wet(10, -11, 10), false, 'solid terrain is not wet');
  assert.equal(solver.wet(20, -20, 10), true);
  assert.equal(solver.wet(20, -21, 10), false);
  assert.equal(solver.floor(0, 0), 10);
  assert.equal(solver.surface(0, 0), 10, 'ground above sea level stays dry');
  assert.equal(solver.wetRange(0, 0), null);
  assert.equal(solver.wet(0, 5, 0), false);
  assert.equal(solver.floor(100, 0), -LIMIT, 'empty column');
  assert.equal(solver.surface(100, 0), -LIMIT);
  assert.equal(solver.wetRange(100, 0), null);
  assert.equal(solver.wet(100, -5, 0), false, 'empty columns are not filled');
  assert.equal(solver.floor(10 + PERIOD, 10 - PERIOD), -10, 'columns wrap periodically');
  assert.equal(solver.surface(-PERIOD + 10, 10), 0);

  const low = new SurfaceSolver({world, settings: new WaterSettings({seaLevel: -15})});
  assert.equal(low.surface(10, 10), -10, 'floor above sea level stays dry');
  assert.equal(low.wetRange(10, 10), null);
  assert.equal(low.wet(10, -10, 10), false);
  assert.equal(low.surface(24, 10), -15, 'floor equal to sea level is dry');
  assert.equal(low.wet(24, -15, 10), false);
  assert.equal(low.wetRange(24, 10), null);
  assert.equal(low.surface(20, 10), -15);
  assert.equal(low.wet(20, -15, 10), false, 'sea level is exclusive');
  assert.equal(low.wet(20, -16, 10), true);
  assert.equal(low.wet(20, -20, 10), true);
  assert.equal(low.wet(20, -21, 10), false);
  assert.equal(low.wet(20, -14, 10), false);
  assert.equal(low.surface(0, 0), 10);
  assert.equal(low.wetRange(0, 0), null);

  const high = new SurfaceSolver({world, settings: new WaterSettings({seaLevel: 5})});
  assert.equal(high.surface(10, 10), 5);
  assert.equal(high.wet(10, 4, 10), true);
  assert.equal(high.wet(10, 5, 10), false);
  assert.equal(high.wetRange(0, 0), null, 'floor 10 is above sea level 5');

  assert.throws(() => new SurfaceSolver(), TypeError);
  assert.throws(() => new SurfaceSolver({world: {}}), TypeError);
  assert.throws(() => new SurfaceSolver({world, settings: {}}), TypeError);
});

test('WaterVolume answers the passive water interface and tracks core tile dirty hashes', () => {
  const world = basinWorld();
  const volume = new WaterVolume({world});
  assert.equal(volume.floor(10, 10), -10);
  assert.equal(volume.surface(10, 10), 0);
  assert.equal(volume.amount(10, -10, 10), 1);
  assert.equal(volume.amount(10, -1, 10), 1);
  assert.equal(volume.amount(10, 0, 10), 0);
  assert.equal(volume.amount(10, -11, 10), 0);
  assert.equal(volume.occupied(10, -5, 10), true);
  assert.equal(volume.occupied(10, 0, 10), false);
  assert.equal(volume.occupied(10, -11, 10), false);
  assert.equal(volume.occupied(0, 5, 0), false);
  assert.equal(volume.amount(0, 9, 0), 0);
  assert.equal(volume.occupied(100, -5, 0), false);
  assert.equal(volume.amount(100, -5, 0), 0);
  assert.equal(volume.amount(10, LIMIT, 10), 0);
  assert.equal(volume.amount(10, -LIMIT, 10), 0);
  assert.equal(volume.occupied(PERIOD + 10, -5, PERIOD + 10), true);
  assert.equal(volume.occupied(10 - PERIOD, -5, 10), true);
  assert.equal(volume.baseline(10, -5, 10), 1);
  assert.equal(volume.baseline(10, 0, 10), 0);
  assert.equal(volume.baseline(0, 0, 0), 0);
  assert.equal(volume.baseline(100, 0, 0), 0);
  assert.equal(volume.amount(10, -5, 10, -10), 1);
  assert.equal(volume.amount(10, -10, 10, -12), 1);
  assert.equal(volume.occupied(10, -12, 10, -12), true, 'surface comes from floor');
  assert.equal(volume.occupied(10, -13, 10, -12), false);

  assert.ok(volume.changes instanceof Map);
  assert.equal(volume.changes.size, 0, 'passive volume has no deviations');
  assert.ok(volume.dirty instanceof Set);
  assert.equal(volume.dirty.size, 0);
  volume.invalidate(10, -5);
  const lowTile = tileHash(0, -1);
  assert.deepEqual([...volume.dirty], [lowTile]);
  volume.invalidate(12, -3);
  volume.invalidate(10, -5);
  assert.equal(volume.dirty.size, 1, 'dirty set holds one hash per core tile');
  volume.invalidate(WIDTH + 10, 5);
  assert.equal(volume.dirty.has(tileHash(1, 0)), true);
  volume.invalidate(10, ROOT + 5);
  assert.equal(volume.dirty.has(tileHash(0, 1)), true);

  const custom = new WaterVolume({world, settings: new WaterSettings({seaLevel: -15})});
  assert.equal(custom.surface(10, 10), -10);
  assert.equal(custom.occupied(10, -15, 10), false);
  assert.equal(custom.occupied(10, -10, 10), false);
  assert.equal(custom.surface(24, 10), -15);
  assert.equal(custom.occupied(24, -15, 10), false);
  assert.equal(custom.surface(20, 10), -15);
  assert.equal(custom.occupied(20, -15, 10), false, 'sea level is exclusive');
  assert.equal(custom.occupied(20, -16, 10), true);
  assert.equal(custom.occupied(20, -20, 10), true);
  assert.equal(custom.occupied(20, -21, 10), false);
  assert.equal(custom.changes.size, 0);

  assert.equal(waterAddress(5, -3, 7), waterAddress(5, -3, 7));
  assert.equal(waterAddress(5 - PERIOD, -3, 7), waterAddress(5, -3, 7));
  assert.equal(waterAddress(5, -3, 7 + PERIOD), waterAddress(5, -3, 7));
  assert.notEqual(waterAddress(5, -3, 7), waterAddress(5, -2, 7));

  assert.throws(() => new WaterVolume(), TypeError);
  assert.throws(() => new WaterVolume({world: {}}), TypeError);
  assert.throws(() => new WaterVolume({world, settings: {}}), TypeError);
});

test('WetPlanckPublisher packs wet Plancks into full water Mixels in the shared World', () => {
  const world = basinWorld();
  const earth = world.materials.get('earth');
  const water = world.materials.get('water');
  const terrainMixels = world.mixelCount;
  const terrainChunks = world.chunkCount;
  const volume = new WaterVolume({world});
  const publisher = new WetPlanckPublisher({world, volume});

  const mixels = publisher.publish(TILE);
  assert.ok(mixels.length > 0);
  assert.equal(publisher.mixelCount, mixels.length);
  assert.equal(world.mixelCount, terrainMixels + mixels.length);
  // 64 shelf columns (8 x 8) in tile (0, 0), each 10 Plancks deep.
  assert.equal(sumVolume(mixels), 64 * 10);
  for (const m of mixels) {
    assert.equal(m.occupant, water, 'water Mixels use the shared water material');
    assert.equal(m.occupant.solid, false);
    assert.equal(world.mixels.has(m), true);
    assert.equal(m.x >= 0 && m.z >= 0 && m.maxX <= WIDTH && m.maxZ <= ROOT, true);
    assert.equal(m.y >= -20 && m.maxY <= 0, true);
  }
  assert.equal(volume.dirty.has(tileHash(0, 0)), true);
  for (const [di, dk] of [[-1, 0], [1, 0], [0, -1], [0, 1]])
    assert.equal(volume.dirty.has(tileHash(di, dk)), true, `neighbour ${di},${dk} dirty`);

  // Every cell in tile (0, 0) matches floor -> water -> air, and terrain is unchanged.
  for (let z = 0; z < ROOT; z++) for (let x = 0; x < WIDTH; x++) {
    const floor = volume.floor(x, z);
    if (floor === -LIMIT) {
      for (const y of [-20, -10, -1, 0, 5]) {
        assert.equal(world.occupiedAt(x, y, z), false);
        assert.equal(world.materialAt(x, y, z), null);
      }
      continue;
    }
    const top = volume.surface(x, z);
    for (let y = floor - 1; y <= top + 1; y++) {
      if (y < floor) {
        assert.equal(world.materialAt(x, y, z), earth, `terrain at ${x},${y},${z}`);
      } else if (y < top) {
        assert.equal(world.materialAt(x, y, z), water, `water at ${x},${y},${z}`);
      } else {
        assert.equal(world.occupiedAt(x, y, z), false, `air at ${x},${y},${z}`);
        assert.equal(world.materialAt(x, y, z), null);
      }
    }
  }

  // Water shares the tree but is not ground: physical solidity skips it.
  assert.equal(world.topOccupiedAt(10, 5), -1);
  assert.equal(world.topSolidAt(10, 5), -11);
  assert.equal(world.topSolidAt(20, 10), -21);
  assert.equal(world.topSolidAt(0, 0), 9);
  const player = new Player({world});
  assert.equal(player.column(10, 5), -10, 'player stands on the bed under water');
  assert.equal(player.column(0, 0), 10);

  // Publishing the same tile again is idempotent and does not duplicate Mixels.
  const before = world.mixelCount;
  assert.equal(publisher.publish(TILE), mixels);
  assert.equal(world.mixelCount, before);
  assert.equal(publisher.published.size, 1);

  volume.dirty.clear();
  assert.equal(publisher.remove(TILE), true);
  assert.equal(publisher.remove(TILE), false);
  assert.equal(world.mixelCount, terrainMixels, 'only terrain Mixels remain');
  assert.equal(world.chunkCount, terrainChunks, 'water-only chunks are gone');
  assert.equal(publisher.mixelCount, 0);
  assert.equal(publisher.published.size, 0);
  assert.equal(volume.dirty.has(tileHash(0, 0)), true);
  for (const [di, dk] of [[-1, 0], [1, 0], [0, -1], [0, 1]])
    assert.equal(volume.dirty.has(tileHash(di, dk)), true, `removed neighbour ${di},${dk} dirty`);
  assert.equal(world.materialAt(10, -5, 5), null);
  assert.equal(world.materialAt(10, -11, 5), earth);
  assert.equal(world.topSolidAt(10, 5), -11);

  // Remove by tile hash.
  publisher.publish(TILE);
  volume.dirty.clear();
  assert.equal(publisher.remove(tileHash(0, 0)), true);
  assert.equal(world.materialAt(10, -5, 5), null);
  assert.equal(volume.dirty.has(tileHash(0, 0)), true);
});

test('WetPlanckPublisher emits one full Mixel for a tile-wide uniform wet layer', () => {
  const world = new World();
  const earth = world.materials.get('earth');
  world.addMixel(new Mixel(0, -100, 0, WIDTH, 10, ROOT, earth));
  const volume = new WaterVolume({world});
  const publisher = new WetPlanckPublisher({world, volume, materialId: 'water'});
  const mixels = publisher.publish(TILE);
  assert.ok(mixels.length >= 2);
  const full = mixels.find(m => m.y === -ROOT && m.maxY === 0);
  assert.ok(full, 'layer -8..-1 is one full Mixel');
  assert.equal(full.w, WIDTH);
  assert.equal(full.h, ROOT);
  assert.equal(full.l, ROOT);
  assert.equal(full.x, 0);
  assert.equal(full.z, 0);
  assert.equal(sumVolume(mixels), WIDTH * ROOT * 90);
  assert.equal(world.materialAt(0, -1, 0), world.materials.get('water'));
  assert.equal(world.materialAt(0, -90, 0), world.materials.get('water'));
  assert.equal(world.materialAt(0, -91, 0), earth);
  assert.equal(world.topSolidAt(0, 0), -91);
  assert.equal(world.topOccupiedAt(0, 0), -1);
  publisher.dispose();
  assert.equal(world.mixelCount, 1);
  assert.equal(world.materialAt(0, -1, 0), null);
});

test('WetPlanckPublisher follows streamer changes, handles dry tiles, dispose and validation', () => {
  const world = basinWorld();
  const terrainMixels = world.mixelCount;
  const volume = new WaterVolume({world});
  const publisher = new WetPlanckPublisher({world, volume});
  const wet = TILE;
  const dry = {i: 1, k: 0, x: WIDTH, z: 0};
  const id = tileHash(0, 0);

  assert.equal(publisher.apply([{type: 'add', tile: dry}]), true);
  assert.equal(publisher.published.size, 1);
  assert.equal(world.mixelCount, terrainMixels, 'dry tiles publish no Mixels');
  assert.equal(publisher.buildTile(dry).length, 0);
  assert.equal(volume.dirty.has(tileHash(1, 0)), true);
  assert.equal(publisher.remove(dry), true);
  assert.equal(world.mixelCount, terrainMixels);

  assert.equal(publisher.apply([{type: 'remove', id}]), false, 'remove of an unknown tile');
  assert.equal(publisher.apply([{type: 'add', tile: wet}]), true);
  assert.ok(world.mixelCount > terrainMixels);
  assert.equal(publisher.apply([{type: 'add', tile: wet}]), true);
  assert.equal(publisher.published.size, 1, 'duplicate add keeps one published record');
  volume.dirty.clear();
  assert.equal(publisher.apply([{type: 'remove', tile: wet}]), true);
  assert.equal(world.mixelCount, terrainMixels);
  assert.equal(volume.dirty.has(id), true);

  publisher.apply([{type: 'add', tile: wet}]);
  volume.dirty.clear();
  assert.equal(publisher.apply([{type: 'remove', id}]), true, 'remove by core hash');
  assert.equal(world.mixelCount, terrainMixels);
  assert.equal(volume.dirty.has(id), true);

  publisher.publish(wet);
  publisher.apply([{type: 'add', tile: dry}]);
  publisher.dispose();
  assert.equal(publisher.published.size, 0);
  assert.equal(publisher.mixelCount, 0);
  assert.equal(world.mixelCount, terrainMixels);

  // buildTile does not touch the World.
  const built = publisher.buildTile(wet);
  assert.ok(built.length > 0);
  assert.equal(world.mixelCount, terrainMixels);

  assert.throws(() => new WetPlanckPublisher(), TypeError);
  assert.throws(() => new WetPlanckPublisher({world}), TypeError);
  assert.throws(() => new WetPlanckPublisher({world, volume: {}}), TypeError);
  const earthOnly = new MaterialRegistry([{id: 'earth', color: 0xad835f, density: 1600, solid: true}]);
  assert.throws(() => new WetPlanckPublisher({
    world: {materials: earthOnly, addMixels() {}, removeMixels() {}}, volume
  }), /not registered/);
  assert.throws(() => publisher.buildTile({i: 0, k: 0}), TypeError);
  assert.throws(() => publisher.buildTile({i: 0.5, k: 0, x: 0, z: 0}), TypeError);

  const noWater = new World({materials: new MaterialRegistry([{id: 'earth', color: 0xad835f, density: 1600, solid: true}])});
  assert.throws(() => new WetPlanckPublisher({world: noWater, volume: new WaterVolume({world: noWater})}), /not registered/);
});
