// Shipped entry: mounts the Mixel sandbox (web/src/game/sandbox.js) into #app.
// The old spherical planet game modules stay in the repo but are not loaded here.
import {startSandbox} from './game/sandbox.js';

const app=document.getElementById('app');
startSandbox(app);
document.getElementById('bootstrap')?.remove();
