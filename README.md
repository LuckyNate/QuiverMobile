# QuiverMobile

QuiverMobile is a pure volumetric engine. The world is a fixed-location fractal octree of 10 cm cubic cells called **Plancks**. Full Plancks are stored and drawn as rectangular prisms called **Mixels**. There is no mesh, no extracted surface and no triangle list.

The design is in [docs/DESIGN.md](docs/DESIGN.md). It states the model, the addressing system, collision and the current build state.

## Current build

The shipped web and Android entry (`web/src/main.js`) starts the working Mixel sandbox: periodic 1024 m terrain and wet Plancks with a WebGL2 SPH water solver. That path still uses the legacy 4 m chunk terrain code in `web/src/engine/space/`, documented by comments in those files. The new core in `web/src/engine/core/` builds the fixed octree with one Planck per leaf (6.4 m chunks), owns the shared `World`, and holds the shared `Material` registry. Terrain is extracted into `ElevationField`, `TerrainTileBuilder`, `TerrainSource` and `RegionStreamer` on that `World`. The new view classes in `web/src/engine/view/` (`SceneRig`, `TerrainView`, `WaterView`, `OverlayView` and `Inspector`) read the shared `World` and water volume. The player, controls and HUD in `web/src/engine/play/` (`Player`, `Controls`, `Hud`) run on the shared `World` and keep the working movement, input and display formats. The passive water adapters in `web/src/engine/water/` keep a 1-Planck column surface (`SurfaceSolver`), expose `WaterVolume` and publish wet Plancks as water Mixels in the shared `World` (`WetPlanckPublisher`); the active SPH solver stays on the legacy path for now. Parity tests check the materials, tile occupancy, `World`, drawn terrain, water faces, passive water, far patches, inspector, player movement and input map against the working path. The core, view, play and water adapters are not wired to the live view yet.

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
