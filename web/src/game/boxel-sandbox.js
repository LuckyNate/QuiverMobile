/**
 * Boxel sandbox — the shipped experiment: a cubic-pixel world.
 *
 * A Planck is the atomic volumetric spatial unit: one 1 cm cube. The world
 * is a boxel height field (web/src/engine/boxel/terrain-field.js) populated on
 * demand on the GPU from a seeded random curve: whatever lies below the curve
 * is solid. Each solid boxel fills one Planck and has a `color` property
 * (sRGB hex). BoxelStreamer streams colored boxel tiles around the player and
 * BoxelRenderer draws the curve with ray-marched levels of detail: level 0
 * cells are 1x1x1 Plancks, higher levels are boxel-averaged cells. Edits are
 * stored as colored boxels and greedy-merged into Mixel boxes for the GPU.
 *
 * The crosshair aims: a tinted preview cube shows what a tap will edit. Tap
 * digs the cube centered on the hit boxel (Dig) or places a cube against the
 * hit face (Place). A size slider sets the cube edge from 1 to BRUSH_MAX
 * Plancks (1 cm to 32 cm). Walk, look, jump and fly work as in the simple
 * sandbox.
 */
import {Controls} from '../engine/play/controls.js';
import {
  PLANCK_METRES, LOD_LEVELS, VIEW_METRES, AIR, PLACE_COLOR, BRUSH_MAX
} from '../engine/boxel/boxel-spec.js';
import {BoxelWorld} from '../engine/boxel/boxel-world.js';
import {BoxelStreamer} from '../engine/boxel/boxel-streamer.js';
import {BoxelPlayer} from '../engine/boxel/boxel-player.js';
import {BoxelRenderer} from './boxel-renderer.js';

const CM = Math.round(PLANCK_METRES * 100);
/** Block edge in cubes the slider starts at: 8 cm (512 boxels). */
const DEFAULT_BRUSH = 8;
/** Dig and place reach from the eye in metres. */
const REACH = 8;
/** Preview tints: warm for dig, green-white for place. */
const DIG_TINT = [1.0, 0.5, 0.3];
const PLACE_TINT = [0.7, 1.0, 0.5];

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
 #actions{display:flex;flex-direction:column;align-items:flex-end;gap:6px;max-width:52%}
 #modes{display:flex;gap:5px;flex-wrap:wrap;justify-content:end}
 #brush{pointer-events:auto;display:flex;flex-direction:column;align-items:flex-end;gap:2px;width:150px;padding:7px 10px 8px;border:1px solid #ffffff40;background:#10262adc;backdrop-filter:blur(7px);border-radius:12px;font:600 12px system-ui;color:#f5fffe}
 #brush b{font:700 12px system-ui;letter-spacing:0;color:#c2fa95}
 #brush input{width:130px;height:22px;margin:0;accent-color:#c2fa95}
 #stick{width:110px;height:110px;position:relative;border-radius:50%;pointer-events:auto;background:#14272b57;touch-action:none}
 #stick i{position:absolute;top:34px;left:34px;width:40px;height:40px;border-radius:50%;background:#f4fff4a8;border:1px solid white;pointer-events:none}
 #movement{display:flex;gap:8px;align-items:end}#movement button{min-width:57px;min-height:53px}
 #target{position:absolute;left:50%;top:50%;width:4px;height:4px;margin:-2px 0 0 -2px;border-radius:50%;background:#ffffffa0;box-shadow:0 0 0 1px #0007;pointer-events:none}
 #hint{position:absolute;bottom:148px;left:50%;transform:translateX(-50%);padding:8px 13px;text-align:center;pointer-events:none;max-width:95%;width:max-content;font-size:12px}
 [hidden]{display:none!important}
 @media(max-width:390px){button{font-size:12px;padding:8px}.plate{font-size:10px;padding:8px}#actions{gap:4px}#brush{width:136px;padding:6px 8px 7px}#brush input{width:116px}}
 @media(max-height:450px){#hint{bottom:12px;max-width:45%}#stick{scale:.82;transform-origin:bottom left}}
 </style>
 <canvas></canvas><header> <div class="plate"><b>QUIVER <em>PIXEL</em></b><div id="pos"></div><div id="spec"></div><div id="stream"></div><div id="stats"></div></div>
 <div id="actions"><div id="modes"><button id="mode">Dig</button><button id="home">Home</button></div>
 <label id="brush"><b id="size">Block ${DEFAULT_BRUSH} cm (${DEFAULT_BRUSH ** 3})</b><input id="size-range" type="range" min="1" max="${BRUSH_MAX}" step="1" value="${DEFAULT_BRUSH}" aria-label="Block size"></label></div></header>
 <div id="target"></div><div id="hint"></div>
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
  const sizeRange = q('#size-range');
  const sizeEl = q('#size');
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
    message(digMode ? 'Dig: tap removes the highlighted cube' : 'Place: tap adds a cube on the highlighted face', 2000);
  });

  let brush = DEFAULT_BRUSH;
  const setBrush = value => {
    brush = Math.max(1, Math.min(BRUSH_MAX, Math.round(Number(value) || 1)));
    sizeRange.value = String(brush);
    sizeEl.textContent = `Block ${brush} cm (${brush ** 3})`;
  };
  setBrush(DEFAULT_BRUSH);
  sizeRange.addEventListener('input', () => setBrush(sizeRange.value));

  function updateFly() {
    flyBtn.classList.toggle('active', player.flying);
    flyBtn.textContent = player.flying ? 'Walk' : 'Fly';
    downBtn.hidden = !player.flying;
    upBtn.textContent = player.flying ? '↑' : 'Jump';
  }

  function goHome() {
    player.home();
    updateFly();
    message('Drag to look · Aim the outline · Tap to dig or place', 4200);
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

  // Ray through the crosshair (+ in the middle of the screen) to the first
  // solid boxel within REACH metres, or null.
  function aim() {
    const {f} = basis(player.yaw, player.pitch);
    return world.raycast({x: player.x, y: player.y, z: player.z}, f, REACH);
  }

  // Cube a tap will edit at the crosshair, or null when nothing is in reach.
  // The block edge is `brush` cubes. A dig is centred on the hit boxel; a
  // place sits against the hit face and is centred on the hit boxel in the
  // two face directions. The same cube is drawn as the preview.
  function targetBox(hit) {
    if (!hit) return null;
    const n = brush, half = Math.floor((n - 1) / 2);
    let x0, y0, z0;
    if (digMode) {
      x0 = hit.wx - half; y0 = hit.wy - half; z0 = hit.wz - half;
    } else if (hit.ny !== 0) {
      x0 = hit.wx - half; y0 = hit.ny > 0 ? hit.wy + 1 : hit.wy - n; z0 = hit.wz - half;
    } else if (hit.nx !== 0) {
      x0 = hit.nx > 0 ? hit.wx + 1 : hit.wx - n; y0 = hit.wy - half; z0 = hit.wz - half;
    } else {
      x0 = hit.wx - half; y0 = hit.wy - half; z0 = hit.nz > 0 ? hit.wz + 1 : hit.wz - n;
    }
    return {
      x: x0, y: y0, z: z0, n,
      color: digMode ? AIR : PLACE_COLOR,
      tint: digMode ? DIG_TINT : PLACE_TINT
    };
  }

  function editAt() {
    const box = targetBox(aim());
    if (!box) {
      message('Aim at a cube within ' + REACH + ' m', 1400);
      return false;
    }
    if (!world.setBlock(box.x, box.y, box.z, box.n, box.color)) {
      message(digMode ? 'Nothing to dig there' : 'Nothing placed there', 1000);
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
    onTap: () => editAt(),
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
  specEl.textContent = `${CM} cm atomic volumes · ${LOD_LEVELS} LOD · ${VIEW_METRES} m view`;

  let last = performance.now(), tick = 0, frames = 0, fps = 0;
  const compact = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n);
  function frame(now) {
    const dt = Math.min(.05, Math.max(0, (now - last) / 1000));
    last = now;
    player.advance(dt, controls.input());
    streamer.update(player.x, player.z);
    renderer.render({x: player.x, y: player.y, z: player.z, yaw: player.yaw, pitch: player.pitch,
      preview: targetBox(aim())});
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
