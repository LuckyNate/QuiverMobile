import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {World} from '../../src/engine/core/world.js';
import {Mixel} from '../../src/engine/core/mixel.js';
import {WaterVolume} from '../../src/engine/water/water-volume.js';
import {WaterSettings} from '../../src/engine/water/settings.js';
import {traceWaterColumns} from '../../src/engine/water/water-ray.js';
import {Inspector} from '../../src/engine/view/inspector.js';
import {LIMIT, PERIOD, wrap} from '../../src/engine/core/planck.js';

// Reference Planck-by-Planck DDA over all wet cells of a column water volume.
function referenceWaterRay(volume, origin, direction, {start = 0, reach = Infinity} = {}) {
  const len = Math.hypot(direction.x, direction.y, direction.z);
  const dx = direction.x / len, dy = direction.y / len, dz = direction.z / len;
  let tStart = start, tEnd = reach;
  if (dy !== 0) {
    let y0 = (-LIMIT - origin.y) / dy, y1 = (LIMIT - origin.y) / dy;
    if (y0 > y1) { const swap = y0; y0 = y1; y1 = swap; }
    tStart = Math.max(tStart, y0);
    tEnd = Math.min(tEnd, y1);
  } else if (origin.y < -LIMIT || origin.y >= LIMIT) return null;
  if (!(tStart < tEnd)) return null;
  const px = origin.x + dx * tStart, py = origin.y + dy * tStart, pz = origin.z + dz * tStart;
  let ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
  const sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz);
  const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
  const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity;
  const tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : Infinity;
  let tMaxX = dx > 0 ? (ix + 1 - origin.x) / dx : dx < 0 ? (ix - origin.x) / dx : Infinity;
  let tMaxY = dy > 0 ? (iy + 1 - origin.y) / dy : dy < 0 ? (iy - origin.y) / dy : Infinity;
  let tMaxZ = dz > 0 ? (iz + 1 - origin.z) / dz : dz < 0 ? (iz - origin.z) / dz : Infinity;
  let t = tStart;
  for (;;) {
    if (iy < -LIMIT || iy >= LIMIT) return null;
    const x = wrap(ix, PERIOD), z = wrap(iz, PERIOD);
    if (volume.occupied(x, iy, z)) return {x, y: iy, z, distance: t};
    let next = tMaxX, axis = 0;
    if (tMaxY < next) { next = tMaxY; axis = 1; }
    if (tMaxZ < next) { next = tMaxZ; axis = 2; }
    if (!Number.isFinite(next)) return null;
    t = next;
    if (t >= tEnd) return null;
    if (axis === 0) { ix += sx; tMaxX += tDeltaX; }
    else if (axis === 1) { iy += sy; tMaxY += tDeltaY; }
    else { iz += sz; tMaxZ += tDeltaZ; }
  }
}

function oceanWorld() {
  const world = new World();
  const earth = world.materials.get('earth');
  // Bed fills y [-20, -11): solid top -11, floor -10, sea level 0, water [-10, -1).
  world.addMixel(new Mixel(0, -20, 0, 32, 10, 32, earth));
  // Land above sea level: floor 4, dry.
  world.addMixel(new Mixel(40, 0, 0, 8, 4, 8, earth));
  return world;
}

test('WaterVolume.raycast walks columns and returns the first wet Planck', () => {
  const volume = new WaterVolume({world: oceanWorld(), settings: new WaterSettings({seaLevel: 0})});

  const down = volume.raycast({x: 5.5, y: 50.5, z: 7.5}, {x: 0, y: -1, z: 0}, {reach: 100});
  assert.ok(down);
  assert.deepEqual([down.x, down.y, down.z], [5, -1, 7]);
  assert.ok(Math.abs(down.distance - 50.5) < 1e-4);
  assert.equal(down.amount, 1);

  // A ray inside the water body starts on its first wet cell.
  const inside = volume.raycast({x: 5.5, y: -5.5, z: 7.5}, {x: 0, y: 1, z: 0}, {reach: 20});
  assert.deepEqual([inside.x, inside.y, inside.z], [5, -6, 7]);
  assert.ok(inside.distance < 1e-6);
  const started = volume.raycast(
    {x: 5.5, y: -5.5, z: 7.5}, {x: 0, y: -1, z: 0}, {start: 2.2, reach: 20}
  );
  assert.deepEqual([started.x, started.y, started.z], [5, -8, 7]);
  assert.ok(Math.abs(started.distance - 2.2) < 1e-4);

  // Land above sea level and empty columns are dry.
  assert.equal(volume.raycast({x: 44.5, y: 50.5, z: 4.5}, {x: 0, y: -1, z: 0}, {reach: 100}), null);
  assert.equal(volume.raycast({x: 36.5, y: 50.5, z: 4.5}, {x: 0, y: -1, z: 0}, {reach: 100}), null);

  assert.throws(() => volume.raycast(null, {x: 0, y: 1, z: 0}), TypeError);
  assert.throws(() => volume.raycast({x: 5.5, y: 5, z: 5.5}, {x: 0, y: 0, z: 0}), RangeError);
  assert.throws(() => volume.raycast({x: 5.5, y: 5, z: 5.5}, {x: 0, y: -1, z: 0}, {start: -1}), RangeError);
  assert.throws(() => volume.raycast({x: 5.5, y: 5, z: 5.5}, {x: 0, y: -1, z: 0}, {reach: NaN}), RangeError);
});

test('column water traversal matches a Planck-by-Planck DDA over ocean, land and empty columns', () => {
  const volume = new WaterVolume({world: oceanWorld(), settings: new WaterSettings({seaLevel: 0})});
  let seed = 0x51f15e;
  const random = () => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  let hits = 0, misses = 0;
  for (let n = 0; n < 90; n++) {
    const origin = {
      x: -8 + random() * 60 + 0.137,
      y: 8 + random() * 30 + 0.291,
      z: -8 + random() * 48 + 0.173
    };
    const target = {
      x: -4 + random() * 60,
      y: -18 + random() * 20,
      z: -4 + random() * 44
    };
    const direction = {x: target.x - origin.x, y: target.y - origin.y, z: target.z - origin.z};
    const options = {start: 0.4, reach: 90};
    const hit = volume.raycast(origin, direction, options);
    const expected = referenceWaterRay(volume, origin, direction, options);
    if (expected) {
      hits++;
      assert.ok(hit, `ray ${n} should hit water`);
      assert.deepEqual([hit.x, hit.y, hit.z], [expected.x, expected.y, expected.z], `first wet Planck of ray ${n}`);
      assert.ok(Math.abs(hit.distance - expected.distance) < 1e-3, `distance of ray ${n}`);
      assert.equal(hit.amount, 1);
    } else {
      misses++;
      assert.equal(hit, null, `ray ${n} should miss water`);
    }
  }
  assert.ok(hits > 30, 'sampled rays hit water');
  assert.ok(misses > 5, 'sampled rays miss over land or empty columns');
});

test('column water traversal wraps X and Z over the period', () => {
  const world = new World();
  const earth = world.materials.get('earth');
  // Bed crosses the X seam: canonical columns [PERIOD - 4, 4) are wet.
  world.addMixel(new Mixel(PERIOD - 4, -20, 0, 8, 10, 6, earth));
  const volume = new WaterVolume({world, settings: new WaterSettings({seaLevel: 0})});

  const cases = [
    [{x: PERIOD - 10.5, y: 5.5, z: 2.5}, {x: PERIOD - 2, y: -5, z: 2.5}],
    [{x: 3.5, y: 5.5, z: 2.5}, {x: -5, y: -5, z: 2.5}],
    [{x: 2.5, y: 4.5, z: 8.5}, {x: 6, y: -2, z: -2}],
    [{x: PERIOD - 1.5, y: 4.5, z: 8.5}, {x: PERIOD + 4, y: -2, z: -2}]
  ];
  let hits = 0;
  for (const [origin, target] of cases) {
    const direction = {x: target.x - origin.x, y: target.y - origin.y, z: target.z - origin.z};
    const options = {start: 0.4, reach: 80};
    const hit = volume.raycast(origin, direction, options);
    const expected = referenceWaterRay(volume, origin, direction, options);
    assert.equal(!!hit, !!expected);
    if (expected) {
      hits++;
      assert.deepEqual([hit.x, hit.y, hit.z], [expected.x, expected.y, expected.z]);
      assert.ok(Math.abs(hit.distance - expected.distance) < 1e-3);
      assert.ok(hit.x >= PERIOD - 4 || hit.x < 4, 'hit is on the wrapped wet columns');
    }
  }
  assert.ok(hits > 0, 'seam rays hit wrapped water');
});

test('column water traversal skips columns below the ray and hits a later raised surface', () => {
  const make = (surfaceAt) => ({
    column: (x) => ({floor: -10, surface: surfaceAt(x)}),
    occupied: (x, y) => y >= -10 && y < surfaceAt(x),
    amount: () => 0.75
  });
  const stepped = make(x => x >= 5 ? 6 : 0);
  const hit = traceWaterColumns(stepped, {x: 0.5, y: 2.5, z: 0.5}, {x: 1, y: 0, z: 0}, {reach: 20});
  assert.ok(hit);
  assert.deepEqual([hit.x, hit.y, hit.z], [5, 2, 0]);
  assert.ok(Math.abs(hit.distance - 4.5) < 1e-4);
  assert.equal(hit.amount, 0.75);

  const flat = make(() => 0);
  assert.equal(traceWaterColumns(flat, {x: 0.5, y: 2.5, z: 0.5}, {x: 1, y: 0, z: 0}, {reach: 20}), null);

  assert.throws(() => traceWaterColumns(null, {x: 0, y: 0, z: 0}, {x: 1, y: 0, z: 0}), TypeError);
  assert.throws(() => traceWaterColumns(flat, {x: 0, y: 0, z: 0}, {x: 0, y: 0, z: 0}), RangeError);
});

test('Inspector uses the column water ray walk, reports water first, and keeps solid ordering', () => {
  const world = oceanWorld();
  const earth = world.materials.get('earth');
  const water = world.materials.get('water');
  // Publish water Mixels into the shared World for the column under (5, 5)
  // Plancks (0.55 m, 0.55 m at the 10 cm Planck).
  world.addMixel(new Mixel(5, -10, 5, 4, 10, 4, water));
  const volume = new WaterVolume({world, settings: new WaterSettings({seaLevel: 0})});
  let columnCalls = 0;
  const column = volume.column.bind(volume);
  volume.column = (x, z) => { columnCalls++; return column(x, z); };

  const camera = new T.PerspectiveCamera(68, 1, .035, 660);
  // 0.55 m = 5.5 PL, inside the wet column at Planck (5, 5).
  const origin = {x: 0.55, y: 20, z: 0.55};
  camera.position.set(origin.x, origin.y, origin.z);
  camera.rotation.set(-Math.PI / 2, 0, 0, 'YXZ');
  camera.updateMatrixWorld();
  const inspector = new Inspector({world, camera, water: volume});

  const hit = inspector.pick(0, 0, origin);
  assert.equal(hit.type, 'water');
  assert.deepEqual([hit.x, hit.y, hit.z], [5, -1, 5]);
  assert.equal(hit.amount, 1);
  assert.equal(hit.material, water);
  assert.equal(columnCalls, 1, 'a vertical water tap asks one column, not a sampled ray walk');

  // Water in front of un-published terrain still wins for the same viewer.
  const plainWorld = oceanWorld();
  const plainVolume = new WaterVolume({world: plainWorld, settings: new WaterSettings({seaLevel: 0})});
  const plainInspector = new Inspector({world: plainWorld, camera, water: plainVolume});
  const wet = plainInspector.pick(0, 0, origin);
  assert.equal(wet.type, 'water');
  assert.deepEqual([wet.x, wet.y, wet.z], [5, -1, 5]);

  // A solid Mixel above the sea is hit before any water below it.
  plainWorld.addMixel(new Mixel(12, 5, 12, 4, 2, 4, earth));
  // 1.25 m = 12.5 PL, inside the solid Mixel at x/z 12..15.
  const solidOrigin = {x: 1.25, y: 20, z: 1.25};
  camera.position.set(solidOrigin.x, solidOrigin.y, solidOrigin.z);
  camera.updateMatrixWorld();
  const solidHit = plainInspector.pick(0, 0, solidOrigin);
  assert.equal(solidHit.type, 'mixel');
  assert.equal(solidHit.material, plainWorld.materials.get('earth'));
});
