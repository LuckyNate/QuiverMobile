// Shipped entry: mounts the cubic-pixel experiment (web/src/game/boxel-sandbox.js)
// into #app. The old atom ring (engine/atom, game/atom-*) and the Mixel/chunk
// sandbox (game/passive-sandbox.js, game/sandbox.js, engine/view, engine/water
// and the spherical planet modules) stay in the repo but are not loaded here.
import {startBoxelSandbox} from './game/boxel-sandbox.js';

const app = document.getElementById('app');
startBoxelSandbox(app);
document.getElementById('bootstrap')?.remove();
