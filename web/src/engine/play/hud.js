/**
 * Hud — DOM markup, hint line, stats plate and button state for the new shell.
 *
 * The markup and CSS are the working sandbox HUD (game/sandbox.js). The world
 * title shows the fixed core world size (`SIDE`³ octree roots), and chunk
 * numbers use the streamed terrain chunk edge (`CHUNK` = 100 PL = 10 m).
 * Position, MIXEL count and fps strings keep the working format.
 *
 * The HUD owns no world state. It renders values the shell gives it and
 * toggles button classes; it never edits occupancy.
 */
import {SIDE, PERIOD, LIMIT, CHUNK, PER_METER} from '../core/planck.js';

const CEILING = LIMIT / PER_METER;
const CHUNK_M = CHUNK / PER_METER;

const MARKUP = `<style>
 *{box-sizing:border-box}body{touch-action:none;user-select:none;overscroll-behavior:none}
 #app{font:13px system-ui;color:#f5fffe;position:fixed;inset:0}
 canvas{display:block}header,footer{position:absolute;left:12px;right:12px;display:flex;justify-content:space-between;align-items:flex-start;pointer-events:none}
 header{top:max(12px,env(safe-area-inset-top))}footer{bottom:max(18px,env(safe-area-inset-bottom));align-items:end}
 button,.plate,#stick,#hint{border:1px solid #ffffff40;background:#10262adc;backdrop-filter:blur(7px);color:inherit;border-radius:12px}
 button{pointer-events:auto;cursor:pointer;font:600 13px system-ui;padding:10px 13px;min-height:40px}
 button.active,button:active{background:#c2fa95;color:#143124}
 .plate{padding:10px 13px;font:11px/1.65 monospace;font-variant-numeric:tabular-nums}
 b{font:800 14px system-ui;letter-spacing:2px}em{color:#c2fa95;font-style:normal}
 #actions{display:flex;gap:5px;max-width:47%;flex-wrap:wrap;justify-content:end}
 #stick{width:110px;height:110px;position:relative;border-radius:50%;pointer-events:auto;background:#14272b57;touch-action:none}
 #stick i{position:absolute;top:34px;left:34px;width:40px;height:40px;border-radius:50%;background:#f4fff4a8;border:1px solid white;pointer-events:none}
 #movement{display:flex;gap:8px;align-items:end}#movement button{min-width:57px;min-height:53px}
 #target{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);font:20px monospace;text-shadow:0 1px 3px black;pointer-events:none}
 #hint{position:absolute;bottom:148px;left:50%;transform:translateX(-50%);padding:8px 13px;text-align:center;pointer-events:none;max-width:95%;width:max-content;font-size:12px}
 [hidden]{display:none!important}
 @media(max-width:390px){button{font-size:12px;padding:8px}.plate{font-size:10px;padding:8px}#actions{gap:4px}}
 @media(max-height:450px){#hint{bottom:12px;max-width:45%}#stick{scale:.82;transform-origin:bottom left}}
 </style>
 <canvas></canvas><header><div class="plate"><b>QUIVER <em>${SIDE}³</em></b><div id="pos"></div><div id="chunks"></div><div id="stats"></div></div>
 <div id="actions"><button id="grid">Grid</button><button id="volume">Volume</button><button id="home">Home</button></div></header>
 <div id="target">+</div><div id="hint"></div>
 <footer><div id="stick" aria-label="Movement joystick"><i></i></div><div id="movement">
 <button id="fly">Fly</button><button id="down" hidden>↓</button><button id="up">Jump</button>
 </div></footer>`;

export class Hud {
  /** @param {object} app container element that receives the markup */
  constructor(app) {
    if (!app || typeof app.querySelector !== 'function')
      throw new TypeError('Hud needs an app container');
    this.app = app;
    app.innerHTML = MARKUP;
    const q = selector => {
      const el = app.querySelector(selector);
      if (!el) throw new Error(`HUD markup is missing ${selector}`);
      return el;
    };
    this.canvas = q('canvas');
    this.stick = q('#stick');
    this.pos = q('#pos');
    this.chunks = q('#chunks');
    this.stats = q('#stats');
    this.hint = q('#hint');
    this.grid = q('#grid');
    this.volume = q('#volume');
    this.home = q('#home');
    this.fly = q('#fly');
    this.down = q('#down');
    this.up = q('#up');
    this.buttons = {
      grid: this.grid, volume: this.volume, home: this.home,
      fly: this.fly, down: this.down, up: this.up
    };
    this.until = 0;
  }

  /** Show a hint line for `ms` milliseconds from `now`. */
  message(text, ms = 2200, now = performance.now()) {
    this.hint.textContent = text;
    this.hint.hidden = false;
    this.until = now + ms;
  }

  /** Hide the hint line once its time has run out. */
  expire(now = performance.now()) {
    if (now > this.until) this.hint.hidden = true;
  }

  /**
   * Update the stats plate. `x, y, z` are metres with `y` at the feet (the
   * working sandbox prints `p.y - eye`); `fps` is already rounded.
   */
  update({x, y, z, count, fps}) {
    this.pos.textContent = 'XYZ ' + [x, y, z].map(v => v.toFixed(1)).join(' ');
    this.chunks.textContent = 'Chunk ' +
      [x, y + CEILING, z].map(v => Math.floor(v / CHUNK_M)).join(' · ');
    this.stats.textContent = Number(count).toLocaleString() + ' MIXELs · ' + fps + ' fps';
  }

  /** Mirror the walk/fly state on the Fly, Down and Jump buttons. */
  setFlight(on) {
    this.fly.classList.toggle('active', on);
    this.fly.textContent = on ? 'Walk' : 'Fly';
    this.down.hidden = !on;
    this.up.textContent = on ? '↑' : 'Jump';
  }

  /** Mirror a display mode button and show its hint when switched on. */
  setMode(mode, on, now = performance.now()) {
    if (mode !== 'grid' && mode !== 'volume')
      throw new RangeError(`Unknown HUD mode: ${mode}`);
    const button = mode === 'grid' ? this.grid : this.volume;
    button.classList.toggle('active', !!on);
    if (!on) return;
    this.message(
      mode === 'grid'
        ? `${CHUNK_M} m chunks · Orange marks the wrap`
        : 'MIXEL volume · Small blue to large orange',
      2200, now
    );
  }
}
