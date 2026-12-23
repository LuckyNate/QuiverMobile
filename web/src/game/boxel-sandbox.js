/**
 * Boxel sandbox — the shipped experiment: a cubic-pixel world.
 *
 * A Planck is the atomic volumetric spatial unit: one cubic pixel. The world
 * is a boxel height field (web/src/engine/boxel/terrain-field.js) populated on
 * demand on the GPU from a seeded random curve: whatever lies below the curve
 * is solid. Each solid boxel fills one Planck and has a `color` property
 * (sRGB hex). BoxelStreamer streams colored boxel tiles around the player and
 * BoxelRenderer draws the curve with ray-marched levels of detail: level 0
 * cells are 1x1x1 Plancks, higher levels are boxel-averaged cells. Edits are
 * stored as colored boxels and greedy-merged into Mixel boxes for the GPU.
 *
 * Tap digs one cubic pixel (Dig) or places one on the hit face (Place).
 * Walk, look, jump and fly work as in the simple sandbox.
 */
import {Controls} from '../engine/play/controls.js';
import {
  PLANCK_METRES, SCREEN_PIXEL_SIZE, FOCUS_METRES, LOD_LEVELS, VIEW_METRES,
  AIR, PLACE_COLOR
} from '../engine/boxel/boxel-spec.js';
import {BoxelWorld} from '../engine/boxel/boxel-world.js';
import {BoxelStreamer} from '../engine/boxel/boxel-streamer.js';
import {BoxelPlayer} from '../engine/boxel/boxel-player.js';
import {BoxelRenderer} from './boxel-renderer.js';

const FOV_Y = 68 * Math.PI / 180;
const MM = (PLANCK_METRES * 1000).toFixed(2).replace(/\.?0+$/, '');

const MARKUP = `<style>
 *{box-sizing:border-box}body{touch-action:none;user-select:none;overscroll-behavior:none}
 #app{font:13px system-ui;color:#f5fffe;position:fixed;inset:0}
 canvas{display:block;width:100%;height:100%}
 header,footer{position:absolute;left:12px;right:12px;display:flex;justify-content:space-between;align-items:flex-start;pointer-events:none}
 header{top:max(12px,env(safe-area-inset-top))}footer{bottom:max(18px,env(safe-area-inset-bottom));align-items:end}
 button,.plate,#stick,#hint{border:1px solid #ffffff40;background:#10262adc;backdrop-filter:blur(7px);color:inherit;border-radius:12px}
 button{pointer-events:auto;cursor:pointer;font:600 13px system-ui;padding:10px 13px;min-height:40px;-webkit-tap-highlight-color:transparent}
 button.active,button:active{background:#c2fa95;color:#143124}
 .plate{padding:10px 13px;font:11px/1.65 monospace;font-variant-numeric:tabular-nums}
 b{font:800 14px system-ui;letter-spacing:2px}em{color:#c2fa95;font-style:normal}
 #actions{display:flex;gap:5px;max-width:52%;flex-wrap:wrap;justify-content:end}
 #stick{width:110px;height:110px;position:relative;border-radius:50%;pointer-events:auto;background:#14272b57;touch-action:none}
 #stick i{position:absolute;top:34px;left:34px;width:40px;height:40px;border-radius:50%;background:#f4fff4a8;border:1px solid white;pointer-events:none}
 #movement{display:flex;gap:8px;align-items:end}#movement button{min-width:57px;min-height:53px}
 #target{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);font:20px monospace;text-shadow:0 1px 3px black;pointer-events:none}
 #hint{position:absolute;bottom:148px;left:50%;transform:translateX(-50%);padding:8px 13px;text-align:center;pointer-events:none;max-width:95%;width:max-content;font-size:12px}
 [hidden]{display:none!important}
 @media(max-width:390px){button{font-size:12px;padding:8px}.plate{font-size:10px;padding:8px}#actions{gap:4px}}
 @media(max-height:450px){#hint{bottom:12px;max-width:45%}#stick{scale:.82;transform-origin:bottom left}}
 </style>
 <canvas></canvas><header> <div class="plate"><b>QUIVER <em>PIXEL</em></b><div id="pos"></div><div id="spec"></div><div id="stream"></div><div id="stats"></div></div>
 <div id="actions"><button id="mode">Dig</button><button id="home">Home</button></div></header>
 <div id="target">+</div><div id="hint"></div>
 <footer><div id="stick" aria-label="Movement joystick"><i></i></div><div id="movement">
 <button id="fly">Fly</button><button id="down" hidden>↓</button><button id="up">Jump</button>
 </div></footer>`;

export function startBoxelSandbox(app) {
  if (!app || typeof app.querySelector !== 'function')
    throw new TypeError('Boxel sandbox needs an app container');
  app.innerHTML = MARKUP;
  const q = selector => {
    const el = app.querySelector(selector);
    if (!el) throw new Error(`Boxel HUD markup is missing ${selector}`);
    return el;
  };
  const canvas = q('canvas');
  const stick = q('#stick');
  const posEl = q('#pos');
  const specEl = q('#spec');
  const streamEl = q('#stream');
  const statsEl = q('#stats');
  const hintEl = q('#hint');
  const modeBtn = q('#mode');
  const homeBtn = q('#home');
  const flyBtn = q('#fly');
  const downBtn = q('#down');
  const upBtn = q('#up');

  let until = 0;
  const message = (text, ms = 2400) => {
    hintEl.textContent = text;
    hintEl.hidden = false;
    until = performance.now() + ms;
  };

  const world = new BoxelWorld();
  const streamer = new BoxelStreamer({field: world.field});
  world.streamer = streamer;
  let renderer;
  try {
    renderer = new BoxelRenderer({canvas, world});
  } catch (err) {
    message('Cannot start the boxel renderer: ' + err.message + '\nWebGL2 is required.', 1e9);
    hintEl.style.whiteSpace = 'pre-wrap';
    throw err;
  }
  const player = new BoxelPlayer({world});

  let digMode = true;
  const setMode = on => {
    digMode = on;
    modeBtn.textContent = digMode ? 'Dig' : 'Place';
    modeBtn.classList.toggle('active', !digMode);
  };
  setMode(true);
  modeBtn.addEventListener('click', () => {
    setMode(!digMode);
    message(digMode ? 'Dig: tap a pixel to remove it' : 'Place: tap a face to add one pixel', 1800);
  });

  function updateFly() {
    flyBtn.classList.toggle('active', player.flying);
    flyBtn.textContent = player.flying ? 'Walk' : 'Fly';
    downBtn.hidden = !player.flying;
    upBtn.textContent = player.flying ? '↑' : 'Jump';
  }

  function goHome() {
    player.home();
    updateFly();
    message('Walk to shed detail · Drag to look · Tap to dig', 4200);
  }

  // Camera basis matching BoxelRenderer's ray setup.
  function basis(yaw, pitch) {
    const cp = Math.cos(pitch), sy = Math.sin(yaw), cy = Math.cos(yaw);
    const f = {x: -sy * cp, y: Math.sin(pitch), z: -cy * cp};
    let rx = -f.z, rz = f.x;
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl; rz /= rl;
    const r = {x: rx, y: 0, z: rz};
    const u = {x: r.y * f.z - r.z * f.y, y: r.z * f.x - r.x * f.z, z: r.x * f.y - r.y * f.x};
    return {f, r, u};
  }

  function editAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const nx = (clientX - rect.left) / Math.max(1, rect.width) * 2 - 1;
    const ny = 1 - (clientY - rect.top) / Math.max(1, rect.height) * 2;
    const {f, r, u} = basis(player.yaw, player.pitch);
    const tanY = Math.tan(FOV_Y / 2), tanX = tanY * (rect.width / Math.max(1, rect.height));
    const dir = {
      x: f.x + r.x * nx * tanX + u.x * ny * tanY,
      y: f.y + r.y * nx * tanX + u.y * ny * tanY,
      z: f.z + r.z * nx * tanX + u.z * ny * tanY
    };
    const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
    dir.x /= len; dir.y /= len; dir.z /= len;
    const hit = world.raycast({x: player.x, y: player.y, z: player.z}, dir, 8);
    if (!hit) {
      message('No pixel in reach', 900);
      return false;
    }
    if (digMode) return world.setVoxel(hit.wx, hit.wy, hit.wz, AIR);
    const tx = hit.wx + hit.nx, ty = hit.wy + hit.ny, tz = hit.wz + hit.nz;
    if (!world.setVoxel(tx, ty, tz, PLACE_COLOR)) {
      message('Pixel not placed', 1000);
      return false;
    }
    return true;
  }

  const controls = new Controls({
    canvas,
    stick,
    buttons: {up: upBtn, down: downBtn, fly: flyBtn, home: homeBtn},
    target: window,
    onLook: (dx, dy) => player.look(dx, dy),
    onTap: (clientX, clientY) => editAt(clientX, clientY),
    onJump: () => player.jump(),
    onFly: () => {
      player.flight(!player.flying);
      updateFly();
    },
    onHome: goHome
  });

  goHome();
  renderer.resize();
  window.onresize = () => renderer.resize();
  specEl.textContent = `${MM} mm pixels · ${SCREEN_PIXEL_SIZE} px @ ${FOCUS_METRES} m · ${LOD_LEVELS} LOD · ${VIEW_METRES} m view`;

  let last = performance.now(), tick = 0, frames = 0, fps = 0;
  const compact = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n);
  function frame(now) {
    const dt = Math.min(.05, Math.max(0, (now - last) / 1000));
    last = now;
    player.advance(dt, controls.input());
    streamer.update(player.x, player.z);
    renderer.render({x: player.x, y: player.y, z: player.z, yaw: player.yaw, pitch: player.pitch});
    frames++;
    if (now > until) hintEl.hidden = true;
    if (now - tick > 400) {
      fps = frames > 1 ? Math.round(1000 * frames / (now - tick)) : 0;
      frames = 0;
      tick = now;
      posEl.textContent = 'XYZ ' + [player.x, player.feet, player.z].map(v => v.toFixed(2)).join(' ');
      streamEl.textContent = streamer.loaded + '/' + (streamer.window * streamer.window) + ' tiles · ' +
        compact(streamer.boxelCount) + ' boxels · ' + streamer.cached + ' cached';
      statsEl.textContent = world.editCount.toLocaleString() + ' edits · ' + fps + ' fps';
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  return {world, player, renderer, controls, streamer};
}
