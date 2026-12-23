# QuiverMobile

QuiverMobile is a pure volumetric engine. The world is a fixed-location fractal octree of 10 cm cubic cells called **Plancks**. Full Plancks are stored and drawn as rectangular prisms called **Mixels**. There is no mesh, no extracted surface and no triangle list.

The design is in [docs/DESIGN.md](docs/DESIGN.md). It states the model, the addressing system, collision and the current build state.

## Current build

The shipped web and Android entry (`web/src/main.js`) starts the pixel-atomic voxel experiment in `web/src/game/atom-sandbox.js`.
Its world is `AtomWorld` in `web/src/engine/atom/atom-world.js`: one dense 256 x 256 x 256 byte volume of 2 cm atoms in a toroidal ring that follows the player, with one byte per Planck and no Mixel records or per-Planck objects.
`AtomRenderer` in `web/src/game/atom-renderer.js` holds the volume in one WebGL2 `R8UI` 3D texture and ray-marches it with a voxel DDA per screen pixel, then continues over the analytic height field out to 90 m so the horizon stays open.
Tap digs one atom (Dig) or places one atom on the hit face (Place); an edit writes one texture cell and shows on the next frame, and a ring shift refills one slice per crossed voxel.
`AtomPlayer` reuses the simple sandbox movement numbers, and `Controls` provides keys, drag look, tap, joystick and buttons.
The ring holds 5.12 m around the player, so atoms are detailed only inside that bubble; finer atoms and nested rings for 1-pixel Plancks at focus distance are the next step.
The passive Mixel sandbox below stays in the repo but is not loaded by the shipped entry.

The passive sandbox in `web/src/game/passive-sandbox.js` (not loaded by the shipped entry now) is the earlier path described next.
It runs on the shared core `World` in `web/src/engine/core/`: a fixed octree with one Planck per leaf (10 cm Plancks) and the shared `Material` registry. Terrain has no LOD cell levels: every chunk is 100 Plancks (10 m) at full 10 cm resolution. All core world and terrain numbers live in `web/src/engine/core/constants.js` (re-exported by `planck.js` and `terrain-spec.js` as `TerrainSpec`). `ChunkRing` in `terrain-chunk.js` picks every chunk that touches the load circle around the player (radius 10 m plus a 0.75 m margin), so the loaded chunks always cover the smaller clear circle (radius 5 m) and the whole 5 m wide mist band between the two circles. `TerrainStreamer` builds them nearest-first through a chunk builder and installs them in the shared `World`, retiring old chunks only when every wanted chunk is loaded. In the live browser and Android WebView shell, `TerrainChunkGpu` builds each chunk on the GPU with WebGL2 fragment shaders, one class per pass: `HeightFieldPass` evaluates the 100 x 100 10 cm column heights in Plancks, `HeightStatsPass` reduces the heights to low, high and solid volume on the GPU, `AnchorPass` marks the surface Mixel anchors, `PrefixScanPass` runs the prefix sum on the GPU (row prefix, row offset, grand total), and `RecordPass` measures each surface Mixel. The CPU `TerrainChunkBuilder` (greedy vertical slabs packed with `packHeightSlabs`) is the fallback and the reference. GPU float math can round a height one Planck (10 cm) away from the CPU field on rare columns. Any build budget left after the load circle is loaded prefetches the ring just outside it (`ringCells`, nearest to the direction of travel first). A prefetched chunk is installed at once, and a chunk built on the spot is installed only after its build finishes. A new chunk stays hidden in the mist until then. `TerrainView` draws each new chunk solid at once when its build is complete, and it does not draw chunks outside the camera view: they stay loaded in the World and show at once when the camera turns back to them. Built chunk records retire into a reuse cache (`CHUNK_CACHE_SIZE`), so a chunk loaded once is installed again without a new build; when the cache is full, the oldest record is dropped first. `TerrainView` (`TerrainShader` and `ChunkBatch` classes) draws each chunk as its own batch and blends the mist into the smooth heightfield with drifting world-space noise across a wide, smooth band: terrain draws solid inside 5 m of the player, reaches full mist at 10 m through a quintic smootherstep curve with soft wisps, and dissolves its last detailed pixels into the far heightfield patches that `OverlayView` draws behind it with a stable screen-space dither, so the ground stays opaque and there is no hard line. New chunks appear solid at once when their build is complete; there is no fade-in. The grass grain on top faces is one hash tint cell per Planck (10 cm), so the pattern is proportional to the Planck size.

The water adapters in `web/src/engine/water/` keep a 1-Planck column surface (`SurfaceSolver`), run a columnar height-field wave solver on those columns (`ColumnWaveSolver`), expose `WaterVolume` and publish wet Plancks as water Mixels in the shared `World` (`WetChunkPublisher`) at full 10 cm resolution on the same 100-Planck chunks through `web/src/game/live-session.js`. The view classes in `web/src/engine/view/` (`SceneRig`, `TerrainView`, `WaterView`, `OverlayView`, `Inspector`) and play classes in `web/src/engine/play/` (`Player`, `Controls`, `Hud`) are wired into this live path. There is no SPH worker on this path.

Mixel ray traversal (`World.raycast`) walks a flattened, stackless hierarchy per mixed fixed 8-Planck root: coarse blocks, bricks and cells, with cache invalidation on chunk changes. Loaded 100-Planck terrain chunks are raycast through a 10 cm DDA over their heights (`raycastTerrain`); the partition octree stays the source of truth for other matter. Water taps walk the 1-Planck water columns with a column DDA (`WaterVolume.raycast`) instead of sampling every step in metres; the Inspector checks water first. Detailed terrain and the water material write stencil 1; far terrain patches and water caps use another stencil value so far patches never draw over loaded geometry.

The legacy 10 cm / 4 m chunk sandbox (`web/src/game/sandbox.js`, `web/src/engine/space/` and `web/src/engine/render/sandbox-view.js`) is not loaded by the shipped entry; it stays in place only for parity comparison tests until it is retired. The legacy tile builder and tile streamer (`TerrainTileBuilder`, `RegionStreamer`, `WetPlanckPublisher`) also stay for parity tests. Parity tests check materials, chunk occupancy, `World`, drawn terrain and water chunk geometry, far patches, inspector, player movement, input, HUD, the full-resolution chunk load circle, clear circle and streaming, and the live session against the shared field and the legacy path.

Old game modules stay in the repository for reference but are not loaded by the shipped entry.

## Build, test and run

Run from `web/`:

```
npm ci
npm test
npm run dev
npm run build
```

The Android workflow (`.github/workflows/android.yml`) runs the tests before it builds and publishes the release APK. Repository process rules are in [reporules.md](reporules.md).
