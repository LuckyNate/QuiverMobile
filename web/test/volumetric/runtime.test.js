import test from 'node:test';
import assert from 'node:assert/strict';

import {EngineRuntime} from '../../src/engine/volumetric/engine-runtime.js';
import {RENDERING} from '../../src/engine/volumetric/constants.js';

test('EngineRuntime fills the LOD view, streams exact regions, renders and walks', () => {
  const runtime = new EngineRuntime({phase: 0.35});
  try {
    assert.ok(runtime.companion, 'companion spawned at home');
    assert.ok(runtime.exact.active.size > 0, 'exact window loaded on construction');
    const first = runtime.update(1 / 60, {});
    assert.ok(first.player.onGround || first.player.position.y > 0);
    assert.ok(runtime.scene, 'scene built after the first update');

    let steps = 0;
    while (runtime.lod.pending > 0 && steps < 300) {
      runtime.update(1 / 60, {});
      steps++;
    }
    assert.equal(runtime.lod.pending, 0, 'LOD view drains its pending budget');
    assert.ok(runtime.lod.leaves.length > 100, 'active LOD leaves exist');

    // Exact authority stays bounded around the player.
    assert.ok(runtime.exact.active.size >= 27 && runtime.exact.active.size <= 140,
      `bounded exact regions, got ${runtime.exact.active.size}`);
    assert.ok(runtime.store.mixelCount > 0);

    const out = runtime.render({width: 64, height: 32});
    assert.equal(out.width, 64);
    assert.equal(out.height, 32);
    assert.equal(out.pixels.length, 64 * 32 * 4);
    assert.ok(out.stats.fullHits > 0, 'terrain is visible at home');
    assert.ok(out.stats.overlayHits > 0, 'companion overlay is visible at home');

    // Stationary update is cheap and keeps the same scene.
    const before = runtime.player.state();
    runtime.update(1 / 60, {});
    assert.deepEqual(runtime.player.state().position, before.position);
    assert.equal(runtime.lastStats.sceneRebuilt, false);

    // Walking moves the player across Plancks and the streamer follows.
    const startX = runtime.player.px, startZ = runtime.player.pz;
    let moved = 0;
    for (let i = 0; i < 12; i++) {
      runtime.update(1 / 60, {moveZ: 1});
      if (runtime.player.px !== startX || runtime.player.pz !== startZ) moved++;
    }
    assert.ok(moved > 0, 'player moves forward');
    assert.ok(runtime.exact.active.size <= 160, 'exact window stays bounded after walking');
    assert.ok(runtime.exact.pinned.size <= 40, 'pinned exact regions stay bounded');

    // Flight rises and the companion follows.
    const companionStart = {...runtime.companion.pose};
    runtime.setFly(true);
    const y0 = runtime.player.py;
    for (let i = 0; i < 12; i++) runtime.update(1 / 60, {up: true});
    assert.ok(runtime.player.py > y0, 'flying up raises the player');

    runtime.goHome();
    assert.equal(runtime.player.px, Math.round(runtime.home.x / 0.01));
    assert.equal(runtime.player.pz, Math.round(runtime.home.z / 0.01));
    assert.equal(runtime.player.flying, false);
    assert.ok(runtime.companion.pose.x !== companionStart.x ||
      runtime.companion.pose.z !== companionStart.z, 'companion moved with the player');

    const hud = runtime.hudState();
    assert.ok(hud.scene && hud.scene.leaves > 0);
    assert.ok(hud.lodChunks > 0);
    assert.ok(hud.mixels > 0);
    assert.ok(hud.stage.render && hud.stage.update);
  } finally {
    runtime.dispose();
  }
});

test('EngineRuntime day/night follows a fixed phase and validation rejects bad inputs', () => {
  const runtime = new EngineRuntime({phase: 0.5, companion: false});
  try {
    runtime.update(1 / 60, {});
    const hud = runtime.hudState();
    assert.equal(hud.clock.hours, 12);
    assert.ok(hud.phase === 0.5);
    const out = runtime.render({width: 32, height: 16});
    assert.ok(out.stats.rays === 512);
    assert.throws(() => runtime.render({width: 0, height: 16}), RangeError);
    assert.throws(() => runtime.setViewport({aspect: 0}), RangeError);
    assert.throws(() => runtime.setViewport({samplingHeight: NaN}), RangeError);
    assert.throws(() => new EngineRuntime({phase: NaN}), TypeError);
    assert.equal(RENDERING.VIEW_METRES, 60);
  } finally {
    runtime.dispose();
  }
});
