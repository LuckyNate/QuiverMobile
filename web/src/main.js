import {startSandbox} from './game/sandbox.js';

const app=document.getElementById('app');
startSandbox(app);
document.getElementById('bootstrap')?.remove();
