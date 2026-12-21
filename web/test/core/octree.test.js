import test from 'node:test';
import assert from 'node:assert/strict';
import {Mixel} from '../../src/engine/core/mixel.js';
import {PERIOD, CHUNK, SIDE, BRICK} from '../../src/engine/core/planck.js';
import {
  buildChunk, chunkOccupied, setChunkOccupied, chunkKey, Partition
} from '../../src/engine/core/octree.js';
import {packMixels} from '../../src/engine/core/packer.js';

test('buildChunk collapses uniform empty and uniform full into booleans', () => {
  assert.equal(buildChunk(() => false), false);
  assert.equal(buildChunk(() => true), true);
  assert.equal(buildChunk(new Uint8Array(CHUNK ** 3)), false);
  assert.equal(buildChunk(new Uint8Array(CHUNK ** 3).fill(1)), true);
  assert.throws(() => buildChunk(new Uint8Array(10)), TypeError);
});

test('buildChunk addresses one Planck and answers local occupancy queries', () => {
  let root = buildChunk((x, y, z) => x === 12 && y === 7 && z === 33);
  assert.notEqual(typeof root, 'boolean');
  assert.equal(chunkOccupied(root, 12, 7, 33), true);
  assert.equal(chunkOccupied(root, 12, 7, 32), false);
  assert.equal(chunkOccupied(root, 13, 7, 33), false);
  assert.equal(chunkOccupied(root, 11, 7, 33), false);
  assert.equal(chunkOccupied(false, 0, 0, 0), false);
  assert.equal(chunkOccupied(true, 39, 39, 39), true);
  assert.throws(() => chunkOccupied(root, 40, 0, 0), RangeError);
  assert.throws(() => chunkOccupied(root, 0, -1, 0), RangeError);
  assert.throws(() => chunkOccupied(root, 0.5, 0, 0), RangeError);
});

test('buildChunk matches a height field at every address in a chunk', () => {
  const height = (x, z) => ((x * 7 + z * 13) % 39) + 1;
  const root = buildChunk((x, y, z) => y < height(x, z));
  assert.notEqual(typeof root, 'boolean');
  for (let z = 0; z < CHUNK; z++) for (let x = 0; x < CHUNK; x++) {
    const h = height(x, z);
    assert.equal(chunkOccupied(root, x, h - 1, z), true);
    assert.equal(chunkOccupied(root, x, h, z), false);
  }
});

test('setChunkOccupied expands along one path and collapses uniform nodes', () => {
  let root = false;
  root = setChunkOccupied(root, 3, 4, 5, true);
  assert.notEqual(typeof root, 'boolean');
  assert.equal(chunkOccupied(root, 3, 4, 5), true);
  assert.equal(chunkOccupied(root, 4, 4, 5), false);
  assert.equal(setChunkOccupied(root, 3, 4, 5, false), false, 'empty leaf collapses to false');

  let full = true;
  full = setChunkOccupied(full, 39, 39, 39, false);
  assert.notEqual(typeof full, 'boolean');
  assert.equal(chunkOccupied(full, 39, 39, 39), false);
  assert.equal(chunkOccupied(full, 38, 39, 39), true);
  assert.equal(setChunkOccupied(full, 39, 39, 39, true), true, 'full leaf collapses to true');

  // Fill every Planck of the 5^3 terminal brick at the chunk origin.
  let brick = false;
  for (let y = 0; y < BRICK; y++) for (let z = 0; z < BRICK; z++) for (let x = 0; x < BRICK; x++)
    brick = setChunkOccupied(brick, x, y, z, true);
  assert.equal(chunkOccupied(brick, 4, 4, 4), true);
  assert.equal(chunkOccupied(brick, 5, 0, 0), false);
  assert.equal(typeof brick, 'object', 'one full brick does not collapse the whole chunk');
  assert.throws(() => setChunkOccupied(brick, 40, 0, 0, true), RangeError);
});

test('chunkKey hashes fixed chunk locations with periodic X/Z and bounded Y', () => {
  assert.equal(chunkKey(0, 0, 0), chunkKey(256, 0, 0));
  assert.equal(chunkKey(0, 0, 0), chunkKey(0, 0, 256));
  assert.equal(chunkKey(-1, 0, 0), chunkKey(255, 0, 0));
  assert.notEqual(chunkKey(0, 0, 0), chunkKey(1, 0, 0));
  assert.notEqual(chunkKey(0, 0, 0), chunkKey(0, 1, 0));
  assert.notEqual(chunkKey(0, 0, 0), chunkKey(0, 0, 1));
  assert.notEqual(chunkKey(1, 0, 0), chunkKey(0, 0, 1));
  assert.equal(chunkKey(0, 128, 0), null);
  assert.equal(chunkKey(0, -129, 0), null);
  assert.notEqual(chunkKey(0, -128, 0), null);
  assert.throws(() => chunkKey(0.5, 0, 0), TypeError);
});

test('Partition stores one full Mixel and answers Planck queries from its chunk tree', () => {
  const partition = new Partition();
  const stone = Object.freeze({kind: 'stone', hardness: 6});
  const m = new Mixel(53, 16, 27, 3, 2, 4, stone);
  partition.addMixel(m);
  assert.equal(partition.mixelCount, 1);
  assert.equal(partition.chunkCount, 1);
  const entry = partition.chunk(1, 0, 0);
  assert.ok(entry);
  assert.equal(entry.mixels.has(m), true);
  assert.equal(chunkOccupied(entry.root, 13, 16, 27), true);
  assert.equal(chunkOccupied(entry.root, 15, 17, 30), true);
  assert.equal(chunkOccupied(entry.root, 16, 17, 30), false);

  assert.equal(partition.occupiedAt(53, 16, 27), true);
  assert.equal(partition.mixelAt(53, 16, 27), m);
  assert.equal(partition.occupantAt(53, 16, 27), stone);
  assert.equal(partition.occupiedAt(55, 17, 30), true);
  assert.equal(partition.occupiedAt(56, 17, 30), false);
  assert.equal(partition.mixelAt(56, 17, 30), null);
  assert.equal(partition.occupantAt(56, 17, 30), null);

  const solid = partition.planck(53, 16, 27);
  assert.equal(solid.occupied, true);
  assert.equal(solid.occupant(), stone);
  const empty = partition.planck(56, 17, 30);
  assert.equal(empty.occupied, false);
  assert.equal(empty.occupant(), null);

  partition.addMixel(m);
  assert.equal(partition.mixelCount, 1, 'adding the same record twice is idempotent');
  partition.clear();
  assert.equal(partition.chunkCount, 0);
  assert.equal(partition.mixelCount, 0);
  assert.equal(partition.occupiedAt(53, 16, 27), false);
});

test('a Mixel crossing a fixed chunk boundary fills both chunk roots', () => {
  const partition = new Partition();
  const sand = {kind: 'sand'};
  const m = new Mixel(38, 2, 9, 4, 4, 4, sand);
  partition.addMixel(m);
  assert.equal(partition.chunkCount, 2);
  assert.equal(partition.chunk(0, 0, 0).mixels.has(m), true);
  assert.equal(partition.chunk(1, 0, 0).mixels.has(m), true);
  assert.equal(chunkOccupied(partition.chunk(0, 0, 0).root, 38, 2, 9), true);
  assert.equal(chunkOccupied(partition.chunk(0, 0, 0).root, 39, 5, 12), true);
  assert.equal(chunkOccupied(partition.chunk(1, 0, 0).root, 0, 2, 9), true);
  assert.equal(chunkOccupied(partition.chunk(1, 0, 0).root, 1, 5, 12), true);
  for (const [x, y, z] of [[38, 2, 9], [39, 5, 12], [40, 2, 9], [41, 5, 12]]) {
    assert.equal(partition.occupiedAt(x, y, z), true);
    assert.equal(partition.mixelAt(x, y, z), m);
    assert.equal(partition.occupantAt(x, y, z), sand);
  }
  assert.equal(partition.occupiedAt(42, 5, 12), false);
  assert.equal(partition.occupiedAt(37, 2, 9), false);
});

test('Partition wraps X and Z queries, bounds Y, and keeps hidden Mixels stored', () => {
  const partition = new Partition();
  const water = {kind: 'water'};
  const edge = new Mixel(PERIOD - 3, 0, 0, 3, 1, 1, water);
  partition.addMixel(edge);
  assert.equal(partition.occupiedAt(-3, 0, 0), true, 'negative X maps to the wrapped chunk');
  assert.equal(partition.occupiedAt(PERIOD - 3, 0, 0), true);
  assert.equal(partition.mixelAt(-3, 0, 0), edge);
  assert.equal(partition.occupantAt(-3, 0, 0), water);
  assert.equal(partition.mixelAt(PERIOD - 3, 0, 0), edge);

  const vertical = new Mixel(1, 0, 1, 1, 1, 1, water);
  partition.addMixel(vertical);
  assert.equal(partition.occupiedAt(1, 0, 1), true);
  assert.equal(partition.occupiedAt(1, -CHUNK * SIDE / 2 - 1, 1), false, 'below the world is empty');
  assert.equal(partition.occupiedAt(1, CHUNK * SIDE / 2, 1), false, 'above the world is empty');
  assert.equal(partition.planck(1, CHUNK * SIDE / 2, 1).occupied, false);

  // Non-overlapping Mixels can still hide one of them on all six sides. The
  // hidden Mixel stays a stored world record; skipping it is camera-only.
  const shell = new Partition();
  const core = new Mixel(1, 1, 1, 1, 1, 1, {kind: 'core'});
  const skin = [
    new Mixel(0, 0, 0, 1, 3, 3, water), new Mixel(2, 0, 0, 1, 3, 3, water),
    new Mixel(1, 0, 0, 1, 1, 3, water), new Mixel(1, 2, 0, 1, 1, 3, water),
    new Mixel(1, 1, 0, 1, 1, 1, water), new Mixel(1, 1, 2, 1, 1, 1, water)
  ];
  shell.addMixel(core);
  shell.addMixels(skin);
  assert.equal(shell.mixelCount, 7);
  assert.equal(shell.mixels.has(core), true, 'hidden Mixel remains stored');
  assert.equal(shell.occupantAt(1, 1, 1).kind, 'core');
  const overlap = new Mixel(0, 0, 0, 4, 4, 4, water);
  const blocker = new Mixel(2, 2, 2, 1, 1, 1, water);
  assert.equal(core.intersects(skin[0]) || core.intersects(new Mixel(3, 3, 3, 1, 1, 1)), false);
  assert.equal(skin.every(m => !m.intersects(core)), true, 'stored Mixels do not overlap');
  assert.equal(overlap.intersects(blocker), true);
});

test('packed Mixels install into the partition and match occupancy at every Planck', () => {
  const domain = {x: 38, y: 0, z: 9, w: 10, h: 6, l: 8};
  const mask = new Uint8Array(domain.w * domain.h * domain.l);
  const heights = [];
  for (let z = 0; z < domain.l; z++) for (let x = 0; x < domain.w; x++) {
    const h = ((x * 5 + z * 3 + 1) % (domain.h + 1));
    heights.push(h);
    for (let y = 0; y < h; y++) mask[x + domain.w * (z + domain.l * y)] = 1;
  }
  const brick = {kind: 'brick'};
  const mixels = packMixels({...domain, solid: mask, occupant: brick});
  assert.ok(mixels.length > 0);
  const partition = new Partition();
  partition.addMixels(mixels);
  assert.equal(partition.mixelCount, mixels.length, 'every packed Mixel is stored');
  for (let y = 0; y < domain.h; y++) for (let z = 0; z < domain.l; z++) for (let x = 0; x < domain.w; x++) {
    const solid = mask[x + domain.w * (z + domain.l * y)] === 1;
    const wx = domain.x + x, wy = domain.y + y, wz = domain.z + z;
    assert.equal(partition.occupiedAt(wx, wy, wz), solid);
    if (solid) assert.equal(partition.occupantAt(wx, wy, wz), brick);
    else assert.equal(partition.occupantAt(wx, wy, wz), null);
  }
});
