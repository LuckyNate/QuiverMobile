/**
 * BoxelWeather — OOP consumer that picks particle weather from the terrain
 * around the player: rain over swamp mud or swamp moss, snow over snow
 * ground and clear weather elsewhere. `weatherTargetFor(field, x, z)` is the
 * pure rule: it takes the majority surface material of five samples (the
 * player column plus four `WEATHER_SAMPLE_METRES` offsets), so weather holds
 * across small rock or grass patches. The class blends the rain and snow
 * amounts over `WEATHER_BLEND_SECONDS` and keeps the particle time for the
 * shader's `uWeather` uniform.
 */
import {SNOW, SWAMP_MUD, SWAMP_MOSS, WEATHER_BLEND_SECONDS, WEATHER_SAMPLE_METRES} from './boxel-spec.js';
import {fieldSurfaceMaterial} from './terrain-field.js';

/**
 * Target weather at world metres (x, z) for a terrain field: `{rain, snow}`
 * amounts in [0, 1]. Pure. A missing field is clear.
 */
export function weatherTargetFor(field, x, z) {
  if (!field) return {rain: 0, snow: 0};
  let swamp = 0, snow = 0;
  const s = WEATHER_SAMPLE_METRES;
  const offsets = [[0, 0], [s, 0], [-s, 0], [0, s], [0, -s]];
  for (const [dx, dz] of offsets) {
    const m = fieldSurfaceMaterial(field, x + dx, z + dz);
    if (m === SWAMP_MUD || m === SWAMP_MOSS) swamp++;
    else if (m === SNOW) snow++;
  }
  if (swamp >= 3) return {rain: 1, snow: 0};
  if (snow >= 3) return {rain: 0, snow: 1};
  return {rain: 0, snow: 0};
}

const approach = (value, target, step) => {
  const next = value + Math.max(-step, Math.min(step, target - value));
  return Math.min(1, Math.max(0, next));
};

export class BoxelWeather {
  /** @param {object} [options] @param {object} [options.field] terrain field record */
  constructor({field = null} = {}) {
    this.field = field;
    this.rain = 0;
    this.snow = 0;
    this.time = 0;
  }

  /**
   * Advance the weather blend by `dt` seconds at world metres (x, z) and
   * return the frozen state `{rain, snow, time}` for the renderer.
   */
  update(dt, x, z, field = this.field) {
    const step = dt > 0 ? dt / WEATHER_BLEND_SECONDS : 0;
    const target = weatherTargetFor(field, x, z);
    this.rain = approach(this.rain, target.rain, step);
    this.snow = approach(this.snow, target.snow, step);
    if (dt > 0) this.time += dt;
    return this.state();
  }

  /** Current frozen state `{rain, snow, time}`. */
  state() {
    return Object.freeze({rain: this.rain, snow: this.snow, time: this.time});
  }

  /** Return to clear weather and zero particle time. */
  reset() {
    this.rain = 0;
    this.snow = 0;
    this.time = 0;
  }
}
