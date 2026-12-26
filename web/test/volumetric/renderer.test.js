import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SPATIAL, RENDERING, DISPLAY, MATERIAL_STONE, MATERIAL_SOIL
} from '../../src/engine/volumetric/constants.js';
import {WorldStore} from '../../src/engine/volumetric/world-store.js';
import {Mixel} from '../../src/engine/volumetric/mixel.js';
import {AggregateBuilder} from '../../src/engine/volumetric/aggregate-builder.js';
import {MaterialRegistry, DEFAULT_MATERIALS} from '../../src/engine/volumetric/material-registry.js';
import {SoftwareRenderer} from '../../src/engine/volumetric/software-renderer.js';

const PLAN_METRES = SPATIAL.PLANCK_METRES;
const STONE = MATERIAL_STONE;
const DIRT = MATERIAL_SOIL;
const SKY = RENDERING.SKY_COLOR;
const AMBIENT = RENDERING.AMBIENT_LIGHT;
const DIFFUSE = RENDERING.DIFFUSE_LIGHT;
const sunLength = Math.hypot(RENDERING.SUN_DIRECTION.x, RENDERING.SUN_DIRECTION.y, RENDERING.SUN_DIRECTION.z);
const SUN = [RENDERING.SUN_DIRECTION.x / sunLength, RENDERING.SUN_DIRECTION.y / sunLength, RENDERING.SUN_DIRECTION.z / sunLength];

function atPlanck(x, y, z, yaw = Math.PI, pitch = 0) {
  return {x: x * PLAN_METRES, y: y * PLAN_METRES, z: z * PLAN_METRES, yaw, pitch};
}

function shaded(material, normal = [0, 0, -1]) {
  const rgb = DEFAULT_MATERIALS.rgb(material);
  const ndl = Math.max(0, normal[0] * SUN[0] + normal[1] * SUN[1] + normal[2] * SUN[2]);
  const light = AMBIENT + DIFFUSE * ndl;
  return [rgb[0] * light, rgb[1] * light, rgb[2] * light];
}

function rgb255(color) {
  return color.map(c => Math.round(Math.min(1, Math.max(0, c)) * 255));
}

function pixel(result, x, y) {
  const offset = (y * result.width + x) * 4;
  return [result.pixels[offset], result.pixels[offset + 1], result.pixels[offset + 2], result.pixels[offset + 3]];
}

function assertNear(actual, expected, tolerance = 1, message = '') {
  for (let i = 0; i < 3; i++)
    assert.ok(Math.abs(actual[i] - expected[i]) <= tolerance,
      `${message} channel ${i}: ${actual[i]} vs ${expected[i]}`);
  assert.equal(actual[3] ?? 255, 255);
}

function build(store, root) {
  const builder = new AggregateBuilder(store, {root});
  builder.update();
  return builder;
}

function render(builder, camera, width, height, renderer = new SoftwareRenderer()) {
  return renderer.render({roots: [builder.root], camera, width, height});
}

test('renderer draws a full uniform extent with a sharp silhouette and material colour', () => {
  const store = new WorldStore();
  store.add(new Mixel(0, 0, 0, 16, 16, 16, STONE, null));
  const builder = build(store, {level: 4, cx: 0, cy: 0, cz: 0});
  const renderer = new SoftwareRenderer();
  const result = render(builder, atPlanck(8, 8, -20), 64, 32, renderer);
  assert.equal(result.width, 64);
  assert.equal(result.height, 32);
  const sky = rgb255(SKY);
  const stone = rgb255(shaded(STONE));
  assertNear(pixel(result, 0, 0), sky, 1, 'corner sky');
  const center = pixel(result, 32, 16);
  assertNear(center, stone, 1, 'center full hit');
  assert.ok(result.stats.fullHits > 0);
  assert.equal(result.stats.mixedProxies, 0);
  assert.equal(result.stats.descentSteps, 0);

  let nonSky = 0;
  let minX = 64, maxX = -1, minY = 32, maxY = -1;
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 64; x++) {
      const px = pixel(result, x, y);
      if (px[0] === sky[0] && px[1] === sky[1] && px[2] === sky[2]) continue;
      nonSky++;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      assertNear(px, stone, 1, 'every hit pixel is the exact material colour');
    }
  }
  assert.ok(nonSky > 100, 'cube covers a visible area');
  assert.ok(maxX - minX + 1 >= 10 && maxY - minY + 1 >= 10, 'cube silhouette has a real area');
  assert.ok(maxX - minX + 1 <= 25 && maxY - minY + 1 <= 25, 'cube silhouette is bounded');
  builder.dispose();
});

test('renderer preserves distinct material colours and direct hits through a mixed root', () => {
  const store = new WorldStore();
  store.add(new Mixel(0, 0, 0, 8, 16, 16, STONE, null));
  store.add(new Mixel(8, 0, 0, 8, 16, 16, DIRT, null));
  const builder = build(store, {level: 4, cx: 0, cy: 0, cz: 0});
  const result = render(builder, atPlanck(8, 8, -20), 64, 32);
  const stone = rgb255(shaded(STONE));
  const dirt = rgb255(shaded(DIRT));
  let stoneCount = 0, dirtCount = 0;
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 64; x++) {
      const px = pixel(result, x, y);
      if (px[0] === stone[0] && px[1] === stone[1] && px[2] === stone[2]) stoneCount++;
      else if (px[0] === dirt[0] && px[1] === dirt[1] && px[2] === dirt[2]) dirtCount++;
      else assertNear(px, rgb255(SKY), 1, 'only sky or exact materials appear');
    }
  }
  assert.ok(stoneCount > 100 && dirtCount > 100, 'both material regions are visible');
  assert.equal(result.stats.mixedProxies, 0, 'full child cells are direct hits');
  assert.ok(result.stats.fullHits > 0);
  assert.ok(result.stats.descentSteps > 0, 'mixed root descends to full cells');
  builder.dispose();
});

test('projection-based detail changes with sampling resolution and camera position', () => {
  const store = new WorldStore();
  store.add(new Mixel(0, 0, 0, 2, 2, 2, STONE, null));
  const builder = build(store, {level: 4, cx: 0, cy: 0, cz: 0});
  const renderer = new SoftwareRenderer();
  const camera = atPlanck(1, 1, -30);
  const low = render(builder, camera, 17, 9, renderer);
  const high = render(builder, camera, 129, 65, renderer);
  assert.ok(high.stats.fPixels > low.stats.fPixels, 'more samples give more pixels per unit angle');
  assert.ok(high.stats.descentSteps > low.stats.descentSteps, 'high resolution descends further');
  assert.ok(low.stats.mixedProxies > high.stats.mixedProxies, 'low resolution uses cached mixed proxies');

  const stone = shaded(STONE);
  const sky = SKY;
  const lowCenter = pixel(low, 8, 4);
  const highCenter = pixel(high, 64, 32);
  const alpha = 8 / 64;
  const lowExpected = rgb255([
    alpha * stone[0] + (1 - alpha) * sky[0],
    alpha * stone[1] + (1 - alpha) * sky[1],
    alpha * stone[2] + (1 - alpha) * sky[2]
  ]);
  assertNear(lowCenter, lowExpected, 1, 'low resolution blends the mixed proxy over sky');
  assertNear(highCenter, rgb255(stone), 1, 'high resolution resolves the exact full cube');

  const closeLow = render(builder, atPlanck(1, 1, -5), 17, 9, renderer);
  assert.ok(closeLow.stats.descentSteps > low.stats.descentSteps, 'closer camera selects more detail');
  assertNear(pixel(closeLow, 8, 4), rgb255(stone), 1, 'close camera resolves the full cube at low resolution');
  builder.dispose();
});

test('thin structure is resolved when visible and becomes a partial proxy when subpixel', () => {
  const store = new WorldStore();
  store.add(new Mixel(7, 0, 0, 1, 16, 16, STONE, null));
  const builder = build(store, {level: 4, cx: 0, cy: 0, cz: 0});
  const renderer = new SoftwareRenderer();
  const near = render(builder, atPlanck(7.5, 7.5, -10), 65, 33, renderer);
  const stoneColor = shaded(STONE);
  const stone = rgb255(stoneColor);
  const sky = rgb255(SKY);
  assertNear(pixel(near, 32, 16), stone, 1, 'thin wall face is resolved directly');
  assertNear(pixel(near, 2, 16), sky, 1, 'background beside the thin wall is sky');
  let nonSky = 0, minX = 65, maxX = -1;
  for (let y = 0; y < 33; y++) {
    for (let x = 0; x < 65; x++) {
      const px = pixel(near, x, y);
      if (px[0] === sky[0] && px[1] === sky[1] && px[2] === sky[2]) continue;
      nonSky++;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      assertNear(px, stone, 1, 'thin wall colour stays exact');
    }
  }
  assert.ok(nonSky > 0);
  assert.ok(maxX - minX + 1 <= 8, 'thin wall keeps a narrow silhouette');

  const far = render(builder, atPlanck(7.5, 7.5, -200), 17, 9, renderer);
  const farCenter = pixel(far, 8, 4);
  const alpha = 256 / 4096;
  const expectedFar = rgb255([
    alpha * stoneColor[0] + (1 - alpha) * SKY[0],
    alpha * stoneColor[1] + (1 - alpha) * SKY[1],
    alpha * stoneColor[2] + (1 - alpha) * SKY[2]
  ]);
  assertNear(farCenter, expectedFar, 1, 'subpixel thin structure uses a coverage proxy, not opaque fill');
  builder.dispose();
});

test('mixed proxy coverage blends with matter behind while full front matter occludes it', () => {
  const mixedStore = new WorldStore();
  mixedStore.add(new Mixel(2, 2, 0, 1, 1, 1, STONE, null));
  mixedStore.add(new Mixel(2, 2, 2, 2, 2, 2, DIRT, null));
  const mixedBuilder = build(mixedStore, {level: 2, cx: 0, cy: 0, cz: 0});
  const renderer = new SoftwareRenderer();
  const mixed = render(mixedBuilder, atPlanck(2, 2, -50), 65, 33, renderer);
  const stone = shaded(STONE);
  const dirt = shaded(DIRT);
  const alpha = 1 / 8;
  const expectedMixed = rgb255([
    alpha * stone[0] + (1 - alpha) * dirt[0],
    alpha * stone[1] + (1 - alpha) * dirt[1],
    alpha * stone[2] + (1 - alpha) * dirt[2]
  ]);
  const center = pixel(mixed, 32, 16);
  assertNear(center, expectedMixed, 2, 'mixed front proxy blends with the full cell behind');
  assert.ok(mixed.stats.mixedProxies > 0);
  assert.ok(mixed.stats.fullHits > 0);

  const solidStore = new WorldStore();
  solidStore.add(new Mixel(2, 2, 0, 2, 2, 2, STONE, null));
  solidStore.add(new Mixel(2, 2, 2, 2, 2, 2, DIRT, null));
  const solidBuilder = build(solidStore, {level: 2, cx: 0, cy: 0, cz: 0});
  const solid = render(solidBuilder, atPlanck(2, 2, -50), 65, 33, renderer);
  assertNear(pixel(solid, 32, 16), rgb255(stone), 1, 'full front cell occludes the cell behind');
  mixedBuilder.dispose();
  solidBuilder.dispose();
});

test('hierarchical traversal skips empty octants without visiting atomic cells', () => {
  const store = new WorldStore();
  store.add(new Mixel(0, 0, 0, 1, 1, 1, STONE, null), {repack: false});
  store.add(new Mixel(63, 63, 63, 1, 1, 1, DIRT, null), {repack: false});
  const builder = build(store, {level: 6, cx: 0, cy: 0, cz: 0});
  const renderer = new SoftwareRenderer();
  const result = render(builder, atPlanck(30, 30, 1), 32, 16, renderer);
  const pixels = result.width * result.height;
  assert.ok(result.stats.emptySkips > 0, 'empty child octants are skipped');
  assert.ok(result.stats.nodeTests < pixels * 64, 'sparse traversal is far below atomic enumeration');
  assert.deepEqual(pixel(result, 0, 0), rgb255(SKY).concat(255));
  builder.dispose();
});

test('MaterialRegistry and SoftwareRenderer validate their inputs', () => {
  const registry = new MaterialRegistry();
  assert.equal(registry.byKey('stone').id, STONE);
  assert.equal(DEFAULT_MATERIALS.require(STONE).phase, 'solid');
  assert.equal(DEFAULT_MATERIALS.rgb(STONE).length, 3);
  assert.equal(DEFAULT_MATERIALS.get(999), null);
  assert.throws(() => DEFAULT_MATERIALS.require(999), RangeError);
  assert.throws(() => new MaterialRegistry([]), TypeError);
  assert.throws(() => new MaterialRegistry([
    {id: 1, key: 'a', color: 0, phase: 'solid'},
    {id: 1, key: 'b', color: 0, phase: 'solid'}
  ]), RangeError);
  assert.throws(() => new MaterialRegistry([
    {id: 1, key: 'a', color: 0, phase: 'solid'},
    {id: 2, key: 'a', color: 0, phase: 'solid'}
  ]), RangeError);
  assert.throws(() => new MaterialRegistry([{id: 1, key: 'a', color: -1, phase: 'solid'}]), RangeError);

  assert.throws(() => new SoftwareRenderer({materials: null}), TypeError);
  assert.throws(() => new SoftwareRenderer({pixelFootprint: 0}), RangeError);
  assert.throws(() => new SoftwareRenderer({fovDegrees: 180}), RangeError);
  assert.throws(() => new SoftwareRenderer({planckMetres: 0}), RangeError);
  assert.throws(() => new SoftwareRenderer({datumMetres: {x: 0, y: 0}}), RangeError);
  assert.throws(() => new SoftwareRenderer({skyColor: [1, 2]}), TypeError);
  const renderer = new SoftwareRenderer();
  assert.throws(() => renderer.render({roots: null, camera: {x: 0, y: 0, z: 0}, width: 2, height: 1}), TypeError);
  assert.throws(() => renderer.render({roots: [], camera: null, width: 2, height: 1}), TypeError);
  assert.throws(() => renderer.render({roots: [], camera: {x: NaN, y: 0, z: 0}, width: 2, height: 1}), RangeError);
  assert.throws(() => renderer.render({roots: [], camera: {x: 0, y: 0, z: 0}, width: 0, height: 1}), RangeError);
  const empty = renderer.render({roots: [], camera: {x: 0, y: 0, z: 0}, width: 2, height: 1});
  assert.equal(empty.pixels.length, 8);
  assert.deepEqual(pixel(empty, 0, 0), rgb255(SKY).concat(255));
  assert.equal(empty.stats.rays, 2);
  assert.equal(DISPLAY.DISPLAY_ASPECT, 2);
});
