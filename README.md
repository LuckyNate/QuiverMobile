# QuiverMobile

QuiverMobile is a pure volumetric engine. The world is a fixed-location fractal octree of 1 cm cubic cells called **Plancks**. Full Plancks are stored and drawn as rectangular prisms called **Mixels**. There is no mesh, no extracted surface and no triangle list.

The design is in [docs/DESIGN.md](docs/DESIGN.md). It states the model, the addressing system, collision and the current build state.

## Current build

The shipped web and Android entry (`web/src/main.js`) starts the passive sandbox in `web/src/game/passive-sandbox.js`. It runs on the shared core `World` in `web/src/engine/core/`: a fixed octree with one Planck per leaf (1 cm Plancks) and the shared `Material` registry. Level of detail uses one chunk octree of 64 cells at cell edges of 1, 2, 4 and 8 cm (LOD 0 to 3). `lodChunks` in `lod-terrain.js` picks a square LOD court around the player: the four 1 cm chunks of the 2 cm chunk that holds the player, then 2, 4 and 8 cm chunks in square rings out to 10.24 m. `TerrainChunkBuilder` builds cell-aligned Mixels and chunk roots per LOD level, and `LodTerrainStreamer` streams them into the shared `World`, retiring old chunks only when every overlapping wanted leaf is loaded; a chunk that moves to another LOD level is replaced by chunks at the new level. `TerrainView` and `WaterView` draw each chunk as its own batch with a dithered fade (`apply(changes, {dither: true})`): replacements fade in and out through a screen-space dither mask, and chunks beyond the court fade to the smooth far area.

The water adapters in `web/src/engine/water/` keep a 1-Planck column surface (`SurfaceSolver`), run a columnar height-field wave solver on those columns (`ColumnWaveSolver`), expose `WaterVolume` and publish wet Plancks as water Mixels in the shared `World` (`WetChunkPublisher`) at the chunk LOD cell size through `web/src/game/live-session.js`. The view classes in `web/src/engine/view/` (`SceneRig`, `TerrainView`, `WaterView`, `OverlayView`, `Inspector`) and play classes in `web/src/engine/play/` (`Player`, `Controls`, `Hud`) are wired into this live path. There is no SPH worker on this path.

Mixel ray traversal (`World.raycast`) walks a flattened, stackless hierarchy per mixed fixed chunk, indexed in chunk cells so one cache serves every LOD level: coarse blocks, bricks and cells, with cache invalidation on chunk changes. The octree stays the source of truth. Water taps walk the 1-Planck water columns with a column DDA (`WaterVolume.raycast`) instead of sampling every 0.035 m; the Inspector checks water first. Detailed terrain and the water material write stencil 1; far terrain patches and water caps use another stencil value so far patches never draw over loaded geometry.

The legacy 10 cm / 4 m chunk sandbox (`web/src/game/sandbox.js`, `web/src/engine/space/` and `web/src/engine/render/sandbox-view.js`) is not loaded by the shipped entry; it stays in place only for parity comparison tests until it is retired. The legacy tile builder and tile streamer (`TerrainTileBuilder`, `RegionStreamer`, `WetPlanckPublisher`) also stay for parity tests. Parity tests check materials, chunk occupancy, `World`, drawn terrain and water chunk geometry, far patches, inspector, player movement, input, HUD, LOD court and streaming, and the live session against the shared field and the legacy path.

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
