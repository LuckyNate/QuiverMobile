import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../../src/engine/core/world.js';
import {ElevationField} from '../../src/engine/core/elevation-field.js';
import {TerrainTileBuilder} from '../../src/engine/core/terrain-tile-builder.js';
import {TerrainSource} from '../../src/engine/core/terrain-source.js';
import {chunkOccupied} from '../../src/engine/core/octree.js';
import {WIDTH, CHUNK, SIDE, PERIOD, LIMIT} from '../../src/engine/core/planck.js';

test('ElevationField is periodic, deterministic, integer height in Plancks', () => {
  const field = new ElevationField();
  for (const [x, z] of [[0, 0], [1, 2], [-1, -1], [PERIOD - 1, PERIOD - 1], [5123, -4097]]) {
    const h = field.height(x, z);
    assert.ok(Number.isInteger(h), `integer height at ${x},${z}`);
    assert.ok(Math.abs(h) < LIMIT / 2, `height ${h} well inside the world`);
    assert.equal(field.height(x + PERIOD, z - PERIOD), h, 'periodic in X and Z');
    assert.equal(field.height(x, z), field.height(x, z), 'deterministic');
  }
  assert.equal(field.height(-1, 0), field.height(PERIOD - 1, 0));
  assert.equal(field.height(0, -1), field.height(0, PERIOD - 1));
  assert.notEqual(field.height(0, 0), field.height(PERIOD / 2, PERIOD / 2));

  const heights = field.heights(10, -20, 5, 3);
  assert.ok(heights instanceof Int16Array);
  assert.equal(heights.length, 15);
  assert.equal(heights[2 + 5 * 1], field.height(12, -19));
  assert.equal(heights[4 + 5 * 2], field.height(14, -18));

  assert.throws(() => field.height(NaN, 0), TypeError);
  assert.throws(() => field.height(0, Infinity), TypeError);
  assert.throws(() => field.heights(0.5, 0), TypeError);
  assert.throws(() => field.heights(0, 0, 0, 1), RangeError);
  assert.throws(() => new ElevationField({period: 0}), RangeError);
  const small = new ElevationField({period: 256});
  assert.ok(Number.isInteger(small.height(300, -4)));
});

test('TerrainTileBuilder builds full support layers, exact heights and matching roots', () => {
  const field = new ElevationField();
  const material = Object.freeze({id: 'earth', color: 0xad835f});
  const builder = new TerrainTileBuilder({field, material});
  const tile = builder.buildTile(0, 0);

  assert.equal(tile.i, 0);
  assert.equal(tile.k, 0);
  assert.equal(tile.x, 0);
  assert.equal(tile.z, 0);
  assert.equal(tile.heights.length, WIDTH * CHUNK);
  assert.equal(tile.heights[3 + WIDTH * 5], field.height(3, 5));
  assert.equal(tile.base, -LIMIT, 'support starts at the bottom of the world');
  assert.equal(tile.top % CHUNK, 0);
  assert.ok(tile.top >= tile.high && tile.top < tile.high + CHUNK);
  assert.equal(tile.layers.length, (tile.top - tile.base) / CHUNK);
  assert.ok(tile.layers.length > 1);

  assert.equal(tile.layers[0].cy, -LIMIT / CHUNK, 'vertical chunk range comes from LIMIT, not SIDE');
  assert.equal(tile.layers[0].base, -LIMIT);
  assert.deepEqual(tile.layers[0].roots, [true, true], 'bottom layer is uniformly full');
  assert.equal(tile.layers[0].mixels.length, 1);
  assert.equal(tile.layers[0].mixels[0].volume, WIDTH * CHUNK * CHUNK);
  assert.equal(tile.layers[0].mixels[0].occupant, material);
  assert.deepEqual([tile.layers[0].mixels[0].x, tile.layers[0].mixels[0].y, tile.layers[0].mixels[0].z],
    [0, -LIMIT, 0]);

  let flat = 0, partial = 0;
  for (let n = 0; n < tile.layers.length; n++) {
    const layer = tile.layers[n];
    assert.equal(layer.cy, -LIMIT / CHUNK + n, 'layers are contiguous from the bottom');
    assert.equal(layer.base, tile.base + n * CHUNK);
    assert.equal(layer.roots.length, 2);
    assert.ok(layer.mixels.length > 0);
    let volume = 0;
    for (const m of layer.mixels) {
      assert.equal(m.occupant, material);
      assert.ok(m.y >= layer.base && m.maxY <= layer.base + CHUNK, 'Mixel stays inside its layer');
      assert.ok(m.h > 0 && m.h <= CHUNK);
      assert.ok(m.x >= tile.x && m.maxX <= tile.x + WIDTH);
      assert.ok(m.z >= tile.z && m.maxZ <= tile.z + CHUNK);
      volume += m.volume;
    }
    let solidCount = 0;
    for (let lz = 0; lz < CHUNK; lz++) for (let lx = 0; lx < WIDTH; lx++) {
      const nSolid = Math.max(0, Math.min(CHUNK, tile.heights[lx + WIDTH * lz] - layer.base));
      solidCount += nSolid;
    }
    assert.equal(volume, solidCount, `layer ${layer.cy} Mixels cover every solid Planck once`);
    if (layer.mixels.length === 1 && layer.roots[0] === true && layer.roots[1] === true) flat++;
    else {
      partial++;
      // Check the built roots against the height field at every Planck.
      for (let lz = 0; lz < CHUNK; lz++) for (let lx = 0; lx < WIDTH; lx++) {
        const h = tile.heights[lx + WIDTH * lz];
        for (let ly = 0; ly < CHUNK; ly++) {
          const solid = layer.base + ly < h;
          const root = layer.roots[lx < CHUNK ? 0 : 1];
          assert.equal(chunkOccupied(root, lx % CHUNK, ly, lz), solid, `root at ${lx},${ly},${lz}`);
        }
      }
    }
  }
  assert.ok(flat > 0 && partial > 0, 'both uniform support layers and a surface layer exist');
  assert.equal(tile.mixels.length, tile.layers.reduce((n, layer) => n + layer.mixels.length, 0));
  assert.equal(new Set(tile.mixels).size, tile.mixels.length, 'Mixel records are distinct');
});

test('TerrainTileBuilder wraps tile indices on the fixed world period', () => {
  const field = new ElevationField();
  const builder = new TerrainTileBuilder({field, material: {id: 'earth'}});
  const origin = builder.buildTile(0, 0);
  const wrapped = builder.buildTile(PERIOD / WIDTH, SIDE);
  assert.equal(wrapped.i, 0);
  assert.equal(wrapped.k, 0);
  assert.equal(wrapped.x, 0);
  assert.equal(wrapped.z, 0);
  assert.deepEqual([...wrapped.heights], [...origin.heights]);

  const negative = builder.buildTile(-1, -1);
  assert.equal(negative.i, PERIOD / WIDTH - 1);
  assert.equal(negative.k, SIDE - 1);
  assert.equal(negative.x, (PERIOD / WIDTH - 1) * WIDTH);
  assert.equal(negative.z, (SIDE - 1) * CHUNK);
  assert.equal(negative.heights[0], field.height(-WIDTH, -CHUNK));
  assert.equal(negative.layers[0].mixels[0].x, negative.x);

  assert.throws(() => builder.buildTile(0.5, 0), TypeError);
  assert.throws(() => new TerrainTileBuilder({field: null}), TypeError);
  assert.throws(() => new TerrainTileBuilder({field, material: null}), TypeError);
});

test('TerrainSource bulk installs a tile into World and matches per-Mixel fill', () => {
  const world = new World();
  const source = new TerrainSource({world});
  assert.equal(source.material, world.materials.get('earth'));
  const tile = source.buildTile(0, 0);
  const earth = source.material;

  const samples = [];
  for (let lz = 0; lz < CHUNK; lz += 13) for (let lx = 0; lx < WIDTH; lx += 17) {
    const h = tile.heights[lx + WIDTH * lz];
    for (const y of [-LIMIT, -LIMIT + 1, -CHUNK, 0, h - 1, h, h + CHUNK, LIMIT - 1])
      if (y >= -LIMIT && y < LIMIT) samples.push({lx, y, lz, solid: y < h});
  }
  assert.ok(samples.length > 100);

  source.install(tile);
  const expectedChunks = tile.layers.reduce(
    (n, l) => n + (l.roots[0] !== false ? 1 : 0) + (l.roots[1] !== false ? 1 : 0), 0);
  assert.equal(world.chunkCount, expectedChunks, 'empty roots store no chunk entry');
  assert.equal(world.mixelCount, tile.mixels.length);
  for (const {lx, y, lz, solid} of samples) {
    assert.equal(source.tileOccupied(tile, lx, y, lz), solid, `tile root at ${lx},${y},${lz}`);
    assert.equal(world.occupiedAt(lx, y, lz), solid, `World at ${lx},${y},${lz}`);
    if (solid) {
      assert.equal(world.materialAt(lx, y, lz), earth);
      assert.equal(world.occupantAt(lx, y, lz), earth);
    } else {
      assert.equal(world.materialAt(lx, y, lz), null);
    }
  }

  // The prebuilt roots must agree with filling the same Mixels one by one.
  const filled = new World();
  filled.addMixels(tile.mixels);
  assert.equal(filled.chunkCount, world.chunkCount);
  assert.equal(filled.mixelCount, world.mixelCount);
  for (const {lx, y, lz, solid} of samples)
    assert.equal(filled.occupiedAt(lx, y, lz), solid, `addMixels at ${lx},${y},${lz}`);

  assert.throws(() => source.install(tile), /already exists/);
  source.remove(tile);
  assert.equal(world.chunkCount, 0);
  assert.equal(world.mixelCount, 0);
  assert.equal(world.occupiedAt(0, 0, 0), false);
  assert.equal(world.occupiedAt(0, tile.heights[0] - 1, 0), false, 'removed tile leaves no solid Planck');
  assert.equal(filled.chunkCount, expectedChunks);

  assert.throws(() => source.tileOccupied(tile, -1, 0, 0), RangeError);
  assert.throws(() => source.tileOccupied(tile, WIDTH, 0, 0), RangeError);
  assert.throws(() => source.tileOccupied(tile, 0, 0, CHUNK), RangeError);
  assert.throws(() => source.tileOccupied(tile, 0.5, 0, 0), TypeError);
  assert.throws(() => new TerrainSource({world, materialId: 'unknown'}), /not registered/);
  assert.throws(() => new TerrainSource({}), TypeError);
});
