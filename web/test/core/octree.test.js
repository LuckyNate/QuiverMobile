import test from 'node:test';
import assert from 'node:assert/strict';
import {Mixel} from '../../src/engine/core/mixel.js';
import {PERIOD, ROOT, SIDE, LIMIT} from '../../src/engine/core/planck.js';
import {
  buildChunk, chunkOccupied, setChunkOccupied, fillChunkBox, chunkKey, Partition
} from '../../src/engine/core/octree.js';
import {packMixels} from '../../src/engine/core/packer.js';

test('buildChunk collapses uniform empty and uniform full into booleans', () => {
  assert.equal(buildChunk(() => false), false);
  assert.equal(buildChunk(() => true), true);
  assert.equal(buildChunk(new Uint8Array(ROOT ** 3)), false);
  assert.equal(buildChunk(new Uint8Array(ROOT ** 3).fill(1)), true);
  assert.throws(() => buildChunk(new Uint8Array(10)), TypeError);
});

test('buildChunk addresses one Planck leaf and answers local occupancy queries', () => {
  const lx = ROOT - 3, ly = ROOT - 1, lz = ROOT - 5;
  const root = buildChunk((x, y, z) => x === lx && y === ly && z === lz);
  assert.notEqual(typeof root, 'boolean');
  assert.equal(chunkOccupied(root, lx, ly, lz), true);
  assert.equal(chunkOccupied(root, lx, ly, lz - 1), false);
  assert.equal(chunkOccupied(root, lx + 1, ly, lz), false);
  assert.equal(chunkOccupied(root, lx - 1, ly, lz), false);
  assert.equal(chunkOccupied(false, 0, 0, 0), false);
  assert.equal(chunkOccupied(true, ROOT - 1, ROOT - 1, ROOT - 1), true);
  assert.throws(() => chunkOccupied(root, ROOT, 0, 0), RangeError);
  assert.throws(() => chunkOccupied(root, 0, -1, 0), RangeError);
  assert.throws(() => chunkOccupied(root, 0.5, 0, 0), RangeError);
});

test('buildChunk matches a height field at every address in a chunk', () => {
  const height = (x, z) => ((x * 7 + z * 13) % (ROOT - 1)) + 1;
  const root = buildChunk((x, y, z) => y < height(x, z));
  assert.notEqual(typeof root, 'boolean');
  for (let z = 0; z < ROOT; z++) for (let x = 0; x < ROOT; x++) {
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
  full = setChunkOccupied(full, ROOT - 1, ROOT - 1, ROOT - 1, false);
  assert.notEqual(typeof full, 'boolean');
  assert.equal(chunkOccupied(full, ROOT - 1, ROOT - 1, ROOT - 1), false);
  assert.equal(chunkOccupied(full, ROOT - 2, ROOT - 1, ROOT - 1), true);
  assert.equal(setChunkOccupied(full, ROOT - 1, ROOT - 1, ROOT - 1, true), true, 'full leaf collapses to true');

  // Fill every Planck of the 2^3 octant at the chunk origin.
  let octant = false;
  for (let y = 0; y < 2; y++) for (let z = 0; z < 2; z++) for (let x = 0; x < 2; x++)
    octant = setChunkOccupied(octant, x, y, z, true);
  assert.equal(chunkOccupied(octant, 1, 1, 1), true);
  assert.equal(chunkOccupied(octant, 2, 0, 0), false);
  assert.equal(typeof octant, 'object', 'one full octant does not collapse the whole chunk');
  assert.throws(() => setChunkOccupied(octant, ROOT, 0, 0, true), RangeError);
});

test('fillChunkBox fills a whole chunk or a sub-box with uniform collapse', () => {
  assert.equal(fillChunkBox(false, 0, 0, 0, ROOT, ROOT, ROOT, true), true);
  assert.equal(fillChunkBox(true, 0, 0, 0, ROOT, ROOT, ROOT, false), false);
  const x0 = ROOT - 4, y1 = 4, z0 = ROOT - 5, z1 = ROOT - 2;
  let root = fillChunkBox(false, x0, 0, z0, ROOT, y1, z1, true);
  assert.notEqual(typeof root, 'boolean');
  for (let z = z0; z < z1; z++) for (let x = x0; x < ROOT; x++) for (let y = 0; y < y1; y++) {
    assert.equal(chunkOccupied(root, x, y, z), true);
    if (y > 0) assert.equal(chunkOccupied(root, x, y - 1, z), true);
  }
  assert.equal(chunkOccupied(root, x0 - 1, 0, z0), false);
  assert.equal(chunkOccupied(root, x0, 0, z0 - 1), false);
  assert.equal(chunkOccupied(root, x0, y1, z0), false);
  assert.equal(fillChunkBox(root, x0, 0, z0, ROOT, y1, z1, false), false, 'clearing the box collapses to empty');
  assert.throws(() => fillChunkBox(root, 0, 0, 0, ROOT + 1, 1, 1, true), RangeError);
  assert.throws(() => fillChunkBox(root, 5, 0, 0, 5, 1, 1, true), RangeError);
  assert.throws(() => fillChunkBox(root, 0.5, 0, 0, 1, 1, 1, true), RangeError);
});

test('chunkKey hashes fixed chunk locations with periodic X/Z and bounded Y', () => {
  assert.equal(chunkKey(0, 0, 0), chunkKey(SIDE, 0, 0));
  assert.equal(chunkKey(0, 0, 0), chunkKey(0, 0, SIDE));
  assert.equal(chunkKey(-1, 0, 0), chunkKey(SIDE - 1, 0, 0));
  assert.notEqual(chunkKey(0, 0, 0), chunkKey(1, 0, 0));
  assert.notEqual(chunkKey(0, 0, 0), chunkKey(0, 1, 0));
  assert.notEqual(chunkKey(0, 0, 0), chunkKey(0, 0, 1));
  assert.notEqual(chunkKey(1, 0, 0), chunkKey(0, 0, 1));
  const height = LIMIT / ROOT;
  assert.equal(height, 75, 'vertical chunk range comes from LIMIT / ROOT');
  assert.equal(chunkKey(0, height, 0), null);
  assert.equal(chunkKey(0, -height - 1, 0), null);
  assert.notEqual(chunkKey(0, -height, 0), null);
  assert.throws(() => chunkKey(0.5, 0, 0), TypeError);
});

test('Partition stores one full Mixel and answers Planck queries from its chunk tree', () => {
  const partition = new Partition();
  const stone = Object.freeze({kind: 'stone', hardness: 6});
  const m = new Mixel(69, 16, 27, 3, 2, 4, stone);
  partition.addMixel(m);
  assert.equal(partition.mixelCount, 1);
  assert.equal(partition.chunkCount, 1);
  const cx = Math.floor(69 / ROOT), cy = Math.floor(16 / ROOT), cz = Math.floor(27 / ROOT);
  const ox = 69 - cx * ROOT, oy = 16 - cy * ROOT, oz = 27 - cz * ROOT;
  const entry = partition.chunk(cx, cy, cz);
  assert.ok(entry);
  assert.equal(entry.mixels.has(m), true);
  assert.equal(chunkOccupied(entry.root, ox, oy, oz), true);
  assert.equal(chunkOccupied(entry.root, ox + 2, oy + 1, oz + 3), true);
  assert.equal(chunkOccupied(entry.root, ox - 1, oy, oz), false);

  assert.equal(partition.occupiedAt(69, 16, 27), true);
  assert.equal(partition.mixelAt(69, 16, 27), m);
  assert.equal(partition.occupantAt(69, 16, 27), stone);
  assert.equal(partition.occupiedAt(71, 17, 30), true);
  assert.equal(partition.occupiedAt(72, 17, 30), false);
  assert.equal(partition.mixelAt(72, 17, 30), null);
  assert.equal(partition.occupantAt(72, 17, 30), null);

  const solid = partition.planck(69, 16, 27);
  assert.equal(solid.occupied, true);
  assert.equal(solid.occupant(), stone);
  const empty = partition.planck(72, 17, 30);
  assert.equal(empty.occupied, false);
  assert.equal(empty.occupant(), null);

  partition.addMixel(m);
  assert.equal(partition.mixelCount, 1, 'adding the same record twice is idempotent');
  partition.clear();
  assert.equal(partition.chunkCount, 0);
  assert.equal(partition.mixelCount, 0);
  assert.equal(partition.occupiedAt(69, 16, 27), false);
});

test('a Mixel crossing a fixed chunk boundary fills both chunk roots', () => {
  const partition = new Partition();
  const sand = {kind: 'sand'};
  const m = new Mixel(62, 2, 9, 4, 4, 4, sand);
  partition.addMixel(m);
  const left = Math.floor(62 / ROOT), right = Math.floor(65 / ROOT);
  const cy = Math.floor(2 / ROOT), cz = Math.floor(9 / ROOT);
  const lx = 62 - left * ROOT, rx = 64 - right * ROOT;
  const y0 = 2 - cy * ROOT, z0 = 9 - cz * ROOT;
  assert.equal(partition.chunkCount, 2);
  assert.equal(partition.chunk(left, cy, cz).mixels.has(m), true);
  assert.equal(partition.chunk(right, cy, cz).mixels.has(m), true);
  assert.equal(chunkOccupied(partition.chunk(left, cy, cz).root, lx, y0, z0), true);
  assert.equal(chunkOccupied(partition.chunk(left, cy, cz).root, ROOT - 1, y0 + 3, z0 + 3), true);
  assert.equal(chunkOccupied(partition.chunk(right, cy, cz).root, rx, y0, z0), true);
  assert.equal(chunkOccupied(partition.chunk(right, cy, cz).root, rx + 1, y0 + 3, z0 + 3), true);
  for (const [x, y, z] of [[62, 2, 9], [63, 5, 12], [64, 2, 9], [65, 5, 12]]) {
    assert.equal(partition.occupiedAt(x, y, z), true);
    assert.equal(partition.mixelAt(x, y, z), m);
    assert.equal(partition.occupantAt(x, y, z), sand);
  }
  assert.equal(partition.occupiedAt(66, 5, 12), false);
  assert.equal(partition.occupiedAt(61, 2, 9), false);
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
  assert.equal(partition.occupiedAt(1, -LIMIT - 1, 1), false, 'below the world is empty');
  assert.equal(partition.occupiedAt(1, LIMIT, 1), false, 'above the world is empty');
  assert.equal(partition.planck(1, LIMIT, 1).occupied, false);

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

test('Partition.install stores prebuilt chunk roots and Mixels in bulk and rejects collisions', () => {
  const domain = {x: 62, y: 0, z: 9, w: 10, h: 6, l: 7};
  const mask = new Uint8Array(domain.w * domain.h * domain.l);
  for (let z = 0; z < domain.l; z++) for (let x = 0; x < domain.w; x++) {
    const h = (x * 5 + z * 3 + 1) % (domain.h + 1);
    for (let y = 0; y < h; y++) mask[x + domain.w * (z + domain.l * y)] = 1;
  }
  const dirt = {kind: 'dirt'};
  const mixels = packMixels({...domain, solid: mask, occupant: dirt});
  const solidAt = (wx, wy, wz) => {
    const lx = wx - domain.x, ly = wy - domain.y, lz = wz - domain.z;
    if (lx < 0 || lx >= domain.w || ly < 0 || ly >= domain.h || lz < 0 || lz >= domain.l) return false;
    return mask[lx + domain.w * (lz + domain.l * ly)] !== 0;
  };
  const cz = Math.floor(domain.z / ROOT), zBase = cz * ROOT;
  const cx0 = Math.floor(domain.x / ROOT), cx1 = Math.floor((domain.x + domain.w - 1) / ROOT);
  const chunks = [cx0, cx1].map(cx => ({
    cx, cy: 0, cz,
    root: buildChunk((lx, ly, lz) => solidAt(cx * ROOT + lx, ly, zBase + lz))
  }));

  const installed = new Partition().install({chunks, mixels});
  const filled = new Partition().addMixels(mixels);
  assert.equal(installed.chunkCount, 2);
  assert.equal(installed.mixelCount, mixels.length);
  assert.equal(filled.chunkCount, 2);
  assert.equal(filled.mixelCount, mixels.length);
  assert.equal(installed.chunk(cx0, 0, cz).root, chunks[0].root, 'prebuilt root is used as given');
  for (let y = 0; y < domain.h; y++) for (let z = 0; z < domain.l; z++) for (let x = 0; x < domain.w; x++) {
    const wx = domain.x + x, wy = domain.y + y, wz = domain.z + z;
    const solid = solidAt(wx, wy, wz);
    assert.equal(installed.occupiedAt(wx, wy, wz), solid);
    assert.equal(installed.occupiedAt(wx, wy, wz), filled.occupiedAt(wx, wy, wz));
    if (solid) assert.equal(installed.occupantAt(wx, wy, wz), dirt);
    else assert.equal(installed.occupantAt(wx, wy, wz), null);
  }
  for (const m of mixels) assert.equal(installed.mixels.has(m), true);
  assert.equal(installed.chunk(cx0, 0, cz).mixels.size > 0, true);
  assert.equal(installed.chunk(cx1, 0, cz).mixels.size > 0, true);

  assert.throws(() => installed.install({chunks, mixels: []}), /already exists/);
  assert.throws(() => new Partition().install({chunks: [chunks[0], chunks[0]]}), /already exists/);
  assert.throws(() => new Partition().install({chunks: [{cx: 0, cy: SIDE / 2, cz: 0, root: false}]}), RangeError);
  assert.throws(() => new Partition().install({chunks: [chunks[0]], mixels: [new Mixel(100, 0, 0, 1, 1, 1)]}), /not covered/);
  assert.throws(() => new Partition().install({chunks: [chunks[0]], mixels: [{x: 1, y: 0, z: 0, w: 0, h: 1, l: 1}]}), TypeError);
  assert.throws(() => installed.install({chunks: [chunks[0]], mixels: [mixels[0]]}), /already exists/);
  assert.equal(installed.mixelCount, mixels.length, 'failed installs leave the partition unchanged');
});

test('Partition.removeMixels removes records and rebuilds or deletes their chunk trees', () => {
  const partition = new Partition();
  const stone = {kind: 'stone'};
  const crossing = new Mixel(62, 2, 9, 4, 4, 4, stone);
  const neighbour = new Mixel(50, 2, 9, 3, 4, 4, stone);
  partition.addMixels([crossing, neighbour]);
  assert.equal(partition.chunkCount, 3, 'the crossing Mixel spans two X chunks, the neighbour one');
  partition.removeMixel(neighbour);
  assert.equal(partition.mixelCount, 1);
  assert.equal(partition.occupiedAt(50, 2, 9), false);
  assert.equal(partition.occupiedAt(51, 2, 9), false);
  assert.equal(partition.occupiedAt(62, 2, 9), true);
  assert.equal(partition.mixelAt(62, 2, 9), crossing);
  assert.equal(partition.chunk(7, 0, 1).mixels.has(crossing), true);
  assert.equal(chunkOccupied(partition.chunk(7, 0, 1).root, 6, 2, 1), true, 'remaining Mixel keeps its root cells');
  partition.removeMixels([crossing]);
  assert.equal(partition.mixelCount, 0);
  assert.equal(partition.chunkCount, 0);
  assert.equal(partition.occupiedAt(62, 2, 9), false);
  partition.removeMixels([crossing]);
  assert.equal(partition.mixelCount, 0, 'removing an unknown record is a no-op');
  assert.throws(() => partition.removeMixels(null), TypeError);

  // Removing one of two Mixels in one chunk rebuilds only the remaining cells.
  const a = new Mixel(1, 0, 0, 1, 1, 1, stone);
  const b = new Mixel(2, 0, 0, 1, 1, 1, stone);
  partition.addMixels([a, b]);
  partition.removeMixel(a);
  assert.equal(partition.occupiedAt(1, 0, 0), false);
  assert.equal(partition.occupiedAt(2, 0, 0), true);
  assert.equal(partition.mixelAt(2, 0, 0), b);
  assert.equal(partition.mixelAt(1, 0, 0), null);
  assert.equal(partition.removeMixel(b).chunkCount, 0);
});

test('Partition.topOccupiedAt finds the highest full Planck in a column across chunks', () => {
  const partition = new Partition();
  const earth = {kind: 'earth'};
  partition.addMixels([
    new Mixel(5, 2, 7, 1, 3, 1, earth),
    new Mixel(5, ROOT + 1, 7, 1, 2, 1, earth),
    new Mixel(PERIOD - 1, 0, 0, 1, 1, 1, earth)
  ]);
  assert.equal(partition.topOccupiedAt(5, 7), ROOT + 2, 'top of the upper Mixel');
  assert.equal(partition.topOccupiedAt(5, 7, ROOT + 1), ROOT + 1);
  assert.equal(partition.topOccupiedAt(5, 7, ROOT), 4, 'skips to the lower chunk when limited');
  assert.equal(partition.topOccupiedAt(5, 7, 3), 3);
  assert.equal(partition.topOccupiedAt(5, 7, 1), null);
  assert.equal(partition.topOccupiedAt(6, 7), null, 'empty neighbour column');
  assert.equal(partition.topOccupiedAt(-1, 0), 0, 'wraps X through the period');
  assert.equal(partition.topOccupiedAt(PERIOD - 1, 0), 0);
  assert.equal(partition.topOccupiedAt(-1 - PERIOD, 0), 0);
  assert.equal(partition.topOccupiedAt(5, 7, LIMIT + 100), ROOT + 2, 'clamps to the world top');
  assert.equal(partition.topOccupiedAt(5, 7, -LIMIT - 1), null, 'below the world is empty');
  assert.equal(new Partition().topOccupiedAt(0, 0), null);

  const full = new Partition();
  full.install({chunks: [{cx: 0, cy: 0, cz: 0, root: true}], mixels: []});
  assert.equal(full.topOccupiedAt(0, 0), ROOT - 1, 'uniform full root answers at its top');
  assert.equal(full.topOccupiedAt(ROOT - 1, ROOT - 1, ROOT - 3), ROOT - 3, 'limited inside a uniform root');
  assert.throws(() => partition.topOccupiedAt(0.5, 0), TypeError);
  assert.throws(() => partition.topOccupiedAt(0, 0, NaN), TypeError);
});

test('Partition.topSolidAt skips non-solid water and finds terrain below it', () => {
  const partition = new Partition();
  const earth = {kind: 'earth', solid: true};
  const water = {kind: 'water', solid: false};
  partition.addMixels([
    new Mixel(5, -10, 7, 1, 10, 1, earth),
    new Mixel(5, 0, 7, 1, 5, 1, water),
    new Mixel(PERIOD - 1, -4, 0, 1, 4, 1, earth),
    new Mixel(PERIOD - 1, 0, 0, 1, 2, 1, water)
  ]);
  assert.equal(partition.topOccupiedAt(5, 7), 4, 'occupancy still sees the water top');
  assert.equal(partition.topSolidAt(5, 7), -1, 'solidity skips water down to terrain');
  assert.equal(partition.topSolidAt(5, 7, 4), -1);
  assert.equal(partition.topSolidAt(5, 7, -2), -2, 'fromY limits the solid query');
  assert.equal(partition.topSolidAt(6, 7), null);
  assert.equal(partition.topSolidAt(-1, 0), -1, 'wraps X through the period');
  assert.equal(partition.topSolidAt(5, 7, undefined, o => o.kind === 'water'), 4, 'custom filter');
  assert.throws(() => partition.topSolidAt(0.5, 0), TypeError);
  assert.throws(() => partition.topSolidAt(0, 0, NaN), TypeError);
});

test('packed Mixels install into the partition and match occupancy at every Planck', () => {
  const domain = {x: 62, y: 0, z: 9, w: 10, h: 6, l: 8};
  const mask = new Uint8Array(domain.w * domain.h * domain.l);
  for (let z = 0; z < domain.l; z++) for (let x = 0; x < domain.w; x++) {
    const h = ((x * 5 + z * 3 + 1) % (domain.h + 1));
    for (let y = 0; y < h; y++) mask[x + domain.w * (z + domain.l * y)] = 1;
  }
  const dirt = {kind: 'dirt'};
  const mixels = packMixels({...domain, solid: mask, occupant: dirt});
  assert.ok(mixels.length > 0);
  const partition = new Partition();
  partition.addMixels(mixels);
  assert.equal(partition.mixelCount, mixels.length, 'every packed Mixel is stored');
  for (let y = 0; y < domain.h; y++) for (let z = 0; z < domain.l; z++) for (let x = 0; x < domain.w; x++) {
    const solid = mask[x + domain.w * (z + domain.l * y)] === 1;
    const wx = domain.x + x, wy = domain.y + y, wz = domain.z + z;
    assert.equal(partition.occupiedAt(wx, wy, wz), solid);
    if (solid) assert.equal(partition.occupantAt(wx, wy, wz), dirt);
    else assert.equal(partition.occupantAt(wx, wy, wz), null);
  }
});
