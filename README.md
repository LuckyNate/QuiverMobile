# QuiverMobile

The shipped web and Android build is the **Mixel sandbox**: a periodic 1024 m terrain and water prototype. `web/src/main.js` starts `startSandbox()`. The old spherical planet game code stays in the repository for reference, but the shipped entry does not load it. The game is being rebuilt from this sandbox state.

Two documents describe the project:

- [docs/GAME_BIBLE.md](docs/GAME_BIBLE.md) — what the game is and how it plays.
- [docs/DESIGN.md](docs/DESIGN.md) — how it is built: engine, file map, build and verification.

The current build uses fixed 10 cm Plancks, 4 m chunks and rectangular MIXELs. The sandbox streams periodic terrain around the player and simulates wet Plancks with a Sebastian Lague SPH solver rewritten for WebGL2 in the Android WebView. Resource zones and a resource type registry are project concepts planned for rebuild on the Mixel spec; they are not in the current build.

Build, test and run the web app from `web/`:

```
npm ci
npm test
npm run dev
npm run build
```

Repository process rules are in [reporules.md](reporules.md).
