/**
 * TerrainCurve — stage 1 of the boxel data pipeline: the curve that defines
 * solidity.
 *
 * Data goes one way: spec -> curve -> field -> tile -> streamer -> consumers.
 * This module imports only the spec. It is data-oriented: a curve is a data
 * record, and every calculation is a pure function of that record.
 *
 * Whatever lies below the curve is solid. For a column (wx, wz) of fine cubic
 * pixels (Plancks) the curve height in metres fixes how many boxels are solid:
 *
 *   heightBoxels(wx, wz) = floor(heightMetres(column centre) / P + 0.5)
 *   boxel (wx, wy, wz) is solid  <=>  wy < heightBoxels(wx, wz)
 *
 * A curve record has this interface:
 *
 *   heightMetres(x, z)  curve height in metres at world metres (x, z)
 *   tone(x, z)          grass-tone noise in [-1, 1] (optional)
 *   biome(x, z)         biome slot index for the ~1 km² biome cell at (x, z) (optional)
 *   glsl()              GLSL that defines `float terrainHeight(vec2 p)` and,
 *                       when the curve has them, `float curveTone(vec2 p)`
 *                       and `float curveBiome(vec2 p)`
 *   slopeBound          upper bound of |grad height| in metres per metre
 *   marchSlope          slope estimate the ray marcher steps with (optional;
 *                       defaults to slopeBound)
 *   hasTone             true when tone(x, z) exists
 *
 * SeededCurve data is the default curve: seeded value noise with smooth
 * interpolation, four octaves for landforms and hills, and a ridged octave
 * (1 - |noise|) for sharp mountain ridges. A large shelf of three smooth
 * cosine swells shifts whole regions up to about +100 m inland and down to
 * about -100 m below the 0 m sea level far from shore; the shelf is anchored at
 * the home rise and fades in over `CURVE_SHELF_NEAR_METRES` to
 * `CURVE_SHELF_FAR_METRES`, so the hills near home keep the original shape.
 * One text seed always gives the same landscape on the CPU and on the GPU.
 * A swamp basin flattens a disk around (SWAMP_X, SWAMP_Z) to a gentle bumpy
 * floor at about sea level: the floor height is `SWAMP_LEVEL_METRES` plus
 * `SWAMP_RELIEF_METRES` times value noise, which leaves about half the floor
 * under shallow sea water and half above it. The swamp blends into the hills
 * over a ring from `SWAMP_RADIUS_METRES` to `SWAMP_RADIUS_METRES + SWAMP_EDGE_METRES`.
 * `curveBiome` cuts the world into jittered Voronoi cells about 1 km across
 * (about 1 km² each) and picks one biome slot per cell from the seed hash, so
 * the surface rule gives each cell one biome material.
 * `curveLattice`, `curveNoise`, `curveShelf`, `curveShelfMetres`,
 * `curveSwampMask`, `curveSwampHeight`, `curveHeightMetres`, `curveTone`,
 * `curveBiome` and `curveGlsl` are the pure functions that read a seeded
 * curve record;
 * `createSeededCurve` returns the frozen record with those functions bound as
 * its interface methods. A custom curve can be any plain record with
 * `heightMetres`, `glsl` and `slopeBound`; it has no shelf or swamp and its
 * boxel row 0 is elevation 0 (`floorMetres` defaults to 0).
 */
import {
  TERRAIN_SEED, WORLD_FLOOR_METRES, HOME_X, HOME_Z,
  SWAMP_X, SWAMP_Z, SWAMP_RADIUS_METRES, SWAMP_EDGE_METRES, SWAMP_LEVEL_METRES,
  SWAMP_RELIEF_METRES, SWAMP_NOISE_FREQUENCY, SWAMP_NOISE_OFFSET_X, SWAMP_NOISE_OFFSET_Z,
  BIOME_SLOTS
} from './boxel-spec.js';

/** Mean height of the seeded curve in metres. */
export const CURVE_BASE_METRES = 7.22;
/**
 * Seeded noise octaves: frequency in cycles per metre, amplitude in metres.
 * The octaves make 70 m landforms, 28 m hills, 10 m hills and 4 m bumps, so
 * the world has valleys, rolling hills and high ground of about 18 m.
 */
export const CURVE_OCTAVES = Object.freeze([
  Object.freeze({frequency: 0.014, amplitude: 5.6}),
  Object.freeze({frequency: 0.036, amplitude: 3.2}),
  Object.freeze({frequency: 0.095, amplitude: 1.6}),
  Object.freeze({frequency: 0.26, amplitude: 0.5})
]);
/**
 * Ridged octaves: `amplitude * (1 - |noise(p * frequency + offset)|)` raises
 * sharp ridge lines 25 m apart (3.6 m tall) out of the rolling hills.
 */
export const CURVE_RIDGES = Object.freeze([
  Object.freeze({frequency: 0.04, amplitude: 3.6, offsetX: 13.7, offsetZ: 5.1})
]);
/**
 * Large shelf swells: three smooth cosine swells that raise regions inland up
 * to about +100 m and pull sea regions down to about -100 m below sea level,
 * far from shore. wavelength is in metres and angle in radians. The weights
 * sum to 1. The shelf is anchored at the home rise: it is 0 within
 * CURVE_SHELF_NEAR_METRES of home and full beyond CURVE_SHELF_FAR_METRES.
 */
export const CURVE_SHELF = Object.freeze([
  Object.freeze({wavelength: 420, angle: 0.42, weight: 0.55, phase: 0}),
  Object.freeze({wavelength: 250, angle: 1.95, weight: 0.30, phase: 1.7}),
  Object.freeze({wavelength: 140, angle: 2.85, weight: 0.15, phase: 4.1})
]);
/** Metres of shelf relief at full weight. */
export const CURVE_SHELF_METRES = 90;
/**
 * Shelf bias subtracted from the swell sum: the shift is
 * `shelfMetres * w * (shelf - shelfBias)`. The small positive bias makes sea
 * regions drop a little more than land rises, so both reach about 100 m.
 */
export const CURVE_SHELF_BIAS = 0.1;
/** The shelf is 0 within this distance from home, and full past the far distance. */
export const CURVE_SHELF_NEAR_METRES = 60;
export const CURVE_SHELF_FAR_METRES = 200;
/** Grid spacing in metres used to bound the swamp blend slope at curve creation. */
export const CURVE_SWAMP_BOUND_SAMPLE_METRES = 0.5;
/** Grass-tone noise frequency (cycles per metre, about 12 m patches) and offset. */
export const CURVE_TONE_FREQUENCY = 0.085;
export const CURVE_TONE_OFFSET_X = 31.4;
export const CURVE_TONE_OFFSET_Z = -17.2;
/**
 * Biome cells: jittered Voronoi cells `CURVE_BIOME_CELL_METRES` wide (about
 * 1 km² each), points jittered by `CURVE_BIOME_JITTER` of a cell, grid offset
 * in cells.
 */
export const CURVE_BIOME_CELL_METRES = 1000;
export const CURVE_BIOME_JITTER = 0.7;
export const CURVE_BIOME_OFFSET_X = 1.343;
export const CURVE_BIOME_OFFSET_Z = 1.301;

/** FNV-1a hash of a seed text as an unsigned 32-bit integer. */
export function seedHash(text) {
  let h = 2166136261;
  for (const byte of new TextEncoder().encode(String(text))) h = Math.imul(h ^ byte, 16777619);
  return h >>> 0;
}

const glFloat = value => {
  const s = String(value);
  return /[.eE]/.test(s) ? s : s + '.0';
};

/**
 * Seeded lattice value in [-1, 1) at integer point (ix, iz). Pure function of
 * the curve record's `hash`.
 */
export function curveLattice(curve, ix, iz) {
  let h = curve.hash;
  h = Math.imul(h ^ (ix | 0), 0x85ebca6b);
  h = Math.imul(h ^ (iz | 0), 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1;
}

/** Smooth seeded value noise at curve coordinates (x, z). Pure. */
export function curveNoise(curve, x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = curveLattice(curve, ix, iz), b = curveLattice(curve, ix + 1, iz);
  const c = curveLattice(curve, ix, iz + 1), d = curveLattice(curve, ix + 1, iz + 1);
  const ab = a + (b - a) * u, cd = c + (d - c) * u;
  return ab + (cd - ab) * v;
}

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Sum of the shelf swells at world metres (x, z), in [-1, 1]. Pure. */
export function curveShelf(curve, x, z) {
  let s = 0;
  for (const w of curve.shelf) s += w.weight * Math.cos(w.kx * x + w.kz * z + w.phase);
  return s;
}

/**
 * Shelf elevation shift in metres at world metres (x, z): 0 within the near
 * distance of home, full past the far distance. Pure.
 */
export function curveShelfMetres(curve, x, z) {
  if (!curve.shelf.length) return 0;
  const d = Math.hypot(x - curve.shelfAnchorX, z - curve.shelfAnchorZ);
  const w = smoothstep(curve.shelfNear, curve.shelfFar, d);
  if (w <= 0) return 0;
  return curve.shelfMetres * w * (curveShelf(curve, x, z) - curve.shelfBias);
}

/**
 * Swamp blend weight in [0, 1] at world metres (x, z): 1 on the flat swamp
 * floor inside `radius`, fading to 0 over the blend ring to `radius + edge`.
 * 0 when the curve has no swamp. Pure.
 */
export function curveSwampMask(curve, x, z) {
  const s = curve.swamp;
  if (!s) return 0;
  const d = Math.hypot(x - s.x, z - s.z);
  return 1 - smoothstep(s.radius, s.radius + s.edge, d);
}

/** Target swamp floor height in metres at world metres (x, z). Pure. */
export function curveSwampHeight(curve, x, z) {
  const s = curve.swamp;
  return s.level + s.relief * curveNoise(curve, x * s.frequency + s.offsetX, z * s.frequency + s.offsetZ);
}

/** Seeded curve height (elevation in metres, sea level is 0) at (x, z). Pure. */
export function curveHeightMetres(curve, x, z) {
  let y = curve.base;
  for (const o of curve.octaves) y += o.amplitude * curveNoise(curve, x * o.frequency, z * o.frequency);
  for (const r of curve.ridges)
    y += r.amplitude * (1 - Math.abs(curveNoise(curve, x * r.frequency + r.offsetX, z * r.frequency + r.offsetZ)));
  y += curveShelfMetres(curve, x, z);
  const m = curveSwampMask(curve, x, z);
  return m > 0 ? y + (curveSwampHeight(curve, x, z) - y) * m : y;
}

/** Seeded grass-tone noise in [-1, 1]: positive is drier, negative is lusher. Pure. */
export function curveTone(curve, x, z) {
  return curveNoise(curve, x * curve.toneFrequency + curve.toneOffsetX, z * curve.toneFrequency + curve.toneOffsetZ);
}

/**
 * Biome slot index in [0, BIOME_SLOTS.length) of the biome cell that holds
 * world metres (x, z). Jittered Voronoi cells of `biomeCellMetres`; the
 * nearest cell point wins and its cell hash picks the slot. Pure.
 */
export function curveBiome(curve, x, z) {
  const span = curve.biomeCellMetres;
  const qx = x / span + curve.biomeOffsetX, qz = z / span + curve.biomeOffsetZ;
  const bx = Math.floor(qx), bz = Math.floor(qz);
  const jitter = curve.biomeJitter * 0.5;
  let best = Infinity, bestX = bx, bestZ = bz;
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
    const cx = bx + dx, cz = bz + dz;
    const px = cx + 0.5 + jitter * curveLattice(curve, cx, cz);
    const pz = cz + 0.5 + jitter * curveLattice(curve, cx + 97, cz + 53);
    const ex = px - qx, ez = pz - qz;
    const d = ex * ex + ez * ez;
    if (d < best) {
      best = d;
      bestX = cx;
      bestZ = cz;
    }
  }
  const count = BIOME_SLOTS.length;
  const v = curveLattice(curve, bestX + 211, bestZ + 131);
  return Math.min(count - 1, Math.floor((v * 0.5 + 0.5) * count));
}

/** GLSL twin of a seeded curve record: `terrainHeight`, `curveTone` and `curveBiome`. Pure. */
export function curveGlsl(curve) {
  const terms = curve.octaves
    .map(o => `  h += ${glFloat(o.amplitude)} * curveNoise(p * ${glFloat(o.frequency)});`)
    .concat(curve.ridges.map(r =>
      `  h += ${glFloat(r.amplitude)} * (1.0 - abs(curveNoise(p * ${glFloat(r.frequency)} + vec2(${glFloat(r.offsetX)}, ${glFloat(r.offsetZ)}))));`))
    .join('\n');
  const shelfFn = curve.shelf.length ? `
float terrainShelf(vec2 p) {
  float s = 0.0;
${curve.shelf.map(w => `  s += ${glFloat(w.weight)} * cos(p.x * ${glFloat(w.kx)} + p.y * ${glFloat(w.kz)} + ${glFloat(w.phase)});`).join('\n')}
  return s;
}
` : '';
  const shelfTerm = curve.shelf.length ? `
  float shelfW = smoothstep(${glFloat(curve.shelfNear)}, ${glFloat(curve.shelfFar)}, distance(p, vec2(${glFloat(curve.shelfAnchorX)}, ${glFloat(curve.shelfAnchorZ)})));
  h += ${glFloat(curve.shelfMetres)} * shelfW * (terrainShelf(p) - ${glFloat(curve.shelfBias)});` : '';
  const swamp = curve.swamp;
  const swampFn = swamp ? `
float terrainSwampMask(vec2 p) {
  return 1.0 - smoothstep(${glFloat(swamp.radius)}, ${glFloat(swamp.radius + swamp.edge)}, distance(p, vec2(${glFloat(swamp.x)}, ${glFloat(swamp.z)})));
}

float terrainSwampHeight(vec2 p) {
  return ${glFloat(swamp.level)} + ${glFloat(swamp.relief)} * curveNoise(p * ${glFloat(swamp.frequency)} + vec2(${glFloat(swamp.offsetX)}, ${glFloat(swamp.offsetZ)}));
}
` : '';
  const swampTerm = swamp ? `
  float swampW = terrainSwampMask(p);
  h = mix(h, terrainSwampHeight(p), swampW);` : '';
  return `${shelfFn}
float curveLattice(ivec2 p) {
  uint h = ${curve.hash}u;
  h = (h ^ uint(p.x)) * 0x85ebca6bu;
  h = (h ^ uint(p.y)) * 0xc2b2ae35u;
  h = (h ^ (h >> 16u)) * 0x7feb352u;
  h = (h ^ (h >> 15u)) * 0x846ca68bu;
  return float(h ^ (h >> 16u)) / 2147483648.0 - 1.0;
}

float curveNoise(vec2 p) {
  vec2 f0 = floor(p);
  vec2 f = p - f0;
  vec2 u = f * f * (3.0 - 2.0 * f);
  ivec2 c = ivec2(f0);
  float a = curveLattice(c);
  float b = curveLattice(c + ivec2(1, 0));
  float d = curveLattice(c + ivec2(0, 1));
  float e = curveLattice(c + ivec2(1, 1));
  float ab = a + (b - a) * u.x;
  float de = d + (e - d) * u.x;
  return ab + (de - ab) * u.y;
}
${swampFn}
float terrainHeight(vec2 p) {
  float h = ${glFloat(curve.base)};
${terms}${shelfTerm}${swampTerm}
  return h;
}

float curveTone(vec2 p) {
  return curveNoise(p * ${glFloat(curve.toneFrequency)} + vec2(${glFloat(curve.toneOffsetX)}, ${glFloat(curve.toneOffsetZ)}));
}

float curveBiome(vec2 p) {
  vec2 q = p / ${glFloat(curve.biomeCellMetres)} + vec2(${glFloat(curve.biomeOffsetX)}, ${glFloat(curve.biomeOffsetZ)});
  vec2 base = floor(q);
  float best = 1e9;
  vec2 bestCell = base;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 cell = base + vec2(float(i), float(j));
      vec2 point = cell + vec2(
        0.5 + ${glFloat(curve.biomeJitter * 0.5)} * curveLattice(ivec2(cell)),
        0.5 + ${glFloat(curve.biomeJitter * 0.5)} * curveLattice(ivec2(cell) + ivec2(97, 53)));
      vec2 d = point - q;
      float dist = dot(d, d);
      if (dist < best) {
        best = dist;
        bestCell = cell;
      }
    }
  }
  float v = curveLattice(ivec2(bestCell) + ivec2(211, 131));
  return min(${glFloat(BIOME_SLOTS.length - 1)}, floor((v * 0.5 + 0.5) * ${glFloat(BIOME_SLOTS.length)}));
}`;
}

/** True when a curve record defines a grass-tone function. */
export function curveHasTone(curve) {
  return typeof curve?.tone === 'function';
}

/** True when a curve record defines a biome-noise function. */
export function curveHasBiome(curve) {
  return typeof curve?.biome === 'function';
}

/** Slope estimate the ray marcher steps with: `marchSlope`, or `slopeBound`. */
export function curveMarchSlope(curve) {
  return Number.isFinite(curve?.marchSlope) ? curve.marchSlope : curve?.slopeBound;
}

/**
 * Validate a curve record and return it unchanged. Any record with
 * `heightMetres(x, z)`, `glsl()` and a finite `slopeBound` is a valid curve.
 */
export function normalizeCurve(curve) {
  if (!curve || typeof curve.heightMetres !== 'function' || typeof curve.glsl !== 'function' ||
      !Number.isFinite(curve.slopeBound) || curve.slopeBound < 0)
    throw new TypeError('TerrainCurve needs heightMetres(), glsl() and a finite slopeBound');
  return curve;
}

/**
 * Build a frozen seeded-curve record.
 * @param {object} [options]
 * @param {string} [options.seed] any text; the same seed gives the same world
 * @param {{frequency: number, amplitude: number}[]} [options.octaves]
 * @param {{frequency: number, amplitude: number, offsetX?: number, offsetZ?: number}[]} [options.ridges]
 * @param {number} [options.base] mean height in metres
 * @param {object[]} [options.shelf] shelf swells `{wavelength, angle, weight, phase}`; [] disables the shelf
 * @param {number} [options.shelfMetres] metres of shelf relief at full weight
 * @param {number} [options.shelfBias] shelf swell sum subtracted before scaling
 * @param {number} [options.shelfNearMetres] distance from home where the shelf starts
 * @param {number} [options.shelfFarMetres] distance from home where the shelf is full
 * @param {number} [options.floorMetres] elevation in metres of boxel row 0
 * @param {number} [options.anchorX] shelf anchor X in metres (home)
 * @param {number} [options.anchorZ] shelf anchor Z in metres (home)
 * @param {number} [options.toneFrequency] grass-tone noise frequency
 * @param {number} [options.toneOffsetX]
 * @param {number} [options.toneOffsetZ]
 * @param {number} [options.biomeCellMetres] biome cell width in metres
 * @param {number} [options.biomeJitter] biome cell point jitter, 0 to 1
 * @param {number} [options.biomeOffsetX] biome grid offset in cells
 * @param {number} [options.biomeOffsetZ] biome grid offset in cells
 * @param {number} [options.swampX] swamp centre X in metres
 * @param {number} [options.swampZ] swamp centre Z in metres
 * @param {number} [options.swampRadius] flat swamp floor radius in metres
 * @param {number} [options.swampEdge] blend ring width in metres
 * @param {number} [options.swampLevel] swamp floor height bias in metres
 * @param {number} [options.swampRelief] swamp floor relief in metres
 * @param {number} [options.swampFrequency] swamp bump noise frequency
 * @param {number} [options.swampOffsetX]
 * @param {number} [options.swampOffsetZ]
 * @returns {Readonly<object>} curve record with heightMetres, tone, lattice,
 *   noise and glsl bound to the pure functions above
 */
export function createSeededCurve({
  seed = TERRAIN_SEED, octaves = CURVE_OCTAVES, ridges = CURVE_RIDGES,
  shelf = CURVE_SHELF, shelfMetres = CURVE_SHELF_METRES, shelfBias = CURVE_SHELF_BIAS,
  shelfNearMetres = CURVE_SHELF_NEAR_METRES, shelfFarMetres = CURVE_SHELF_FAR_METRES,
  floorMetres = WORLD_FLOOR_METRES, anchorX = HOME_X, anchorZ = HOME_Z,
  base = CURVE_BASE_METRES, toneFrequency = CURVE_TONE_FREQUENCY,
  toneOffsetX = CURVE_TONE_OFFSET_X, toneOffsetZ = CURVE_TONE_OFFSET_Z,
  biomeCellMetres = CURVE_BIOME_CELL_METRES, biomeJitter = CURVE_BIOME_JITTER,
  biomeOffsetX = CURVE_BIOME_OFFSET_X, biomeOffsetZ = CURVE_BIOME_OFFSET_Z,
  swampX = SWAMP_X, swampZ = SWAMP_Z, swampRadius = SWAMP_RADIUS_METRES,
  swampEdge = SWAMP_EDGE_METRES, swampLevel = SWAMP_LEVEL_METRES,
  swampRelief = SWAMP_RELIEF_METRES, swampFrequency = SWAMP_NOISE_FREQUENCY,
  swampOffsetX = SWAMP_NOISE_OFFSET_X, swampOffsetZ = SWAMP_NOISE_OFFSET_Z
} = {}) {
  if (!Array.isArray(octaves) || !octaves.length)
    throw new TypeError('SeededCurve needs at least one octave');
  for (const o of octaves) {
    if (!(o.frequency > 0) || !(o.amplitude >= 0))
      throw new RangeError('SeededCurve octaves need frequency > 0 and amplitude >= 0');
  }
  if (!Array.isArray(ridges))
    throw new TypeError('SeededCurve ridges must be an array');
  for (const r of ridges) {
    if (!(r.frequency > 0) || !(r.amplitude >= 0))
      throw new RangeError('SeededCurve ridges need frequency > 0 and amplitude >= 0');
  }
  if (!(toneFrequency > 0))
    throw new RangeError('SeededCurve toneFrequency must be > 0');
  if (!(biomeCellMetres > 0) || !(biomeJitter >= 0 && biomeJitter <= 1) ||
      !Number.isFinite(biomeOffsetX) || !Number.isFinite(biomeOffsetZ))
    throw new RangeError('SeededCurve biome needs cellMetres > 0, jitter in [0, 1] and finite offsets');
  if (!Array.isArray(shelf))
    throw new TypeError('SeededCurve shelf must be an array');
  for (const w of shelf) {
    if (!(w.wavelength > 0) || !(w.weight >= 0) || !Number.isFinite(w.angle))
      throw new RangeError('SeededCurve shelf swells need wavelength > 0, weight >= 0 and a finite angle');
  }
  if (!(shelfMetres >= 0) || !Number.isFinite(shelfMetres))
    throw new RangeError('SeededCurve shelfMetres must be a finite number >= 0');
  if (!Number.isFinite(shelfBias))
    throw new RangeError('SeededCurve shelfBias must be finite');
  if (!(shelfFarMetres > shelfNearMetres) || !(shelfNearMetres >= 0))
    throw new RangeError('SeededCurve shelf distances need 0 <= shelfNearMetres < shelfFarMetres');
  if (!Number.isFinite(floorMetres))
    throw new RangeError('SeededCurve floorMetres must be finite');
  if (![swampX, swampZ, swampLevel, swampOffsetX, swampOffsetZ].every(Number.isFinite) ||
      !(swampRadius > 0) || !(swampEdge > 0) || !(swampRelief >= 0) || !(swampFrequency > 0))
    throw new RangeError('SeededCurve swamp needs finite centre, level, offsets and frequency > 0, radius > 0, edge > 0 and relief >= 0');

  const seedText = String(seed);
  const octaveData = Object.freeze(octaves.map(o => Object.freeze({
    frequency: o.frequency, amplitude: o.amplitude
  })));
  const ridgeData = Object.freeze(ridges.map(r => Object.freeze({
    frequency: r.frequency, amplitude: r.amplitude,
    offsetX: Number.isFinite(r.offsetX) ? r.offsetX : 0,
    offsetZ: Number.isFinite(r.offsetZ) ? r.offsetZ : 0
  })));
  const shelfData = Object.freeze(shelf.map(w => Object.freeze({
    weight: w.weight, phase: Number.isFinite(w.phase) ? w.phase : 0,
    kx: 2 * Math.PI / w.wavelength * Math.cos(w.angle),
    kz: 2 * Math.PI / w.wavelength * Math.sin(w.angle)
  })));
  // Value noise changes by at most 2 per cell and smoothstep has slope <= 1.5
  // along each axis, so |d noise / dx| <= 3 per octave; a ridge 1 - |noise|
  // has the same gradient bound. Sum with sqrt(2). The shelf adds its swell
  // slopes plus the fade-in window: |shelf - shelfBias| <= 2 for a shelfBias
  // in [-1, 1] and the smoothstep slope is at most 1.5 / (far - near).
  const reach = octaveData.reduce((sum, o) => sum + o.amplitude * o.frequency, 0) +
    ridgeData.reduce((sum, r) => sum + r.amplitude * r.frequency, 0);
  const shelfReach = shelfData.reduce((sum, w) => sum + w.weight * Math.hypot(w.kx, w.kz), 0);
  const shelfBound = shelfData.length ? shelfMetres * (shelfReach + 3 / (shelfFarMetres - shelfNearMetres)) : 0;
  const baseSlopeBound = 3 * Math.SQRT2 * reach * 1.02 + shelfBound * 1.02 + 0.002;
  // Swamp slope bound: the blend mask has gradient at most 1.5 / edge, and the
  // swamp bump noise has gradient at most 3 * frequency * relief. The largest
  // |terrain - swamp height| in the blend zone is sampled on a grid over the
  // swamp and padded by the Lipschitz distance to the nearest sample. The
  // sample only reads the seed hash and the pure data above.
  const hashOnly = {hash: seedHash(seedText)};
  let maxDiff = 0;
  {
    const spacing = CURVE_SWAMP_BOUND_SAMPLE_METRES;
    const outer = swampRadius + swampEdge;
    const baseHeight = (x, z) => {
      let y = base;
      for (const o of octaveData) y += o.amplitude * curveNoise(hashOnly, x * o.frequency, z * o.frequency);
      for (const r of ridgeData)
        y += r.amplitude * (1 - Math.abs(curveNoise(hashOnly, x * r.frequency + r.offsetX, z * r.frequency + r.offsetZ)));
      const w = shelfData.length ? smoothstep(shelfNearMetres, shelfFarMetres, Math.hypot(x - anchorX, z - anchorZ)) : 0;
      if (w > 0) {
        let s = 0;
        for (const sw of shelfData) s += sw.weight * Math.cos(sw.kx * x + sw.kz * z + sw.phase);
        y += shelfMetres * w * (s - shelfBias);
      }
      return y;
    };
    const ix0 = Math.floor((swampX - outer) / spacing) - 1, ix1 = Math.ceil((swampX + outer) / spacing) + 1;
    const iz0 = Math.floor((swampZ - outer) / spacing) - 1, iz1 = Math.ceil((swampZ + outer) / spacing) + 1;
    for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
      const x = ix * spacing, z = iz * spacing;
      if (Math.hypot(x - swampX, z - swampZ) > outer + spacing) continue;
      const h = baseHeight(x, z);
      const t = swampLevel + swampRelief * curveNoise(hashOnly, x * swampFrequency + swampOffsetX, z * swampFrequency + swampOffsetZ);
      maxDiff = Math.max(maxDiff, Math.abs(h - t));
    }
  }
  const swampTargetSlope = swampRelief * 3 * swampFrequency;
  const diffBound = maxDiff + (baseSlopeBound + swampTargetSlope) * CURVE_SWAMP_BOUND_SAMPLE_METRES / Math.SQRT2;
  const swampBound = diffBound * (1.5 / swampEdge) + swampTargetSlope;
  const slopeBound = baseSlopeBound + swampBound * 1.02;

  // Pure data: numbers and frozen term lists only. Every curve function below
  // reads this record and nothing else.
  const data = Object.freeze({
    kind: 'seeded-curve',
    seed: seedText,
    hash: seedHash(seedText),
    octaves: octaveData,
    ridges: ridgeData,
    shelf: shelfData,
    shelfMetres,
    shelfBias,
    shelfNear: shelfNearMetres,
    shelfFar: shelfFarMetres,
    shelfAnchorX: anchorX,
    shelfAnchorZ: anchorZ,
    floorMetres,
    base,
    toneFrequency,
    toneOffsetX,
    toneOffsetZ,
    biomeCellMetres,
    biomeJitter,
    biomeOffsetX,
    biomeOffsetZ,
    swamp: Object.freeze({
      x: swampX, z: swampZ, radius: swampRadius, edge: swampEdge, level: swampLevel,
      relief: swampRelief, frequency: swampFrequency, offsetX: swampOffsetX, offsetZ: swampOffsetZ
    }),
    slopeBound,
    /**
     * Slope estimate for ray step sizing: the proven bound is worst case, and
     * seeded value noise stays below about 0.4 of it (1.04 measured against
     * 2.68 over a 400 m square), so half the bound leaves a wide margin.
     */
    marchSlope: slopeBound * 0.5,
    hasTone: true,
    hasBiome: true
  });

  return Object.freeze({
    ...data,
    heightMetres: (x, z) => curveHeightMetres(data, x, z),
    tone: (x, z) => curveTone(data, x, z),
    biome: (x, z) => curveBiome(data, x, z),
    lattice: (ix, iz) => curveLattice(data, ix, iz),
    noise: (x, z) => curveNoise(data, x, z),
    glsl: () => curveGlsl(data)
  });
}

/** Curve used when no other curve is given. */
export const DEFAULT_CURVE = createSeededCurve();
