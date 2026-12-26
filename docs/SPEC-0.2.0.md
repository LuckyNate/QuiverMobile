# QuiverMobile v0.2.0
## Volumetric engine specification — MVP

### 1. Foundation

QuiverMobile is an Android-first, object-oriented, purely volumetric engine. The world consists of occupied or unoccupied units of space. A world is generated once as needed, represented by known spatial occupancy, maintained as matter changes, and presented according to the information required by the screen.

The engine shall target 90 presented frames per second on Android: a frame interval of 11.11 ms on a display supporting 90 Hz. Spatial resolution, simulation frequency, and presentation frequency are independent.

The fundamental cost of the engine shall follow the amount of distinct spatial information required, visible spatial complexity, and the amount of matter actually changing. It shall not follow the theoretical number of Plancks contained in a volume.

The following principles govern all systems:

- One authoritative world occupancy state.
- Object-oriented modules with single responsibilities and explicit ownership.
- Unidirectional data flow between stages; no upstream dependency on consumers.
- Integer spatial addresses and extents throughout the occupancy system.
- Sparse hierarchical storage of known occupancy.
- Greedy Mixel aggregation at every spatial level.
- Precomputed, cached multiresolution data; screen-space selection, not per-frame averaging.
- Static matter, moving objects, and fluids share the same spatial and material model.
- No terrain meshes, triangle-based geometry, extracted surface lists, or alternate height-field world used by rendering or physics.
- All configurable numerical values originate in a dedicated constants layer.

### 2. Constants and units

The constants layer is the root dependency of the engine. It contains named settings, documented units, validation, and derived quantities. Domain-specific modules import their own constants. It does not import executable world, device, simulation, or rendering modules.

Suggested organization:

| Domain | Responsibility |
| --- | --- |
| Spatial | Atomic resolution, subdivision, address representation |
| World | Bounds, coordinate datum, seed, streaming reach |
| Materials | Stable material IDs, colours, physical properties |
| Generation | Terrain, strata, biome, population parameters |
| Rendering | Screen-space error threshold, lighting, haze, visibility |
| Display | Screen and sampling presets, aspect, frame-rate target |
| Simulation | Fixed timestep, work budgets, equilibrium thresholds |
| Fluids | Pressure, viscosity, cohesion, granular and mud parameters |
| Player | Dimensions, movement, input |

The initial atomic resolution is exactly one centimetre per axis, fixed throughout a running world, and defined in one source constant. Changing it at source shall propagate to all derived measurements. A change to atomic resolution requires the spatial data to be rebuilt or explicitly converted, not silently reinterpreted.

```js
export const PLANCK_METRES = 0.01;
export const SPAN_PLANCKS = 1024;
export const PLANCKS_PER_METRE = 1 / PLANCK_METRES;
export const PLANCK_VOLUME_M3 = PLANCK_METRES ** 3;
export const SPAN_BITS = Math.log2(SPAN_PLANCKS);
export const SPAN_METRES = SPAN_PLANCKS * PLANCK_METRES;
export const SPAN_PLANCK_CAPACITY = SPAN_PLANCKS ** 3;
export const OCTREE_AXIS_FACTOR = 2;
export const OCTREE_CHILDREN = OCTREE_AXIS_FACTOR ** 3;
export const TARGET_FPS = 90;
export const TARGET_FRAME_MS = 1000 / TARGET_FPS;
```

These names are illustrative of the constants contract, not a file layout mandate. The span edge must remain a power of two. Conversion to integer addresses uses explicit, documented rounding appropriate to the operation; negative addresses use floor division. The world coordinate datum is defined centrally. Metric quantities are converted at the boundary; spatial calculations use Planck units. Physical quantities such as density and viscosity retain their documented units.

No duplicate tuning values in JavaScript, shaders, tests or platform layers. Structural arithmetic and bit operations may use their mathematical identities. Generated shader constants must derive from the same source settings. Runtime display settings are separate from the immutable spatial configuration.

### 3. Spatial hierarchy

A Planck is the minimum addressable cubic unit of space. It has one fixed address and can be occupied by at most one material-bearing occupant. It is a conceptual unit and need not be individually allocated. Empty space is implicit.

A Span is an aligned cube of 1,024 Plancks per axis. At the initial atomic resolution it is 10.24 m wide and has a theoretical capacity of 1,073,741,824 Plancks. Ten binary octree subdivisions connect a Span to its atomic leaves. Larger grouped address domains may use successive powers of 1,024 along each axis.

| Linear address unit | Planck edge count | Initial metric edge | Address bits per axis |
| --- | ---: | ---: | ---: |
| Planck | 1 | 0.01 m | 0 |
| Span / Kiloplanck | 1,024 | 10.24 m | 10 |
| Megaplanck | 1,048,576 | 10,485.76 m | 20 |
| Gigaplanck | 1,073,741,824 | 10,737,418.24 m | 30 |

The table describes axis length, not the number of volumetric children. Each octree level doubles linear extent, quadruples face area and multiplies volumetric capacity by eight. A level of edge 2^k contains 8^k atomic positions. The larger address units are not a requirement to allocate their children.

For any integer world address a on one axis:

```
span = floor(a / SPAN_PLANCKS)
local = a - span * SPAN_PLANCKS
0 <= local < SPAN_PLANCKS
a = span * SPAN_PLANCKS + local
```

Within a Span, the XYZ address occupies 30 bits. For each bit position i the octree child digit is bit(x,i) + 2*bit(y,i) + 4*bit(z,i). Interleaving the ten digits gives a local Morton address in [0, 2^30). Higher address groups use independently keyed Span coordinates or a representation with sufficient integer width. Global coordinates and volume counts must not silently truncate through JavaScript's 32-bit bitwise coercion or exceed safe integer precision; wider integer representations are required where necessary.

The octree's spatial partitions are fixed; matter moves between addresses, never the addresses themselves. Empty or uniform subtrees need not be expanded. Span boundaries do not change material behavior, collision, light, or transport. A logical Mixel crossing a partition may be indexed or clipped into disjoint fragments without changing its volume.

### 4. Occupants, Boxels and Mixels

A Boxel is a cubic occupied extent, described by an aligned minimum address, integer edge length, material identity and relevant occupant state. An atomic Boxel occupies one Planck. A Mixel is a rectangular occupied extent of arbitrary positive integer width, height and length. A cubic Mixel is also a Boxel.

An exact Mixel has half-open bounds:

```
[x, x+w) × [y, y+h) × [z, z+l)
volumePL = w*h*l
volumeM3 = volumePL * PLANCK_VOLUME_M3
```

Every Planck covered by an exact Mixel is occupied. Exact Mixels form a disjoint cover of the represented matter; none overlap, cover air, or lose material or occupant identity. A full uniform region may be a single extent even when it contains billions of theoretical Plancks. Identical touching extents may merge when their union is rectangular and their relevant state is compatible. Different colours, materials or independently moving occupants cannot be silently replaced with an arbitrary picked colour in the exact representation.

An exact structural container may reference finer material records where necessary; the container is an index, not another occupant. Mixel records are not allocated face meshes: intersections use their volumetric bounds.

At every level, the greedy packer combines compatible adjacent cells or extents into large disjoint rectangular regions. Prefer large-volume candidates, with a deterministic tie rule; this is a greedy compression policy, not a claim of globally minimal prism count. Packed records retain their source level, bounds, and data semantics. Local changes split only affected extents and repack the affected neighborhood; fully unchanged regions are retained. Large flat or uniform regions are generated and merged as extents without first enumerating atomic cells.

### 5. Authoritative world and cached levels

The WorldStore owns the occupancy, occupant identities, material references, spatial indexing, revisions, and atomic commits. A Planck has the same occupancy answer for every consumer. The authoritative state is exact wherever data is resident at atomic resolution; generated exact representations may be losslessly compressed.

All spatial products are derived from that state. In particular, approximate presentation data is a read-only cache, not an additional occupant. Parent and child entries describe the same spatial matter at different detail levels and must never be counted as separate matter.

A hierarchical node distinguishes:

- Unknown/nonresident: occupancy data has not been generated or restored; this is not known empty.
- Empty: known vacant; skip directly to its ray exit.
- Uniform full: exact material and properties; directly intersect the volume without subdivision.
- Mixed: known finer information, with a cached aggregate and references to its finer representation where resident.

Parents have exact covered volume, occupied count, material-conditioned aggregate data, and a conservative spatial bound. Exact counts use appropriate integer precision. For a mixed aggregate, a baseline is:

```
N = sum(child.occupiedCount)
C = sum(child.capacity)
occupancyFraction = N / C
meanLinearColour = sum(child.occupiedCount * child.meanLinearColour) / N
```

An empty node has no material colour. For coloured opaque matter, storage of colour sums in linear colour space avoids repeated rounding and equal-weight averaging of unequal populations. For mixtures, comparable per-material quantities are retained where required. Air is not blended as black material. Coverage and optical appearance are separate from the numerical average. An occupancy fraction is not by itself the projected coverage seen from every direction: the approximation must preserve silhouettes, thin features and correct occlusion within the chosen screen-space error. Where a mixed aggregate cannot satisfy this, descend further. Water transmission and depth-dependent appearance are handled by material-specific presentation information, not by interpreting the whole parent as opaque solid.

Greedy Mixels also apply to the cached levels. Compatible coarse summaries can share a rectangular extent, retaining their aggregate semantics, rather than invoking a separate average for each ray or frame. A coarse mixed Mixel is a presentation proxy, never an assertion that its entire bounding volume is occupied. Merge compatibility includes coverage/appearance and the approximation error contract. A merged proxy may be used only when its component resolution and projected bounds satisfy that contract; its size alone does not determine the required detail. Exact uniform extents have no such approximation error and may be intersected regardless of screen size.

Each committed occupancy or material change marks affected leaves/extents and their ancestors dirty; aggregate records are recomputed bottom-up only along affected branches. Changes to velocity or pressure alone do not dirty occupancy or colour. Representation and aggregate updates are published as a coherent revision. GPU buffers/textures are derived, read-only mirrors of published revisions; update dirty ranges rather than re-uploading the complete world. All caches have explicit owners and invalidation rules.

### 6. Object-oriented architecture

| Class / service | Single responsibility |
| --- | --- |
| SpatialAddress | Address decomposition, composition, alignment and exact bounds maths |
| Boxel / Mixel | Immutable geometric extent and occupant reference |
| MaterialRegistry | Stable material definitions and shared physical/optical parameters |
| GreedyPacker | Exact extent compression and compatible coarse extent compression |
| SpatialIndex | Hierarchical indexing and accelerated traversal of occupied/empty regions |
| WorldStore | Own and commit authoritative occupancy, index and revision records |
| AggregateBuilder | Build cached hierarchical presentation summaries from committed occupancy |
| TerrainGenerator | Convert deterministic seed and source terrain/material rules into known extents |
| RegionStreamer | Schedule, cache, restore, and publish needed world regions |
| SpatialQuery | Read-only exact occupancy, intersection, contact and neighborhood queries |
| ObjectOccupancy | Produce a moving object's proposed world-space occupied extents |
| MaterialSolvers | Propose physical changes using exact occupancy and physical state |
| WorldTransaction | Validate and atomically commit proposed changes |
| Renderer | Select visible cached data and present it; own device resources |
| EngineRuntime | Schedule stages and pass their inputs/outputs; own frame orchestration |

Class names describe responsibilities and interfaces, not mandatory file names. Stateless deterministic calculations may be pure helpers inside a class or its module. Published world snapshots and events are immutable or treated as read-only. No consumer owns another copy of occupancy or calls the generator directly to answer a world query.

```
Constants + Material definitions
          ↓
Seed → Generator → Exact packed extents → Streamer
                                            ↓
                                       WorldStore
                                            ↓
                              Published world revision
                                ↙                 ↘
                       Exact spatial data     Cached aggregate hierarchy
                               ↓                       ↓
                   Queries / solvers / input       Renderer → Display
                               ↓
                       Proposed transaction
                               ↓
                       Next WorldStore revision
```

The simulation loop is temporal: it reads revision n, proposes changes, and commits revision n+1. It does not introduce a cyclic module dependency. Only the transaction/store boundary writes occupancy. Rendering does not drive simulation state.

### 7. Generation and streaming

Terrain generation supplies known occupancy, not a function the renderer must repeatedly interrogate. Existing seeded curve, biome, tone, shelf, swamp, and material layer rules define the initial landscape. A height rule is permitted as a generation input: convert it to bounded integer solid extents and material strata before publication. Arbitrary 3D solids, cavities, overhangs and objects use the same output contract. A coarse visible region may be generated directly only if its summary is demonstrably consistent with the underlying deterministic world and is identified as approximate until finer occupancy is resolved.

Generate large homogeneous intervals directly; use bounds and sparse subdivision to avoid visiting every interior Planck. Emit greedy Mixels and cached aggregate levels as part of region preparation. The streamer works on wanted-region changes, incomplete jobs or explicit requests, not redundant map reconstruction on each stationary frame. Publish complete coherent regions within time and memory budgets. Keep previously generated static data and committed dynamic modifications when a region leaves the active set; deterministic regeneration may restore untouched data. Missing detailed occupancy is handled as nonresident, explicitly requested when exact queries require it, not guessed by physics or rendered by a second analytic world.

Prioritize nearby viewport and physical query needs, with reuse and prefetch based on measured costs. Background generation and repacking may be asynchronous, but cannot publish partial authoritative transactions. Existing world bounds, sea datum, home position and seed are profile constants retained for the reference landscape.

### 8. Rendering: projection-driven detail

The renderer consumes known exact Mixels and pre-aggregated presentation Mixels. It does not evaluate terrain curves, generate material layers, build boxels, average descendants on demand, or round occupancy again for each pixel.

For a camera-space region with extent d and depth z, a perspective estimate of its projected size is:

```
f_pixels = shortSideSamples / (2 * tan(shortSideFov / 2))
projectedPixels ≈ f_pixels * d / z
```

Here d and z use the same length unit. In general, use a conservative screen-space bound from the region's projected corners or equivalent error bound; regions crossing the near plane must be handled explicitly. Select the coarsest valid cached representation whose projected unresolved detail is at or below the configured pixel-footprint threshold (initial target: approximately one sampling pixel). If sampling and display resolution differ, use the actual ray/sample buffer for selection and preserve the screen presentation contract; the full output resolution may define a stricter quality target if required. Changing resolution, zoom, FOV or camera position changes the selected representation automatically. No fixed distance band defines physical world detail.

The spatial traversal shall:

1. Cull outside the visible frustum and view bounds.
2. Skip known empty hierarchical volumes in one operation where possible.
3. Intersect uniform occupied extents directly.
4. Descend mixed hierarchy nodes only when unresolved detail could be visible at the current sampling footprint or the aggregate is unsuitable.
5. Resolve the nearest relevant opaque intersection and any material-required transparent/transmissive segments through the same spatial query data.
6. Shade the result and present it at display resolution.

The implementation may use hierarchical DDA, ray-box intersections and packed GPU indices. Choose the fastest measured backend consistent with these contracts. The same path must draw terrain, solid objects, water, sand and mud without a fixed nearest-water-box cap or per-material reconstruction of the scene. No drawing of proxy boxes as fully opaque matter when actual mixed coverage requires another treatment. Define stable transitions at LOD boundaries and preserve silhouette and depth order without gaps or double-counting.

Preserve the existing visual reference: coloured volumetric pixels, world-space grain and material colours, terrain strata, hillside lighting, aerial haze, day/night, weather, sea depth appearance and underwater viewing. Lighting is distinct from occupancy; animated lighting can update without rebuilding geometry. Screen and sampling resolution remain independently adjustable and orientation-aware.

Reuse visibility/ray-hit results for stationary camera and unchanged relevant world revisions where demonstrated beneficial. Such caches may hold material or geometric hit information rather than already-lit pixels so lighting and weather can continue changing. Invalidation must account for camera/projection changes, geometry revisions and material changes.

### 9. Moving objects and characters

A character is a three-dimensional material-bearing object, represented in the same Planck resolution as terrain, with occupied volume in X, Y and Z. Objects have local exact Mixel data and hierarchical cached summaries, plus pose and physical state. Local object templates are descriptions/sources, not secondary authoritative world occupancy.

Translations and rigid transformations reuse unchanged local data where possible. Integer axis-aligned translations can move exact extents without enumerating all Plancks. General rotations and articulation generate deterministic affected world-grid occupancy; local volumes are transformed and resolved into valid integer Planck addresses before commit. The exact extent result, not an independently rendered pose, determines collisions and the authoritative world occupant. Fractional pose and residual movement are metadata; they are not fractional occupancy.

When a pose changes, update only affected regions; use swept occupancy to detect contact, vacate old addresses and claim new addresses in one validated transaction. A world publication cannot contain overlapping occupants, gaps caused by a partial move, or inconsistent object identity. Rotation/resampling may alter lattice volume unless explicitly controlled: the voxelization and conservation method for articulated objects must be validated before selection. Physical mass and material identity must not silently change with visual LOD. Articulation, pose representation and animation method remain implementation choices subordinate to this contract.

All object detail follows the same projection-driven hierarchy. Close characters reveal atomic features where visible, distant characters use cached coarse Mixels, and moving objects do not force static terrain to be regenerated. Physics queries exact occupancy independent of the renderer's chosen level.

### 10. Materials, collisions and fluid matter

The MaterialRegistry holds visual properties and physical properties (density, friction, restitution, viscosity, cohesion, yield behavior and other parameters appropriate to the material). An occupant has one stable material identity with optional physical state. Behaviour is selected through material classes; colour is not the sole identifier.

Adjacent occupied Plancks with converging axial velocities form the basic geometric collision constraint. Shared rectangular boundary patches replace individual Planck pairs where equivalent. Swept validation prevents tunneling; resolve axis contacts and opposing material reactions before committing motion. Boundary patches are derived from exact extents for physical contact, not a rendered surface representation.

**Hierarchical collision boundary discovery**

Collision boundary discovery begins with the full bounding box of each interacting body. Contact candidates are recursively subdivided into octants, eliminating empty and non-contacting regions at each level.

Subdivision continues exclusively through potential contact regions until the fundamental Planck resolution is reached. Adjacent occupied Plancks with converging axial velocities constitute a collision. Equivalent contacts may be grouped into rectangular boundary patches.

The interaction boundary is discovered through hierarchical traversal of exact occupancy rather than enumeration of the bodies' complete boundaries. Unaffected volumes remain compressed. No separate collision geometry or surface representation is constructed.

This process is independent of visual LOD and applies to all occupied matter at any fundamental Planck resolution.

Water, loose sand and mud occupy the same authoritative grid as solid matter. No material may overlap another. Fluid motion moves matter, not the address grid.

- Water: conserve volume and transport momentum through connected extent patches; use pressure, gravity, viscosity and cohesion. Fluid interior momentum may evolve without changing occupancy.
- Sand: granular falling, sliding, pile repose, friction and settling; preserve material count and displace water through validated paired transactions.
- Mud: material-specific viscous/yield and cohesion behavior with wetting or composition rules to be specified and validated; use the shared extent and transfer contracts. Material conversion, if introduced, must account for its mass and constituent volumes.

Reuse the established sparse pressure, layered hydrostatic treatment, shared patch flux, sub-Planck residual, displacement, boundary momentum ledger and sleep/wake concepts from the water design. Treat pressure resolutions and material motion regions as solver metadata distinct from visual LOD. Reuse large interior extents, refining only where required by velocity gradients, contacts, free surfaces or solver accuracy. A solver must not expand an entire uniform body into a dense atomic array by default.

For a patch of area A with normal velocity u over timestep dt, requested transported volume is A*u*dt. Convert to atomic volume units, retain fractional residuals as metadata, bound by available donor/receiver capacity, and commit balanced integer transfers. A solid displacing N occupied fluid addresses must create feasible equal-volume receiving capacity in the connected fluid region or reject/adjust the move. Internal momentum transport changes geometry only where the occupancy boundary actually changes. Detached drops and splashes are actual occupied volumes; cohesion modifies occupancy through conservative transfers rather than visual-only particles.

The sea is real water occupancy below the sea datum and above terrain; large resting regions use full extents where valid. Activating a dynamic patch changes solver participation, not the existence or ownership of water. Cutting and merging a wake region, and exchanges with resting water, preserve the same world count except for explicitly defined source/sink or streaming boundary accounting. Water and sand may sleep according to physical equilibrium, not whether the camera sees them; wake upon relevant contact, changed boundaries or forces.

### 11. Scheduling and performance

Target 90 presented FPS at a selected and reported screen/sampling resolution on the intended Android device. This is a measured acceptance target, not a guarantee implied by atomic resolution. Simulation operates on its own fixed-step clock with bounded catch-up and interpolation where applicable; display refresh does not cause needless generation or duplicate solver steps. Maintain a coherent published world during asynchronous work.

Per frame, the runtime consumes input, schedules due simulation and generation work, publishes validated changes and dirty aggregates, then presents the latest coherent world. An unchanged static revision incurs no generation, repacking, aggregate rebuild or full geometry upload. Stationary rendering still evaluates dynamic presentation as needed.

Profile CPU and GPU separately. Measure actual presentation intervals (median, p95, p99), GPU rendering duration where supported, CPU simulation/generation/commit/aggregation time, queued work, peak memory, extent and node counts, rays and hierarchy steps, upload sizes, and correctness failures. Report sampling and screen resolution, view settings, device/refresh rate and thermal conditions. Measure stationary and moving scenes, land and sea, nearby characters, dynamic changes and streaming transitions. A 90 FPS result must not silently discard visible occupancy or alter the selected quality.

### 12. Bottom-up implementation and validation

Construct and validate the engine from its smallest spatial contracts upward. Each phase is independently testable and preserves prior established behavior before proceeding.

| Phase | Implementation and acceptance |
| --- | --- |
| 1 — Units and addressing | Central constants; round-trip signed world/Span/Morton addresses; validate exact bounds, overflow, and alternate Planck scales. |
| 2 — Exact occupancy | Boxels/Mixels; lossless greedy pack; one store; empty/full/mixed indexes; randomized cut, merge, add, remove, non-overlap and volume tests. Large uniform worlds must not allocate atomic arrays. |
| 3 — Cached hierarchy | Bottom-up aggregate sums, coverage, coarse greedy Mixels, versioned dirty propagation; compare against small exhaustive reference volumes. An unchanged revision performs no aggregation. |
| 4 — Renderer prototype | Controlled known-volume scenes; hierarchical empty-space skipping, direct hits, projection-based detail, mixed coverage and occlusion. Test thin structures, silhouettes, colour and resolution changes; benchmark on Android. |
| 5 — World generation | Import existing seeded landscape, materials and water datum; stream packed regions and cached hierarchy; test deterministic output, exact query consistency, seam and stationary behavior. |
| 6 — Visual parity | Reintroduce established controls, display presets, colour/grain, lighting, haze, day/night, weather and sea appearance. Compare with the working build at matched settings. |
| 7 — Dynamic occupancy | Test moving and articulated 3D occupied objects, same-world collision and swept transactional moves. Validate identity, material preservation and local dirty work. |
| 8 — Fluid materials | Adapt water and sand; validate closed-system conservation, displacement, equilibria, sleep/wake, boundary crossings and performance. Define and validate mud behavior on the same store. |
| 9 — Integrated profiling | Full measured Android frame-time and memory comparison against reference; establish and verify the 90 FPS operating point and agreed quality settings. |

The existing implementation and its tests provide the behavioral and visual reference while the v0.2.0 path is developed in isolation. The live entry changes only after the new path has passed its relevant correctness, performance and parity gates. Reuse working algorithms and assets under their established responsibilities; the v0.2.0 architecture is the contract for new integration.

### 13. Core invariants

1. There is one authoritative answer to what occupies any known Planck.
2. Exact occupied extents are disjoint, integer-addressed, and fully occupied.
3. Parent summaries and exact data are alternative views of the same volume, never duplicate matter.
4. Greedy aggregation is applied at every scale without erasing required exact information.
5. Screen-space detail selection uses precomputed information; it does not average descendants during rendering.
6. No rendering process modifies occupancy or determines physical simulation accuracy.
7. All matter changes commit through validated transactions; conserved material counts remain exact.
8. No subsystem reconstructs an alternate world in order to answer a query.
9. All tuning parameters and unit conversions originate from the constants layer.
10. Complexity is bounded by relevant information and actual changes, with performance measured rather than inferred from theoretical spatial capacity.
