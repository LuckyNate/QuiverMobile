/**
 * visuals — pure presentation rules for the v0.2.0 path: real-clock
 * day/night, sky gradient with sun and moon discs, aerial haze, hill light,
 * world-space grain, rock blotch and particle weather.
 *
 * All numbers come from the RENDERING domain of the constants layer. These
 * helpers never read or change occupancy; the renderer calls them with a
 * camera ray and the current presentation state.
 */

import {RENDERING} from './constants.js';

const R = RENDERING;
const TAU = Math.PI * 2;

export function clamp(value, lo, hi) {
  return value < lo ? lo : value > hi ? hi : value;
}

export function smoothstep(a, b, x) {
  if (a === b) return x < a ? 0 : 1;
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

export function mix(a, b, t) {
  return a + (b - a) * t;
}

function normalize3(x, y, z) {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

const TILT_COS = Math.cos(R.SUN_ORBIT_TILT);
const TILT_SIN = Math.sin(R.SUN_ORBIT_TILT);
const SUN_EDGE = Math.cos(R.SUN_DISC_RADIANS);
const SUN_CORE = Math.cos(R.SUN_DISC_RADIANS * R.DISC_CORE_FACTOR);
const MOON_EDGE = Math.cos(R.MOON_DISC_RADIANS);
const MOON_CORE = Math.cos(R.MOON_DISC_RADIANS * R.DISC_CORE_FACTOR);

/** Cycle phase in [0, 1) for a local clock time: 0 midnight, 0.5 noon. */
export function phaseAt(date = new Date()) {
  const minutes = date.getMinutes() + date.getSeconds() / 60 + date.getMilliseconds() / 60000;
  return (minutes % R.DAY_CYCLE_MINUTES) / R.DAY_CYCLE_MINUTES;
}

/** Game clock hours and minutes for a phase. */
export function clockAt(phase) {
  const hours = (((phase % 1) + 1) % 1) * R.GAME_HOURS_PER_DAY;
  const whole = Math.floor(hours);
  return Object.freeze({hours: whole, minutes: Math.floor((hours - whole) * 60)});
}

/**
 * Frozen presentation lighting state for a day/night phase: unit sun and
 * moon directions, day amount [0, 1] and the active light direction.
 */
export function dayNightState(phase) {
  const p = ((phase % 1) + 1) % 1;
  const a = (p - 0.5) * TAU;
  const sx = Math.sin(a);
  const sy = Math.cos(a) * TILT_COS;
  const sz = Math.cos(a) * TILT_SIN;
  const sun = Object.freeze([sx, sy, sz]);
  const moon = Object.freeze([-sx, -sy, -sz]);
  const day = smoothstep(R.DAY_SUN_MIN, R.DAY_SUN_FULL, sy);
  const light = Object.freeze(normalize3(
    mix(-sx, sx, day), mix(-sy, sy, day), mix(-sz, sz, day)));
  return Object.freeze({phase: p, sun, moon, day, light});
}

/** Aerial haze colour for the day amount. */
export function hazeColour(day) {
  const h = R.HAZE_COLOR, n = R.HAZE_NIGHT_COLOR;
  return [mix(n[0], h[0], day), mix(n[1], h[1], day), mix(n[2], h[2], day)];
}

/** Normalized aerial haze amount in [0, 1] for a distance in metres. */
export function hazeAmount(tMetres) {
  return clamp((tMetres - R.HAZE_START_METRES) / (R.HAZE_METRES - R.HAZE_START_METRES), 0, 1);
}

/** Distance blur in [0, 1]: 0 sharp, 1 fully blurred at the view edge. */
export function pixelBlur(tMetres) {
  return smoothstep(R.BLUR_METRES, R.VIEW_METRES, tMetres);
}

/** Hill light for a surface normal, day/night state and light direction. */
export function hillLight(nx, ny, nz, state) {
  const l = state.light;
  const lit = Math.max(0, nx * l[0] + ny * l[1] + nz * l[2]);
  const night = R.HILL_LIGHT_NIGHT_BASE + R.HILL_LIGHT_NIGHT_SUN * lit;
  const day = R.HILL_LIGHT_DAY_BASE + R.HILL_LIGHT_DAY_SUN * lit;
  return mix(night, day, state.day);
}

/** Sky colour in direction (dx, dy, dz) for a day/night state. */
export function skyColour(dx, dy, dz, state) {
  const day = state.day;
  const t = clamp(dy, 0, 1);
  const hz = hazeColour(day);
  const hN = R.SKY_HORIZON_NIGHT, hD = R.SKY_HORIZON_DAY;
  const horizonTarget = [
    mix(hN[0], hD[0], day), mix(hN[1], hD[1], day), mix(hN[2], hD[2], day)
  ];
  const hb = smoothstep(0, R.SKY_HORIZON_BLEND, t);
  const horizon = [
    mix(hz[0], horizonTarget[0], hb), mix(hz[1], horizonTarget[1], hb), mix(hz[2], horizonTarget[2], hb)
  ];
  const zN = R.SKY_ZENITH_NIGHT, zD = R.SKY_ZENITH_DAY;
  const zen = [mix(zN[0], zD[0], day), mix(zN[1], zD[1], day), mix(zN[2], zD[2], day)];
  const zb = smoothstep(R.SKY_ZENITH_BLEND_MIN, R.SKY_ZENITH_BLEND_MAX, t);
  let r = mix(horizon[0], zen[0], zb);
  let g = mix(horizon[1], zen[1], zb);
  let b = mix(horizon[2], zen[2], zb);
  // Warm glow near the horizon on the sun side at dawn and dusk.
  const flatLen = Math.hypot(dx, dz) || 1e-4;
  const sunFlatLen = Math.hypot(state.sun[0], state.sun[2]) || 1e-4;
  const side = Math.max(0,
    (dx / flatLen) * (state.sun[0] / sunFlatLen) + (dz / flatLen) * (state.sun[2] / sunFlatLen));
  const lowSun = 1 - smoothstep(0, R.SUNSET_GLOW_SUN_HEIGHT, Math.abs(state.sun[1]));
  const band = 1 - smoothstep(0, R.SUNSET_GLOW_BAND, Math.abs(dy));
  const glow = R.SUNSET_GLOW_STRENGTH * lowSun * band *
    (R.SUNSET_GLOW_SIDE_MIN + R.SUNSET_GLOW_SIDE_MAX * side);
  const sc = R.SUNSET_GLOW_COLOR;
  r = mix(r, sc[0], glow);
  g = mix(g, sc[1], glow);
  b = mix(b, sc[2], glow);
  // Sun disc.
  const sunDot = dx * state.sun[0] + dy * state.sun[1] + dz * state.sun[2];
  const sunFace = smoothstep(SUN_EDGE, SUN_CORE, sunDot) *
    smoothstep(R.DISC_HORIZON_MIN, R.DISC_HORIZON_MAX, state.sun[1]);
  if (sunFace > 0) {
    const s = R.SUN_COLOR;
    r = mix(r, s[0], sunFace);
    g = mix(g, s[1], sunFace);
    b = mix(b, s[2], sunFace);
  }
  // Moon disc and glow.
  const m = state.moon;
  const moonDot = Math.max(0, dx * m[0] + dy * m[1] + dz * m[2]);
  const moonFace = smoothstep(MOON_EDGE, MOON_CORE, moonDot) *
    smoothstep(R.DISC_HORIZON_MIN, R.DISC_HORIZON_MAX, m[1]);
  const moonGlow = Math.pow(moonDot, R.MOON_GLOW_POWER) * (1 - day) *
    smoothstep(R.DISC_HORIZON_MIN, R.DISC_HORIZON_MAX, m[1]);
  const moon = R.MOON_COLOR;
  r += moon[0] * (moonFace * R.MOON_DISC_STRENGTH + moonGlow * R.MOON_GLOW_STRENGTH);
  g += moon[1] * (moonFace * R.MOON_DISC_STRENGTH + moonGlow * R.MOON_GLOW_STRENGTH);
  b += moon[2] * (moonFace * R.MOON_DISC_STRENGTH + moonGlow * R.MOON_GLOW_STRENGTH);
  return [r, g, b];
}

/**
 * Integer 32-bit cell hash in [0, 1): stable at large world coordinates and
 * independent of sin() precision. `salt` separates uses (grain, particles).
 */
export function hashCell(x, y, z, salt = 0) {
  let h = 0x9e3779b9;
  h = Math.imul(h ^ (x | 0), 0x85ebca6b);
  h = Math.imul(h ^ (y | 0), 0xc2b2ae35);
  h = Math.imul(h ^ (z | 0), 0x7feb352d);
  h = Math.imul(h ^ (salt | 0), 0x846ca68b);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise in [-1, 1] on a 2D lattice (rock and stone blotches). */
export function valueNoise2(x, z, salt = 0) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hashCell(ix, salt, iz, 71) * 2 - 1;
  const b = hashCell(ix + 1, salt, iz, 71) * 2 - 1;
  const c = hashCell(ix, salt, iz + 1, 71) * 2 - 1;
  const d = hashCell(ix + 1, salt, iz + 1, 71) * 2 - 1;
  const ab = a + (b - a) * u, cd = c + (d - c) * u;
  return ab + (cd - ab) * v;
}

/** Rock and stone blotch tone multiplier at world metres (x, z). */
export function rockBlotch(x, z) {
  return R.ROCK_BLOTCH_BASE + R.ROCK_BLOTCH_SWING *
    valueNoise2(x * R.ROCK_BLOTCH_FREQUENCY + R.ROCK_BLOTCH_SHIFT_X,
      z * R.ROCK_BLOTCH_FREQUENCY + R.ROCK_BLOTCH_SHIFT_Z,
      R.ROCK_BLOTCH_SHIFT_X);
}

/**
 * Weather blend state: rain, snow, fireflies and pollen amounts in [0, 1]
 * approach their target over WEATHER_BLEND_SECONDS; time drives particle motion.
 */
export class WeatherState {
  constructor() {
    this.rain = 0;
    this.snow = 0;
    this.fireflies = 0;
    this.pollen = 0;
    this.time = 0;
  }

  /** Advance by dt seconds toward a `{rain, snow, fireflies, pollen}` target. */
  update(dt, target) {
    const step = dt > 0 ? dt / R.WEATHER_BLEND_SECONDS : 0;
    const approach = (value, goal) => clamp(value + clamp(goal - value, -step, step), 0, 1);
    this.rain = approach(this.rain, target.rain ?? 0);
    this.snow = approach(this.snow, target.snow ?? 0);
    this.fireflies = approach(this.fireflies, target.fireflies ?? 0);
    this.pollen = approach(this.pollen, target.pollen ?? 0);
    if (dt > 0) this.time += dt;
    return this.state();
  }

  state() {
    return Object.freeze({rain: this.rain, snow: this.snow, fireflies: this.fireflies, pollen: this.pollen, time: this.time});
  }

  reset() {
    this.rain = 0;
    this.snow = 0;
    this.fireflies = 0;
    this.pollen = 0;
    this.time = 0;
  }
}

/**
 * Screen-space particle weather over the finished pixel colour: rain streaks,
 * snow flakes, glowing fireflies at night and drifting pollen by day, all
 * anchored in world space. Rain, snow and pollen follow the day/night light
 * level; fireflies glow on their own. `ro` is the camera in metres; `dir` is
 * the unit ray direction.
 */
export function weatherOverlay(rgb, ro, dir, weather, state) {
  let r = rgb[0], g = rgb[1], b = rgb[2];
  if (!weather) return rgb;
  const rainAmt = weather.rain || 0;
  const snowAmt = weather.snow || 0;
  const fireflyAmt = weather.fireflies || 0;
  const pollenAmt = weather.pollen || 0;
  if (rainAmt <= 0.001 && snowAmt <= 0.001 && fireflyAmt <= 0.001 && pollenAmt <= 0.001) return rgb;
  const t = weather.time || 0;
  const light = mix(R.WEATHER_LIGHT_NIGHT, R.WEATHER_LIGHT_DAY, state.day);
  if (rainAmt > 0.001) {
    const p = [
      ro[0] + dir[0] * R.RAIN_LAYER_METRES,
      ro[1] + dir[1] * R.RAIN_LAYER_METRES,
      ro[2] + dir[2] * R.RAIN_LAYER_METRES
    ];
    const wind = R.RAIN_WIND_METRES_PER_SECOND;
    const qx = (p[0] + wind[0] * t) / R.RAIN_CELL_METRES;
    const qy = (p[1] + t * R.RAIN_FALL_METRES_PER_SECOND) / R.RAIN_STREAK_METRES;
    const qz = (p[2] + wind[1] * t) / R.RAIN_CELL_METRES;
    const cx = Math.floor(qx), cy = Math.floor(qy), cz = Math.floor(qz);
    const fx = qx - cx, fy = qy - cy, fz = qz - cz;
    const h1 = hashCell(cx, cy, cz, 11);
    const h2 = hashCell(cx, cy, cz, 12);
    const h3 = hashCell(cx, cy, cz, 13);
    const ox = 0.2 + 0.6 * h1, oz = 0.2 + 0.6 * h2;
    const lateral = 1 - smoothstep(0, R.RAIN_WIDTH, Math.hypot(fx - ox, fz - oz));
    let y = fy + h3;
    y -= Math.floor(y);
    const streak = lateral * smoothstep(0, R.RAIN_TIP, y) * smoothstep(0, R.RAIN_TIP, 1 - y);
    const alpha = streak * rainAmt * R.RAIN_OPACITY;
    if (alpha > 0) {
      const c = R.WEATHER_RAIN_COLOR;
      r = mix(r, c[0] * light, alpha);
      g = mix(g, c[1] * light, alpha);
      b = mix(b, c[2] * light, alpha);
    }
  }
  if (snowAmt > 0.001) {
    const p = [
      ro[0] + dir[0] * R.SNOW_LAYER_METRES,
      ro[1] + dir[1] * R.SNOW_LAYER_METRES,
      ro[2] + dir[2] * R.SNOW_LAYER_METRES
    ];
    const sx = R.SNOW_CELL_METRES, sy = R.SNOW_FALL_SPAN_METRES, sz = R.SNOW_CELL_METRES;
    const qx = p[0] / sx, qy = (p[1] + t * R.SNOW_FALL_METRES_PER_SECOND) / sy, qz = p[2] / sz;
    const cx = Math.floor(qx), cy = Math.floor(qy), cz = Math.floor(qz);
    const fx = qx - cx, fy = qy - cy, fz = qz - cz;
    const h1 = hashCell(cx, cy, cz, 21);
    const h2 = hashCell(cx, cy, cz, 22);
    const h3 = hashCell(cx, cy, cz, 23);
    let ox = 0.2 + 0.6 * h1, oy = 0.2 + 0.6 * h2, oz = 0.2 + 0.6 * h3;
    ox += Math.sin(t * R.SNOW_DRIFT_SPEED + h1 * TAU) * R.SNOW_DRIFT_METRES / sx;
    oz += Math.cos(t * R.SNOW_DRIFT_SPEED * 0.8 + h2 * TAU) * R.SNOW_DRIFT_METRES / sz;
    const ddx = (fx - ox) * sx, ddy = (fy - oy) * sy, ddz = (fz - oz) * sz;
    const flake = 1 - smoothstep(R.SNOW_RADIUS * 0.3 * sx, R.SNOW_RADIUS * sx,
      Math.hypot(ddx, ddy, ddz));
    const alpha = flake * snowAmt * R.SNOW_OPACITY;
    if (alpha > 0) {
      const c = R.WEATHER_SNOW_COLOR;
      r = mix(r, c[0] * light, alpha);
      g = mix(g, c[1] * light, alpha);
      b = mix(b, c[2] * light, alpha);
    }
  }
  if (fireflyAmt > 0.001 && dir[1] <= R.WEATHER_GRASS_MAX_RAY_Y) {
    const p = [
      ro[0] + dir[0] * R.FIREFLY_LAYER_METRES,
      ro[1] + dir[1] * R.FIREFLY_LAYER_METRES,
      ro[2] + dir[2] * R.FIREFLY_LAYER_METRES
    ];
    const sx = R.FIREFLY_CELL_METRES, sy = R.FIREFLY_SPAN_METRES, sz = R.FIREFLY_CELL_METRES;
    const qx = p[0] / sx, qy = p[1] / sy, qz = p[2] / sz;
    const cx = Math.floor(qx), cy = Math.floor(qy), cz = Math.floor(qz);
    const fx = qx - cx, fy = qy - cy, fz = qz - cz;
    const h1 = hashCell(cx, cy, cz, 31);
    const h2 = hashCell(cx, cy, cz, 32);
    const h3 = hashCell(cx, cy, cz, 33);
    const h4 = hashCell(cx, cy, cz, 34);
    const ox = 0.25 + 0.5 * h1 + Math.sin(t * R.FIREFLY_DRIFT_SPEED + h1 * TAU) * R.FIREFLY_DRIFT_METRES / sx;
    const oy = 0.25 + 0.5 * h2 + Math.sin(t * R.FIREFLY_DRIFT_SPEED * 0.7 + h2 * TAU) * R.FIREFLY_DRIFT_METRES / sy;
    const oz = 0.25 + 0.5 * h3 + Math.cos(t * R.FIREFLY_DRIFT_SPEED * 0.8 + h3 * TAU) * R.FIREFLY_DRIFT_METRES / sz;
    const ddx = (fx - ox) * sx, ddy = (fy - oy) * sy, ddz = (fz - oz) * sz;
    const glow = 1 - smoothstep(R.FIREFLY_RADIUS_METRES * 0.25, R.FIREFLY_RADIUS_METRES,
      Math.hypot(ddx, ddy, ddz));
    const blink = smoothstep(0.35, 0.8, 0.5 + 0.5 * Math.sin(t * R.FIREFLY_BLINK_SPEED + h4 * TAU));
    const alpha = glow * blink * fireflyAmt * R.FIREFLY_OPACITY;
    if (alpha > 0) {
      const c = R.WEATHER_FIREFLY_COLOR;
      r = mix(r, c[0], alpha);
      g = mix(g, c[1], alpha);
      b = mix(b, c[2], alpha);
    }
  }
  if (pollenAmt > 0.001 && dir[1] <= R.WEATHER_GRASS_MAX_RAY_Y) {
    const p = [
      ro[0] + dir[0] * R.POLLEN_LAYER_METRES,
      ro[1] + dir[1] * R.POLLEN_LAYER_METRES,
      ro[2] + dir[2] * R.POLLEN_LAYER_METRES
    ];
    const sx = R.POLLEN_CELL_METRES, sy = R.POLLEN_SPAN_METRES, sz = R.POLLEN_CELL_METRES;
    const qx = p[0] / sx, qy = (p[1] + t * R.POLLEN_FALL_METRES_PER_SECOND) / sy, qz = p[2] / sz;
    const cx = Math.floor(qx), cy = Math.floor(qy), cz = Math.floor(qz);
    const fx = qx - cx, fy = qy - cy, fz = qz - cz;
    const h1 = hashCell(cx, cy, cz, 41);
    const h2 = hashCell(cx, cy, cz, 42);
    const h3 = hashCell(cx, cy, cz, 43);
    const ox = 0.25 + 0.5 * h1 + Math.sin(t * R.POLLEN_DRIFT_SPEED + h1 * TAU) * R.POLLEN_DRIFT_METRES / sx;
    const oy = 0.25 + 0.5 * h2 + Math.sin(t * R.POLLEN_DRIFT_SPEED * 0.6 + h2 * TAU) * R.POLLEN_DRIFT_METRES / sy;
    const oz = 0.25 + 0.5 * h3 + Math.cos(t * R.POLLEN_DRIFT_SPEED * 0.8 + h3 * TAU) * R.POLLEN_DRIFT_METRES / sz;
    const ddx = (fx - ox) * sx, ddy = (fy - oy) * sy, ddz = (fz - oz) * sz;
    const flake = 1 - smoothstep(R.POLLEN_RADIUS_METRES * 0.3, R.POLLEN_RADIUS_METRES,
      Math.hypot(ddx, ddy, ddz));
    const alpha = flake * pollenAmt * R.POLLEN_OPACITY;
    if (alpha > 0) {
      const c = R.WEATHER_POLLEN_COLOR;
      r = mix(r, c[0] * light, alpha);
      g = mix(g, c[1] * light, alpha);
      b = mix(b, c[2] * light, alpha);
    }
  }
  return [r, g, b];
}
