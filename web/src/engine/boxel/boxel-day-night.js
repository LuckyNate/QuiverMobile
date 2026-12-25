/**
 * BoxelDayNight — the real-clock day/night cycle that drives the sky and light.
 *
 * One real clock hour is one full game day: at the top of every real hour
 * (minute 0) game time is midnight, and at half past (minute 30) it is noon.
 * One game hour lasts `GAME_HOUR_MINUTES` (2.5) real minutes. The sun and the
 * moon are opposite points on one tilted orbit: the sun is highest at noon and
 * below the horizon at midnight, and the moon is always the other way round.
 * This module imports only the spec.
 */
import {DAY_CYCLE_MINUTES, GAME_HOURS_PER_DAY, SUN_ORBIT_TILT} from './boxel-spec.js';

export class BoxelDayNight {
  /** @param {{now?: () => Date}} [options] clock that gives the local time (default: real clock) */
  constructor({now = () => new Date()} = {}) {
    this.now = now;
  }

  /**
   * Cycle phase in [0, 1): 0 is midnight at the top of the real hour, 0.5 is
   * noon at half past. One phase step of 1 is one full game day.
   */
  phase(date = this.now()) {
    const minutes = date.getMinutes() + date.getSeconds() / 60 + date.getMilliseconds() / 60000;
    return (minutes % DAY_CYCLE_MINUTES) / DAY_CYCLE_MINUTES;
  }

  /** Game clock for a phase: whole hours 0..23 and minutes 0..59. */
  clock(phase) {
    const hours = (((phase % 1) + 1) % 1) * GAME_HOURS_PER_DAY;
    const whole = Math.floor(hours);
    return {hours: whole, minutes: Math.floor((hours - whole) * 60)};
  }

  /** Unit direction to the sun at a phase: highest at noon, below the horizon at midnight. */
  sun(phase) {
    const a = (phase - 0.5) * Math.PI * 2;
    const tiltCos = Math.cos(SUN_ORBIT_TILT), tiltSin = Math.sin(SUN_ORBIT_TILT);
    return [Math.sin(a), Math.cos(a) * tiltCos, Math.cos(a) * tiltSin];
  }

  /** Unit direction to the moon at a phase: always opposite the sun. */
  moon(phase) {
    const [x, y, z] = this.sun(phase);
    return [-x, -y, -z];
  }

  /** Frozen sky state for the renderer at a local clock time. */
  sky(date = this.now()) {
    const phase = this.phase(date);
    return Object.freeze({phase, sun: Object.freeze(this.sun(phase))});
  }
}
