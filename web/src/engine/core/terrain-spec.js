/**
 * TerrainSpec — re-exports the terrain constants of the full-resolution chunk
 * system from `constants.js`, which is the one place that defines them.
 * Builders, streamer, view and tests can keep importing from here so existing
 * imports stay valid and the numbers can never drift apart.
 *
 * World model in one paragraph
 * ----------------------------
 * A Planck (PL) is the smallest cell: a 10 cm cube (`PER_METER = 10` Plancks
 * per metre). Terrain has no level of detail. One chunk is 100 x 100 Plancks
 * of columns (10 m x 10 m, `CHUNK_PLANCKS = 100`) and is built at full 10 cm
 * resolution as vertical layers of 100 Plancks (10 m). Each layer is either
 * one full-chunk Mixel (below the lowest column) or the surface layer packed
 * into disjoint full Mixels. A chunk record holds the 10,000 column heights,
 * its layers and its flat Mixel list; the Mixels are stored in the shared
 * `World`. Because the chunk and the textures count Plancks, they scale with
 * the Planck edge: 100 Plancks is 10 m at 10 cm per Planck, and the grass
 * grain cell is one Planck (10 cm).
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
 * Change a number in `constants.js` only. `terrain-chunk.js`,
 * `terrain-chunk-gpu.js`, `terrain-streamer.js` and `terrain-view.js` read
 * these constants and the shaders inject them as GLSL literals.
 */
export {
  PLANCK_EDGE, PLANCK_CENTIMETRES,
  CHUNK_COLUMNS, CHUNK_PLANCKS, CHUNK_METRES, CHUNK_COLUMN_COUNT,
  FIRST_LAYER, LAST_LAYER, CHUNK_LAYER_COUNT, FIRST_LAYER_PLANCK,
  CLEAR_RADIUS, LOAD_RADIUS, LOAD_MARGIN, PREFETCH_RADIUS,
  LOAD_REACH_PLANCKS, PREFETCH_REACH_PLANCKS, PREFETCH_AHEAD_METRES, PREFETCH_AHEAD_PLANCKS, CHUNK_CACHE_SIZE,
  MIST_NOISE_REACH, MIST_INNER, MIST_OUTER, MIST_WISP_AMPLITUDE, MIST_DISSOLVE_START,
  HEIGHT_FIELD, HEIGHT_BIAS, ANCHOR_WORDS, SLOT_TEXTURE_WIDTH, SLOT_TEXTURE_HEIGHT, SLOT_CAPACITY,
  GRASS_TINT_PLANCKS, GRASS_TINT_FREQUENCY, TerrainSpec
} from './constants.js';
