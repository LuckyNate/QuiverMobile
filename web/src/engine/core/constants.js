/**
 * Constants — every fixed number of the core world and the terrain system.
 *
 * This module is the one place that defines the Planck edge, the octree root,
 * the chunk and world sizes, the load and prefetch circles, the mist band,
 * the GPU texture layout, the shared height field terms and the grass grain
 * scale. `planck.js` and `terrain-spec.js` re-export these values, so builders,
 * streamer, view and tests all read the same numbers and they can never drift
 * apart.
 *
 * World model in one paragraph
 * ----------------------------
 * A Planck (PL) is the smallest cell: a 10 cm cube (`PER_METER = 10` Plancks
 * per metre). The world repeats every 1000 m along X and Z (`PERIOD = 10000`
 * PL = 1000 m) and spans Y in [-60 m, 60 m) (`LIMIT = 600` PL). Each fixed
 * octree root is a cube of `ROOT = 8` Plancks (0.8 m) and splits `DEPTH = 3`
 * times to one Planck leaf. Terrain has no level of detail. One chunk is
 * 100 x 100 Plancks of columns (10 m x 10 m, `CHUNK_PLANCKS = 100`) and is
 * built at full 10 cm resolution as vertical layers of 100 Plancks (10 m).
 * Each layer is either one full-chunk Mixel (below the lowest column) or the
 * surface layer packed into disjoint full Mixels. A chunk record holds the
 * 10,000 column heights, its layers and its flat Mixel list; the Mixels are
 * stored in the shared `World`. Because the chunk and the textures count
 * Plancks, they scale with the Planck edge: 100 Plancks is 10 m at 10 cm per
 * Planck, and the grass grain cell is one Planck (10 cm).
 *
 * Circles (metres, measured from the player on the XZ plane)
 * ----------------------------------------------------------
 *   CLEAR_RADIUS    5.00 m   no mist inside this circle
 *   LOAD_RADIUS    10.00 m   mist is fully opaque here; the far heightfield
 *                            patches take over beyond it
 *   LOAD_MARGIN     0.75 m   built terrain reaches this far past the load
 *                            circle (`LOAD_REACH_PLANCKS = 107.5 PL`), so the
 *                            drifting mist never opens onto a missing chunk
 *   PREFETCH_RADIUS 20.00 m  outer edge of the prefetch ring
 *                            (`LOAD_RADIUS + CHUNK_METRES`)
 *
 * Mist band
 * ---------
 * `MIST_INNER` and `MIST_OUTER` are the blend edges for the drifting wisp
 * noise, which shifts the radius by at most +-`MIST_NOISE_REACH`. The
 * invariants are:
 *
 *   MIST_INNER - MIST_NOISE_REACH === CLEAR_RADIUS   (no mist inside it)
 *   MIST_OUTER + MIST_NOISE_REACH === LOAD_RADIUS    (fully misted at it)
 *   MIST_NOISE_REACH < LOAD_MARGIN                   (mist ends on loaded ground)
 *
 * With `CLEAR_RADIUS = 5` and `LOAD_RADIUS = 10` the blend band is 5 m wide
 * and uses a quintic smootherstep curve. The last part of the band dissolves
 * into the far heightfield patches with a screen-space dither (see
 * `terrain-view.js`), so the handover has no hard line.
 *
 * GPU texture layout
 * ------------------
 * Heights:   100 x 100 R32UI (`HEIGHT_BIAS` keeps them positive unsigned)
 * Anchors:   100 x 100 RGBA32UI (4 x 32 = 128 bit mask >= 100 layer levels)
 *            + 100 x 100 R32UI counts (one 2D MRT pass)
 * Scan:      prefix within each row + row sums, then row offsets (1 x 101)
 * Records:   128 x 64 RG32UI = 8,192 Mixel slots per layer
 *
 * How to change the spec
 * ----------------------
 * Change a number here only. `terrain-chunk.js`, `terrain-chunk-gpu.js`,
 * `terrain-streamer.js` and `terrain-view.js` read these constants and the
 * shaders inject them as GLSL literals.
 */

/** Plancks per metre. One Planck edge is 10 cm. */
export const PER_METER = 10;
/** Cells per edge in one fixed octree root (8 cells, 3 binary splits). */
export const ROOT = 8;
/** Number of equal binary octree splits from root to one Planck leaf. */
export const DEPTH = 3;
/** Streamed terrain chunk edge in Plancks: 100 PL = 10 m. */
export const CHUNK = 100;
/** Octree roots along X and Z in the periodic world. */
export const SIDE = 1250;
/** World period in Plancks along X and Z (1000 m). */
export const PERIOD = SIDE * ROOT;
/** Streamed terrain chunks along X and Z in the periodic world. */
export const CHUNK_SIDE = PERIOD / CHUNK;
/** Vertical half-extent in Plancks (60 m): Y is in [-LIMIT, LIMIT). */
export const LIMIT = 600;
/** Tile width used by the legacy streamer: two X-adjacent octree roots. */
export const WIDTH = 2 * ROOT;

/** Planck edge in metres (0.10 m). The atomic length of the world. */
export const PLANCK_EDGE = 1 / PER_METER;
/** Planck edge in centimetres (10 cm). */
export const PLANCK_CENTIMETRES = 100 / PER_METER;

/** Columns along one chunk edge (100 Plancks = 10 m). */
export const CHUNK_COLUMNS = CHUNK;
/** Chunk edge in Plancks (100 PL). */
export const CHUNK_PLANCKS = CHUNK;
/** Chunk edge in metres (10 m). */
export const CHUNK_METRES = CHUNK / PER_METER;
/** Column count in one chunk: 100 x 100 10 cm columns = 10,000. */
export const CHUNK_COLUMN_COUNT = CHUNK_COLUMNS * CHUNK_COLUMNS;

/** First vertical chunk layer (cy = -6, y = -LIMIT = -600 PL). */
export const FIRST_LAYER = -Math.floor(LIMIT / CHUNK_PLANCKS);
/** Last vertical chunk layer (cy = 5, y = LIMIT - CHUNK = 500 PL). */
export const LAST_LAYER = Math.floor(LIMIT / CHUNK_PLANCKS) - 1;
/** Vertical layers in one chunk column: 12 layers of 100 Plancks = 120 m. */
export const CHUNK_LAYER_COUNT = LAST_LAYER - FIRST_LAYER + 1;
/** Y address of the first chunk layer (chunk record `base`): -LIMIT. */
export const FIRST_LAYER_PLANCK = FIRST_LAYER * CHUNK_PLANCKS;

/** Inner edge of the mist band in metres: no mist inside CLEAR_RADIUS. */
export const CLEAR_RADIUS = 5;
/** Outer full-mist circle in metres: the far heightfield takes over beyond it. */
export const LOAD_RADIUS = 10;
/** Extra loaded reach past the load circle in metres (keeps the drifting mist over built terrain). */
export const LOAD_MARGIN = 0.75;
/** Prefetch circle in metres: one chunk width past the load circle. */
export const PREFETCH_RADIUS = LOAD_RADIUS + CHUNK_METRES;
/** Load circle reach in Plancks: a chunk touching this circle is loaded. */
export const LOAD_REACH_PLANCKS = (LOAD_RADIUS + LOAD_MARGIN) * PER_METER;
/** Prefetch ring reach in Plancks: chunks up to this circle are prefetched. */
export const PREFETCH_REACH_PLANCKS = (PREFETCH_RADIUS + LOAD_MARGIN) * PER_METER;
/** Prefetch sorts the ring around a point this many metres ahead in the walk direction. */
export const PREFETCH_AHEAD_METRES = 2;
/** Prefetch bias in Plancks (2 m = 20 PL). */
export const PREFETCH_AHEAD_PLANCKS = PREFETCH_AHEAD_METRES * PER_METER;
/** Built terrain chunks kept for reuse after they leave the load circle; the oldest cached chunk is dropped first. */
export const CHUNK_CACHE_SIZE = 64;

/** Largest radial shift the drifting mist noise adds to the blend radius, in metres. */
export const MIST_NOISE_REACH = 0.7;
/** Blend start radius in metres: CLEAR_RADIUS + MIST_NOISE_REACH. */
export const MIST_INNER = CLEAR_RADIUS + MIST_NOISE_REACH;
/** Blend end radius in metres: LOAD_RADIUS - MIST_NOISE_REACH. */
export const MIST_OUTER = LOAD_RADIUS - MIST_NOISE_REACH;
/** Full peak-to-peak wisp offset in metres: the value passed to `smoother` is radius + wisp * this. */
export const MIST_WISP_AMPLITUDE = 2 * MIST_NOISE_REACH;
/** Mist amount (0..1) where the screen-space dissolve into the far patches starts. */
export const MIST_DISSOLVE_START = 0.78;

/**
 * Terrain height field terms in metres, shared by the CPU `ElevationField`
 * and the GPU height pass so both evaluate the exact same function.
 *
 *   h = base + sum(wave.amplitude * wave.fn(a * aScale + b * bScale))
 *            + sum(octave.amplitude * noise(x, z, octave.cells))
 *
 * with a = x * 2 * PI / period and b = z * 2 * PI / period. The result is
 * rounded to the nearest Planck: `Math.round(h * PER_METER)`.
 */
export const HEIGHT_FIELD = Object.freeze({
  base: 3,
  waves: Object.freeze([
    Object.freeze({fn: 'cos', amplitude: 6, aScale: 2, bScale: 1}),
    Object.freeze({fn: 'sin', amplitude: 4, aScale: -1, bScale: 3})
  ]),
  octaves: Object.freeze([
    Object.freeze({cells: 5, amplitude: 7}),
    Object.freeze({cells: 11, amplitude: 2.7}),
    Object.freeze({cells: 23, amplitude: 0.9}),
    Object.freeze({cells: 59, amplitude: 0.21}),
    Object.freeze({cells: 131, amplitude: 0.065})
  ])
});

/** Bias added to heights so the unsigned integer GPU textures hold negative heights. */
export const HEIGHT_BIAS = 4096;
/** 32-bit words in one column anchor mask: 4 x 32 = 128 bits >= 100 layer levels. */
export const ANCHOR_WORDS = 4;
/** Flat Mixel slot texture width (slots per row). */
export const SLOT_TEXTURE_WIDTH = 128;
/** Flat Mixel slot texture height (rows): 128 x 64 = 8,192 slots per layer. */
export const SLOT_TEXTURE_HEIGHT = 64;
/** Mixel slots available for one surface layer before the chunk falls back to the CPU. */
export const SLOT_CAPACITY = SLOT_TEXTURE_WIDTH * SLOT_TEXTURE_HEIGHT;

/** Width of one grass tint cell in Plancks: one Planck per cell (10 cm). */
export const GRASS_TINT_PLANCKS = 1;
/** Grass tint cells per metre: PER_METER / GRASS_TINT_PLANCKS (10 cells per metre). */
export const GRASS_TINT_FREQUENCY = PER_METER / GRASS_TINT_PLANCKS;

/** Frozen view of the terrain constants, for docs and invariant tests. */
export const TerrainSpec = Object.freeze({
  PLANCK_EDGE, PLANCK_CENTIMETRES,
  CHUNK_COLUMNS, CHUNK_PLANCKS, CHUNK_METRES, CHUNK_COLUMN_COUNT,
  FIRST_LAYER, LAST_LAYER, CHUNK_LAYER_COUNT, FIRST_LAYER_PLANCK,
  CLEAR_RADIUS, LOAD_RADIUS, LOAD_MARGIN, PREFETCH_RADIUS,
  LOAD_REACH_PLANCKS, PREFETCH_REACH_PLANCKS, PREFETCH_AHEAD_METRES, PREFETCH_AHEAD_PLANCKS, CHUNK_CACHE_SIZE,
  MIST_NOISE_REACH, MIST_INNER, MIST_OUTER, MIST_WISP_AMPLITUDE, MIST_DISSOLVE_START,
  HEIGHT_FIELD, HEIGHT_BIAS, ANCHOR_WORDS, SLOT_TEXTURE_WIDTH, SLOT_TEXTURE_HEIGHT, SLOT_CAPACITY,
  GRASS_TINT_PLANCKS, GRASS_TINT_FREQUENCY
});
