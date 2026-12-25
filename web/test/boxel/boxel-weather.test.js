import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SNOW, SNOW_CELL_METRES, SNOW_FALL_SPAN_METRES, SNOW_FALL_METRES_PER_SECOND,
  WEATHER_BLEND_SECONDS, WEATHER_RAIN_COLOR, WEATHER_SNOW_COLOR,
  SWAMP_X, SWAMP_Z, SWAMP_RADIUS_METRES, SWAMP_EDGE_METRES
} from '../../src/engine/boxel/boxel-spec.js';
import {DEFAULT_FIELD, fieldSurfaceMaterial} from '../../src/engine/boxel/terrain-field.js';
import {BoxelWeather, weatherTargetFor} from '../../src/engine/boxel/boxel-weather.js';
import {boxelFragmentSource} from '../../src/game/boxel-renderer.js';

/** First point on a grid inside a snow biome where the weather is snow. */
function findSnow() {
  for (let z = -10000; z <= 10000; z += 200) for (let x = -10000; x <= 10000; x += 200)
    if (weatherTargetFor(DEFAULT_FIELD, x, z).snow === 1 && fieldSurfaceMaterial(DEFAULT_FIELD, x, z) === SNOW)
      return {x, z};
  return null;
}

test('weather picks rain in the swamp, snow on snow ground and clear elsewhere', () => {
  assert.deepEqual(weatherTargetFor(DEFAULT_FIELD, SWAMP_X, SWAMP_Z), {rain: 1, snow: 0}, 'the swamp is rainy');
  const edge = SWAMP_RADIUS_METRES + SWAMP_EDGE_METRES;
  assert.deepEqual(weatherTargetFor(DEFAULT_FIELD, SWAMP_X + edge - 0.5, SWAMP_Z), {rain: 1, snow: 0});
  assert.deepEqual(weatherTargetFor(DEFAULT_FIELD, SWAMP_X + edge + 0.5, SWAMP_Z), {rain: 0, snow: 0},
    'just outside the swamp is clear');
  const snow = findSnow();
  assert.ok(snow, 'the seeded world has snow ground');
  assert.deepEqual(weatherTargetFor(DEFAULT_FIELD, snow.x, snow.z), {rain: 0, snow: 1}, 'snow ground is snowy');
  assert.deepEqual(weatherTargetFor(DEFAULT_FIELD, 4, -4), {rain: 0, snow: 0}, 'home is clear');
  assert.deepEqual(weatherTargetFor(null, 0, 0), {rain: 0, snow: 0}, 'no field is clear');
});

test('BoxelWeather blends between areas over WEATHER_BLEND_SECONDS and advances particle time', () => {
  const w = new BoxelWeather({field: DEFAULT_FIELD});
  assert.deepEqual(w.state(), {rain: 0, snow: 0, time: 0});
  let s = w.update(WEATHER_BLEND_SECONDS / 2, SWAMP_X, SWAMP_Z);
  assert.ok(Math.abs(s.rain - 0.5) < 1e-9 && s.snow === 0, 'rain fades in halfway');
  s = w.update(WEATHER_BLEND_SECONDS, SWAMP_X, SWAMP_Z);
  assert.equal(s.rain, 1);
  assert.equal(s.snow, 0);
  assert.ok(Math.abs(s.time - 1.5 * WEATHER_BLEND_SECONDS) < 1e-9, 'particle time advances');
  s = w.update(WEATHER_BLEND_SECONDS, 4, -4);
  assert.equal(s.rain, 0, 'rain fades out away from the swamp');
  assert.equal(s.snow, 0);
  const snow = findSnow();
  s = w.update(WEATHER_BLEND_SECONDS, snow.x, snow.z);
  assert.equal(s.snow, 1, 'snow fades in on snow ground');
  assert.equal(s.rain, 0);
  w.reset();
  assert.deepEqual(w.state(), {rain: 0, snow: 0, time: 0});
});

test('the fragment shader draws rain streaks and snow flakes in the one pass from uWeather', () => {
  const src = boxelFragmentSource(DEFAULT_FIELD);
  assert.ok(src.includes('uniform vec4 uWeather;'));
  assert.ok(src.includes('const vec3 WEATHER_RAIN_COLOR = '));
  assert.ok(src.includes('const vec3 WEATHER_SNOW_COLOR = '));
  assert.ok(WEATHER_RAIN_COLOR.length === 3 && WEATHER_SNOW_COLOR.length === 3);
  assert.ok(src.includes('vec3 weatherOverlay(vec3 col, vec3 ro, vec3 rd) {'));
  assert.ok(src.includes('uWeather.x') && src.includes('uWeather.y') && src.includes('uWeather.z'));
  assert.ok(src.includes('hashCell(cell, 11)') && src.includes('hashCell(cell, 21)'), 'rain and snow use hashed cells');
  assert.ok(SNOW_FALL_SPAN_METRES > SNOW_CELL_METRES, 'snow cells are taller than wide');
  assert.ok(SNOW_FALL_SPAN_METRES / SNOW_FALL_METRES_PER_SECOND >= 2, 'each flake falls at least 2 s before it recycles');
  assert.ok(src.includes('vec3 span = vec3(SNOW_CELL, SNOW_SPAN, SNOW_CELL);'), 'snow falls through a tall span');
  assert.ok(src.includes('if (uUnderwater == 0) c = weatherOverlay(c, ro, rd);'), 'particles skip underwater');
  assert.ok(src.includes('outColor = vec4(c, 1.0);'), 'still one pass straight to the canvas');
});
