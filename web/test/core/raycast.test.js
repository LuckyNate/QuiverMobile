import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../../src/engine/core/world.js';
import {Mixel} from '../../src/engine/core/mixel.js';
import {Partition, buildChunk, chunkOccupied} from '../../src/engine/core/octree.js';
import {flattenChunk} from '../../src/engine/core/raycast.js';
import {packHeightfield} from '../../src/engine/core/packer.js';
import {ROOT, DEPTH, LIMIT, PERIOD, wrap} from '../../src/engine/core/planck.js';

// Reference Planck-by-Planck Amanatides-Woo traversal using only the shared
// octree occupancy query. Used to check the flattened layer jumps.
function referenceRay(world, origin, direction, {start = 0, reach = Infinity} = {}) {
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
    if (world.occupiedAt(x, iy, z)) return {x, y: iy, z, distance: t};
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

test('World.raycast returns the first occupied Planck, its Mixel and resolved material', () => {
  const world = new World();
  const earth = world.materials.get('earth');
  const water = world.materials.get('water');
  const dry = new Mixel(10, 20, 30, 4, 5, 6, earth);
  world.addMixel(dry);

  const hit = world.raycast(
    {x: -100, y: 22.5, z: 32.5}, {x: 1, y: 0, z: 0}, {reach: 200}
  );
  assert.ok(hit);
  assert.deepEqual([hit.x, hit.y, hit.z], [10, 22, 32]);
  assert.ok(Math.abs(hit.distance - 110) < 1e-4);
  assert.equal(hit.mixel, dry);
  assert.equal(hit.material, earth);

  // A new Mixel closer along the ray invalidates the chunk's flat layers.
  const wet = new Mixel(5, 20, 30, 2, 5, 6, water);
  world.addMixel(wet);
  const wetHit = world.raycast(
    {x: -100, y: 22.5, z: 32.5}, {x: 1, y: 0, z: 0}, {reach: 200}
  );
  assert.deepEqual([wetHit.x, wetHit.y, wetHit.z], [5, 22, 32]);
  assert.equal(wetHit.mixel, wet);
  assert.equal(wetHit.material, water);

  // Removing it rebuilds the layers again.
  world.removeMixel(wet);
  const again = world.raycast(
    {x: -100, y: 22.5, z: 32.5}, {x: 1, y: 0, z: 0}, {reach: 200}
  );
  assert.equal(again.mixel, dry);
  assert.equal(again.x, 10);

  // Empty space above the Mixel misses.
  assert.equal(world.raycast({x: -100, y: 0.5, z: 0.5}, {x: 1, y: 0, z: 0}, {reach: 200}), null);
});

test('ray traversal handles uniform full/empty chunks, Y bounds, start and reach', () => {
  const world = new World();
  const earth = world.materials.get('earth');
  world.install({
    chunks: [
      {cx: 0, cy: 0, cz: 0, root: true},
      {cx: 1, cy: 0, cz: 0, root: false}
    ],
    mixels: [new Mixel(0, 0, 0, ROOT, ROOT, ROOT, earth)]
  });
  const px = ROOT / 2 - 1, pz = ROOT / 2 + 1;
  const down = world.raycast({x: px + .5, y: 100.5, z: pz + .5}, {x: 0, y: -1, z: 0}, {reach: 100});
  assert.deepEqual([down.x, down.y, down.z], [px, ROOT - 1, pz]);
  assert.ok(Math.abs(down.distance - (100.5 - ROOT)) < 1e-4);
  assert.equal(down.material, earth);

  // A uniform full root answers at the first Planck of the chunk on X.
  const side = world.raycast({x: -5.5, y: 4.5, z: 4.5}, {x: 1, y: 0, z: 0}, {reach: 20});
  assert.deepEqual([side.x, side.y, side.z], [0, 4, 4]);
  // The false chunk beyond it stays empty.
  assert.equal(world.raycast({x: 200, y: 4.5, z: 4.5}, {x: 1, y: 0, z: 0}, {reach: 40}), null);

  // Start inside the full chunk hits at once; reach stops before the entry.
  const entryDistance = 100.5 - ROOT;
  const startShift = 1.5;
  const started = world.raycast({x: px + .5, y: 100.5, z: pz + .5}, {x: 0, y: -1, z: 0}, {start: entryDistance + startShift, reach: 100});
  assert.deepEqual([started.x, started.y, started.z], [px, ROOT - 2, pz]);
  assert.ok(Math.abs(started.distance - (entryDistance + startShift)) < 1e-4);
  assert.equal(world.raycast({x: px + .5, y: 100.5, z: pz + .5}, {x: 0, y: -1, z: 0}, {start: 0, reach: entryDistance - 1}), null);
  assert.ok(world.raycast({x: px + .5, y: 100.5, z: pz + .5}, {x: 0, y: -1, z: 0}, {start: 0, reach: entryDistance + 1}));

  // Outside the bounded Y slab is empty.
  assert.equal(world.raycast({x: px + .5, y: LIMIT + 5, z: pz + .5}, {x: 0, y: 1, z: 0}, {reach: 50}), null);
  assert.equal(world.raycast({x: px + .5, y: -LIMIT - 5, z: pz + .5}, {x: 0, y: -1, z: 0}, {reach: 50}), null);

  assert.throws(() => world.raycast(null, {x: 1, y: 0, z: 0}), TypeError);
  assert.throws(() => world.raycast({x: 0, y: 0, z: 0}, {x: 0, y: 0, z: 0}), RangeError);
  assert.throws(() => world.raycast({x: 0, y: 0, z: 0}, {x: 1, y: 0, z: 0}, {start: -1}), RangeError);
  assert.throws(() => world.raycast({x: 0, y: 0, z: 0}, {x: 1, y: 0, z: 0}, {reach: -1}), RangeError);
  assert.throws(() => world.raycast({x: 0, y: 0, z: 0}, {x: 1, y: 0, z: 0}, {reach: NaN}), RangeError);
});

test('ray traversal wraps X and Z over the period', () => {
  const world = new World();
  const earth = world.materials.get('earth');
  const edge = new Mixel(PERIOD - 2, 0, PERIOD - 2, 2, 2, 2, earth);
  world.addMixel(edge);

  const fromInside = world.raycast({x: PERIOD - 10.5, y: 1.5, z: PERIOD - 1.5}, {x: 1, y: 0, z: 0}, {reach: 20});
  assert.deepEqual([fromInside.x, fromInside.y, fromInside.z], [PERIOD - 2, 1, PERIOD - 2]);
  assert.ok(Math.abs(fromInside.distance - 8.5) < 1e-4);

  // Moving negative across the 0 seam lands on the wrapped Mixel.
  const fromZero = world.raycast({x: 5.5, y: 1.5, z: 5.5}, {x: -1, y: 0, z: 1}, {reach: 20});
  assert.equal(fromZero, null, 'ray from +5 going -X,+Z misses the wrap cell');

  // Moving negative across the 0 seam enters the wrap Mixel at its last cell.
  const across = world.raycast({x: 5.5, y: 1.5, z: PERIOD - 1.5}, {x: -1, y: 0, z: 0}, {reach: 20});
  assert.ok(across);
  assert.deepEqual([across.x, across.y, across.z], [PERIOD - 1, 1, PERIOD - 2]);
  assert.ok(Math.abs(across.distance - 5.5) < 1e-4);
  assert.equal(across.mixel, edge);

  // A negative unwrapped origin wraps forward to the same first cell.
  const fromNegative = world.raycast({x: -10.5, y: 1.5, z: PERIOD - 1.5}, {x: 1, y: 0, z: 0}, {reach: 20});
  assert.ok(fromNegative);
  assert.deepEqual([fromNegative.x, fromNegative.y, fromNegative.z], [PERIOD - 2, 1, PERIOD - 2]);
  assert.ok(Math.abs(fromNegative.distance - 8.5) < 1e-4);

  const zWrap = world.raycast({x: PERIOD - 1.5, y: 1.5, z: 1.5}, {x: 0, y: 0, z: -1}, {reach: 10});
  assert.ok(zWrap);
  assert.deepEqual([zWrap.x, zWrap.y, zWrap.z], [PERIOD - 2, 1, PERIOD - 1]);
  assert.equal(zWrap.mixel, edge);
});

test('flattenChunk layers agree with the chunk octree at every local Planck', () => {
  const root = buildChunk((x, y, z) => y < 3 + ((x * 5 + z * 3) % 13));
  assert.notEqual(typeof root, 'boolean');
  const flat = flattenChunk(root);
  assert.ok(flat);
  assert.equal(flattenChunk(true), null);
  assert.equal(flattenChunk(false), null);

  let coarse = 0;
  const brickShift = DEPTH - 3;
  const bricks = new Uint32Array(flat.bricks.length);
  for (let z = 0; z < ROOT; z++) for (let y = 0; y < ROOT; y++) for (let x = 0; x < ROOT; x++) {
    const occupied = chunkOccupied(root, x, y, z);
    const voxel = x | (y << DEPTH) | (z << (2 * DEPTH));
    assert.equal((flat.voxels[voxel >>> 5] >>> (voxel & 31)) & 1, occupied ? 1 : 0,
      `voxel bit at (${x}, ${y}, ${z})`);
    if (occupied) {
      const brick = (x >> 3) | ((y >> 3) << brickShift) | ((z >> 3) << (2 * brickShift));
      bricks[brick >>> 5] |= 1 << (brick & 31);
      coarse |= 1 << ((x >> (DEPTH - 1)) | ((y >> (DEPTH - 1)) << 1) | ((z >> (DEPTH - 1)) << 2));
    }
  }
  assert.deepEqual(Array.from(flat.bricks), Array.from(bricks), '8 PL brick bits');
  assert.equal(flat.coarse, coarse, `${ROOT / 2} PL coarse block bits`);

  // A second call returns the cached layers on the chunk entry.
  const world = new World();
  world.addMixels([new Mixel(0, 0, 0, 1, 1, 1, null), new Mixel(40, 10, 40, 2, 2, 2, null)]);
  const entry = world.chunk(0, 0, 0);
  assert.equal(entry.flat, null);
  assert.ok(world.raycast({x: 0.5, y: 20.5, z: 0.5}, {x: 0, y: -1, z: 0}, {reach: 30}));
  const cached = entry.flat;
  assert.ok(cached);
  assert.ok(world.raycast({x: 40.5, y: 20.5, z: 40.5}, {x: 0, y: -1, z: 0}, {reach: 30}));
  assert.equal(entry.flat, cached, 'flat layers are reused while the chunk is unchanged');
  world.addMixel(new Mixel(5, 0, 5, 1, 1, 1, null));
  assert.equal(entry.flat, null, 'adding a Mixel clears the chunk layers');
});

test('hierarchical ray traversal matches a Planck-by-Planck DDA over mixed chunks', () => {
  const world = new World();
  const earth = world.materials.get('earth');
  const water = world.materials.get('water');

  // A heightfield layer that crosses the X=64, Z=64 chunk boundary, plus
  // floating Mixels in the same and neighbouring chunks.
  const W = 48, H = 24, L = 32;
  const heights = new Int32Array(W * L);
  for (let lz = 0; lz < L; lz++) for (let lx = 0; lx < W; lx++)
    heights[lx + W * lz] = 2 + ((lx * 7 + lz * 13) % 17);
  world.addMixels(packHeightfield({
    x: 40, y: 0, z: 40, w: W, h: H, l: L, heights, occupant: earth
  }));
  world.addMixel(new Mixel(10, 20, 10, 10, 2, 10, water));
  world.addMixel(new Mixel(64, 22, 40, 5, 3, 5, earth));
  world.addMixel(new Mixel(30, 26, 66, 8, 4, 3, water));

  let seed = 0x1234567;
  const random = () => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  let hits = 0, misses = 0;
  for (let n = 0; n < 160; n++) {
    const origin = {
      x: 20 + random() * 90 + 0.137,
      y: 40 + random() * 40 + 0.291,
      z: 20 + random() * 90 + 0.173
    };
    const target = {
      x: 40 + random() * 48,
      y: random() * 8,
      z: 40 + random() * 32
    };
    const direction = {
      x: target.x - origin.x, y: target.y - origin.y, z: target.z - origin.z
    };
    const options = {start: 0.25, reach: 200};
    const hit = world.raycast(origin, direction, options);
    const expected = referenceRay(world, origin, direction, options);
    if (expected) {
      hits++;
      assert.ok(hit, `ray ${n} should hit`);
      assert.deepEqual([hit.x, hit.y, hit.z], [expected.x, expected.y, expected.z], `first Planck of ray ${n}`);
      assert.ok(Math.abs(hit.distance - expected.distance) < 1e-3, `distance of ray ${n}`);
      assert.ok(hit.mixel, `owning Mixel of ray ${n}`);
      assert.equal(hit.material === earth || hit.material === water, true, 'shared registry material');
    } else {
      misses++;
      assert.equal(hit, null, `ray ${n} should miss`);
    }
  }
  assert.ok(hits > 50, 'sampled rays hit terrain and floating Mixels');
  assert.ok(new Partition().raycast({x: 0, y: 0, z: 0}, {x: 1, y: 0, z: 0}, {reach: 0}) === null, 'zero reach misses');
});
