/**
 * BoxelSandbox — the shipped app shell for the cubic-pixel world (OOP).
 *
 * The world generator and streamer are a one-way data pipeline (stage 1
 * curve -> stage 2 field -> stage 3 tile -> stage 4 streamer). This class is
 * the top consumer: it owns the player, renderer, controls and the current
 * streamer state record, and it wires them together once per frame:
 *
 *   1. `BoxelPlayer.advance` moves the player on the CPU mirror (`BoxelWorld`).
 *   2. `stepStreamer` takes the streamer record and the player position and
 *      returns the next record plus events; the record goes to the world.
 *   3. `BoxelRenderer.render` draws the view from the field record directly,
 *      plus the frozen water render snapshot from `BoxelWater`.
 *   4. The HUD shows position, streamed tiles, boxels, cache size and fps.
 *
 * docs/WATER.md adds the water simulation (W1-W4 of `BoxelWater.step`: sparse
 * pressure projection, momentum and free-surface integer transport, exact
 * integer count, waves, drops and splash). The app starts with no resting
 * water body. The sea is boxel water too: `BoxelWater.rebuildSea` keeps
 * anchored coarse sea boxes around the camera, and the renderer draws them
 * from the same water snapshot as the dynamic boxes. When the player is in
 * the sea zone, `BoxelWater.updateOcean` carves a small dynamic ocean patch
 * out of the sea box under the player, and `step(dt, {player})` feeds the
 * player body velocity to the wake (crests, droplets and splash drops).
 *
 * A Planck is the atomic volumetric spatial unit: one `PLANCK_METRES` cube. The world is
 * a boxel height field (stage 2) populated on demand on the GPU from a seeded
 * curve: whatever lies below the curve is solid. Each solid boxel fills one
 * Planck and has a `color` property (sRGB hex). The terrain is a landscape of
 * rolling hills, ridges and peaks around sea level 0 m: land rises to about
 * +100 m far inland and the sea floor drops to about -100 m far from shore,
 * a patchwork of biome cells of about 1 km² each (grass in three tones with
 * small tone patches, gravel, mud, moss, sand, snow or rock), and a swamp
 * basin about sea level of almost black brown swamp mud and dark green swamp
 * moss about half under shallow water, with soil and stone below. Particle
 * weather follows the terrain: rain in the swamp basin, snow on snow biome
 * ground. The sea fills every
 * column below sea level down to the terrain as anchored boxel-water boxes
 * around the camera, with the dynamic ocean patch under a player in the sea
 * (W1-W4 of docs/WATER.md). The app has no dig or place controls.
 */
import {Controls} from '../engine/play/controls.js';
import {
  PLANCK_METRES, LOD_LEVELS, VIEW_METRES, DISPLAY_ASPECT, FRAME_MAX_DT,
  HUD_UPDATE_MS, MESSAGE_MS, HINT_MS, MOVE_GUARD_METRES, MOVE_GUARD_SPEED
} from '../engine/boxel/boxel-spec.js';
import {BoxelWorld} from '../engine/boxel/boxel-world.js';
import {BoxelWater} from '../engine/boxel/boxel-water.js';
import {BoxelSand} from '../engine/boxel/boxel-sand.js';
import {createStreamer, stepStreamer} from '../engine/boxel/boxel-streamer.js';
import {BoxelPlayer} from '../engine/boxel/boxel-player.js';
import {BoxelRenderer} from './boxel-renderer.js';
import {BoxelDayNight} from '../engine/boxel/boxel-day-night.js';
import {BoxelWeather} from '../engine/boxel/boxel-weather.js';


const MARKUP = `<style>
 *{box-sizing:border-box}body{touch-action:none;user-select:none;overscroll-behavior:none}
 #app{font:13px system-ui;color:#f5fffe;position:fixed;inset:0}
 #stage{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;overflow:hidden;background:#090c14}
 canvas{display:block;width:min(100vw,200vh);height:auto;aspect-ratio:2/1}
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
 <div id="stage"><canvas></canvas></div><header> <div class="plate"><b>QUIVER <em>PIXEL</em></b><div id="pos"></div><div id="spec"></div><div id="stream"></div><div id="stats"></div></div>
 <div id="actions"><div id="modes"><button id="screen"></button><button id="sample"></button><button id="home">Home</button></div></div></header>
 <div id="hint"></div>
 <footer><div id="stick" aria-label="Movement joystick"><i></i></div><div id="movement">
 <button id="fly">Fly</button><button id="down" hidden>↓</button><button id="up">Jump</button>
 </div></footer>`;

const compact = n => n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n);

export class BoxelSandbox {
  /** @param {HTMLElement} app container element that receives the markup */
  constructor(app) {
    if (!app || typeof app.querySelector !== 'function')
      throw new TypeError('Boxel sandbox needs an app container');
    this.app = app;
    this.until = 0;
    this.last = 0;
    this.tick = 0;
    this.frames = 0;
    this.fps = 0;
    this.running = false;
    this.frame = this.frame.bind(this);
  }

  /** Mount the HUD, build the world and start the animation loop. */
  start() {
    this.mount();
    this.world = new BoxelWorld();
    this.streamer = createStreamer(this.world.field);
    this.world.setStreamer(this.streamer);
    this.water = new BoxelWater({world: this.world});
    this.sand = new BoxelSand({world: this.world});
    this.dayNight = new BoxelDayNight();
    this.weather = new BoxelWeather({field: this.world.field});
    try {
      this.renderer = new BoxelRenderer({canvas: this.canvas, world: this.world});
    } catch (err) {
      this.message('Cannot start the boxel renderer: ' + err.message + '\nWebGL2 is required.', 1e9);
      this.hintEl.style.whiteSpace = 'pre-wrap';
      throw err;
    }
    this.player = new BoxelPlayer({world: this.world});
    this.controls = new Controls({
      canvas: this.canvas,
      stick: this.stick,
      buttons: {up: this.upBtn, down: this.downBtn, fly: this.flyBtn, home: this.homeBtn},
      target: window,
      onLook: (dx, dy) => this.player.look(dx, dy),
      onJump: () => this.player.jump(),
      onFly: () => {
        this.player.flight(!this.player.flying);
        this.updateFly();
      },
      onHome: () => this.goHome()
    });
    this.goHome();
    this.updateDisplay();
    this.screenBtn.onclick = () => { this.renderer.cycleScreen(); this.updateDisplay(); };
    this.sampleBtn.onclick = () => { this.renderer.cycleSampling(); this.updateDisplay(); };
    window.addEventListener('resize', () => this.updateDisplay());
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
      if (!el) throw new Error(`Boxel HUD markup is missing ${selector}`);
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

  /** Apply the direct display settings and label the Screen and Sample buttons. */
  updateDisplay() {
    this.renderer.resize();
    const ratio = this.renderer.portrait ? `1:${DISPLAY_ASPECT}` : `${DISPLAY_ASPECT}:1`;
    this.specEl.textContent = `${Math.round(this.world.planck * 100)} cm atomic volumes · ${LOD_LEVELS} LOD · ${VIEW_METRES} m view · ${ratio}`;
    this.screenBtn.textContent = `Screen ${this.renderer.screenLabel}`;
    this.sampleBtn.textContent = `Sample ${this.renderer.sampleLabel}`;
    this.screenBtn.setAttribute('aria-label', `Screen resolution ${this.renderer.screenLabel}; tap to change`);
    this.sampleBtn.setAttribute('aria-label', `Sampling resolution ${this.renderer.sampleLabel}; tap to change`);
  }

  /** Show a short hint line for `ms` milliseconds. */
  message(text, ms = MESSAGE_MS) {
    this.hintEl.textContent = text;
    this.hintEl.hidden = false;
    this.until = performance.now() + ms;
  }

  /** Sync the Fly / Walk / Jump / Down button labels with the player mode. */
  updateFly() {
    const flying = this.player.flying;
    this.flyBtn.classList.toggle('active', flying);
    this.flyBtn.textContent = flying ? 'Walk' : 'Fly';
    this.downBtn.hidden = !flying;
    this.upBtn.textContent = flying ? '↑' : 'Jump';
  }

  /** Return the player to the home rise and show the controls hint. */
  goHome() {
    this.player.home();
    this.updateFly();
    this.message('Drag to look · Walk with W A S D or the stick · Fly to explore the hills', HINT_MS);
  }

  /**
   * Advance the simulation by `dt` seconds: move the player, step the
   * streamer around the new position and step the water baseline. Returns the
   * streamer events.
   */
  advance(dt) {
    const px = this.player.x, py = this.player.feet, pz = this.player.z;
    this.player.advance(dt, this.controls.input());
    const {streamer, events} = stepStreamer(this.streamer, this.player.x, this.player.z);
    this.streamer = streamer;
    if (events.changed) this.world.setStreamer(streamer);
    // Body velocity for the ocean wake: a teleport (home) gives zero velocity.
    let vx = 0, vz = 0;
    if (dt > 0) {
      const dx = this.player.x - px, dy = this.player.feet - py, dz = this.player.z - pz;
      if (Math.hypot(dx, dy, dz) <= MOVE_GUARD_METRES + MOVE_GUARD_SPEED * dt) { vx = dx / dt; vz = dz / dt; }
    }
    this.water.step(dt, {player: {
      x: this.player.x, y: this.player.feet, z: this.player.z,
      vx, vy: this.player.vy, vz
    }});
    this.sand.step(dt);
    return events;
  }

  /** One recursive frame: advance, draw, refresh the HUD, then ask for the next frame. */
  frame(now) {
    const dt = Math.min(FRAME_MAX_DT, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.advance(dt);
    const pose = {
      x: this.player.x, y: this.player.y, z: this.player.z,
      yaw: this.player.yaw, pitch: this.player.pitch
    };
    this.water.rebuildSea(pose);
    this.water.updateOcean(pose);
    const weather = this.weather.update(dt, pose.x, pose.z);
    this.renderer.render(pose, this.water.renderSnapshot(pose), this.dayNight.sky(), weather);
    this.updateHud(now);
    if (this.running) requestAnimationFrame(this.frame);
  }

  /** Update the hint timer and the 2.5 Hz stats plate. */
  updateHud(now) {
    this.frames++;
    if (now > this.until) this.hintEl.hidden = true;
    if (now - this.tick <= HUD_UPDATE_MS) return;
    this.fps = this.frames > 1 ? Math.round(1000 * this.frames / (now - this.tick)) : 0;
    this.frames = 0;
    this.tick = now;
    const player = this.player, streamer = this.streamer;
    this.posEl.textContent = 'XYZ ' + [player.x, player.feet, player.z].map(v => v.toFixed(2)).join(' ');
    this.streamEl.textContent = streamer.tiles.size + '/' + (streamer.window * streamer.window) + ' tiles · ' +
      compact(streamer.boxelCount) + ' boxels · ' + streamer.cache.size + ' cached';
    this.statsEl.textContent = this.fps + ' fps';
  }
}

/** Create the sandbox on `app`, start it and return the running instance. */
export function startBoxelSandbox(app) {
  return new BoxelSandbox(app).start();
}
