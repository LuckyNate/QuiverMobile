# Plancks — volumetric water simulation (proposal)

**Status: W1 (water store and render), W2 (gravity, free-surface integer transport, residual accumulation), W3 (sparse layered pressure, momentum ledger, solid moves) and W4 (waves, 13-direction surface cohesion, detached drops, ballistic movement, splash boxes, the boxel sea and the dynamic ocean patch that reacts to the player) are implemented. W5 is design only. The sea is boxel water too: anchored coarse sea boxels (water boxels with `anchored: true`) live in the world's one `BoxelStore` and are drawn from the same render snapshot (section 9.5). `BoxelWater` is the solver over the water boxels of that store; sea, ocean patch, wake and splash are all water boxels there. The same store and snapshot carry `sand` boxels as a third kind: `BoxelSand` steps them (fall, slide to 45 degrees, mound, sleep/wake, sink in water by displacing water boxels) and the snapshot carries each sand box's own colour for the opaque sand shader branch.**

This document is the revised water simulation specification for the shipped cubic-pixel world at `PLANCK_METRES` (`web/src/main.js` → `BoxelSandbox`, specified in [BOXEL.md](BOXEL.md)). It replaces an external research report that was written without access to this repository. Section 2 checks every base assumption of that report against the real code, lists the gaps and records the decisions taken here. Sections 3 to 16 are the revised specification and the revised development plan.

The governing separation of the report stays:

> Physics decides the direction, rate and magnitude of fluid motion.
> Occupancy transport decides exactly which integer addresses become empty and which become occupied.
> Local cutting and merging update the rectangular representation of that result.
> The existing volumetric renderer consumes the updated occupancy.

## 1. Recommendation

Add water to the shipped boxel world as a **separate, sparse set of integer rectangular boxes** on the Planck grid at `PLANCK_METRES`, rendered inside the existing fragment shader, and moved by a **conservative integer transport** driven by a **sparse pressure and momentum model**.

The recommended solution is a synthesis. No published solver already meets Plancks' rules: volume-of-fluid solvers allow fractional cells, particle solvers carry auxiliary state, and level-set methods lose volume. Plancks requires binary occupancy and an exactly conserved integer count.

Concrete shape for this repository:

1. **Terrain does not change.** The stage 0–4 generator and streamer pipeline stays exactly as [BOXEL.md](BOXEL.md) defines it. The terrain height field and `BoxelEdits` stay the only source of solid matter. Water never writes to them.
2. **Water is one OOP consumer subsystem.** A new `BoxelWater` class owns the water boxes, a coarse-cell index, the contact patches, the momentum and pressure data and the sub-Planck residuals. It is not a stage of the data pipeline. Pure geometry helpers can be module-level functions; the state lives in the class. This keeps rules R1 to R8 of [BOXEL.md](BOXEL.md) intact and keeps "data-oriented generator and streamer, OOP for the rest" true.
3. **Rendering is one shader extension.** `BoxelRenderer` gets a small water block: a uniform list of up to `WATER_RENDER_BOXES` (64) boxes and a slab test in the ray marcher. No second renderer, no depth buffer, no textures, no copy of the world.
4. **Solid contact is analytic, not a second occupancy.** Because the shipped solid world is a column height field plus sparse edits, water-solid contact areas come from column tops over a box footprint. They are far cheaper than a general 3D solid contact graph.
5. **Physics is built in the order that proves the hard invariant first:** integer geometry and rendering (W1), gravity and free-surface integer transport with residual accumulation (W2), sparse pressure and momentum with moving-solid displacement (W3), cohesion and detached drops (W4), then measured affine interior reduction and device profiling (W5).
6. **Every phase has tests that run on the CPU with no GPU and no app.** Custom terrain curves (`createTerrainField(planck, curve)`) make analytic test tanks, ramps and basins cheap.

### 1.1 What is better than the original report

| Area | Original report | This revision |
| --- | --- | --- |
| Landing zone | Assumes a stored volumetric occupancy world and a renderer that reads it | Uses the shipped height-field boxel world as is; adds one sparse water store and one shader block |
| Solid boundary | A general solid contact graph beside water patches | Analytic from column tops and edits over a box footprint, cached and run-compressed |
| Water material | Assumed to exist | Water boxes are implicitly water; `WATER_COLOR` is one spec constant |
| Renderer | "The existing renderer consumes the updated occupancy" | Concrete contract: frozen render snapshot, uniform AABB list, nearest 64 boxes, ray test in front of the terrain hit |
| Architecture | Abstract pseudocode with no class or module boundary | OOP `BoxelWater` consumer, pipeline untouched, one frozen snapshot record for the renderer |
| Pressure for tall boxes | Warns that one pressure per mixel is wrong but leaves it open | One pressure unknown per box first; split pressure layers inside a box (geometry stays whole) when a box is taller than `WATER_PRESSURE_LAYER_BOXELS` |
| Moving solids | Stone scene assumes a solid dynamics system | Step input `{solidMoves}` for tests and scenes; the player stays out of water in W1–W3 |
| Cross-chunk | Assumes an existing index that lets mixels span chunks | Water's own coarse-cell index; streamer tiles and the 8 x 8 window never affect physics |

## 2. Fit to the shipped boxel world

### 2.1 What exists today

| Subsystem | Module | What it does | What it does not do |
| --- | --- | --- | --- |
| Entry | `web/src/main.js` | starts `startBoxelSandbox(app)` | — |
| Stage 0 Spec | `engine/boxel/boxel-spec.js` | all boxel numbers, material ids 0..8, colors, `PLANCK_METRES = 0.01` | no water constant |
| Stage 1 Curve | `engine/boxel/terrain-curve.js` | frozen seeded curve record; height, tone, slope bounds, GLSL twin | — |
| Stage 2 Field | `engine/boxel/terrain-field.js` | pure solidity from the curve: column `(wx, wz)` holds `fieldHeightBoxels` boxels; surface material; color; `fieldGlsl`; sea rule `fieldSeaAt` below sea level | no stored boxels, no caches; the sea is drawn as anchored sea boxes from `BoxelWater` |
| Stage 3 Tile | `engine/boxel/boxel-tile.js` | frozen `TILE_CELLS` x `TILE_CELLS` fine-column tile record; pure derivations; `tileMixels` greedy render boxes | tiles are derived from the field and equal it at level 0 |
| Stage 4 Streamer | `engine/boxel/boxel-streamer.js` | frozen streamer record, pure `stepStreamer` reducer, 8 x 8 tile window, 512 cache, prefetch, queries | window bookkeeping only; never changes the field |
| World | `engine/boxel/boxel-world.js` | CPU mirror owning one `BoxelStore`; lookup order edit, streamed tile, field; `setVoxel`, `setBlock`, `raycast`, `columnTop` | the renderer reads only the water snapshot |
| Store | `engine/boxel/boxel-store.js` | all `Boxel` records of every kind; add, remove, cut, merge, overlap, identity | geometry only; no simulation state |
| Edits | `engine/boxel/boxel-edits.js` | solid coloured boxels of the store; greedy `Mixel` merge; 2048-box GPU pack | no separate edit store |
| Player | `engine/boxel/boxel-player.js` | walk and fly on `world.columnTopMetres` | no solid body; the sandbox passes its feet position and velocity to the ocean wake |
| Renderer | `game/boxel-renderer.js` | one full-screen WebGL2 ray march of `fieldGlsl(field)` | reads no tiles, edits, Mixels or world; no textures; no depth buffer; no occupancy uniforms |
| Sandbox | `game/boxel-sandbox.js` | frame loop: player, streamer, water step with the player wake, sea rebuild, ocean patch, renderer, HUD | no water dig, place or pour controls |
| Legacy 10 cm path | `engine/core/*`, `engine/water/*`, `game/passive-sandbox.js` | hashed octree `Partition` with cross-chunk Mixels, columnar `SurfaceSolver`, `ColumnWaveSolver`, `WaterVolume`, `WaterView` | not loaded by `main.js`; 10 cm, height-column water only |

The report's assumed structure — a stored occupancy world with a spatial index and a renderer that draws updated occupancy — exists only on the legacy 10 cm path, and that path is not shipped. The shipped world is analytic: a pure height field evaluated on demand on the CPU and in the GPU shader.

The shipped terrain has a sea: sea level is 0 m, the shelf curve spans about -100 m to +100 m far from home, and every column below sea level is water from sea level down to the terrain (`fieldSeaAt`, `fieldSeaDepthMetres`). The sea is boxel water: the renderer draws it from anchored coarse sea boxes in `BoxelWater.sea` (`rebuildSea(pose)`, section 9.5), and `BoxelWater.boxes` holds the dynamic water bodies on the box grid at `PLANCK_METRES`; there is no resting demo pond. When the player is in the sea zone, `updateOcean(pose)` carves the top `SEA_PATCH_LAYERS` layers of the `SEA_PATCH_METRES` (0.24 m, `SEA_PATCH_BOXELS` boxels) cell under the player out of the anchored sea as simulated water (section W4).

### 2.2 Gaps in the original report

| # | Report assumption | What the code actually has | Decision in this revision |
| --- | --- | --- | --- |
| G1 | The shipped world has an authoritative volumetric occupancy structure | Shipped entry is the analytic height field; no 3D array, no chunk voxel index; `Mixel` is a derived render box | Terrain stays analytic and read-only; water is a new sparse box set (D2, D3) |
| G2 | "The existing volumetric renderer consumes the updated occupancy" | `BoxelRenderer` builds its shader from `fieldGlsl(field)` and reads no tiles, edits, Mixels or world | Add one water ray test inside the same fragment shader from a frozen snapshot (D6) |
| G3 | Chunk ownership of water mixels must be verified | Shipped path has no chunk ledger; streamer tiles are a `TILE_CELL_METRES` (0.64 m) visual window and stay equal to the field | Water has its own coarse-cell index; boxes span cells; the streamer window never affects physics (D4) |
| G4 | Water material fits the existing material storage | Solid boxels carry only an sRGB color; material ids are terrain ids 0..8 | Water boxes are implicitly water; add `WATER_COLOR` to the spec (D3) |
| G5 | A mixel store can hold water geometry | `BoxelEdits` is a per-boxel per-column `Map`; `mixels()` re-merges everything and caps at 2048 boxes; a 100 x 100 x 100 box would be 1,000,000 entries | New dynamic sparse box store with local cut and merge; `BoxelEdits` unchanged (D3) |
| G6 | A moving stone can displace water | No moving solids in the shipped path; `BoxelPlayer` collides with column tops only; no dig or place UI | Step input `{solidMoves}` for tests and scenes; player-water interaction stays out of scope (D8) |
| G7 | Architecture is open ("abstract pseudocode") | `BOXEL.md` fixes frozen records and pure functions for stages 0–4, OOP consumers, rules R1–R8 | Water is an OOP consumer, not a stage; one frozen render snapshot record (D5, D10) |
| G8 | Performance unmeasured; device unknown | Software-WebGL VM measurements from the earlier build are not yet repeated at 1 cm; on-device APK unverified | Measure W1 and W2 geometry cost before any pressure tuning; 5–10 ms is a target, not a result |

### 2.3 Decisions

| Id | Decision |
| --- | --- |
| D1 | Base is the shipped boxel path at `PLANCK_METRES` only. The legacy 10 cm path and `engine/water/*` stay untouched and unloaded. |
| D2 | Terrain is read-only for water. Solids are the field height plus `BoxelEdits`. A water Planck may only exist where `world.colorAt(wx, wy, wz) === 0` is air. |
| D3 | Water is a sparse set of disjoint integer boxes in fine Planck coordinates with half-open ranges. All boxes are water. `WATER_COLOR = 0x2a8fb0` goes in `boxel-spec.js` (same value as the legacy water material in `engine/core/material.js`). |
| D4 | The water store has its own coarse-cell index, `WATER_CELL_METRES = 5.0` -> `WATER_CELL_BOXELS` (a 5 m cube at `PLANCK_METRES`; 500 boxels at 0.01). Boxes may span cells and are never split at a cell, tile or window edge. |
| D5 | `BoxelWater` in `engine/boxel/boxel-water.js` is the OOP owner of all mutable water state. It reads the world and the spec. It never writes to the field, tiles, streamer or edits. It exposes one frozen render snapshot record. |
| D6 | `BoxelRenderer` gets a water block in its existing fragment shader: up to `WATER_RENDER_BOXES = 64` boxes in uniforms, nearest first, slab test before the terrain hit. No second renderer, no depth buffer, no textures. |
| D7 | Water-solid contact comes from column tops over a box footprint (field plus edits), run-compressed and cached per box. The cache drops when the box geometry changes or `BoxelEdits.revision` moves. |
| D8 | Moving solids enter only as `solidMoves` in the water step input, used by tests and scripted scenes. The player is not a water solid in W1–W3. |
| D9 | Physics order: W1 store and render, W2 gravity and free-surface integer transport, W3 sparse pressure and momentum with solid moves, W4 cohesion and detached drops, W5 affine interior reduction and profiling. |
| D10 | Stages 0–4 and rules R1–R8 do not change. The only stage-0 change is the water constants needed by the consumers and the shader. |

## 3. Research and why it fits

### 3.1 Goldade, Aanjaneya and Batty (2020): affine fluid regions

The interior of a coarsened liquid region is described by an analytically divergence-free affine velocity field. A 3D affine region needs eleven velocity degrees of freedom, whatever the number of underlying cells. The formulation couples those reduced velocities to the surrounding pressure solution.

This is the strongest match for large water boxes. A box can move, rotate, shear and strain internally without changing any occupied address. Plancks stores the box extent separately from its motion parameters. More complex motion triggers local refinement, not an occupancy edit. The paper's Houdini implementation does not show direct coupling of arbitrary rectangular regions in real time; adopt the mathematics, not the application.

- Paper: https://uwspace.uwaterloo.ca/items/ce37c9ad-5b74-4a98-be01-b200381c0f21
- Full paper: https://cs.uwaterloo.ca/~c2batty/papers/Goldade2020/reduced_fluids.pdf
- Reference source (MIT): https://github.com/rgoldade/ReducedFluids

### 3.2 Ando and Batty (2020): adaptive octree liquid pressure

An adaptive pressure discretization handles unequal-sized neighbors and finer resolution near the moving interface. Pressure work can follow a sparse, face-connected hierarchy and need not scale with the smallest unit everywhere.

Plancks adopts sparse stencils and coarse-to-fine coupling. A water box is any rectangular prism, not an octree cube, so the paper's coefficients are not assumed valid. A face-area over distance stencil is the first experiment; a variational or interpolated stencil is the upgrade for high aspect ratios and off-center faces. The paper's examples are offline and its surface tracking is not needed here.

- Paper: https://uwspace.uwaterloo.ca/items/30e1ddf8-fb83-450b-a5ce-6a1339e72133
- Full paper: https://cs.uwaterloo.ca/~c2batty/papers/Ando2020/Ando2020.pdf
- Framework: https://ryichando.graphics/shiokaze/ and https://github.com/ryichando/shiokaze

### 3.3 Chentanez and Müller (2012): mass-conserving Eulerian liquid

Conservative free-surface liquid advection without Lagrangian particles, including moving solid boundaries, with interactive examples. The conserved scalar can deviate from physical volume and needs a correction step. Plancks goes further: never store a partial Planck of liquid, and conserve the integer count at every committed step. Borrow the conservative transport idea, not the density field.

- Paper: https://matthias-research.github.io/pages/publications/masscon_sca.pdf
- Record: https://diglib.cgv.tugraz.at/items/d0199e87-1f0d-4230-8a0c-657d2fb9914e

### 3.4 Weymouth and Yue (2010); Popinet (2009)

Weymouth and Yue identify directional-splitting errors in conservative Cartesian volume-of-fluid transport. Independent axis operations can look correct locally and still break global conservation when combined. Integer equality alone is not enough if momentum and continuity are wrong. Popinet combines adaptive discretization, conservative phase transport and pressure-balanced surface tension; Basilisk is a readable reference for momentum and capillary terms. Use the principles; do not adopt fractional cells or interface reconstruction.

- Conservative VOF: https://www.sciencedirect.com/science/article/pii/S0021999109006974
- Adaptive surface tension: https://doi.org/10.1016/j.jcp.2009.04.042
- Basilisk: https://www.basilisk.fr/src/vof.h , https://basilisk.dalembert.upmc.fr/src/momentum.h , https://www.basilisk.fr/src/tension.h

### 3.5 Bridson and Müller-Fischer (2007): practical pressure solver

The standard course notes on incompressibility, pressure projection, boundary conditions, advection and stability. The public-domain preconditioned conjugate-gradient code is a good numerical reference for the first sparse pressure solver.

- Notes and solver: https://www.cs.ubc.ca/~rbridson/fluidsimulation/

### 3.6 Method selection

| Method | Volume behavior | Suitability |
| --- | --- | --- |
| Dense voxel or MAC simulation | Expensive per fine cell | Reference only; poor scaling at `PLANCK_METRES` |
| Heightfield or shallow water | Cannot show arbitrary submerged geometry, overhangs or detached drops | Reject as the authoritative solver. The legacy 10 cm columnar water is this kind |
| SPH, PIC/FLIP, MPM | Particle or hybrid state; a different representation | Do not adopt as authoritative geometry |
| Binary cellular automaton | Easy exact volume accounting; weak momentum and wave behavior | Useful first baseline for integer transport (W2) |
| Adaptive finite volume and pressure projection | Supports conservative flux and variable-sized regions | Best initial mathematical foundation (W3) |
| Affine / reduced interior flow | Very compact incompressible interior motion | Best advanced interior optimization (W5) |

The solution is the last two combined with Plancks' integer occupancy transport, after the W1–W2 baseline is measured.

## 4. Authoritative representation and invariants

### 4.1 The three sets

| Set | Owner | Representation | May water change it? |
| --- | --- | --- | --- |
| Terrain solid | `terrain-field.js` (pure) | Column top `top(wx, wz) = fieldColumnTop(field, wx, wz)`; a boxel is solid when `wy <= top` | No |
| Edited solid or hole | `BoxelEdits` (`boxel-world.js`) | Per-column `Map(y -> color)`; color 0 is a dug hole; other colors are placed solid boxels | No |
| Water | `BoxelWater` over `BoxelStore` | Store water boxels in fine Planck coordinates; `anchored: true` for sea, `kind: 'water'`, `color: WATER_COLOR` | Yes, the solver changes its water boxels |
| Sand | `BoxelSand` over `BoxelStore` | Store sand boxels in fine Planck coordinates; `kind: 'sand'`, own `color` (default `SAND_COLOR`), `anchored: false` | Yes, the solver cuts and inserts its sand boxels and swaps with water boxels |

A solid query for water is `world.colorAt(wx, wy, wz) !== 0` (edit wins, then field at streamer level 0; the streamed tiles equal the field there). A committed water Planck is always in air: it never overlaps terrain, an edit, another water box or a sand box. A committed sand Planck likewise never overlaps terrain, an edit, water, sea or another sand box.

A **water box** is a `Boxel` record with extents `x, y, z, w, h, l`, `kind: 'water'`, `color: WATER_COLOR` and `anchored` (true for sea boxes). It covers the half-open range `[x, x+w) x [y, y+h) x [z, z+l)` in fine Plancks at `PLANCK_METRES`. `w`, `h`, `l` are positive integers. The store owns its id, add, cut, merge and overlap rules.

The coarse index is `WATER_CELL_BOXELS` derived from `WATER_CELL_METRES = 5.0` (a 5 m cube at `PLANCK_METRES`; 500 boxels at 0.01). It maps a coarse cell key to the ids of boxes that intersect the cell. A box may span many cells and is never split. Water boxes are not tied to streamer tiles (`TILE_CELLS` boxels from `TILE_CELL_METRES = 0.64`, 64 at 0.01) or the 8 x 8 window.

### 4.2 Units

`h = PLANCK_METRES = 0.01` m (1 cm). With water density `rho = 1000` kg/m^3:

```
N = w * h_extent * l            occupied Plancks in a box
V = N * h^3                     cubic metres
m = rho * V                     kilograms
```

One 1 cm Planck holds 1 mL and about 1 g of water. A 100 x 100 x 100 Planck box holds 1 m^3 (1000 L), about 1000 kg. Volume counts are kept exact in safe integers (`<= Number.MAX_SAFE_INTEGER`); a check rejects any box or total that would pass that limit.

### 4.3 Invariants

| Id | Invariant | Enforced by |
| --- | --- | --- |
| I1 | Each Planck is empty, solid terrain or edited solid, water or sand. No overlaps. | `addBox`/`addSand` and commit validation against `world.colorAt` and the water/sand indexes |
| I2 | Water boxes are pairwise disjoint in committed state. | Commit validation on the proposal snapshot; tests over random operations |
| I3 | In a closed system with no authorized source or sink, the total water Planck count is exactly constant. | Integer proposals; per-component removal and insertion balance; tests |
| I4 | A converging water-water or water-solid contact is a collision. No penetration then correction. | Swept span validation before commit; solid moves reject impossible displacement |
| I5 | Chunk, cell, tile and window boundaries have no physical meaning. | Water index and tests across cell and streamer-window edges |
| I6 | Geometry changes only by local box add, cut, split and merge. | `BoxelWater` geometry operations; tests |
| I7 | Advection inside occupied water changes no address. | Patches carry internal flux; only boundary transfers cut or add boxes |
| I8 | No stored fraction. Pressure, velocity, momentum and pending residuals are float metadata, never occupancy. | Types: box extents are integers; residuals are separate float state |
| I9 | Momentum changes only by gravity, pressure work, viscous exchange, wall reaction and explicit dissipation; numerical loss is reported. | Momentum ledger checked in tests |
| I10 | Water is deterministically ordered: boxes by id, patches by canonical id. | Stable sort keys and snapshot proposals |

## 5. Geometry, store and sparse contact graph

### 5.1 Water box store

`BoxelWater` reads and updates the water boxels of the world's one `BoxelStore` (`engine/boxel/boxel-store.js`). `BoxelWater.boxes` is the store's dynamic water view, `BoxelWater.sea` its anchored water view (the `anchored` flag is a boxel property) and `units` the store's exact dynamic water boxel count. The same store also holds the sand boxels (`kind: 'sand'`, `BoxelSand.boxes`, `sandUnits`); the store owns add, remove, cut, merge, overlap and identity for every kind. A sand boxel that rests above a water cell swaps with it in `BoxelSand`: the sand moves down one cell, the displaced water boxel is inserted into the sand's old cell, and both exact counts stay constant. Store operations for water:

| Operation | Behavior |
| --- | --- |
| `addBox(box)` | Validate positive integer extents and non-overlap with solids and water; insert, index into the cells it intersects, bump `revision`. Returns the new id or a rejection reason; never applies partially |
| `cutBox(id, prism)` | Subtract an axis-aligned prism from one box. The remainder is up to six disjoint boxes made by sequential orthogonal cuts (X, then Y, then Z). Exact; no enumeration of the box interior |
| `mergeNeighbors(id)` | Merge two boxes when their union is itself a box and the result is still water and valid. Local only |
| `waterAt(wx, wy, wz)` | Coarse cell lookup, then containment test on the listed ids |
| `units` | Exact total Planck count, kept incrementally and asserted against the sum of boxes in tests |
| `connected()` | Components over water-water patches, for transport balance |

Subtracting a prism from a box by three sequential cuts:

```
cut X: [x, px) and [px + pw, x + w)           (when they overlap)
cut Y: same on each remainder
cut Z: same on each remainder
```

This gives at most 6 disjoint rectangular remainders with no interior work. There is no global maximal-repacking each step. Merge only when the union is a rectangle. A merge that loses a momentum description must first transfer the old momentum to the merged box; merging never silently drops opposing momentum (W3).

### 5.2 Shared boundary patches

A water box touches another box or the solid world along an axis when the faces meet and the ranges on the other two axes share a positive-length range. The shared patch uses those tangential intervals:

```
X patch between A and B:  xA + wA = xB  (or the reverse)
tangential lengths:       Ly, Lz
physical area:            A = Ly * Lz * h^2
```

A patch has one canonical owner, two endpoints, an axis, an area and one shared flux. The reverse direction is never stored as a separate transfer. Patch ids are built from the sorted endpoints so the order is stable:

```
axis|loPlane|lo1|lo2|hiPlane|hi1|hi2
```

Three kinds of patch:

| Kind | Carries | Occupancy change |
| --- | --- | --- |
| Water-water | Pressure, momentum, viscous exchange | None inside the water; internal flux only |
| Water-solid | Collision, impulse, solid boundary condition | None; flux is zero normal to a fixed solid |
| Water-air | Free surface; gauge pressure 0 (plus optional capillary pressure) | Removal or insertion at this patch |

One large boundary may touch many smaller boxes. Each contact is its own patch, so a large face against three small boxes is three canonical patches. Patches are created, updated or dropped only for boxes whose geometry changed or became newly adjacent; never by scanning all Plancks.

### 5.3 Solid contact from the height field

The shipped terrain is a column height field. For a water box `B` and a footprint column `(wx, wz)`:

```
top(wx, wz) = world.columnTop(wx, wz)      // edit or terrain top, integer boxel index
```

- **Bottom patch:** columns in the footprint where `top + 1 === B.y` are solid contact of area `1 * 1 * h^2` each. Columns where `top + 1 < B.y` have air below the box (free surface underneath).
- **Side patch:** for the X face at `B.x - 1`, each column `(B.x - 1, wz)` with `top >= B.y` adds a solid contact over heights `[B.y, min(B.y + B.h - 1, top)]`. Runs of equal height are compressed into one patch. The +X face is symmetric, and Z faces use rows.
- **Top patch:** free surface against air, never solid (the water box lies above the terrain top by I1).

There are no water Plancks inside solids, so a box never cuts through terrain. A hollow under an overhang or an edited hole is open space; water there is legal and touches solid only where the column tops reach it.

The solid contact for a box is cached. It is recomputed only when the box geometry changes or `BoxelEdits.revision` moves (an edit added or removed a solid boxel). A 1 m x 1 m footprint costs at most 10,000 column-top reads on a rebuild, and only for boxes that changed.

### 5.4 Dirty lists

Keep separate dirty lists for geometry and for physics. Only geometry changes need renderer updates and box recutting. Physics-only changes (velocity, pressure, residual) never touch the boxes.

## 6. Physics: pressure and momentum

### 6.1 Initial sparse pressure model

Every active water box carries mass, linear momentum and per-patch normal velocity. The water boxes form a sparse graph through their shared patches. Every oriented patch has area `A` and normal velocity `u`. The swept volume over a step `dt` is:

```
Q = A * u * dt
```

The pressure projection corrects tentative patch velocities so a full liquid region does not gain or lose volume by divergence. For a first-order orthogonal connection between water boxes `i` and `j`:

```
u_ij = u*_ij + dt * (p_i - p_j) / (rho * d_ij)
```

`d_ij` is the normal distance between pressure samples: the sum of the two half-extents along the axis for a water-water patch; the distance to the free surface for a box at the surface; zero flux for a solid patch (prescribed velocity). The pressure solves the discrete volume balance:

```
sum over patches of (A_ij * u_ij) + prescribed_solid_flux = 0
```

The system is sparse: a matrix-free operator, cached adjacency, warm-started preconditioned conjugate gradients, and a pinned pressure or mean-zero gauge for a fully closed component.

At the air interface the gauge pressure starts at zero, plus optional capillary pressure. Gravity must be balanced by pressure at hydrostatic equilibrium. A single pressure per tall box is wrong: the hydrostatic gradient over 1 m is 10 kPa. Fix in this revision: a box keeps its geometry whole, but its pressure unknown is split into horizontal layers of `WATER_PRESSURE_LAYER_BOXELS` (from `WATER_PRESSURE_LAYER_METRES = 1.0`, 100 Plancks at 1 cm) when the box is taller than one layer. Each layer has one node at layer mid-height, with a face per pair of touching layer patches. W3 implements layers; a column of `3 * WATER_PRESSURE_LAYER_BOXELS` Plancks has 3 nodes and holds at rest, and the dam-break wave test runs on boxes shorter than one layer (1 node) and taller stacks.

The two-point stencil assumes suitable orthogonal geometry. Rectangular boxes can have tangentially offset centers and extreme aspect ratios. Benchmark the area over distance stencil first; replace it with a compatible face interpolation or a variational pressure operator if surface errors appear. The operator stays symmetric and positive semidefinite for CG, with nullspace handling.

### 6.2 Collisions are not enough for water

The engine's axial adjacency collision rule remains the geometric constraint. A liquid must answer a converging velocity by spreading pressure and momentum through its connected volume; independent elastic bounces of large water boxes would look like rigid blocks. Use normal contact constraints and pressure balance together. Internal contacts apply equal and opposite impulse. A moving solid gets the reaction. Mass flux carries the donor's momentum. Pressure does work and moves momentum; viscosity dissipates kinetic energy. Do not force kinetic energy to stay constant under viscous or inelastic processes.

Viscosity is a conservative pairwise momentum exchange across water-water patches, limited by the step and relative velocity. Equal and opposite exchanges add no net momentum.

### 6.3 Affordable interior dynamics: affine regions

Advanced interior representation (W5):

```
u(r) = U + B * (r - c)
```

`c` is the center of mass, `U` a three-component translation velocity and `B` a 3 x 3 velocity gradient. Incompressibility needs `trace(B) = 0`; the matrix has eight independent entries, plus `U`, so eleven in total. The antisymmetric part of `B` is rotation, the symmetric trace-free part is stretch and shear. Occupancy stays the same until an occupancy boundary changes.

For a rectangular patch, the integral of a linear normal velocity is its area times the value at the patch centroid. If the velocity changes sign inside a patch, subdivide the patch or integrate the positive and negative parts separately.

Mass and inertia come analytically from box extents. For cell-center samples on an axis of length `n`, the mean squared offset is `(n^2 - 1) / 12 * h^2`. This avoids summing individual Plancks. Generalized impulses come from patch pressures and forces; solve the coupled constraints with a generalized mass operator, never by assigning each box an independent affine field. Refine the physics representation locally when contact residuals, flow gradient or surface motion need more detail; refinement is extra physics metadata on the same boxes, not a second occupancy world.

Start with linear momentum and patch velocities. Add affine fields only after baseline water behavior is measured.

## 7. Exact integer occupancy transport

The pressure step produces continuous requested volumes. The occupancy step turns a physically feasible part into integer volumes. Rounding each patch on its own can disagree, drift or be locally infeasible.

### 7.1 Proposal and commit

Each step:

1. From the snapshot of current boxes, build candidate fluxes and swept regions from the projected patch velocities and moving solid boundaries.
2. Convert requested volume to Planck units: `Q_units = A * u * dt / h^3`. Add to the float residual of the patch. Sub-Planck motion stays in the residual until it reaches one Planck.
3. Take the signed integer part `q = trunc(residual)` and keep `residual - q`. Clamp `q` to the feasible capacity: donor box extent at this patch, receiver air space, no overlap with solids or other pending insertions.
4. Proposals include inward removals at wetted faces (cut a layer from the donor box) and outward insertions at free faces (add a layer box).
5. Build connected components over water boxes linked by water-water patches and candidate internal paths. Inside one component, total removals must equal total insertions. Fix any mismatch with local augmenting paths along the component's water graph, or cancel the unmatched part back into residuals. Never solve a deficit by moving water to an unrelated boundary.
6. Validate the whole proposal set against one snapshot before any change: donor capacity, non-overlap, air-only receivers, solid moves, component balance. Commit all paired removals and insertions atomically. Commit cannot fail after validation.
7. Apply cuts, insertions and local merges. Any infeasible residual stays uncommitted for a later, smaller or corrected step.
8. Move momentum with the committed units. Reconcile projected against realized flux. Large quantization gaps trigger a smaller step, not unchecked pressure drift.

A phase can pass water through a fully occupied chain without changing internal occupancy: water-water flux carries the momentum, and only the upstream and downstream boundary boxes are cut or added. Flow balance still follows that connected path and its capacity.

### 7.2 A stone entering water

Suppose a moving solid's next valid position needs 500 Planck addresses now occupied by water. The proposed position is not committed and is not an overlap.

1. The solid move and the pressure solution decide the reaction and the routes for the displaced water.
2. The transaction must vacate those 500 water addresses and put the same 500 into free addresses. The free addresses may include space the solid just left. The pressure and momentum solution, local capacity and transport constraints choose the distribution.
3. If there is no place for the water — for example a fully filled sealed container — the solid move is rejected. Apply the reaction impulse and retry a feasible, smaller motion. No water disappears and the solid does not penetrate.
4. A splash is a set of actual detached water boxes created by the response. It is not a visual effect.

In this repository, the step input is `{solidMoves: [{from, to}]}`. A solid move is a box transaction that is checked by the same validation. In W3 the tests use scripted stones. The app has no moving solid in the water until a later decision (D8).

### 7.3 Avoiding holes and tunneling

At 3 m/s a body covers 10 cm in one 30 FPS frame, 10 Plancks. A one-Planck move per frame is not enough. Use swept spans and adaptive substeps, and never let a transfer skip through a solid boundary. The simple explicit one-Planck boundary prototype needs `dt <= h / |u| = 3.3 ms` at 3 m/s before a safety factor, at least ten substeps per 33 ms frame. Swept conservative transport reduces this load but does not remove every stability or accuracy limit. The first version (W2) caps `dt` and substeps instead of assuming it is safe.

## 8. Cohesion, droplets and surface tension

### 8.1 Compactness for detached drops

A detached drop of fixed volume seeks a compact shape. Corners of a nearly cubical group are candidates to vacate; nearby lower-radius addresses receive the same volume. For a small detached drop, the centered squared-distance sum is:

```
C = sum(|r_k - c|^2) = T - |S|^2 / N
S = sum(r_k),  T = sum(|r_k|^2)
```

For a rectangular box on cell-center coordinates, `S` and `T` are analytic; no per-Planck enumeration is needed. An equal-volume removal and insertion candidate changes `S` and `T` analytically, so the exact change in `C` is cheap to score. This contracts the drop in all directions and avoids favoring long prisms. Never apply it to a whole lake: that would create unphysical forces and collapse real flows. Apply it only to small detached connected drops or local patches.

### 8.2 Local surface energy for connected liquid

Physical surface tension reduces interfacial area. A cheap local occupancy energy counts water-air transitions along axial, face-diagonal and body-diagonal directions. A 13-direction undirected stencil is less axis-biased than exposed axial faces alone. These extra directions estimate shape only; collisions stay axial. Score the change in this local energy when exchanging equal volumes of occupied and empty patches. Near a flat surface the term should be small; sharp protrusions pay more. Gravity, wetting and momentum still compete with surface tension: never let a minimizer erase a splash before its momentum has gone.

Later, local curvature from the occupancy neighborhood gives capillary pressure at the free surface:

```
surface_pressure = atmospheric_pressure + sigma * curvature
```

A sphere of radius `R` has an ideal jump of `2 * sigma / R`, with the correct sign convention and a balanced pressure solve to avoid spurious currents.

At `PLANCK_METRES = 0.01` (1 cm) resolution, water's capillary length (about 2.7 mm) is below one Planck. The smallest detached drop holds 64 mL; fine mist, tiny beads and sub-centimeter capillary waves cannot exist as separate volumes. A stronger tunable cohesion coefficient can give rounder 1 cm-scale drops, but it is an explicit stylized approximation.

- Physical scale: https://web.mit.edu/nnf/education/wettability/gravity.html

## 9. Rendering water

### 9.1 Render contract

`BoxelWater.renderSnapshot(pose, {range = VIEW_METRES, limit = WATER_RENDER_BOXES} = {})` returns a frozen record:

```
{
  revision,                                       water revision + store sand revision this snapshot describes
  count,                                          boxes in the list, <= limit
  boxes: [{x, y, z, w, h, l, kind, color, sea}],  fine Planck coordinates, nearest first
  underwater                                      true when the camera is inside water
}
```

Each box is a dynamic water box (`kind: 'water'`, `sea: false`), an anchored sea box (`kind: 'water'`, `sea: true`, section 9.5), or a sand box (`kind: 'sand'`, `sea: false`, its own `color`). Boxes are culled to `range` around the camera (distance from the camera to the closest point of the box), sorted by that distance, then dynamic before sea, then by box id, and cut at `limit`. Boxes behind the camera are kept if their closest point is within range; the shader rejects them per ray. `underwater` is true when the camera pose is inside a dynamic water box, or inside the sea volume (below the sea surface boxel row and above the terrain top of the camera column); sand boxes are not water. The snapshot is the only water, sea and sand data the renderer reads.

### 9.2 Shader water block

`BoxelRenderer` gets four water uniforms and a static block compiled from the spec:

```glsl
const int WATER_BOXES = 64;
const int WATER_COLOR = 0x2a8fb0;
uniform int uWaterCount;
uniform int uUnderwater;               // 1 inside water, 0 above it
uniform vec4 uWaterMin[WATER_BOXES];   // xyz: min corner in metres, w: 1 sea box, 0 dynamic water or sand
uniform vec4 uWaterMax[WATER_BOXES];   // xyz: max corner in metres, w: sand colour, 0 for water and sea
```

Each pixel does the terrain march as today. It then runs a slab test against the listed boxes between the camera and the terrain hit `tT` (or `VIEW` when the terrain misses). The nearest entry `tW < tT` wins. A dynamic water box gets a simple sun and sky shade from `WATER_COLOR`; a sea box (`uWaterMin.w > 0.5`) fills the cell from sea level down to the terrain, so its hit is tinted by `seaDepth = wTop - terrainHeight(p.xz)` from shallow teal `(0.33, 0.70, 0.70)` to deep `WATER_COLOR` with the same sun factor as before. A sand box (`uWaterMax.w > 0.5`, `sea: false`) carries its colour as `-color` in `topY` and draws as an opaque face-shaded box using `colorRgb(int(-wTop + 0.5))`; it is not skipped underwater. All get the distance blur and normalized haze of terrain. A camera inside a box gets no hit for that box (entry behind the near plane); when the snapshot says `underwater`, the shader skips sea boxes so the sea volume shows the seabed, and multiplies the final colour by `(0.30, 0.62, 0.78)`. The terrain code, LOD and blur logic do not change. The shader has no analytic sea plane or `SEA`/`SEA_BOXELS` constants.

`render(pose, water = null)` stays backward compatible: with no snapshot the shader behaves exactly as before.

Uniform budget: two vec4 per box for 64 boxes is 128 vec4, plus the existing uniforms and one int (under 16 vec4). WebGL2 guarantees at least 224 fragment uniform vectors, so this fits. A texture-backed list is the upgrade if the cap becomes a limit.

### 9.3 Why this render path

- The shipped renderer is one fragment shader with no depth buffer, no textures and no CPU geometry upload. A water ray test in the same shader needs no new pipeline, keeps the existing depth and blur behavior, and cannot desynchronize from the terrain view.
- Water boxes are few after local consolidation: a pool is one box. The cap of 64 is generous for the proof of concept. When more boxes exist, water is drawn only where it matters: near the camera each box is still `PLANCK_METRES` accurate, and like terrain its grain fades from `BLUR_METRES`, with far hits averaged into wider cells, complete at `VIEW_METRES`, and its colour lerps into haze by the normalized `hazeAmount` from `HAZE_START_METRES` to `HAZE_METRES`. There is no screen-space blur pass.
- The cost is per pixel: the slab loop is skipped when `uWaterCount == 0`, and the CPU culls far and off-screen boxes before upload. Software WebGL is the worst case; measure W1 before raising the cap.

### 9.4 Render limits and later options

- More than 64 boxes in range: only the nearest 64 draw. Documented limit; the water physics still uses every box. Dynamic boxes rank before sea boxes at equal distance, so a nearby splash or ocean-patch box is never cut for a sea cell. An ocean patch takes the top `SEA_PATCH_LAYERS` layers of its `SEA_CELL_METRES` sea cell: one sea box becomes four smaller sea boxes plus the dynamic patch box (sea count +4), and the 64-box list still draws the sea whole near the deep open spot.
- The shader draws water opaque. Transparency through water to terrain is not drawn; an alpha blend of the terrain result behind a water hit is a later visual step.
- The underwater filter comes from the snapshot `underwater` flag (camera inside a dynamic box or the sea volume), not from the camera height alone: a camera on land below sea level stays dry, and an underwater camera shows the seabed because sea boxes are skipped.
- Sea boxes are coarse (`SEA_CELL_METRES` 48 m cells) and follow the curve height, not edits. A sea cell drawn over land is hidden behind the terrain in front of it.
- A real GPU and the Android device are unverified; performance of the slab loop is unmeasured.

### 9.5 Boxel sea

The sea is a set of anchored boxel-water boxes, separate from the simulated boxes:

```
SEA_CELL_METRES = 48      // coarse sea cell edge in metres
SEA_CELL_BOXELS = Math.round(SEA_CELL_METRES / PLANCK_METRES)   // 4800 at 1 cm
SEA_BUILD_INSET_METRES = 5 // sea build radius sits 5 m inside the view edge
SEA_BUILD_METRES = VIEW_METRES - SEA_BUILD_INSET_METRES   // 55 at the 60 m view
SEA_REBUILD_METRES = 12   // camera travel that triggers a rebuild
```

- `rebuildSea(pose)` runs when the camera has moved `SEA_REBUILD_METRES` from the last anchor. It clears `BoxelWater.sea` and fills it with cells whose nearest point is within `SEA_BUILD_METRES + SEA_REBUILD_METRES` (`VIEW_METRES` - 5 m + 12 m; 67 m at the 60 m view, so the sea always reaches past the view edge) of the camera and whose terrain reaches sea level: a 9 x 9 sample grid of the curve over the cell keeps the cell when the lowest sample is below `SEA_LEVEL_METRES + 0.6`.
- A sea box is a water `Boxel` with `anchored: true`, `{x: cx * C, y: 0, z: cz * C, w: C, h: seaLevelBoxels, l: C}`: from the world floor row 0 up to sea level (row `fieldSeaLevelBoxels(field)`, 10000 at 1 cm). The render snapshot carries `sea: true` for it.
- Sea boxes are not simulated: they add no `units`, no boxes to `boxes`, no pressure or transport work. They are read by `renderSnapshot` (with `sea: true`), `seaAt(wx, wy, wz)`, `seaCount`, `addBox`/drop checks and `stateAt`: a dynamic box cannot overlap a sea box, `stateAt` reports sea cells (including the carved ocean patch cell) as water so the patch slab is supported, and a drop that reaches a sea box or the patch is absorbed (removed, with its momentum booked to `ledger.boundary`).

## 10. Where water lives in the architecture

### 10.1 Modules and classes

| Item | Module | Role |
| --- | --- | --- |
| Water constants | `engine/boxel/boxel-spec.js` (stage 0) | `WATER_COLOR`, `WATER_CELL_METRES` -> `WATER_CELL_BOXELS`, `WATER_RENDER_BOXES`, `WATER_DENSITY`, `WATER_PRESSURE_LAYER_METRES` -> `WATER_PRESSURE_LAYER_BOXELS`, shared `SIM_FIXED_STEP`, solver limits, epsilons and wake coefficients |
| `BoxelWater` | `engine/boxel/boxel-water.js` (new) | OOP owner: box store, index, solid-contact cache, patches, momentum, pressure, residuals, `step(dt, input)`, `updateOcean(pose)`, `renderSnapshot(pose)` |
| Pure geometry helpers | same module, exported | `boxUnits`, `boxesIntersect`, `cutBoxes`, `canMerge`, `waterAtInBoxes`; no state |
| `BoxelRenderer` | `game/boxel-renderer.js` | Water shader block (`boxelFragmentSource`), uniform upload, `waterHit` slab test, sea depth tint, underwater filter |
| `BoxelSandbox` | `game/boxel-sandbox.js` | Owns the `BoxelWater` instance; passes the player body to `step(dt, {player})`, calls `rebuildSea(pose)` and `updateOcean(pose)` and passes `renderSnapshot(pose)` to `render` |
| Tests | `web/test/boxel/boxel-water*.test.js` | Geometry, conservation, transport, pressure, W4 waves/cohesion/drops/splash, sea boxes, render snapshot |

`BoxelWater` reads `world.field` and `world.edits` through `BoxelWorld` queries. It never calls the streamer and never reads renderer state. `BoxelRenderer` gains no knowledge of the world or the edits.

### 10.2 Class outline

```
class BoxelWater {
  constructor({world, cellBoxels, gravity = 9.81}) world for solid queries; coarse cell edge; W4 gravity
  boxes                            Map(id -> {id, x, y, z, w, h, l}) dynamic water
  sea                              Map(id -> frozen anchored sea box {..., sea: true})
  cells                            Map(cellKey -> Set/array of ids)
  motion                           Map(box id -> {vx, vy, vz}) m/s
  ledger                           {gravity, boundary, external} momentum impulses (kg m/s)
  dropRes                          Map(drop root id -> {x, y, z}) sub-Planck drop displacement
  idle                             idle substeps for the W4 cohesion gate
  units                            exact dynamic water Planck count (never includes sea)
  revision                         bumped on every dynamic geometry change (snapshot key)
  waterAt(wx, wy, wz)              point query
  addBox(box, velocity = null)     validated insert; optional launch velocity; rejects sea overlap
  cutBox(id, prism)                local subtract, returns remainder ids
  mergeNeighbors(id)               local merge when the union is a box
  rebuildSea(pose)                 rebuild anchored sea boxes around the camera
  seaAt(wx, wy, wz), seaCount      anchored sea queries
  step(dt, input = {solidMoves: []})   one simulation step; returns events
  renderSnapshot(pose, options)    frozen nearest-first render list with sea flag and underwater
}
```

### 10.3 Frame sequence

```
BoxelSandbox.frame(now)
  dt = min(FRAME_MAX_DT, max(0, (now - last) / 1000))   capped at FRAME_MAX_DT
  advance(dt)
    BoxelPlayer.advance(dt, input)
    {streamer, events} = stepStreamer(streamer, x, z)
    BoxelWater.step(dt)                        fixed-step accumulator inside; no-op when no water
  water.rebuildSea(pose)                       anchored sea boxes around the camera (after 12 m travel)
  BoxelRenderer.render(pose, water.renderSnapshot(pose))
  updateHud(now)
```

Water physics never reads the camera. The render snapshot is the only place the camera enters the water subsystem.

### 10.4 Pipeline rules

Water is not stage 5. Stages 0–4 stay the generator and streamer pipeline of [BOXEL.md](BOXEL.md). Water is a consumer like `BoxelWorld` and `BoxelPlayer`:

- R1–R7 unchanged.
- R8 (consumers own behavior): `BoxelWater` owns mutable state, hardware-free, with plain data and pure helpers inside.
- The water step is deterministic: stable ids, stable patch order, snapshot proposals.
- No water state is stored in the field, tile, streamer or `BoxelEdits`.

## 11. Chunks, streamer window and LOD

- Streamer tiles (`TILE_CELL_METRES` 0.64 m) and the 8 x 8 window are a visual window in the CPU mirror. Water physics does not use them. Solid queries at streamer level 0 equal the field; a future `level > 0` streamer must not feed water queries.
- Water boxes span coarse cells freely (D4). A box that crosses a cell boundary stays one box and one water body.
- No frustum, LOD or camera visibility rule may sleep water physics. Sleeping is based only on physics: a region sleeps when its velocities, pressure residual and residuals are below thresholds and no neighbor or solid move touches it. Wake it on a solid move, a pressure or velocity change at a neighbor, or a boundary change.
- Rendering may cull water boxes per camera (snapshot range and limit). Culling never changes the water state.
- Equivalent scenes placed on different sides of a cell or tile boundary must behave identically; this is a W1/W3 test.

## 12. Simulation sequence

`BoxelWater.step(dt, input)` in logical order. Pressure, gravity and capillary terms must be coupled consistently in the final solver; this is a decomposition, not a promise that each stage is one pass.

```
step(dt, input):
  refreshSolidCacheIfEditsMoved()
  wakeAffectedRegions()

  applyGravityAndExternalImpulses(dt)
  advectAndDiffuseMomentum(dt)
  buildTentativePatchVelocities()
  imposeSolidBoundaryConditions()
  applySolidMoves(input.solidMoves, dt)     // checked with the water transaction

  solveSparsePressureProjection(dt)         // W3; skip in W2
  applyCapillaryPressureIfEnabled()         // W4

  proposals = proposeIntegerTransfers(dt)   // W2; snapshot of boxes
  proposals = balanceComponents(proposals)
  changes = validateProposals(proposals)    // snapshot: capacity, overlap, solids, solid moves
  commitChanges(changes)                    // cut, insert, local merge; move momentum
  reconcileFlux(changes)

  updateDirtyPatchesAndPhysics()
  dropDeadPatches()
  sleepEquilibratedRegions()
  return events
```

W2 runs the same sequence with no pressure solve and a gravity and free-surface rule in place of projected patch velocities. In W2 the transport proposals come from simple head differences: a water box next to air or lower water at a side or the bottom proposes a one-layer transfer; a top free surface with air above does not rise. That baseline is deliberately not a wave model; its job is to prove the integer transaction, conservation and the box store. Measure geometry cost before adding pressure.

W3 runs the full sequence above: a sparse layered pressure projection with Jacobi-preconditioned CG, a kinematic box velocity from the projected face velocities, a gravity and boundary momentum ledger, scripted solid moves and per-column flux residuals. Implementation notes are in section 14.

## 13. Expected performance

At `PLANCK_METRES = 0.01` (1 cm):

| Water region | Occupied Plancks | Boxes if uniform |
| --- | --- | --- |
| 1 m cube | 1,000,000 | 1 |
| 4 m cube | 64,000,000 | 1 |
| 10 m cube | 1,000,000,000 | 1 |
| 10 m x 10 m surface, 1 Planck deep | 1,000,000 | 1 if rectangular |

A moving interface is more fragmented than a flat one. These are compression examples, not a promise of one pressure unknown or one operation for a big body.

With `M` active boxes, `F` shared patches, `K` pressure iterations and `R` local recut operations, the work model is `O(K * (M + F))` for the sparse matrix-free solve, plus geometry work and neighbor index work for affected boxes. Real cost also depends on preconditioning, patch subdivision, routing, allocation and rendering synchronization.

A 30 FPS frame is 33.3 ms. The provisional water CPU target is 5–10 ms per rendered frame, set after measuring the render budget. Use fixed-step simulation timing and bounded work. Never drop physics time, and never create or destroy water because the CPU is overloaded.

Optimizations to keep:

- Integer positions and extents; safe-width arithmetic for counts.
- Typed arrays or pooled records for active box and patch state.
- Cache adjacency and pressure coefficients until topology changes.
- Warm-start pressure; add a coarse preconditioner if needed.
- Refine dynamic physics locally when the current parameters cannot represent the flow.
- Recut only real occupancy changes; defer non-essential recompression.
- No global searches, whole-volume decompression or per-frame allocation churn.
- Process detached drops with the same store and motion model.
- Consider workers or WebAssembly only after W5 profiles name a bottleneck. Three.js is not used by the shipped boxel renderer.

Worst case: a large turbulent or fragmented boundary layer; pressure and routing can dominate even when little geometry changes. Reduced interiors improve expected scaling but do not guarantee a frame rate.

Measured basis: the earlier build ran at about 5–6 fps in the VM's software WebGL at quality 0.5; those numbers were not repeated after the 1 cm Planck change. On-device APK performance is not verified.

## 14. Implementation and acceptance plan

W1, W2, W3 and W4 are implemented. W5 has no code yet. Each phase is a separate approved change.

### W1 — Water store, index and render (implemented)

Files: `boxel-spec.js` (water constants), `boxel-water.js` (store, index, cut, merge, snapshot), `boxel-renderer.js` (water block), `boxel-sandbox.js` (one static demo body, optional), tests.

Acceptance:

- Random legal local transfers preserve the exact Planck count, never overlap and never touch solids.
- Cut of a prism from a box gives at most 6 disjoint remainders; union equals the original minus the prism; no interior enumeration.
- A box that spans coarse cells is found by `waterAt` everywhere and by the render snapshot; a box across a streamer-window edge behaves identically.
- Snapshot returns at most `WATER_RENDER_BOXES` boxes, nearest first; no snapshot means the shader is unchanged.
- A static water box draws in the fragment shader in front of terrain and behind nearer terrain. This is checked in the browser; software-WebGL frame time is recorded before and after.

### W2 — Gravity, free-surface transport, residual accumulation (implemented)

Files: `boxel-water.js` physics baseline, tests.

Acceptance:

- A released water block falls onto terrain and spreads; the total count stays exact at every step.
- A pool settles and stays still; no cells lose or gain water over 10,000 steps.
- A full closed container rejects more water; a sealed container rejects impossible displacement.
- Sub-Planck residual accumulates and releases exactly one Planck after enough steps.
- Geometry cost per step is measured and reported on the target device.

Implementation notes:

- `BoxelWater.step(dt, input)` keeps unstepped time in `remainder` and runs at most `WATER_MAX_SUBSTEPS` (4) fixed steps of `WATER_FIXED_STEP` (1/60 s) per call. It returns a frozen event record `{steps, transfers, unitsMoved, changed, revision, units}` and never drops physics time.
- Gravity is per column: a column whose water has air directly below advances `v += GRAVITY * dt` and `r += v * dt / PLANCK_METRES`, so a layer of `PLANCK_METRES` moves only when its residual reaches one Planck. Free footprint cells of a box are grouped into maximal rectangles; each rectangle moves down as one whole-height block by `min(WATER_MAX_FALL_LAYERS = 8, box height, floor(r))` layers where the target cells are air. Committed layers are subtracted from the column residual; a column that rests drops its fall state.
- Side flow moves a one-Planck-thick top edge strip of a box one Planck sideways across a face when the neighbor cell at that level is air and the donor surface is at least `WATER_MIN_HEAD` (2) Plancks above the neighbor surface (the higher of neighbor water top and ground top). Only the topmost, supported cell of a donor column can flow; a floating cell falls first. A one-Planck film on flat ground is therefore stable, and a pile settles with one-Planck terraces.
- Proposals come from a snapshot of the boxes; each paired transfer is checked against the current state before any change: the remove prism must be full water, and the insert box (the same volume) must be solid-free and clear of water outside the water the remove prism cuts. Accepted transfers cut the remove prism, insert one box, bump `revision`, and merge the new box with compatible neighbors. A rejected move changes nothing, so the integer count is exact.
- `transfer(remove, insert)` exposes one paired local transfer with the same checks (equal volumes, all-or-nothing, merged); solid moves (`input.solidMoves`) are W3 (below).
- The sealed-container acceptance is checked at the transaction level: a full dug cavity rejects `addBox` and rejects every impossible `transfer` (into solid or into occupied water) and does not move in `step`.
- Snapshot queries use per-column numeric maps and a ground-top cache keyed on `world.edits.count`; a column occupancy mask answers air and water tests in O(1). The W2 baseline was measured with an earlier 60,060-unit floating demo pond (about 735 boxes after settling at step 53, about 9 ms per active substep, about 6 ms per idle substep); that body is gone from the app. On-device cost is not measured.
- The renderer and `WATER_RENDER_BOXES` are unchanged; see section 9.4 for the 64-box limit that W2 settling exposes.

### W3 — Sparse pressure and momentum, solid moves (implemented)

Files: `boxel-water.js` pressure solve, layered pressure, solid-move transactions, momentum ledger, tests (`web/test/boxel/boxel-water-pressure.test.js`).

Acceptance (each line is covered by a test in `boxel-water-pressure.test.js`):

- A level pool stays level at rest, with no numerical current or volume drift.
- A released block forms a dam-break wave; waves travel and reflect instead of flattening at once.
- A scripted stone displaces exactly the number of newly requested water addresses, with valid occupancy elsewhere.
- Water flows around and under solid obstacles; a submerged cavity and detached water stay represented.
- A fully sealed full container rejects impossible displacement.
- Equal scenes on both sides of a water cell or streamer-window boundary give equal results.
- Pressure residual, solver iteration count and mean/max velocity are recorded.

Implementation notes:

- New constants in `boxel-spec.js`: `WATER_DENSITY = 1000`, `WATER_PRESSURE_LAYER_METRES = 1.0` -> `WATER_PRESSURE_LAYER_BOXELS` (100 at 1 cm), `WATER_PRESSURE_MAX_ITERATIONS = 200`, `WATER_PRESSURE_TOLERANCE = 1e-7`, `WATER_REST_SPEED = 1e-3`, `WATER_SLEEP_STEPS = 2`, `WATER_VISCOSITY = 0.2`, `WATER_WALL_FRICTION = 20`.
- Each fixed substep builds a column snapshot (`top`, `bot`, owner box, occupancy mask, box list per column). Every box splits into pressure nodes of `WATER_PRESSURE_LAYER_BOXELS` (derived from `WATER_PRESSURE_LAYER_METRES = 1.0`; 100 Plancks at 1 cm); node centers sit at layer mid-height and the geometry boxes stay whole. A column of `3 * WATER_PRESSURE_LAYER_BOXELS` Plancks has 3 nodes and 2 faces; a shorter pool has 1 node.
- Faces: layer faces inside a box, box-box contacts (candidates from the column lists, ids sorted ascending), and free faces (top, bottom, open side faces). A side air cell counts only when the donor column head is at least `WATER_MIN_HEAD` (2) Plancks above the support under that cell; other side air cells and solid faces are zero-flux planes.
- Face flux: `u = u* + dt / (rho d) (p_a - p_b) + fGrav`, where `u*` is the mean of the two box tentative velocities and `fGrav = -g dt (yc_b - yc_a) / d` on horizontal faces. With this term a level pool is hydrostatic for any box heights (zero flux, zero velocity). Open components (those with at least one free face) are solved with Jacobi-preconditioned CG up to `WATER_PRESSURE_MAX_ITERATIONS` (200) or relative residual `WATER_PRESSURE_TOLERANCE` (1e-7). Closed components hold `p = 0` and stop.
- Momentum: gravity adds `-m g dt` to each box of an open component and to `ledger.gravity`. Viscosity `WATER_VISCOSITY` (0.2) exchanges momentum across water-water faces (pairwise, momentum-conserving). After the solve, a box velocity is the mean of its projected face velocities per axis (kinematic update); solid faces give a zero sample and block motion into the wall. Wall shear drag `WATER_WALL_FRICTION` (20) damps tangential motion on solid faces. Speeds below `WATER_REST_SPEED` (1e-3) become zero. The change from the tentative velocity is added to `ledger.boundary`, so `momentum() == gravity + boundary` holds to about 1e-12 at every step.
- Transport: per column, a floating segment falls by removing its top cell and inserting below its bottom (rate from its own node, up to `WATER_MAX_FALL_LAYERS` (8) cells per substep). A supported column uses top-face rise and recede flux, and side air inserts when the head is at least `WATER_MIN_HEAD`. Submerged side air cells below the column top emit side inserts as well, so water flows around pillars, through gaps and tunnels under obstacles. Residuals (`fall`, `riseRes`, `recedeRes`, `sideRes`, cap `WATER_MAX_RESIDUAL` = 4) carry sub-Planck flux between substeps. Removes and inserts pair in sorted order; an unmatched or failed move restores its residual.
- Sleep: after `WATER_SLEEP_STEPS` (2) quiet substeps (no transfer, max speed 0, max surface flux under `WATER_REST_SPEED`) the water sleeps. A sleeping store returns at once from later steps until a solid move, an edit or an add wakes it.
- Solid moves: `step(dt, {solidMoves: [{from, to}]})` checks each move first: integer prisms, equal volume, `from` all solid, `to` solid-free, no overlap. A BFS through water and air cells from `to` collects the nearest free destinations (air or cells freed by `from`). If fewer destinations exist than displaced cells, the move is rejected and the store, revision and world stay unchanged. An accepted move removes water in `to`, writes the stone into the world (world edits, cache clear, wake), inserts the displaced unit cells at the destinations with `_motionIn`, merges, bumps `revision` and wakes. A malformed geometry throws `TypeError` or `RangeError`. The event records `solidMoves: {applied, rejected}`.
- Step event: `{steps, transfers, unitsMoved, changed, revision, units, iterations, pressureResidual, meanSpeed, maxSpeed, asleep, solidMoves}`. `water.pressureInfo` holds `{residual, iterations, nodes, faces, open}` of the last solve.
- Hash cells are capped at `BOXEL_CELL_BOXELS` (8) boxels (`min(cellBoxels, BOXEL_CELL_BOXELS)`) and contact candidates come from the column lists, so a dense store with thousands of small boxes keeps fast lookups.
- There is no resting demo pond. The ocean patch is the top `SEA_PATCH_LAYERS` (4 at 1 cm) layers of one `SEA_PATCH_METRES` (0.24 m, `SEA_PATCH_BOXELS` = 24, `S*S*D` = 2304 units at 1 cm) cell grid cell under the player: when the player feet are in the water (`feet < SEA_LEVEL + SEA_PATCH_ABOVE_METRES`, at any depth down to the sea floor), `updateOcean(pose)` carves that patch out of the anchored sea cell as a real dynamic slab box (one sea box becomes five: sea count +4), and the carved and remaining sea cells are treated as water by `stateAt` so the slab is supported. `renderSnapshot` flags patch-region sea boxes `sea: true`, so the tint and underwater filter stay seamless. `step(dt, {player})` takes the player feet position and velocity (m/s): moving through the water (`speed >= WAKE_MIN_SPEED` 0.25 m/s) pushes up to `WAKE_PUSH_CELLS` (6) surface cells as paired transfers into crests at the sea row, or at `speed >= WAKE_SPRAY_SPEED` (2.5 m/s) into detached droplets one row higher; a fast entry into the water (`vy <= -WATER_SPLASH_SPEED` 1.0 m/s) or exit (`vy >= 1.0 m/s`) throws up to `WAKE_SPLASH_CELLS` (10) detached drops at the surface above the body. The patch stays at the sea surface above the body at any depth, so a body on the sea floor keeps the surface patch open and wakes it with its motion. Impulses are booked to `ledger.external`, so momentum stays exact during steps. Drops that hit the anchored sea or the patch are absorbed (removed, momentum into `ledger.boundary`); a strong impact shares momentum inelastically and books the splash-cell jump to `ledger.external`. Because a disturbed patch does not sleep (pressure seam), after `SEA_PATCH_REST_STEPS` (from `SEA_PATCH_REST_SECONDS = 0.4`, 24 substeps at 1/60 s) substeps without wake moves `_reformOcean()` clears the patch water (momentum into `ledger.boundary`) and reinserts a clean slab; `units` returns to S*S*D. Measured in Node on the VM CPU: idle patch sleeps in 2 substeps (about 0.02 ms asleep); an active swim patch costs about 24 ms per substep (average, up to about 70 ms, up to about 250 boxes); a 14 m/s fly-through costs about 23 ms per frame at 30 fps. Limits: the patch is 0.24 m wide and `SEA_PATCH_LAYERS` Plancks deep (4 boxels, 4 cm at 0.01), the wake flattens after the rest steps, the patch grid snaps when the player crosses a 0.24 m cell edge, and the player has no swim mode or water collision. An active patch costs more than a flat pool because the disturbed surface exchanges cells until it is reformed.
- Measured in Node on the VM CPU: level pool (6 x 6 x 3, 10,000 steps) about 13 ms; dam-break tank (30 x 14 x 1, 48 units, 700 steps) about 130 ms; the W3 test file about 0.5 s; all 40 boxel tests pass. Known cost: a broad shallow pool at 2,000-5,000 boxes costs about 110-170 ms per active substep on this CPU and does not sleep while its surface sits between two integer levels (section 15).

### W4 — Waves, surface cohesion, detached drops (implemented)

Files: `boxel-water.js` surface energy, viscosity, drop handling, tests (`web/test/boxel/boxel-water-w4.test.js`, `web/test/boxel/boxel-water-sea.test.js`).

Acceptance (each line is covered by a test in `boxel-water-w4.test.js` or `boxel-water-sea.test.js`):

- A disturbance makes waves that travel and reflect; a strong impact creates detached occupied water boxes.
- Drops move ballistically, collide and rejoin; matter is exact and momentum is transferred.
- A zero-gravity drop relaxes toward a compact shape without axis preference beyond the chosen tolerance.

Implementation notes:

- New constants in `boxel-spec.js`: `WATER_DROP_MAX_UNITS = 64`, `WATER_DROP_COHESION_SPEED = 0.15`, `WATER_COHESION_SPEED = 0.15`, `WATER_COHESION_GAIN = 0.5`, `WATER_COHESION_MAX_UNITS = 4096`, `WATER_SPLASH_SPEED = 1.0`, `WATER_SPLASH_RESTITUTION = 0.5`, `WATER_SPLASH_CELLS = 2`, `SEA_CELL_METRES = 48`, `SEA_CELL_BOXELS` (from `SEA_CELL_METRES / PLANCK_METRES`), `SEA_BUILD_METRES = 55`, `SEA_REBUILD_METRES = 12`, `SEA_PATCH_METRES = 0.24`, `SEA_PATCH_BOXELS` (from `SEA_PATCH_METRES / PLANCK_METRES`), `SEA_PATCH_DEPTH_METRES = 0.04`, `SEA_PATCH_LAYERS` (from `SEA_PATCH_DEPTH_METRES / PLANCK_METRES`), `SEA_PATCH_ABOVE_METRES = 0.5`, `SEA_PATCH_CLEAR_METRES = 0.96`, `SEA_PATCH_CLEAR_BOXELS` (from `SEA_PATCH_CLEAR_METRES / PLANCK_METRES`), `SEA_PATCH_CLEAR_UP_METRES = 1.28`, `SEA_PATCH_CLEAR_UP` (from `SEA_PATCH_CLEAR_UP_METRES / PLANCK_METRES`), `SEA_PATCH_REST_SECONDS = 0.4` -> `SEA_PATCH_REST_STEPS` (24 at 1/60 s), `SEA_CELL_SAMPLES = 9`, `SEA_CELL_KEEP_METRES = 0.6`, `WAKE_MIN_SPEED = 0.25`, `WAKE_SPRAY_SPEED = 2.5`, `WAKE_PUSH_CELLS = 6`, `WAKE_SPLASH_CELLS = 10`, `WAKE_SPLASH_UP = 2.4`, and the named wake/splash shape, speed and epsilon constants (`WAKE_SPLASH_BASE_UP`, `WAKE_SPLASH_UP_PER_SPEED`, `WAKE_SPLASH_FLOOR`, `WAKE_SPLASH_SPAN`, `WAKE_SPLASH_SELF`, `WAKE_SPLASH_RADIAL`, `WAKE_SIDE_MAX`, `WAKE_PUSH_VELOCITY_FACTOR`, `WAKE_DROP_BASE_UP`, `WAKE_DROP_UP_PER_SPEED`, `WAKE_CREST_UP`, `WAKE_PUSH_ATTEMPTS`, `WAKE_DIRECTION_EPS`). Boxel sizes come from metre constants converted once with `PLANCK_METRES`; solver limits and numerical epsilons (`WATER_MAX_RESIDUAL`, `WATER_COLUMN_MASK_LAYERS`, `WATER_FREE_SURFACE_SCAN_LAYERS`, `WATER_COHESION_MAX_MOVES`, `WATER_COHESION_REMOVE_LIMIT`, `WATER_COHESION_RADIUS`, `WATER_TIME_EPS`, `WATER_RESIDUAL_EPS`, `WATER_SUB_PLANCK_NUDGE`, `WATER_COMPACT_EPS`, `WATER_COMPACT_TIE_EPS`, `WATER_COHESION_TIE_EPS`) live in the spec and are imported by the solver.
- The constructor takes an optional `gravity` (default 9.81 m/s^2); `gravity: 0` gives a zero-gravity scene for drop tests. `addBox(box, velocity)` records the launch momentum in `ledger.external`, so `momentum() == gravity + boundary + external` always holds.
- Detached drops: connected components of boxes joined by shared faces with at most `WATER_DROP_MAX_UNITS` (64) Plancks and no solid face contact. Each drop moves as one rigid body along its mass-weighted velocity, with a sub-Planck residual per axis (Y, then X, then Z; up to `WATER_MAX_FALL_LAYERS` layers per substep). Transport skips drop columns.
- A blocked Planck step is a collision one Planck ahead. A solid or sea hit zeroes that velocity component and adds the reaction to `ledger.boundary`. A water hit shares the combined momentum inelastically among the drop and the hit boxes, merges them where the union is a box, and rejoin ends the drop. A strong hit (normal speed at least `WATER_SPLASH_SPEED` = 1.0 m/s) cuts up to `WATER_SPLASH_CELLS` (2) top-row cells nearest the drop footprint, inserts each 2 to 8 rows above as a single-cell detached box with 6-neighbour air clearance, and gives it `speedBefore` reflected along the hit axis scaled by `WATER_SPLASH_RESTITUTION` (0.5). The main body gets `Vc = (P0 - m_s vs) / (Mtot - m_s)`, so matter and momentum are exact to floating point.
- Zero-gravity compaction: a detached drop slower than `WATER_DROP_COHESION_SPEED` (0.15 m/s) makes at most one cell exchange per substep. Candidate removals are boundary cells; insertions are air cells face-adjacent to the remaining body (no support needed in zero gravity). `C = T - |S|^2 / N` on cell-center coordinates is scored exactly for every pair; a move commits when `C` strictly drops by more than `WATER_COMPACT_EPS` (1e-9) and the remainder stays face-connected. An 8-cell slab (4 x 2 x 1 in any axis orientation) takes four moves along the same C path (12 -> 10.25 -> 7.5 -> 7.25 -> 6) to the 2 x 2 x 2 cube, so the rule has no axis preference.
- Surface cohesion: connected bodies of 2..`WATER_COHESION_MAX_UNITS` Plancks with mean speed below `WATER_COHESION_SPEED` (0.15 m/s) score a 13-direction (26-offset, unit-weight) water-air surface energy. Solid neighbours count 0. Up to `WATER_COHESION_MAX_MOVES` (4) exchanges per pass, from up to `WATER_COHESION_REMOVE_LIMIT` (8) candidate removals: remove a boundary cell with negative delta, insert into an air cell within `WATER_COHESION_RADIUS` (2) boxels on dx and dz and -2..0 on dy that touches the remaining body, is supported below (`state(x, y - 1, z) != 0`), and lowers the energy by at least `WATER_COHESION_GAIN` (0.5); the remainder must stay connected. Detached drops use compactness instead, and bodies whose bounding box overlaps a sea box are skipped.
- Cohesion gate: cohesion runs only after `WATER_SLEEP_STEPS` idle substeps in a row. An idle substep has no transfer, max box speed below `WATER_COHESION_SPEED`, and no active flux. A moving wave never qualifies, so cohesion cannot erase a wave or a splash; a still pool with a spike is smoothed on the second substep after the spike appears. On a 6 x 6 x 3 pool with one extra spike cell, the spike cell moves into the surface layer and the surface energy drops from 264 to 259.
- Waves and splash measured in Node: a 2 x 2 x 1 drop falling 9 Plancks into a 24 x 3 x 3 pool reaches 1.31 m/s and throws 2 detached 1 x 1 x 1 boxes 4 rows above the pool top on the impact step; they rise, fall back and rejoin 10 steps later with the count exact at 220. A 24 x 3 x 1 pool hit by a 4-unit drop sends a crest across the tank (centroid x = 21.5 at step 107) and the reflected crest returns to x = 5.5 by step 161.
- Sea rendering replaces the analytic plane: `rebuildSea(pose)` builds anchored `SEA_CELL_METRES` 48 m cells from row 0 up to sea level (row 10000 at 1 cm); a `SEA_CELL_SAMPLES` (9 x 9) curve sample grid keeps a cell when its lowest sample is below `SEA_CELL_KEEP_METRES` (0.6 m). `renderSnapshot` carries `sea` per box and `underwater`; the shader draws sea boxes with the depth tint and skips them underwater. See section 9.5.

### W5 — Affine interior reduction, demo scene, device profiling

Files: `boxel-water.js` affine fields, sandbox demo and controls for the demo body, profiling report.

Acceptance:

- Large-scale wave and displacement behavior stays comparable at a lower active-box count, without bad artificial viscosity, pressure seams or momentum loss.
- The same benchmark runs at several water volumes and boundary complexities. Record the median and 95th percentile of physics step time and frame time, water count conservation error (must be exactly zero), box count, active region count, patch count, solver iterations, residual, max velocity, split/merge counts and time, routing time and infeasible transfer count, chunk/cell seam checks and camera-away behavior.
- Any quality fallback keeps exact integer conservation and non-overlap.

## 15. Open questions and known limits

- W1 has no dynamics and no benchmark. Every performance number in sections 13 and 14 is a target or a measurement on the VM CPU, not an on-device result.
- W3 limit: the free surface is integer. A broad shallow pool whose surface sits between two integer levels (a 2-layer column next to a 1-layer column) keeps exchanging its top cell: the count stays exact, but the water does not sleep. A single-box pond rests only on a flat floor patch whose rim is within one Planck of its surface; there is no resting demo pond in the app. W4 cohesion relaxes a still connected body's 13-direction surface energy, but it does not move water uphill and it waits for two idle substeps.
- W3 limit: box motion is kinematic (the mean of projected face velocities), not a Newtonian force balance per box. Momentum is tracked exactly in the gravity, boundary and external ledgers, but pressure forces are not stored as impulses per face.
- W4 limit: a small box perched on top of a larger pool (for example one extra unit on a 6 x 6 x 3 pool, or a splash cell resting back on the surface) keeps a small pressure-seam velocity (about 0.06-0.12 m/s), because the single-node boxes of very different heights do not cancel gravity exactly. The water count stays exact and the box stays in place, but that pool does not reach the zero-speed sleep state; cohesion runs only while its mean speed is below 0.15 m/s on two idle substeps.
- W4 limit: compactness `C = T - |S|^2 / N` rounds any slow detached drop toward the minimum centered squared-distance shape, not toward a rectangular box. A clean 6 x 2 x 2 merged drop slower than 0.15 m/s starts to round its corners in zero gravity; faster drops keep their shape.
- W4 limit: the sea is anchored coarse boxes (`SEA_CELL_METRES` 48 m cells, floor row 0 to sea level) within 67 m of the camera. Apart from the ocean patch under a player in the sea zone it is not simulated, has no flow and follows the curve height and not edits. Dynamic water cannot overlap sea boxes: a drop that hits the sea or the patch is absorbed (removed, momentum into the boundary ledger). The ocean patch is `SEA_PATCH_METRES` 0.24 m wide, `SEA_PATCH_LAYERS` Plancks deep (4 boxels, 4 cm at 0.01), snaps to a 0.24 m grid and is reformed after `SEA_PATCH_REST_SECONDS` (0.4 s, 24 substeps) of quiet; an active patch substep is much heavier than an idle world, so open-sea swimming is heavy on slow CPUs.
- W4 limit: a detached drop stops being a drop when any face touches a solid (for example the side wall of a one-cell-wide tank). Such water falls and lands through the W3 pressure and transport path instead, so a strong impact only throws splash boxes when the drop reaches the surface in free air.
- Direct coupling of arbitrary affine rectangular regions is a Plancks-specific open problem. The papers are references, not a drop-in solver.
- The pressure stencil for arbitrary rectangular boxes with offset centroids and extreme aspect ratios is unsettled; benchmark first, use a variational operator if needed.
- Layered pressure keeps geometry boxes whole. Layers are `WATER_PRESSURE_LAYER_BOXELS` (from `WATER_PRESSURE_LAYER_METRES = 1.0`, 100 Plancks at 1 cm) and a shorter box has one node. Pressure seams between boxes of very different heights are reduced by the face gravity term and are not compared with a reference solver yet.
- The render cap is 64 boxes per frame. Beyond that, only the nearest boxes draw. The upgrade path is a texture-backed box list or a 3D occupancy texture.
- The app has no water source, sink, demo body or control yet. Where the demo water sits and how the user interacts with it is part of W1/W5 approval, not this proposal.
- Player-water interaction (wading, swimming, the player displacing water, water pushing the player) is undecided. `BoxelPlayer` currently only stands on `columnTopMetres`, and water is not walkable or swimmable.
- The legacy 10 cm columnar water (`engine/water/*`) is not reused. It is a different scale, a different path and a height-column solver.
- One Planck is the resolution limit: drops are 64 mL at 1 cm, and capillary structures below the 2.7 mm capillary length do not exist separately.
- Software WebGL in the VM was measured at about 5–6 fps at quality 0.5 on the earlier build; the Android target and a real GPU are not yet measured at 1 cm.

## 16. Conclusion

Plancks' advantage is that the geometry of contiguous incompressible water is a boolean occupancy set, compressed into rectangular boxes. Water can carry internal motion without changing those addresses. Occupancy changes only at a material boundary.

In this repository the shortest true path is: keep the analytic terrain field at `PLANCK_METRES` as the solid world, add one sparse integer water store with exact transport, draw it inside the existing ray-march shader, then add the sparse pressure and momentum model. Validate the integer transaction first, add pressure second, and measure whether affine interior reduction and local cohesion earn their complexity. No full-engine rewrite, second occupancy world, particle fluid or external water renderer is needed.
