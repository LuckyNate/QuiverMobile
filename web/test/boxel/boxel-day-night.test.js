import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY_CYCLE_MINUTES, GAME_HOURS_PER_DAY, GAME_HOUR_MINUTES, SUN_ORBIT_TILT,
  SUN_DISC_RADIANS, MOON_DISC_RADIANS, DISC_CORE_FACTOR, DAY_SUN_MIN, DAY_SUN_FULL,
  HAZE_COLOR, HAZE_NIGHT_COLOR, SUN_COLOR, MOON_COLOR
} from '../../src/engine/boxel/boxel-spec.js';
import {BoxelDayNight} from '../../src/engine/boxel/boxel-day-night.js';
import {DEFAULT_FIELD} from '../../src/engine/boxel/terrain-field.js';
import {boxelFragmentSource} from '../../src/game/boxel-renderer.js';

const at = (hours, minutes = 0, seconds = 0) => new Date(2026, 11, 25, hours, minutes, seconds, 0);
const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

test('one real clock hour is one game day: midnight on the hour, noon at half past', () => {
  assert.equal(DAY_CYCLE_MINUTES, 60, 'one real hour per game day');
  assert.equal(GAME_HOURS_PER_DAY, 24);
  assert.equal(GAME_HOUR_MINUTES, 2.5, 'one game hour is 2.5 real minutes');
  const dn = new BoxelDayNight();
  for (const hour of [0, 10, 11, 23]) {
    assert.equal(dn.phase(at(hour, 0)), 0, `midnight at the top of ${hour}:00`);
    assert.ok(close(dn.phase(at(hour, 30)), 0.5), `noon at ${hour}:30`);
    assert.ok(close(dn.phase(at(hour, 15)), 0.25), `6:00 game time at ${hour}:15`);
    assert.ok(close(dn.phase(at(hour, 45)), 0.75), `18:00 game time at ${hour}:45`);
  }
  assert.deepEqual(dn.clock(0), {hours: 0, minutes: 0}, 'phase 0 is game midnight');
  assert.deepEqual(dn.clock(0.5), {hours: 12, minutes: 0}, 'phase 0.5 is game noon');
  assert.deepEqual(dn.clock(0.25), {hours: 6, minutes: 0});
  assert.deepEqual(dn.clock(0.75), {hours: 18, minutes: 0});
});

test('the sun is high at noon and the moon is its opposite point', () => {
  const dn = new BoxelDayNight();
  const near = (a, b) => close(a, b, 1e-9);
  for (const phase of [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]) {
    const s = dn.sun(phase), m = dn.moon(phase);
    assert.ok(near(Math.hypot(...s), 1), 'sun direction is a unit vector');
    assert.ok(near(Math.hypot(...m), 1), 'moon direction is a unit vector');
    assert.ok(s.every((v, i) => near(v, -m[i])), 'the moon is always opposite the sun');
  }
  const noon = dn.sun(0.5), midnight = dn.sun(0);
  assert.ok(near(noon[1], Math.cos(SUN_ORBIT_TILT)), 'noon sun is at its highest');
  assert.ok(midnight[1] < -0.9, 'midnight sun is below the horizon');
  assert.ok(dn.moon(0)[1] > 0.9, 'midnight moon is high in the sky');
  assert.ok(dn.moon(0.5)[1] < -0.9, 'noon moon is below the horizon');
  assert.ok(close(dn.sun(0.25)[1], 0, 1e-9) && dn.sun(0.25)[0] < -0.99, 'sunrise at 6:00 is on the east horizon (-x)');
  assert.ok(close(dn.sun(0.75)[1], 0, 1e-9) && dn.sun(0.75)[0] > 0.99, 'sunset at 18:00 is on the west horizon (+x)');
  assert.ok(noon[1] > dn.sun(0.4)[1] && noon[1] > dn.sun(0.6)[1], 'noon is the sun high point');
});

test('the sky state carries the phase and sun for the current clock time', () => {
  const dn = new BoxelDayNight({now: () => at(14, 30)});
  const sky = dn.sky();
  assert.ok(close(sky.phase, 0.5));
  assert.deepEqual([...sky.sun], dn.sun(0.5));
  assert.ok(Object.isFrozen(sky) && Object.isFrozen(sky.sun));
  assert.ok(SUN_DISC_RADIANS > 0 && MOON_DISC_RADIANS > 0 && SUN_DISC_RADIANS > MOON_DISC_RADIANS,
    'the sun disc is slightly larger than the moon disc');
});

test('the shader draws the sun and moon opposite, flips the light at night and darkens the haze', () => {
  const src = boxelFragmentSource(DEFAULT_FIELD);
  assert.ok(src.includes('uniform vec3 uSun;'));
  const vec3 = c => `vec3(${c.map(v => v.toFixed(3)).join(', ')})`;
  assert.ok(src.includes('float dayAmount() {') && src.includes('return smoothstep(DAY_SUN_MIN, DAY_SUN_FULL, uSun.y);'), 'day rises with the sun height');
  assert.ok(src.includes(`const float DAY_SUN_MIN = ${DAY_SUN_MIN.toFixed(3)};`) && src.includes(`const float DAY_SUN_FULL = ${DAY_SUN_FULL.toFixed(3)};`), 'day thresholds come from the spec');
  assert.ok(src.includes(`const vec3 HAZE = ${vec3(HAZE_COLOR)};`) && src.includes(`const vec3 HAZE_NIGHT = ${vec3(HAZE_NIGHT_COLOR)};`), 'haze colours come from the spec');
  assert.ok(src.includes(`const vec3 SUN_COLOR = ${vec3(SUN_COLOR)};`) && src.includes(`const vec3 MOON_COLOR = ${vec3(MOON_COLOR)};`), 'sun and moon colours come from the spec');
  assert.ok(src.includes('vec3 lightDir() {') && src.includes('return normalize(mix(-uSun, uSun, dayAmount()));'), 'the light is the sun by day and the moon opposite it by night');
  assert.ok(src.includes('vec3 moonDir = -uSun;'), 'the moon is the opposite point of the sun');
  assert.ok(src.includes('smoothstep(SUN_EDGE, SUN_CORE, dot(dir, uSun))') && src.includes('smoothstep(MOON_EDGE, MOON_CORE, dot(dir, moonDir))'), 'sun and moon discs come from the same sun direction');
  assert.ok(src.includes(`const float SUN_EDGE = ${Math.cos(SUN_DISC_RADIANS).toFixed(4)};`) && src.includes(`const float MOON_EDGE = ${Math.cos(MOON_DISC_RADIANS).toFixed(4)};`), 'disc sizes come from the spec angles');
  assert.ok(src.includes(`const float SUN_CORE = ${Math.cos(SUN_DISC_RADIANS * DISC_CORE_FACTOR).toFixed(4)};`) && src.includes(`const float MOON_CORE = ${Math.cos(MOON_DISC_RADIANS * DISC_CORE_FACTOR).toFixed(4)};`), 'disc core size comes from the spec factor');
  assert.ok(src.includes('sky = mix(sky, SUNSET_GLOW, SUNSET_GLOW_STRENGTH * lowSun * band * (SUNSET_GLOW_SIDE_MIN + SUNSET_GLOW_SIDE_MAX * max(dot(flatDir, flatSun), 0.0)));') && src.includes('sky = mix(sky, SUN_COLOR, sunFace);') && src.includes('sky += MOON_COLOR * (moonFace * MOON_DISC_STRENGTH + moonGlow * MOON_GLOW_STRENGTH);'), 'sky glow, sun and moon discs use the named spec constants');
  assert.ok(src.includes('float hillLight(vec2 grad) {') && src.includes('float lit = max(dot(n, lightDir()), 0.0);') && src.includes('return mix(HILL_LIGHT_NIGHT_BASE + HILL_LIGHT_NIGHT_SUN * lit, HILL_LIGHT_DAY_BASE + HILL_LIGHT_DAY_SUN * lit, day);'), 'hill light follows the sun by day and the moon by night');
  assert.ok(src.includes('vec3 hazeColour() {') && src.includes('return mix(HAZE_NIGHT, HAZE, dayAmount());'), 'haze colour darkens at night');
  assert.ok(src.includes('c = mix(c, hz, hazeAmount(hit.t));') && src.includes('c = mix(wc, hz, hazeAmount(tBox));'), 'terrain, water and sand use the day/night haze colour');
  assert.ok(src.includes('float litSea = mix(SEA_LIGHT_NIGHT_BASE, SEA_LIGHT_DAY_BASE, day) + mix(SEA_LIGHT_NIGHT_DIR, SEA_LIGHT_DAY_DIR, day) * max(L.y, 0.0);'));
  assert.ok(src.includes('float litSand = mix(SAND_LIGHT_NIGHT_BASE, SAND_LIGHT_DAY_BASE, day) + mix(SAND_LIGHT_NIGHT_DIR, SAND_LIGHT_DAY_DIR, day) * max(dot(nW, L), 0.0);'));
  assert.ok(src.includes('float litW = mix(WATER_BOX_LIGHT_NIGHT_BASE, WATER_BOX_LIGHT_DAY_BASE, day) + mix(WATER_BOX_LIGHT_NIGHT_DIR, WATER_BOX_LIGHT_DAY_DIR, day) * max(dot(nW, L), 0.0);'));
  assert.ok(!src.includes('const vec3 SUN ='), 'the fixed sun constant is gone');
});
