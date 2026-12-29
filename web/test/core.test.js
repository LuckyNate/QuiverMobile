import test from 'node:test';
import assert from 'node:assert/strict';
import { Boxel } from '../src/core/Boxel.js';
import { CellAddress, packSpan } from '../src/core/CellAddress.js';
import { Mixel } from '../src/core/Mixel.js';
import { MixelPacker } from '../src/core/MixelPacker.js';
import { MixelTexture } from '../src/core/MixelTexture.js';
import { Planck } from '../src/core/Planck.js';
import { PlanckPartition } from '../src/core/PlanckPartition.js';
import { PLANCKS_PER_METRE, PLANCK_METRES, PLANCK_VOLUME_M3, SPAN_BITS, SPAN_METRES, SPAN_PLANCKS } from '../src/core/constants.js';

const STONE = new Boxel(0x7c8996, 230);
const GRASS = new Boxel(0x4f7a3c, 240);

test('Boxel is a 3D pixel with colour and brightness in [200, 255]', () => {
  const boxel = new Boxel(0x3366cc, 215);
  assert.equal(boxel.colour, 0x3366cc);
  assert.equal(boxel.brightness, 215);
  assert.equal(new Boxel(0x3366cc).brightness, 255);
  assert.equal(boxel.equals(new Boxel(0x3366cc, 215)), true);
  assert.equal(boxel.equals(new Boxel(0x3366cc, 216)), false);
  assert.equal(boxel.equals(new Boxel(0x3366cd, 215)), false);
  assert.equal(boxel.equals(null), false);
  assert.throws(() => new Boxel(0x1000000, 220), RangeError);
  assert.throws(() => new Boxel(-1, 220), RangeError);
  assert.throws(() => new Boxel(0x3366cc, 199), RangeError);
  assert.throws(() => new Boxel(0x3366cc, 256), RangeError);
  assert.throws(() => new Boxel(0x3366cc, 220.5), RangeError);
});

test('CellAddress uses integer span, local, path and key addressing', () => {
  const address = CellAddress.planck(1025, -1, 1024);
  assert.deepEqual(address.span, { x: 1, y: -1, z: 1 });
  assert.deepEqual(address.local, { x: 1, y: 1023, z: 0 });
  assert.equal(address.path, 306783379);
  assert.equal(address.key, 306783379);
  assert.equal(address.size, 1);
  assert.deepEqual([address.minX, address.maxX, address.minY, address.maxY], [1025, 1026, -1, 0]);
  assert.deepEqual([address.minZ, address.maxZ], [1024, 1025]);
  assert.equal(address.contains(1025, -1, 1024), true);
  assert.equal(address.contains(1025, -1, 1025), false);

  const negative = CellAddress.planck(-1, -1, -1);
  assert.deepEqual(negative.span, { x: -1, y: -1, z: -1 });
  assert.deepEqual(negative.local, { x: 1023, y: 1023, z: 1023 });
  assert.equal(negative.path, 2 ** 30 - 1);
});

test('CellAddress child, parent and alignment math round-trips', () => {
  const root = new CellAddress(SPAN_BITS, 0, 0, 0);
  const picks = [1, 0, 7, 3, 2, 6, 4, 5, 1, 2];
  let node = root;
  for (const pick of picks) {
    const child = node.child(pick);
    assert.equal(child.level, node.level - 1);
    assert.equal(child.childIndex(), pick);
    assert.equal(child.parent().equals(node), true);
    node = child;
  }
  assert.equal(node.level, 0);
  assert.equal(node.path, picks.reduce((path, digit) => path * 8 + digit, 0));
  assert.equal(CellAddress.planck(node.minX, node.minY, node.minZ).equals(node), true);

  const aligned = CellAddress.fromPlanck(32, -64, 96, 5);
  assert.deepEqual([aligned.minX, aligned.maxX, aligned.minY, aligned.maxY], [32, 64, -64, -32]);
  assert.deepEqual([aligned.minZ, aligned.maxZ], [96, 128]);
  assert.equal(aligned.size, 32);
  assert.throws(() => CellAddress.fromPlanck(33, 0, 0, 5), RangeError);

  assert.notEqual(packSpan(0, 0, 0), packSpan(-1, 0, 0));
  assert.equal(Number.isSafeInteger(packSpan(-65536, 65535, 0)), true);
  assert.throws(() => packSpan(65536, 0, 0), RangeError);
});

test('PlanckPartition collapses a uniform box of boxels into one octal cell', () => {
  const partition = new PlanckPartition();
  assert.equal(partition.boxelAt(5, 5, 5), null);
  assert.equal(partition.assignVolume(0, 0, 0, 16, 16, 16, STONE), true);
  assert.equal(partition.isOccupied(0, 0, 0), true);
  assert.equal(partition.isOccupied(15, 15, 15), true);
  assert.equal(partition.isOccupied(16, 16, 16), false);
  assert.equal(partition.boxelAt(8, 9, 10).equals(STONE), true);

  const cells = [];
  partition.forEachUniformCell(cell => cells.push(cell));
  assert.equal(cells.length, 1);
  assert.equal(cells[0].address.level, 4);
  assert.equal(cells[0].address.size, 16);
  assert.equal(partition.assignVolume(0, 0, 0, 16, 16, 16, STONE), false);
});

test('PlanckPartition keeps different boxel brightnesses apart', () => {
  const partition = new PlanckPartition();
  partition.assignVolume(0, 0, 0, 16, 16, 16, STONE);
  const brighter = new Boxel(0x7c8996, 250);
  partition.assignVolume(0, 0, 0, 8, 16, 16, brighter);
  const cells = [];
  partition.forEachUniformCell(cell => cells.push(cell));
  assert.equal(cells.length, 8);
  assert.equal(cells.every(cell => cell.address.level === 3), true);
  assert.equal(cells.filter(cell => cell.boxel.equals(brighter)).length, 4);
  assert.equal(cells.filter(cell => cell.boxel.equals(STONE)).length, 4);
});

test('PlanckPartition carves and collapses across levels', () => {
  const partition = new PlanckPartition();
  partition.assignVolume(0, 0, 0, SPAN_PLANCKS, SPAN_PLANCKS, SPAN_PLANCKS, GRASS);
  let cells = [];
  partition.forEachUniformCell(cell => cells.push(cell));
  assert.equal(partition.spanCount, 1);
  assert.equal(cells.length, 1);
  assert.equal(cells[0].address.level, SPAN_BITS);

  partition.assignVolume(0, 0, 0, 512, SPAN_PLANCKS, SPAN_PLANCKS, null);
  cells = [];
  partition.forEachUniformCell(cell => cells.push(cell));
  assert.equal(cells.length, 4);
  assert.equal(cells.every(cell => cell.address.level === SPAN_BITS - 1), true);
  assert.equal(partition.isOccupied(0, 0, 0), false);
  assert.equal(partition.isOccupied(512, 0, 0), true);
});

test('PlanckPartition assigns boxels across spans and through Planck handles', () => {
  const partition = new PlanckPartition();
  partition.assignVolume(-5, -5, -5, 5, 5, 5, STONE);
  assert.equal(partition.spanCount, 8);
  assert.equal(partition.isOccupied(-5, -5, -5), true);
  assert.equal(partition.isOccupied(4, 4, 4), true);
  assert.equal(partition.isOccupied(5, 5, 5), false);

  const planck = partition.planck(3, -2, 4);
  assert.equal(planck.occupied, true);
  assert.equal(planck.boxel.equals(STONE), true);
  planck.assign(GRASS);
  assert.equal(partition.boxelAt(3, -2, 4).equals(GRASS), true);
  planck.clear();
  assert.equal(planck.occupied, false);
  assert.equal(planck.boxel, null);

  partition.assignVolume(-5, -5, -5, 5, 5, 5, null);
  assert.equal(partition.spanCount, 0);
  assert.equal(partition.isOccupied(0, 0, 0), false);
});

test('Planck scale is 50 Plancks per metre', () => {
  assert.equal(PLANCKS_PER_METRE, 50);
  assert.equal(PLANCK_METRES, 0.02);
  assert.equal(PLANCK_VOLUME_M3, 0.02 ** 3);
  assert.equal(SPAN_METRES, 20.48);
  assert.equal(Planck.EDGE_METRES, 0.02);
  const planck = new PlanckPartition().planck(1, 0, 0);
  assert.equal(planck.centreMetres.x, 0.03);
});

test('MixelTexture keeps Boxel brightness per underlying cell', () => {
  const texture = MixelTexture.uniform(2, 1, 2, 8, 230);
  assert.deepEqual([texture.width, texture.height, texture.length, texture.cellSize], [2, 1, 2, 8]);
  assert.equal(texture.texelCount, 4);
  assert.equal(texture.at(1, 0, 1), 230);
  assert.equal(texture.equals(MixelTexture.uniform(2, 1, 2, 8, 230)), true);
  assert.equal(texture.equals(MixelTexture.uniform(2, 1, 2, 8, 229)), false);
  const values = new Uint8Array([220, 250, 235, 240]);
  const varied = new MixelTexture(2, 1, 2, 8, values);
  assert.equal(varied.at(0, 0, 0), 220);
  assert.equal(varied.at(1, 0, 0), 250);
  assert.equal(varied.at(0, 0, 1), 235);
  assert.equal(varied.at(1, 0, 1), 240);
  assert.throws(() => new MixelTexture(2, 1, 2, 8, new Uint8Array(3)), TypeError);
  assert.throws(() => new MixelTexture(2, 1, 2, 8, new Uint8Array(4)), RangeError);
  assert.throws(() => MixelTexture.uniform(2, 1, 2, 8, 199), RangeError);
  assert.throws(() => MixelTexture.uniform(0, 1, 2, 8, 230), RangeError);
});

test('Mixel is a rectangular prism with an integer address, 3D extents and a texture', () => {
  const texture = MixelTexture.uniform(6, 2, 10, 1, 230);
  const mixel = new Mixel(CellAddress.planck(-4, 8, 12), 6, 2, 10, 0x7c8996, texture);
  assert.deepEqual([mixel.x, mixel.y, mixel.z], [-4, 8, 12]);
  assert.deepEqual([mixel.width, mixel.height, mixel.length], [6, 2, 10]);
  assert.deepEqual([mixel.minX, mixel.maxX, mixel.minY, mixel.maxY], [-4, 2, 8, 10]);
  assert.deepEqual([mixel.minZ, mixel.maxZ], [12, 22]);
  assert.equal(mixel.colour, 0x7c8996);
  assert.equal(mixel.planckCount, 120);
  assert.equal(mixel.contains(-4, 8, 12), true);
  assert.equal(mixel.contains(1, 9, 21), true);
  assert.equal(mixel.contains(2, 8, 12), false);
  assert.equal(mixel.contains(-5, 8, 12), false);
  assert.equal(mixel.brightnessAt(-4, 8, 12), 230);
  assert.throws(() => mixel.brightnessAt(2, 8, 12), RangeError);
  assert.equal(mixel.equals(new Mixel(CellAddress.planck(-4, 8, 12), 6, 2, 10, 0x7c8996, MixelTexture.uniform(6, 2, 10, 1, 230))), true);
  assert.equal(mixel.equals(new Mixel(CellAddress.planck(-4, 8, 12), 6, 2, 10, 0x4f7a3c, texture)), false);
  assert.equal(mixel.equals(new Mixel(CellAddress.planck(-4, 8, 12), 6, 2, 10, 0x7c8996, MixelTexture.uniform(6, 2, 10, 1, 200))), false);

  const fromBounds = Mixel.fromBounds(0, 0, 0, 4, 2, 6, 0x4f7a3c, MixelTexture.uniform(4, 2, 6, 1, 240));
  assert.deepEqual([fromBounds.width, fromBounds.height, fromBounds.length], [4, 2, 6]);
  assert.throws(() => new Mixel(CellAddress.of(1, 0, 0, 0), 1, 1, 1, 0x7c8996, MixelTexture.uniform(1, 1, 1, 1, 230)), TypeError);
  assert.throws(() => new Mixel(CellAddress.planck(0, 0, 0), 0, 1, 1, 0x7c8996, MixelTexture.uniform(1, 1, 1, 1, 230)), RangeError);
  assert.throws(() => new Mixel(CellAddress.planck(0, 0, 0), 1, 1.5, 1, 0x7c8996, MixelTexture.uniform(1, 1, 1, 1, 230)), RangeError);
  assert.throws(() => new Mixel(CellAddress.planck(0, 0, 0), 1, 1, 1, -1, MixelTexture.uniform(1, 1, 1, 1, 230)), RangeError);
  assert.throws(() => new Mixel(CellAddress.planck(0, 0, 0), 1, 1, 1, 0x7c8996, null), TypeError);
  assert.throws(() => new Mixel(CellAddress.planck(0, 0, 0), 5, 2, 10, 0x7c8996, texture), RangeError);
});

test('MixelPacker greedily merges adjacent cells into one rectangular prism', () => {
  const partition = new PlanckPartition();
  partition.assignVolume(0, 0, 0, 16, 8, 32, STONE);
  const mixels = new MixelPacker(partition).pack();
  assert.equal(mixels.length, 1);
  const mixel = mixels[0];
  assert.equal(mixel.address.equals(CellAddress.planck(0, 0, 0)), true);
  assert.deepEqual([mixel.width, mixel.height, mixel.length], [16, 8, 32]);
  assert.equal(mixel.colour, 0x7c8996);
  assert.equal(mixel.planckCount, 16 * 8 * 32);
  assert.deepEqual([mixel.texture.width, mixel.texture.height, mixel.texture.length, mixel.texture.cellSize], [2, 1, 4, 8]);
  assert.equal(mixel.brightnessAt(0, 0, 0), 230);
  assert.equal(mixel.brightnessAt(15, 7, 31), 230);
});

test('MixelPacker merges similar material across brightness and keeps the boxel texture', () => {
  const partition = new PlanckPartition();
  const grassDim = new Boxel(0x4f7a3c, 220);
  const grassBright = new Boxel(0x4f7a3c, 250);
  partition.assignVolume(0, 0, 0, 16, 8, 16, grassDim);
  partition.assignVolume(8, 0, 0, 16, 8, 16, grassBright);
  const mixels = new MixelPacker(partition).pack();
  assert.equal(mixels.length, 1);
  const mixel = mixels[0];
  assert.equal(mixel.colour, 0x4f7a3c);
  assert.deepEqual([mixel.width, mixel.height, mixel.length], [16, 8, 16]);
  assert.deepEqual([mixel.texture.width, mixel.texture.height, mixel.texture.length, mixel.texture.cellSize], [2, 1, 2, 8]);
  assert.equal(mixel.brightnessAt(0, 0, 0), 220);
  assert.equal(mixel.brightnessAt(8, 0, 0), 250);
  assert.equal(mixel.brightnessAt(8, 7, 15), 250);
  for (let y = 0; y < 8; y++) {
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x < 16; x++) {
        assert.equal(mixel.brightnessAt(x, y, z), partition.boxelAt(x, y, z).brightness);
      }
    }
  }
});

test('MixelPacker separates different materials and merges across spans', () => {
  const partition = new PlanckPartition();
  partition.assignVolume(0, 0, 0, 16, 8, 16, STONE);
  partition.assignVolume(8, 0, 0, 16, 8, 16, GRASS);
  let mixels = new MixelPacker(partition).pack();
  assert.deepEqual(mixels.map(m => [m.x, m.width, m.height, m.length, m.colour]), [[0, 8, 8, 16, 0x7c8996], [8, 8, 8, 16, 0x4f7a3c]]);

  const wide = new PlanckPartition();
  wide.assignVolume(0, 0, 0, 2048, 8, 8, GRASS);
  mixels = new MixelPacker(wide).pack();
  assert.equal(wide.spanCount, 2);
  assert.equal(mixels.length, 1);
  assert.equal(mixels[0].address.equals(CellAddress.planck(0, 0, 0)), true);
  assert.deepEqual([mixels[0].width, mixels[0].height, mixels[0].length], [2048, 8, 8]);
  assert.deepEqual([mixels[0].texture.width, mixels[0].texture.height, mixels[0].texture.length], [256, 1, 1]);
  assert.equal(mixels[0].texture.cellSize, 8);
});

test('MixelPacker merges across octree levels into the largest block and samples its texture', () => {
  const partition = new PlanckPartition();
  const grassDim = new Boxel(0x4f7a3c, 220);
  const grassBright = new Boxel(0x4f7a3c, 250);
  partition.assignVolume(0, 0, 0, 12, 8, 12, grassDim);
  partition.assignVolume(8, 0, 0, 12, 8, 12, grassBright);
  const levels = new Set();
  partition.forEachUniformCell(cell => levels.add(cell.address.level));
  assert.equal(levels.size > 1, true);
  const mixels = new MixelPacker(partition).pack();
  assert.equal(mixels.length, 1);
  const mixel = mixels[0];
  assert.equal(mixel.colour, 0x4f7a3c);
  assert.deepEqual([mixel.x, mixel.y, mixel.z], [0, 0, 0]);
  assert.deepEqual([mixel.width, mixel.height, mixel.length], [12, 8, 12]);
  assert.deepEqual([mixel.texture.width, mixel.texture.height, mixel.texture.length, mixel.texture.cellSize], [3, 2, 3, 4]);
  assert.equal(mixel.brightnessAt(0, 0, 0), 220);
  assert.equal(mixel.brightnessAt(7, 7, 11), 220);
  assert.equal(mixel.brightnessAt(8, 0, 0), 250);
  assert.equal(mixel.brightnessAt(11, 7, 11), 250);
  for (let y = 0; y < 8; y++) {
    for (let z = 0; z < 12; z++) {
      for (let x = 0; x < 12; x++) {
        assert.equal(mixel.brightnessAt(x, y, z), partition.boxelAt(x, y, z).brightness);
      }
    }
  }
});

test('MixelPacker covers every occupied Planck exactly once with matching boxels', () => {
  const partition = new PlanckPartition();
  partition.assignVolume(0, 0, 0, 16, 8, 16, STONE);
  partition.assignVolume(16, 0, 0, 24, 4, 8, GRASS);
  partition.assignVolume(0, 8, 0, 8, 16, 8, GRASS);
  const mixels = new MixelPacker(partition).pack();
  const covered = new Map();
  for (const mixel of mixels) {
    for (let y = mixel.minY; y < mixel.maxY; y++) {
      for (let z = mixel.minZ; z < mixel.maxZ; z++) {
        for (let x = mixel.minX; x < mixel.maxX; x++) {
          const key = `${x},${y},${z}`;
          covered.set(key, (covered.get(key) ?? 0) + 1);
          const boxel = partition.boxelAt(x, y, z);
          assert.equal(boxel.colour, mixel.colour);
          assert.equal(boxel.brightness, mixel.brightnessAt(x, y, z));
        }
      }
    }
  }
  for (let y = 0; y < 16; y++) {
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x < 24; x++) {
        const occupied = partition.isOccupied(x, y, z);
        assert.equal(covered.get(`${x},${y},${z}`) ?? 0, occupied ? 1 : 0);
      }
    }
  }
});
