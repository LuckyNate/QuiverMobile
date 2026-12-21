# QuiverMobile — Design

How the game is built: architecture, world systems, file map, build and verification. What the game *is* lives in [GAME_BIBLE.md](GAME_BIBLE.md).

**Status.** The shipped web and Android build is the Mixel sandbox: a periodic terrain and water prototype. `web/src/main.js` starts `startSandbox()`. The spherical D20 game runtime described in section 6.2 is legacy code kept in the repository for reference; it is not loaded by the shipped entry. The game is being rebuilt from the current sandbox state. On-device water performance and frame rate remain unverified.

---

## 1. Platforms and stack

| Layer | Technology |
| --- | --- |
| Renderer | Three.js 0.180 / WebGL2 |
| Physics | Custom Planck column collision in the sandbox; `box3d-wasm` remains in the legacy game path |
| Particles | `three-nebula` |
| Build | Vite 7, ES modules, Node 22+ |
| Device shell | Android Kotlin `WebView`, Gradle. No native renderer or C++ code. |
| CI/release | GitHub Actions — web tests, Vite build, copy `web/dist` into app assets, sign APK, publish update |

The same Vite bundle runs on desktop browsers and in the Android WebView. Android hosts bundled assets through `WebViewAssetLoader` at `https://appassets.androidplatform.net/assets/web/`, never `file://`, so relative asset paths resolve against `document.baseURI`. Native VR/OpenXR is a future direction, **not implemented**. The Android app is a pure WebView shell; there is no native renderer or C++ code.

## 2. Separation of authority in the current runtime

The shipped sandbox has these authorities:

- **`engine/space/sandbox.js`** — periodic X/Z elevation, terrain tile generation, MIXEL packing, and the `Water` bridge that stores wetness deviations and answers water occupancy.
- **`game/sandbox.js`** — `startSandbox`, the `Field` world wrapper, movement and collision, controls, streaming workers, and the player water body.
- **`engine/render/sandbox-view.js`** — Three.js scene, instanced terrain and outer-face water rendering, far LOD, and overlays.
- **`engine/space/mixel.js`** — Planck units, occupancy trees, and greedy volume packing.
- **`engine/space/water-fluid.js`, `water-gpu.js`, `water-worker.js`** — SPH water dynamics, WebGL2 solver passes, and the water worker bridge.

The bottom-up rebuild starts in `engine/core/`. Its Planck, Mixel, fixed-location octree partition and greedy packer are pure modules with no sandbox dependency. The world in the core stores full Mixels; only the camera skips fully hidden Mixels from drawing, and that skip never removes a record from the partition. The working sandbox still runs on `engine/space` until each core module replaces its counterpart through a separate adapter; nothing working is removed.

The legacy spherical game path keeps `TerrainHeight`, `WorldSystem`, `PhysicsWorld`, `PlayerSystem`, and `Game`. It is not reachable from `main.js` and is not part of the shipped build. Render-only geometry changes must never alter physics or water.

## 3. Code map

`web/src` — one entry module, `main.js`, that starts the sandbox; everything else lives in a folder that names its job. Two rules keep the tree honest: a folder holds only things that change for the same reason, and `engine/world` (the planet's geometry and solidity) never mixes with `engine/biome` (what is allowed to exist on it).

```
main.js                 bootstrap: finds #app, runs startSandbox(app)

game/
  sandbox.js            ACTIVE: startSandbox, Field, controls, streaming, water body
  game.js               legacy Game: constructs systems, wires panels/console, starts loop
  game-runtime.js       legacy frame loop, physics bring-up, readiness, hard reset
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
  resource-density.js   expected resources per km²
  resource-distributor.js   seeded per-cell candidates without reading triangles
  spawn-point.js        deterministic dry Meadows spawn search

engine/physics/
  physics-world.js      Box3D world, gravity, static proxy sync, player capsule
  physics-body.js       body/collider helpers
  camera-collision.js   camera pull-in against terrain
  physics.js            re-export barrel for the two modules above

engine/core/            bottom-up rebuild base
  planck.js             ACTIVE: Planck atomic address, fractal octree equation, addressing helpers
  mixel.js              ACTIVE: Mixel prism record (PL address, extents, occupant)
  octree.js             ACTIVE: fixed-location chunk octree, hashed Partition, Planck/Mixel queries
  packer.js             ACTIVE: greedy maximum-volume packing of occupancy into full Mixels

engine/space/
  units.js              legacy span units for aligned-cube callers
  boxel.js              legacy aligned cube addresses and parent/child arithmetic
  occupancy.js          legacy aligned-cube occupancy tree
  mixel.js              ACTIVE: units, occupancy trees and volume packing
  sandbox.js            ACTIVE: periodic elevation, tile packing, Water bridge
  sandbox-worker.js     ACTIVE: terrain tile generation worker
  water-fluid.js        ACTIVE: Lague SPH port, boundary and implicit-ocean bookkeeping
  water-gpu.js          ACTIVE: WebGL2 / GLSL ES 3.00 solver for Android WebView
  water-worker.js       ACTIVE: water solver worker
  mixel-worker.js       legacy region generation off the main thread
  terrain.js            legacy MixelTerrain streaming, ownership and contact queries

engine/render/
  sandbox-view.js       ACTIVE: instanced terrain, outer-face water rendering, far LOD
  boxel-view.js         legacy MixelView, instanced prisms per region
  game-view.js          legacy renderer, scene, camera, resize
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

**Planned rebuild concepts.** Resource zones (a fixed 32 m tangent cell grid per D20 face with bounded 5×5 streaming) and a resource type registry (type → spawn/unload adapter) belong to this project, but they are not implemented in the current sandbox. They are removed from the current code map and listed as planned work in section 8.

`web/test/core` covers Planck addressing, Mixel bounds, the fixed chunk octree, the hashed partition and greedy packing. `web/test/water` covers the active water solver and bridge. `web/test/space` covers the legacy aligned-cube partition and terrain. Elsewhere, `web/test/world` holds `terrain-occupancy`, `world-config` and `world-octree`; `web/test/avatar` holds `two-bone-ik`. `npm test` runs all test files.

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

### 6.2 Legacy spherical game runtime (not shipped)

> This section describes the legacy spherical D20/Game path. It remains in the repository for reference but is not reachable from `main.js` and is not part of the shipped app.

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

### 6.3 Current sandbox runtime

The shipped sandbox is a periodic `SIDE = 256` chunk field: `PERIOD = 10240` Plancks (1024 m) in X and Z, with `LIMIT = 5120` Plancks (512 m) from the vertical centre. `elevation(px, pz)` produces an integer solid top from periodic 2D value noise and trig relief. X and Z wrap; Y is bounded by the limit.

Terrain streams as two-chunk packing regions (`WIDTH × CHUNK × CHUNK = 80 × 40 × 40` Plancks). Two workers generate nearby tiles around the player with a 16 m selection reach. `SandboxView` keeps the requested tile neighbourhood loaded and renders each tile as instanced MIXELs. The far field uses 64 m sampling patches with screen-space dithering out to 256 m.

The player is a cylinder of radius 0.25 m and height 1.7 m in Planck coordinates. Movement uses swept column collision against `Field.floor`; there is no Box3D physics in the sandbox. The UI has Grid, Volume, Home, Fly/Walk, Jump, a movement stick, drag-look and tap inspection. The sandbox has no inventory, survival, resources, enemies or persistence.

## 7. Water

The shipped sandbox simulates volumetric water on the same Planck grid as terrain. The solver is a JavaScript/WebGL2 port of Sebastian Lague's SPH Fluid-Sim, rewritten for the Android WebView: GLSL ES 3.00 fragment passes, high-precision samplers, mutable float textures, reusable staging buffers, bounded spatial-hash probes, sphere/AABB cell culling and one readback per substep. Substeps are fixed at 1/60 s. The implicit-ocean neighbour stencil is precomputed, and removed-cell density updates only when a Planck enters or leaves the active or player set. It runs in `water-worker.js` with an `OffscreenCanvas` WebGL2 context and needs `EXT_color_buffer_float`.

The ocean below `y = 0` is implicit: unallocated water exists at Planck centres and supplies rest density to the SPH grid. Each step rebuilds the Planck cells held by active particles and by the player's body cylinder. Those cells are removed from the implicit ocean (`missing`), active particles are added (`added`), and every other cell remains background water. This keeps density continuous and lets a vacated cell refill immediately instead of leaving a permanent hole.

A moving or stationary player displaces baseline water by activating the cells inside its cylinder and pushing them out radially to the nearest open surface cell. Displaced particles do not stack in one Planck. Ghost cells wake only under real compression above a threshold; rarefaction does not wake them. Calm particles in baseline cells below sea level return to the implicit ocean after a settle time, and active water is capped at 12,000 particles. Worker ticks are coalesced to at most 50 ms so a slow device drops backlog instead of growing a queue without bound.

Wetness is sampled from solver density at Planck centres and published as changes from the baseline. `Water` stores only deviations from the baseline. A wet Planck is a full cube of water, not a container and not a mesh patch. `SandboxView` builds only the outer faces of the contiguous full-Planck volume: flat top faces are merged along X, and any face between two full Plancks or against solid terrain is omitted. The water material is opaque teal with slow world-space swells, fresnel sky tint, sun glint and distance fog; it has no tiled wave texture. Far LOD draws flat sea-level top faces over coarse wet samples. Tap inspection reports the wet flag for a Planck.

The legacy spherical game path still contains `WorldWater`, an animated visual sea-level icosphere at `RADIUS − 1 m`. It is not used by the sandbox. On-device water performance, pressure stability and visual quality have not yet been verified.

## 8. Population and persistence (planned rebuild)

The current sandbox has no resource population and no persistence. Resource zones and a resource type registry are project concepts that must be rebuilt for the Mixel spec; they are not in the current build.

- **Resource zones (planned):** a fixed resource cell grid per face, with a bounded neighbourhood streamed around the avatar, deterministic seeded candidates and read-only terrain sampling. The legacy design used 32 m tangent cells on D20 faces; the Mixel rebuild must define the equivalent grid over the periodic chunk world.
- **Resource type registry (planned):** a type → spawn/unload adapter contract so resources, vegetation, wildlife and enemies share one population model. Not implemented yet.

The legacy Game path still contains `SharedWorld` persistence, stable ids, harvest records, named camp entities, and a tree streaming/contact stack. Those modules are retained for reference but are not part of the shipped build and should not be treated as current behavior.

## 9. Startup

`main.js` calls `startSandbox(app)` directly. The sandbox replaces `#app` content with a full-screen canvas, HUD, controls and hint text. There is no title gate, readiness panel or loading screen in the shipped build. The bootstrap text in `index.html` remains until the module runs.

The legacy Game path still has `gui/status-report.js` and `gui/loading-screen.js` with named readiness stages and an owner console failure mirror. Those modules are not loaded by the sandbox.

## 10. Controls and overlays

The shipped sandbox UI is intentionally small:

- **Grid** toggles a 4 m ground grid and orange wrap seam.
- **Volume** toggles the MIXEL volume colour overlay.
- **Home** returns to the shoreline start (`SIZE − 3`), facing the seam.
- **Fly / Walk**, **Jump / ↑ / ↓**, keyboard `WASD`/arrows, `F`, `Space`, `Shift`, `Q`, `E`, drag-look and a touch joystick control movement.
- Tap inspection prints Wet `0/1` for water or the MIXEL bounds and volume for terrain.

The owner console, inventory/Admin panels and survival HUD exist only in the legacy Game modules and are not loaded by the sandbox.

## 11. Build and run

```
cd web
npm ci
npm run dev      # vite --host 0.0.0.0
npm run build    # vite build -> web/dist
npm test         # node --test (all tests)
```

`web/package-lock.json` is committed and CI installs with `npm ci`. The sandbox does not need the debug GLB models to build or run; the legacy game path still copies them into `web/public/models/debug` from `assets/models/debug` for local development.

CI runs all web tests on web changes. The Android release workflow runs the same test job before it builds the web bundle, copies `web/dist` into the app's web assets, signs a release APK with the encrypted keystore in `signing/`, and publishes the update. A green build does **not** verify rendering, feel or frame rate on device.

## 12. Regression checklist

1. `npm test` passes, including the water solver and bridge tests.
2. `npm run build` succeeds and the sandbox starts on the Home shoreline.
3. Walking and flying work across X/Z wrap; column collision keeps the camera above terrain.
4. Terrain tiles stream and unload around the player; Grid and Volume overlays remain correct.
5. MIXEL inspection reports terrain bounds and water wet/dry state.
6. Standing in water pushes water out smoothly; leaving restores the surface without a permanent dry shaft.
7. Deep water does not grow active particles without bound and does not stall the frame loop.
8. Signed Android build succeeds, returns to Home, and water is checked on a real device.

## 13. Known limitations

- The shipped app is a sandbox, not the survival game. Inventory, crafting, combat, creatures, camps, persistence, resources and biome gameplay are not in the current build.
- The legacy spherical Game/D20 modules remain in the repository, are not loaded by `main.js`, and their docs and tests are reference material for the rebuild.
- The water solver requires WebGL2 with `EXT_color_buffer_float` in the Android WebView worker. Devices without it do not get simulation; performance and stability are unverified on device.
- Water is opaque and drawn only as outer faces of the full-Planck volume. Water below the surface and below the far LOD is not shown; the far LOD draws flat sea-level top faces only.
- The active water set is capped at 12,000 particles. Large disturbances may shed energy when the cap is reached.
- Terrain generation runs on two workers and the water solver on a third. Worker throughput, peak memory and sustained frame pacing are unmeasured on Android.
- No native renderer or C++ code is built; native VR/OpenXR remains a future direction.
- No multiplayer transport, weather or day/night runtime.

## 14. Open engineering work

- **Rebuild the game on the Mixel sandbox:** define the 10 cm/4 m chunk gameplay target, then rebuild resource zones, the resource type registry, inventory, crafting, building, creatures and combat against the sandbox instead of the legacy spherical runtime.
- **Water on-device validation:** check WebGL2 float target support, pressure stability, wake threshold, sleep behavior and frame pacing in Android WebView.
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
