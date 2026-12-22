import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../../src/engine/core/world.js';
import {ElevationField} from '../../src/engine/core/elevation-field.js';
import {TerrainChunkBuilder} from '../../src/engine/core/lod-terrain.js';
import {CHUNK, LIMIT, PERIOD, PER_METER, LODS, lodEdge} from '../../src/engine/core/planck.js';
import {EARTH as LEGACY_EARTH, PER_METER as LEGACY_PER_METER} from '../../src/engine/space/mixel.js';
import {elevation as legacyElevation} from '../../src/engine/space/sandbox.js';

// Parity gate against the shipped 10 cm sandbox. The Planck is now 1 cm, so
// the new field samples the same world at 10x the legacy Planck coordinates:
// the legacy elevation in metres times 100 must equal the new field height in
// Plancks. The new terrain chunks are checked against that field for real
// occupancy, full support down to -LIMIT and the shared earth material.

const SCALE = PER_METER / LEGACY_PER_METER;

test('ElevationField matches the legacy elevation over the same world points', () => {
  assert.equal(SCALE, 10);
  const field = new ElevationField();
  let samples = 0, maxDiff = 0;
  // Column centres differ by half a legacy Planck (4.5 cm) between the two
  // grids, so heights agree to a few centimetres rather than exactly.
  for (let z = 0; z < 10240; z += 449) for (let x = 0; x < 10240; x += 557) {
    const expected = legacyElevation(x, z) * SCALE;
    const diff = Math.abs(field.height(x * SCALE, z * SCALE) - expected);
    if (diff > maxDiff) maxDiff = diff;
    assert.ok(diff <= 6, `elevation at (${x}, ${z}) legacy: ${field.height(x * SCALE, z * SCALE)} vs ${expected}`);
    samples++;
  }
  assert.ok(maxDiff <= 6, 'new and legacy elevation agree over the whole period');
  assert.equal(field.height(-1, -1), field.height(PERIOD - 1, PERIOD - 1), 'the field is periodic over 1024 m');
  assert.ok(samples > 300);
});

test('LOD terrain chunks match the field, keep full support and the shared earth material', () => {
  const field = new ElevationField();
  for (const lod of [0, 2, 3]) {
    const world = new World();
    const earth = world.materials.get('earth');
    assert.equal(earth.color, LEGACY_EARTH.color);
    assert.equal(earth.roughness, LEGACY_EARTH.roughness);
    assert.equal(earth.metalness, LEGACY_EARTH.metalness);
    const builder = new TerrainChunkBuilder({field, material: earth});
    const cell = LODS[lod], edge = lodEdge(lod), half = cell >> 1;
    const chunk = builder.buildChunk(0, 0, lod);
    const chunks = chunk.layers.map(layer => ({
      cx: chunk.cx, cy: layer.cy, cz: chunk.cz, lod, root: layer.root
    }));
    world.install({chunks, mixels: chunk.mixels});

    assert.equal(chunk.heights.length, CHUNK * CHUNK);
    assert.equal(chunk.edge, edge);
    assert.equal(chunk.layers[0].cy, -LIMIT / edge, 'support starts at the world bottom');
    assert.equal(chunk.base, -LIMIT);
    assert.ok(chunk.layers[0].root, 'bottom layer is uniformly full');
    assert.equal(chunk.layers[0].mixels.length, 1);
    assert.equal(chunk.layers[0].mixels[0].volume, edge ** 3);

    for (let lz = 0; lz < CHUNK; lz += 5) for (let lx = 0; lx < CHUNK; lx += 7) {
      const col = lx + CHUNK * lz;
      const px = chunk.x + lx * cell + half, pz = chunk.z + lz * cell + half;
      const expected = Math.round(field.height(px, pz) / cell) * cell;
      assert.equal(chunk.heights[col], expected, `lod ${lod} height at ${lx},${lz}`);
      const h = chunk.heights[col];
      const sampleX = chunk.x + lx * cell;
      assert.equal(world.materialAt(sampleX, h - 1, chunk.z + lz * cell), earth, 'top solid Planck is earth');
      assert.equal(world.occupiedAt(sampleX, h - 1, chunk.z + lz * cell), true);
      assert.equal(world.materialAt(sampleX, h, chunk.z + lz * cell), null, 'air above the surface');
      assert.equal(world.occupiedAt(sampleX, -LIMIT, chunk.z + lz * cell), true, 'full support reaches the bottom');
      assert.equal(world.occupiedAt(sampleX, -LIMIT - 1, chunk.z + lz * cell), false, 'below the world is empty');
      assert.equal(world.occupiedAt(sampleX, chunk.top, chunk.z + lz * cell), false, 'above the chunk top is empty');
      assert.equal(world.materialAt(sampleX, LIMIT - 1, chunk.z + lz * cell), null, 'top of the world is empty');
    }
    for (const mixel of chunk.mixels) {
      assert.equal(mixel.occupant, earth);
      assert.ok(mixel.x % cell === 0 && mixel.y % cell === 0 && mixel.z % cell === 0, 'Mixel corners follow the LOD cell grid');
      assert.ok(mixel.w % cell === 0 && mixel.h % cell === 0 && mixel.l % cell === 0, 'Mixel extents follow the LOD cell grid');
      assert.ok(mixel.y >= -LIMIT && mixel.maxY <= LIMIT);
    }
  }
});

test('LOD terrain fills every Planck of a cell and leaves no hole at chunk borders', () => {
  const field = new ElevationField();
  const fresh = new World();
  const builder = new TerrainChunkBuilder({field, material: fresh.materials.get('earth')});
  const a = builder.buildChunk(5, 7, 2), b = builder.buildChunk(6, 7, 2);
  fresh.install({
    chunks: [
      ...a.layers.map(l => ({cx: a.cx, cy: l.cy, cz: a.cz, lod: 2, root: l.root})),
      ...b.layers.map(l => ({cx: b.cx, cy: l.cy, cz: b.cz, lod: 2, root: l.root}))
    ],
    mixels: [...a.mixels, ...b.mixels]
  });
  const cell = LODS[2];
  for (let lz = 0; lz < CHUNK; lz += 3) for (let lx = 0; lx < CHUNK; lx += 3) {
    const col = lx + CHUNK * lz;
    const h = a.heights[col];
    const planckH = fresh.topSolidAt(a.x + lx * cell + 1, a.z + lz * cell + 1) + 1;
    assert.equal(planckH, h, 'every Planck of the cell has the cell top');
    for (let y = h - cell; y < h; y++) assert.equal(fresh.occupiedAt(a.x + lx * cell + 1, y, a.z + lz * cell + 1), true);
    assert.equal(fresh.occupiedAt(a.x + lx * cell + 1, h, a.z + lz * cell + 1), false);
  }
  // The border between the two chunks is watertight: the right column of a
  // and the left column of b both hold solid Plancks up to their own height.
  for (let y = -LIMIT; y < Math.min(a.high, b.high); y += 997) {
    assert.equal(fresh.occupiedAt(a.x + a.edge - 1, y, a.z), y < a.heights[CHUNK - 1]);
    assert.equal(fresh.occupiedAt(b.x, y, b.z), y < b.heights[0]);
  }
  // Same chunk installed at LOD 0 indexes the finest level first and answers
  // from that level even if a coarser copy were present.
  const c = builder.buildChunk(5, 7, 0);
  fresh.install({
    chunks: c.layers.map(l => ({cx: c.cx, cy: l.cy, cz: c.cz, lod: 0, root: l.root})),
    mixels: c.mixels
  });
  assert.equal(fresh.entryAt(c.x + 3, c.heights[3] - 1, c.z + 4).lod, 0);
});
