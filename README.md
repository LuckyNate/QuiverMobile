# QuiverMobile

QuiverMobile is a pure volumetric engine. The world is a fixed-location fractal octree of 5 cm cubic cells called **Plancks**. Full Plancks are stored and drawn as rectangular prisms called **Mixels**. There is no mesh, no extracted surface and no triangle list.

The design is in [docs/DESIGN.md](docs/DESIGN.md). It states the model, the addressing system, collision and the current build state.

## Current build

The shipped web and Android entry (`web/src/main.js`) starts the passive sandbox in `web/src/game/passive-sandbox.js`. It runs on the shared core `World` in `web/src/engine/core/`: a fixed octree with one Planck per leaf (5 cm Plancks) and the shared `Material` registry. Terrain has no LOD cell levels: every chunk is 100 Plancks (5 m) at full 5 cm resolution. `chunkCells` in `terrain-chunk.js` picks the 3 x 3 court of nine chunks; `courtShift` moves the court one chunk out front along the look direction, so the court loads an extra row ahead and no row behind (with small hysteresis near a diagonal so turning does not rebuild it). `TerrainStreamer` builds them nearest-first through `TerrainChunkBuilder` (greedy vertical slabs packed with `packHeightSlabs`) and installs them in the shared `World`, retiring old chunks only when every wanted chunk is loaded. Any build budget left after the court is loaded prefetches the 16 chunk ring around the shifted court (`ringCells`, nearest to the direction of travel first). A prefetched chunk is installed at once, and a chunk built on the spot is installed only after its build finishes. Until then the area stays obscured by the dither and the heightfield. `TerrainView` fades each new chunk in from close to far as soon as it is ready, and it does not draw chunks outside the camera view: they stay loaded in the World and show at once when the camera turns back to them. `TerrainView` draws each chunk as its own batch and blends the court border colour into the smooth heightfield with drifting world-space noise, then drops fully misted pixels to the far heightfield patches that `OverlayView` draws behind it, so the ground stays opaque: all 9 squares draw solid, and only the last 1.5 m at the edge of the shifted court mists out, solid from 6 m from the court centre and gone at the court edge (7.5 m). The front border clears as the player walks up to it, so the mist blows away on approach; the far patches solve the outside of the court.

The water adapters in `web/src/engine/water/` keep a 1-Planck column surface (`SurfaceSolver`), run a columnar height-field wave solver on those columns (`ColumnWaveSolver`), expose `WaterVolume` and publish wet Plancks as water Mixels in the shared `World` (`WetChunkPublisher`) at full 5 cm resolution on the same 100-Planck chunks through `web/src/game/live-session.js`. The view classes in `web/src/engine/view/` (`SceneRig`, `TerrainView`, `WaterView`, `OverlayView`, `Inspector`) and play classes in `web/src/engine/play/` (`Player`, `Controls`, `Hud`) are wired into this live path. There is no SPH worker on this path.

Mixel ray traversal (`World.raycast`) walks a flattened, stackless hierarchy per mixed fixed 16-Planck root: coarse blocks, bricks and cells, with cache invalidation on chunk changes. Loaded 100-Planck terrain chunks are raycast through a 5 cm DDA over their heights (`raycastTerrain`); the partition octree stays the source of truth for other matter. Water taps walk the 1-Planck water columns with a column DDA (`WaterVolume.raycast`) instead of sampling every 0.035 m; the Inspector checks water first. Detailed terrain and the water material write stencil 1; far terrain patches and water caps use another stencil value so far patches never draw over loaded geometry.

The legacy 10 cm / 4 m chunk sandbox (`web/src/game/sandbox.js`, `web/src/engine/space/` and `web/src/engine/render/sandbox-view.js`) is not loaded by the shipped entry; it stays in place only for parity comparison tests until it is retired. The legacy tile builder and tile streamer (`TerrainTileBuilder`, `RegionStreamer`, `WetPlanckPublisher`) also stay for parity tests. Parity tests check materials, chunk occupancy, `World`, drawn terrain and water chunk geometry, far patches, inspector, player movement, input, HUD, the 3 x 3 full-resolution chunk court and streaming, and the live session against the shared field and the legacy path.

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
