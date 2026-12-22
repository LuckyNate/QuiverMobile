/**
 * Controls — input bindings for the sandbox shell.
 *
 * Collects keyboard, pointer-drag, tap, joystick and button input into one
 * state object and produces the input snapshot `Player.step` reads. The
 * bindings and key map match the working sandbox (game/sandbox.js):
 *
 *   W/A/S/D        move forward, left, back, right
 *   Arrow keys     turn left/right, tilt up/down
 *   Space          jump on press (when walking); rise while flying
 *   E / Shift      rise / descend while flying
 *   Q              descend while flying
 *   F              toggle walk/fly on press
 *   drag           look; a press with less than 6 px drag is a tap
 *   joystick       analog moveX/moveZ
 *   Up/Down        jump and hold; hold down while flying
 *   Home/Fly/Grid/Volume buttons
 *
 * Controls only reports input through callbacks and `input()`. It never edits
 * the World. The shell connects callbacks to the Player, HUD, OverlayView and
 * Inspector.
 */

export class Controls {
  /**
   * @param {object} options
   * @param {object} options.canvas canvas element for drag look and tap
   * @param {object} options.stick joystick element
   * @param {object} [options.buttons] map of button elements (up, down, home, fly, grid, volume)
   * @param {object} [options.target] key/blur event target (normally window)
   * @param {Function} [options.onLook] (dx, dy) pointer drag delta
   * @param {Function} [options.onTap] (clientX, clientY) short tap
   * @param {Function} [options.onJump] jump press
   * @param {Function} [options.onFly] walk/fly toggle
   * @param {Function} [options.onHome] home button
   * @param {Function} [options.onGrid] grid button
   * @param {Function} [options.onVolume] volume button
   */
  constructor({
    canvas, stick, buttons = {}, target = globalThis.window ?? null,
    onLook = null, onTap = null, onJump = null, onFly = null,
    onHome = null, onGrid = null, onVolume = null
  } = {}) {
    if (!canvas || typeof canvas.addEventListener !== 'function')
      throw new TypeError('Controls needs a canvas');
    if (!stick || typeof stick.addEventListener !== 'function')
      throw new TypeError('Controls needs a joystick element');
    this.canvas = canvas;
    this.stick = stick;
    this.buttons = buttons;
    this.target = target;
    this.onLook = onLook;
    this.onTap = onTap;
    this.onJump = onJump;
    this.onFly = onFly;
    this.onHome = onHome;
    this.onGrid = onGrid;
    this.onVolume = onVolume;
    this.keys = new Set();
    this.moveX = 0;
    this.moveZ = 0;
    this.stickId = null;
    this.look = null;
    this.bindings = [];
    this.attach();
  }

  /** Register one listener and remember it for dispose(). */
  bind(target, type, handler) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler);
    this.bindings.push([target, type, handler]);
  }

  attach() {
    this.bind(this.canvas, 'pointerdown', e => this.onCanvasDown(e));
    this.bind(this.canvas, 'pointermove', e => this.onCanvasMove(e));
    this.bind(this.canvas, 'pointerup', e => this.onCanvasUp(e));
    this.bind(this.canvas, 'lostpointercapture', e => this.onCanvasLost(e));
    this.bind(this.target, 'keydown', e => this.onKeyDown(e));
    this.bind(this.target, 'keyup', e => this.onKeyUp(e));
    this.bind(this.target, 'blur', () => this.onBlur());
    this.bind(this.stick, 'pointerdown', e => this.onStickDown(e));
    this.bind(this.stick, 'pointermove', e => this.onStickMove(e));
    this.bind(this.stick, 'lostpointercapture', e => this.onStickLost(e));
    for (const id of ['up', 'down']) {
      const el = this.buttons[id];
      if (!el) continue;
      this.bind(el, 'pointerdown', e => {
        el.setPointerCapture?.(e.pointerId);
        this.keys.add(id);
        if (id === 'up') this.onJump?.();
      });
      this.bind(el, 'lostpointercapture', () => this.keys.delete(id));
    }
    if (this.buttons.home) this.bind(this.buttons.home, 'click', () => {
      this.clearFlightKeys();
      this.onHome?.();
    });
    if (this.buttons.fly) this.bind(this.buttons.fly, 'click', () => this.toggleFlight());
    if (this.buttons.grid) this.bind(this.buttons.grid, 'click', () => this.onGrid?.());
    if (this.buttons.volume) this.bind(this.buttons.volume, 'click', () => this.onVolume?.());
  }

  /** Remove every listener added by attach(). */
  dispose() {
    for (const [target, type, handler] of this.bindings)
      target.removeEventListener?.(type, handler);
    this.bindings = [];
  }

  /** Legacy pressed() helper: 1 when any listed key code is held, else 0. */
  pressed(...names) {
    return Number(names.some(name => this.keys.has(name)));
  }

  /** Snapshot for Player.step, using the working sandbox key map. */
  input() {
    return {
      moveX: this.moveX,
      moveZ: this.moveZ,
      strafe: this.pressed('KeyD') - this.pressed('KeyA'),
      advance: this.pressed('KeyS') - this.pressed('KeyW'),
      turn: this.pressed('ArrowLeft') - this.pressed('ArrowRight'),
      tilt: this.pressed('ArrowUp') - this.pressed('ArrowDown'),
      rise: this.pressed('up', 'Space', 'KeyE') - this.pressed('down', 'ShiftLeft', 'KeyQ')
    };
  }

  clearFlightKeys() {
    this.keys.delete('down');
    this.keys.delete('up');
  }

  toggleFlight() {
    this.clearFlightKeys();
    this.onFly?.();
  }

  onKeyDown(e) {
    this.keys.add(e.code);
    if (e.code === 'Space') {
      e.preventDefault?.();
      if (!e.repeat) this.onJump?.();
    }
    if (e.code === 'KeyF' && !e.repeat) this.toggleFlight();
  }

  onKeyUp(e) { this.keys.delete(e.code); }

  onBlur() {
    this.release();
    this.keys.clear();
    this.look = null;
  }

  onCanvasDown(e) {
    if (this.look) return;
    this.canvas.setPointerCapture?.(e.pointerId);
    this.look = {id: e.pointerId, x: e.clientX, y: e.clientY, drag: 0};
  }

  onCanvasMove(e) {
    if (e.pointerId !== this.look?.id) return;
    const dx = e.clientX - this.look.x, dy = e.clientY - this.look.y;
    this.look.drag += Math.abs(dx) + Math.abs(dy);
    this.look.x = e.clientX;
    this.look.y = e.clientY;
    this.onLook?.(dx, dy);
  }

  onCanvasUp(e) {
    if (e.pointerId === this.look?.id && this.look.drag < 6) this.onTap?.(e.clientX, e.clientY);
  }

  onCanvasLost(e) {
    if (e.pointerId === this.look?.id) this.look = null;
  }

  steer(e) {
    const rect = this.stick.getBoundingClientRect();
    const x = e.clientX - rect.left - rect.width / 2;
    const z = e.clientY - rect.top - rect.height / 2;
    const scale = Math.max(rect.width * .31, Math.hypot(x, z));
    this.moveX = x / scale;
    this.moveZ = z / scale;
    const knob = this.stick.firstElementChild;
    if (knob?.style) knob.style.transform = 'translate(' + this.moveX * 34 + 'px,' + this.moveZ * 34 + 'px)';
  }

  onStickDown(e) {
    if (this.stickId !== null) return;
    this.stickId = e.pointerId;
    this.stick.setPointerCapture?.(this.stickId);
    this.steer(e);
  }

  onStickMove(e) {
    if (e.pointerId === this.stickId) this.steer(e);
  }

  release() {
    this.stickId = null;
    this.moveX = this.moveZ = 0;
    const knob = this.stick.firstElementChild;
    if (knob?.style) knob.style.transform = '';
  }

  onStickLost(e) {
    if (e.pointerId === this.stickId) this.release();
  }
}
