// Shipped entry: mounts the passive Mixel sandbox (web/src/game/passive-sandbox.js)
// into #app. The legacy sandbox (game/sandbox.js) and old spherical planet game
// modules stay in the repo but are not loaded here.
import {startPassiveSandbox} from './game/passive-sandbox.js';

const app = document.getElementById('app');
startPassiveSandbox(app);
document.getElementById('bootstrap')?.remove();
