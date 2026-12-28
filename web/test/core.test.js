import test from 'node:test';
import assert from 'node:assert/strict';
import { Boxel } from '../src/core/Boxel.js';
import { CellAddress, packSpan } from '../src/core/CellAddress.js';
import { PlanckPartition } from '../src/core/PlanckPartition.js';
import { SPAN_BITS, SPAN_PLANCKS } from '../src/core/constants.js';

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
