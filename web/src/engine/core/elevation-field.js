/**
 * ElevationField — periodic terrain height in Plancks.
 *
 * The field is the same periodic 1000 m height function the working sandbox
 * uses (engine/space/sandbox.js `elevation`). Sampling a column at Planck
 * address (px, pz) returns one integer height in Plancks: the terrain is solid
 * at every Planck with y < height and empty at y >= height.
 *
 * The height formula terms (base, waves and noise octaves) live in
 * `terrain-spec.js` as `HEIGHT_FIELD`, so the CPU field and the GPU height
 * pass in `terrain-chunk-gpu.js` evaluate the same numbers. The integer
 * lattice hash and the smooth interpolation are duplicated in the GLSL shader
 * because GLSL cannot import JavaScript; the parity tests check both paths.
 *
 * X and Z repeat with the world period PERIOD = 10000 PL (1000 m). The field is purely
 * horizontal: it has no mesh, no triangles and no stored copy of the world.
 * TerrainTileBuilder and TerrainChunkBuilder sample it into chunk records;
 * simulation and view queries can call `height()` at any time.
 *
 * Parity with the legacy elevation function is checked in
 * test/core/terrain-parity.test.js.
 */
import {PERIOD, PER_METER, WIDTH, ROOT} from './planck.js';
import {HEIGHT_FIELD} from './terrain-spec.js';

/** Integer lattice value in [-1, 1) for one periodic noise grid point. */
function lattice(x, z) {
  let h = Math.imul(x + 11, 374761393) ^ Math.imul(z + 83, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1;
}

export class ElevationField {
  /**
   * @param {object} [options]
   * @param {number} [options.period=PERIOD] horizontal period in Plancks
   */
  constructor({period = PERIOD} = {}) {
    if (!Number.isInteger(period) || period <= 0)
      throw new RangeError('ElevationField period must be a positive integer');
    this.period = period;
  }

  /** Periodic interpolated noise in [-1, 1]. */
  noise(x, z, n) {
    const p = this.period;
    const a = x * n / p, b = z * n / p, i = Math.floor(a), k = Math.floor(b);
    const f = t => t * t * (3 - 2 * t), u = f(a - i), v = f(b - k);
    const j = (i + 1) % n, l = (k + 1) % n;
    return (lattice(i, k) * (1 - u) + lattice(j, k) * u) * (1 - v) +
      (lattice(i, l) * (1 - u) + lattice(j, l) * u) * v;
  }

  /**
   * Terrain height at horizontal Planck column (px, pz), in Plancks.
   * The column centre is sampled; X and Z wrap over the period. The terms
   * are added in `HEIGHT_FIELD` order so the GPU shader gives the same float.
   * @returns {number} integer height in Plancks
   */
  height(px, pz) {
    if (!Number.isFinite(px) || !Number.isFinite(pz))
      throw new TypeError('Elevation column must be finite numbers');
    const p = this.period;
    const x = px - p * Math.floor(px / p) + 0.5;
    const z = pz - p * Math.floor(pz / p) + 0.5;
    const a = x * 2 * Math.PI / p, b = z * 2 * Math.PI / p;
    let h = HEIGHT_FIELD.base;
    for (const wave of HEIGHT_FIELD.waves)
      h += wave.amplitude * (wave.fn === 'cos'
        ? Math.cos(a * wave.aScale + b * wave.bScale)
        : Math.sin(a * wave.aScale + b * wave.bScale));
    for (const octave of HEIGHT_FIELD.octaves)
      h += octave.amplitude * this.noise(x, z, octave.cells);
    return Math.round(h * PER_METER);
  }

  /**
   * Sample a rectangle of Planck columns into a dense height array indexed
   * `x + width * z`. The origin is an integer Planck address; extents are
   * positive integer Plancks.
   * @returns {Int16Array} heights in Plancks
   */
  heights(x0, z0, width = WIDTH, depth = ROOT) {
    if (!Number.isInteger(x0) || !Number.isInteger(z0))
      throw new TypeError('Elevation origin must be integers');
    if (!Number.isInteger(width) || !Number.isInteger(depth) || width <= 0 || depth <= 0)
      throw new RangeError('Elevation extent must be positive integers');
    const out = new Int16Array(width * depth);
    for (let z = 0; z < depth; z++) for (let x = 0; x < width; x++)
      out[x + width * z] = this.height(x0 + x, z0 + z);
    return out;
  }
}
