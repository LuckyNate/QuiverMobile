# QuiverMobile

QuiverMobile is a pure volumetric engine. The world is a fixed-location fractal octree of 10 cm cubic cells called **Plancks**. Full Plancks are stored and drawn as rectangular prisms called **Mixels**. There is no mesh, no extracted surface and no triangle list.

The design is in [docs/DESIGN.md](docs/DESIGN.md). It states the model, the addressing system, collision and the current build state.

## Current build

The shipped web and Android entry (`web/src/main.js`) starts the passive sandbox in `web/src/game/passive-sandbox.js`. It runs on the shared core `World` in `web/src/engine/core/`: a fixed octree with one Planck per leaf (6.4 m chunks) and the shared `Material` registry. Terrain streams through `ElevationField`, `TerrainTileBuilder`, `TerrainSource` and `RegionStreamer`. The water adapters in `web/src/engine/water/` keep a 1-Planck column surface (`SurfaceSolver`), run a columnar height-field wave solver on those columns (`ColumnWaveSolver`), expose `WaterVolume` and publish wet Plancks as water Mixels in the shared `World` (`WetPlanckPublisher`) through `web/src/game/live-session.js`. The view classes in `web/src/engine/view/` (`SceneRig`, `TerrainView`, `WaterView`, `OverlayView`, `Inspector`) and play classes in `web/src/engine/play/` (`Player`, `Controls`, `Hud`) are wired into this live path. There is no SPH worker on this path.

Mixel ray traversal (`World.raycast`) walks a flattened, stackless hierarchy per mixed fixed chunk: 64 PL chunk, 32 PL coarse block, 8 PL brick and 1 PL Planck bit layers, with cache invalidation on chunk changes. The octree stays the source of truth. Water taps walk the 1-Planck water columns with a column DDA (`WaterVolume.raycast`) instead of sampling every 0.035 m; the Inspector checks water first.

The legacy 4 m chunk sandbox (`web/src/game/sandbox.js`, `web/src/engine/space/` and `web/src/engine/render/sandbox-view.js`) is not loaded by the shipped entry; it stays in place only for parity comparison tests until it is retired. Terrain surface layers and passive water use fast columnar packing, and `WaterView` builds passive water geometry from 1-Planck columns. Parity tests check materials, tile occupancy, `World`, drawn terrain, water faces, passive water, far patches, inspector, player movement, input, HUD and the live session against the legacy path.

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
