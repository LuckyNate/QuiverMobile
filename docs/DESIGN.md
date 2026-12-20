# QuiverMobile — Design

How the game is built: architecture, world systems, file map, build and verification. What the game *is* lives in [GAME_BIBLE.md](GAME_BIBLE.md).

**Status.** QuiverMobile is an experimental prototype. Sections 4 and 5 describe the terrain model and the standalone field measurements. Section 6.2 describes the spherical MIXEL runtime. The web build has reached gameplay in desktop Chromium. Android performance and long-distance streaming remain unverified.

---

## 1. Platforms and stack

| Layer | Technology |
| --- | --- |
| Renderer | Three.js 0.180 / WebGL2 |
| Physics | `box3d-wasm` (Box3D) in WebAssembly |
| Particles | `three-nebula` |
| Build | Vite 7, ES modules, Node 22+ |
| Device shell | Android Kotlin `WebView`, Gradle |
| CI/release | GitHub Actions — Vite build, copy `web/dist` into app assets, sign APK, publish update |

The same Vite bundle runs on desktop browsers and in the Android WebView. Android hosts bundled assets through `WebViewAssetLoader` at `https://appassets.androidplatform.net/assets/web/`, never `file://`, so relative asset paths resolve against `document.baseURI`. Native VR/OpenXR is a future direction, **not implemented**; the Kotlin/CMake `renderer.cpp` is a native shell, not the game renderer.

## 2. Separation of authority in the current runtime

Five authorities, and they must not be confused with each other:

- **`TerrainHeight`** supplies seeded radial surface samples. The game uses these samples to classify solid terrain.
- **`WorldSystem`** constructs `WorldOctree` for spatial queries and a separate `MixelTerrain` for terrain occupancy. Both `surface` and `solidity` refer to that terrain.
- **`PhysicsWorld`** handles Box3D dynamic bodies, radial gravity and nearby static contact shapes drawn from terrain queries.
- **`PlayerSystem`** — input, player-local heading, chase camera, movement.
- **`Game`** — construction and the frame loop. It owns the systems; it does not implement them.

Render-only geometry changes (LOD, seam conformance) must never alter physics or water.

## 3. Code map

`web/src` — one entry module, `main.js`, that starts `Game`; everything else lives in a folder that names its job. Two rules keep the tree honest: a folder holds only things that change for the same reason, and `engine/world` (the planet's geometry and solidity) never mixes with `engine/biome` (what is allowed to exist on it).

```
main.js                 bootstrap: finds #app, runs new Game({app}).start()

game/
  game.js               Game: constructs systems, wires panels/console, starts loop
  game-runtime.js       frame loop, physics bring-up, readiness, hard reset
  survival.js           needs/health model
  input/tap-controller.js   tap input: harvest, move-to, bonfire placement

console/
  commands.js           every owner console command, one class, explicit handlers
  camp-commands.js      registers /die against engine/camp/camp-respawn.js

gui/
  status-report.js      named init stages, failures, onFailed hook
  loading-screen.js     title overlay, readiness lines, START GAME gate
  profiler.js           per-frame timing readout in the Admin panel

ui/
  game-panels.js        thin coordinator, mixes the panel modules onto one class
  panel-layout.js       panel shells, half-screen expansion, canvas resize
  panel-inventory.js    tool/resource tabs, slot counts, selection
  panel-gear.js         active tool, log strength, readiness colouring
  console.js            the console widget: history, help, command registry
  survival-meters.js    survival HUD readout
  tool-icon.js          tool icon rendering for the panels

player/
  player.js             PlayerSystem: input, heading, chase camera, movement
  player-controls.js    input bindings and the movement intent

engine/world/           the planet: shape, solidity, water
  world-config.js       planet dimensions, derived scale, per-face biome config
  terrain-height.js     seeded layered radial height authority
  d20-address.js        stable face/cell/chunk addressing
  world.js              WorldTerrain: D20 LOD, seams, atomic generation swap
  world-system.js       constructs WorldOctree and MixelTerrain
  world-octree.js       spatial index passed to dynamic bodies
  implicit-sphere.js    analytical static occupancy
  world-solidity.js     static solidity from convex icosphere triangles
  solidity.js           disjoint maximal solid AABBs, merge pass, octree
  sphere-surface.js     outward 1 m collision hull patches
  chunked-surface.js    deterministic on-demand surface chunks
  terrain-occupancy.js  deterministic 32 m surface query chunks
  rolling-terrain-cache.js  bounded rolling terrain geometry cache
  water.js              visual sea surface; immersion is sampled from terrain

engine/biome/           what may exist where
  biome.js              biome classification by id/parameters
  biome-map.js          D20 face classification shared across systems
  biome-population.js   density → candidate placements
  biome-resource-zone.js   32 m resource cell grid per face, streamed 5×5
  resource-density.js   expected resources per km²
  resource-distributor.js   seeded per-cell candidates without reading triangles
  spawn-point.js        deterministic dry Meadows spawn search

engine/physics/
  physics-world.js      Box3D world, gravity, static proxy sync, player capsule
  physics-body.js       body/collider helpers
  camera-collision.js   camera pull-in against terrain
  physics.js            re-export barrel for the two modules above

engine/space/
  units.js              legacy span units for aligned-cube callers
  boxel.js              aligned cube addresses and parent/child arithmetic
  occupancy.js          legacy aligned-cube occupancy tree
  mixel.js              units, occupancy trees, radial sampling and volume packing
  mixel-worker.js       region generation off the main thread
  terrain.js            MixelTerrain streaming, ownership and contact queries

engine/render/
  boxel-view.js         MixelView, instanced prisms per region
  game-view.js          renderer, scene, camera, resize
  scenery-visibility.js player-centered visibility budget for scenery
  debug-aabb.js         hidden AABB debug view

engine/entity/
  world-object.js       stable id, type, position, state, snapshot
  world-object-manager.js  spawn/lookup/mutate/despawn over the registry
  object-registry.js    live objects by stable id
  environmental-object.js  non-interactive scenery object
  structure.js          player-built world object contract
  shared-world.js       persistent entity store, inventory, harvest records

engine/resource/
  resource.js           resource object contract (tool, yield, contact policy)
  resource-handler.js   live streaming entry point (trees, grass, sticks, stones)
  resource-type-registry.js  type → spawn/unload adapter
  ground-resources.js   ground pickups and selection
  rock.js               pick-gated rock contract (not spawned)
  mineral-deposit.js    pick-gated deposit contract (not spawned)

engine/flora/
  trees.js              tree adapter: population, visual, contact, lifecycle
  tree.js               tree as a Resource
  conifer.js            pine species: logs plus pine sap
  tree-population.js    per-cell candidate handling and replacement
  tree-visual.js        tree mesh construction
  tree-sprite.js        one-shot tree → texture for distant billboard cards
  tree-contact.js       axe-gated contact against the Box3D player body
  tree-lifecycle.js     felling, fading, flight, collection, save state
  grass-visual.js       grass blade rendering
  tall-grass.js         tall grass placement

engine/creature/
  boar-visual.js        boar visual only (no behaviour yet)

engine/tool/
  tool-registry.js      tool definitions
  interaction-system.js tool/resource permission checks
  models/               axe, bow, club, hammer, knife, scythe, torch,
                        parts.js shared geometry, index.js registry

engine/avatar/
  player-avatar.js      avatar assembly, GLB fallback
  jim-body.js           articulated body, planted supports, predictive IK
  avatar-shape.js       avatar shape refinement
  two-bone-ik.js        avatar limb solving
  dye-palette.js        dye colours

engine/camp/
  bonfire.js            bonfire mesh, 12-log build, fuel reserve, Add Fuel button
  camp-rest.js          resting near the fire sets the respawn point, sit pose
  camp-respawn.js       pending camp teleport handoff, applied on the physics step

engine/fx/
  billboard-particles.js   three-nebula billboard particles
  voxel-fire-emitter.js    voxel fire emission
```

`web/test/space` covers the legacy aligned-cube partition and terrain. Elsewhere, `web/test/world` holds `terrain-occupancy`, `world-config` and `world-octree`; `web/test/avatar` holds `two-bone-ik`.

## 4. World scale and fixed addresses

**Terrain model.** Plancks describe space. Occupants describe matter. A Planck is the smallest volume in which occupancy can change independently. Every packed terrain occupant is a MIXEL. Its three integer extents determine its shape. A MIXEL can span octree nodes and chunks. Moving matter changes the occupied addresses. It never moves the address system.

The reference field uses these units.

| Quantity | Definition | Example |
| --- | --- | --- |
| World resolution | Physical length of one Planck edge | 10 cm |
| Planck volume | Edge cubed | 0.001 m³ |
| Chunk | Fixed physical cube | 4 × 4 × 4 m |
| Chunk edge | 4 m divided by world resolution | 40 Plancks |
| Addressable volume per chunk | 40³ | 64,000 Plancks |
| Field side | Number of chunks along X and Z | 6 |
| Chunks in one layer | Side squared | 36 |
| Field dimensions | 240 × 40 × 240 Plancks | 24 × 4 × 24 m |
| Addressable field volume | 36 × 64,000 | 2,304,000 Plancks |

World resolution, chunk count, packing size, render LOD and display pixel density are independent settings. The reference build fixes resolution at 10 cm and varies the field side from one through six. A change to 1 cm would mean 400 Plancks per chunk edge and 64 million addresses per chunk. That density has not been demonstrated. A changed resolution requires regenerating address-dependent data. A camera zoom never does.

### 4.1 Integer addressing

Use integer XYZ coordinates for the minimum corner and positive integer extents. Bounds include their minimum and exclude their maximum. A cube at (38, 2, 9) with edge 4 covers X addresses 38 through 41. It crosses the X chunk boundary at 40 and remains one occupant. Two objects that meet at a face share no Planck.

For each coordinate p, the chunk coordinate is floor(p / 40) and the local coordinate is p − 40 × floor(p / 40). Thus −1 maps to chunk −1, local 39. The demo uses nonnegative field coordinates. Signed division matters when extending it to the planet.

For a square demo field of width N Plancks, the local array offset is `x + N * (z + N * y)`. This offset changes with field width. Persist world coordinates or a stable world key, never the temporary array offset or the index of a rendered instance.

### 4.2 Fixed recursive partition

The octree recursively addresses eight subvolumes per internal node. A uniform region can answer an occupancy query without descending to individual Plancks. The reference chunk divides 40 → 20 → 10 → 5. A mixed terminal region of side 5 uses 125 occupancy bits in four 32-bit words. Its local bit index is `x + 5*z + 25*y`. Uniform regions collapse to true or false. This preserves the exact 4 m boundary and 10 cm resolution without rounding the chunk to a power of two.

The procedural definition takes integer sample addresses and a seed. Its successive scales supply detail down to the chosen minimum. Spatial subdivision locates samples and compresses uniform answers. The terrain function determines which samples are occupied. These are separate operations. The prototype builds the tree from a sampled height field and still allocates dense scratch arrays. The spherical runtime can skip uniform subtrees using the bounds in §6.2.

### 4.3 Recursive address math

For a chunk-local coordinate triple **p** with components 0 through 39, decompose each coordinate as `p = 5q + r`. The brick coordinate `q = floor(p / 5)` ranges from 0 to 7. The remainder `r = p mod 5` ranges from 0 to 4. There are eight bricks along each axis. Only the brick coordinates participate in the three binary splits.

At bit position i, take the corresponding bit of each brick coordinate. X contributes 1, Y contributes 2 and Z contributes 4. Traversal consumes the most significant digit first.

```text
digit(i) = bit(qx,i) + 2·bit(qy,i) + 4·bit(qz,i)
M = 64·digit(2) + 8·digit(1) + digit(0)
b = rx + 5·rz + 25·ry
```

M is the Morton code of the 5 × 5 × 5 brick. The demo evaluates the same digits by comparing local coordinates against 20, 10 and 5 and keeping the remainder at each step. It does not store M. Within the brick, bit b uses word `floor(b / 32)` and bit offset `b mod 32`. Four words leave three unused bits. Uniform nodes can answer occupancy before traversal reaches a brick.

For a path prefix P, appending child c gives `8P + c`. Taking the parent gives `floor(P / 8)` and the last child is `P mod 8`. Retain the depth so that leading zero digits survive. At the fixed terminal depth the tuple (chunk XYZ, M, b) uniquely identifies a Planck. To invert it, deinterleave M into q, recover `rx = b mod 5`, `rz = floor(b / 5) mod 5` and `ry = floor(b / 25)`, then compute `40·chunk + 5q + r` component by component.

**Example.** World address (53, 16, 27) lies in chunk (1, 0, 0) at local (13, 16, 27). Its brick is (2, 3, 5) and its remainder is (3, 1, 2). The path is 4 → 3 → 6, giving M = 286 and b = 38, word 1, bit 6. The actual occupancy at this address depends on the terrain seed and any world changes.

### 4.4 Address and occupant lookup

The reference generator supplies one height field to both the occupancy tree and the volume packer. The packer reads the heights directly. For a material query, the tree first resolves occupancy. When occupied, the dense owner array maps the field offset from §4.1 to the current MIXEL. That occupant supplies the material. A single MIXEL can cover many Morton paths, and a uniform occupied node may contain several MIXELs.

The chunk address, Morton path, terminal bit, dense owner offset and six-bound search key in §5.4 serve different purposes. The D20 face hierarchy describes the planet and its biomes. Its four-child surface subdivisions do not encode eight-child volume addresses.

## 5. Terrain generation and packing

### 5.1 Input and invariants

The worked example is a single layer of contiguous chunks. For each X,Z address, seeded multi-scale noise and relief functions produce an integer height H. The occupied interval is [0, H). Adjacent chunks sample the same coordinates and seed. Field size controls coverage. Packing may change along a newly extended boundary while the overlapping occupancy remains identical.

A valid packing covers every occupied Planck exactly once, covers no empty Planck and resolves each occupied address to one current terrain occupant. Volume equality is necessary but cannot detect a hole paired with an overlap. Compare coverage and ownership at each address as well.

An occupied Planck has one property, occupancy. The spatial lookup resolves the occupant separately. A material query first checks occupancy, then returns the occupant's material. Empty space returns no material. Multiple occupants can have different materials within a uniformly occupied octree node. Uniform occupancy alone never proves that a region can be merged.

### 5.2 One terrain occupant

A MIXEL is a solid axis-aligned rectangular prism defined by a minimum integer address (x, y, z), three positive integer extents (W, H, L) and a material or material provider. Width follows X, height follows Y and length follows Z. The maximum corner is (x + W, y + H, z + L), exclusive. No axis flag is required. Physical dimensions are the integer extents multiplied by world resolution. Volume V = W × H × L counts occupied Plancks. At 10 cm resolution, V / 1,000 gives cubic meters.

Cubes, strips, broad layers and isolated Plancks all use this record and the same packing rule. For example, (1, 1, 1), (4, 4, 4), (7, 1, 2) and (133, 10, 240) are legal extents. There is no shape tag, separate cube pass, square constraint or reserved base layer. A 4 m chunk partitions addresses. The largest permissible prism spans the available compatible volume inside the current packing domain.

### 5.3 Greedy selection by volume

1. Begin with the occupied addresses and their compatibility constraints. No matter has been claimed.
2. Consider every axis-aligned prism completely inside compatible unclaimed matter. The implementation may represent an entire family of smaller candidates by a larger containing candidate.
3. Select a valid candidate with maximum V. A larger edge, a larger footprint or a greater number of touched chunks does not take precedence over volume.
4. Emit one MIXEL. Resolve every address inside its bounds to this occupant. Its interior is unavailable to subsequent picks.
5. Reconsider candidates that intersect the claim. Preserve every possible remaining fit. Repeat until the occupied volume is exhausted.

Accepted volumes can only stay equal or decrease. Every residual occupied address admits a unit prism, so a correct finite implementation terminates with full coverage. Maximizing the current volume does not guarantee a globally minimum occupant count. Equal-volume choices may change later fragmentation. Keep candidate enumeration and tie handling deterministic when comparing runs.

### 5.4 Reference search for solid columns

The standalone demo treats the field as one compatible terrain material. An initial prism can always extend down to Y = 0 because every column is filled continuously from zero. For every integer top T, from the maximum height down to one, consider the XZ mask of columns with H ≥ T. An XZ rectangle of that mask defines a candidate with vertical interval [0, T).

Scan each mask in increasing Z. Maintain the run of consecutive eligible rows at every X. A monotone stack of run heights and left endpoints emits rectangles as the current run drops. A zero sentinel closes the last run in a row. Skip rectangles that can extend unchanged into the next row. Every initially feasible prism lies inside at least one emitted candidate because its footprint can expand to a maximal rectangle at its own top. A single full-field base receives no special priority.

Store candidates in a max-heap keyed by volume. Deduplicate by all six integer bounds. The demo packs the six bounds into a numeric key with eight bits per coordinate. Its maximum coordinate is 240. Widen or replace the key before increasing that limit or using signed world coordinates. Equal volumes retain the parent on insertion and favour the left child on a tied descent. Claims are checked when candidates reach the head of the heap.

### 5.5 Resolving an obstructed candidate

Scan a popped candidate in increasing Y, Z, X order. Accept it if no address has an owner. Otherwise take the first intersecting owner B. Clip the candidate against each of B's six face planes. Keep the part below B's minimum X and the part at or above its maximum X as two alternatives. Repeat on Y and Z, retaining the full original intervals on the other two axes each time. Discard zero-volume results and queue distinct positive results at their actual volumes.

These alternatives may overlap. They are search regions only. Any legal remaining axis-aligned prism must be disjoint from B on at least one axis. Consequently one of these six alternatives contains it. Repeating this operation preserves all possible fits even when several previous picks intersect the same candidate. This is why the largest unobstructed heap entry is a maximum-volume pick. Deduplication is safe because occupied claims only accumulate during a packing run.

The height-mask shortcut applies only to solid columns with a common floor. For caves, overhangs or separate material strata, candidate generation must respect both lower and upper bounds. One exact reference method enumerates vertical intervals and finds rectangles in masks where every address in the interval is occupied and compatible. The same heap and clipping rule then apply. The spherical runtime uses this interval search inside bounded regions (§6.2).

### 5.6 Materials and rendering

The demo uses one earth material with roughness 0.88 and metalness zero. The shader colours upward surfaces by elevation and shades side faces by height. This is a visual treatment. The Planck stores no colour or PBR data. A terrain query resolves the current owner and asks it for the material.

Authored materials require compatible physical properties, contact behaviour, resource identity and PBR answers throughout a candidate. If an occupant cannot preserve those answers with a position-dependent provider, divide the candidate at the material boundary. Independent moving bodies retain their identities. The measured field contains no such internal restrictions.

Three.js scales a shared unit cube to each MIXEL's XYZ extents and positions it at its centre. One InstancedMesh holds accepted occupants in pick order. The pack-order control displays a prefix of that sequence. Its percentage equals the displayed volume divided by total occupied volume. The volume palette uses a logarithmic scale. Neither display option changes ownership, queries or physics.

### 5.7 Standalone reference measurements

The terrain seed is 71, resolution is 10 cm, and the field is one chunk tall. The prior recursive result is included for comparison. It used a different material grouping rule. These figures establish occupancy equivalence on the given input, without establishing identical shading, device speed or minimum possible count.

| Field | Occupied Plancks | Previous recursive count | Unified MIXEL count | First pick in Plancks |
| --- | ---: | ---: | ---: | ---: |
| 1 × 1 | 33,034 | 1,440 | 488 | 17,920 |
| 2 × 2 | 100,697 | 5,280 | 1,758 | 31,360 |
| 3 × 3 | 233,102 | 10,931 | 3,595 | 58,800 |
| 4 × 4 | 464,781 | 18,527 | 5,995 | 124,800 |
| 5 × 5 | 768,435 | 28,681 | 9,045 | 236,000 |
| 6 × 6 | 1,102,726 | 40,815 | 12,795 | 319,200 |

The first 6 × 6 pick starts at (82, 0, 0) and spans (133, 10, 240). Its 319,200 Plancks cover approximately 28.9% of all occupied volume. A blanket layer across the field could reach only three Plancks high, or 172,800 Plancks. The narrower, taller prism wins by volume.

The reference checks compared ownership, filled volume and descending pick order on all six fields. For 120 additional small height fields, every accepted volume matched an independent exhaustive maximum over the remaining cells. These checks apply to the standalone packer. The counts apply to this seed and flat packing domain only.

## 6. Solidity, rendering and planetary integration

The target terrain query resolves fixed addresses independently of camera position, visible detail and mesh lifetime. For packed terrain, a MIXEL fills its exact integer bounds. A bounding box around an arbitrary object is only a broad-phase candidate. Its actual geometry determines intersection. Occupancy never requires turning an arbitrary object into a collection of independent cubes.

The demo's XZ plane and positive Y height apply to its test field. QuiverMobile retains its spherical planet, radial gravity and twenty D20 biome faces. The planet centre is the origin of one Cartesian grid. D20 face boundaries never reset the grid or duplicate ownership. Each address has one radial sample direction independent of camera and player position.

A chunk can reference an occupant whose minimum corner lies in another chunk. The spatial lookup must resolve it once even when several chunks return candidates. Unloading one chunk must preserve support for occupied addresses still in use. When a region changes, include intersecting cross-boundary occupants, preserve unaffected volume and publish replacement ownership and contact data together. Visibility changes cannot create or remove collision support.

The demo's dense four-byte owner array requires 9,216,000 bytes at 6 × 6. The heap, deduplication set, occupancy tree, heights and rendering buffers require additional memory. The reference search queued 498,800 distinct candidates for that field. Lower final instance counts alone do not imply a faster build or lower peak memory. The game bounds scratch data by region and retains the smaller structures described below.

### 6.1 Acceptance criteria for integration

- Compare every address in a bounded reference region with the original occupancy source. Check that each occupied address has one containing owner and every empty address has none.
- Check all three axes, unit residues, chunk crossings, negative coordinates, uniform regions, holes, mixed materials and a completely empty field.
- Repack the same input and compare ordered geometry and material answers. Change field size and compare overlapping world addresses. Occupant boundaries may change.
- Verify surface contact, camera queries and water boundaries while rendering detail changes and chunks stream. Verify that a cavity remains empty beneath a solid roof.
- Record input seed, physical dimensions, resolution, total MIXEL count and distribution by volume, occupied volume, peak memory, packing time and frame timing separately. Distinguish desktop measurements from Android results.
- Round-trip the address example in §4.3, the all-zero path, local 39 and the transition to the next chunk. Check that early exits at uniform nodes preserve owner lookup.

### 6.2 Current QuiverMobile implementation

#### World units and packing domains

| Property | Game | Standalone field |
| --- | --- | --- |
| Resolution | 10 Plancks per metre | Same |
| Chunk | 40³ Plancks, edge 4 m | Same |
| Occupancy | Signed Cartesian world grid, spherical sampling | Nonnegative field, solid columns |
| Packing domain | Two X-adjacent chunks, 80 × 40 × 40 Plancks | Entire selected field |
| Candidate source | Maximal prisms from vertical intervals | Maximal rectangles above a common floor |
| Owner lookup | Region, metre bin, exact integer containment | Dense owner index |
| Rendering | One instanced batch per nonempty region | One batch for the field |

A MIXEL can cross the central X boundary in a pair. Region edges bound the search so the streamer can replace a complete domain without reassigning its neighbours. Maximum volume is local to each region. No ordering between separate regions is required. The old 1,024-Planck span and aligned level-12 boxels remain available to legacy callers. They do not set gameplay resolution.

#### Radial classification

For signed integer address p, sample the world point `c = (p + 0.5) / 10` component by component. The Planck is occupied when `length(c) < TerrainHeight.radius(normalize(c), planetRadius)`. Strict inequality assigns a centre exactly on the boundary to empty space. The half-step avoids a zero-length direction at the origin. The seam between negative and positive coordinates follows the floor rule in §4.1.

Each chunk starts at side 40. For a node of side S the furthest Planck centre is at most `sqrt(3) × (S − 1) / 20` metres from the node centre. `classifyBall` first checks the global terrain amplitude envelope. It then bounds the broad and foothill layers over that ball and includes bounds on the remaining layers. The derivative of the interpolation curve is at most 1.5 and neighbouring noise samples differ by at most 2. This gives a noise gradient bound of 3√3 before frequency scaling. A ball entirely inside or outside can return immediately. Uncertain nodes subdivide, with individual centre evaluations in unresolved 5³ leaves. Changes to the terrain equation must update these bounds or disable the shortcut.

#### Volume search and publication

The same traversal produces the Boolean trees and the region's temporary occupancy mask. At each possible lower Y, compute consecutive occupied run lengths above each XZ address. A prism that cannot extend down has at least one column without a supporting cell immediately below. The longest run at such a column bounds the interval heights to consider. For each height, scan the qualifying XZ mask as in §5.4. Per-layer summed areas reject footprints that extend up or down, and the row scan rejects forward extensions. This also handles separated intervals in a column.

The heap uses the six local bounds as base-128 digits. Each coordinate is at most 80. Expanding a domain to coordinate 128 or beyond requires a different key. Claims and six-way clipping follow §5.5. Uniform empty or full regions return zero or one record immediately. Each accepted record contains six bytes in local X, Y, Z, W, H, L order. The temporary claim array consumes 512,000 bytes per mixed region. The heap, deduplication set and other scratch buffers add to that peak.

The main thread restores signed world addresses and derives minimum and maximum corners in metres. A region holds two compressed trees and references to MIXELs in the metre bins they intersect. `occupied` returns undefined outside loaded regions, false in known empty space and true in filled space. `occupantAt` first checks occupancy and then exact half-open containment. `materialAt` returns the occupant's shared earth material. The renderer uses radial face orientation for its visual grass tint.

#### Streaming

A change of 2 m scheduling cell refreshes the requested region list around the player, with a 16 m axis reach at selection time. Two module workers prioritize nearby missing regions. Each worker receives a signed origin, the seed and planet radius. The main thread can generate one region per update if workers are unavailable. Only requested, complete regions enter the active map. The mesh and collision provider consume the same published objects. The previous support stays available until a 3 m neighbourhood of the new position is loaded. Physics waits for this coverage at startup, after travel and during streaming delays.

#### Planet configuration

The following values come from `WORLD_SETUP` in `web/src/engine/world/world-config.js`. The collision settings below do not define the Planck size or chunk edge in `engine/space`.

```
rootEdgeMeters            256        D20 root face edge
finestTerrainMeters       1          nominal finest edge
terrainLodBandMeters      20         horizontal LOD band width
terrainLodRefreshMeters   4          re-selection threshold
collisionResolutionMeters 1          world index configuration
collisionChunkMeters      32         surface query configuration
resourceCellMeters        32         resource cell grid
cameraMaxZoomDiameters    2
cameraFarClipDiameters    6
seaLevelOffsetMeters      -1
```

Derived in `WORLD_SCALE`: `radius = rootEdge·√(10+2√5)/4`, `diameter`, `maxTerrainLod = round(log2(rootEdge/finest))` = 8, `octreeHalfSize` (next power of two above radius·(1+height ratio)+64), `octreeMaxDepth` = log2(2·halfSize), camera zoom/far, and `resourceStreamMeters = rootEdge·0.5`.

**Changing the planet size is not one edit.** It requires auditing: radius-derived noise wavelengths and amplitudes, maximum relief bound, LOD depth, octree bounds and depth, resource stream radius, camera extents, and the shoreline spawn search.

#### Runtime terrain

**Height.** Seeded 3D value noise sampled on the unit sphere, so wavelengths scale with planet radius. Broad continent/ocean relief is sampled **first** and gates the finer layers, so detail never feeds back into its own classification. Layers activate by elevation band: plains texture near sea level, foothills, highland detail, then mountain ridges and crevices. Smoothstep blends keep bands from hard-edging. Seed is a plain string (`QuiverGL`), hashed with FNV-1a, deterministic for every string including `""`.

**Sea level** is a fixed datum at `RADIUS − 1 m`. It is not recomputed from a water percentage.

**D20 surface path.** The game constructs `WorldTerrain` and disables its terrain draw path. The LOD, seam and coverage notes below describe that path. The visible terrain comes from `MixelView`.

**LOD.** Persistent D20 four-child hierarchy. Detail is selected player-centrally from horizontal distance in fixed 20 m bands (`terrainLodAtHorizontalDistance`), recomputed on a stable anchor rather than every frame. Geometry is cached per node address + detail, streamed at most one new mesh per frame, with bounded eviction. Older notes about 20% split hysteresis, zoom-specific caps, 12 m skirts, shader morphs and ghost fades are **historical, not current**.

**Seams (implemented in source, device-validated: no).** The finer node touching a shared boundary is authoritative: its recursively normalized midpoint subdivision and its sampled heights define the boundary. The coarser neighbour inserts matching vertices using the same midpoint construction — **not** linear interpolation between endpoints — and locally retriangulates only the affected border, keeping its interior coarse. Mixed-LOD adjacency across D20 root faces counts too. Neighbour edge configuration must be part of geometry-cache identity or trigger targeted invalidation; stale seams are unacceptable.

**Coverage during LOD replacement.** A complete coarse 20-face globe is created first and retained. New LOD sets are built as hidden cached meshes while the last complete generation stays displayed; visibility swaps atomically once every requested mesh exists. Displayed and requested meshes are both protected from eviction. This fixes transient missing coverage, which is a different bug from cracks.

#### Runtime solidity and physics

- `WorldSystem` exposes the same `MixelTerrain` through `surface` and `solidity`. Dynamic bodies retain the separate `WorldOctree` broad phase.
- `MixelView` scales each instance by its three metric extents and positions it at the centre of the same bounds used by Box3D. A retired batch releases its instance buffers. Unchanged regions retain theirs.
- The player requests static bodies within a 2 m half-width plus 1 m cache margin. A changed region intersecting a cached query invalidates it. Skipped publications invalidate the full cache. `syncStatic` installs replacement contacts before removing stale bodies. A stable ID includes the signed minimum corner and all three extents.
- Walking, avatar supports and immersion use the local radial ground query. It intersects nearby solids around the analytic surface and falls back to the terrain equation when there is no loaded hit. The camera checks its expanded bounds against resident MIXELs and uses radial samples outside loaded coverage. Spawn selection retains the seeded Meadows search and validates the capsule against loaded terrain.
- `ImplicitSphere`, `SphereSurface`, `TerrainOccupancy` and the legacy aligned-cube APIs do not supply the game's active terrain.

## 7. Water

Transparent animated sea-level icosphere at `RADIUS − 1 m`, no underwater fog. It is purely visual and non-solid. Immersion is sampled from the terrain height beneath the player: a submerged capsule fraction drives buoyancy and radial drag, and forward input while looking down adds dive effort. Biomes will eventually place water at other elevations supported by terrain; the volumetric water model is **not designed yet**.

## 8. Population and persistence

**Streaming.** `engine/biome/biome-resource-zone.js` owns a fixed 32 m tangent cell grid per D20 face. The handler requests a bounded 5×5 cell neighbourhood around the avatar, unloads cells behind the player, and populates at most one new cell per biome per frame. It samples elevation read-only: terrain, seed, LOD and physics are untouched. Only Meadows currently generates content; `STARTER_BIOME_FACE = 6`.

**Identity.** Resource ids encode face, type, cell coordinate and candidate ordinal — stable across LOD changes and reloads. `SharedWorld` harvest records are consulted, so a harvested resource is not recreated when its cell reloads.

**Persistence.** `SharedWorld` is the entity store: inventory, equipped tool, dyes, harvest records, and named entities such as `camp:bonfire:<playerId>` (position, fuel `endAt`) and `camp:respawn:<playerId>` (safe standing spot). This model is preparation for owner-hosted multiplayer, not a networking transport.

**Trees.** `trees.js` coordinates tree objects between population, visual, contact and lifecycle modules. Contact is a velocity-response adapter acting on the existing Box3D player body — **not** registered Box3D tree fixtures. Standing trunks push back; felled trunks topple, shed foliage, fly to the chopper and shrink into the inventory.

## 9. Startup, readiness and the title gate

`gui/status-report.js` keeps a map of named stages with `WAITING` / `LOADING` / `READY` / `FAILED` plus a detail string: `document`, `terrain setup`, `terrain geometry`, `octree solidity`, `biome resources`, `GLB player`, `Box3D`, `first frame`, `frame loop`. It also catches `window` `error` and `unhandledrejection` as `script` / `promise` failures, and mirrors the current failure text to `localStorage` (`quiver-last-stages`). `Game` wires `status.onFailed` to print new failures into the owner console.

`gui/loading-screen.js` displays readiness and the Start control. `Game.updateTitleReadiness()` checks the renderer, simulation, physics world, player collider, loaded 3 m coverage with at least one MIXEL, GLB player, first frame and absence of failures. Scenery is reported separately. The gate does not wait for a complete D20 LOD generation.

## 10. Console and panels

`console/commands.js` registers every command through `panels.registerCommand(name, handler, description)` — explicit handlers, no `eval`, owner only. `ui/console.js` is the widget: history, `help`, `clear`, dispatch. `console/camp-commands.js` registers `/die` and queues a camp teleport through `engine/camp/camp-respawn.js`, which only stores a pending position; the physics step applies it to the capsule. Nothing here runs on a timer.

Degraded paths are deliberate: `hardReset(label)` blanks the window and reloads (used by `/reset` and after `/wipe confirm`), and `syncAvatarToCapsule()` snaps the chase camera rather than sweeping it across the planet.

## 11. Build and run

```
mkdir -p web/public/models/debug
cp assets/models/debug/player_capsule.glb assets/models/debug/quiver_block_avatar.glb web/public/models/debug/
cd web
npm install
npm run dev      # vite --host 0.0.0.0
npm run build    # vite build → web/dist
```

There is no `test` npm script; run the tests directly:

```
cd web
node --test test/world/world-config.test.js
node --test test/world/terrain-occupancy.test.js
node --test test/avatar/two-bone-ik.test.js
node --test test/world/world-octree.test.js
```

Android: the workflow builds the web bundle, copies `web/dist` into the app's web assets, signs a release APK with the encrypted keystore in `signing/`, and publishes the update. A green build does **not** verify rendering, feel or frame rate on device.

## 12. Regression checklist

1. Startup reaches Box3D `READY` and a first rendered frame; the title only offers Start when everything is ready.
2. Spawn is dry Meadows ground with real water nearby.
3. The player retains ground support at 6 m/s across MIXEL region updates and contact refreshes.
4. Water stays occluded by dry ground through LOD changes; no underwater fog appears.
5. Check terrain coverage during chunk changes. When evaluating the D20 draw path separately, check LOD boundaries for cracks, stale variants and rebuild thrashing.
6. Zoomed out: whole-globe coverage, acceptable depth precision, no z-fighting, player-relative map heading.
7. Harvest, bonfire build (hammer + 12 logs), rest-to-set-respawn, fuel, `/die`, `/stuck`, `/wipe confirm`.
8. Signed Android build succeeds, *and* the game is actually played on device.

## 13. Known limitations

- Regional packing can leave visible edges while distant regions stream. A slow producer can pause simulation while local coverage catches up. The current generator supplies one earth material and no authored caves or terrain edits.
- Mixed-LOD seam conformance is implemented but **unverified** on device (cross-face and changing-neighbour cases especially).
- Atomic LOD generation swap can delay new detail when many meshes are queued; memory and frame pacing are unmeasured on Android.
- Android WebView worker throughput, peak memory and sustained movement across biome seams need device verification.
- Tree contact is velocity response, not physical tree bodies.
- No native VR backend, no coordinate rebasing, no horizon-based frustum culling, no automated planet-scale benchmark.
- Rocks, mineral deposits and structures have contracts but no live rendering or harvesting.
- No enemy/mob population, AI, weather runtime, or per-biome terrain shaping.
- No multiplayer transport.

## 14. Open engineering work

- **Per-biome parameter sets:** extend `world/world-config.js` from names/colours/densities/grass into terrain shaping, climate and variable weather, water and hazards, vegetation and mob rosters, atmosphere. Keep world-global settings separate from per-biome properties and from simulated dynamic state, and keep one authoritative terrain/solidity definition.
- **Day/night:** derive world age from creation timestamp plus real elapsed time (including while the game is closed); compute shared sun/moon directions from it; drive sky shader, directional sunlight, ambient light and shadows from the same calculation; illumination must depend on surface normal and local horizon so the terminator is correct across the globe, not a uniform dimmer. One authoritative world clock.
- **Render resolution control:** an Admin control for WebGL pixel ratio, independent of terrain LOD, persistent between launches, without touching touch coordinates, FOV or gameplay.
- **D20 seam validation on device:** cross-face boundaries, adjacent-detail changes, cracks, sustained frame rate.
- **D20 LOD swap validation on device:** no exposed holes while walking, startup fallback, convergence time, cache/memory growth, frame pacing.
- **Mob population and behaviour:** reuse the resource population contract for face ownership, seeded candidates, density/tolerance, streaming, stable ids, persistence and hidden replenishment — no duplicate mob-only spawner. Separate behaviour controllers for senses (earshot sphere, eyeshot cone), Patrol/Alerted/Attacking, territories, movement, targeting, combat.
- **Resource bounce-back feel:** replace the single-bounce response with a short physical backward step, responsive steering, no control lock, no repeat knockback inside foliage, keeping the capsule flash.
- **Volumetric terrain:** extend occupancy generation to material boundaries and internal cavities. Preserve exact material answers and streaming continuity across regions.
- **Multiplayer transport** on top of the `SharedWorld` event/snapshot model.

## 15. Working agreement

Repository process rules live in [`reporules.md`](../reporules.md): agree scope before writing, smallest necessary change, no opportunistic refactors, no unrequested file removal, no unverified claims, explicit approval per commit.

## 16. History that must not be reinstated

Superseded values and techniques, recorded only so they are not mistaken for current design: 8192 m and 4096 m root edges, 12–13 subdivision levels, fixed-radius grey-sphere terrain, 12 m downward render skirts, 20% split hysteresis, 0.35 s ghost fades, shader height morphing, screen-door dithering, and 4096 m octree half-widths. The old `docs/prototype-architecture.md` and `web/docs/OCTREE_ENGINE.md` notes are folded into this document and §6.2.
