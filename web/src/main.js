// Shipped entry: mounts the pixel-atomic voxel experiment
// (web/src/game/atom-sandbox.js) into #app. The old Mixel/chunk sandbox
// (game/passive-sandbox.js, game/sandbox.js, engine/view, engine/water and the
// spherical planet modules) stays in the repo but is not loaded here.
import {startAtomSandbox} from './game/atom-sandbox.js';

const app = document.getElementById('app');
startAtomSandbox(app);
document.getElementById('bootstrap')?.remove();
