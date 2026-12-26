/**
 * QuiverMobile v0.2.0 — constants layer (root dependency).
 *
 * This is the one place that defines the configurable numbers of the
 * volumetric path. It has no imports; domain modules import the constants of
 * their own domain (`SPATIAL`, `WORLD`, `DISPLAY`).
 *
 * Units are documented on every setting. Metric settings are converted at
 * this boundary into integer Planck units; spatial calculations use Planck
 * units only. Changing a source constant below propagates to every derived
 * quantity on the next evaluation. Spatial data built at another atomic
 * resolution must be rebuilt or explicitly converted; it is never silently
 * reinterpreted.
 *
 * Span edges must be powers of two. Volume counts that exceed JavaScript's
 * safe integer range are exported as BigInt; addresses that exceed safe
 * integer range are rejected instead of being truncated.
 */

/** Edge of one Planck (atomic unit) in metres. Unit: m. */
export const PLANCK_METRES = 0.01;
/** Edge of one Span in Plancks. Unit: Plancks. Must be a power of two. */
export const SPAN_PLANCKS = 1024;
/** Branching factor per axis of the binary octree. Unit: ratio. */
export const OCTREE_AXIS_FACTOR = 2;
/** Presented frame-rate target. Unit: frames per second. */
export const TARGET_FPS = 90;
/** Metric coordinate of the Planck world-address origin (x, y, z). Unit: m. */
export const WORLD_DATUM_METRES = Object.freeze({x: 0, y: 0, z: 0});
/** Sea surface elevation above the world datum plane. Unit: m. */
export const SEA_LEVEL_METRES = 0;
/** Lowest elevation of the reference world profile. Unit: m. */
export const WORLD_FLOOR_METRES = -100;
/** Highest elevation of the reference world profile. Unit: m. */
export const WORLD_TOP_METRES = 100;

/** Stable material identities. Air is empty space and is never an occupant. */
export const MATERIAL_AIR = 0;
export const MATERIAL_SOIL = 1;
export const MATERIAL_GRASS = 2;
export const MATERIAL_STONE = 3;
export const MATERIAL_ROCK = 4;
export const MATERIAL_SAND = 5;
export const MATERIAL_SNOW = 6;
export const MATERIAL_GRASS_DRY = 7;
export const MATERIAL_GRASS_LUSH = 8;
export const MATERIAL_GRAVEL = 9;
export const MATERIAL_MUD = 10;
export const MATERIAL_MOSS = 11;
export const MATERIAL_SWAMP_MUD = 12;
export const MATERIAL_SWAMP_MOSS = 13;
export const MATERIAL_WATER = 14;

/**
 * Material definitions: stable id, key, colour (sRGB 0xRRGGBB) and material
 * class. Physical parameters are added by the material domain that uses them.
 */
export const MATERIAL_DEFINITIONS = Object.freeze([
  Object.freeze({id: MATERIAL_AIR, key: 'air', name: 'Air', color: 0x000000, phase: 'air'}),
  Object.freeze({id: MATERIAL_SOIL, key: 'soil', name: 'Soil', color: 0x634024, phase: 'solid'}),
  Object.freeze({id: MATERIAL_GRASS, key: 'grass', name: 'Grass', color: 0x307829, phase: 'solid'}),
  Object.freeze({id: MATERIAL_STONE, key: 'stone', name: 'Stone', color: 0x707378, phase: 'solid'}),
  Object.freeze({id: MATERIAL_ROCK, key: 'rock', name: 'Rock', color: 0x716b61, phase: 'solid'}),
  Object.freeze({id: MATERIAL_SAND, key: 'sand', name: 'Sand', color: 0xd8c48f, phase: 'granular'}),
  Object.freeze({id: MATERIAL_SNOW, key: 'snow', name: 'Snow', color: 0xe8eef4, phase: 'solid'}),
  Object.freeze({id: MATERIAL_GRASS_DRY, key: 'grass_dry', name: 'Dry grass', color: 0x5f8a36, phase: 'solid'}),
  Object.freeze({id: MATERIAL_GRASS_LUSH, key: 'grass_lush', name: 'Lush grass', color: 0x1f5a23, phase: 'solid'}),
  Object.freeze({id: MATERIAL_GRAVEL, key: 'gravel', name: 'Gravel', color: 0x8a8375, phase: 'solid'}),
  Object.freeze({id: MATERIAL_MUD, key: 'mud', name: 'Mud', color: 0x5a4733, phase: 'solid'}),
  Object.freeze({id: MATERIAL_MOSS, key: 'moss', name: 'Moss', color: 0x4f6b3a, phase: 'solid'}),
  Object.freeze({id: MATERIAL_SWAMP_MUD, key: 'swamp_mud', name: 'Swamp mud', color: 0x261d16, phase: 'solid'}),
  Object.freeze({id: MATERIAL_SWAMP_MOSS, key: 'swamp_moss', name: 'Swamp moss', color: 0x1b3a1e, phase: 'solid'}),
  Object.freeze({id: MATERIAL_WATER, key: 'water', name: 'Water', color: 0x2a8fb0, phase: 'fluid'})
]);

/** Screen and sampling preset sizes: long side in pixels. Unit: pixels. */
export const DISPLAY_ASPECT = 2;
export const SCREEN_SIZES = Object.freeze([640, 960, 1280, 1920]);
export const SAMPLING_SIZES = Object.freeze([320, 480, 640, 960]);
export const SCREEN_SIZE_DEFAULT = 2;
export const SAMPLING_SIZE_DEFAULT = 2;

/** Camera field of view on the short side of the frame. Unit: degrees. */
export const CAMERA_FOV_DEGREES = 68;
/** Third-person chase camera: distance behind the player, focus height, shoulder shift, smoothing and clearance. */
export const CAMERA_DISTANCE_METRES = 4.2;
export const CAMERA_TARGET_HEIGHT_METRES = 1.35;
export const CAMERA_SHOULDER_METRES = 0.6;
export const CAMERA_FOLLOW_RATE = 10;
export const CAMERA_MIN_DISTANCE_METRES = 1.1;
export const CAMERA_COLLISION_CLEARANCE_METRES = 0.35;
export const CAMERA_COLLISION_SAMPLES = 8;
export const CAMERA_PITCH_MIN = -1.05;
export const CAMERA_PITCH_MAX = 0.55;
export const CAMERA_BODY_TURN_RATE = 9;
export const CAMERA_SNAP_METRES = 12;
/** Coarsest mixed representation must project to at most this many sampling pixels. Unit: sampling pixels. */
export const PIXEL_FOOTPRINT = 1;
/** Prototype lighting: ambient share, diffuse share and normalized sun direction. */
export const AMBIENT_LIGHT = 0.7;
export const DIFFUSE_LIGHT = 0.3;
export const SUN_DIRECTION = Object.freeze({x: 0.35, y: 0.8, z: 0.45});
/** Clear sky background colour (sRGB channels in [0, 1]). */
export const SKY_COLOR = Object.freeze([0.62, 0.74, 0.86]);
/** Reference view distance in metres (one LOD band step per 15 m in the old build). Unit: m. */
export const VIEW_METRES = 60;
/** Fraction of the view where the distance grain blur starts. Unit: ratio. */
export const BLUR_START_FRACTION = 11 / 30;
/** Distance where the world-space grain fade starts. Unit: m. */
export const BLUR_METRES = VIEW_METRES * BLUR_START_FRACTION;
/** Fraction of the view where aerial haze starts. Unit: ratio. */
export const HAZE_START_FRACTION = 2 / 3;
/** Distance where aerial haze starts. Unit: m. */
export const HAZE_START_METRES = VIEW_METRES * HAZE_START_FRACTION;
/** Distance before the view edge where aerial haze is complete. Unit: m. */
export const HAZE_END_GAP_METRES = 2;
/** Distance where aerial haze is complete. Unit: m. */
export const HAZE_METRES = VIEW_METRES - HAZE_END_GAP_METRES;
/** Real minutes one full game day/night cycle lasts. Unit: minutes. */
export const DAY_CYCLE_MINUTES = 60;
/** Game hours in one day. Unit: hours. */
export const GAME_HOURS_PER_DAY = 24;
export const GAME_HOUR_MINUTES = DAY_CYCLE_MINUTES / GAME_HOURS_PER_DAY;
/** Tilt of the sun and moon orbit in radians. Unit: rad. */
export const SUN_ORBIT_TILT = 0.4;
export const SUN_DISC_RADIANS = 0.035;
export const MOON_DISC_RADIANS = 0.028;
export const DISC_CORE_FACTOR = 0.75;
export const DAY_SUN_MIN = -0.08;
export const DAY_SUN_FULL = 0.18;
/** Aerial haze colour by day and by night (linear sRGB channels in [0, 1]). */
export const HAZE_COLOR = Object.freeze([0.77, 0.89, 0.93]);
export const HAZE_NIGHT_COLOR = Object.freeze([0.05, 0.08, 0.16]);
export const SKY_HORIZON_NIGHT = Object.freeze([0.07, 0.10, 0.20]);
export const SKY_HORIZON_DAY = Object.freeze([0.88, 0.94, 0.97]);
export const SKY_ZENITH_NIGHT = Object.freeze([0.012, 0.022, 0.065]);
export const SKY_ZENITH_DAY = Object.freeze([0.24, 0.47, 0.80]);
export const SKY_HORIZON_BLEND = 0.16;
export const SKY_ZENITH_BLEND_MIN = 0.05;
export const SKY_ZENITH_BLEND_MAX = 0.65;
export const SUNSET_GLOW_COLOR = Object.freeze([1.0, 0.48, 0.20]);
export const SUNSET_GLOW_SUN_HEIGHT = 0.30;
export const SUNSET_GLOW_BAND = 0.30;
export const SUNSET_GLOW_STRENGTH = 0.55;
export const SUNSET_GLOW_SIDE_MIN = 0.25;
export const SUNSET_GLOW_SIDE_MAX = 0.75;
export const SUN_COLOR = Object.freeze([1.0, 0.93, 0.72]);
export const MOON_COLOR = Object.freeze([0.45, 0.55, 0.85]);
export const MOON_DISC_STRENGTH = 0.85;
export const MOON_GLOW_POWER = 300.0;
export const MOON_GLOW_STRENGTH = 0.35;
export const DISC_HORIZON_MIN = -0.03;
export const DISC_HORIZON_MAX = 0.03;
/** Hill light: base shade and lit term by night and by day. */
export const HILL_LIGHT_NIGHT_BASE = 0.32;
export const HILL_LIGHT_NIGHT_SUN = 0.20;
export const HILL_LIGHT_DAY_BASE = 0.58;
export const HILL_LIGHT_DAY_SUN = 0.5;
/** Sea appearance: shallow teal, depth that reaches the deep colour, and night/day light terms. */
export const SEA_SHALLOW_COLOR = Object.freeze([0.33, 0.70, 0.70]);
export const SEA_DEPTH_METRES = 14.0;
export const SEA_LIGHT_NIGHT_BASE = 0.46;
export const SEA_LIGHT_DAY_BASE = 0.70;
export const SEA_LIGHT_NIGHT_DIR = 0.14;
export const SEA_LIGHT_DAY_DIR = 0.38;
/** Sand and loose water box light terms. */
export const SAND_LIGHT_NIGHT_BASE = 0.36;
export const SAND_LIGHT_DAY_BASE = 0.64;
export const SAND_LIGHT_NIGHT_DIR = 0.20;
export const SAND_LIGHT_DAY_DIR = 0.44;
export const WATER_BOX_LIGHT_NIGHT_BASE = 0.38;
export const WATER_BOX_LIGHT_DAY_BASE = 0.66;
export const WATER_BOX_LIGHT_NIGHT_DIR = 0.18;
export const WATER_BOX_LIGHT_DAY_DIR = 0.42;
/** Underwater filter multiplied into the final colour (linear sRGB channels). */
export const UNDERWATER_TINT = Object.freeze([0.30, 0.62, 0.78]);
/** Weather particle settings (blend, samples, light, rain and snow shapes). */
export const WEATHER_BLEND_SECONDS = 1.5;
export const WEATHER_SAMPLE_METRES = 2.0;
export const WEATHER_LIGHT_NIGHT = 0.42;
export const WEATHER_LIGHT_DAY = 0.95;
export const RAIN_LAYER_METRES = 6.0;
export const RAIN_CELL_METRES = 0.5;
export const RAIN_STREAK_METRES = 0.9;
export const RAIN_FALL_METRES_PER_SECOND = 13.0;
export const RAIN_WIND_METRES_PER_SECOND = Object.freeze([1.6, 0.5]);
export const RAIN_WIDTH = 0.045;
export const RAIN_TIP = 0.25;
export const RAIN_OPACITY = 0.6;
export const WEATHER_RAIN_COLOR = Object.freeze([0.70, 0.80, 0.92]);
export const SNOW_LAYER_METRES = 5.5;
export const SNOW_CELL_METRES = 0.6;
export const SNOW_FALL_SPAN_METRES = 3.0;
export const SNOW_FALL_METRES_PER_SECOND = 1.2;
export const SNOW_DRIFT_METRES = 0.22;
export const SNOW_DRIFT_SPEED = 1.4;
export const SNOW_RADIUS = 0.055;
export const SNOW_OPACITY = 0.85;
export const WEATHER_SNOW_COLOR = Object.freeze([0.95, 0.97, 1.0]);
/** Grass particle settings: fireflies at night and pollen by day, on the terrain side of the view. */
export const WEATHER_GRASS_MAX_RAY_Y = 0.25;
export const FIREFLY_LAYER_METRES = 4.5;
export const FIREFLY_CELL_METRES = 0.75;
export const FIREFLY_SPAN_METRES = 0.5;
export const FIREFLY_DRIFT_METRES = 0.12;
export const FIREFLY_DRIFT_SPEED = 0.7;
export const FIREFLY_RADIUS_METRES = 0.065;
export const FIREFLY_BLINK_SPEED = 1.8;
export const FIREFLY_OPACITY = 0.95;
export const WEATHER_FIREFLY_COLOR = Object.freeze([0.86, 1.0, 0.42]);
export const POLLEN_LAYER_METRES = 4.0;
export const POLLEN_CELL_METRES = 0.36;
export const POLLEN_SPAN_METRES = 0.32;
export const POLLEN_DRIFT_METRES = 0.06;
export const POLLEN_DRIFT_SPEED = 0.5;
export const POLLEN_FALL_METRES_PER_SECOND = 0.08;
export const POLLEN_RADIUS_METRES = 0.028;
export const POLLEN_OPACITY = 0.68;
export const WEATHER_POLLEN_COLOR = Object.freeze([0.97, 0.95, 0.80]);
/** World-space grain brightness swing and rock/stone blotch tone. */
export const GRAIN_BRIGHTNESS = 0.16;
export const ROCK_BLOTCH_BASE = 0.86;
export const ROCK_BLOTCH_SWING = 0.24;
export const ROCK_BLOTCH_FREQUENCY = 5.0;
export const ROCK_BLOTCH_SHIFT_X = 12.0;
export const ROCK_BLOTCH_SHIFT_Z = -7.0;
/** Software-path display presets: screen long side and sampling long side in pixels. */
export const SOFTWARE_SCREEN_SIZES = Object.freeze([480, 640, 960, 1280]);
export const SOFTWARE_SCREEN_SIZE_DEFAULT = 1;
export const SOFTWARE_SAMPLING_SIZES = Object.freeze([120, 160, 240, 320, 640]);
export const SOFTWARE_SAMPLING_SIZE_DEFAULT = 4;
/** App shell HUD timings in milliseconds (same cadence as the reference app). */
export const HUD_UPDATE_MS = 400;
export const MESSAGE_MS = 2400;
export const HINT_MS = 5200;

/** Seeded reference landscape rules copied from the established world profile. */
export const TERRAIN_SEED = 'QuiverGL-64';
export const CURVE_BASE_METRES = 7.22;
export const CURVE_OCTAVES = Object.freeze([
  Object.freeze({frequency: 0.014, amplitude: 5.6}),
  Object.freeze({frequency: 0.036, amplitude: 3.2}),
  Object.freeze({frequency: 0.095, amplitude: 1.6}),
  Object.freeze({frequency: 0.26, amplitude: 0.5})
]);
export const CURVE_RIDGES = Object.freeze([
  Object.freeze({frequency: 0.04, amplitude: 3.6, offsetX: 13.7, offsetZ: 5.1})
]);
export const CURVE_SHELF = Object.freeze([
  Object.freeze({wavelength: 420, angle: 0.42, weight: 0.55, phase: 0}),
  Object.freeze({wavelength: 250, angle: 1.95, weight: 0.30, phase: 1.7}),
  Object.freeze({wavelength: 140, angle: 2.85, weight: 0.15, phase: 4.1})
]);
export const CURVE_SHELF_METRES = 90;
export const CURVE_SHELF_BIAS = 0.1;
export const CURVE_SHELF_NEAR_METRES = 60;
export const CURVE_SHELF_FAR_METRES = 200;
export const CURVE_TONE_FREQUENCY = 0.085;
export const CURVE_TONE_OFFSET_X = 31.4;
export const CURVE_TONE_OFFSET_Z = -17.2;
export const CURVE_BIOME_CELL_METRES = 1000;
export const CURVE_BIOME_JITTER = 0.7;
export const CURVE_BIOME_OFFSET_X = 1.343;
export const CURVE_BIOME_OFFSET_Z = 1.301;
export const SWAMP_X = -60;
export const SWAMP_Z = 30;
export const SWAMP_RADIUS_METRES = 20;
export const SWAMP_EDGE_METRES = 10;
export const SWAMP_LEVEL_METRES = -0.03;
export const SWAMP_RELIEF_METRES = 0.34;
export const SWAMP_NOISE_FREQUENCY = 0.22;
export const SWAMP_NOISE_OFFSET_X = 7.3;
export const SWAMP_NOISE_OFFSET_Z = -3.9;
export const SWAMP_MUD_HEIGHT = 0.10;
export const TONE_PATCH_DRY = 0.45;
export const TONE_PATCH_LUSH = -0.50;
export const HOME_X = 4;
export const HOME_Z = -4;
export const HOME_YAW = 3.67;
export const HOME_PITCH = -0.16;
export const BIOME_SLOTS = Object.freeze([
  MATERIAL_GRASS, MATERIAL_GRASS, MATERIAL_GRASS, MATERIAL_GRASS_LUSH,
  MATERIAL_GRASS_LUSH, MATERIAL_GRASS_DRY, MATERIAL_GRASS_DRY,
  MATERIAL_GRAVEL, MATERIAL_MUD, MATERIAL_MOSS, MATERIAL_SAND,
  MATERIAL_SNOW, MATERIAL_ROCK
]);
export const SOIL_DEPTH_METRES = 0.10;
export const ROCK_DEPTH_METRES = 0.20;
/** Cubic region edge level (octree level) and streaming defaults. Unit: Planck / regions. */
export const REGION_LEVEL = 6;
export const REGION_LEAF_LEVEL = 2;
export const STREAM_WINDOW = 2;
export const STREAM_BUDGET = 1;
export const STREAM_CACHE = 64;
/** Exact authoritative streaming window around the player (octree chunks). */
export const EXACT_REGION_LEVEL = 5;
export const EXACT_WINDOW = 3;
export const EXACT_VERTICAL_WINDOW = 7;
export const EXACT_LEAF_LEVEL = 0;
export const EXACT_BUDGET = 8;
export const EXACT_CACHE = 384;
/** Bounded caches for generator column profiles and exact region summaries. */
export const LOD_PROFILE_CACHE = 2048;
export const REGION_SUMMARY_CACHE = 64;
/** LOD chunk detail is selected as if the short-side sample height were at most this many pixels. */
export const LOD_DETAIL_MAX_SAMPLING_HEIGHT = 80;
/** Adaptive presentation cache: 16 cells per chunk edge, root chunks start at cell level 5. */
export const LOD_CELLS_PER_CHUNK = 16;
export const LOD_ROOT_CELL_LEVEL = 6;
export const LOD_MIN_CELL_LEVEL = 0;
export const LOD_VIEW_MARGIN_METRES = 6;
export const LOD_CHUNKS_PER_STEP = 24;
export const LOD_CACHE = 4096;
/** Cached LOD chunks that stay unused for this long are dropped on idle. Unit: ms. */
export const LOD_CACHE_TTL_MS = 15000;
/** Extra LOD chunks generated per update for the lookahead camera. Unit: chunks. */
export const LOD_PREFETCH_PER_STEP = 4;
/** Distance ahead of horizontal movement for the lookahead camera. Unit: m. */
export const LOD_PREFETCH_METRES = 8;
/** Radius around the lookahead camera that prefetch fills. Unit: m. */
export const LOD_PREFETCH_RADIUS_METRES = 16;
/** Angular lookahead when only turning. Unit: rad. */
export const LOD_PREFETCH_TURN_RADIANS = 0.45;
export const LOD_SURFACE_SAMPLES = 5;
export const LOD_VERTICAL_MARGIN_CHUNKS = 1;
/** Simulation and player settings ported from the established build. */
export const SIM_FIXED_STEP = 1 / 60;
export const SIM_FRAME_MAX_DT = 0.1;
export const SIM_MAX_SUBSTEPS = 4;
export const PLAYER_EYE_METRES = 1.65;
export const PLAYER_FOOT_RADIUS_METRES = 0.25;
export const PLAYER_HEAD_METRES = 0.15;
export const PLAYER_WALK_SPEED = 6;
export const PLAYER_FLY_SPEED = 14;
export const PLAYER_GRAVITY = 9.81;
export const PLAYER_JUMP_SPEED = 5.2;
export const PLAYER_STEP_UP_METRES = 0.45;
export const PLAYER_LOOK_SENSITIVITY = 0.005;
export const PLAYER_TURN_SPEED = 1.8;
export const PLAYER_TILT_SPEED = 1.5;
export const PLAYER_PITCH_LIMIT = 1.56;
export const PLAYER_FLY_RISE_SPEED = 10;
export const PLAYER_GROUND_TOLERANCE_METRES = 0.00001;
export const PLAYER_AIR_STEP_SLOP_METRES = 0.001;
export const PLAYER_FIXED_STEP = SIM_FIXED_STEP;
export const PLAYER_FOOT_STEP_METRES = 0.01;
export const PLAYER_MOVE_STEP_METRES = 0.02;
/** Character object template parts: axis-aligned metre boxes with material ids. */
export const OBJECT_CHARACTER_PARTS = Object.freeze([
  Object.freeze({part: 'leg', x: -0.18, y: 0.0, z: -0.07, w: 0.16, h: 0.72, l: 0.20, material: MATERIAL_SOIL}),
  Object.freeze({part: 'leg', x: 0.02, y: 0.0, z: -0.07, w: 0.16, h: 0.72, l: 0.20, material: MATERIAL_SOIL}),
  Object.freeze({part: 'torso', x: -0.20, y: 0.72, z: -0.11, w: 0.40, h: 0.62, l: 0.24, material: MATERIAL_MOSS}),
  Object.freeze({part: 'arm', x: -0.28, y: 0.72, z: -0.07, w: 0.08, h: 0.54, l: 0.14, material: MATERIAL_MOSS}),
  Object.freeze({part: 'arm', x: 0.20, y: 0.72, z: -0.07, w: 0.08, h: 0.54, l: 0.14, material: MATERIAL_MOSS}),
  Object.freeze({part: 'head', x: -0.13, y: 1.34, z: -0.13, w: 0.26, h: 0.26, l: 0.26, material: MATERIAL_SAND})
]);
/** Player avatar template: character parts plus eyes and a pack so facing is visible. */
export const OBJECT_PLAYER_PARTS = Object.freeze([
  ...OBJECT_CHARACTER_PARTS,
  Object.freeze({part: 'eye', x: -0.09, y: 1.44, z: -0.15, w: 0.05, h: 0.05, l: 0.02, material: MATERIAL_SOIL}),
  Object.freeze({part: 'eye', x: 0.04, y: 1.44, z: -0.15, w: 0.05, h: 0.05, l: 0.02, material: MATERIAL_SOIL}),
  Object.freeze({part: 'pack', x: -0.13, y: 0.85, z: 0.13, w: 0.26, h: 0.40, l: 0.07, material: MATERIAL_SOIL})
]);
/** Octree cell level (edge 2^level Plancks) of the player avatar's presentation cubes. */
export const OBJECT_PLAYER_CELL_LEVEL = 2;
export const OBJECT_STEP_METRES = 0.04;
export const OBJECT_ARRIVE_METRES = 0.08;
/** Water, sand and mud solver settings (units documented in docs/SPEC-0.2.0.md). */
export const FLUID_PATCH_EDGE_PLANCKS = 16;
export const FLUID_MAX_MOVES_PER_STEP = 2048;
export const FLUID_SOLVER_MAX_VOLUME_PLANCKS = 131072;
export const WATER_FIXED_STEP = SIM_FIXED_STEP;
export const WATER_MAX_SUBSTEPS = 4;
export const WATER_DENSITY = 1000;
export const WATER_PRESSURE_LAYER_METRES = 1.0;
export const WATER_MIN_HEAD = 2;
export const WATER_MAX_RESIDUAL = 4;
export const WATER_VISCOSITY = 0.2;
export const WATER_WALL_FRICTION = 20;
export const WATER_REST_SPEED = 1e-3;
export const WATER_SLEEP_STEPS = 2;
export const WATER_TIME_EPS = 1e-9;
export const SAND_FIXED_STEP = SIM_FIXED_STEP;
export const SAND_MAX_SUBSTEPS = 4;
export const SAND_MAX_FALL_LAYERS = 8;
export const SAND_REST_STEPS = 2;
export const SAND_REPOSE_RUN = 1;
export const SAND_TIME_EPS = 1e-9;
export const MUD_YIELD_SLOPE = 0.7;
export const MUD_COHESION = 0.8;
export const MUD_SETTLE_STEPS = 2;
export const MUD_TIME_EPS = 1e-9;
/** Separate preview viewer settings for the old preview page. */
export const VIEWER_REGION_LEVEL = 5;
export const VIEWER_REGION_RADIUS = 4;
export const VIEWER_HIERARCHY_LEVEL = 7;
export const VIEWER_LEAF_LEVEL = 4;
export const VIEWER_ORBIT_DISTANCE_METRES = 2.2;
export const VIEWER_ORBIT_ELEVATION = 0.55;
export const VIEWER_ORBIT_AZIMUTH = 0.4;
export const VIEWER_SAMPLE_WIDTH = 160;
export const VIEWER_SAMPLE_HEIGHT = 90;
export const VIEWER_FINAL_WIDTH = 320;
export const VIEWER_FINAL_HEIGHT = 180;

const AXIS_COUNT = 3;
const MAX_REGION_LEVEL = 10;
const MAX_LOD_LEVEL = 30;
const SOURCE_SETTINGS = Object.freeze({
  planckMetres: PLANCK_METRES,
  spanPlancks: SPAN_PLANCKS,
  targetFps: TARGET_FPS,
  worldDatumMetres: WORLD_DATUM_METRES,
  seaLevelMetres: SEA_LEVEL_METRES,
  worldFloorMetres: WORLD_FLOOR_METRES,
  worldTopMetres: WORLD_TOP_METRES
});
const MATERIALS_LOCKED = Object.freeze({DEFINITIONS: MATERIAL_DEFINITIONS});
const RENDERING_LOCKED = Object.freeze({
  CAMERA_FOV_DEGREES,
  CAMERA_DISTANCE_METRES,
  CAMERA_TARGET_HEIGHT_METRES,
  CAMERA_SHOULDER_METRES,
  CAMERA_FOLLOW_RATE,
  CAMERA_MIN_DISTANCE_METRES,
  CAMERA_COLLISION_CLEARANCE_METRES,
  CAMERA_COLLISION_SAMPLES,
  CAMERA_PITCH_MIN,
  CAMERA_PITCH_MAX,
  CAMERA_BODY_TURN_RATE,
  CAMERA_SNAP_METRES,
  PIXEL_FOOTPRINT,
  AMBIENT_LIGHT,
  DIFFUSE_LIGHT,
  SUN_DIRECTION,
  SKY_COLOR,
  VIEW_METRES,
  BLUR_START_FRACTION,
  BLUR_METRES,
  HAZE_START_FRACTION,
  HAZE_START_METRES,
  HAZE_END_GAP_METRES,
  HAZE_METRES,
  DAY_CYCLE_MINUTES,
  GAME_HOURS_PER_DAY,
  GAME_HOUR_MINUTES,
  SUN_ORBIT_TILT,
  SUN_DISC_RADIANS,
  MOON_DISC_RADIANS,
  DISC_CORE_FACTOR,
  DAY_SUN_MIN,
  DAY_SUN_FULL,
  HAZE_COLOR,
  HAZE_NIGHT_COLOR,
  SKY_HORIZON_NIGHT,
  SKY_HORIZON_DAY,
  SKY_ZENITH_NIGHT,
  SKY_ZENITH_DAY,
  SKY_HORIZON_BLEND,
  SKY_ZENITH_BLEND_MIN,
  SKY_ZENITH_BLEND_MAX,
  SUNSET_GLOW_COLOR,
  SUNSET_GLOW_SUN_HEIGHT,
  SUNSET_GLOW_BAND,
  SUNSET_GLOW_STRENGTH,
  SUNSET_GLOW_SIDE_MIN,
  SUNSET_GLOW_SIDE_MAX,
  SUN_COLOR,
  MOON_COLOR,
  MOON_DISC_STRENGTH,
  MOON_GLOW_POWER,
  MOON_GLOW_STRENGTH,
  DISC_HORIZON_MIN,
  DISC_HORIZON_MAX,
  HILL_LIGHT_NIGHT_BASE,
  HILL_LIGHT_NIGHT_SUN,
  HILL_LIGHT_DAY_BASE,
  HILL_LIGHT_DAY_SUN,
  SEA_SHALLOW_COLOR,
  SEA_DEPTH_METRES,
  SEA_LIGHT_NIGHT_BASE,
  SEA_LIGHT_DAY_BASE,
  SEA_LIGHT_NIGHT_DIR,
  SEA_LIGHT_DAY_DIR,
  SAND_LIGHT_NIGHT_BASE,
  SAND_LIGHT_DAY_BASE,
  SAND_LIGHT_NIGHT_DIR,
  SAND_LIGHT_DAY_DIR,
  WATER_BOX_LIGHT_NIGHT_BASE,
  WATER_BOX_LIGHT_DAY_BASE,
  WATER_BOX_LIGHT_NIGHT_DIR,
  WATER_BOX_LIGHT_DAY_DIR,
  UNDERWATER_TINT,
  WEATHER_BLEND_SECONDS,
  WEATHER_SAMPLE_METRES,
  WEATHER_LIGHT_NIGHT,
  WEATHER_LIGHT_DAY,
  RAIN_LAYER_METRES,
  RAIN_CELL_METRES,
  RAIN_STREAK_METRES,
  RAIN_FALL_METRES_PER_SECOND,
  RAIN_WIND_METRES_PER_SECOND,
  RAIN_WIDTH,
  RAIN_TIP,
  RAIN_OPACITY,
  WEATHER_RAIN_COLOR,
  SNOW_LAYER_METRES,
  SNOW_CELL_METRES,
  SNOW_FALL_SPAN_METRES,
  SNOW_FALL_METRES_PER_SECOND,
  SNOW_DRIFT_METRES,
  SNOW_DRIFT_SPEED,
  SNOW_RADIUS,
  SNOW_OPACITY,
  WEATHER_SNOW_COLOR,
  WEATHER_GRASS_MAX_RAY_Y,
  FIREFLY_LAYER_METRES,
  FIREFLY_CELL_METRES,
  FIREFLY_SPAN_METRES,
  FIREFLY_DRIFT_METRES,
  FIREFLY_DRIFT_SPEED,
  FIREFLY_RADIUS_METRES,
  FIREFLY_BLINK_SPEED,
  FIREFLY_OPACITY,
  WEATHER_FIREFLY_COLOR,
  POLLEN_LAYER_METRES,
  POLLEN_CELL_METRES,
  POLLEN_SPAN_METRES,
  POLLEN_DRIFT_METRES,
  POLLEN_DRIFT_SPEED,
  POLLEN_FALL_METRES_PER_SECOND,
  POLLEN_RADIUS_METRES,
  POLLEN_OPACITY,
  WEATHER_POLLEN_COLOR,
  GRAIN_BRIGHTNESS,
  ROCK_BLOTCH_BASE,
  ROCK_BLOTCH_SWING,
  ROCK_BLOTCH_FREQUENCY,
  ROCK_BLOTCH_SHIFT_X,
  ROCK_BLOTCH_SHIFT_Z,
  SOFTWARE_SCREEN_SIZES,
  SOFTWARE_SCREEN_SIZE_DEFAULT,
  SOFTWARE_SAMPLING_SIZES,
  SOFTWARE_SAMPLING_SIZE_DEFAULT,
  HUD_UPDATE_MS,
  MESSAGE_MS,
  HINT_MS
});
const GENERATION_SOURCE = Object.freeze({
  TERRAIN_SEED,
  CURVE_BASE_METRES,
  CURVE_OCTAVES,
  CURVE_RIDGES,
  CURVE_SHELF,
  CURVE_SHELF_METRES,
  CURVE_SHELF_BIAS,
  CURVE_SHELF_NEAR_METRES,
  CURVE_SHELF_FAR_METRES,
  CURVE_TONE_FREQUENCY,
  CURVE_TONE_OFFSET_X,
  CURVE_TONE_OFFSET_Z,
  CURVE_BIOME_CELL_METRES,
  CURVE_BIOME_JITTER,
  CURVE_BIOME_OFFSET_X,
  CURVE_BIOME_OFFSET_Z,
  SWAMP_X,
  SWAMP_Z,
  SWAMP_RADIUS_METRES,
  SWAMP_EDGE_METRES,
  SWAMP_LEVEL_METRES,
  SWAMP_RELIEF_METRES,
  SWAMP_NOISE_FREQUENCY,
  SWAMP_NOISE_OFFSET_X,
  SWAMP_NOISE_OFFSET_Z,
  SWAMP_MUD_HEIGHT,
  TONE_PATCH_DRY,
  TONE_PATCH_LUSH,
  HOME_X,
  HOME_Z,
  HOME_YAW,
  HOME_PITCH,
  BIOME_SLOTS,
  SOIL_DEPTH_METRES,
  ROCK_DEPTH_METRES,
  REGION_LEVEL,
  REGION_LEAF_LEVEL,
  STREAM_WINDOW,
  STREAM_BUDGET,
  STREAM_CACHE,
  VIEWER_REGION_LEVEL,
  VIEWER_REGION_RADIUS,
  VIEWER_HIERARCHY_LEVEL,
  VIEWER_LEAF_LEVEL,
  VIEWER_ORBIT_DISTANCE_METRES,
  VIEWER_ORBIT_ELEVATION,
  VIEWER_ORBIT_AZIMUTH,
  VIEWER_SAMPLE_WIDTH,
  VIEWER_SAMPLE_HEIGHT,
  VIEWER_FINAL_WIDTH,
  VIEWER_FINAL_HEIGHT,
  EXACT_REGION_LEVEL,
  EXACT_WINDOW,
  EXACT_VERTICAL_WINDOW,
  EXACT_LEAF_LEVEL,
  EXACT_BUDGET,
  EXACT_CACHE,
  LOD_PROFILE_CACHE,
  REGION_SUMMARY_CACHE,
  LOD_DETAIL_MAX_SAMPLING_HEIGHT,
  LOD_CELLS_PER_CHUNK,
  LOD_ROOT_CELL_LEVEL,
  LOD_MIN_CELL_LEVEL,
  LOD_VIEW_MARGIN_METRES,
  LOD_CHUNKS_PER_STEP,
  LOD_CACHE,
  LOD_CACHE_TTL_MS,
  LOD_PREFETCH_PER_STEP,
  LOD_PREFETCH_METRES,
  LOD_PREFETCH_RADIUS_METRES,
  LOD_PREFETCH_TURN_RADIANS,
  LOD_SURFACE_SAMPLES,
  LOD_VERTICAL_MARGIN_CHUNKS
});
const SIMULATION_LOCKED = Object.freeze({
  SIM_FIXED_STEP,
  SIM_FRAME_MAX_DT,
  SIM_MAX_SUBSTEPS
});
const PLAYER_LOCKED = Object.freeze({
  PLAYER_EYE_METRES,
  PLAYER_FOOT_RADIUS_METRES,
  PLAYER_HEAD_METRES,
  PLAYER_WALK_SPEED,
  PLAYER_FLY_SPEED,
  PLAYER_GRAVITY,
  PLAYER_JUMP_SPEED,
  PLAYER_STEP_UP_METRES,
  PLAYER_LOOK_SENSITIVITY,
  PLAYER_TURN_SPEED,
  PLAYER_TILT_SPEED,
  PLAYER_PITCH_LIMIT,
  PLAYER_FLY_RISE_SPEED,
  PLAYER_GROUND_TOLERANCE_METRES,
  PLAYER_AIR_STEP_SLOP_METRES,
  PLAYER_FIXED_STEP,
  PLAYER_FOOT_STEP_METRES,
  PLAYER_MOVE_STEP_METRES
});
const OBJECT_LOCKED = Object.freeze({
  OBJECT_CHARACTER_PARTS,
  OBJECT_PLAYER_PARTS,
  OBJECT_PLAYER_CELL_LEVEL,
  OBJECT_STEP_METRES,
  OBJECT_ARRIVE_METRES
});
const FLUIDS_LOCKED = Object.freeze({
  FLUID_PATCH_EDGE_PLANCKS,
  FLUID_MAX_MOVES_PER_STEP,
  FLUID_SOLVER_MAX_VOLUME_PLANCKS,
  WATER_FIXED_STEP,
  WATER_MAX_SUBSTEPS,
  WATER_DENSITY,
  WATER_PRESSURE_LAYER_METRES,
  WATER_MIN_HEAD,
  WATER_MAX_RESIDUAL,
  WATER_VISCOSITY,
  WATER_WALL_FRICTION,
  WATER_REST_SPEED,
  WATER_SLEEP_STEPS,
  WATER_TIME_EPS,
  SAND_FIXED_STEP,
  SAND_MAX_SUBSTEPS,
  SAND_MAX_FALL_LAYERS,
  SAND_REST_STEPS,
  SAND_REPOSE_RUN,
  SAND_TIME_EPS,
  MUD_YIELD_SLOPE,
  MUD_COHESION,
  MUD_SETTLE_STEPS,
  MUD_TIME_EPS
});
const DISPLAY_PRESETS_LOCKED = Object.freeze({
  DISPLAY_ASPECT,
  SCREEN_SIZES,
  SAMPLING_SIZES,
  SCREEN_SIZE_DEFAULT,
  SAMPLING_SIZE_DEFAULT
});
const ALLOWED_OVERRIDES = Object.freeze([
  'planckMetres', 'spanPlancks', 'targetFps',
  'worldDatumMetres', 'seaLevelMetres', 'worldFloorMetres', 'worldTopMetres'
]);

function failType(message) {
  throw new TypeError(message);
}

function failRange(message) {
  throw new RangeError(message);
}

function readOption(options, key) {
  return options[key] === undefined ? SOURCE_SETTINGS[key] : options[key];
}

function positiveFinite(value, name) {
  if (typeof value !== 'number') failType(`${name} must be a number`);
  if (!Number.isFinite(value) || value <= 0) failRange(`${name} must be a finite positive number`);
  return value;
}

function finiteNumber(value, name) {
  if (typeof value !== 'number') failType(`${name} must be a number`);
  if (!Number.isFinite(value)) failRange(`${name} must be a finite number`);
  return value;
}

function safeResult(value, name) {
  if (!Number.isSafeInteger(value)) failRange(`${name} exceeds safe integer precision`);
  return value;
}

function normalizeDatum(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    failType('worldDatumMetres must be an object with x, y and z numbers');
  for (const key of Object.keys(value))
    if (key !== 'x' && key !== 'y' && key !== 'z') failType(`Unknown world datum axis '${key}'`);
  for (const axis of ['x', 'y', 'z'])
    if (value[axis] === undefined) failType(`worldDatumMetres.${axis} is required`);
  return Object.freeze({
    x: finiteNumber(value.x, 'worldDatumMetres.x'),
    y: finiteNumber(value.y, 'worldDatumMetres.y'),
    z: finiteNumber(value.z, 'worldDatumMetres.z')
  });
}

/**
 * Build a validated constant set from source defaults and optional overrides.
 * Overrides exist so alternate atomic resolutions and span edges can be
 * validated without editing the source file.
 *
 * @param {object} [overrides]
 * @returns {{spatial: object, world: object, display: object}}
 */
export function createConstants(overrides = {}) {
  if (overrides === null || typeof overrides !== 'object' || Array.isArray(overrides))
    failType('Constants overrides must be an object');
  for (const key of Object.keys(overrides))
    if (!ALLOWED_OVERRIDES.includes(key)) failType(`Unknown constants setting '${key}'`);

  const planckMetres = positiveFinite(readOption(overrides, 'planckMetres'), 'planckMetres');
  const spanPlancks = readOption(overrides, 'spanPlancks');
  if (typeof spanPlancks !== 'number') failType('spanPlancks must be a number');
  if (!Number.isInteger(spanPlancks)) failType('spanPlancks must be an integer');
  if (!Number.isSafeInteger(spanPlancks) || spanPlancks < OCTREE_AXIS_FACTOR)
    failRange('spanPlancks must be a safe power of two of at least two Plancks');
  const spanBits = Math.log2(spanPlancks);
  if (!Number.isInteger(spanBits) || OCTREE_AXIS_FACTOR ** spanBits !== spanPlancks)
    failRange('span edge must be a power of two');

  const plancksPerMetre = positiveFinite(1 / planckMetres, 'PLANCKS_PER_METRE');
  const planckVolumeM3 = positiveFinite(planckMetres ** AXIS_COUNT, 'PLANCK_VOLUME_M3');
  const spanMetres = positiveFinite(spanPlancks * planckMetres, 'SPAN_METRES');
  const spanPlanckCapacity = safeResult(spanPlancks ** AXIS_COUNT, 'SPAN_PLANCK_CAPACITY');
  const octreeChildren = OCTREE_AXIS_FACTOR ** AXIS_COUNT;
  const spanOctreeDepth = spanBits;
  const spanMortonBits = AXIS_COUNT * spanBits;
  const spanMortonLimit = safeResult(octreeChildren ** spanOctreeDepth, 'SPAN_MORTON_LIMIT');
  if (spanMortonLimit !== spanPlanckCapacity)
    failRange('Span Morton limit must equal the Span Planck capacity');

  const megaplanckPlancks = safeResult(spanPlancks ** 2, 'MEGAPLANCK_PLANCKS');
  const megaplanckBits = 2 * spanBits;
  const megaplanckMetres = positiveFinite(megaplanckPlancks * planckMetres, 'MEGAPLANCK_METRES');
  const megaplanckCapacity = BigInt(spanPlancks) ** BigInt(AXIS_COUNT * 2);

  const gigaplanckPlancks = safeResult(spanPlancks ** AXIS_COUNT, 'GIGAPLANCK_PLANCKS');
  const gigaplanckBits = AXIS_COUNT * spanBits;
  const gigaplanckMetres = positiveFinite(gigaplanckPlancks * planckMetres, 'GIGAPLANCK_METRES');
  const gigaplanckCapacity = BigInt(spanPlancks) ** BigInt(AXIS_COUNT * AXIS_COUNT);

  const targetFps = positiveFinite(readOption(overrides, 'targetFps'), 'targetFps');
  const targetFrameMs = positiveFinite(1000 / targetFps, 'TARGET_FRAME_MS');

  const datum = normalizeDatum(readOption(overrides, 'worldDatumMetres'));
  const worldFloorMetres = finiteNumber(readOption(overrides, 'worldFloorMetres'), 'worldFloorMetres');
  const worldTopMetres = finiteNumber(readOption(overrides, 'worldTopMetres'), 'worldTopMetres');
  const seaLevelMetres = finiteNumber(readOption(overrides, 'seaLevelMetres'), 'seaLevelMetres');
  if (!(worldFloorMetres < worldTopMetres))
    failRange('worldFloorMetres must be below worldTopMetres');
  if (seaLevelMetres < worldFloorMetres || seaLevelMetres > worldTopMetres)
    failRange('seaLevelMetres must lie within the world elevation bounds');
  // Boundary conversion: inclusive floor rounds toward -Infinity, exclusive
  // top rounds toward +Infinity, and sea datum uses a floor cell boundary.
  const worldFloorPlancks = safeResult(
    Math.floor((worldFloorMetres - datum.y) / planckMetres), 'WORLD_FLOOR_PLANCKS');
  const worldTopPlancks = safeResult(
    Math.ceil((worldTopMetres - datum.y) / planckMetres), 'WORLD_TOP_PLANCKS');
  const seaLevelPlancks = safeResult(
    Math.floor((seaLevelMetres - datum.y) / planckMetres), 'SEA_LEVEL_PLANCKS');

  const spatial = Object.freeze({
    PLANCK_METRES: planckMetres,
    PLANCKS_PER_METRE: plancksPerMetre,
    PLANCK_VOLUME_M3: planckVolumeM3,
    SPAN_PLANCKS: spanPlancks,
    SPAN_BITS: spanBits,
    SPAN_METRES: spanMetres,
    SPAN_PLANCK_CAPACITY: spanPlanckCapacity,
    OCTREE_AXIS_FACTOR,
    OCTREE_CHILDREN: octreeChildren,
    SPAN_OCTREE_DEPTH: spanOctreeDepth,
    SPAN_MORTON_BITS: spanMortonBits,
    SPAN_MORTON_LIMIT: spanMortonLimit,
    MEGAPLANCK_PLANCKS: megaplanckPlancks,
    MEGAPLANCK_BITS: megaplanckBits,
    MEGAPLANCK_METRES: megaplanckMetres,
    MEGAPLANCK_PLANCK_CAPACITY: megaplanckCapacity,
    GIGAPLANCK_PLANCKS: gigaplanckPlancks,
    GIGAPLANCK_BITS: gigaplanckBits,
    GIGAPLANCK_METRES: gigaplanckMetres,
    GIGAPLANCK_PLANCK_CAPACITY: gigaplanckCapacity
  });
  const world = Object.freeze({
    WORLD_DATUM_METRES: datum,
    SEA_LEVEL_METRES: seaLevelMetres,
    WORLD_FLOOR_METRES: worldFloorMetres,
    WORLD_TOP_METRES: worldTopMetres,
    WORLD_FLOOR_PLANCKS: worldFloorPlancks,
    WORLD_TOP_PLANCKS: worldTopPlancks,
    SEA_LEVEL_PLANCKS: seaLevelPlancks
  });
  for (const key of ['DISPLAY_ASPECT', 'SCREEN_SIZES', 'SAMPLING_SIZES', 'SCREEN_SIZE_DEFAULT', 'SAMPLING_SIZE_DEFAULT']) {
    const value = DISPLAY_PRESETS_LOCKED[key];
    if (key === 'DISPLAY_ASPECT') {
      if (!(value > 0) || !Number.isFinite(value)) failRange('display aspect must be finite and positive');
    } else if (key.endsWith('_SIZES')) {
      for (const size of value)
        if (!Number.isInteger(size) || size <= 0) failRange('display presets must be positive integers');
    } else if (!Number.isInteger(value) || value < 0) {
      failRange('display preset default index must be a non-negative integer');
    }
  }
  if (SCREEN_SIZE_DEFAULT >= SCREEN_SIZES.length || SAMPLING_SIZE_DEFAULT >= SAMPLING_SIZES.length)
    failRange('display preset default index is out of range');

  const display = Object.freeze({
    TARGET_FPS: targetFps,
    TARGET_FRAME_MS: targetFrameMs,
    ...DISPLAY_PRESETS_LOCKED
  });
  const rendering = Object.freeze({...RENDERING_LOCKED});
  const simulation = Object.freeze({...SIMULATION_LOCKED});
  const player = Object.freeze({
    ...PLAYER_LOCKED,
    PLAYER_EYE_PLANCKS: positiveFinite(PLAYER_EYE_METRES / planckMetres, 'PLAYER_EYE_PLANCKS'),
    PLAYER_FOOT_RADIUS_PLANCKS: positiveFinite(PLAYER_FOOT_RADIUS_METRES / planckMetres, 'PLAYER_FOOT_RADIUS_PLANCKS')
  });
  const object = Object.freeze({...OBJECT_LOCKED});
  const fluids = Object.freeze({
    ...FLUIDS_LOCKED,
    WATER_PRESSURE_LAYER_PLANCKS: Math.max(1, Math.round(WATER_PRESSURE_LAYER_METRES / planckMetres))
  });
  const materials = MATERIALS_LOCKED;
  if (!Number.isInteger(REGION_LEVEL) || REGION_LEVEL < 1 || REGION_LEVEL > MAX_REGION_LEVEL)
    failRange('REGION_LEVEL is out of range');
  if (!Number.isInteger(REGION_LEAF_LEVEL) || REGION_LEAF_LEVEL < 0 || REGION_LEAF_LEVEL > REGION_LEVEL)
    failRange('REGION_LEAF_LEVEL must be between 0 and REGION_LEVEL');
  const soilDepthPlancks = Math.max(1, Math.round(SOIL_DEPTH_METRES / planckMetres));
  const rockDepthPlancks = Math.max(1, Math.round(ROCK_DEPTH_METRES / planckMetres));
  safeResult(soilDepthPlancks, 'SOIL_DEPTH_PLANCKS');
  safeResult(rockDepthPlancks, 'ROCK_DEPTH_PLANCKS');
  const regionPlancks = safeResult(OCTREE_AXIS_FACTOR ** REGION_LEVEL, 'REGION_PLANCKS');
  const generation = Object.freeze({
    ...GENERATION_SOURCE,
    SOIL_DEPTH_PLANCKS: soilDepthPlancks,
    ROCK_DEPTH_PLANCKS: rockDepthPlancks,
    REGION_PLANCKS: regionPlancks
  });
  for (const key of ['EXACT_REGION_LEVEL', 'EXACT_LEAF_LEVEL']) {
    const level = GENERATION_SOURCE[key];
    if (!Number.isInteger(level) || level < 0 || level > MAX_REGION_LEVEL)
      failRange(`${key} is out of range`);
  }
  if (GENERATION_SOURCE.EXACT_LEAF_LEVEL > GENERATION_SOURCE.EXACT_REGION_LEVEL)
    failRange('EXACT_LEAF_LEVEL must not exceed EXACT_REGION_LEVEL');
  for (const key of ['LOD_CELLS_PER_CHUNK']) {
    const cells = GENERATION_SOURCE[key];
    if (!Number.isInteger(cells) || cells < 2 || (cells & (cells - 1)) !== 0)
      failRange(`${key} must be a power of two`);
  }
  if (!Number.isInteger(GENERATION_SOURCE.LOD_ROOT_CELL_LEVEL) ||
      !Number.isInteger(GENERATION_SOURCE.LOD_MIN_CELL_LEVEL) ||
      GENERATION_SOURCE.LOD_MIN_CELL_LEVEL > GENERATION_SOURCE.LOD_ROOT_CELL_LEVEL ||
      GENERATION_SOURCE.LOD_ROOT_CELL_LEVEL + Math.log2(GENERATION_SOURCE.LOD_CELLS_PER_CHUNK) > MAX_LOD_LEVEL)
    failRange('LOD cell level range is out of range');
  return Object.freeze({spatial, world, display, rendering, materials, generation, simulation, player, object, fluids});
}

/** Validated default constants built from the source settings above. */
export const CONSTANTS = createConstants();
export const SPATIAL = CONSTANTS.spatial;
export const WORLD = CONSTANTS.world;
export const DISPLAY = CONSTANTS.display;
export const RENDERING = CONSTANTS.rendering;
export const MATERIALS = CONSTANTS.materials;
export const GENERATION = CONSTANTS.generation;
export const SIMULATION = CONSTANTS.simulation;
export const PLAYER = CONSTANTS.player;
export const OBJECT = CONSTANTS.object;
export const FLUIDS = CONSTANTS.fluids;

export const PLANCKS_PER_METRE = SPATIAL.PLANCKS_PER_METRE;
export const PLANCK_VOLUME_M3 = SPATIAL.PLANCK_VOLUME_M3;
export const SPAN_BITS = SPATIAL.SPAN_BITS;
export const SPAN_METRES = SPATIAL.SPAN_METRES;
export const SPAN_PLANCK_CAPACITY = SPATIAL.SPAN_PLANCK_CAPACITY;
export const OCTREE_CHILDREN = SPATIAL.OCTREE_CHILDREN;
export const SPAN_OCTREE_DEPTH = SPATIAL.SPAN_OCTREE_DEPTH;
export const SPAN_MORTON_BITS = SPATIAL.SPAN_MORTON_BITS;
export const SPAN_MORTON_LIMIT = SPATIAL.SPAN_MORTON_LIMIT;
export const MEGAPLANCK_PLANCKS = SPATIAL.MEGAPLANCK_PLANCKS;
export const MEGAPLANCK_BITS = SPATIAL.MEGAPLANCK_BITS;
export const MEGAPLANCK_METRES = SPATIAL.MEGAPLANCK_METRES;
export const MEGAPLANCK_PLANCK_CAPACITY = SPATIAL.MEGAPLANCK_PLANCK_CAPACITY;
export const GIGAPLANCK_PLANCKS = SPATIAL.GIGAPLANCK_PLANCKS;
export const GIGAPLANCK_BITS = SPATIAL.GIGAPLANCK_BITS;
export const GIGAPLANCK_METRES = SPATIAL.GIGAPLANCK_METRES;
export const GIGAPLANCK_PLANCK_CAPACITY = SPATIAL.GIGAPLANCK_PLANCK_CAPACITY;
export const TARGET_FRAME_MS = DISPLAY.TARGET_FRAME_MS;
export const WORLD_FLOOR_PLANCKS = WORLD.WORLD_FLOOR_PLANCKS;
export const WORLD_TOP_PLANCKS = WORLD.WORLD_TOP_PLANCKS;
export const SEA_LEVEL_PLANCKS = WORLD.SEA_LEVEL_PLANCKS;
