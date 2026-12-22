# QuiverMobile design

This document states the world model and the build rules. The model is volumetric from the bottom up. If a change adds a mesh, a surface list, a triangle test or a second copy of the world for another system, it is wrong.

## 1. The volumetric world

### 1.1 Planck: the atomic volume

- A **Planck** (PL) is the smallest cell of the world. Its edge is 10 cm (`PER_METER = 10` Plancks per metre).
- A Planck has a fixed integer address `(x, y, z)`. The address never moves.
- A Planck has a boolean `occupied` state and an `occupant()` query that returns its material properties.
- Empty Plancks are not stored and not acknowledged. There is no record for air.
- World X and Z are periodic (1024 m). Y is bounded. The identity of any cell is its integer world address; array offsets and render instance indices are temporary views, never addresses.

### 1.2 Mixel: greedy prism of full Plancks

- A **Mixel** is a record with a PL address `(x, y, z)`, three PL extents `(w, h, l)` and one occupant. It covers the half-open box `[x, x+w) x [y, y+h) x [z, z+l)`.
- A Mixel says the Plancks inside it are full. It is not a container, not a shape tag and not a mesh. It has no faces of its own.
- A contiguous body is full Plancks or full Mixels. Neighbouring Mixels form one body.
- The greedy packer turns an occupancy mask into disjoint Mixels of maximum volume first. Every occupied Planck is covered exactly once; no empty Planck is covered.
- Heightfield terrain surface layers use a fast greedy voxel mesher (`packHeightfield`): merge an X run at one layer, raise it while every column is solid, then extend along Z. Passive 1-Planck column water uses `packColumnCodes` to merge equal column intervals along X then Z. Both emit disjoint full Mixels with exact coverage, but avoid the 3D maximal-volume search that is too slow for per-tile streaming.
- A Mixel may cross fixed chunk boundaries. The partition, not the shape, decides which tree holds each Planck.

### 1.3 Rendering and visibility

- The view draws occupied Plancks/Mixels as solid boxes.
- Water/wet Plancks appear as filled cubes of water. The drawn water body has a clean outside; there are no inner faces and no tiled wave texture.
- The world stores every full Mixel and full Planck. Only the camera may skip a Mixel from drawing when it is fully hidden behind other occupied matter. Skipping never removes or edits a record in the partition.
- There is no surface extraction, no face list and no mesh in the world state.

## 2. The fixed spatial partition

### 2.1 One shared fixed octree

The partition is a **fixed-location nested fractal octree with hashed roots**. It is the one data source for three systems:

- **Rendering** asks which occupied Mixels/Plancks are visible to the camera.
- **Physical solidity** asks whether a Planck is full to resolve movement and ground contact.
- **Material collision** asks what the occupant is at that Planck to read its material properties.

All systems query the same tree. There is no second terrain copy, no water copy and no physics collider copy. Matter moving through the world changes the occupancy inside the same tree; no node moves and no address changes.

### 2.2 LOD is smoothness only

Because the tree is fixed and uniform nodes collapse, level of detail is not a second representation. There is no far-world tree and no swapped detail data. Distance only changes how smoothly the camera displays what is there. LOD is a display choice, not world state.

### 2.3 Fractal addressing

The octree is a self-similar fractal addressing system for fast lookup at any depth.

- Each chunk root is a cube of `CHUNK` Plancks per edge. Each level splits into eight equal children of half the edge. The recursion ends at one Planck.
- For a power-of-two chunk edge in Plancks, the depth is exact: `DEPTH = log2(CHUNK)` and the leaf is one Planck.
- A uniform node at any depth collapses to boolean `true` (full) or `false` (empty), so a query can stop before the leaf.
- The address itself selects the child at each level. Child index is `x + 2*y + 4*z` (X is bit 0, Y bit 1, Z bit 2).
- With chunk-local coordinates `(lx, ly, lz)` and `bit(l, i) = floor(l / 2^i) mod 2`:

```
digit(i) = bit(lx, i) + 2 * bit(ly, i) + 4 * bit(lz, i)      in [0, 8)
M = sum over i = 0 .. DEPTH-1 of digit(i) * 8^i             in [0, 8^DEPTH)
```

The path descends most significant digit first, `i = DEPTH-1 .. 0`. `M` is the Morton code of the leaf Planck. Prefix form: `P' = 8 * P + c` at each child `c`. Parent is `floor(P / 8)`; last child is `P mod 8`.

Inverse: `digit(i) = (M >> (3*i)) & 7`; each local axis is rebuilt from bit 0/1/2 of every digit; world address is `CHUNK * c + local`.

### 2.4 Hashed roots

- One root is fixed to one chunk address `(cx, cy, cz)`. Roots live in a hash table keyed by that fixed location.
- The key comes from chunk coordinates only, never from occupied content. Inserting or clearing matter never changes which tree holds a Planck.
- A missing root answers empty.
- Chunk coordinates use Euclidean floor division, so negative addresses stay ordered: world `-1` maps to chunk `-1`, local `CHUNK - 1`.

## 3. Current core implementation

Files in `web/src/engine/core/`:

- `planck.js` — Planck address class, constants, `wrap`, `chunkCoord`, `localCoord`, `tileHash`, `decompose`, `addressFrom`. Full addressing comments live here.
- `mixel.js` — Mixel prism record: bounds, extents, volume, metres, `contains`, `intersects`, `occupantAt`.
- `octree.js` — `buildChunk`, `chunkOccupied`, `setChunkOccupied`, `fillChunkBox`, `chunkKey`, and the hashed `Partition` (`addMixel`, `addMixels`, `occupiedAt`, `mixelAt`, `occupantAt`, `topOccupiedAt`, `topSolidAt`, `raycast`, `planck`, `chunk`, `clear`).
- `raycast.js` — flattened, stackless mixel ray traversal. Each mixed fixed chunk is flattened into flat bit layers at four decreasing cell sizes: 64 PL chunk, 32 PL coarse block (one byte mask), 8 PL brick (512 bits = 16 words) and 1 PL Planck (262144 bits = 8192 words). The layers are a cache derived from the chunk octree root; `addMixel`, `install` and `removeMixels` clear the affected chunk cache. `traceRay` walks the ray with a hierarchical DDA: an empty layer cell is left in one jump to its exit face, and a non-empty Planck is the first hit. There is no recursion and no stack; X and Z wrap over the fixed period and Y is clipped to `[-LIMIT, LIMIT)`. The octree stays the one source of truth for occupancy, solidity and collision.
- `packer.js` — `packMixels`: greedy maximal-volume disjoint Mixels over a rectangular occupancy mask; `packHeightfield`: fast greedy voxel meshing for heightfield layers; `packColumnCodes` and `packColumnRanges`: fast columnar greedy packing for 1-Planck column water.
- `material.js` — frozen `Material` record (view palette and collision parameters) and the shared `MaterialRegistry`; built-in `earth` and `water` records.
- `world.js` — `World`: owns one `Partition` and one `MaterialRegistry` and is the single query/insert surface for rendering, solidity and material collision. `topOccupiedAt` answers the highest full Planck in a column from the same tree; `topSolidAt` does the same but skips non-solid matter such as water by reading the registry, so ground contact never stands on water. `raycast` returns the first occupied Planck along a straight ray from the same partition, with its owning Mixel and resolved material.
- `elevation-field.js` — `ElevationField`: periodic terrain height in Plancks, the same height function the working sandbox uses.
- `terrain-tile-builder.js` — `TerrainTileBuilder`: builds one fixed terrain tile into per-layer chunk octree roots and full Mixel records. Full support layers are one prism; the surface layer builds its two chunk roots from column min/max heights and packs columns with `packHeightfield`, with no dense 3D mask.
- `terrain-source.js` — `TerrainSource`: pairs one field, tile builder and `World`; builds tiles, installs their prebuilt chunk roots and Mixels in bulk, removes them, and answers `tileOccupied` from tile roots.
- `region-streamer.js` — `RegionStreamer`: loads the fixed tiles within a reach around a position nearest-first through a `TerrainSource`, installs them into the `World`, and retires tiles after the new position is fully covered.

Constants in the core:

| Constant | Value | Meaning |
| --- | --- | --- |
| `PER_METER` | 10 | 10 cm Planck edge |
| `CHUNK` | 64 PL | 6.4 m chunk edge; power of two Plancks |
| `DEPTH` | 6 | 64 -> 32 -> 16 -> 8 -> 4 -> 2 -> 1 PL |
| `SIDE` | 160 | chunks per axis in the periodic world |
| `PERIOD` | 10240 PL | 1024 m period along X and Z |
| `LIMIT` | 5120 PL | vertical half-extent; Y in [-512 m, 512 m) |
| `WIDTH` | 128 PL | 12.8 m streamed tile width: two X-adjacent chunks |

A chunk edge must be a power of two Plancks so equal 8-way splits reach exactly one Planck leaf. An 8 m chunk would be 80 PL, and 80 cannot halve evenly to 1 PL, so it cannot be the root of this pure octree. 64 PL (6.4 m) is the nearest power-of-two chunk above the old 4 m chunk.

Tree node representation: boolean `true`/`false` for a uniform node, `Array(8)` for an internal mixed node, and boolean at a size-1 Planck leaf. The canonical tree has no brick and no bit mask. Ray traversal keeps a derived flat layer cache (coarse blocks, bricks and Planck bits) on mixed chunks only; it never stores world state and is rebuilt from the chunk root after a change.

Worked address example: world `(75, 16, 27)` lies in chunk `(1, 0, 0)` at local `(11, 16, 27)`. Path digits are `0 -> 6 -> 5 -> 0 -> 5 -> 5`; Morton code `M = 27181`. `addressFrom(1, 0, 0, 27181)` returns `Planck(75, 16, 27)`.

Root hash:

```
key = wrap(cx, 160) + 160 * (wrap(cz, 160) + 160 * (cy + 80))
```

with `cy` in `[-80, 80)`.

Sandbox tile hash for a fixed pair of horizontal chunk columns (streamer lookup detail only):

```
tileHash(i, k) = wrap(i, 80) + 80 * wrap(k, 160)
```

Files in `web/src/engine/view/`:

- `scene-rig.js` — `SceneRig`: WebGL2 renderer, camera, scene, sky shader, lights and fog; `pose`, `resize`, `render` and `draw`. Setup values match the working view.
- `terrain-view.js` — `TerrainView`: draws stored World Mixels as instanced boxes (one batch per streamed tile, nearest periodic placement, `install`/`remove`/`apply` over RegionStreamer changes). Instance matrices are tile-local (Mixel world position minus tile origin) and the mesh is posed once at the nearest periodic tile origin, so non-origin tiles draw at their real world position. It reads `world.mixels`; it never edits or removes records for display. Also exports the shared ground palette and `mixelMatrix`.
- `water-view.js` — `WaterView`: draws the outside of the wet Planck volume as filled water cubes with a clean outside, no inner faces and no tiled wave texture. For a passive column volume (has `surface`, empty `changes`) it builds geometry directly from 1-Planck columns: merged top runs and only exposed side faces, with no 3D volume scan and no wall at the unloaded streaming edge. The generic 3D path remains for deviation maps. Surfaces attach to the TerrainView tile batch and rebuild on the water volume's dirty tiles.
- `overlay-view.js` — `OverlayView`: display-only `grid` and `volume` mode uniforms shared with TerrainView, plus far terrain patches from `ElevationField` and flat sea-level caps for unloaded far tiles. Far water caps clip the 2 m sample quads on loaded tile borders, so they meet the exact loaded column water with no gap and no overlapping coplanar faces. Far patches are visual smoothness only.
- `inspector.js` — `Inspector`: walks the ray through `world.raycast` (the flattened hierarchical mixel traversal) and checks the water volume first through its column ray traversal (`water.raycast`) when available; simple water predicates without column data keep the sampled fallback. Answers from the shared World and water volume and returns the owning Mixel, its registry material and the same hint text the working sandbox uses.

Files in `web/src/engine/play/`:

- `player.js` — `Player`: movement, look, jump, flight and ground contact on the shared World. Ground support samples the swept footprint and reads the highest solid Planck per column through `world.topSolidAt`, so water in the same tree is not ground; walking, flying, gravity, step-up and the water body record keep the working sandbox constants and formulas.
- `controls.js` — `Controls`: keyboard, pointer drag, tap, joystick and button bindings with the working sandbox key map; `input()` returns the snapshot `Player.step` reads. It reports input through callbacks and never edits the World.
- `hud.js` — `Hud`: the sandbox markup, CSS, hint line, stats plate and button state. It shows the fixed core world size (`SIDE` = 160) and chunk edge (6.4 m); position, MIXEL count and fps strings keep the working format.

Files in `web/src/engine/water/`:

- `settings.js` — `WaterSettings`: frozen sea level and wet threshold for the passive water volume.
- `surface-solver.js` — `SurfaceSolver`: passive 1-Planck column water surface. Each horizontal Planck column has one integer surface height: the column floor comes from `World.topSolidAt` and the column is wet over `[floor, surface)`, with `surface = seaLevel` where the terrain floor is below sea level. Empty columns stay dry (`floor = -LIMIT`). No particles, worker or GPU solver.
- `column-waves.js` — `ColumnWaveSolver`: columnar water wave solver on the 1-Planck columns. Each wet column in a square window around the player stores a continuous surface offset `h` (Plancks) and vertical velocity `v` (Plancks/s); the height-field wave equation runs semi-implicit Euler substeps with damping, reflecting dry-land/window edges and a border sponge. Wind gusts and a submerged moving body (trough under it, rim and bow wave around it) excite waves. The window recentres by copying overlapping columns; columns outside the window are at rest.
- `water-volume.js` — `WaterVolume`: water query interface for the view and inspector (`occupied`, `amount`, `floor`, `surface`, `column`, `raycast`, `changes`, `dirty`). `surface(x, z, floor)` rounds the wave solver's offset to a whole Planck top on wet columns, clamped to the bed, so wet Plancks stay full cubes; dry land and columns outside the window keep the flat sea level. `column(x, z)` returns `{floor, surface}` with one floor query. `raycast(origin, direction, {start, reach})` in Planck space walks the 1-Planck horizontal columns with a DDA (`water-ray.js`) and intersects each column's `[floor, surface)` wet range directly, returning the first wet Planck with its amount and distance; there is no per-step sampling. `changes` is an empty `Map`; `dirty` holds core tile hashes.
- `water-ray.js` — `traceWaterColumns`: column ray traversal for any column water volume. It steps horizontal Planck columns in ray order, clips each column interval to the bounded Y slab and the wet height range, and confirms the Planck with `occupied`/`amount` when present. X and Z wrap over the fixed period.
- `wet-plancks.js` — `WetPlanckPublisher`: publishes one fixed tile's wet Plancks into the shared `World` as full Mixels with the shared water material, packing each wet layer with `packColumnCodes` (one prism per full layer, columnar greedy runs otherwise). It removes them when the tile retires, follows streamer adds/removes, and marks the core tile hash and its four edge neighbours in `volume.dirty` so neighbouring water faces rebuild cleanly. `refresh(tile)` follows local wave surface changes: it caches column floors and top heights, repacks only touched Y layers, swaps the old and new layer Mixels in the shared `World`, keeps the published Mixel array identity and returns whether anything changed. It never exceeds solid terrain and never overlaps it.

Files in `web/src/game/` for the live passive path:

- `live-session.js` — `LiveSession`: headless state for the live shell. Owns the shared `World`, `TerrainSource`, `RegionStreamer`, `ColumnWaveSolver`, `WaterVolume`, `WetPlanckPublisher` and `Player`; streams terrain and water around a position, advances the column waves with the player's water body (`stepWater`), publishes quantized wave tops to the World and dirty tiles at 20 Hz, restores tiles the moving wave window leaves behind, queues changes for the views, and answers the visual far-water query for unloaded columns from the shared `ElevationField`. No DOM code.
- `passive-sandbox.js` — `startPassiveSandbox`: the shipped live shell. Connects `Hud`, `Controls`, `SceneRig`, `TerrainView`, `WaterView`, `OverlayView`, `Inspector` and `Player` to one `LiveSession`. There is no SPH worker or GPU pass on this path.
- `sandbox.js` — legacy shell kept in place for parity comparison until it is retired.

Core tests in `web/test/core/` cover Planck addressing, Mixel bounds, the unit-Planck chunk octree, the hashed partition, greedy packing, the material registry and `World`. Parity tests check the built-in `earth`/`water` palette values against the working sandbox and check `World` occupancy against a working legacy terrain tile at sampled Plancks.

Terrain tiles follow the sandbox streamer: X spans two fixed chunks (`WIDTH = 128 PL`), Z spans one fixed chunk (`CHUNK = 64 PL`), and the tile is built in layers of one Y chunk. Each layer stores the octree roots for its two fixed chunks and its packed Mixels. Tile indices wrap on the fixed period, so a tile address always covers the same Plancks. Terrain is solid below the height field down to `-LIMIT`, stored as real full Mixels; uniform layers collapse to one full-prism Mixel and boolean `true` roots, and only layers the surface crosses are packed from a dense mask. `Partition.install` / `World.install` store prebuilt chunk roots with their Mixels in bulk; `removeMixels` removes records and rebuilds or deletes the trees they touched. Terrain parity tests compare the new elevation, tile heights, tile root queries and `World` occupancy against the working legacy `elevation`, `makeTile` and `tileOccupied` at sampled Plancks.

## 4. Simulations write occupancy

Simulations keep their own ideal state and write the occupancy of the world:

- A spherical ball is an ideal sphere in the simulation (centre and radius). It is never stored as a mesh. Each step, every Planck the ideal sphere intersects is marked occupied. As it translates, old Plancks clear and new Plancks fill. Its Mixels change address and extents to fit the new occupied set.
- Empty Plancks are not created or stored. The world does not know the ideal shape; it knows only which Plancks are full and their occupants.
- Packing runs over the occupied set to produce full Mixels at the new addresses. Rendering reads those records.

### Water

The new path treats the water as vertical 1-Planck columns. Each horizontal Planck column has one integer surface height: the floor comes from the shared `World` and the column is wet over `[floor, surface)`. At rest `surface` is sea level (`SurfaceSolver`); a finite window of columns around the player also carries a columnar height-field wave (`ColumnWaveSolver`), and `WaterVolume` rounds its continuous surface offset to a whole Planck top clamped to the bed. Waves spread and reflect by the wave equation on those columns, driven by wind gusts and the submerged moving player body (trough, rim and bow wave). `WetPlanckPublisher` packs wet Plancks into full water Mixels in the same fixed octree as terrain, so rendering, occupancy and material queries read one tree. Wet Plancks are drawn as filled water cubes, never as a mesh. Per-tile publishing, packing and `WaterView` geometry all run in columnar passes; wave changes repack only touched Y layers and rebuild only dirty tiles, and tiles left behind by the moving wave window drop back to flat sea level. Wet wave Plancks are full cubes, so a crest adds full Plancks above sea level and a trough removes them down to the bed.

The live path uses these adapters through `LiveSession` and `startPassiveSandbox`. `OverlayView` far water caps read loaded `WaterVolume` columns and fall back to the shared `ElevationField` for unloaded visual samples, the same way far terrain patches do.

The legacy sandbox still uses the Sebastian Lague SPH solver ported to JavaScript and WebGL2, running in a worker. An implicit ocean fills columns below sea level; only deviations around the player are particles. Each 1/60 s substep updates particle density and pressure, wakes near-surface particles, and publishes wet Plancks as water occupancy. That solver stays in place on the legacy path until parity is confirmed and the legacy path is retired; do not rewrite it.

## 5. Collision and materials

- Every Planck is an axis-aligned cube (AABB). All collision is performed axially.
- Two adjacent occupied Plancks collide when their axial velocities converge along the axis of their shared face, like real contact. Solidity resolves that velocity component; material collision reads both occupants' material properties and decides the result.
- Tests are interval overlaps on X, Y or Z against the face neighbour. Empty Plancks take no part; non-adjacent Plancks never collide. There are no separate hitboxes, polygon tests or triangle collision.
- Each occupied Planck's occupant gives its material parameters. The core stores the occupant on the Mixel, and `Material` records in `material.js` live in one shared `MaterialRegistry` on the `World`. The view palette, solidity and material collision read the same frozen records. Built-in `earth` and `water` records match the working sandbox palette values.

## 6. Working code and migration

The shipped sandbox now runs on the new core path:

- `web/src/main.js` starts `web/src/game/passive-sandbox.js`.
- `web/src/game/passive-sandbox.js` connects the new view and play classes to `web/src/game/live-session.js`.
- `web/src/engine/core/`, `web/src/engine/water/`, `web/src/engine/view/` and `web/src/engine/play/` hold the shared `World`, terrain streaming, passive water, views and play classes.

The legacy 4 m chunk path stays in place for parity comparison until it is retired:

- `web/src/game/sandbox.js` is the legacy shell for tile streaming, player movement on terrain columns, controls, HUD and the tap inspector.
- `web/src/engine/space/sandbox.js`, `space/mixel.js`, `space/sandbox-worker.js` generate periodic terrain, pack legacy Mixels and stream tiles through workers. `space/sandbox.js` also holds the legacy `Water` bridge.
- `web/src/engine/space/water-fluid.js`, `water-gpu.js`, `water-worker.js` hold the SPH solver and its WebGL2 passes.
- `web/src/engine/render/sandbox-view.js` draws legacy terrain, water, sky and overlays.

These working modules are documented with comments at the top of each file. Old docs were deleted so comments and this design are the only description.

Migration is bottom-up. New code goes into `web/src/engine/core/` and later adapters, with parity tests against the working path. Old working files are not deleted until their adapter works. Old game modules outside the sandbox path (`world/`, `avatar/`, `creature/`, `flora/`, `physics/`, and similar) stay untouched and are not loaded.

The new path is wired into the live sandbox. The legacy path files are kept unchanged in place until the new path has full parity and is retired.

Extraction order:

1. `World` (owns the `Partition`) and `Material` registry — done in the core; parity tests in `web/test/core/world-parity.test.js`.
2. `ElevationField`, `TerrainTileBuilder`, `TerrainSource`, `RegionStreamer` — done in the core; builds full chunk roots and installs them in bulk; parity tests in `web/test/core/terrain-parity.test.js`; wired into the live passive path.
3. View classes: `SceneRig`, `TerrainView`, `WaterView`, `OverlayView`, `Inspector` — done in `web/src/engine/view/`; `TerrainView` and `Inspector` read the shared World, `WaterView` reads the water volume interface; parity tests in `web/test/view/view-parity.test.js`; wired into the live passive path.
4. Player, controls and HUD — done in `web/src/engine/play/` (`Player`, `Controls`, `Hud`); `Player` reads ground solidity from the shared World; parity tests in `web/test/play/play-parity.test.js`; wired into the live passive path.
5. Water adapters: `WaterSettings`, `SurfaceSolver` (1-Planck columns), `ColumnWaveSolver` (columnar height-field waves), `WaterVolume` and `WetPlanckPublisher` — done in `web/src/engine/water/`; unit tests in `web/test/water/water-adapters.test.js`, `web/test/water/column-waves.test.js` and parity tests in `web/test/water/water-adapters-parity.test.js`; wired into the live path.
6. Live wiring and retirement: wire the new passive path into the sandbox — done in `web/src/game/live-session.js` and `web/src/game/passive-sandbox.js`, with parity tests in `web/test/game/live-parity.test.js`. The legacy path stays in place until full parity is confirmed; then remove it.

## 7. Build, test and release

From `web/`:

```
npm ci
npm test           # node --test, all tests
npm run dev        # local Vite dev server
npm run build      # vite build -> web/dist
```

`.github/workflows/android.yml` runs the tests first; a failed test blocks the release APK. The web APK entry loads the WebView build from `web/dist`; the Android app has no native renderer.

## 8. Known state

- The shipped entry runs the live passive path on the shared core `World` and fixed 6.4 m chunks. The legacy 4 m chunk path remains in `web/src/game/sandbox.js`, `engine/space/` and `engine/render/sandbox-view.js` until it is retired.
- The live water path is columnar: a 1-Planck column surface with a local height-field wave window and wet Plancks in the shared World, with no particles and no water worker. `WaterView` uses the `WaterVolume` interface with core tile dirty hashes and an empty `changes` map, and builds columnar top/side geometry instead of scanning the 3D wet grid. Wave tops publish at 20 Hz so the World and tile geometry stay smooth; wind stops when the player is high above sea level, and flat tiles cost no updates. The legacy SPH water remains only on the legacy path and is not loaded by the shipped entry.
- Far water caps outside streamed terrain use the shared `ElevationField` as a visual fallback; they are not stored in the World.
- `RegionStreamer` builds terrain tiles synchronously on the main thread up to a per-update budget. Terrain building, water publishing and column water geometry are now small enough per tile to stream without the old stalls; a terrain worker is still not wired.
- On-device APK performance has not been verified.
- Terrain tiles build full chunk roots from column min/max heights and install them in bulk through `World.install`. `TerrainView` instance matrices are tile-local and posed at the nearest tile origin. A worker entry that runs `TerrainTileBuilder` off the main thread is not wired yet; `RegionStreamer` builds through its source synchronously up to a per-update budget.
- `Partition.addMixel` still uses box fill (`fillChunkBox`) for direct Mixel insertion. Top column queries start from the partition's conservative highest-occupied-Y bound so they do not scan empty chunks from the top of the world.
