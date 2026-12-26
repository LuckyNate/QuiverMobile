// Shipped entry: mounts the v0.2.0 volumetric engine app (web/src/game/volumetric-viewer.js)
// into #app. The old boxel shell (game/boxel-sandbox.js) and the earlier
// experimental paths stay in the repo but are not loaded here.
import {startVolumetricViewer} from './game/volumetric-viewer.js';

const app = document.getElementById('app');
startVolumetricViewer(app);
document.getElementById('bootstrap')?.remove();
