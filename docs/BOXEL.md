# QuiverMobile boxel world — architecture

This document is the formal specification of the shipped cubic-pixel world: the proof of concept that `web/src/main.js` starts through `web/src/game/boxel-sandbox.js`. It states the world model, the one-way data pipeline of the world generator and streamer, the OOP consumer layer, the contracts of every stage, the invariants, the tests that guard them and the rules for changing the code.

The rest of the engine (the older atom ring, the passive Mixel path and the legacy sandbox) stays in the repository for reference and is not loaded by the shipped entry. Its design is in [DESIGN.md](DESIGN.md).

## 1. World model

- A **Planck** is the atomic volumetric spatial unit: one `PLANCK_METRES` cube (1 cm at `PLANCK_METRES = 0.01`, 100 to a metre). A world boxel is addressed by integer `(wx, wy, wz)`; `wx` and `wz` are the fine column and `wy` stacks up from boxel row 0. Elevation is in metres with sea level at `SEA_LEVEL_METRES` (0 m): boxel row `wy` covers elevations `[floorMetres + wy * P, floorMetres + (wy + 1) * P)`. The seeded curve floor is `WORLD_FLOOR_METRES` (-100 m), so row `round((SEA_LEVEL_METRES - WORLD_FLOOR_METRES) / PLANCK_METRES)` (10000 at 1 cm) starts at sea level, and `WORLD_TOP_METRES` (100 m) is the top for edits and flight. A custom curve without `floorMetres` uses 0.
- A **boxel** is one record with extents `x, y, z, w, h, l` in fine boxels, a `kind` (`solid`, `water` or `sand`), a `color` property (sRGB hex `0xRRGGBB`) and an `anchored` flag. A solid boxel fills one Planck (edits are unit solid boxels; color `0` is a dug air boxel). A water boxel is a box of water; anchored water boxels are the coarse sea. A sand boxel is a loose coloured granular box (default `SAND_COLOR = 0xd8c48f`, color `1..MAX_COLOR`); sand boxels never overlap solid, water, sea or sand. Air is not a boxel and has color `0`.
- **One boxel store.** `BoxelStore` in `web/src/engine/boxel/boxel-store.js` owns every boxel record, its identity (`id`), its index and the add, remove, cut, merge, overlap and identity rules. `BoxelEdits` stores its mixels as the solid coloured boxels of that store; `BoxelWater` is the solver over the water boxels of that store (dynamic water, anchored sea, ocean patch, wake and splash); `BoxelSand` is the solver over the sand boxels of that store. `BoxelWorld` owns the one store; the streamer, player, renderer and the shared render snapshot read from it. Every size conversion uses `world.planck`, never a module constant.
- **Sand is the third kind.** `BoxelSand` in `web/src/engine/boxel/boxel-sand.js` steps sand cells bottom-up on a fixed 1/60 s step: unsupported sand falls into air (up to `SAND_MAX_FALL_LAYERS` layers per step); a supported cell slides to a diagonal air cell one layer below when any lower diagonal is open, so resting neighbours differ by at most 1 boxel (45-degree angle of repose) and slides pile the sand into a mound; sand sleeps after `SAND_REST_STEPS` quiet steps and wakes on add, edit, water change or `wake()`; sand above water swaps with the water cell below, so it sinks and the displaced water boxel rises into its old cell with exact sand and water counts. Every move is a store cut and insert of one sand cell.
- A **Mixel** is a greedy box of solid boxels with one picked `color`: `{x, y, z, w, h, l, color}` in fine Planck coordinates. A terrain Mixel can span layers and colours as merged geometry; each solid boxel still has one colour, and the renderer draws the hit boxel's material base colour with one random brightness per boxel.
- A **level of detail** cell at level `k` has edge `2^k` fine Plancks. Level 0 cells are true 1 x 1 x 1 Plancks. Each level covers one fixed band of `LOD_LEVEL_METRES` (15 m) of distance: with `LOD_LEVELS` 4, level 0 is 0..15 m (true 1 cm boxels), level 1 is 15..30 m (2 cm cells), level 2 is 30..45 m (4 cm cells) and level 3 is 45..60 m (8 cm cells). The view is `LOD_LEVELS * LOD_LEVEL_METRES` (60 m). From `BLUR_METRES` (11/30 of the view, 22 m at 60 m) a distance blur fades the per-boxel grain out in the one terrain pass; at `VIEW_METRES` the blur is complete. Aerial haze is a normalized lerp from `HAZE_START_METRES` (two thirds of the view, 40 m at 60 m) to `HAZE_METRES` (2 m before the view edge, 58 m at 60 m). Blur and haze distances follow `VIEW_METRES`. There is no offscreen target and no separate screen-space filter pass.
- **Solidity comes from a curve.** For each fine column `(wx, wz)` the curve gives a height in metres. Whatever lies below the curve is solid:

  ```
  heightBoxels(wx, wz) = max(0, floor((heightMetres(column centre) - floorMetres) / P + 0.5))
  boxel (wx, wy, wz) is solid  <=>  wy < heightBoxels(wx, wz)
  ```

  No 3D array of boxels is ever filled. The CPU and the GPU evaluate the same height and material rules on demand.
- **Terrain is a landscape around sea level.** Far from the home rise the seeded curve lifts regions up to about +100 m and pulls sea regions down to about -100 m; near home the hills keep the earlier shape. A swamp basin at (`SWAMP_X` -60, `SWAMP_Z` 30) is a flat bumpy floor about sea level: about half of it is shallow water a few boxels deep and half is land. The top boxel of a column comes from its biome cell: the world is cut into jittered cells of about 1 km² (`CURVE_BIOME_CELL_METRES` 1000 m) and each cell picks one material from `BIOME_SLOTS` (grass in three tones, gravel, mud, moss, sand, snow or rock). Grass biomes show small dry and lush grass tone patches, and the swamp basin shows swamp mud or swamp moss. Soil or rock and then stone lie below. Section 3.3 gives the exact rule.
- **Water fills every column below sea level down to the terrain.** A boxel is sea water when `0 <= wy < seaLevelBoxels` and `wy >= heightBoxels` (`fieldSeaAt`); land above sea level holds no sea water, and the water depth is `max(0, SEA_LEVEL_METRES - columnTopMetres)`. The sea is boxel water: the renderer draws it from anchored coarse sea boxes in `BoxelWater.sea` (`rebuildSea`, docs/WATER.md section 9.5) with the same snapshot as dynamic water (section 4.2).

All numbers live in one module, `web/src/engine/boxel/boxel-spec.js` (stage 0). No other boxel module holds a magic number for the terrain, the view or the streamer.

## 2. Architecture rule

The world generator and streamer are a **single-direction, data-oriented pipeline**. The consumers are **object-oriented**. One sentence states the split:

> Stages 0 to 4 turn data into data with pure functions; classes read that data and own behavior.

### 2.1 The pipeline

```
              DATA-ORIENTED, ONE-WAY PIPELINE                       OOP CONSUMERS
                                                                    
 seed text                                                          
    |                                                               
    v                                                               
 [1] curve record  ---- height, tone, slope bounds, GLSL text ----+  
    |                                                             |  
    v                                                             |  
 [2] field record  ---- height, surface, color rules, GLSL -------+--> BoxelRenderer (GPU rays)
    |                                                             |  
    v                                                             |  
 [3] tile record   ---- heights, surface grid, Mixels (on demand)+--> BoxelWorld <-- BoxelEdits
    |                                                             |      ^   |
    v                                                             |      |   v
 [4] streamer record <-- focus (x, z), pure step --> events ------+--> BoxelSandbox -- BoxelPlayer
                                                                         |              ^
                                                                         +--> Controls -+
```

The same flow as function calls:

```
spec constants
  -> createSeededCurve(seed)                         curve record
  -> createTerrainField(planck, curve)               field record
  -> buildTile(field, {tx, tz, cells, level})        tile record
  -> createStreamer(field, options)                  streamer record
  -> stepStreamer(streamer, x, z)                    {streamer: next record, events}
  -> streamerColumnTop / streamerColorAt / ...       query answers (pure)
  -> BoxelWorld / BoxelPlayer / BoxelRenderer        OOP consumers
```

### 2.2 Rules

| Rule | Statement | Checked by |
| --- | --- | --- |
| R1 One direction | Data flows from stage `n` only to stages `n + 1` and consumers. A stage never reads a later stage. | Import order: `boxel-spec` <- `terrain-curve` <- `terrain-field` <- `boxel-tile` <- `boxel-streamer` <- consumers |
| R2 Frozen records | Every record a stage returns is frozen: curve, field, tile, streamer and events. Typed arrays inside a record are treated as read-only. | `boxel-streamer.test.js`: "Generator records are frozen data..." |
| R3 Pure functions | A generator or streamer function does not change its inputs. `stepStreamer` returns a new record that shares tile records with the old one. | "stepStreamer is a pure reducer..." |
| R4 No back-references | A field does not know its streamer. A tile does not hold the field it came from. The streamer holds its field record but the field holds no streamer. | "Generator records are frozen data with no back-references to later stages" |
| R5 No hidden caches | Records hold data only. Derived data (surface grid, Mixels, colors) is computed by pure functions of the records when a caller asks for it. | `boxel-tile.js` functions take `(field, tile)` |
| R6 Determinism | The same inputs always give the same outputs. The seed and the stage-0 spec are the only sources of variation. | Seed determinism, tile equality, streamer repeat tests |
| R7 GPU twin | Every generator stage that the shader needs exports a GLSL twin built from the same data: `curveGlsl` -> `terrainHeight`, `curveTone`, `curveBiome`; `fieldGlsl` -> `biomeMaterial`, `surfaceMaterial`, `layerColor`, `baseColor`. | GLSL assertions in both boxel tests |
| R8 Consumers own behavior | State, hardware and time live in classes: `BoxelWorld`, `BoxelEdits`, `BoxelWater`, `BoxelSand`, `BoxelPlayer`, `Controls`, `BoxelRenderer`, `BoxelSandbox`. Consumers read records; they never write them. | Code review; class table in section 4 |

If a change breaks R1 to R8, it is in the wrong layer. Put the data and the rule in the stage module, and the state or the device work in the consumer class.

### 2.3 Layer map

| Stage | Module | Kind | Input | Output |
| --- | --- | --- | --- | --- |
| 0 Spec | `web/src/engine/boxel/boxel-spec.js` | constants | none | numbers, material ids, colors, `materialColor`, `colorRgb` |
| 1 Curve | `web/src/engine/boxel/terrain-curve.js` | pure data pipeline | seed text, octaves, ridges, shelf, floor, tone settings | curve record; `heightMetres`, `tone`, `glsl`; pure seeded functions |
| 2 Field | `web/src/engine/boxel/terrain-field.js` | pure data pipeline | curve record, Planck edge | field record; pure height, surface, layer, color and GLSL functions |
| 3 Tile | `web/src/engine/boxel/boxel-tile.js` | pure data pipeline | field record, tile coordinates, level, cells | tile record; pure surface, color, column and Mixel functions |
| 4 Streamer | `web/src/engine/boxel/boxel-streamer.js` | pure reducer | streamer record, focus `(x, z)` | next streamer record + events; pure query functions |
| Consumer | `web/src/engine/boxel/boxel-world.js` | OOP | field, streamer record, edits | CPU mirror, edits, DDA raycast |
| Consumer | `web/src/engine/boxel/boxel-edits.js` | OOP | boxel edits | sparse edits, `Mixel`, greedy merge, GPU pack |
| Consumer | `web/src/engine/boxel/boxel-player.js` | OOP | world | first-person movement on column tops |
| Consumer | `web/src/engine/play/controls.js` | OOP | DOM events | input snapshot |
| Consumer | `web/src/game/boxel-renderer.js` | OOP | field record, canvas | WebGL2 ray-march view |
| Consumer | `web/src/game/boxel-sandbox.js` | OOP | DOM container | app shell, HUD, frame loop |

## 3. Stage reference

### 3.1 Stage 0 — Spec (`boxel-spec.js`)

Pure constants and two pure helpers. Groups:

| Group | Constants | Meaning |
| --- | --- | --- |
| Atomic volume | `PLANCK_METRES` 0.01, `MAX_COLOR` 0xffffff | Planck edge in metres (1 cm, 100 per metre); highest color value; color 0 is air |
| View | `LOD_LEVELS` 4, `LOD_LEVEL_METRES` 15, `VIEW_METRES` = `LOD_LEVELS` x `LOD_LEVEL_METRES` (60), `BLUR_START_FRACTION` 11/30 -> `BLUR_METRES` 22, `HAZE_START_FRACTION` 2/3 -> `HAZE_START_METRES` 40, `HAZE_END_GAP_METRES` 2 -> `HAZE_METRES` 58 | LOD levels, distance band per LOD level, ray reach, blur start fraction of the view, haze start fraction of the view, haze end gap before the view edge; blur and haze follow the view |
| Day/night | `DAY_CYCLE_MINUTES` 60, `GAME_HOURS_PER_DAY` 24, `GAME_HOUR_MINUTES` 2.5, `SUN_ORBIT_TILT` 0.4, `SUN_DISC_RADIANS` 0.035, `MOON_DISC_RADIANS` 0.028 | real minutes per full game day (one real clock hour), game hours per day, real minutes per game hour, sun and moon orbit tilt, sun disc angular radius, moon disc angular radius |
| Weather | `WEATHER_BLEND_SECONDS` 1.5, `WEATHER_SAMPLE_METRES` 2.0, `WEATHER_LIGHT_NIGHT` 0.42, `WEATHER_LIGHT_DAY` 0.95, `RAIN_LAYER_METRES` 6.0, `RAIN_CELL_METRES` 0.5, `RAIN_STREAK_METRES` 0.9, `RAIN_FALL_METRES_PER_SECOND` 13.0, `RAIN_WIND_METRES_PER_SECOND` [1.6, 0.5], `RAIN_WIDTH` 0.045, `RAIN_TIP` 0.25, `RAIN_OPACITY` 0.6, `WEATHER_RAIN_COLOR`, `SNOW_LAYER_METRES` 5.5, `SNOW_CELL_METRES` 0.6, `SNOW_FALL_SPAN_METRES` 3.0, `SNOW_FALL_METRES_PER_SECOND` 1.2, `SNOW_DRIFT_METRES` 0.22, `SNOW_DRIFT_SPEED` 1.4, `SNOW_RADIUS` 0.055, `SNOW_OPACITY` 0.85, `WEATHER_SNOW_COLOR` | weather blend time, sample offset, particle light, rain and snow particle shapes, speeds and colours |
| Height map | `HEIGHT_MAP_TEXELS` 1024, `HEIGHT_MAP_REBAKE_METRES` 32, `HEIGHT_MAP_VIEW_MARGIN_METRES` 8, `HEIGHT_MAP_METRES` = 2 x (`VIEW_METRES` + `HEIGHT_MAP_REBAKE_METRES`/2 + `HEIGHT_MAP_VIEW_MARGIN_METRES`) (168 at 60 m), `HEIGHT_MAP_TEXEL_METRES` = `HEIGHT_MAP_METRES` / `HEIGHT_MAP_TEXELS` (0.164 at 60 m) | baked camera height map texels per edge, camera travel per re-bake, margin per side, map side following the view, texel edge following the map side |
| Look and light | `GRAIN_BRIGHTNESS` 0.16, `ROCK_BLOTCH_BASE` 0.86, `ROCK_BLOTCH_SWING` 0.24, `ROCK_BLOTCH_FREQUENCY` 5, `ROCK_BLOTCH_SHIFT_X` 12, `ROCK_BLOTCH_SHIFT_Z` -7, `HILL_LIGHT_NIGHT_BASE` 0.32, `HILL_LIGHT_NIGHT_SUN` 0.20, `HILL_LIGHT_DAY_BASE` 0.58, `HILL_LIGHT_DAY_SUN` 0.5, `HAZE_COLOR`, `HAZE_NIGHT_COLOR`, `DAY_SUN_MIN` -0.08, `DAY_SUN_FULL` 0.18, `SEA_SHALLOW_COLOR`, `SEA_DEPTH_METRES` 14, `SEA_LIGHT_NIGHT_BASE` 0.46, `SEA_LIGHT_DAY_BASE` 0.70, `SEA_LIGHT_NIGHT_DIR` 0.14, `SEA_LIGHT_DAY_DIR` 0.38, `SAND_LIGHT_NIGHT_BASE` 0.36, `SAND_LIGHT_DAY_BASE` 0.64, `SAND_LIGHT_NIGHT_DIR` 0.20, `SAND_LIGHT_DAY_DIR` 0.44, `WATER_BOX_LIGHT_NIGHT_BASE` 0.38, `WATER_BOX_LIGHT_DAY_BASE` 0.66, `WATER_BOX_LIGHT_NIGHT_DIR` 0.18, `WATER_BOX_LIGHT_DAY_DIR` 0.42, `UNDERWATER_TINT` | grain, rock/stone blotch, hill light, haze colours, day thresholds, sea/sand/water light and underwater tint; each is emitted into the shader as a named GLSL const |
| Sky | `DISC_CORE_FACTOR` 0.75, `SKY_HORIZON_NIGHT`, `SKY_HORIZON_DAY`, `SKY_ZENITH_NIGHT`, `SKY_ZENITH_DAY`, `SKY_HORIZON_BLEND` 0.16, `SKY_ZENITH_BLEND_MIN` 0.05, `SKY_ZENITH_BLEND_MAX` 0.65, `SUNSET_GLOW_COLOR`, `SUNSET_GLOW_SUN_HEIGHT` 0.30, `SUNSET_GLOW_BAND` 0.30, `SUNSET_GLOW_STRENGTH` 0.55, `SUNSET_GLOW_SIDE_MIN` 0.25, `SUNSET_GLOW_SIDE_MAX` 0.75, `SUN_COLOR`, `MOON_COLOR`, `MOON_DISC_STRENGTH` 0.85, `MOON_GLOW_POWER` 300, `MOON_GLOW_STRENGTH` 0.35, `DISC_HORIZON_MIN` -0.03, `DISC_HORIZON_MAX` 0.03 | disc core factor, horizon/zenith colours and blends, sunset glow, sun/moon colours and moon glow, disc horizon fade |
| Ray march | `MARCH_STEPS` 192, `PROBE_STEPS` 2048, `PROBE_CLEARANCE_CELLS` 3, `PROBE_STEP_CELLS` 0.5 | march step cap, column probe step cap, probe band in level cells, smallest step in level cells |
| Renderer | `CAMERA_FOV_DEGREES` 68, `DISPLAY_ASPECT` 2, `SCREEN_SIZES` 640/960/1280/1920, `SAMPLING_SIZES` 320/480/640/960, `SCREEN_SIZE_DEFAULT` 2, `SAMPLING_SIZE_DEFAULT` 2, `HEIGHT_MAP_CHECK_TOLERANCE_METRES` 0.25, `HUD_UPDATE_MS` 400, `MESSAGE_MS` 2400, `HINT_MS` 5200, `MOVE_GUARD_METRES` 2, `MOVE_GUARD_SPEED` 20 | camera field of view, direct 2:1 screen and sampling resolutions, height map self-check tolerance, HUD and message timings, player move guard |
| Timing | `SIM_FIXED_STEP` 1/60, `FRAME_MAX_DT` 0.1 | fixed simulation step, largest step one frame may advance |
| Materials | `AIR` 0, `SOIL` 1, `GRASS` 2, `STONE` 3, `ROCK` 4, `SAND` 5, `SNOW` 6, `GRASS_DRY` 7, `GRASS_LUSH` 8, `GRAVEL` 9, `MUD` 10, `MOSS` 11, `SWAMP_MUD` 12, `SWAMP_MOSS` 13 | material ids |
| Colors | `GRASS_COLOR` `0x307829`, `GRASS_DRY_COLOR` `0x5f8a36`, `GRASS_LUSH_COLOR` `0x1f5a23`, `SOIL_COLOR` `0x634024`, `STONE_COLOR` `0x707378`, `ROCK_COLOR` `0x716b61`, `SAND_COLOR` `0xd8c48f`, `SNOW_COLOR` `0xe8eef4`, `GRAVEL_COLOR` `0x8a8375`, `MUD_COLOR` `0x5a4733`, `MOSS_COLOR` `0x4f6b3a`, `SWAMP_MUD_COLOR` `0x261d16`, `SWAMP_MOSS_COLOR` `0x1b3a1e`, `PLACE_COLOR` `0xc98a4b` | sRGB boxel colors |
| Layers | `SOIL_DEPTH_METRES` 0.10 -> `SOIL_DEPTH` 10, `ROCK_DEPTH_METRES` 0.20 -> `ROCK_DEPTH` 20 | metre depths converted once with `PLANCK_METRES` to boxels under a soft top / under a rock top before stone |
| Surface rule | `SLOPE_SAMPLE_METRES` 0.35, `BIOME_SLOTS` 13 material slots (grass x3, lush x2, dry x2, gravel, mud, moss, sand, snow, rock), `TONE_PATCH_DRY` 0.45, `TONE_PATCH_LUSH` -0.50, `SWAMP_MUD_HEIGHT` 0.10 | biome slot table and thresholds of the surface material rule |
| Terrain | `TERRAIN_SEED` `'QuiverGL-64'` | default seed text |
| Swamp | `SWAMP_X` -60, `SWAMP_Z` 30, `SWAMP_RADIUS_METRES` 20, `SWAMP_EDGE_METRES` 10, `SWAMP_LEVEL_METRES` -0.03, `SWAMP_RELIEF_METRES` 0.34, `SWAMP_NOISE_FREQUENCY` 0.22, `SWAMP_NOISE_OFFSET_X` 7.3, `SWAMP_NOISE_OFFSET_Z` -3.9 | swamp basin centre, flat floor radius, blend ring width, floor height bias, floor relief, floor bump noise frequency and offsets |
| Datum | `SEA_LEVEL_METRES` 0, `WORLD_FLOOR_METRES` -100, `WORLD_TOP_METRES` 100 | sea surface elevation, elevation of boxel row 0 for the seeded world, highest elevation for edits and flight |
| Streamer | `TILE_CELL_METRES` 0.64 -> `TILE_CELLS` 64, `STREAM_WINDOW` 8, `STREAM_BUDGET` 8, `STREAM_CACHE` 512, `STREAM_PREFETCH` 4 | tile edge in metres converted once to cells, window edge, builds per step, cache size, prefetch ring depth |
| Edits | `EDIT_BOX_CAPACITY` 2048, `BRUSH_MAX` 32 | GPU Mixel capacity and largest block edge for the engine edit tools |
| Player | `EYE` 1.65, `FOOT_RADIUS` 0.25, `HEAD` 0.15, `WALK_SPEED` 6, `FLY_SPEED` 14, `GRAVITY` 9.81, `JUMP_SPEED` 5.2, `STEP_UP` 0.45 | movement numbers in metres and seconds |
| Player sampling | `PLAYER_FIXED_STEP` (from `SIM_FIXED_STEP`), `PLAYER_FOOT_STEP_METRES`, `PLAYER_MOVE_STEP_METRES`, `PLAYER_LOOK_SENSITIVITY`, `PLAYER_TURN_SPEED`, `PLAYER_TILT_SPEED`, `PLAYER_PITCH_LIMIT`, `PLAYER_FLY_RISE_SPEED`, `PLAYER_GROUND_TOLERANCE_METRES`, `PLAYER_AIR_STEP_SLOP_METRES` | sampling, movement substep, look, pitch limit and ground tolerance |
| Simulation and keys | `SIM_FIXED_STEP` 1/60, `BOXEL_CELL_BOXELS` 8, `BOXEL_KEY_BIAS` 65536, `WATER_COLUMN_KEY_BIAS` 16777216, `SEA_CELL_KEY_BIAS` 32768, `WORLD_RAYCAST_MAX_METRES` 10, `WORLD_BLOCK_MAX_BOXELS` 256 | shared fixed step, hash cell edge and key ranges, world ray and edit limits |
| Home | `HOME_X` 4, `HOME_Z` -4, `HOME_YAW` 3.67, `HOME_PITCH` -0.16 | start column and look on the lush rise, in a lush grass biome |

Physical sizes are named in metres and converted once to boxels with `PLANCK_METRES` (`SOIL_DEPTH_METRES`, `ROCK_DEPTH_METRES`, `WATER_CELL_METRES`, `WATER_PRESSURE_LAYER_METRES`, `TILE_CELL_METRES`, `SEA_CELL_METRES`, `SEA_PATCH_METRES`, `SEA_PATCH_DEPTH_METRES`, `SEA_PATCH_CLEAR_METRES`, `SEA_PATCH_CLEAR_UP_METRES`). Solver limits, epsilons and wake coefficients such as `WATER_MAX_RESIDUAL`, `WATER_COHESION_MAX_MOVES`, `WATER_FREE_SURFACE_SCAN_LAYERS`, `SEA_CELL_SAMPLES`, `WAKE_PUSH_VELOCITY_FACTOR` are also defined only in `boxel-spec.js` and imported by the systems; systems read `world.planck` for runtime metre-to-boxel conversion.

Helpers: `materialColor(material)` maps a material id to its boxel color (0 for air or an unknown id); `colorRgb(color)` splits a `0xRRGGBB` color into three channels in `[0, 1]`.

### 3.2 Stage 1 — Curve (`terrain-curve.js`)

**Curve record.** Any record with this interface defines solidity:

| Field | Type | Meaning |
| --- | --- | --- |
| `heightMetres(x, z)` | function -> number | curve height in metres at world metres `(x, z)` |
| `tone(x, z)` | optional function -> number | grass-tone noise in `[-1, 1]`; positive is drier, negative is lusher |
| `biome(x, z)` | optional function -> number | biome slot index in `[0, BIOME_SLOTS.length)` for the ~1 km² biome cell at `(x, z)` |
| `glsl()` | function -> string | GLSL defining `float terrainHeight(vec2 p)` and, when they exist, `float curveTone(vec2 p)` and `float curveBiome(vec2 p)` |
| `slopeBound` | number >= 0 | proven upper bound of `|grad height|` in metres per metre |
| `marchSlope` | optional number | slope the ray marcher steps with; defaults to `slopeBound` |
| `floorMetres` | optional number | elevation in metres of boxel row 0; defaults to 0 |
| `hasTone` | optional boolean | true when `tone` exists (helpers read `typeof tone === 'function'`) |

`normalizeCurve(curve)` validates the three required members and returns the record unchanged. `curveMarchSlope(curve)` returns `marchSlope` when finite, else `slopeBound`. `curveHasTone(curve)` tests for a tone function; `curveHasBiome(curve)` tests for a biome function.

**Seeded curve.** `createSeededCurve(options)` validates its numbers and returns a frozen record with these data fields: `kind: 'seeded-curve'`, `seed`, `hash` (FNV-1a of the seed text), `octaves`, `ridges`, `shelf` (wave data `{weight, phase, kx, kz}`), `shelfMetres`, `shelfBias`, `shelfNear`, `shelfFar`, `shelfAnchorX`, `shelfAnchorZ`, `swamp` (data `{x, z, radius, edge, level, relief, frequency, offsetX, offsetZ}`), `floorMetres`, `base`, `toneFrequency`, `toneOffsetX`, `toneOffsetZ`, `biomeCellMetres`, `biomeJitter`, `biomeOffsetX`, `biomeOffsetZ`, `slopeBound`, `marchSlope`, `hasTone: true`, `hasBiome: true`. Its methods delegate to the pure functions `curveHeightMetres`, `curveShelf`, `curveShelfMetres`, `curveSwampMask`, `curveSwampHeight`, `curveTone`, `curveBiome`, `curveLattice`, `curveNoise` and `curveGlsl`, which read only that data:

```
terrain(x, z) = base + sum over octaves  amplitude * noise(x * frequency, z * frequency)
                     + sum over ridges   amplitude * (1 - |noise(x * frequency + offsetX, z * frequency + offsetZ)|)
                     + shelfMetres * smoothstep(shelfNear, shelfFar, dist((x, z), anchor))
                                   * (shelf(x, z) - shelfBias)
height(x, z)  = mix(terrain(x, z), swampHeight(x, z), swampMask(x, z))
swampMask(x, z)   = 1 - smoothstep(radius, radius + edge, dist((x, z), (swampX, swampZ)))
swampHeight(x, z) = level + relief * noise(x * frequency + offsetX, z * frequency + offsetZ)
shelf(x, z)  = sum over shelf waves  weight * cos(x * kx + z * kz + phase)
tone(x, z)   = noise(x * toneFrequency + toneOffsetX, z * toneFrequency + toneOffsetZ)
biome(x, z)  = slot from the hash of the nearest jittered cell point; nearest of the 3 x 3 cells around (x, z), jitter from the lattice hash, slot in [0, BIOME_SLOTS.length)
noise(x, z)  = smoothstep-interpolated value noise on the integer lattice from the seed hash
lattice(ix, iz) in [-1, 1)
```

Defaults (`DEFAULT_CURVE`): base 7.22 m; octaves `(0.014, 5.6) (0.036, 3.2) (0.095, 1.6) (0.26, 0.5)` (frequency cycles/m, amplitude m) for 70 m landforms, 28 m hills, 10 m hills and 4 m bumps; one ridge `(0.04, 3.6)` at offset `(13.7, 5.1)` for 25 m sharp crests; tone frequency 0.085 with offset `(31.4, -17.2)`; biome cells `CURVE_BIOME_CELL_METRES` 1000 m wide with `CURVE_BIOME_JITTER` 0.7 and grid offset `(1.343, 1.301)` in cells (jittered Voronoi cells of about 1 km², one biome slot each; the home cell is lush grass); floor -100 m. The **shelf** adds three smooth cosine swells (`CURVE_SHELF`: wavelength 420/250/140 m, angle 0.42/1.95/2.85 rad, weight 0.55/0.30/0.15, phase 0/1.7/4.1) with `CURVE_SHELF_METRES` 90 m and `CURVE_SHELF_BIAS` 0.1 (the shift is `shelfMetres * w * (shelf - shelfBias)`), anchored at home (`HOME_X`, `HOME_Z`) and faded in from `CURVE_SHELF_NEAR_METRES` (60 m) to `CURVE_SHELF_FAR_METRES` (200 m). Because the shelf is 0 within 60 m of home, the hills near home keep the earlier height and shape (home rise 8.05 m). Far from home the terrain spans about -100 m to +100 m: about half the world is sea below 0 m and half is land above 0 m. The **swamp** (`SWAMP_X` -60, `SWAMP_Z` 30) pulls a disk of `SWAMP_RADIUS_METRES` 20 m to a bumpy floor of `SWAMP_LEVEL_METRES` -0.03 m plus `SWAMP_RELIEF_METRES` 0.34 m times value noise (frequency 0.22, offsets 7.3 and -3.9, about 4.5 m bumps), and blends it into the hills over a ring of `SWAMP_EDGE_METRES` 10 m. On the flat floor about half the columns are land and half are shallow sea water up to 5 boxels deep.

**Slope bounds.** Value noise changes by at most 2 per cell and smoothstep has slope at most 1.5 per axis, so `|d noise / dx| <= 3` per octave and a ridge `1 - |noise|` has the same bound. The shelf adds its swell slopes `shelfMetres * sum(weight * |k|)` and the fade-in window (`|shelf - shelfBias| <= 2` for a bias in [-1, 1], smoothstep slope at most `1.5 / (far - near)`). The swamp adds `swampBound = diffBound * 1.5 / edge + 3 * frequency * relief`: the blend mask has gradient at most `1.5 / edge`, the bump noise has gradient at most `3 * frequency * relief`, and `diffBound` is the largest `|terrain - swampHeight|` sampled over the blend zone on a `CURVE_SWAMP_BOUND_SAMPLE_METRES` (0.5 m) grid plus the Lipschitz distance to the nearest sample. `slopeBound = (3 * sqrt(2) * sum(amplitude * frequency) + shelfMetres * (sum(weight * |k|) + 3 / (far - near))) * 1.02 + 0.002 + swampBound * 1.02` (about 8.87 m/m for the default). `marchSlope = slopeBound * 0.5` (about 4.44 m/m) is the tighter step slope for the ray marcher; measured slopes over the seeded world stay below 2.5, so the bound is proven and the step slope has a margin.

**GLSL twin.** `curveGlsl(curve)` emits the integer lattice hash with the same 32-bit seed hash, `curveNoise`, `terrainHeight`, `curveTone` and `curveBiome` as GLSL source, so the GPU evaluates the same numbers as the CPU. For a curve with a swamp it also emits `terrainSwampMask` and `terrainSwampHeight` and blends the floor into `terrainHeight` with `mix`.

**Custom curve.** Pass any plain record, for example:

```js
const ramp = {
  slopeBound: 0.1,
  heightMetres: (x, z) => 8 + 0.1 * x + 0.02 * z,
  glsl: () => 'float terrainHeight(vec2 p) { return 8.0 + 0.1 * p.x + 0.02 * p.y; }'
};
const field = createTerrainField(PLANCK_METRES, ramp);
```

A curve without `tone` gets a flat tone in the surface rule and in GLSL; a curve without `biome` gets biome slot 0 (`GRASS`), so its gentle ground is grass.

### 3.3 Stage 2 — Field (`terrain-field.js`)

**Field record.** `createTerrainField(planck = PLANCK_METRES, curve = DEFAULT_CURVE)` returns a frozen record `{kind: 'terrain-field', planck, curve, floorMetres, slopeBound, marchSlope, hasTone}`. `DEFAULT_FIELD` is the shared record at `PLANCK_METRES` with the seeded curve (floor -100 m). `isTerrainField(value)` tests the record. The field contains no boxels and no caches.

**Height rule.** `fieldHeightMetres(field, wx, wz)` evaluates the curve at the fine column centre `((wx + 0.5) * P, (wz + 0.5) * P)`. `fieldHeightBoxels` rounds `(height - floorMetres) / P` with `floor(x + 0.5)` and clamps at 0; `fieldColumnTop` is `heightBoxels - 1`; `fieldColumnTopMetres` is `heightBoxels * P + floorMetres`.

**Sea rule.** `fieldSeaLevelBoxels(field)` is `round((SEA_LEVEL_METRES - floorMetres) / P)` (10000 for the seeded field at 1 cm; 0 for custom curves with floor 0, so they have no sea). `fieldSeaAt(field, wx, wy, wz)` is true when `0 <= wy < seaLevelBoxels` and `wy >= heightBoxels`: the sea fills every boxel row from the terrain top up to the row below sea level, in every column under water. `fieldSeaDepthMetres(field, wx, wz)` is `max(0, SEA_LEVEL_METRES - fieldColumnTopMetres)` (0 on land). These rules are pure and do not read edits or `BoxelWater`.

**Surface rule.** `fieldSurfaceMaterial(field, x, z)`:

| Order | Test | Material |
| --- | --- | --- |
| 1 | inside the swamp (`dist((x, z), (swamp.x, swamp.z)) <= swamp.radius + swamp.edge`; seeded curve only) and `h <= SWAMP_MUD_HEIGHT` (0.10 m) | `SWAMP_MUD` (almost black brown flooded mud) |
| 2 | inside the swamp | `SWAMP_MOSS` (dark green moss) |
| 3 | `BIOME_SLOTS[biome(x, z)]` is `GRAVEL`, `MUD`, `MOSS`, `SAND`, `SNOW` or `ROCK` | that material for the whole biome cell |
| 4 | grass biome (`GRASS`, `GRASS_DRY` or `GRASS_LUSH`) with `tone(x, z) > TONE_PATCH_DRY` (0.45) | `GRASS_DRY` (dry grass patch) |
| 5 | grass biome with `tone(x, z) < TONE_PATCH_LUSH` (-0.50) | `GRASS_LUSH` (lush grass patch) |
| 6 | grass biome otherwise | the biome's own grass material (`GRASS`, `GRASS_DRY` or `GRASS_LUSH`) |

`biome(x, z)` is the biome slot index of the ~1 km² cell that holds `(x, z)`; `biomeMaterialFor(slot)` maps it to the material id `BIOME_SLOTS[slot]` (an unknown slot is grass). A curve without a tone uses `tone = 0`; a curve without a biome lookup uses slot 0 (`GRASS`). Tone patches are small regions inside a grass biome, so each grass biome keeps its own tone over most of its cell. The swamp test uses the curve's `swamp` data, so a custom curve without a swamp skips it; the swamp materials use the normal soil and stone layers below the top.

**Layer rule.** `layerMaterial(surface, depth, level)`:

| `depth` below the top | Rock top | Any other top |
| --- | --- | --- |
| 0 | `ROCK` | surface material |
| 1 .. `ROCK_DEPTH >> level` (20 at level 0) | `ROCK` | - |
| 1 .. `SOIL_DEPTH >> level` (10 at level 0) | - | `SOIL` |
| deeper | `STONE` | `STONE` |

At coarse levels the thin bands average away by the integer shift `>> level`: at level 1 the soil band is gone and the rock band is one cell, and at level 2 both bands are gone.

**Color rule.** `fieldMaterialAt(field, wx, wy, wz)` computes `depth = fieldColumnTop - wy`; negative depth is air, depth 0 is the surface material, deeper is the layer rule. `fieldColorAt` maps that to the boxel color (`0` for air) through `materialColor`. `fieldSolidAt` is `color !== 0`. `fieldSurfaceAt(field, wx, wz)` is the surface rule at a fine column centre. `fieldGradient(field, x, z, h0)` returns `[d h / dx, d h / dz]`.

**GLSL twin.** `fieldGlsl(field)` returns the curve GLSL (plus a flat `curveTone` and `curveBiome` for a curve without them), the color and depth constants, `biomeMaterial(slot)`, `surfaceMaterial(vec2 p, float h)`, `layerColor(surface, depth, level)` and `baseColor(ivec3 c)`. The shader must define `P` (the Planck edge) and include the field GLSL after its uniforms. `baseColor` returns the color of a fine boxel at elevation `FLOOR + c.y * P` (0 for air, stone below boxel row 0). The constant `FLOOR` carries the floor datum to the shader; the sea is drawn from the water snapshot, so the field GLSL has no sea plane or sea volume constants.

### 3.4 Stage 3 — Tile (`boxel-tile.js`)

**Tile record.** `buildTile(field, {level = 0, tx = 0, tz = 0, cells = TILE_CELLS})` returns a frozen record:

| Field | Meaning |
| --- | --- |
| `kind`, `key` | `'boxel-tile'`; `key = tx + ',' + tz` (`tileKey(tx, tz)`) |
| `level`, `tx`, `tz`, `cells`, `planck` | level of detail, tile coordinates, columns per edge, fine Planck edge |
| `cellBoxels`, `cellMetres` | `1 << level` fine Plancks per cell edge; edge in metres |
| `originX`, `originZ` | fine Planck coordinates of the first column: `tx * cells * cellBoxels` |
| `sizeBoxels`, `sizeMetres` | tile edge in fine Plancks and metres |
| `heights` | `Int32Array(cells * cells)`: solid coarse cells per column, index `lx + cells * lz` |
| `solidCells`, `solidBoxels` | sum of `heights`; times `cellBoxels^3` |
| `soilCells`, `rockCells` | `SOIL_DEPTH >> level`, `ROCK_DEPTH >> level` |

**Build rule.** Column `(lx, lz)` has its centre at `((origin + (lx + 0.5) * S) * P)` and gets `max(0, floor((curveHeight(centre) - floorMetres) / cellMetres + 0.5))` solid coarse cells stacked from boxel row 0. The tile record carries `floorMetres` and `tileColumnTopMetres` adds it, so heights are elevations. The same field curve that answers `fieldHeightBoxels` answers the tile, at the tile's level.

**Pure derivations.** All take the field record first; the tile holds no derived data:

| Function | Answer |
| --- | --- |
| `tileSurface(field, tile)` | `Uint8Array(cells * cells)` surface material per column from `fieldSurfaceMaterial` at the cell centre |
| `tileSurfaceAtCell(field, tile, lx, lz)` | surface material of one coarse column |
| `tileMaterialAtCell`, `tileColorAtCell` | material id / boxel color of coarse cell `(lx, cy, lz)` (air above, surface at the top cell, layer rule below) |
| `tileMaterialAt`, `tileColorAt`, `tileSolidAt` | same for a fine boxel `(wx, wy, wz)` inside the tile |
| `tileColumnTop`, `tileColumnTopMetres` | highest solid fine boxel / top height in metres of column `(wx, wz)` |
| `tileContains`, `tileCellX`, `tileCellZ` | tile geometry queries |
| `tileMixels(field, tile)` | greedy disjoint `Mixel[]` in fine Planck coordinates |

**Mixel packing.** `tileMixels` covers every solid boxel of the tile exactly once and no air boxel. It treats the whole solid heightfield as one shape, so Mixels grow as large as the tile geometry allows:

1. Columns are visited from the lowest top upward. At the lowest unfilled boxel of a column, grow an X run of columns with the same fill level, raise it in Y while every column of the run is solid and free (down to the lowest unfilled boxel as the limit), then extend the run along Z.
2. Layer boundaries and colour changes do not stop a Mixel. One tall Mixel can cover grass, soil, rock and stone.
3. Emit one picked `color` per Mixel: the top boxel color of its first column. The Mixel is merged geometry only; the renderer draws the material base colour of the boxel it hits and one random brightness for that hit boxel (`hashCell` at its cell and level).

**Invariants.** `sum(w * h * l) == tile.solidBoxels`; no boxel is covered twice; every Mixel bounds only solid boxels; every Mixel color is a terrain boxel colour picked from its top boxel; coarse Mixels keep coordinates on multiples of `cellBoxels`; the result is a pure function of `(field, tile)`.

### 3.5 Stage 4 — Streamer (`boxel-streamer.js`)

**Streamer record.** `createStreamer(field, {level = 0, tileCells = TILE_CELLS, window = STREAM_WINDOW, budget = STREAM_BUDGET, cacheLimit = STREAM_CACHE, prefetch = STREAM_PREFETCH})` validates its arguments and returns a frozen record:

| Field | Meaning |
| --- | --- |
| `kind`, `field` | `'boxel-streamer'`; the field record tiles are built from |
| `level`, `tileCells`, `window`, `budget`, `cacheLimit`, `prefetch` | configuration |
| `tileBoxels`, `tileMetres` | `tileCells << level`; edge in metres (`tileBoxels * field.planck`) |
| `center` | `{x, z}` of the last step, or `null` before the first step |
| `tiles` | `Map(tileKey -> tile record)`: the loaded window |
| `cache` | `Map(tileKey -> tile record)`: built tiles kept for reuse, oldest first |
| `wanted` | `Set(tileKey)` around `center` |
| `pending` | frozen array of `{tx, tz, key, distance}`, nearest first |
| `version` | increments whenever the loaded tile set changes |
| `boxelCount` | solid fine boxels in the loaded tiles |
| `cacheHits`, `builds` | tiles installed from the cache; tiles built from the curve |

**Step reducer.** `stepStreamer(streamer, x, z)` returns `{streamer: next, events}` and does not change the input record. The next record shares tile records with the old one. One step, in order:

1. **Window.** Centre a `window x window` square of tile columns on the focus tile. A wanted tile already in the cache is deleted from the cache and installed at once (`cacheHits++`). A wanted tile already loaded stays. Every other wanted tile becomes a pending job with squared distance `dx^2 + dz^2`.
2. **Build.** Sort pending jobs by distance, then `tz`, then `tx`. Build missing tiles nearest-first with `buildTile(field, ...)` while `built < budget`.
3. **Retire.** Every loaded tile outside the wanted window leaves the window at once, is removed from `boxelCount`, goes into the cache (the oldest cache entry is dropped past `cacheLimit`; `cacheLimit = 0` disables the cache) and bumps `version`.
4. **Prefetch.** With `prefetch > 0` and budget left, collect tiles in the square band of `prefetch` tiles around the window that are neither loaded nor cached, sort them by distance to the window (then `tz`, `tx`), and build them into the cache while budget remains.

**Events.** `events` is a frozen record:

| Field | Meaning |
| --- | --- |
| `changed` | true when `version` moved: the loaded tile set changed |
| `added` | frozen tile keys installed in the window this step (built or cached) |
| `removed` | frozen tile keys retired from the window this step |
| `built` | window tiles built from the curve |
| `prefetched` | ring tiles built into the cache |
| `cacheHits` | window tiles installed from the cache |

**Queries.** `streamerTileCoord(streamer, x, z)` gives the tile column of world metres. `streamerTileAt(streamer, wx, wz)` finds the loaded tile by floor division on `tileBoxels` (no scan). `streamerColumnTop`, `streamerColumnTopMetres`, `streamerColorAt` answer from that tile through the stage-3 functions, or `undefined` outside the window. `streamerMixels(streamer)` concatenates `tileMixels` of every loaded tile.

**Invariants.**

- Loaded size never exceeds `window * window`; every loaded tile is inside the window around the last focus.
- Cache size never exceeds `cacheLimit`; cache order is oldest first.
- `events.changed == (next.version != streamer.version)` and `next.version - streamer.version == events.added.length + events.removed.length`.
- `next.boxelCount == sum(tile.solidBoxels for tile in next.tiles)`; `next.pending.length == 0` when the window is loaded.
- Stepping the same record with the same focus twice gives equal tiles and events; the input record keeps its old `version`, `tiles`, `pending` and `center`.
- Every tile key is in `tiles` or `cache` or neither; it is never in both.

## 4. OOP consumer layer

| Class | Module | Owns | Reads | Main members |
| --- | --- | --- | --- | --- |
| `BoxelWorld` | `engine/boxel/boxel-world.js` | `planck`, `field`, `store` (one `BoxelStore`), `edits`, `streamer` state, `floorMetres`, `topMetres`, `maxBoxelY` | field and streamer records through pure functions; solid boxels through `store` | `colorAt`, `solidAt`, `columnTop`, `columnTopMetres`, `setVoxel`, `setBlock`, `raycast`, `setStreamer`, `editCount` |
| `BoxelStore`, `Boxel`, `Mixel` | `engine/boxel/boxel-store.js` | all boxel records of every kind, coarse indexes, identity, overlap, add/remove/cut/merge | none | `add`, `addWater`, `addSand`, `removeBox`, `cutBox`, `mergeNeighbors`, `waterAt`, `seaAt`, `sandAt`, `solidMixels` |
| `BoxelEdits`, `Mixel` | `engine/boxel/boxel-edits.js` | edit capacity, revision; delegates solid boxels and mixel merge to `store` | the world store | `set`, `colorAt`, `column`, `mixels`, `pack`, `count` |
| `BoxelWater` | `engine/boxel/boxel-water.js` | water solver state over the store's water boxels: patches, motion, pressure, residuals, sea boxes, ocean patch, snapshot | the world store, `world.planck`, spec constants | `addBox`, `cutBox`, `mergeNeighbors`, `waterAt`, `step`, `rebuildSea`, `updateOcean`, `renderSnapshot`, `units`, `revision` |
| `BoxelSand` | `engine/boxel/boxel-sand.js` | sand solver state over the store's sand boxels: sleep flag, quiet count, fixed-step remainder, revision, tick | the world store, `world.planck`, spec constants | `addBox`, `step`, `wake`, `units`, `count`, `boxes`, `asleep`, `revision` |
| `BoxelPlayer` | `engine/boxel/boxel-player.js` | position, feet, yaw, pitch, velocity, mode | `world.columnTopMetres`, `world.floorMetres`, `world.topMetres` | `home`, `floor`, `look`, `jump`, `flight`, `step`, `advance`, `minFeet`, `maxFeet` |
| `BoxelDayNight` | `engine/boxel/boxel-day-night.js` | local clock, day/night phase, sun and moon directions | spec constants; local `new Date()` or an injected `now` | `phase`, `clock`, `sun`, `moon`, `sky` |
| `BoxelWeather` | `engine/boxel/boxel-weather.js` | rain and snow amounts, particle time | terrain field surface materials through `weatherTargetFor`; spec constants | `weatherTargetFor`, `update`, `state`, `reset` |
| `Controls` | `engine/play/controls.js` | bound listeners, keys, joystick, drag state | DOM events | `attach`, `dispose`, `input` |
| `BoxelRenderer` | `game/boxel-renderer.js` | WebGL2 context, programs, uniforms, quality, water/sand uniform staging, baked camera height map | field record and `fieldGlsl(field)`; optional frozen water render snapshot (water, sea and sand boxes) | `resize`, `render` |

`BoxelRenderer` picks the probe cell size from `lodLevel(t) = clamp(floor(t / LOD_STEP), 0, LEVELS - 1)`: each level covers one fixed band of `LOD_LEVEL_METRES` (15 m) of distance and its cell edge is `2^k` Plancks, so level 0 probes true 1 cm boxels up to 15 m and levels 1 to 3 probe 2 cm, 4 cm and 8 cm cells in 15 m bands up to the 60 m view edge. The blur (`pixelBlur(t) = smoothstep(BLUR, VIEW, t)`) lives in the one main pass, which draws into a sampling buffer (`SAMPLING_SIZES` long side, short side = long / `DISPLAY_ASPECT`): a linear blit then copies it to the canvas (`SCREEN_SIZES` long side). The frame turns with the screen orientation: 2:1 wide in landscape, 1:2 tall in portrait, and `CAMERA_FOV_DEGREES` spans the short side in both. There is no alpha mask and no separate blur program; the sampling and screen resolutions are direct settings, cycled by the HUD Screen and Sample buttons. Terrain, water and sand colours share the same grain fade (to 0 at full blur) and the same normalized haze amount: `hazeAmount(t) = clamp((t - HAZE_START) / (HAZE_END - HAZE_START), 0, 1)`, and `mix(colour, hazeColour(), hazeAmount(t))` lerps into haze. Haze starts at `HAZE_START_METRES` (two thirds of the view) and is complete at `HAZE_METRES`, 2 m before the view edge (40 m and 58 m at the 60 m view); blur and haze distances follow `VIEW_METRES`. `BoxelDayNight.sky()` gives the local-clock phase and unit sun direction, passed to `render(pose, water, sky)` as `uSun` (with no sky state the shader uses the noon sun). `dayAmount() = smoothstep(-0.08, 0.18, uSun.y)` blends the night and day sky and haze palettes, `lightDir() = normalize(mix(-uSun, uSun, dayAmount()))` lights hills, sea, water and sand from the sun by day and the moon by night, and the sky draws a sun disc along `uSun` and a moon disc along `-uSun` with a warm dawn/dusk glow near the sun side of the horizon.
| `BoxelSandbox` | `game/boxel-sandbox.js` | DOM elements, world, streamer state, water state (ocean patch, sea), sand state, renderer, player, controls, timing | all of the above | `start`, `mount`, `advance`, `frame`, `updateHud`, `goHome`, `updateFly`, `message` |

`startBoxelSandbox(app)` creates `new BoxelSandbox(app).start()` and returns the instance.

### 4.1 Lookup order in `BoxelWorld`

```
colorAt(wx, wy, wz):
  1. edits.colorAt(wx, wy, wz)                     stored edit wins (0 is a dug hole)
  2. streamerColorAt(streamer, wx, wy, wz)         loaded streamed tile, if the column is in the window
  3. fieldColorAt(field, wx, wy, wz)               field rule for every other column
```

`columnTop(wx, wz)` starts from the streamed tile top or the field top, raises it for any placed edit in the column, then lowers it past dug boxels. `columnTopMetres(wx, wz)` is `(columnTop + 1) * planck + floorMetres`. `setVoxel` compares with the field color and stores the edit only when it differs; `setBlock` calls `setVoxel` for an `n x n x n` cube; `raycast` walks the fine grid with a boxel DDA at `world.planck` (converting origin y with `floorMetres` first) and reads `colorAt`. Edits reach from boxel row 0 (the floor) up to `maxBoxelY` (100 m). `BoxelPlayer.minFeet` is the floor and `maxFeet` is the top.

### 4.2 Renderer

`new BoxelRenderer({canvas, world})` accepts a `BoxelWorld` (it reads `world.field`) or a field record. The fragment shader is built once: `boxelFragmentSource(field)` injects `fieldGlsl(field)` (the GLSL twin of stages 1 and 2) and uses `field.marchSlope`; the renderer never reads streamed tiles, edits or any CPU boxel array. `render(pose, water, sky, weather)` also reads one frozen water render snapshot (docs/WATER.md, W1): up to `WATER_RENDER_BOXES` water boxes, tested with a slab test before the terrain hit; with no snapshot the water test is skipped, with no sky state the shader uses the noon sun, and with no weather state the shader draws no particles. One ray per sampling pixel:

0. **Baked camera height map:** the renderer compiles a small bake program from `boxelHeightBakeSource(field)` (`field.curve.glsl()`) and fills a `HEIGHT_MAP_TEXELS` square RGBA8 texture with each texel storing the `terrainHeight` at its centre (`HEIGHT_MAP_TEXEL_METRES`, 0.164 m at the 60 m view) as a 16-bit fixed-point value packed in the red and green bytes. The value is scaled over `HEIGHT_MAP_SPAN_METRES` (232 m, from `HEIGHT_MAP_LOW_METRES` -116 m to `HEIGHT_MAP_HIGH_METRES` 116 m; one step is 3.5 mm). RGBA8 texels and `texelFetch` work on every WebGL2 device, so the map needs no float render target and no float filtering. The map is centred on the camera position snapped to `HEIGHT_MAP_REBAKE_METRES` (32 m); its side `HEIGHT_MAP_METRES` is twice the view plus one re-bake step and `HEIGHT_MAP_VIEW_MARGIN_METRES` (8 m) per side (168 m at 60 m), so half its side covers `VIEW_METRES`, half a snap step and one `SLOPE_SAMPLE_METRES`. The shader's `heightAt(p)` decodes the four nearest texels and filters them by hand when the uniform says the map is valid and `p` is inside it, and calls the analytic `terrainHeight(p)` outside or when no valid map exists. After each bake the renderer reads back five texels and compares them with the CPU curve `heightMetres`; any mismatch or GL error marks the map broken and the analytic curve runs from then on. `marchBase`, `coarseTop`, the hit height and `heightGrad` and the sea depth read `heightAt`; the material rule still reads `curveTone`.

1. `marchBase`: step the smooth curve with clearance-sized steps `(clear - 3 cells) / (SLOPE - rd.y)` that land on the edge of the probe band, at least half a level cell. When the ray is within 3 cells of the smooth surface, `probeBoxels` walks the coarse columns of the current level. If the ray skims along a hillside until the 192-step cap, a catch-all hits the closest column when it is still within the boxel band, so no sky leaks through in thin seams.
2. The hit gets hill light from the gradient, blotchy tone on rock and stone, and only the colour property of the boxel it hits, from the single `layerColor(surface, depth, level)` rule. There are no top or side colour cases and no fine-lookup fallback. One random brightness per hit boxel (`hashCell(hit.cell, hit.level)`) multiplies that material base colour; it fades with distance. The hash has no `sin()` and no float precision dependence, so mobile GPUs keep the grain at large world coordinates just like desktop (a `fract(sin(dot))` hash loses precision there and turns whole tone bands flat). Boxel rows and coarse cells use the `FLOOR` datum (`-100 m` for the seeded field) exactly like the CPU field.
3. **Boxel water, sea and sand:** boxes from the snapshot are converted to world metres with `FLOOR` on y and tested with a slab test before the terrain hit; a hit limits the rest of the list like a terrain hit does. A dynamic water box (`kind: 'water'`, `sea: false`) gets face-shaded `WATER_COLOR` (`0x2a8fb0`). A sea box (`sea: true`, `uWaterMin.w > 0.5`) fills its `SEA_CELL_METRES` cell (48 m, `SEA_CELL_BOXELS` fine boxels) from sea level down to the terrain, so the hit depth `wTop - heightAt(p.xz)` mixes the surface color from shallow teal `(0.33, 0.70, 0.70)` to deep `WATER_COLOR`. A sand box (`kind: 'sand'`, `sea: false`, its own `color`) is carried by `uWaterMax.w > 0.5` as `-color` in `topY` and drawn as an opaque face-shaded box with `colorRgb(int(-wTop + 0.5))`; it is not skipped underwater. When the snapshot says `underwater`, sea boxes are skipped so the sea floor shows, and the final color is multiplied by `(0.30, 0.62, 0.78)` so the view reads as under water while the per-cell grain and the material colours keep their full contrast. The shader has no analytic sea plane or `SEA`/`SEA_BOXES` constants.
4. Every hit keeps one boxel colour and one random brightness, with no top or side cases, no fallback lookup and no texel lookup, with no dark seams. Distance blur grows from `BLUR_METRES` in the same single pass: the per-boxel brightness fades out by `VIEW_METRES`, and the colour lerps into haze by the normalized `hazeAmount(t)` from `HAZE_START_METRES` to `HAZE_METRES`. There is no screen-space filter pass.
5. **Day/night sky and light:** `BoxelDayNight` reads the local clock: one real clock hour is one game day (`DAY_CYCLE_MINUTES` 60), so midnight is at minute 0 of every hour and noon at minute 30; one game hour lasts `GAME_HOUR_MINUTES` (2.5) real minutes. `uSun` is the unit sun direction on an orbit tilted by `SUN_ORBIT_TILT` (0.4 rad): highest at noon, on the horizon at 6:00 and 18:00, below the horizon at midnight. `dayAmount() = smoothstep(DAY_SUN_MIN, DAY_SUN_FULL, uSun.y)` mixes the sky from dark night through a warm sun-side glow near the horizon at dawn and dusk to bright day. It also picks the haze colour (`hazeColour()`: `HAZE` by day, deep blue-grey at night), and the sky draws the sun disc (`SUN_DISC_RADIANS` 0.035) along `uSun` and the moon disc (`MOON_DISC_RADIANS` 0.028) along the opposite direction `-uSun`. `lightDir() = normalize(mix(-uSun, uSun, dayAmount()))` is the sun by day and the moon by night; `hillLight`, `litSea`, `litSand` and `litW` use it and the day amount so the world dims at night. With no sky state the renderer sends the noon sun. Sky, haze, disc, light, sand/sea/water, grain, blotch, ray march and renderer tuning numbers are all spec constants emitted into the shader as named GLSL constants (`HAZE_COLOR`, `SKY_*`, `SUNSET_GLOW_*`, `HILL_LIGHT_*`, `SEA_*`, `SAND_LIGHT_*`, `WATER_BOX_LIGHT_*`, `GRAIN_BRIGHTNESS`, `ROCK_BLOTCH_*`, `MARCH_STEPS`, `PROBE_*`).
6. **Weather particles:** `BoxelWeather` picks the target weather from the surface materials of five samples around the player (the player column plus four `WEATHER_SAMPLE_METRES` 2 m offsets): rain when the majority is swamp mud or swamp moss, snow when the majority is snow ground, otherwise clear. `render(pose, water, sky, weather)` sends the blended `{rain, snow, time}` as `uWeather`. In the same pass, `weatherOverlay` looks at one world-space point on a layer `RAIN_LAYER_METRES` (rain) or `SNOW_LAYER_METRES` (snow) in front of the camera along the pixel ray; hashed cells on that layer hold rain streaks that fall at `RAIN_FALL_METRES_PER_SECOND` with wind drift `RAIN_WIND_METRES_PER_SECOND`, or snow flakes in cells `SNOW_SPAN` tall by `SNOW_CELL` wide: each flake falls at `SNOW_FALL_METRES_PER_SECOND` over `SNOW_FALL_SPAN_METRES` (2.5 s of life) before it recycles at the top of its cell, and drifts with a `SNOW_DRIFT_METRES` sine wobble. Particles are mixed over the finished colour with `RAIN_OPACITY` / `SNOW_OPACITY`, lit by `WEATHER_LIGHT_NIGHT`..`WEATHER_LIGHT_DAY`, and skipped underwater.
7. **Direct display and sampling:** `DISPLAY_ASPECT` is 2, the long side : short side ratio of a phone-style 2:1 frame. `resize` reads the screen orientation (`innerHeight > innerWidth` is portrait): `screenIndex` picks the canvas long side from `SCREEN_SIZES` and `samplingIndex` picks the ray-march buffer long side from `SAMPLING_SIZES`; the short side is long / `DISPLAY_ASPECT`, and width and height swap in portrait (2:1 landscape, 1:2 portrait). The camera field of view `CAMERA_FOV_DEGREES` spans the short side, so the frame turns without cropping the view. `render` draws the heavy shader into an RGBA8 sampling FBO and then blits it with linear filtering to the canvas in one cheap pass (if the FBO is incomplete the heavy pass draws straight to the canvas). `setScreen`, `setSampling`, `cycleScreen` and `cycleSampling` change the settings directly; the HUD Screen and Sample buttons call the cycles and show the size in the current orientation; there is no automatic quality adaptation.

### 4.3 App shell and frame sequence

`BoxelSandbox.start()` mounts the HUD markup, creates `BoxelWorld` (shared `DEFAULT_FIELD`, own `BoxelEdits`), creates the streamer record with `createStreamer(world.field)` and attaches it with `world.setStreamer`, creates the water and sand solvers, `BoxelDayNight`, `BoxelWeather`, renderer and player, wires `Controls` callbacks, returns the player home and starts a recursive `requestAnimationFrame` frame loop: each frame asks for the next frame after it draws, so frames follow the display refresh and the GPU is not flooded with queued frames. The step is capped at `FRAME_MAX_DT` (0.1 s), so a pause or a slow frame cannot cause a huge simulation catch-up.

Each frame:

```
BoxelSandbox.frame(now)
  dt = min(FRAME_MAX_DT, max(0, (now - last) / 1000))   capped at FRAME_MAX_DT
  BoxelSandbox.advance(dt)
    BoxelPlayer.advance(dt, Controls.input())         world.columnTopMetres(...) for ground
    {streamer, events} = stepStreamer(streamer, player.x, player.z)
    streamer = next
    if events.changed: world.setStreamer(streamer)
    water.step(dt, ...)                              BoxelWater over the store
    sand.step(dt)                                    BoxelSand over the store
  weather = weather.update(dt, pose.x, pose.z)      BoxelWeather blend for the terrain under the player
  BoxelRenderer.render(pose, water.renderSnapshot(pose), dayNight.sky(), weather)  field record + snapshot + sky + weather -> shader
  BoxelSandbox.updateHud(now)                          4 Hz HUD plate
```

HUD strings: `XYZ x feet z` (two decimals, elevation in metres; sea level is 0), `${Math.round(world.planck * 100)} cm atomic volumes · ${LOD_LEVELS} LOD · ${VIEW_METRES} m view`, `loaded/window² tiles · boxels boxels · cached cached`, `fps fps`. The 8 x 8 window shows 64/64 tiles when loaded, and the boxel count is in millions (`M` suffix) or billions (`B` suffix). The app shows terrain with its sea and the dynamic ocean patch that reacts to the player: there is no demo pond and no aim dot, preview cube, brush slider or dig and place buttons. Controls: drag to look, W A S D or the joystick to walk, Space or ↑ to jump / rise, F or the Fly button for flight, Home for the home rise.

## 5. End-to-end data flow example

Focus at the home spot `(x, z) = (4, -4)` m with the default spec:

1. **Spec** (`boxel-spec.js`): `TERRAIN_SEED = 'QuiverGL-64'`, `PLANCK_METRES = 0.01`, `TILE_CELL_METRES = 0.64` -> `TILE_CELLS = 64`.
2. **Curve** (`createSeededCurve()`): text seed -> FNV-1a hash -> octave and ridge data -> `heightMetres(0.5, 0.5)` etc. for the home column.
3. **Field** (`createTerrainField()`): at `PLANCK_METRES = 0.01` the home column is about `(wx, wz) = (400, -400)`. `fieldHeightBoxels` derives solid boxels from metres and `world.planck` (elevation 8.05 m on the -100 m floor; row 10000 is sea level). `fieldSurfaceAt` gives material 8 (`GRASS_LUSH`), so `fieldColorAt(field, 400, 10804, -400)` is `0x1f5a23`; below it come `SOIL_DEPTH` soil boxels `0x634024` and then stone `0x707378`.
4. **Tile** (`buildTile(field, {tx: 6, tz: -7})`): tile edge `TILE_CELLS` = 64 fine boxels = 0.64 m at 1 cm (`TILE_CELL_METRES / PLANCK_METRES`); the streamer tile and column keys derive from `world.planck`. `tileColumnTop(tile, 400, -400) = 10804`; `tileSurface` and `tileMixels` derive the material grid and greedy Mixels on demand.
5. **Streamer** (`createStreamer(field)` then `stepStreamer(streamer, 4, -4)`): the focus tile is `(6, -7)`. Ten steps load the full 8 x 8 window: 64 tiles, 0 pending, 16 tiles prefetched into the cache, about 997.0 million solid boxels; each step returned events with the tile keys it added. `streamerColumnTop(streamer, 400, -400)` returns 3804, the same value as the field.
6. **World** (`new BoxelWorld()`): `world.columnTop(400, -400)` after `world.setStreamer(streamer)` reads the streamed tile (3804); `world.setVoxel(400, 3804, -400, 0)` stores an edit and `world.colorAt` returns 0 there.
7. **Renderer**: the camera at the home rise is `(4, 9.73, -4)` (feet 8.08 m + eye 1.65 m). Its shader was built from `fieldGlsl(field)` and samples the baked camera height map; a ray toward the hill reads `heightAt`, `surfaceMaterial` and `layerColor` on the GPU, then draws the colour and random brightness of the hit boxel and the same landscape without reading any tile. Rays that cross the sea plane at 0 m over columns under sea level draw the sea, and a camera below 0 m sees the sea floor with the underwater tint.

## 6. Invariants and tests

| Invariant | Test file | Test |
| --- | --- | --- |
| Planck size, 4 LOD levels of 15 m (60 m view), blur distances | `web/test/boxel/boxel-world.test.js` | "one Planck is a 1 cm atomic volume" |
| LOD levels cover fixed 15 m bands driven by `LOD_LEVELS` and `LOD_LEVEL_METRES`; grain fades BLUR to VIEW | world test | "distance blur and aerial haze are normalized lerps from the distance constants" |
| Camera height map coverage and sampled height with analytic fallback | world test | "the camera height map covers the view and the shader samples it with an analytic fallback" |
| Material -> color table, layers, air 0, CPU/GLSL twin | world test | "terrain layers give solid boxels a color property..." |
| Surface rule comes from the biome cell plus grass tone patches and the swamp over the seeded world; all eleven surfaces appear | world test | "terrain surface materials come from the biome cell, with grass tone patches and the swamp" |
| Biomes are ~1 km² cells that pick one terrain material each and stay compartmentalized; the home cell is lush grass | world test | "biomes are cells of about a square kilometre that pick one terrain material each" |
| Swamp basin: flat floor about sea level, about half water and half land, water at most a few boxels deep, swamp mud and swamp moss ground | world test | "the swamp basin is about half water and half land within a few boxels of the water surface" |
| +/-100 m relief around sea level 0, sea water in every row below sea level down to the terrain, floor datum, sea shader | world test | "terrain spans about -100 m to +100 m around sea level 0..." |
| World edits, base restore, `setBlock`, `Mixel` merge and GPU pack, DDA raycast, player on column tops | world test | the five `BoxelWorld` / `BoxelEdits` / `BoxelPlayer` tests |
| Real-clock day/night: one real hour is one game day, midnight on the hour, noon at half past; moon opposite the sun; shader light flips from sun to moon and haze darkens | `web/test/boxel/boxel-day-night.test.js` | "one real clock hour is one game day: midnight on the hour, noon at half past"; "the sun is high at noon and the moon is its opposite point"; "the shader draws the sun and moon opposite, flips the light at night and darkens the haze" |
| Weather picks rain in the swamp, snow on snow ground, blends over `WEATHER_BLEND_SECONDS` and draws in the one shader pass from `uWeather` | `web/test/boxel/boxel-weather.test.js` | "weather picks rain in the swamp, snow on snow ground and clear elsewhere" |
| Seeded curve determinism, slope bound, step slope, GLSL twin (shelf and swamp), custom curve validation | `web/test/boxel/boxel-streamer.test.js` | "SeededCurve gives seeded random hills and ridges..." |
| Any curve record defines solidity; custom curve gets flat tone; field validation | streamer test | "TerrainField takes any curve as solidity..." |
| Tile heights, surface, layers, colors, big Mixel coverage and layer-spanning boxes at level 0 | streamer test | "BoxelTile gives exact boxel columns and colored greedy Mixels for one tile" |
| Coarse averaging of layers and Mixels at level 1 and 2 | streamer test | "Coarse tiles average boxels into 2^k cells..." |
| Streamer window, budget, cache, prefetch, retire, determinism | streamer test | "BoxelStreamer streams a colored tile window..." |
| World edit > streamed tile > field lookup order, streamed raycast | streamer test | "BoxelWorld uses streamed colored boxel tiles..." |
| Frozen records, no back-references, pure tile derivations | streamer test | "Generator records are frozen data with no back-references..." |
| Pure streamer reducer, events, retired tiles cached, input unchanged | streamer test | "stepStreamer is a pure reducer..." |

Run the boxel tests from `web/`:

```
node --test test/boxel/boxel-world.test.js test/boxel/boxel-streamer.test.js
```

## 7. Change guide

**Where does a change go?**

| Change | Where | Do not |
| --- | --- | --- |
| Retune terrain height, ridges, shelf, seed, tone, biome cells | `terrain-curve.js` constants or `createSeededCurve` options; biome shares in `BIOME_SLOTS` (`boxel-spec.js`) | hard-code a height or biome in the field, tile or shader |
| Retune sea level, floor or top datum | `SEA_LEVEL_METRES`, `WORLD_FLOOR_METRES`, `WORLD_TOP_METRES` in `boxel-spec.js` | assume boxel row 0 is elevation 0 in new code |
| Add or retune a surface material | `boxel-spec.js` (id, color, thresholds), `surfaceMaterialFor` and `fieldGlsl` in `terrain-field.js`, the tests | add a second copy of the rule in the renderer |
| Change the layer bands | `boxel-spec.js` (`SOIL_DEPTH_METRES`, `ROCK_DEPTH_METRES` and derived `SOIL_DEPTH`, `ROCK_DEPTH`), `layerMaterial`, `layerColor` in `fieldGlsl` | update the layer tests and the boxel texture; big Mixel packing no longer stops at layer bands |
| Add a new curve | any record with `heightMetres`, `glsl`, `slopeBound`; see section 3.2 | subclass or extend a stage record |
| Change what a tile stores or derives | `boxel-tile.js` (`buildTile`, pure derivations) | keep a cache on the tile record |
| Change streaming policy (window, budget, cache, prefetch) | `boxel-streamer.js` (`createStreamer` options, `stepStreamer`), keeping its invariants and events | call the world, renderer, DOM or player from the streamer |
| Change the CPU mirror or edit rules | `boxel-world.js`, `boxel-edits.js` | put edit state in the field, tile or streamer |
| Change movement, view, HUD or input | `boxel-player.js`, `boxel-renderer.js`, `boxel-sandbox.js`, `controls.js` | put device or frame state in the pipeline records |

**Adding a material — checklist.** Add the id and color to `boxel-spec.js`, map it in `materialColor`, use it in `surfaceMaterialFor` and in the GLSL `surfaceMaterial` + `layerColor`, update the palette set and surface assertions in the boxel tests, and document it in sections 3.1 and 3.3 here. Keep the CPU and GLSL rules identical.

**Rules of thumb.**

- Generator and streamer code is data in, data out. If a function needs to remember something between calls, that something belongs in the streamer state record or in a consumer class.
- A stage module imports only earlier stage modules and `boxel-edits.js` for the `Mixel` record type.
- Tests assert behavior and invariants; keep the purity and event tests in step with the reducer.

## 8. Performance notes

- Boxels are O(1) from the curve: no 3D array, no chunk volumes, no mesh. The CPU mirror and the GPU shader evaluate the same formula.
- `buildTile` samples one height per column. The surface grid and Mixels are pure functions that only the caller that asks pays for; the app's streamer never pays for Mixels, and the renderer never reads tiles.
- `stepStreamer` copies only the small window/cache maps (at most the window plus cache entries) and shares tile records between states, so a frame with no new tiles costs no tile builds.
- The window is loaded from a reuse cache and prefetched ahead, so walking into new tiles usually installs cached tiles without a build.
- The renderer draws the ray march into a sampling buffer at the chosen sampling resolution, then blits it to the canvas at the chosen screen resolution. Both keep the 2:1 long:short ratio along the screen orientation (2:1 landscape, 1:2 portrait). The distance blur is built into the LOD cell averaging and the grain fade, and the haze is a normalized lerp from `HAZE_START_METRES` to `HAZE_METRES`. There is no full-screen blur pass.
- The renderer is a height-field ray march: a column is one boxel stack under the curve, not a voxel octree. Rays step the height and probe only the boxes of the current level.
- Ray steps, boxel columns and gradients sample the baked camera height map (`heightAt`) instead of evaluating the curve noise: one 1024 x 1024 RGBA8 texture (4 MB) of 16-bit packed heights baked in one pass when the camera crosses a 32 m snap cell. Each sample fetches the four nearest texels and filters them by hand. The analytic curve runs only to bake the map, outside it, or when the baked map fails its self-check against the CPU curve. The map side follows `VIEW_METRES` (168 m at the 60 m view, with 8 m margin per side beyond the view and half a snap step); its texel edge is `HEIGHT_MAP_METRES / HEIGHT_MAP_TEXELS` (0.164 m at 60 m).
- Sampling resolution (ray-march pixels) and screen resolution (canvas pixels) are direct 2:1 presets (`SAMPLING_SIZES`, `SCREEN_SIZES`, `DISPLAY_ASPECT` 2 = long side : short side). The frame follows the screen orientation: default 640×320 samples to a 1280×640 screen in landscape and 320×640 samples to a 640×1280 screen in portrait. The HUD Screen and Sample buttons cycle the presets. There is no automatic quality adaptation. On-device APK performance has not been verified.

## 9. Known limits

- CPU curve math uses doubles; the GPU curve uses highp floats. A coarse or fine column may round one boxel differently on rare columns. Both use the same seed hash and formulas.
- Changing `LOD_LEVELS` or `LOD_LEVEL_METRES` changes `VIEW_METRES`; the blur start, haze range, height map side and sea build radius follow it, and the tests check those relations from the constants.
- The day/night cycle follows the device's local clock (`new Date()`): one real hour is one game day, with midnight at minute 0 and noon at minute 30 of every hour. The sky has no stars or clouds.
- The camera height map stores the smooth curve height on a grid of `HEIGHT_MAP_TEXEL_METRES` (0.164 m at the 60 m view) as 16-bit packed RGBA8 values (3.5 mm steps). Hand bilinear sampling matches the analytic curve closely, and rounding can put a rare boxel top one row off the CPU field. The map re-bakes in one GPU pass when the camera crosses a 32 m snap cell and is checked against the CPU curve on five texels; a bad map falls back to the analytic curve per step.
- The streamed tiles are level 0 (`PLANCK_METRES`); levels of detail happen in the renderer per distance. `createStreamer` supports `level > 0` and the stage-3 functions average layers and Mixels for it, but the app uses level 0.
- `BoxelWorld` reads streamed tiles for column tops and colors, but the renderer does not draw edits or placed boxels; edit tools stay in the engine for later use.
- Water (docs/WATER.md) is at W4: a sparse box store, the water shader block, and fixed-step physics (`BoxelWater.step`: a sparse pressure solve with `WATER_PRESSURE_LAYER_BOXELS` layers from `WATER_PRESSURE_LAYER_METRES = 1.0`, gravity, viscosity and boundary momentum ledgers, kinematic box velocity, integer free-surface transport with sub-Planck residuals, scripted solid moves with exact water displacement, waves, detached drops with splash boxes, and sleep when quiet). There is no resting demo pond. The player does not collide with water.
- Sand is the third boxel kind in the same store and snapshot. `BoxelSand` steps its sand cells bottom-up: fall, slide to the 45-degree angle of repose, pile into mounds, sleep and wake, and sink in water by swapping with water boxels (water rises into the sand's old cell). Sand counts and water counts stay exact at every step. Sand is not part of terrain solidity or the player ground; it renders as opaque coloured boxes from the shared snapshot. The app ships no demo sand pile.
- The sea (everything below 0 m down to the terrain) is drawn from anchored coarse sea boxes (`SEA_CELL_METRES` 48 m cells, floor row 0 up to sea level at row `fieldSeaLevelBoxels(field)`, 10000 at 1 cm) that `BoxelWater.rebuildSea(pose)` keeps within `SEA_BUILD_METRES + SEA_REBUILD_METRES` of the camera (`VIEW_METRES` minus `SEA_BUILD_INSET_METRES` 5 m plus `SEA_REBUILD_METRES` 12 m; 67 m at the 60 m view), so the sea follows the view. When the player is in the water (feet within 0.5 m above sea level or at any depth below it, in open sea), `BoxelWater.updateOcean(pose)` carves the top `SEA_PATCH_LAYERS` layers of the `SEA_PATCH_BOXELS` (0.24 m) cell under the player out of the sea box above it as simulated water, so the surface patch stays open even when the player walks on the sea floor: the wake pushes open-sea crests and droplets, a fast entry or exit throws splash drops, drops that hit the sea are absorbed with their momentum in the boundary ledger, and after `SEA_PATCH_REST_STEPS` (from `SEA_PATCH_REST_SECONDS = 0.4`, 24 substeps) quiet substeps the patch is cleared and the clean sea box returns. Elsewhere the sea is not simulated: no flow, no Plancks in the store. Sea boxes follow the curve height, not edits, and cover a 55 m build radius plus a 12 m rebuild margin, so the sea covers the 60 m view edge. The player has no swim mode: in flight it can descend onto the sea floor and then sees the seabed through the underwater tint.
- The 64-box render cap draws only the nearest boxes of the fragmented ocean patch or of the sea; near the deep open spot the sea uses 38 of the 64 slots, and dynamic boxes rank before sea boxes at equal distance.
- The older atom ring, passive Mixel path and legacy sandbox stay in the repository and are not loaded by the shipped entry.
