# QuiverMobile

Two documents describe the project:

- [docs/GAME_BIBLE.md](docs/GAME_BIBLE.md) — what the game is and how it plays.
- [docs/DESIGN.md](docs/DESIGN.md) — how it is built: engine, file map, build and verification.

The [terrain design](docs/DESIGN.md#4-world-scale-and-fixed-addresses) uses a fixed Cartesian grid, 10 cm Plancks and 4 m chunks. The [game runtime](docs/DESIGN.md#62-current-quivermobile-implementation) samples the spherical planet and packs nearby terrain into rectangular MIXELs by volume. The flat demo measurements are a separate reference.

Repository process rules are in [reporules.md](reporules.md).
