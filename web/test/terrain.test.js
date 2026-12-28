import test from 'node:test';
import assert from 'node:assert/strict';
import { MixelPacker } from '../src/core/MixelPacker.js';
import { PlanckPartition } from '../src/core/PlanckPartition.js';
import { SeededRandom, hashIntegers } from '../src/core/SeededRandom.js';
import { Biome } from '../src/terrain/Biome.js';
import { Noise2D } from '../src/terrain/Noise2D.js';
import { TerrainStreamer } from '../src/terrain/TerrainStreamer.js';

const MEADOW = {
  name: 'Meadow',
  minHeight: 4,
  maxHeight: 28,
  elevation: 0.4,
  relief: 0.6,
  featureSize: 80,
  octaves: 3,
  persistence: 0.5,
  lacunarity: 2,
  heightStep: 4,
  columnSize: 4,
  groundCoverDepth: 4,
  groundCoverColour: 0x4f7a3c,
  groundCoverBrightness: 240,
  undergroundColour: 0x5b4636,
  undergroundBrightness: 214,
  brightnessVariance: 0
};

test('SeededRandom repeats the same sequence for one seed', () => {
  const a = new SeededRandom(42);
  const b = new SeededRandom(42);
  const first = [a.next(), a.next(), a.next()];
  assert.deepEqual(first, [b.next(), b.next(), b.next()]);
  assert.notEqual(first[0], new SeededRandom(43).next());
  for (const value of first) assert.equal(value >= 0 && value < 1, true);
  a.reset();
  assert.equal(a.next(), first[0]);
  const roller = new SeededRandom(1);
  for (let i = 0; i < 50; i++) {
    const value = roller.integer(3, 5);
    assert.equal(Number.isInteger(value) && value >= 3 && value <= 5, true);
  }
  assert.equal(hashIntegers(7, 1, 2, 3), hashIntegers(7, 1, 2, 3));
  assert.notEqual(hashIntegers(7, 1, 2, 3), hashIntegers(8, 1, 2, 3));
  assert.notEqual(hashIntegers(7, 1, 2, 3), hashIntegers(7, 1, 2, 4));
  assert.throws(() => new SeededRandom(1.5), TypeError);
});

test('Noise2D is deterministic per seed and stays in [-1, 1]', () => {
  const noise = new Noise2D(99);
  assert.equal(noise.sample(1.25, -3.5), new Noise2D(99).sample(1.25, -3.5));
  assert.notEqual(noise.sample(1.25, -3.5), new Noise2D(100).sample(1.25, -3.5));
  assert.equal(noise.fractal(2.5, 4.25, { octaves: 1 }), noise.sample(2.5, 4.25));
  for (let i = 0; i < 200; i++) {
    const value = noise.fractal(i * 0.37, i * -0.21, { octaves: 3 });
    assert.equal(value >= -1 && value <= 1, true);
  }
});

test('Biome fills cover above underground with per-column Boxel brightness', () => {
  const biome = new Biome(MEADOW);
  const noise = new Noise2D(11);
  const partition = new PlanckPartition();
  const assign = (...args) => partition.assignVolume(...args);
  biome.fillColumn(assign, 0, 0, 11, noise);
  const height = biome.heightAt(0, 0, noise);
  for (let y = 0; y < height; y++) {
    const boxel = partition.boxelAt(1, y, 2);
    const cover = y >= height - biome.groundCoverDepth;
    assert.equal(boxel.colour, cover ? biome.groundCoverColour : biome.undergroundColour);
    assert.equal(boxel.brightness, cover ? biome.groundCoverBrightness : biome.undergroundBrightness);
    assert.equal(boxel.equals(partition.boxelAt(3, y, 3)), true);
  }
  assert.equal(partition.isOccupied(0, height, 0), false);

  const varied = new Biome({ ...MEADOW, brightnessVariance: 6 });
  const variedPartition = new PlanckPartition();
  varied.fillColumn((...args) => variedPartition.assignVolume(...args), 0, 0, 11, noise);
  const spot = variedPartition.boxelAt(2, height - 1, 2);
  assert.equal(spot.colour, varied.groundCoverColour);
  assert.equal(spot.brightness >= 234 && spot.brightness <= 246, true);
  assert.equal(spot.equals(variedPartition.boxelAt(0, height - 1, 3)), true);
});

test('Biome keeps heights inside min and max and aligns them to heightStep', () => {
  const biome = new Biome(MEADOW);
  const noise = new Noise2D(5);
  const heights = new Set();
  for (let z = -160; z <= 160; z += 4) {
    for (let x = -160; x <= 160; x += 4) {
      const height = biome.heightAt(x, z, noise);
      heights.add(height);
      assert.equal(height >= biome.minHeight && height <= biome.maxHeight, true);
      assert.equal(height % biome.heightStep, 0);
    }
  }
  assert.equal(heights.size > 1, true);
  const flat = new Biome({ ...MEADOW, minHeight: 8, maxHeight: 8, elevation: 0.5, relief: 0 });
  assert.equal(flat.heightAt(123, -456, noise), 8);
  assert.throws(() => new Biome({ ...MEADOW, minHeight: 30 }), RangeError);
  assert.throws(() => new Biome({ ...MEADOW, maxHeight: 9 }), RangeError);
  assert.throws(() => new Biome({ ...MEADOW, columnSize: 3 }), RangeError);
  assert.throws(() => new Biome({ ...MEADOW, groundCoverColour: -1 }), RangeError);
  assert.throws(() => new Biome({ ...MEADOW, groundCoverBrightness: 199 }), RangeError);
  assert.throws(() => new Biome({ ...MEADOW, elevation: 1.5 }), RangeError);
});

test('Biome can be extended by overriding heightAt', () => {
  class PlateauBiome extends Biome {
    heightAt() { return this.maxHeight; }
  }
  const biome = new PlateauBiome({ ...MEADOW, maxHeight: 12 });
  assert.equal(biome.heightAt(40, -80, new Noise2D(1)), 12);
  const partition = new PlanckPartition();
  const streamer = new TerrainStreamer({ partition, biome, seed: 1, chunkSize: 16, radius: 0 });
  streamer.update(0, 0);
  assert.equal(partition.boxelAt(0, 11, 0).colour, 0x4f7a3c);
  assert.equal(partition.boxelAt(0, 7, 0).colour, 0x5b4636);
  assert.equal(partition.isOccupied(0, 12, 0), false);
});

test('TerrainStreamer streams seeded chunks around a focus and unloads them', () => {
  const partition = new PlanckPartition();
  const biome = new Biome(MEADOW);
  const streamer = new TerrainStreamer({ partition, biome, seed: 2026, chunkSize: 16, radius: 1 });
  assert.deepEqual(streamer.update(0, 0), { loaded: 9, unloaded: 0, changed: true });
  assert.equal(streamer.chunkCount, 9);
  assert.deepEqual(streamer.bounds, { minX: -16, maxX: 32, minY: 0, maxY: 28, minZ: -16, maxZ: 32 });
  const noise = new Noise2D(2026);
  for (let z = -16; z < 32; z += 4) {
    for (let x = -16; x < 32; x += 4) {
      const height = biome.heightAt(x, z, noise);
      assert.equal(partition.isOccupied(x, height, z), false);
      assert.equal(partition.boxelAt(x, height - 1, z).colour, biome.groundCoverColour);
      const coverBottom = Math.max(0, height - biome.groundCoverDepth);
      if (coverBottom > 0) assert.equal(partition.boxelAt(x, 0, z).colour, biome.undergroundColour);
    }
  }
  const points = [];
  for (let z = -8; z < 32; z += 8) {
    for (let x = -8; x < 32; x += 8) {
      for (const y of [0, 4, 8, 12, 16, 20, 24]) points.push([x, y, z]);
    }
  }
  const snapshot = points.map(([x, y, z]) => {
    const boxel = partition.boxelAt(x, y, z);
    return boxel ? [x, y, z, boxel.colour, boxel.brightness] : [x, y, z];
  });
  assert.deepEqual(streamer.update(0, 0), { loaded: 0, unloaded: 0, changed: false });
  assert.deepEqual(streamer.update(16, 0), { loaded: 3, unloaded: 3, changed: true });
  assert.equal(streamer.chunkCount, 9);
  assert.equal(partition.boxelAt(-8, 0, 0), null);
  assert.deepEqual(streamer.update(1600, 1600), { loaded: 9, unloaded: 9, changed: true });
  assert.equal(partition.boxelAt(16, 0, 16), null);
  assert.deepEqual(streamer.update(0, 0), { loaded: 9, unloaded: 9, changed: true });
  const again = points.map(([x, y, z]) => {
    const boxel = partition.boxelAt(x, y, z);
    return boxel ? [x, y, z, boxel.colour, boxel.brightness] : [x, y, z];
  });
  assert.deepEqual(again, snapshot);
});

test('TerrainStreamer gives repeatable terrain per seed and different terrain per seed', () => {
  const build = seed => {
    const partition = new PlanckPartition();
    const biome = new Biome({ ...MEADOW, brightnessVariance: 6 });
    const streamer = new TerrainStreamer({ partition, biome, seed, chunkSize: 16, radius: 1 });
    streamer.update(0, 0);
    return partition;
  };
  const first = build(1);
  const second = build(1);
  const other = build(2);
  let different = 0;
  for (let z = -16; z < 32; z += 4) {
    for (let x = -16; x < 32; x += 4) {
      for (let y = 0; y < 28; y += 4) {
        const a = first.boxelAt(x, y, z);
        const b = second.boxelAt(x, y, z);
        const c = other.boxelAt(x, y, z);
        assert.equal(a === null, b === null);
        if (a) assert.equal(a.equals(b), true);
        if ((a === null) !== (c === null)) different++;
      }
    }
  }
  assert.equal(different > 0, true);
});

test('MixelPacker packs streamed terrain into Mixels that match the boxels', () => {
  const partition = new PlanckPartition();
  const biome = new Biome({ ...MEADOW, brightnessVariance: 6 });
  const streamer = new TerrainStreamer({ partition, biome, seed: 7, chunkSize: 32, radius: 1 });
  streamer.update(0, 0);
  const mixels = new MixelPacker(partition).pack();
  assert.equal(mixels.some(m => m.colour === biome.groundCoverColour), true);
  assert.equal(mixels.some(m => m.colour === biome.undergroundColour), true);
  for (const mixel of mixels) {
    for (const [x, y, z] of [
      [mixel.minX, mixel.minY, mixel.minZ],
      [mixel.maxX - 1, mixel.maxY - 1, mixel.maxZ - 1],
      [mixel.minX, mixel.maxY - 1, mixel.minZ]
    ]) {
      const boxel = partition.boxelAt(x, y, z);
      assert.notEqual(boxel, null);
      assert.equal(boxel.colour, mixel.colour);
      assert.equal(boxel.brightness, mixel.brightnessAt(x, y, z));
    }
  }
  const noise = new Noise2D(7);
  let occupied = 0;
  for (let z = -32; z < 64; z += biome.columnSize) {
    for (let x = -32; x < 64; x += biome.columnSize) {
      occupied += biome.heightAt(x, z, noise) * biome.columnSize * biome.columnSize;
    }
  }
  assert.equal(mixels.reduce((sum, mixel) => sum + mixel.planckCount, 0), occupied);
});
