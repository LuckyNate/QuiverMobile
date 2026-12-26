import test from 'node:test';
import assert from 'node:assert/strict';

import {
  RENDERING, MATERIAL_STONE, MATERIAL_WATER
} from '../../src/engine/volumetric/constants.js';
import {SceneTreeBuilder} from '../../src/engine/volumetric/scene.js';
import {SoftwareRenderer} from '../../src/engine/volumetric/software-renderer.js';
import {
  dayNightState, skyColour, hazeAmount, hillLight, WeatherState, weatherOverlay
} from '../../src/engine/volumetric/visuals.js';

const P = 0.01;

function pixel(result, x, y) {
  const offset = (y * result.width + x) * 4;
  return [result.pixels[offset], result.pixels[offset + 1], result.pixels[offset + 2]];
}

function luminance(rgb) {
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}

function cloneResult(result) {
  return {width: result.width, height: result.height,
    pixels: Uint8ClampedArray.from(result.pixels), stats: result.stats};
}

function averageLuminance(result) {
  let sum = 0;
  for (let y = 0; y < result.height; y++)
    for (let x = 0; x < result.width; x++) sum += luminance(pixel(result, x, y));
  return sum / (result.width * result.height);
}

function fullNode(level, cx, cy, cz, material) {
  const edge = 2 ** level;
  const minX = cx * edge, minY = cy * edge, minZ = cz * edge;
  return {
    level, cx, cy, cz, minX, minY, minZ,
    maxX: minX + edge, maxY: minY + edge, maxZ: minZ + edge,
    kind: 'full', material, group: false,
    occupancyFraction: 1, occupiedCells: 1, cellCapacity: 1, children: null
  };
}

function sceneFor(chunks, camera, builder = new SceneTreeBuilder()) {
  return builder.build({camera, chunks: chunks.map(node => ({node}))});
}

function presentation(phase, {weather = null, underwater = false} = {}) {
  return {
    dayNight: dayNightState(phase),
    weather: weather || {rain: 0, snow: 0, time: 0},
    underwater,
    viewMetres: RENDERING.VIEW_METRES
  };
}

function cameraAt(x, y, z, yaw = Math.PI, pitch = 0) {
  // yaw = PI looks along +z, from negative z toward the scene origin.
  return {x, y, z, yaw, pitch};
}

test('visual helpers: day brighter than night, sun disc, haze monotonic, weather and underwater rules', () => {
  const noon = dayNightState(0.5);
  const midnight = dayNightState(0.0);
  assert.ok(noon.day > 0.9 && midnight.day < 0.01);
  const noonSky = skyColour(0, 0.4, -1, noon);
  const midnightSky = skyColour(0, 0.4, -1, midnight);
  assert.ok(luminance(noonSky) > luminance(midnightSky));
  assert.ok(hillLight(0, 1, 0, noon) > hillLight(0, 1, 0, midnight));

  // Sun disc: looking straight at the noon sun is brighter than beside it.
  const sunDir = skyColour(noon.sun[0], noon.sun[1], noon.sun[2], noon);
  const sideDir = skyColour(noon.sun[0], noon.sun[1], noon.sun[2] - 0.15, noon);
  assert.ok(luminance(sunDir) > luminance(sideDir));
  assert.ok(Math.abs(sunDir[0] - RENDERING.SUN_COLOR[0]) < 0.05);

  assert.equal(hazeAmount(0), 0);
  assert.equal(hazeAmount(RENDERING.HAZE_START_METRES), 0);
  assert.ok(hazeAmount(RENDERING.HAZE_START_METRES + 1) > 0);
  assert.ok(hazeAmount(RENDERING.HAZE_START_METRES + 5) >
    hazeAmount(RENDERING.HAZE_START_METRES + 1));
  assert.equal(hazeAmount(RENDERING.VIEW_METRES), 1);
  assert.equal(hazeAmount(1000), 1);

  const weather = new WeatherState();
  weather.update(RENDERING.WEATHER_BLEND_SECONDS / 2, {rain: 1, snow: 0});
  assert.ok(weather.rain > 0.4 && weather.rain < 0.6);
  weather.update(RENDERING.WEATHER_BLEND_SECONDS, {rain: 1, snow: 0});
  assert.ok(weather.rain > 0.9);
  assert.equal(weather.time, 1.5 * RENDERING.WEATHER_BLEND_SECONDS);

  // Weather overlay changes at least some pixels for rain or snow.
  const base = [0.4, 0.5, 0.6];
  let changed = 0;
  for (let i = 0; i < 4096; i++) {
    const a = (i % 64) / 63 * 2 - 1;
    const b = Math.floor(i / 64) / 63 - 0.5;
    const wet = weatherOverlay(base, [0, 10, 0], [a, b, -1],
      {rain: 1, snow: 0, time: 0.37}, noon);
    if (wet[0] !== base[0] || wet[1] !== base[1] || wet[2] !== base[2]) changed++;
  }
  assert.ok(changed > 0, 'rain overlay changes some pixels');
});

test('scene renderer applies day/night, weather and underwater presentation', () => {
  const renderer = new SoftwareRenderer();
  const camera = cameraAt(32 * P, 32 * P, -100 * P);
  const stoneChunk = fullNode(6, 0, 0, 0, MATERIAL_STONE);
  const scene = sceneFor([stoneChunk], camera);
  const noon = cloneResult(renderer.render({
    root: scene.root, camera, width: 48, height: 24,
    presentation: presentation(0.5)
  }));
  const midnight = cloneResult(renderer.render({
    root: scene.root, camera, width: 48, height: 24,
    presentation: presentation(0.0)
  }));
  assert.ok(averageLuminance(noon) > averageLuminance(midnight) * 2);
  assert.ok(noon.stats.fullHits > 0);

  const rainy = cloneResult(renderer.render({
    root: scene.root, camera, width: 48, height: 24,
    presentation: presentation(0.5, {weather: {rain: 1, snow: 0, time: 0.31}})
  }));
  let rainDifferences = 0;
  for (let i = 0; i < noon.pixels.length; i += 4)
    if (noon.pixels[i] !== rainy.pixels[i] || noon.pixels[i + 1] !== rainy.pixels[i + 1] ||
        noon.pixels[i + 2] !== rainy.pixels[i + 2]) rainDifferences++;
  assert.ok(rainDifferences > 0, 'rain weather alters rendered pixels');
  assert.ok(rainy.stats.fullHits > 0);

  const under = cloneResult(renderer.render({
    root: scene.root, camera, width: 48, height: 24,
    presentation: presentation(0.5, {underwater: true})
  }));
  let underDifferences = 0;
  for (let i = 0; i < noon.pixels.length; i += 4)
    if (noon.pixels[i] !== under.pixels[i] || noon.pixels[i + 1] !== under.pixels[i + 1] ||
        noon.pixels[i + 2] !== under.pixels[i + 2]) underDifferences++;
  assert.ok(underDifferences > 0, 'underwater tint alters rendered pixels');
  assert.ok(averageLuminance(under) < averageLuminance(noon));
});

test('scene renderer draws water over terrain and opaque overlay boxes in front of it', () => {
  const renderer = new SoftwareRenderer();
  const camera = cameraAt(32 * P, 32 * P, -100 * P);
  const stone = fullNode(6, 0, 0, 0, MATERIAL_STONE);
  const water = fullNode(6, 0, 0, -1, MATERIAL_WATER);
  const dry = sceneFor([stone], camera);
  const wet = sceneFor([stone, water], camera);
  const noWater = cloneResult(renderer.render({
    root: dry.root, camera, width: 32, height: 16,
    presentation: presentation(0.5)
  }));
  const withWater = cloneResult(renderer.render({
    root: wet.root, camera, width: 32, height: 16,
    presentation: presentation(0.5)
  }));
  const centerDry = pixel(noWater, 16, 8);
  const centerWet = pixel(withWater, 16, 8);
  assert.notDeepEqual(centerWet, centerDry, 'water changes the visible surface');
  // The water colour is blue-green: blue and green exceed red.
  assert.ok(centerWet[2] > centerWet[0] && centerWet[1] > centerWet[0],
    `water pixel should be blue-green, got ${centerWet}`);

  // An opaque overlay box in front of the water is drawn with its material colour.
  const overlays = [{
    minX: 16, minY: 16, minZ: -80, maxX: 48, maxY: 48, maxZ: -70, material: MATERIAL_STONE
  }];
  const withOverlay = cloneResult(renderer.render({
    root: wet.root, camera, width: 32, height: 16,
    presentation: presentation(0.5), overlays
  }));
  assert.ok(withOverlay.stats.overlayHits > 0, 'overlay box is hit');
  const centerOverlay = pixel(withOverlay, 16, 8);
  assert.notDeepEqual(centerOverlay, centerWet, 'overlay covers the water');
  const overlayHits = cloneResult(renderer.render({
    root: dry.root, camera, width: 32, height: 16,
    presentation: presentation(0.5), overlays
  }));
  assert.notDeepEqual(pixel(overlayHits, 16, 8), centerDry, 'overlay covers terrain');
});

test('renderer validates overlay and presentation inputs without breaking legacy renders', () => {
  const renderer = new SoftwareRenderer();
  const camera = cameraAt(32 * P, 32 * P, -100 * P);
  const scene = sceneFor([fullNode(6, 0, 0, 0, MATERIAL_STONE)], camera);
  const noPresentation = renderer.render({
    root: scene.root, camera, width: 16, height: 8
  });
  assert.equal(noPresentation.stats.fullHits > 0, true);
  assert.equal(noPresentation.stats.overlayHits, undefined);
  const withOverlays = renderer.render({
    root: scene.root, camera, width: 16, height: 8, overlays: []
  });
  assert.equal(withOverlays.stats.overlayHits, undefined);
  assert.throws(() => renderer.render({
    roots: [], camera: {x: 0, y: 0, z: 0}, width: 2, height: 1,
    presentation: {dayNight: {}}
  }), TypeError);
});
