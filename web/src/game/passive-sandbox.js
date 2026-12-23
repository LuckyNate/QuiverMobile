/**
 * Passive live sandbox — the shipped shell on the new core path.
 *
 * Wires the new classes into the live page: one shared World, fixed terrain
 * streaming, the 1-Planck column water volume with columnar waves and
 * wet-Planck publication, the new view classes and the new Player, Controls
 * and Hud. Terrain chunks are built on the GPU (WebGL2 fragment shaders)
 * when the platform has a WebGL2 offscreen canvas, with the CPU builder as
 * the fallback.
 * There is no SPH worker, particle state or GPU water pass in this path.
 *
 * The legacy sandbox (game/sandbox.js plus engine/space/ and
 * engine/render/sandbox-view.js) stays in place for parity comparison until
 * it is retired.
 */
import {Hud} from '../engine/play/hud.js';
import {Controls} from '../engine/play/controls.js';
import {SceneRig} from '../engine/view/scene-rig.js';
import {TerrainView} from '../engine/view/terrain-view.js';
import {WaterView} from '../engine/view/water-view.js';
import {OverlayView} from '../engine/view/overlay-view.js';
import {Inspector} from '../engine/view/inspector.js';
import {EYE} from '../engine/play/player.js';
import {LiveSession} from './live-session.js';

export function startPassiveSandbox(app) {
  const hud = new Hud(app);
  const rig = new SceneRig({canvas: hud.canvas});
  const session = new LiveSession({gpu: true});
  const player = session.player;
  const overlay = new OverlayView({scene: rig.scene, field: session.field});
  const terrain = new TerrainView({scene: rig.scene, world: session.world, overlay});
  const water = new WaterView({terrain, water: session.volume});
  overlay.waterMaterial = water.material;
  const inspector = new Inspector({
    world: session.world, camera: rig.camera, water: session.volume
  });

  const message = (text, ms = 2200) => hud.message(text, ms, performance.now());

  // Apply streamer changes to the views: a finished chunk is drawn solid at
  // once and a retired chunk is removed at once. Then rebuild dirty water
  // surfaces and far ocean caps before clearing the shared dirty set.
  function sync(changes) {
    if (changes.length) terrain.apply(changes);
    water.refresh(session.volume.dirty);
    overlay.stream(player, {
      water: session.farWater, loaded: terrain.batches, dirty: session.volume.dirty
    });
    session.volume.dirty.clear();
  }

  function goHome() {
    session.home();
    sync(session.takeChanges());
    hud.setFlight(false);
    message('Move forward to cross X and Z · Drag to look · Tap to inspect', 6000);
  }

  const controls = new Controls({
    canvas: hud.canvas,
    stick: hud.stick,
    buttons: hud.buttons,
    target: window,
    onLook: (dx, dy) => player.look(dx, dy),
    onTap: (clientX, clientY) => {
      const ndcX = clientX / innerWidth * 2 - 1;
      const ndcY = 1 - clientY / innerHeight * 2;
      message(inspector.inspect(ndcX, ndcY, player), 4400);
    },
    onJump: () => player.jump(),
    onFly: () => {
      player.flight(!player.flying);
      hud.setFlight(player.flying);
    },
    onHome: goHome,
    onGrid: () => {
      overlay.grid.value = 1 - overlay.grid.value;
      hud.setMode('grid', !!overlay.grid.value, performance.now());
    },
    onVolume: () => {
      overlay.volume.value = 1 - overlay.volume.value;
      hud.setMode('volume', !!overlay.volume.value, performance.now());
    }
  });

  goHome();
  rig.resize();
  window.onresize = () => rig.resize();

  // Fixed 30 fps update step: every update advances the world by exactly 1/30 s
  // and renders once, so simulation, streaming and water always get the same
  // time budget. If the display runs faster, frames wait; if a frame is late,
  // extra backlog is dropped so the rate stays at 30 fps.
  const STEP = 1 / 30;
  let last = performance.now(), acc = 0, tick = 0, frames = 0;
  function frame(now) {
    // The first rAF timestamp can predate the boot `performance.now()`.
    acc += Math.min(.25, Math.max(0, (now - last) / 1000));
    last = now;
    if (acc >= STEP) {
      // Stick to 30 fps: at most one step of backlog survives a late frame.
      acc = Math.min(acc - STEP, STEP);
      const seam = player.advance(STEP, controls.input());
      if (seam.length) message('Wrapped ' + seam.join(' + '), 1300);
      session.update(player.x, player.z);
      session.stepWater(STEP, player.waterBody);
      sync(session.takeChanges());
      rig.pose(player, player.yaw, player.pitch);
      terrain.pose(player, rig.camera);
      water.tick(now);
      terrain.tick(now);
      rig.render();
      frames++;
      hud.expire(now);
      if (now - tick > 250) {
        hud.update({
          x: player.x, y: player.y - EYE, z: player.z,
          count: terrain.count,
          fps: frames > 1 ? Math.round(1000 * frames / (now - tick)) : 30
        });
        tick = now;
        frames = 0;
      }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  return {hud, rig, session, overlay, terrain, water, inspector, controls};
}
