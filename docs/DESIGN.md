# QuiverMobile design

This document states the world model and the build rules. The model is volumetric from the bottom up. If a change adds a mesh, a surface list, a triangle test or a second copy of the world for another system, it is wrong.

## 0. Shipped boxel store

The shipped cubic-pixel path (`web/src/engine/boxel/`) keeps one `BoxelStore` (`boxel-store.js`) owned by `BoxelWorld`. One `Boxel` record has extents `x, y, z, w, h, l`, `kind` (`solid`, `water` or `sand`), `color` and `anchored`. The default Planck edge is 8 cm (`PLANCK_METRES = 0.08`, 12.5 boxels to a metre). The store owns add, remove, cut, merge, overlap and identity rules. `BoxelEdits` mixels are the solid coloured boxels of the store; `BoxelWater` is the solver over the store's water boxels (anchored sea, ocean patch, wake and splash included); `BoxelSand` is the solver over the store's sand boxels. Sand falls when unsupported, slides to a 45-degree angle of repose, piles into mounds, sleeps at rest, wakes on disturbance and sinks in water by displacing water boxels while conserving both counts. The streamer, player, renderer and shared render snapshot (water, sea and sand) read through the store, and every size conversion uses `world.planck`. Tile Mixels are big greedy boxes that grow down to the lowest unfilled boxel in the tile and can span layers and colours; each carries one picked top-boxel colour; Mixels are geometry only and the renderer draws the material base colour of the hit boxel with one random brightness per boxel. The older 10 cm core path below is kept for reference and parity tests.

## 1. The volumetric world

### 1.1 Planck: the atomic volume

- A **Planck** (PL) is the smallest cell of the world. Its edge is 10 cm (`PER_METER = 10` Plancks per metre).
- A Planck has a fixed integer address `(x, y, z)`. The address never moves.
- A Planck has a boolean `occupied` state and an `occupant()` query that returns its material properties.
- Empty Plancks are not stored and not acknowledged. There is no record for air.
- World X and Z are periodic (1000 m). Y is bounded to [-60 m, 60 m). The identity of any cell is its integer world address; array offsets and render instance indices are temporary views, never addresses.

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

### 2.2 Full-resolution chunks and the dithered far field

Terrain has one resolution: 10 cm Plancks. A terrain chunk is 100 Plancks (10 m) per edge at full 10 cm resolution; there are no LOD cell levels and no quantized cells. `ROOT` (8 PL) is the fixed octree root edge inside the partition; `CHUNK` (100 PL) is the streamed terrain chunk edge.

All core world and terrain constants live in `constants.js` (re-exported by `planck.js` and `terrain-spec.js`): `PER_METER` (10), `ROOT` (8 PL), `PERIOD` (10000 PL), `LIMIT` (600 PL), `PLANCK_EDGE` (0.1 m), `CHUNK_PLANCKS` (100 PL = 10 m), `CLEAR_RADIUS` (5 m), `LOAD_RADIUS` (10 m), `LOAD_MARGIN` (0.75 m), `PREFETCH_RADIUS` (20 m), `LOAD_REACH_PLANCKS` (107.5 PL), `PREFETCH_REACH_PLANCKS` (207.5 PL), `PREFETCH_AHEAD_PLANCKS` (20 PL = 2 m), `CHUNK_CACHE_SIZE` (64 built chunks kept for reuse), the mist band constants (`MIST_INNER`, `MIST_OUTER`, `MIST_NOISE_REACH`, `MIST_DISSOLVE_START`), the GPU layout (`HEIGHT_BIAS`, `ANCHOR_WORDS`, `SLOT_TEXTURE_WIDTH`, `SLOT_TEXTURE_HEIGHT`, `SLOT_CAPACITY`) and the grass grain scale (`GRASS_TINT_PLANCKS`, `GRASS_TINT_FREQUENCY`). `ChunkRing` in `terrain-chunk.js` chooses every 10 m chunk that touches the load circle around the player (`LOAD_RADIUS` plus `LOAD_MARGIN`, reach 10.75 m); the union of those chunks covers the smaller clear circle (`CLEAR_RADIUS`, 5 m) and the whole 5 m wide mist band between the two circles. `TerrainStreamer` builds the wanted chunks nearest-first through a chunk builder: `TerrainChunkGpu` (WebGL2 fragment shaders on the GPU when an offscreen WebGL2 canvas is present) or the CPU `TerrainChunkBuilder` as fallback and reference. The GPU builder is built from small classes (`GpuProgram`, `GpuTexture`, `GpuFramebuffer`, `GpuPass`, `HeightFieldPass`, `HeightStatsPass`, `AnchorPass`, `PrefixScanPass`, `RecordPass`). It evaluates the shared `ElevationField` (`HEIGHT_FIELD` terms) for all 100 x 100 10 cm columns in one pass; `HeightStatsPass` reduces the heights to low, high and solid volume on the GPU; for the surface layer of each 100-PL vertical layer an anchor pass writes the per-column anchor mask and count, `PrefixScanPass` computes the exclusive prefix sum on the GPU (row prefixes and row sums, row offsets and grand total; only the grand total is read back, 4 bytes), and `RecordPass` measures each Mixel's run along X and repeated rows along Z; full support layers are one prism each. The CPU builder samples the field and packs the solid body with greedy slabs (`packHeightSlabs`), so a full support layer is one prism and only the surface layer breaks into column Mixels. Both builders return the same chunk record, hold disjoint full Mixels that cover every solid Planck once, and the GPU builder falls back to the CPU builder for a chunk if its Mixel volume does not match the heights. The built heights and greedy Mixels are stored in the shared `World` (`installTerrain` / `removeTerrain`), not in the octree partition; old chunks retire only when every wanted chunk is loaded, so terrain under and ahead of the player streams in first. Any build budget left after the load circle is loaded prefetches the ring just outside it (`ringCells`, between the load circle and `PREFETCH_RADIUS`, 20.75 m), nearest to the direction of travel first; a wanted chunk that is already in that cache installs at once, and a missing one installs only after its build finishes; the view draws each new chunk solid at once when its build is complete; there is no fade-in, and a chunk that is still being built has no drawn batch. Retired chunk records move to a reuse cache (`CHUNK_CACHE_SIZE` = 64) so a chunk loaded once installs again without a new build; when the cache is full the oldest record is dropped first.

Outside the clear circle the smooth heightfield takes over through a wide, smooth circular mist band: `TerrainView` keeps terrain opaque, blends the mist colour into the smooth heightfield colour with low-frequency drifting world-space value noise and a quintic smootherstep over `[MIST_INNER, MIST_OUTER]` (5.7 m to 9.3 m, shifted by wisps of up to 0.7 m), and dissolves the last detailed pixels into the far heightfield patches behind with a stable screen-space dither (interleaved gradient noise) once the colour is already the heightfield colour; the terrain draws solid inside 5 m from the player and reaches full mist at 10 m, with the drifting noise making the mist blow clear. The load circle keeps built terrain one chunk outside the mist, so the curtain never opens onto a missing chunk. A new chunk is drawn solid at once when its build is complete; there is no fade-in. Top faces use a hash tint per Planck (`GRASS_TINT_PLANCKS = 1`), so the grass grain is proportional to the Planck size. `TerrainView` also hides chunk batches outside the camera view: chunks behind the player stay loaded in the World and are drawn at once when the camera turns back to them. `OverlayView` draws far terrain patches (64 m, 2 m step) from the same `ElevationField` and writes a different stencil value, so far patches never draw over loaded geometry. Loaded water chunks publish at full 10 cm resolution on the same 100-PL chunks, and `WaterView` draws their outside geometry. Rendering, solidity and material collision still query the one shared `World`: it combines the loaded terrain and water chunks with the partition octree for everything else.

### 2.3 Fractal addressing

The octree is a self-similar fractal addressing system for fast lookup at any depth.

- Each octree root is a cube of `ROOT` (8) Plancks per edge. Each level splits into eight equal children of half the edge. The recursion ends at one Planck.
- For a power-of-two root edge in Plancks, the depth is exact: `DEPTH = log2(ROOT)` and the leaf is one Planck.
- A uniform node at any depth collapses to boolean `true` (full) or `false` (empty), so a query can stop before the leaf.
- The address itself selects the child at each level. Child index is `x + 2*y + 4*z` (X is bit 0, Y bit 1, Z bit 2).
- With chunk-local coordinates `(lx, ly, lz)` and `bit(l, i) = floor(l / 2^i) mod 2`:

```
digit(i) = bit(lx, i) + 2 * bit(ly, i) + 4 * bit(lz, i)      in [0, 8)
M = sum over i = 0 .. DEPTH-1 of digit(i) * 8^i             in [0, 8^DEPTH)
```

The path descends most significant digit first, `i = DEPTH-1 .. 0`. `M` is the Morton code of the leaf Planck. Prefix form: `P' = 8 * P + c` at each child `c`. Parent is `floor(P / 8)`; last child is `P mod 8`.

Inverse: `digit(i) = (M >> (3*i)) & 7`; each local axis is rebuilt from bit 0/1/2 of every digit; world address is `ROOT * c + local`.

### 2.4 Hashed roots

- One root is fixed to one chunk address `(cx, cy, cz)`. Roots live in a hash table keyed by that fixed location.
- The key comes from chunk coordinates only, never from occupied content. Inserting or clearing matter never changes which tree holds a Planck.
- A missing root answers empty.
- Chunk coordinates use Euclidean floor division, so negative addresses stay ordered: world `-1` maps to chunk `-1`, local `ROOT - 1`.

## 3. Current core implementation

Files in `web/src/engine/core/`:

- `constants.js` — every fixed number of the core world and terrain: the Planck edge (`PER_METER = 10`), the octree root (`ROOT = 8`, `DEPTH = 3`), chunk and world sizes (`CHUNK = 100`, `PERIOD = 10000`, `LIMIT = 600`), the load and prefetch circles, the mist band, `HEIGHT_FIELD`, the GPU texture layout and the grass grain scale. `planck.js` and `terrain-spec.js` re-export these values.
- `planck.js` — Planck address class, re-exported world constants, `wrap`, `chunkCoord`, `localCoord`, `tileHash`, `decompose`, `addressFrom`. Full addressing comments live here.
- `mixel.js` — Mixel prism record: bounds, extents, volume, metres, `contains`, `intersects`, `occupantAt`.
- `octree.js` — `buildChunk`, `chunkOccupied`, `setChunkOccupied`, `fillChunkBox`, `chunkKey`, and the hashed `Partition` (`addMixel`, `addMixels`, `occupiedAt`, `mixelAt`, `entryAt`, `occupantAt`, `topOccupiedAt`, `topSolidAt`, `raycast`, `planck`, `chunk`, `clear`). Roots are single-level 8-PL octrees in the same hash table, with one column index.
- `raycast.js` — flattened, stackless mixel ray traversal. Each mixed fixed root is flattened into flat bit layers: ROOT-PL root, ROOT/2-PL coarse blocks (one byte mask each), 8-PL bricks and 1-PL leaves (`ROOT^3` bits per root). The layers are a cache derived from the root octree; `addMixel`, `install` and `removeMixels` clear the affected root cache. `traceRay` walks the ray with a hierarchical DDA: an empty layer cell is left in one jump to its exit face, and a non-empty cell is the first hit. There is no recursion and no stack; X and Z wrap over the fixed period and Y is clipped to `[-LIMIT, LIMIT)`. The octree stays the one source of truth for occupancy, solidity and collision outside loaded terrain chunks.
- `packer.js` — `packMixels`: greedy maximal-volume disjoint Mixels over a rectangular occupancy mask; `packHeightfield`: fast greedy voxel meshing for heightfield layers; `packHeightSlabs`: greedy column-scan slabs for one full-resolution terrain layer; `packColumnCodes(opts)` and `packColumnRanges`: fast columnar greedy packing for 1-Planck column water (with a `span` option for 100-PL layers).
- `material.js` — frozen `Material` record (view palette and collision parameters) and the shared `MaterialRegistry`; built-in `earth` and `water` records.
- `world.js` — `World`: owns one `Partition`, one `MaterialRegistry`, the loaded terrain chunks (`terrain`) and loaded water chunks (`waterChunks`), and is the single query/insert surface for rendering, solidity and material collision. `topOccupiedAt` answers the highest full Planck in a column from terrain, water and the partition; `topSolidAt` skips non-solid matter such as water by reading the registry, so ground contact never stands on water. `raycast` returns the first occupied Planck along a straight ray through the partition and terrain chunks (`raycastTerrain`, 10 cm DDA), with its owning Mixel and resolved material.
- `elevation-field.js` — `ElevationField`: periodic terrain height in Plancks, the same height function the working sandbox uses; the formula terms are the shared `HEIGHT_FIELD` record from `terrain-spec.js`.
- `terrain-spec.js` — re-exports the terrain constants and the frozen `TerrainSpec` view from `constants.js`: 10 cm Planck, 100-PL (10 m) chunk, 5 m clear circle, 10 m load circle, 0.75 m load margin, 20 m prefetch ring, 2 m prefetch bias, mist band inner/outer/noise/dissolve values, `HEIGHT_FIELD` terms, GPU texture layout and the grass grain scale.
- `terrain-tile-builder.js` — `TerrainTileBuilder`: builds one fixed terrain tile into per-layer chunk octree roots and full Mixel records. Full support layers are one prism; the surface layer builds its two chunk roots from column min/max heights and packs columns with `packHeightfield`, with no dense 3D mask.
- `terrain-source.js` — `TerrainSource`: pairs one field, tile builder and `World`; builds tiles, installs their prebuilt chunk roots and Mixels in bulk, removes them, and answers `tileOccupied` from tile roots. Legacy fixed-root tile path, kept for parity tests.
- `region-streamer.js` — `RegionStreamer`: loads the fixed tiles within a reach around a position nearest-first through a `TerrainSource`, installs them into the `World`, and retires tiles after the new position is fully covered. Legacy tile streamer, kept for parity tests.
- `terrain-chunk.js` — `ChunkCell`, `ChunkRing`, `TerrainChunkBuilder` and `createChunkRecord`: `ChunkRing.loadCells` returns every 100-PL chunk column that touches the load circle (reach `LOAD_REACH_PLANCKS` = 107.5 PL) nearest-first, and `ChunkRing.prefetchCells` returns the prefetch ring up to `PREFETCH_REACH_PLANCKS` (207.5 PL); `chunkCells` / `ringCells` are thin wrappers around the shared `chunkRing` planner. `TerrainChunkBuilder.buildChunk(cx, cz)` samples `ElevationField` for all 100 x 100 columns at full 10 cm resolution and packs each 100-PL vertical layer with greedy slabs (`packHeightSlabs`), returning the heights, greedy Mixels and the shared chunk record (`createChunkRecord`). `CLEAR_RADIUS`, `LOAD_RADIUS`, `LOAD_MARGIN` and `PREFETCH_RADIUS` are re-exported from `terrain-spec.js`.
- `terrain-chunk-gpu.js` — `TerrainChunkGpu` with the pass classes `GpuProgram`, `GpuTexture`, `GpuFramebuffer`, `GpuPass`, `HeightFieldPass`, `HeightStatsPass`, `AnchorPass`, `PrefixScanPass` and `RecordPass`: builds one 100-PL chunk on the GPU with WebGL2 fragment shaders in an offscreen canvas. `HeightFieldPass` writes the 100 x 100 column heights in Plancks from the `HEIGHT_FIELD` terms (integer lattice hash and smooth noise); `HeightStatsPass` reduces the heights to low, high and solid volume on the GPU (100 row fragments, then 1 total fragment); for each surface layer `AnchorPass` writes a per-column level bitmask of new Mixel runs and the anchor count, `PrefixScanPass` computes the exclusive prefix sum on the GPU (row prefix + row total, row offsets + grand total; the CPU reads back only the 4-byte grand total), and `RecordPass` measures the run along X and the repeated rows along Z for each slot. Heights and Mixel records are read back into the same chunk record as the CPU builder through `createChunkRecord`; full support layers are one full-chunk Mixel each, and the builder falls back to `TerrainChunkBuilder` when WebGL2 is missing, the field is not the standard `ElevationField`, the slot texture overflows, the GL context is lost or the Mixel volume does not match the heights. GPU float heights can differ from the CPU field by one Planck (10 cm) on rare columns.
- `terrain-streamer.js` — `TerrainStreamer`: streams the load circle into the shared `World` nearest-first up to a per-update budget through `TerrainChunkBuilder` or an injected builder such as `TerrainChunkGpu`, reports `{type: 'add'|'remove', id, chunk}` changes, answers `chunkAt(x, z)`, and retires old chunks only when every wanted chunk is loaded. Retired records move to the reuse `cache` (at most `CHUNK_CACHE_SIZE` = 64 records; when it is full the oldest record is dropped first), so a chunk loaded once is installed again without a new build; leftover budget builds the prefetch ring ahead of time (sorted around a point `PREFETCH_AHEAD_PLANCKS` = 2 m ahead in the walk direction) and puts those records in the same cache.

Constants in the core:

| Constant | Value | Meaning |
| --- | --- | --- |
| `PER_METER` | 10 | 10 cm Planck edge |
| `ROOT` | 8 PL | Plancks per partition octree root edge (0.8 m) |
| `CHUNK` | 100 PL | streamed terrain/water chunk edge (10 m, full 10 cm resolution) |
| `CHUNK_SIDE` | 100 | chunks per axis in the periodic world (`PERIOD / CHUNK`) |
| `DEPTH` | 3 | 8 -> 4 -> 2 -> 1 Planck |
| `SIDE` | 1250 | partition roots per axis in the periodic world (`PERIOD / ROOT`) |
| `PERIOD` | 10000 PL | 1000 m period along X and Z |
| `LIMIT` | 600 PL | vertical half-extent; Y in [-60 m, 60 m) |
| `WIDTH` | 16 PL | 1.6 m legacy streamed tile width |
| `CLEAR_RADIUS` | 5 m | inner clear circle: no mist inside it |
| `LOAD_RADIUS` | 10 m | outer full-mist circle: the far heightfield takes over |
| `LOAD_MARGIN` | 0.75 m | loaded reach past the load circle (`LOAD_REACH_PLANCKS` = 107.5 PL) |
| `PREFETCH_RADIUS` | 20 m | outer edge of the prefetch ring (`PREFETCH_REACH_PLANCKS` = 207.5 PL) |
| `PREFETCH_AHEAD_PLANCKS` | 20 PL | prefetch bias point, 2 m ahead in the walk direction |
| `MIST_INNER` / `MIST_OUTER` | 5.7 m / 9.3 m | smootherstep mist blend edges (`CLEAR_RADIUS` +- `MIST_NOISE_REACH`, 0.7 m) |
| `HEIGHT_BIAS` | 4096 | signed height bias in the GPU height texture |
| `SLOT_TEXTURE_WIDTH` x `SLOT_TEXTURE_HEIGHT` | 128 x 64 | Mixel slots per surface layer (`SLOT_CAPACITY` = 8192) |
| `GRASS_TINT_PLANCKS` | 1 PL | grass grain cell width (10 cm, `GRASS_TINT_FREQUENCY` = 10 cells/m) |

`ROOT` is a power of two Plancks, so equal 8-way splits reach exactly one Planck at its leaf. Streamed 100-PL chunks are keyed by `chunkId(cx, cz) = wrap(cx, CHUNK_SIDE) + CHUNK_SIDE * wrap(cz, CHUNK_SIDE)`.

Tree node representation: boolean `true`/`false` for a uniform node, `Array(8)` for an internal mixed node, and boolean at a size-1 Planck leaf. The canonical tree has no brick and no bit mask. Ray traversal keeps a derived flat layer cache (coarse blocks, bricks and Planck bits) on mixed chunks only; it never stores world state and is rebuilt from the chunk root after a change.

Worked address example: world `(923, 2, 903)` lies in root `(115, 0, 112)` at local `(3, 2, 7)`. Path digits are `4 -> 7 -> 5`; Morton code `M = 317`. `addressFrom(115, 0, 112, 317)` returns `Planck(923, 2, 903)`.

Root hash:

```
chunkKey(cx, cy, cz) = (wrap(cx, SIDE) + SIDE * wrap(cz, SIDE)) * HEIGHT + (cy + HEIGHT / 2)
```

`HEIGHT = LIMIT / ROOT = 75` vertical roots; `cy` runs from `-75` to `74`.

Files in `web/src/engine/view/`:

- `scene-rig.js` — `SceneRig`: WebGL2 renderer, camera, scene, sky shader, lights and fog; `pose`, `resize`, `render` and `draw`. Setup values match the working view.
- `terrain-view.js` — `TerrainShader`, `ChunkBatch` and `TerrainView`: `TerrainView` draws stored World Mixels as instanced boxes, one batch per 10 m chunk keyed by `chunkId`, and `ChunkBatch` owns one batch's mesh, `aFade` / `aGrid` attributes and fade state. `apply(changes)` draws a new chunk solid at once from its stored Mixels and removes a retired chunk at once, with no fade-in or fade-out stage. `TerrainShader` builds the opaque shader from the terrain constants: terrain draws solid inside 5 m of the player and blends to the smooth heightfield colour through a drifting, low-frequency wisp noise and a quintic smootherstep band to 10 m, then dissolves the last detailed pixels into the far patches with a stable screen-space dither (interleaved gradient noise). Top faces get a grass grain hash tint per Planck (`GRASS_TINT_FREQUENCY` cells per metre), so the pattern scales with the Planck size. `pose(position, camera)` also hides batches outside the camera view, so chunks behind the player stay loaded in the World but are not drawn. `tick(now)` advances the mist clock. Instance matrices are chunk-local and the mesh is posed at the nearest periodic chunk origin. It reads `world.mixels`; it never edits or removes records for display. Also exports the shared ground palette, `mixelMatrix` and the dither constants.
- `water-view.js` — `WaterView`: draws the outside of the wet Planck volume as filled water cubes with a clean outside, no inner faces and no tiled wave texture. For a passive column volume it builds geometry per water chunk (`buildChunkGeometry`): merged top runs and only exposed side faces, with no 3D volume scan and no wall at the unloaded streaming edge. The generic 3D path remains for deviation maps. Water batches carry the same dithered fade as terrain and share TerrainView batches and dirty-chunk rebuilds; the water material writes stencil 1.
- `overlay-view.js` — `OverlayView`: display-only `grid` and `volume` mode uniforms shared with TerrainView, plus far terrain patches from `ElevationField` and flat sea-level caps for unloaded far tiles. Far patches and caps use a stencil `NotEqual 1` material so they never draw over detailed terrain or water that writes stencil 1. Far patches are visual smoothness only.
- `inspector.js` — `Inspector`: walks the ray through `world.raycast` (the flattened hierarchical mixel traversal) and checks the water volume first through its column ray traversal (`water.raycast`) when available; simple water predicates without column data keep the sampled fallback. Answers from the shared World and water volume and returns the owning Mixel, its registry material and the same hint text the working sandbox uses.

Files in `web/src/engine/play/`:

- `player.js` — `Player`: movement, look, jump, flight and ground contact on the shared World. Ground support samples the swept footprint and reads the highest solid Planck per column through `world.topSolidAt`, so water in the same tree is not ground; walking, flying, gravity, step-up and the water body record keep the working sandbox constants and formulas.
- `controls.js` — `Controls`: keyboard, pointer drag, tap, joystick and button bindings with the working sandbox key map; `input()` returns the snapshot `Player.step` reads. It reports input through callbacks and never edits the World.
- `hud.js` — `Hud`: the sandbox markup, CSS, hint line, stats plate and button state. It shows the fixed core world size (`SIDE` = 1250) and 10 m chunk coordinates; position, MIXEL count and fps strings keep the working format.

Files in `web/src/engine/water/`:

- `settings.js` — `WaterSettings`: frozen sea level and wet threshold for the passive water volume.
- `surface-solver.js` — `SurfaceSolver`: passive 1-Planck column water surface. Each horizontal Planck column has one integer surface height: the column floor comes from `World.topSolidAt` and the column is wet over `[floor, surface)`, with `surface = seaLevel` where the terrain floor is below sea level. Empty columns stay dry (`floor = -LIMIT`). No particles, worker or GPU solver.
- `column-waves.js` — `ColumnWaveSolver`: columnar water wave solver on the 1-Planck columns. Each wet column in a square window around the player stores a continuous surface offset `h` (Plancks) and vertical velocity `v` (Plancks/s); the height-field wave equation runs semi-implicit Euler substeps with damping, reflecting dry-land/window edges and a border sponge. Wind gusts and a submerged moving body (trough under it, rim and bow wave around it) excite waves. The window recentres by copying overlapping columns; columns outside the window are at rest.
- `water-volume.js` — `WaterVolume`: water query interface for the view and inspector (`occupied`, `amount`, `floor`, `surface`, `column`, `raycast`, `changes`, `dirty`). `surface(x, z, floor)` rounds the wave solver's offset to a whole Planck top on wet columns, clamped to the bed, so wet Plancks stay full cubes; dry land and columns outside the window keep the flat sea level. `column(x, z)` returns `{floor, surface}` with one floor query. `raycast(origin, direction, {start, reach})` in Planck space walks the 1-Planck horizontal columns with a DDA (`water-ray.js`) and intersects each column's `[floor, surface)` wet range directly, returning the first wet Planck with its amount and distance; there is no per-step sampling. `changes` is an empty `Map`; `dirty` holds core tile hashes.
- `water-ray.js` — `traceWaterColumns`: column ray traversal for any column water volume. It steps horizontal Planck columns in ray order, clips each column interval to the bounded Y slab and the wet height range, and confirms the Planck with `occupied`/`amount` when present. X and Z wrap over the fixed period.
- `wet-plancks.js` — `WetPlanckPublisher`: publishes one fixed tile's wet Plancks into the shared `World` as full Mixels with the shared water material, packing each wet layer with `packColumnCodes` (one prism per full layer, columnar greedy runs otherwise). It removes them when the tile retires, follows streamer adds/removes, and marks the core tile hash and its four edge neighbours in `volume.dirty` so neighbouring water faces rebuild cleanly. `refresh(tile)` follows local wave surface changes: it caches column floors and top heights, repacks only touched Y layers, swaps the old and new layer Mixels in the shared `World`, keeps the published Mixel array identity and returns whether anything changed. It never exceeds solid terrain and never overlaps it.

Files in `web/src/game/` for the live passive path:

- `live-session.js` — `LiveSession`: headless state for the live shell. Owns the shared `World`, `TerrainSource`, `RegionStreamer`, `ColumnWaveSolver`, `WaterVolume`, `WetPlanckPublisher` and `Player`; streams terrain and water around a position, advances the column waves with the player's water body (`stepWater`), publishes quantized wave tops to the World and dirty tiles at 20 Hz, restores tiles the moving wave window leaves behind, queues changes for the views, and answers the visual far-water query for unloaded columns from the shared `ElevationField`. No DOM code.
- `passive-sandbox.js` — `startPassiveSandbox`: the shipped live shell. Connects `Hud`, `Controls`, `SceneRig`, `TerrainView`, `WaterView`, `OverlayView`, `Inspector` and `Player` to one `LiveSession` with `gpu: true`, so terrain chunks are built on the GPU when WebGL2 is available and on the CPU otherwise. There is no SPH worker or GPU pass on this path.
- `sandbox.js` — legacy shell kept in place for parity comparison until it is retired.

Core tests in `web/test/core/` cover Planck addressing, Mixel bounds, the unit-Planck chunk octree, the hashed partition, greedy packing, the material registry and `World`. Parity tests check the built-in `earth`/`water` palette values against the working sandbox and check `World` occupancy against a working legacy terrain tile at sampled Plancks.

Terrain tiles follow the sandbox streamer: X spans two fixed chunks (`WIDTH = 16 PL`), Z spans one fixed chunk (`ROOT = 8 PL`), and the tile is built in layers of one Y chunk. Each layer stores the octree roots for its two fixed chunks and its packed Mixels. Tile indices wrap on the fixed period, so a tile address always covers the same Plancks. Terrain is solid below the height field down to `-LIMIT`, stored as real full Mixels; uniform layers collapse to one full-prism Mixel and boolean `true` roots, and only layers the surface crosses are packed from a dense mask. `Partition.install` / `World.install` store prebuilt chunk roots with their Mixels in bulk; `removeMixels` removes records and rebuilds or deletes the trees they touched. Terrain parity tests compare the new elevation, tile heights, tile root queries and `World` occupancy against the working legacy `elevation`, `makeTile` and `tileOccupied` at sampled Plancks.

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

The shipped page runs the cubic-pixel atomic-volume world (`web/src/engine/boxel/`). Its full architecture spec is [BOXEL.md](BOXEL.md): the world model, the one-way data pipeline of the generator and streamer, the OOP consumer layer, stage contracts, invariants, tests and change rules. In short:

**Data-oriented, single-direction generator and streamer** (frozen records and pure functions; stage `n` imports only the stages before it):

- `web/src/engine/boxel/boxel-spec.js` (stage 0) holds the constants: `PLANCK_METRES` (0.08, the edge of one Planck, the atomic volumetric spatial unit: an 8 cm cube, 12.5 to a metre), `SCREEN_PIXEL_SIZE` (1, minimum screen pixels per cell before the next coarser level), `LOD_LEVELS` (6), `VIEW_METRES` (58), `BLUR_METRES` (22, blur start), `HAZE_METRES` (58, full blur at the view edge), the terrain material ids and boxel colors (`SOIL_COLOR` `0x634024`, `GRASS_COLOR` `0x307829`, `STONE_COLOR` `0x707378`, `ROCK_COLOR` `0x716b61`, `SAND_COLOR` `0xd8c48f`, `SNOW_COLOR` `0xe8eef4`, `GRASS_DRY_COLOR` `0x5f8a36`, `GRASS_LUSH_COLOR` `0x1f5a23`, `PLACE_COLOR` `0xc98a4b` sandstone kept for engine edits, `MAX_COLOR`; color 0 is air), `SOIL_DEPTH_METRES` (0.10) -> `SOIL_DEPTH` (1), `ROCK_DEPTH_METRES` (0.20) -> `ROCK_DEPTH` (3), the surface thresholds (`ROCK_SLOPE` 0.46, `SLOPE_SAMPLE_METRES` 0.35, `ROCK_EDGE_AMOUNT` 0.10, `ROCK_EDGE_SCALE`, `SAND_HEIGHT` 5.9, `SNOW_HEIGHT` 12.0, `TONE_DRY` 0.15, `TONE_LUSH` -0.25), the home spot (`HOME_X`, `HOME_Z`, `HOME_YAW`, `HOME_PITCH`), the edit box capacity, the terrain seed and the streaming numbers (`TILE_CELL_METRES` 3.2 -> `TILE_CELLS` 40, `STREAM_WINDOW` 8, `STREAM_BUDGET` 8, `STREAM_CACHE` 512, `STREAM_PREFETCH` 4). All physical sizes are metre constants converted once with `PLANCK_METRES`; shared step, hash, water solver and player constants live in this spec and are imported by the systems.
- `web/src/engine/boxel/terrain-curve.js` (stage 1) holds `createSeededCurve` and the pure seeded functions `curveLattice`, `curveNoise`, `curveHeightMetres`, `curveTone`, `curveGlsl`, `curveMarchSlope`, `normalizeCurve` and `DEFAULT_CURVE`. Any curve record defines solidity: whatever lies below the curve is solid (`heightMetres(x, z)`, `glsl()`, `slopeBound`; `tone(x, z)` optional). The default seeded curve is seeded value noise from `TERRAIN_SEED` with the same integer lattice hash on the CPU and in GLSL; four octaves from `CURVE_OCTAVES` and ridge terms from `CURVE_RIDGES` make hills, ridges and peaks about 0 to 19 m high, a tone noise from `CURVE_TONE_FREQUENCY` gives wide material regions, and `marchSlope = slopeBound * 0.5` is the step slope.
- `web/src/engine/boxel/terrain-field.js` (stage 2) holds `createTerrainField`, `DEFAULT_FIELD` and the pure functions `fieldHeightMetres`, `fieldHeightBoxels`, `fieldColumnTop`, `fieldColumnTopMetres`, `fieldGradient`, `fieldSurfaceMaterial`, `fieldSurfaceAt`, `fieldMaterialAt`, `fieldColorAt`, `fieldSolidAt` and `fieldGlsl`. A field record is `{kind, planck, curve, slopeBound, marchSlope, hasTone}`; it fills Plancks with colored solid boxels on demand through the height rule and the surface rule (`surfaceMaterialFor`: rock from slope plus rough noise, then snow, sand and grass tones), with rock or soil and stone below (`layerMaterial`); 0 is air. The CPU mirror, streamed tiles and the GLSL `baseColor` rule share it.
- `web/src/engine/boxel/boxel-tile.js` (stage 3) holds `buildTile` and the pure derivations `tileSurface`, `tileSurfaceAtCell`, `tileMaterialAtCell`, `tileColorAtCell`, `tileMaterialAt`, `tileColorAt`, `tileSolidAt`, `tileColumnTop`, `tileColumnTopMetres`, `tileContains`, `tileMixels`: a frozen tile record for a streamed square of `cells x cells` columns at level `k` (cell edge `2^k` Plancks) with boxel heights from the curve, a boxel-averaged coarse color and greedy disjoint Mixels that carry the boxel `color` property (surface layer, soil band, rock band and stone body). A tile holds no reference to its field and no cached derivations.
- `web/src/engine/boxel/boxel-streamer.js` (stage 4) holds `createStreamer`, `stepStreamer`, `streamerTileCoord`, `streamerTileAt`, `streamerColumnTop`, `streamerColumnTopMetres`, `streamerColorAt`, `streamerMixels`. The streamer is a frozen state record; `stepStreamer(streamer, x, z)` is a pure reducer that returns `{streamer: next, events}`. Each step installs cached tiles first, builds missing window tiles nearest-first within `budget`, retires tiles that leave the window into a reuse cache at once (so the loaded set never grows past the window), prefetches the square band around the window with leftover budget, and reports `events` (`changed`, `added`, `removed`, `built`, `prefetched`, `cacheHits`). Tiles depend only on the curve and tile coordinates, so a seeded curve always rebuilds the same boxels. `BoxelWorld` asks the streamer first and falls back to the field outside the window.

**OOP consumers** (own state, hardware and time; read the records, never write them):

- `web/src/engine/boxel/boxel-world.js` and `boxel-edits.js` hold the CPU mirror (`BoxelWorld`, with `setStreamer` for the streamer state record; lookup order edit, streamed tile, field), sparse per-column colored edits (0 is a dug hole), cube block edits (`setBlock` sets an n x n x n cube), the greedy Mixel merge of equal colors (X, then Z, then Y) and the fine 1 x 1 x 1 boxel DDA raycast.
- `web/src/engine/boxel/boxel-player.js` holds `BoxelPlayer` (stands on boxel column tops, simple sandbox movement numbers; `home()` returns to the home rise from `HOME_X`, `HOME_Z`, `HOME_YAW` and `HOME_PITCH`), and `web/src/engine/play/controls.js` holds `Controls`.
- `web/src/game/boxel-renderer.js` holds `BoxelRenderer`: a terrain-only ray march whose shader is built from `fieldGlsl(field)` with clearance steps, a boxel column probe per LOD level, true 1 x 1 x 1 Planck hits at level 0 near the camera. From `BLUR_METRES` distance blur grows in the one pass: far cells grow into wider boxel-averaged columns up to `BLUR_CELL_SPAN` screen pixels (fewer probe columns), the per-boxel grain fades, and the hit colour blends into haze, complete at `VIEW_METRES`. There is no offscreen target and no separate blur pass. Each hit gets `hillLight` from the terrain slope, blotchy tone on rock and stone, and only the colour property of the boxel it hits from one rule (`layerColor`) with no top or side cases and no fine-lookup fallback. One random brightness from `hashCell(hit.cell, hit.level)` per hit boxel multiplies that material base colour and fades out with distance; there is no albedo table and no edit texture. Mixels are geometry only and add no colour rules. Every hit has no dark seams; the distance blur and haze hide the cell pattern at the view edge. The render scale adapts to frame time between `MIN_QUALITY` (0.4) and 1: it starts at 1, drops by 0.8 after two frames slower than 50 ms and rises by 1.05 after 20 frames faster than 40 ms, capped at `MAX_PIXELS` (480 000). The frame loop is recursive `requestAnimationFrame`, with the frame step capped at `FRAME_MAX_DT` (0.1 s).
- `web/src/game/boxel-sandbox.js` holds the `BoxelSandbox` class (created by `startBoxelSandbox(app)` from `web/src/main.js`): it owns the frame loop, steps the streamer with the player position, hands the next streamer record to the world with `world.setStreamer`, renders and shows the streamed tiles, boxels, cache size and fps in the HUD. The app shows terrain with its sea and the player-reactive ocean patch (docs/WATER.md, W4) stepped with `BoxelWater.step`: it has no resting demo pond, no aim dot, preview cube, brush slider or dig and place buttons. Controls are the Home, Fly and Jump buttons, the joystick, drag look and the keys W, A, S, D and F; the hint reads `Drag to look · Walk with W A S D or the stick · Fly to explore the hills`.
- `web/test/boxel/boxel-world.test.js` covers the spec rule, terrain materials and GLSL twin, terrain population, edits, greedy Mixel merge and pack layout, raycast with dig and player movement. `web/test/boxel/boxel-streamer.test.js` covers the seeded curve (seed determinism, slope bound, GLSL twin), any-curve solidity, surface material variety, tile boxel results and greedy Mixel coverage at level 0 and coarse levels, streamer window, budget, cache, retire and world integration, frozen records with no back-references, and the pure streamer reducer with its events.

The earlier atom ring stays in the repo but is not loaded by the shipped entry:

- `web/src/engine/atom/atom-world.js` holds `AtomWorld` and `AtomPlayer`.
- `web/src/game/atom-renderer.js` holds `AtomRenderer`.
- `web/test/atom/atom-world.test.js` covers it.

The passive Mixel sandbox stays in the repo but is not loaded by the shipped entry:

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
2. `ElevationField`, `TerrainChunkBuilder`, `TerrainChunkGpu`, `TerrainStreamer` (and the legacy `TerrainTileBuilder`, `TerrainSource`, `RegionStreamer` kept for parity) — done in the core; full-resolution 100-PL chunks built on the GPU (CPU fallback) and streamed into the shared `World`; parity tests in `web/test/core/terrain-parity.test.js`; wired into the live passive path.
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

- The shipped entry runs the cubic-pixel atomic-volume world. A Planck is the atomic volumetric spatial unit: an 8 cm cube (one cubic pixel, `PLANCK_METRES = 0.08`, 12.5 to a metre). Solidity comes from a curve: any curve record gives a height and whatever lies below it is solid. The default `createSeededCurve` is seeded value noise: four octaves and one ridge octave make hills, ridges and peaks, a tone noise gives wide material regions, so one seed gives the same landscape on the CPU and in GLSL. A shelf of three smooth cosine swells, anchored at the home rise and faded in from 60 m to 200 m from home, lifts land up to about +100 m and pulls sea regions down to about -100 m around sea level 0 m, while the hills near home keep their shape; sea level is `SEA_LEVEL_METRES` (0 m), boxel row 0 is the world floor at `WORLD_FLOOR_METRES` (-100 m) and `WORLD_TOP_METRES` is 100 m. Water fills every column below sea level down to the terrain (`fieldSeaAt` and `fieldSeaDepthMetres`); the renderer draws the sea as anchored coarse sea boxes in `BoxelWater.sea` (`rebuildSea`), built around the camera from the same curve; when the player is in the sea zone, `BoxelWater.updateOcean` carves a small dynamic ocean patch under the player so the water reacts with crests, droplets and splash drops. Every solid boxel that fills a Planck has a `color` property (sRGB hex `0xRRGGBB`): the top boxel has its surface material color (rock `0x716b61` on steep or high rough ground, snow `0xe8eef4` above `SNOW_HEIGHT`, sand `0xd8c48f` below `SAND_HEIGHT`, and grass in dry `0x5f8a36`, plain `0x307829` or lush `0x1f5a23` tones from the tone noise), under rock lie `ROCK_DEPTH` rock boxels, under other surfaces `SOIL_DEPTH` soil boxels (`0x634024`), then stone (`0x707378`), and air is color 0. Boxels are populated on demand from one column height rule and one material rule in the CPU mirror and in the shader (`baseColor`); no 3D array is stored. The streamer (`createStreamer` and the pure reducer `stepStreamer`) streams an 8 x 8 window of fine boxel tiles (`TILE_CELLS` columns each, `TILE_CELL_METRES` 3.2 m square at `PLANCK_METRES`) around the player within a per-frame budget (8 tiles), with a 512-tile reuse cache and a 4-tile prefetch band; streamed tiles give colored boxel results (column tops, boxel colors, greedy Mixels with a `color` property) to `BoxelWorld` and the player, and the field answers outside the window. Near the camera level 0 hits are 1 x 1 x 1 Plancks; further out the probe uses coarser cells of 2^k Plancks. From `BLUR_METRES` a pixel blur grows with distance, lets far probe cells cover more pixels (fewer columns to walk) and blends the hit colour into haze, complete at `VIEW_METRES`. The app shows terrain with its boxel sea and the player-reactive ocean patch (docs/WATER.md, W1–W4), stepped with the fixed-step `BoxelWater` physics: there is no dig, place, aim dot, preview cube or brush slider; the engine keeps `BoxelWorld.setVoxel`/`setBlock`, the `BoxelEdits` Mixel store and the fine DDA raycast, but the app does not use them. The player starts at the home rise (`HOME_X` 4, `HOME_Z` -4, `HOME_YAW` 3.67, `HOME_PITCH` -0.16) that faces a rocky, snow-capped hill. The renderer marches the curve directly on the GPU and does not read streamed tiles. The shader draws only the colour property of the boxel hit from the `layerColor` rule, with no top or side cases, no fine-lookup fallback and no albedo table, and gives each hit light from the terrain slope (`hillLight`) and blotchy tone on rock and stone; it also draws boxel water from the `BoxelWater` snapshot (dynamic boxes face-shaded `WATER_COLOR`, anchored sea boxes depth-tinted from shallow teal to deep `WATER_COLOR`, and an underwater filter from the snapshot flag): near the camera every terrain hit keeps its boxel look: one material base colour per boxel, one gentle brightness per boxel and no seams, so the terrain stays a mosaic of 3D pixels without dark contour rings or separate side colours; pixel blur grows from `BLUR_METRES` (22 m) and is complete at `VIEW_METRES` (58 m), so the view edge is fully blurred into haze. The render scale adapts to frame time (0.4 to 1) so slow devices stay usable. CPU and GPU curve floats can round a coarse or fine column differently by one boxel on rare columns. On-device APK performance has not been verified. The generator and streamer are a one-way data pipeline of frozen records and pure functions; the world, edits, player, controls, renderer and app shell are classes; `docs/BOXEL.md` is the full architecture spec. The earlier atom ring and the passive Mixel path below stay in the repo but are not loaded by the shipped entry.
- The passive path runs on the shared core `World` with 10 cm Plancks and a load circle of full-resolution 100-PL (10 m) chunks around the player, with a 5 m clear circle and a wide, smooth circular mist band from 5 m to 10 m that dissolves into the far heightfield patches with a screen-space dither. The legacy 10 cm / 4 m chunk path remains in `web/src/game/sandbox.js`, `engine/space/` and `engine/render/sandbox-view.js` until it is retired.
- The live water path is columnar: a 1-Planck column surface with a local height-field wave window and wet Plancks in the shared World, with no particles and no water worker. `WaterView` uses the `WaterVolume` interface with core tile dirty hashes and an empty `changes` map, and builds columnar top/side geometry instead of scanning the 3D wet grid. Wave tops publish at 20 Hz so the World and tile geometry stay smooth; wind stops when the player is high above sea level, and flat tiles cost no updates. The legacy SPH water remains only on the legacy path and is not loaded by the shipped entry.
- Far water caps outside streamed terrain use the shared `ElevationField` as a visual fallback; they are not stored in the World.
- The shipped live path builds terrain chunks on the GPU through `TerrainChunkGpu` (WebGL2 fragment-shader passes for the 100 x 100 10 cm heights, the GPU height reduction, the GPU prefix scan and the surface Mixels) when an offscreen WebGL2 canvas exists, with the CPU `TerrainChunkBuilder` as fallback. GPU float heights can differ from the CPU double-precision field by one Planck (10 cm) on rare columns. All terrain numbers are defined once in `constants.js`; the grass grain on rendered top faces is one Planck per tint cell.
- `RegionStreamer` builds legacy terrain tiles synchronously on the main thread up to a per-update budget. `TerrainStreamer` builds chunks synchronously through its builder up to a per-update budget; the GPU build reads its integer textures back on the main thread.
- On-device APK performance has not been verified.
- Terrain tiles build full chunk roots from column min/max heights and install them in bulk through `World.install`. `TerrainView` instance matrices are tile-local and posed at the nearest tile origin. A worker entry that runs `TerrainTileBuilder` off the main thread is not wired yet; `RegionStreamer` builds through its source synchronously up to a per-update budget.
- `Partition.addMixel` still uses box fill (`fillChunkBox`) for direct Mixel insertion. Top column queries start from the partition's conservative highest-occupied-Y bound so they do not scan empty chunks from the top of the world.
