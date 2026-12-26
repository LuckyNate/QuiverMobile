/**
 * VolumetricViewer — live app shell for the v0.2.0 volumetric engine path.
 *
 * It owns one EngineRuntime plus the existing HUD layout, controls, display
 * presets and 2:1 orientation-aware presentation. Each frame consumes input,
 * advances the runtime (player, exact streamer, LOD cache, weather, day/night),
 * renders the coherent scene into the sampling buffer and scales
 * that buffer onto the screen-resolution canvas.
 */
import {EngineRuntime} from '../engine/volumetric/engine-runtime.js';
import {Controls} from '../engine/play/controls.js';
import {RENDERING, DISPLAY_ASPECT, PLAYER} from '../engine/volumetric/constants.js';

const MARKUP = `<style>
 *{box-sizing:border-box}body{touch-action:none;user-select:none;overscroll-behavior:none}
 #app{font:13px system-ui;color:#f5fffe;position:fixed;inset:0}
 #stage{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;overflow:hidden;background:#090c14}
 canvas{display:block;width:min(100vw,200vh);height:auto;aspect-ratio:2/1;image-rendering:pixelated}
 @media(orientation:portrait){canvas{width:auto;height:min(100vh,200vw);aspect-ratio:1/2}}
 header,footer{position:absolute;left:12px;right:12px;display:flex;justify-content:space-between;align-items:flex-start;pointer-events:none}
 header{top:max(12px,env(safe-area-inset-top))}footer{bottom:max(18px,env(safe-area-inset-bottom));align-items:end}
 button,.plate,#stick,#hint{border:1px solid #ffffff40;background:#10262adc;backdrop-filter:blur(7px);color:inherit;border-radius:12px}
 button{pointer-events:auto;cursor:pointer;font:600 13px system-ui;padding:10px 13px;min-height:40px;-webkit-tap-highlight-color:transparent}
 button.active,button:active{background:#c2fa95;color:#143124}
 .plate{padding:10px 13px;font:11px/1.65 monospace;font-variant-numeric:tabular-nums}
 b{font:800 14px system-ui;letter-spacing:2px}em{color:#c2fa95;font-style:normal}
 #actions{display:flex;flex-direction:column;align-items:flex-end;gap:6px;max-width:52%}
 #modes{display:flex;gap:5px;flex-wrap:wrap;justify-content:end}
 #stick{width:110px;height:110px;position:relative;border-radius:50%;pointer-events:auto;background:#14272b57;touch-action:none}
 #stick i{position:absolute;top:34px;left:34px;width:40px;height:40px;border-radius:50%;background:#f4fff4a8;border:1px solid white;pointer-events:none}
 #movement{display:flex;gap:8px;align-items:end}#movement button{min-width:57px;min-height:53px}
 #hint{position:absolute;bottom:148px;left:50%;transform:translateX(-50%);padding:8px 13px;text-align:center;pointer-events:none;max-width:95%;width:max-content;font-size:12px}
 [hidden]{display:none!important}
 @media(max-width:390px){button{font-size:12px;padding:8px}.plate{font-size:10px;padding:8px}#actions{gap:4px}}
 @media(max-height:450px){#hint{bottom:12px;max-width:45%}#stick{scale:.82;transform-origin:bottom left}}
 </style>
 <div id="stage"><canvas></canvas></div><header> <div class="plate"><b>QUIVER <em>VOXEL</em></b><div id="pos"></div><div id="spec"></div><div id="stream"></div><div id="stats"></div></div>
 <div id="actions"><div id="modes"><button id="screen"></button><button id="sample"></button><button id="home">Home</button></div></div></header>
 <div id="hint"></div>
 <footer><div id="stick" aria-label="Movement joystick"><i></i></div><div id="movement">
 <button id="fly">Fly</button><button id="down" hidden>↓</button><button id="up">Jump</button>
 </div></footer>`;

const FRAME_MAX_DT = 0.1;
const compact = n => n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' :
  n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n);

export class VolumetricViewer {
  /** @param {HTMLElement} app container element that receives the markup */
  constructor(app) {
    if (!app || typeof app.querySelector !== 'function')
      throw new TypeError('Volumetric viewer needs an app container');
    this.app = app;
    this.running = false;
    this.until = 0;
    this.last = 0;
    this.tick = 0;
    this.frames = 0;
    this.fps = 0;
    this.jumpQueued = false;
    this.screenIndex = RENDERING.SOFTWARE_SCREEN_SIZE_DEFAULT;
    this.sampleIndex = RENDERING.SOFTWARE_SAMPLING_SIZE_DEFAULT;
    this.frame = this.frame.bind(this);
  }

  /** Mount the HUD, build the runtime and start the animation loop. */
  start() {
    this.mount();
    this.runtime = new EngineRuntime({phase: null, companion: false});
    this.sampleCanvas = document.createElement('canvas');
    this.sampleCtx = this.sampleCanvas.getContext('2d', {alpha: false});
    this.ctx = this.canvas.getContext('2d', {alpha: false});
    this.controls = new Controls({
      canvas: this.canvas,
      stick: this.stick,
      buttons: {up: this.upBtn, down: this.downBtn, fly: this.flyBtn, home: this.homeBtn},
      target: window,
      onLook: (dx, dy) => this.runtime.look(dx, dy),
      onJump: () => { this.jumpQueued = true; },
      onFly: () => {
        this.runtime.setFly(!this.runtime.player.flying);
        this.updateFly();
      },
      onHome: () => this.goHome()
    });
    this.screenBtn.onclick = () => {
      this.screenIndex = (this.screenIndex + 1) % RENDERING.SOFTWARE_SCREEN_SIZES.length;
      this.updateDisplay();
    };
    this.sampleBtn.onclick = () => {
      this.sampleIndex = (this.sampleIndex + 1) % RENDERING.SOFTWARE_SAMPLING_SIZES.length;
      this.updateDisplay();
    };
    this.onResize = () => this.updateDisplay();
    window.addEventListener('resize', this.onResize);
    this.goHome();
    this.updateDisplay();
    this.last = performance.now();
    this.tick = this.last;
    this.running = true;
    requestAnimationFrame(this.frame);
    return this;
  }

  /** Write the HUD markup and look up its elements. */
  mount() {
    this.app.innerHTML = MARKUP;
    const q = selector => {
      const el = this.app.querySelector(selector);
      if (!el) throw new Error(`Volumetric HUD markup is missing ${selector}`);
      return el;
    };
    this.canvas = q('canvas');
    this.stick = q('#stick');
    this.posEl = q('#pos');
    this.specEl = q('#spec');
    this.streamEl = q('#stream');
    this.statsEl = q('#stats');
    this.hintEl = q('#hint');
    this.homeBtn = q('#home');
    this.screenBtn = q('#screen');
    this.sampleBtn = q('#sample');
    this.flyBtn = q('#fly');
    this.downBtn = q('#down');
    this.upBtn = q('#up');
  }

  /** Compute the orientation-aware screen and sampling buffers. */
  viewport() {
    const wide = window.innerWidth >= window.innerHeight;
    const sampleLong = RENDERING.SOFTWARE_SAMPLING_SIZES[this.sampleIndex];
    const screenLong = RENDERING.SOFTWARE_SCREEN_SIZES[this.screenIndex];
    const sw = wide ? sampleLong : sampleLong / 2;
    const sh = wide ? sampleLong / 2 : sampleLong;
    const cw = wide ? screenLong : screenLong / 2;
    const ch = wide ? screenLong / 2 : screenLong;
    return {wide, sw, sh, cw, ch, aspect: sw / sh};
  }

  /** Apply direct display presets and label the Screen and Sample buttons. */
  updateDisplay() {
    const v = this.viewport();
    this.view = v;
    if (this.canvas.width !== v.cw || this.canvas.height !== v.ch) {
      this.canvas.width = v.cw;
      this.canvas.height = v.ch;
    }
    if (this.sampleCanvas.width !== v.sw || this.sampleCanvas.height !== v.sh) {
      this.sampleCanvas.width = v.sw;
      this.sampleCanvas.height = v.sh;
    }
    this.runtime.setViewport({aspect: v.aspect, samplingHeight: Math.min(v.sw, v.sh)});
    const ratio = v.aspect >= 1 ? `${DISPLAY_ASPECT}:1` : `1:${DISPLAY_ASPECT}`;
    this.specEl.textContent = `${Math.round(100 * 0.01)} cm atomic volumes · ${RENDERING.VIEW_METRES} m view · ${ratio}`;
    this.screenBtn.textContent = `Screen ${v.cw}×${v.ch}`;
    this.sampleBtn.textContent = `Sample ${v.sw}×${v.sh}`;
    this.screenBtn.setAttribute('aria-label', `Screen resolution ${v.cw}×${v.ch}; tap to change`);
    this.sampleBtn.setAttribute('aria-label', `Sampling resolution ${v.sw}×${v.sh}; tap to change`);
  }

  /** Show a short hint line for `ms` milliseconds. */
  message(text, ms = RENDERING.MESSAGE_MS) {
    this.hintEl.textContent = text;
    this.hintEl.hidden = false;
    this.until = performance.now() + ms;
  }

  /** Sync the Fly / Walk / Jump / Down button labels with the player mode. */
  updateFly() {
    const flying = this.runtime.player.flying;
    this.flyBtn.classList.toggle('active', flying);
    this.flyBtn.textContent = flying ? 'Walk' : 'Fly';
    this.downBtn.hidden = !flying;
    this.upBtn.textContent = flying ? '↑' : 'Jump';
  }

  /** Return the player to the home rise and show the controls hint. */
  goHome() {
    this.runtime.goHome();
    this.updateFly();
    this.message('Drag to look · Walk with W A S D or the stick · Fly to explore the hills', RENDERING.HINT_MS);
  }

  /** Map the shared Controls snapshot to the volumetric Player input. */
  playerInput(dt) {
    const raw = this.controls.input();
    const input = {
      moveX: raw.strafe + raw.moveX,
      moveZ: -raw.advance - raw.moveZ,
      lookYaw: raw.turn * PLAYER.PLAYER_TURN_SPEED * dt,
      lookPitch: raw.tilt * PLAYER.PLAYER_TILT_SPEED * dt,
      jump: this.jumpQueued,
      up: raw.rise > 0,
      down: raw.rise < 0
    };
    this.jumpQueued = false;
    return input;
  }

  /** Advance simulation by dt and render the coherent scene. */
  advance(dt) {
    return this.runtime.update(dt, this.playerInput(dt));
  }

  renderFrame() {
    const v = this.view;
    const output = this.runtime.render({width: v.sw, height: v.sh});
    this.sampleCtx.putImageData(new ImageData(output.pixels, v.sw, v.sh), 0, 0);
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.drawImage(this.sampleCanvas, 0, 0, v.cw, v.ch);
    return output;
  }

  /** One recursive frame: advance, draw, refresh the HUD, request the next. */
  frame(now) {
    const dt = Math.min(FRAME_MAX_DT, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.advance(dt);
    this.renderFrame();
    this.updateHud(now);
    if (this.running) requestAnimationFrame(this.frame);
  }

  /** Update the hint timer and the 2.5 Hz stats plate. */
  updateHud(now) {
    this.frames++;
    if (now > this.until) this.hintEl.hidden = true;
    if (now - this.tick <= RENDERING.HUD_UPDATE_MS) return;
    this.fps = this.frames > 1 ? Math.round(1000 * this.frames / (now - this.tick)) : 0;
    this.frames = 0;
    this.tick = now;
    const hud = this.runtime.hudState();
    const player = hud.player;
    const v = this.view;
    this.posEl.textContent = 'XYZ ' + [player.position.x, player.position.y, player.position.z]
      .map(value => value.toFixed(2)).join(' ') +
      ' · ' + (player.flying ? 'fly' : player.onGround ? 'ground' : 'air') +
      (player.inWater ? ' · water' : '');
    this.streamEl.textContent = `${hud.exactRegions} regions · ${compact(hud.mixels)} mixels · ` +
      `${compact(hud.lodChunks)} chunks` +
      (hud.lodPending > 0 ? ` (${compact(hud.lodPending)} loading)` : '') +
      ` · ${hud.scene ? hud.scene.leaves : 0} leaves`;
    const stage = hud.stage || {};
    const updateMs = stage.update ? stage.update.avgMs.toFixed(1) : '0.0';
    const renderMs = stage.render ? stage.render.avgMs.toFixed(1) : '0.0';
    this.statsEl.textContent = `${this.fps} fps · ${v.sw}×${v.sh} sample → ${v.cw}×${v.ch} · ` +
      `upd ${updateMs} ms · draw ${renderMs} ms · ${hud.scene ? hud.scene.nodeCount : 0} nodes`;
  }

  dispose() {
    this.running = false;
    if (this.onResize) window.removeEventListener('resize', this.onResize);
    this.controls?.dispose();
    this.runtime?.dispose();
    this.app.innerHTML = '';
  }
}

/** Create the volumetric viewer on `app`, start it and return the instance. */
export function startVolumetricViewer(app) {
  return new VolumetricViewer(app).start();
}
