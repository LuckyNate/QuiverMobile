import test from 'node:test';
import assert from 'node:assert/strict';
import { Boxel } from '../src/core/Boxel.js';
import { MixelPacker } from '../src/core/MixelPacker.js';
import { PlanckPartition } from '../src/core/PlanckPartition.js';
import { SeededRandom, hashIntegers } from '../src/core/SeededRandom.js';
import { PLANCKS_PER_METRE } from '../src/core/constants.js';
import { Biome } from '../src/terrain/Biome.js';
import { Noise2D } from '../src/terrain/Noise2D.js';
import { TerrainStreamer } from '../src/terrain/TerrainStreamer.js';
import {
  TERRAIN_LOD_DISTANCES,
  TERRAIN_LOD_LEVELS,
  TERRAIN_MAX_LOD_LEVEL,
  TerrainChunk,
  terrainLevelForDistance
} from '../src/terrain/TerrainChunk.js';

const MEADOW = {
  name: 'Meadow',
  minHeight: 8,
  maxHeight: 64,
  elevation: 0.4,
  relief: 0.7,
  featureSize: 64,
  octaves: 3,
  persistence: 0.5,
  lacunarity: 2,
  groundCoverDepth: 1,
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

test('Biome builds a continuous seeded heightmap in whole Plancks without a fixed step', () => {
  const biome = new Biome(MEADOW);
  const noise = new Noise2D(5);
  const heights = new Set();
  let off32 = 0;
  for (let z = -160; z <= 160; z += 4) {
    for (let x = -160; x <= 160; x += 4) {
      const height = biome.heightAt(x, z, noise);
      heights.add(height);
      assert.equal(Number.isInteger(height), true);
      assert.equal(height >= biome.minHeight && height <= biome.maxHeight, true);
      if (height % 32 !== 0) off32++;
    }
  }
  assert.equal(heights.size > 1, true);
  assert.equal(off32 > 0, true);
  const flat = new Biome({ ...MEADOW, minHeight: 8, maxHeight: 8, elevation: 0.5, relief: 0 });
  assert.equal(flat.heightAt(123, -456, noise), 8);
  assert.throws(() => new Biome({ ...MEADOW, maxHeight: 0 }), RangeError);
  assert.throws(() => new Biome({ ...MEADOW, minHeight: 40, maxHeight: 30 }), RangeError);
  assert.throws(() => new Biome({ ...MEADOW, minHeight: 8.5 }), RangeError);
  assert.throws(() => new Biome({ ...MEADOW, groundCoverColour: -1 }), RangeError);
  assert.throws(() => new Biome({ ...MEADOW, groundCoverBrightness: 199 }), RangeError);
  assert.throws(() => new Biome({ ...MEADOW, elevation: 1.5 }), RangeError);
});

test('Biome boxels are 3D pixels: cover above underground, each cover pixel with its own shade', () => {
  const biome = new Biome(MEADOW);
  const noise = new Noise2D(11);
  const height = biome.heightAt(10, 20, noise);
  assert.equal(biome.boxelAt(10, height - 1, 20, height, 7).colour, biome.groundCoverColour);
  assert.equal(biome.boxelAt(10, height - 1, 20, height, 7).brightness, biome.groundCoverBrightness);
  assert.equal(biome.boxelAt(10, 0, 20, height, 7).colour, biome.undergroundColour);
  assert.equal(biome.boxelAt(10, 0, 20, height, 7).brightness, biome.undergroundBrightness);

  const varied = new Biome({ ...MEADOW, brightnessVariance: 6 });
  const shades = new Set();
  for (let x = 0; x < 64; x++) {
    const spot = varied.boxelAt(x, height - 1, 20, height, 7);
    assert.equal(spot.colour, varied.groundCoverColour);
    assert.equal(spot.brightness >= 234 && spot.brightness <= 246, true);
    assert.equal(spot.equals(varied.boxelAt(x, height - 1, 20, height, 7)), true);
    shades.add(spot.brightness);
  }
  assert.equal(shades.size > 1, true);
  assert.equal(varied.boxelAt(10, 0, 20, height, 7).brightness, varied.undergroundBrightness);
});

test('Terrain lens bands map to their octree cell levels', () => {
  assert.deepEqual([...TERRAIN_LOD_DISTANCES], [1, 2, 5, 12, 24].map(m => m * PLANCKS_PER_METRE));
  assert.deepEqual([...TERRAIN_LOD_LEVELS], [0, 1, 2, 3, 4, 5]);
  for (let band = 1; band < TERRAIN_LOD_LEVELS.length; band++) {
    assert.equal(TERRAIN_LOD_LEVELS[band] > TERRAIN_LOD_LEVELS[band - 1], true);
  }
  assert.equal(terrainLevelForDistance(0), 0);
  assert.equal(terrainLevelForDistance(1 * PLANCKS_PER_METRE), 0);
  assert.equal(terrainLevelForDistance(1 * PLANCKS_PER_METRE + 1), 1);
  assert.equal(terrainLevelForDistance(2 * PLANCKS_PER_METRE), 1);
  assert.equal(terrainLevelForDistance(2 * PLANCKS_PER_METRE + 1), 2);
  assert.equal(terrainLevelForDistance(5 * PLANCKS_PER_METRE), 2);
  assert.equal(terrainLevelForDistance(5 * PLANCKS_PER_METRE + 1), 3);
  assert.equal(terrainLevelForDistance(12 * PLANCKS_PER_METRE), 3);
  assert.equal(terrainLevelForDistance(12 * PLANCKS_PER_METRE + 1), 4);
  assert.equal(terrainLevelForDistance(24 * PLANCKS_PER_METRE), 4);
  assert.equal(terrainLevelForDistance(24 * PLANCKS_PER_METRE + 1), TERRAIN_MAX_LOD_LEVEL);
  assert.equal(terrainLevelForDistance(64 * PLANCKS_PER_METRE), TERRAIN_MAX_LOD_LEVEL);
});

test('Biome can be extended by overriding heightAt', () => {
  class PlateauBiome extends Biome {
    heightAt() { return this.maxHeight; }
  }
  const biome = new PlateauBiome({ ...MEADOW, minHeight: 8, maxHeight: 12, groundCoverDepth: 8 });
  assert.equal(biome.heightAt(40, -80, new Noise2D(1)), 12);
  const partition = new PlanckPartition();
  const streamer = new TerrainStreamer({ partition, biome, seed: 1, chunkSize: 16, radius: 0 });
  streamer.update(0, 0);
  assert.equal(partition.boxelAt(0, 11, 0).colour, 0x4f7a3c);
  assert.equal(partition.boxelAt(0, 1, 0).colour, 0x5b4636);
  assert.equal(partition.isOccupied(0, 12, 0), false);
});

test('TerrainStreamer streams heightmap chunks around a focus and unloads them', () => {
  const partition = new PlanckPartition();
  const biome = new Biome({ ...MEADOW, brightnessVariance: 6 });
  const streamer = new TerrainStreamer({ partition, biome, seed: 2026, chunkSize: 32, radius: 1 });
  assert.deepEqual(streamer.update(0, 0), { loaded: 9, unloaded: 0, changed: true });
  assert.equal(streamer.chunkCount, 9);
  assert.deepEqual(streamer.bounds, { minX: -32, maxX: 64, minY: 0, maxY: 64, minZ: -32, maxZ: 64 });
  let covered = 0;
  let underground = 0;
  const tops = new Set();
  for (let z = -32; z < 64; z += 4) {
    for (let x = -32; x < 64; x += 4) {
      assert.equal(partition.isOccupied(x, biome.maxHeight, z), false);
      assert.equal(partition.isOccupied(x, 0, z), true);
      assert.equal(partition.boxelAt(x, 0, z) !== null, true);
      if (partition.boxelAt(x, 0, z).colour === biome.groundCoverColour) covered++;
      if (partition.boxelAt(x, 0, z).colour === biome.undergroundColour) underground++;
      let top = biome.maxHeight;
      while (top > 0 && !partition.isOccupied(x, top - 1, z)) top--;
      assert.equal(top > 0, true);
      tops.add(top);
    }
  }
  assert.equal(covered > 0 || underground > 0, true);
  assert.equal(underground > 0, true);
  assert.equal(tops.size > 1, true);
  assert.equal([...tops].some(top => top % 32 !== 0), true);

  const points = [];
  for (let z = -24; z < 64; z += 8) {
    for (let x = -24; x < 64; x += 8) {
      for (let y = 0; y < 32; y += 4) points.push([x, y, z]);
    }
  }
  const snapshot = points.map(([x, y, z]) => {
    const boxel = partition.boxelAt(x, y, z);
    return boxel ? [x, y, z, boxel.colour, boxel.brightness] : [x, y, z];
  });
  assert.deepEqual(streamer.update(0, 0), { loaded: 0, unloaded: 0, changed: false });
  assert.equal(streamer.update(1600, 1600).loaded, 9);
  assert.equal(streamer.chunkCount, 9);
  assert.equal(partition.boxelAt(-24, 0, -24), null);
  assert.equal(streamer.update(0, 0).loaded, 9);
  const again = points.map(([x, y, z]) => {
    const boxel = partition.boxelAt(x, y, z);
    return boxel ? [x, y, z, boxel.colour, boxel.brightness] : [x, y, z];
  });
  assert.deepEqual(again, snapshot);
});

test('TerrainStreamer rebuilds terrain for a new LOD focus and is repeatable per seed', () => {
  const build = (seed, focusX, focusZ) => {
    const partition = new PlanckPartition();
    const biome = new Biome({ ...MEADOW, brightnessVariance: 6 });
    const streamer = new TerrainStreamer({
      partition, biome, seed, chunkSize: 64, radius: 1, lodStep: 32
    });
    streamer.update(focusX, focusZ);
    return { partition, streamer };
  };
  const first = build(1, 0, 0);
  const second = build(1, 0, 0);
  const other = build(2, 0, 0);
  const moved = build(1, 64, 0);
  for (const [x, y, z] of [[0, 0, 0], [12, 8, 4], [30, 16, 20], [-20, 4, -10]]) {
    const a = first.partition.boxelAt(x, y, z);
    const b = second.partition.boxelAt(x, y, z);
    assert.equal(a === null, b === null);
    if (a) assert.equal(a.equals(b), true);
  }
  let different = 0;
  let movedDifferent = 0;
  const differs = (a, b) => (a === null) !== (b === null) || (a !== null && !a.equals(b));
  for (let y = 0; y <= 32; y += 4) {
    for (let z = -32; z < 32; z += 4) {
      for (let x = -32; x < 32; x += 4) {
        const a = first.partition.boxelAt(x, y, z);
        const c = other.partition.boxelAt(x, y, z);
        const d = moved.partition.boxelAt(x, y, z);
        if (differs(a, c)) different++;
        if (differs(a, d)) movedDifferent++;
      }
    }
  }
  assert.equal(different > 0, true);
  assert.equal(movedDifferent > 0, true);
});

test('TerrainChunk updates only leaves whose LOD changed and reports their tiles', () => {
  const partition = new PlanckPartition();
  const biome = new Biome({ ...MEADOW, brightnessVariance: 6 });
  const noise = new Noise2D(9);
  const chunk = new TerrainChunk({
    cx: 0, cz: 0, size: 512, biome, seed: 9, noise, tileSize: 64
  });
  const first = chunk.update(partition, { focusX: -250, focusZ: -250 });
  assert.equal(first.size, 64);
  assert.deepEqual([...chunk.update(partition, { focusX: -250, focusZ: -250 })], []);
  let cellsNear = 0;
  partition.forEachUniformCell(cell => {
    if (cell.address.minX < 512) cellsNear++;
  });
  const second = chunk.update(partition, { focusX: -450, focusZ: -250 });
  assert.equal(second.size > 0, true);
  assert.equal(second.size < first.size, true);
  let cellsFar = 0;
  partition.forEachUniformCell(() => { cellsFar++; });
  assert.equal(cellsFar <= cellsNear, true);
  assert.deepEqual([...chunk.update(partition, { focusX: -450, focusZ: -250 })], []);
});

test('TerrainChunk puts Planck cells near the focus and coarser cells far away', () => {
  class StepsBiome extends Biome {
    heightAt(x, z) {
      const wrap = ((x * 5 + z * 11) % 12 + 12) % 12;
      return 16 + wrap;
    }
  }
  const partition = new PlanckPartition();
  const biome = new StepsBiome({
    ...MEADOW, name: 'Steps', minHeight: 16, maxHeight: 28, groundCoverDepth: 1,
    brightnessVariance: 0
  });
  const chunk = new TerrainChunk({
    cx: 0, cz: 0, size: 512, biome, seed: 3, noise: new Noise2D(3), tileSize: 256
  });
  const countLevel = (level, minX, minZ, maxX, maxZ) => {
    let count = 0;
    partition.forEachUniformCellIn(minX, 0, minZ, maxX, biome.maxHeight, maxZ, cell => {
      if (cell.address.level === level) count++;
    });
    return count;
  };
  const first = chunk.update(partition, { focusX: 0, focusZ: 0 });
  assert.equal(first.size > 0, true);
  assert.equal(countLevel(0, 0, 0, 40, 40) > 0, true);
  assert.equal(countLevel(1, 52, 52, 96, 96) > 0, true);
  assert.equal(countLevel(2, 104, 104, 190, 190) > 0, true);
  assert.equal(countLevel(0, 104, 104, 190, 190), 0);
  assert.equal(countLevel(1, 104, 104, 190, 190), 0);
  assert.equal(countLevel(0, 240, 240, 300, 300), 0);

  const second = chunk.update(partition, { focusX: 300, focusZ: 300 });
  assert.equal(second.size > 0, true);
  assert.equal(countLevel(0, 260, 260, 300, 300) > 0, true);
  assert.equal(countLevel(0, 0, 0, 40, 40), 0);
  assert.equal(countLevel(1, 0, 0, 40, 40), 0);
});

test('Terrain ground near the focus is exact-height Boxels with their own brightness', () => {
  const biome = new Biome({
    ...MEADOW, name: 'Pixels', minHeight: 8, maxHeight: 64, featureSize: 64, octaves: 3,
    groundCoverDepth: 1, brightnessVariance: 12
  });
  const partition = new PlanckPartition();
  const noise = new Noise2D(33);
  const chunk = new TerrainChunk({ cx: 0, cz: 0, size: 128, biome, seed: 33, noise, tileSize: 64 });
  chunk.update(partition, { focusX: 24, focusZ: 24 });
  const shades = new Set();
  for (let z = 0; z < 48; z++) {
    for (let x = 0; x < 48; x++) {
      const top = biome.heightAt(x, z, noise);
      assert.equal(partition.isOccupied(x, top, z), false);
      assert.equal(partition.isOccupied(x, top - 1, z), true);
      const boxel = partition.boxelAt(x, top - 1, z);
      assert.equal(boxel.colour, biome.groundCoverColour);
      assert.equal(boxel.equals(biome.boxelAt(x, top - 1, z, top, 33)), true);
      assert.equal(partition.boxelAt(x, 0, z).colour, biome.undergroundColour);
      shades.add(boxel.brightness);
    }
  }
  assert.equal(shades.size > 1, true);
});

test('Heightfield terrain updates leave the same occupancy as a fresh rebuild', () => {
  const biome = new Biome({
    ...MEADOW, name: 'Meadow solid', minHeight: 8, maxHeight: 32, elevation: 0.4, relief: 0.8,
    featureSize: 64, octaves: 3, groundCoverDepth: 1, brightnessVariance: 6
  });
  const build = positions => {
    const partition = new PlanckPartition();
    const streamer = new TerrainStreamer({
      partition, biome, seed: 9, chunkSize: 64, radius: 1, lodStep: 16, viewDistance: 96, tileSize: 32
    });
    for (const [x, z] of positions) streamer.update(x, z);
    return partition;
  };
  const stepped = build([[0, 0], [24, 8], [56, 24], [88, 64], [120, 48]]);
  const fresh = build([[120, 48]]);
  const cellsOf = partition => {
    const cells = new Map();
    partition.forEachUniformCell(cell => {
      const address = cell.address;
      cells.set(`${address.level}:${address.minX},${address.minY},${address.minZ}`, `${cell.boxel.colour}:${cell.boxel.brightness}`);
    });
    return cells;
  };
  const steppedCells = cellsOf(stepped);
  const freshCells = cellsOf(fresh);
  assert.equal(steppedCells.size, freshCells.size);
  assert.deepEqual([...steppedCells].sort(), [...freshCells].sort());
});

test('TerrainStreamer streams chunks over the avatar view circle', () => {
  const partition = new PlanckPartition();
  const biome = new Biome({ ...MEADOW, brightnessVariance: 0 });
  const streamer = new TerrainStreamer({
    partition, biome, seed: 5, chunkSize: 64, radius: 1, lodStep: 16, viewDistance: 200, tileSize: 32
  });
  streamer.update(0, 0);
  assert.equal(streamer.chunkCount > 29, true);
  for (const [x, z] of [[195, 0], [-195, 0], [0, 195], [0, -195], [137, 137], [-137, -137]]) {
    assert.equal(partition.isOccupied(x, 0, z), true);
  }
  const moved = streamer.update(400, 0);
  assert.equal(moved.changed, true);
  assert.equal(streamer.removedTiles.size > 0, true);
  assert.equal(partition.isOccupied(-190, 0, -100), false);
});

test('MixelPacker bounds pack one tile and clip cells that cross the tile edge', () => {
  const partition = new PlanckPartition();
  const grass = new Boxel(0x4f7a3c, 240);
  partition.assignVolume(-16, 0, -16, 48, 16, 48, grass);
  const bounds = { minX: 0, minY: 0, minZ: 0, maxX: 32, maxY: 16, maxZ: 32 };
  const tile = new MixelPacker(partition, { bounds }).pack();
  assert.equal(tile.length > 0, true);
  let covered = 0;
  for (const mixel of tile) {
    assert.equal(mixel.minX >= 0 && mixel.maxX <= 32, true);
    assert.equal(mixel.minZ >= 0 && mixel.maxZ <= 32, true);
    covered += mixel.planckCount;
  }
  assert.equal(covered, 32 * 16 * 32);
});

test('MixelPacker packs streamed heightmap terrain into matching Mixels', () => {
  const partition = new PlanckPartition();
  const biome = new Biome({ ...MEADOW, brightnessVariance: 6 });
  const streamer = new TerrainStreamer({ partition, biome, seed: 7, chunkSize: 64, radius: 0 });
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
  let occupied = 0;
  partition.forEachUniformCell(cell => { occupied += cell.address.size ** 3; });
  assert.equal(mixels.reduce((sum, mixel) => sum + mixel.planckCount, 0), occupied);
});
