/**
 * BoxelSpec — stage 0 of the boxel data pipeline: the one place for the
 * numbers of the cubic-pixel world. Constants and pure color helpers only.
 *
 * The shipped world is built as a one-way data pipeline; each stage imports
 * only the stages before it:
 *
 *   stage 0  boxel-spec.js      these constants, material ids and colors
 *   stage 1  terrain-curve.js   seed -> curve record (height, tone, GLSL)
 *   stage 2  terrain-field.js   curve -> field record (height, surface, color)
 *   stage 3  boxel-tile.js      field -> tile record (heights, surface, Mixels)
 *   stage 4  boxel-streamer.js  tiles + focus -> streamer state record + events
 *   consumers (OOP classes)     BoxelWorld, BoxelPlayer, BoxelRenderer,
 *                               Controls, BoxelSandbox
 *
 * docs/BOXEL.md is the full architecture spec.
 *
 * A Planck is the atomic volumetric spatial unit: the smallest cell of the
 * world, one 1 cm cube. A solid boxel fills a Planck and has a `color`
 * property: an sRGB hex colour `0xRRGGBB`. A Mixel is a greedy box of solid
 * boxels that share one color. Empty space has no boxel and no color: color 0
 * means air.
 *
 * The world is a landscape of hills, ridges and peaks above and below sea
 * level: the sea surface is elevation 0 m, the land rises to about +100 m far
 * inland and the sea floor drops to about -100 m far from shore. Boxel row 0
 * is the world floor at `WORLD_FLOOR_METRES` (-100 m), so elevation 0 m is
 * boxel row 10000 at 1 cm. Water fills every column below sea level down to the
 * terrain. One color rule picks the material of the top boxel of a column
 * from its biome cell: the world is cut into jittered cells of about 1 km² and
 * each cell picks one biome slot from `BIOME_SLOTS` (grass in three tones,
 * gravel, mud, moss, sand, snow or rock), so each biome fills its own region.
 * Grass biomes show small dry and lush grass tone patches. A swamp basin at
 * about sea level is almost black brown swamp mud and dark green swamp moss,
 * with about half of its floor shallow water and half land within a few boxels
 * of the water surface.
 * Particle weather follows the terrain: rain over swamp mud and moss, snow
 * over snow ground. Under the top boxel come `SOIL_DEPTH` soil boxels and then stone; under a
 * rock top come `ROCK_DEPTH` rock boxels and then stone.
 *
 * Level k of detail has a cell edge of `PLANCK_METRES * 2^k` metres (1 cm,
 * 2 cm, 4 cm, 8 cm). Each level covers one fixed band of `LOD_LEVEL_METRES`
 * metres: with `LOD_LEVELS` 4 and `LOD_LEVEL_METRES` 15, level 0 is 0..15 m,
 * level 1 is 15..30 m, level 2 is 30..45 m and level 3 is 45..60 m. The view is
 * `LOD_LEVELS * LOD_LEVEL_METRES` metres. From `BLUR_METRES` a distance blur
 * fades the per-boxel grain out in the one terrain pass; at `VIEW_METRES` the
 * blur is complete. Aerial haze is a normalized lerp from `HAZE_START_METRES`
 * to `HAZE_METRES`, which ends before the view edge. There is no separate
 * screen-space filter pass. Blur and haze distances, the height map side and
 * the sea build radius all follow `VIEW_METRES`, so changing `LOD_LEVELS` or
 * `LOD_LEVEL_METRES` keeps the horizon and the sea in step.
 * The renderer bakes the curve into a camera height map (`HEIGHT_MAP_*`): an
 * RGBA8 texture of 16-bit packed heights that every WebGL2 device can render
 * and fetch. Ray steps, boxel columns and gradients sample it instead of
 * evaluating the noise per step; the analytic curve GLSL stays as the
 * outside-map and failed-bake fallback.
 */

/** Edge of one Planck (one atomic volume) in metres: 1 cm (100 to a metre). */
export const PLANCK_METRES = 0.01;
/** Fixed simulation step in seconds shared by sand, water and player advance. */
export const SIM_FIXED_STEP = 1 / 60;
/** Largest step in seconds one frame may advance, so a pause or slow frame cannot cause a huge simulation catch-up. */
export const FRAME_MAX_DT = 0.1;
/** Number of levels of detail: level 0 is 1x1x1 Plancks, level k is 2^k wide. */
export const LOD_LEVELS = 4;
/** Distance in metres each level of detail covers: level 0 is 0..15 m, level 1 is 15..30 m, and so on. */
export const LOD_LEVEL_METRES = 15;
/** Far distance of the raymarch in metres: one `LOD_LEVEL_METRES` band per level (4 x 15 m = 60 m). */
export const VIEW_METRES = LOD_LEVELS * LOD_LEVEL_METRES;
/** Fraction of the view where the distance blur starts: 22 m at the default 60 m view. */
export const BLUR_START_FRACTION = 11 / 30;
/** Distance in metres where the distance blur starts: BLUR_START_FRACTION * VIEW_METRES (follows the view, 22 m at 60 m). */
export const BLUR_METRES = VIEW_METRES * BLUR_START_FRACTION;
/** Fraction of the view where the aerial haze starts: 40 m at the default 60 m view. */
export const HAZE_START_FRACTION = 2 / 3;
/** Distance in metres where the aerial haze starts: HAZE_START_FRACTION * VIEW_METRES (follows the view, 40 m at 60 m). */
export const HAZE_START_METRES = VIEW_METRES * HAZE_START_FRACTION;
/** Distance in metres before the view edge where the aerial haze is complete (2 m). */
export const HAZE_END_GAP_METRES = 2;
/** Distance in metres where the aerial haze is complete: HAZE_END_GAP_METRES before the view edge (follows the view, 58 m at 60 m). */
export const HAZE_METRES = VIEW_METRES - HAZE_END_GAP_METRES;
/** Real minutes one full game day/night cycle lasts: one real clock hour is one game day. */
export const DAY_CYCLE_MINUTES = 60;
/** Game hours in one day: midnight is 00:00 and noon is 12:00. */
export const GAME_HOURS_PER_DAY = 24;
/** Real minutes one game hour lasts: DAY_CYCLE_MINUTES / GAME_HOURS_PER_DAY (2.5). */
export const GAME_HOUR_MINUTES = DAY_CYCLE_MINUTES / GAME_HOURS_PER_DAY;
/** Tilt of the sun and moon orbit in radians: the noon sun sits this far from straight overhead. */
export const SUN_ORBIT_TILT = 0.4;
/** Angular radius of the sun disc in radians. */
export const SUN_DISC_RADIANS = 0.035;
/** Angular radius of the moon disc in radians. */
export const MOON_DISC_RADIANS = 0.028;
/** Sun and moon disc edge: the soft core is DISC_CORE_FACTOR times the disc angular radius. */
export const DISC_CORE_FACTOR = 0.75;
/** Day amount in [0, 1] from the sun height: smoothstep(DAY_SUN_MIN, DAY_SUN_FULL, sun.y). */
export const DAY_SUN_MIN = -0.08;
export const DAY_SUN_FULL = 0.18;
/** Aerial haze colour by day and by night. */
export const HAZE_COLOR = [0.77, 0.89, 0.93];
export const HAZE_NIGHT_COLOR = [0.05, 0.08, 0.16];
/** Sky horizon and zenith colours by night and by day. */
export const SKY_HORIZON_NIGHT = [0.07, 0.10, 0.20];
export const SKY_HORIZON_DAY = [0.88, 0.94, 0.97];
export const SKY_ZENITH_NIGHT = [0.012, 0.022, 0.065];
export const SKY_ZENITH_DAY = [0.24, 0.47, 0.80];
/** Sky blends: horizon smoothstep(0, SKY_HORIZON_BLEND, dir.y); zenith smoothstep(SKY_ZENITH_BLEND_MIN, SKY_ZENITH_BLEND_MAX, dir.y). */
export const SKY_HORIZON_BLEND = 0.16;
export const SKY_ZENITH_BLEND_MIN = 0.05;
export const SKY_ZENITH_BLEND_MAX = 0.65;
/** Warm glow on the sun side of the horizon at dawn and dusk. */
export const SUNSET_GLOW_COLOR = [1.0, 0.48, 0.20];
export const SUNSET_GLOW_SUN_HEIGHT = 0.30;
export const SUNSET_GLOW_BAND = 0.30;
export const SUNSET_GLOW_STRENGTH = 0.55;
export const SUNSET_GLOW_SIDE_MIN = 0.25;
export const SUNSET_GLOW_SIDE_MAX = 0.75;
/** Sun disc colour; moon disc colour, glow exponent and glow strengths. */
export const SUN_COLOR = [1.0, 0.93, 0.72];
export const MOON_COLOR = [0.45, 0.55, 0.85];
export const MOON_DISC_STRENGTH = 0.85;
export const MOON_GLOW_POWER = 300.0;
export const MOON_GLOW_STRENGTH = 0.35;
/** Sun and moon discs fade in just above the horizon: smoothstep(DISC_HORIZON_MIN, DISC_HORIZON_MAX, dir.y). */
export const DISC_HORIZON_MIN = -0.03;
export const DISC_HORIZON_MAX = 0.03;
/** Hill light: base shade and lit term for night and for day. */
export const HILL_LIGHT_NIGHT_BASE = 0.32;
export const HILL_LIGHT_NIGHT_SUN = 0.20;
export const HILL_LIGHT_DAY_BASE = 0.58;
export const HILL_LIGHT_DAY_SUN = 0.5;
/** Sea colour and light: shallow teal, depth that reaches the deep water colour, and night/day light terms. */
export const SEA_SHALLOW_COLOR = [0.33, 0.70, 0.70];
export const SEA_DEPTH_METRES = 14.0;
export const SEA_LIGHT_NIGHT_BASE = 0.46;
export const SEA_LIGHT_DAY_BASE = 0.70;
export const SEA_LIGHT_NIGHT_DIR = 0.14;
export const SEA_LIGHT_DAY_DIR = 0.38;
/** Sand box light by night and by day. */
export const SAND_LIGHT_NIGHT_BASE = 0.36;
export const SAND_LIGHT_DAY_BASE = 0.64;
export const SAND_LIGHT_NIGHT_DIR = 0.20;
export const SAND_LIGHT_DAY_DIR = 0.44;
/** Dynamic water box light by night and by day. */
export const WATER_BOX_LIGHT_NIGHT_BASE = 0.38;
export const WATER_BOX_LIGHT_DAY_BASE = 0.66;
export const WATER_BOX_LIGHT_NIGHT_DIR = 0.18;
export const WATER_BOX_LIGHT_DAY_DIR = 0.42;
/** Underwater colour filter: it multiplies the final colour. */
export const UNDERWATER_TINT = [0.30, 0.62, 0.78];
/** Weather particles: seconds to blend between terrain areas, and metres from the player for the four extra terrain samples. */
export const WEATHER_BLEND_SECONDS = 1.5;
export const WEATHER_SAMPLE_METRES = 2.0;
/** Light on weather particles by night and by day. */
export const WEATHER_LIGHT_NIGHT = 0.42;
export const WEATHER_LIGHT_DAY = 0.95;
/** Rain: layer distance (m), cell width (m), streak height (m), fall speed (m/s), wind drift (m/s), width and end fade in cells, opacity, colour. */
export const RAIN_LAYER_METRES = 6.0;
export const RAIN_CELL_METRES = 0.5;
export const RAIN_STREAK_METRES = 0.9;
export const RAIN_FALL_METRES_PER_SECOND = 13.0;
export const RAIN_WIND_METRES_PER_SECOND = [1.6, 0.5];
export const RAIN_WIDTH = 0.045;
export const RAIN_TIP = 0.25;
export const RAIN_OPACITY = 0.6;
export const WEATHER_RAIN_COLOR = [0.70, 0.80, 0.92];
/** Snow: layer distance (m), cell width (m), fall distance before a flake recycles (m), fall speed (m/s), drift (m) and wobble speed (rad/s), radius in cells, opacity, colour. A flake lives `SNOW_FALL_SPAN_METRES / SNOW_FALL_METRES_PER_SECOND` seconds (2.5 s), long enough to fall far. */
export const SNOW_LAYER_METRES = 5.5;
export const SNOW_CELL_METRES = 0.6;
export const SNOW_FALL_SPAN_METRES = 3.0;
export const SNOW_FALL_METRES_PER_SECOND = 1.2;
export const SNOW_DRIFT_METRES = 0.22;
export const SNOW_DRIFT_SPEED = 1.4;
export const SNOW_RADIUS = 0.055;
export const SNOW_OPACITY = 0.85;
export const WEATHER_SNOW_COLOR = [0.95, 0.97, 1.0];
/** Per-boxel grain brightness swing: 1.0 + (hash - 0.5) * GRAIN_BRIGHTNESS. */
export const GRAIN_BRIGHTNESS = 0.16;
/** Rock and stone blotch tone: base luminance, swing, noise frequency and offset. */
export const ROCK_BLOTCH_BASE = 0.86;
export const ROCK_BLOTCH_SWING = 0.24;
export const ROCK_BLOTCH_FREQUENCY = 5.0;
export const ROCK_BLOTCH_SHIFT_X = 12.0;
export const ROCK_BLOTCH_SHIFT_Z = -7.0;
/** Ray march limits: march steps, boxel probe steps, probe clearance in level cells and the smallest step in level cells. */
export const MARCH_STEPS = 192;
export const PROBE_STEPS = 2048;
export const PROBE_CLEARANCE_CELLS = 3.0;
export const PROBE_STEP_CELLS = 0.5;
/** Camera field of view in degrees, measured on the short side of the frame. */
export const CAMERA_FOV_DEGREES = 68;
/** Display aspect ratio as long side : short side (2:1). The frame turns with
 * the screen orientation: 2:1 wide in landscape and 1:2 tall in portrait. The
 * canvas keeps this shape and is fitted in the window with bars if it differs. */
export const DISPLAY_ASPECT = 2;
/** Direct display controls: screen buffer long side in pixels (the canvas) and
 * sampling buffer long side in pixels (the ray march). The short side is long /
 * DISPLAY_ASPECT; width and height swap with the screen orientation. The HUD
 * buttons cycle these presets; there is no automatic quality adaptation. */
export const SCREEN_SIZES = Object.freeze([640, 960, 1280, 1920]);
export const SAMPLING_SIZES = Object.freeze([320, 480, 640, 960]);
export const SCREEN_SIZE_DEFAULT = 2;
export const SAMPLING_SIZE_DEFAULT = 2;
/** Height map bake self-check: largest allowed difference in metres between a baked texel and the CPU curve. */
export const HEIGHT_MAP_CHECK_TOLERANCE_METRES = 0.25;
/** Sandbox HUD and message timings in ms: HUD refresh interval, default message time and hint time. */
export const HUD_UPDATE_MS = 400;
export const MESSAGE_MS = 2400;
export const HINT_MS = 5200;
/** Player move guard: a frame delta above MOVE_GUARD_METRES + MOVE_GUARD_SPEED * dt is ignored. */
export const MOVE_GUARD_METRES = 2;
export const MOVE_GUARD_SPEED = 20;
/** Baked camera height map: a square RGBA8 texture of 16-bit packed curve heights around the camera. */
export const HEIGHT_MAP_TEXELS = 1024;
/** Camera travel that moves the baked height map to a new grid centre; the map covers VIEW_METRES + half this step + one SLOPE_SAMPLE_METRES + one view margin. */
export const HEIGHT_MAP_REBAKE_METRES = 32;
/** Margin in metres on each side of the height map beyond the view and half a re-bake step (8 m). */
export const HEIGHT_MAP_VIEW_MARGIN_METRES = 8;
/** Side of the square height map in metres: twice the view plus one re-bake step and one margin per side (follows the view, 168 m at 60 m). */
export const HEIGHT_MAP_METRES = 2 * (VIEW_METRES + HEIGHT_MAP_REBAKE_METRES / 2 + HEIGHT_MAP_VIEW_MARGIN_METRES);
/** Edge of one height map texel in metres: HEIGHT_MAP_METRES / HEIGHT_MAP_TEXELS (follows the view, 0.164 m at 60 m). */
export const HEIGHT_MAP_TEXEL_METRES = HEIGHT_MAP_METRES / HEIGHT_MAP_TEXELS;

/** Terrain materials: the rule that picks the material of a solid boxel. */
export const AIR = 0;
export const SOIL = 1;
export const GRASS = 2;
export const STONE = 3;
export const ROCK = 4;
export const SAND = 5;
export const SNOW = 6;
export const GRASS_DRY = 7;
export const GRASS_LUSH = 8;
export const GRAVEL = 9;
export const MUD = 10;
export const MOSS = 11;
export const SWAMP_MUD = 12;
export const SWAMP_MOSS = 13;
/**
 * Biome slots: one terrain material per slot. The world is cut into jittered
 * cells of about 1 km² and each cell picks one slot from the seed hash, so
 * each biome fills its own region. Grass slots repeat so the grass family is
 * more common than each barren, wet or cold biome.
 */
export const BIOME_SLOTS = Object.freeze([
  GRASS, GRASS, GRASS, GRASS_LUSH, GRASS_LUSH, GRASS_DRY, GRASS_DRY, GRAVEL, MUD, MOSS, SAND, SNOW, ROCK
]);

/** sRGB hex colors of solid terrain boxels (`0xRRGGBB`). */
export const GRASS_COLOR = 0x307829;
export const GRASS_DRY_COLOR = 0x5f8a36;
export const GRASS_LUSH_COLOR = 0x1f5a23;
export const SOIL_COLOR = 0x634024;
export const STONE_COLOR = 0x707378;
export const ROCK_COLOR = 0x716b61;
export const SAND_COLOR = 0xd8c48f;
export const SNOW_COLOR = 0xe8eef4;
export const GRAVEL_COLOR = 0x8a8375;
export const MUD_COLOR = 0x5a4733;
export const MOSS_COLOR = 0x4f6b3a;
/** Swamp mud: almost black brown; swamp moss: dark green. */
export const SWAMP_MUD_COLOR = 0x261d16;
export const SWAMP_MOSS_COLOR = 0x1b3a1e;
/** Sand boxels: a loose granular third kind in the one store. */
export const SAND_FIXED_STEP = SIM_FIXED_STEP;
export const SAND_MAX_SUBSTEPS = 4;
/** Maximum fall layers one sand cell moves in a fixed step. */
export const SAND_MAX_FALL_LAYERS = 8;
/** Quiet sand substeps before the sand body sleeps. */
export const SAND_REST_STEPS = 2;
/** Sand angle of repose: 1 horizontal boxel per 1 vertical boxel (45 degrees). */
export const SAND_REPOSE_RUN = 1;
export const SAND_TIME_EPS = 1e-9;
/** Color of the boxel placed by a place edit: a warm sandstone, so placed
 * cubes stand apart from the green ground and the grey stone. */
export const PLACE_COLOR = 0xc98a4b;
/** Highest boxel color value (white). Color 0 means air. */
export const MAX_COLOR = 0xffffff;
/** Soil and rock band depths in metres, converted once to boxels with PLANCK_METRES. */
export const SOIL_DEPTH_METRES = 0.10;
export const SOIL_DEPTH = Math.max(1, Math.round(SOIL_DEPTH_METRES / PLANCK_METRES));
export const ROCK_DEPTH_METRES = 0.20;
export const ROCK_DEPTH = Math.max(1, Math.round(ROCK_DEPTH_METRES / PLANCK_METRES));

/** Surface material thresholds of the terrain color rule. */
/** Step in metres of the forward difference that measures the terrain slope (hill light and gradient queries). */
export const SLOPE_SAMPLE_METRES = 0.35;
/**
 * Grass-tone patches inside grass biomes: tone above this value is a dry grass
 * patch and tone below TONE_PATCH_LUSH is a lush grass patch, so each grass
 * biome stays mostly its own tone with small patches of the other tones.
 */
export const TONE_PATCH_DRY = 0.45;
export const TONE_PATCH_LUSH = -0.50;

/**
 * Swamp basin: a flat floor about sea level at (SWAMP_X, SWAMP_Z), so about
 * half of the floor is shallow water a few boxels deep and half is land.
 */
export const SWAMP_X = -60;
export const SWAMP_Z = 30;
/** Radius in metres of the flat swamp floor. */
export const SWAMP_RADIUS_METRES = 20;
/** Width in metres of the blend ring from the flat swamp floor up to the hills. */
export const SWAMP_EDGE_METRES = 10;
/** Swamp floor height bias in metres around sea level (tuned so half the floor is land at boxel resolution). */
export const SWAMP_LEVEL_METRES = -0.03;
/** Swamp floor relief in metres above and below the bias (about four boxels each way). */
export const SWAMP_RELIEF_METRES = 0.34;
/** Swamp floor bump noise frequency (cycles per metre, about 4.5 m bumps) and offsets. */
export const SWAMP_NOISE_FREQUENCY = 0.22;
export const SWAMP_NOISE_OFFSET_X = 7.3;
export const SWAMP_NOISE_OFFSET_Z = -3.9;
/** Height in metres at or below which swamp ground is flooded mud; higher swamp ground is moss. */
export const SWAMP_MUD_HEIGHT = 0.10;

/** Maximum number of greedy-merged edit boxes the renderer holds. */
export const EDIT_BOX_CAPACITY = 2048;
/** Maximum block edge in boxels for the dig and place size slider (32^3 = 32768 boxels). */
export const BRUSH_MAX = 32;

/** Water box color: the legacy water material color. */
export const WATER_COLOR = 0x2a8fb0;
/** Coarse water hash cell edge in metres, converted once to boxels with PLANCK_METRES. */
export const WATER_CELL_METRES = 5.0;
export const WATER_CELL_BOXELS = Math.max(1, Math.round(WATER_CELL_METRES / PLANCK_METRES));
/** Maximum water boxes in one render snapshot (fragment uniform budget). */
export const WATER_RENDER_BOXES = 64;
/** Fixed water simulation step in seconds and the step cap per call (W2). */
export const WATER_FIXED_STEP = SIM_FIXED_STEP;
export const WATER_MAX_SUBSTEPS = 4;
/** Maximum fall layers one column moves in one fixed step. */
export const WATER_MAX_FALL_LAYERS = 8;
/** Minimum surface head in Plancks that drives a sideways water transfer. */
export const WATER_MIN_HEAD = 2;
/** Water density in kg/m^3 (W3 pressure and momentum). */
export const WATER_DENSITY = 1000;
/** Height in metres of one pressure layer, converted once to boxels with PLANCK_METRES. */
export const WATER_PRESSURE_LAYER_METRES = 1.0;
export const WATER_PRESSURE_LAYER_BOXELS = Math.max(1, Math.round(WATER_PRESSURE_LAYER_METRES / PLANCK_METRES));
/** Maximum residual flux carried between substeps (Plancks). */
export const WATER_MAX_RESIDUAL = 4;
/** Maximum column height tracked by one water occupancy mask. */
export const WATER_COLUMN_MASK_LAYERS = 52;
/** Powers of two cached for column-mask tests (mask layers plus two guard bits). */
export const WATER_POW2_COUNT = WATER_COLUMN_MASK_LAYERS + 2;
/** Maximum layers scanned above a box to find the free surface. */
export const WATER_FREE_SURFACE_SCAN_LAYERS = 64;
/** Minimum and maximum rows above a pool top for a splash cell. */
export const WATER_SPLASH_MIN_ROWS = 2;
export const WATER_SPLASH_MAX_ROWS = 8;
/** Numerical epsilons for fixed-step remainder, residual and tie tests. */
export const WATER_TIME_EPS = 1e-9;
export const WATER_RESIDUAL_EPS = 1e-9;
export const WATER_SUB_PLANCK_NUDGE = 1e-9;
export const WATER_COMPACT_EPS = 1e-9;
export const WATER_COMPACT_TIE_EPS = 1e-12;
export const WATER_COHESION_TIE_EPS = 1e-12;
/** Sparse pressure solver: iteration cap and relative residual tolerance. */
export const WATER_PRESSURE_MAX_ITERATIONS = 200;
export const WATER_PRESSURE_TOLERANCE = 1e-7;
/** Speeds below this (m/s) count as rest; quiet substeps before a region sleeps. */
export const WATER_REST_SPEED = 1e-3;
export const WATER_SLEEP_STEPS = 2;
/** Fraction of relative normal speed exchanged across a water-water contact per step. */
export const WATER_VISCOSITY = 0.2;
/** Wall shear drag on water that touches solid faces, in kg/(m^2 s). */
export const WATER_WALL_FRICTION = 20;
/** W4: largest detached water body (Plancks) that moves ballistically as one drop. */
export const WATER_DROP_MAX_UNITS = 64;
/** W4: detached drops slower than this (m/s) relax toward a compact shape. */
export const WATER_DROP_COHESION_SPEED = 0.15;
/** W4: connected water slower than this (m/s) relaxes its local surface energy. */
export const WATER_COHESION_SPEED = 0.15;
/** W4: smallest drop of the 13-direction surface energy for one exchange. */
export const WATER_COHESION_GAIN = 0.5;
/** W4: largest connected body (Plancks) the local surface-energy pass scans. */
export const WATER_COHESION_MAX_UNITS = 4096;
/** W4: maximum cohesion exchanges per pass, candidate removals and search radius. */
export const WATER_COHESION_MAX_MOVES = 4;
export const WATER_COHESION_REMOVE_LIMIT = 8;
export const WATER_COHESION_RADIUS = 2;
/** W4: normal impact speed (m/s) at which a drop impact throws detached splash boxes. */
export const WATER_SPLASH_SPEED = 1.0;
/** W4: fraction of the impact speed returned to splash water as upward speed. */
export const WATER_SPLASH_RESTITUTION = 0.5;
/** W4: most surface cells one strong impact throws as detached splash boxes. */
export const WATER_SPLASH_CELLS = 2;

/** Anchored sea boxes: coarse cell edge in metres (48 m), converted once to boxels with the
 * boxel edge; build radius (the view edge minus SEA_BUILD_INSET_METRES, so the sea always
 * reaches past the view; rebuild adds 12 m) and the camera travel that triggers a rebuild;
 * boxes cover cells within build + rebuild. */
export const SEA_CELL_METRES = 48;
export const SEA_CELL_BOXELS = Math.max(1, Math.round(SEA_CELL_METRES / PLANCK_METRES));
/** Inset of the sea build radius from the view edge in metres (5 m, so sea boxes reach past the view). */
export const SEA_BUILD_INSET_METRES = 5;
/** Sea build radius in metres: VIEW_METRES - SEA_BUILD_INSET_METRES (follows the view, 55 m at 60 m). */
export const SEA_BUILD_METRES = VIEW_METRES - SEA_BUILD_INSET_METRES;
export const SEA_REBUILD_METRES = 12;

/** Dynamic ocean surface patch: coarse grid cell edge in metres (0.24 m; 24 boxels
 * at 1 cm) and the top sea depth in metres (0.04 m; 4 layers), converted once to
 * boxels with the boxel edge, that are simulated while the player is in the water.
 * The patch stays active while the feet are below sea level or at most
 * `SEA_PATCH_ABOVE_METRES` above it and the body reaches into the patch. */
export const SEA_PATCH_METRES = 0.24;
export const SEA_PATCH_BOXELS = Math.max(1, Math.round(SEA_PATCH_METRES / PLANCK_METRES));
export const SEA_PATCH_DEPTH_METRES = 0.04;
export const SEA_PATCH_LAYERS = Math.max(1, Math.round(SEA_PATCH_DEPTH_METRES / PLANCK_METRES));
export const SEA_PATCH_ABOVE_METRES = 0.5;
/** Player wake on the ocean patch: smallest body speed (m/s) that pushes water,
 * speed (m/s) that lifts detached droplets, surface cells pushed per wake call,
 * detached drops thrown on a fast water entry or exit, and their largest upward
 * speed (m/s). */
export const WAKE_MIN_SPEED = 0.25;
export const WAKE_SPRAY_SPEED = 2.5;
export const WAKE_PUSH_CELLS = 6;
export const WAKE_SPLASH_CELLS = 10;
export const WAKE_SPLASH_UP = 2.4;
/** Wake and splash shape and velocity coefficients. */
export const WAKE_SPLASH_BASE_UP = 0.7;
export const WAKE_SPLASH_UP_PER_SPEED = 0.35;
export const WAKE_SPLASH_FLOOR = 0.55;
export const WAKE_SPLASH_SPAN = 0.45;
export const WAKE_SPLASH_SELF = 0.25;
export const WAKE_SPLASH_RADIAL = 0.7;
export const WAKE_SIDE_MAX = 1.3;
export const WAKE_PUSH_VELOCITY_FACTOR = 0.3;
export const WAKE_DROP_BASE_UP = 0.9;
export const WAKE_DROP_UP_PER_SPEED = 0.2;
export const WAKE_CREST_UP = 0.15;
export const WAKE_PUSH_ATTEMPTS = 64;
export const WAKE_DIRECTION_EPS = 1e-6;
/** Dynamic water within this horizontal distance (0.96 m; 96 boxels at 1 cm) and height
 * above sea level (1.28 m; 128 boxels), converted once to boxels with the boxel edge,
 * belongs to the ocean patch and is released when the patch is removed. */
export const SEA_PATCH_CLEAR_METRES = 0.96;
export const SEA_PATCH_CLEAR_BOXELS = Math.max(1, Math.round(SEA_PATCH_CLEAR_METRES / PLANCK_METRES));
export const SEA_PATCH_CLEAR_UP_METRES = 1.28;
export const SEA_PATCH_CLEAR_UP = Math.max(1, Math.round(SEA_PATCH_CLEAR_UP_METRES / PLANCK_METRES));
/** Quiet time in seconds after the last wake before the ocean patch is flattened. */
export const SEA_PATCH_REST_SECONDS = 0.4;
export const SEA_PATCH_REST_STEPS = Math.max(1, Math.round(SEA_PATCH_REST_SECONDS / WATER_FIXED_STEP));
/** Sea cell terrain classification: square sample count and keep height in metres. */
export const SEA_CELL_SAMPLES = 9;
export const SEA_CELL_KEEP_METRES = 0.6;

/** Sea surface elevation in metres: water fills every column below it. */
export const SEA_LEVEL_METRES = 0;
/** Elevation in metres of boxel row 0 (the base of the seeded world). */
export const WORLD_FLOOR_METRES = -100;
/** Highest elevation in metres a place edit or the flying player may reach. */
export const WORLD_TOP_METRES = 100;
/** Height map encoding: the 16-bit packed value covers the floor and top bounds plus this margin in metres. */
export const HEIGHT_MAP_MARGIN_METRES = 16;
/** Lowest height in metres the baked height map can store (world floor minus the margin). */
export const HEIGHT_MAP_LOW_METRES = WORLD_FLOOR_METRES - HEIGHT_MAP_MARGIN_METRES;
/** Highest height in metres the baked height map can store (world top plus the margin). */
export const HEIGHT_MAP_HIGH_METRES = WORLD_TOP_METRES + HEIGHT_MAP_MARGIN_METRES;
/** Metres one 16-bit height map value spans (high minus low). */
export const HEIGHT_MAP_SPAN_METRES = HEIGHT_MAP_HIGH_METRES - HEIGHT_MAP_LOW_METRES;
/** Quantized levels of the 16-bit height map value (2^16). */
export const HEIGHT_MAP_LEVELS = 65536;

/** Seed for the default seeded terrain curve. */
export const TERRAIN_SEED = 'QuiverGL-64';
/** Streamed boxel tile edge in metres (0.64 m; 64 boxels at 1 cm), converted once to
 * cells with PLANCK_METRES. Keeps one tile near 4096 columns, so the 8 x 8 window and
 * the 512-tile cache stay small at the 1 cm boxel edge. */
export const TILE_CELL_METRES = 0.64;
export const TILE_CELLS = Math.max(1, Math.round(TILE_CELL_METRES / PLANCK_METRES));
/** Streamed tile window edge in tiles (tile edge is TILE_CELL_METRES, so the window edge is STREAM_WINDOW * TILE_CELL_METRES metres). */
export const STREAM_WINDOW = 8;
/** Maximum streamed tiles built per update. */
export const STREAM_BUDGET = 8;
/** Maximum built tiles kept for reuse outside the window. */
export const STREAM_CACHE = 512;
/** Prefetch ring depth around the window in tiles. */
export const STREAM_PREFETCH = 4;

/** Player numbers, same as the simple sandbox. */
export const EYE = 1.65;
export const FOOT_RADIUS = 0.25;
export const HEAD = 0.15;
export const WALK_SPEED = 6;
export const FLY_SPEED = 14;
export const GRAVITY = 9.81;
export const JUMP_SPEED = 5.2;
export const STEP_UP = 0.45;
/** Player sampling, movement, look and substep numbers. */
export const PLAYER_FIXED_STEP = SIM_FIXED_STEP;
export const PLAYER_FOOT_STEP_METRES = PLANCK_METRES;
export const PLAYER_MOVE_STEP_METRES = 2 * PLANCK_METRES;
export const PLAYER_LOOK_SENSITIVITY = 0.005;
export const PLAYER_TURN_SPEED = 1.8;
export const PLAYER_TILT_SPEED = 1.5;
export const PLAYER_PITCH_LIMIT = 1.56;
export const PLAYER_FLY_RISE_SPEED = 10;
export const PLAYER_GROUND_TOLERANCE_METRES = 0.00001;
export const PLAYER_AIR_STEP_SLOP_METRES = 0.001;
/** Home position and look: a grassy rise in a lush grass biome, facing a hill. */
export const HOME_X = 4;
export const HOME_Z = -4;
export const HOME_YAW = 3.67;
export const HOME_PITCH = -0.16;

/** Boxel hash cell edge and numeric key ranges shared by the store and water solver. */
export const BOXEL_CELL_BOXELS = 8;
export const BOXEL_KEY_BIAS = 65536;
export const BOXEL_KEY_SPAN = 2 * BOXEL_KEY_BIAS;
export const WATER_COLUMN_KEY_BIAS = 16777216;
export const WATER_COLUMN_KEY_SPAN = 2 * WATER_COLUMN_KEY_BIAS;
export const SEA_CELL_KEY_BIAS = 32768;
export const SEA_CELL_KEY_SPAN = 2 * SEA_CELL_KEY_BIAS;
/** World raycast and block edit limits. */
export const WORLD_RAYCAST_MAX_METRES = 10;
export const WORLD_BLOCK_MAX_BOXELS = 256;
export const WORLD_RAY_EPS = 1e-6;

/** Color of a solid boxel of a terrain material; 0 (air) when there is none. */
export function materialColor(material) {
  if (material === GRASS) return GRASS_COLOR;
  if (material === GRASS_DRY) return GRASS_DRY_COLOR;
  if (material === GRASS_LUSH) return GRASS_LUSH_COLOR;
  if (material === SOIL) return SOIL_COLOR;
  if (material === STONE) return STONE_COLOR;
  if (material === ROCK) return ROCK_COLOR;
  if (material === SAND) return SAND_COLOR;
  if (material === SNOW) return SNOW_COLOR;
  if (material === GRAVEL) return GRAVEL_COLOR;
  if (material === MUD) return MUD_COLOR;
  if (material === MOSS) return MOSS_COLOR;
  if (material === SWAMP_MUD) return SWAMP_MUD_COLOR;
  if (material === SWAMP_MOSS) return SWAMP_MOSS_COLOR;
  return 0;
}

/** Red, green and blue channels of a `0xRRGGBB` color, each in [0, 1]. */
export function colorRgb(color) {
  return [((color >> 16) & 255) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255];
}
