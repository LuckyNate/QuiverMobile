import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {World} from '../../src/engine/core/world.js';
import {Mixel} from '../../src/engine/core/mixel.js';
import {ElevationField} from '../../src/engine/core/elevation-field.js';
import {WIDTH, ROOT, CHUNK, PERIOD, LIMIT, PER_METER, tileHash, wrap} from '../../src/engine/core/planck.js';
import {SceneRig} from '../../src/engine/view/scene-rig.js';
import {TerrainView, mixelMatrix, BLOOM_BAND} from '../../src/engine/view/terrain-view.js';
import {
  MIST_INNER, MIST_OUTER, MIST_WISP_AMPLITUDE, MIST_DISSOLVE_START, GRASS_TINT_FREQUENCY
} from '../../src/engine/core/terrain-spec.js';
import {OverlayView} from '../../src/engine/view/overlay-view.js';
import {WaterView} from '../../src/engine/view/water-view.js';
import {Inspector} from '../../src/engine/view/inspector.js';

const waterAddress = (x, y, z) => wrap(x, PERIOD) + PERIOD * (wrap(z, PERIOD) + PERIOD * (y + LIMIT));
const fogScene = () => {
  const scene = new T.Scene();
  scene.fog = new T.Fog(0xc4e2ed, 160, 256);
  return scene;
};

test('SceneRig owns the render stack, poses the camera and draws', () => {
  const calls = [];
  const renderer = {
    setSize(w, h) { calls.push(['size', w, h]); },
    render(scene, camera) { calls.push(['render', scene, camera]); }
  };
  const rig = new SceneRig({renderer});
  assert.equal(rig.renderer, renderer);
  assert.equal(rig.camera.fov, 68);
  assert.equal(rig.camera.near, .035);
  assert.equal(rig.camera.far, 660);
  assert.equal(rig.scene.background.getHex(), 0xc4e2ed);
  assert.equal(rig.scene.fog.color.getHex(), 0xc4e2ed);
  assert.equal(rig.scene.fog.near, 160);
  assert.equal(rig.scene.fog.far, 256);
  assert.equal(rig.sky.geometry.parameters.radius, 370);
  assert.equal(rig.scene.children.length, 3, 'hemisphere light, sun and sky');
  assert.ok(rig.sky.renderOrder === -1);

  rig.resize(800, 600);
  assert.equal(rig.camera.aspect, 800 / 600);
  assert.deepEqual(calls[0], ['size', 800, 600]);

  const position = new T.Vector3(3, 4, 5);
  rig.pose(position, .5, -.25);
  assert.deepEqual(rig.camera.position.toArray(), [3, 4, 5]);
  assert.equal(rig.camera.rotation.order, 'YXZ');
  assert.ok(Math.abs(rig.camera.rotation.x + .25) < 1e-12);
  assert.ok(Math.abs(rig.camera.rotation.y - .5) < 1e-12);
  assert.deepEqual(rig.sky.position.toArray(), [3, 4, 5]);

  rig.draw(position, .5, -.25);
  assert.equal(calls[1][0], 'render');
  assert.equal(calls[1][1], rig.scene);
  assert.equal(calls[1][2], rig.camera);
  assert.equal(calls.length, 2);
  assert.throws(() => new SceneRig(), TypeError);
});

test('TerrainView draws only stored World Mixels as instanced boxes and follows changes', () => {
  const scene = new T.Scene();
  const world = new World();
  const earth = world.materials.get('earth');
  const m1 = new Mixel(0, 0, 0, 2, 3, 4, earth);
  const m2 = new Mixel(WIDTH, -CHUNK, 0, 2, 2, 2, earth);
  const missing = new Mixel(10, 0, 0, 1, 1, 1, earth);
  world.addMixel(m1).addMixel(m2);

  const overlay = new OverlayView({scene, field: new ElevationField()});
  const terrain = new TerrainView({scene, world, overlay});
  assert.equal(terrain.grid, overlay.grid);
  assert.equal(terrain.volume, overlay.volume);
  assert.equal(terrain.count, 0);

  const tile0 = {i: 0, k: 0, x: 0, z: 0, mixels: [m1, missing]};
  const batch = terrain.install(tile0);
  assert.ok(batch);
  assert.equal(scene.children.length, 1);
  assert.equal(batch.mesh.count, 1, 'only the Mixel stored in the World is drawn');
  assert.equal(terrain.count, 1);
  assert.equal(terrain.install(tile0), null, 'a tile installs once');
  assert.equal(terrain.batch(tileHash(0, 0)), batch);

  // InstancedMesh stores single-precision floats, so compare with tolerance.
  // One Planck is 10 cm: a 2 x 3 x 4 PL Mixel is 0.2 x 0.3 x 0.4 m.
  const matrix = terrain.batch(tileHash(0, 0)).mesh.instanceMatrix.array;
  assert.ok(Math.abs(matrix[0] - .2) < 1e-7, 'scale X in metres');
  assert.ok(Math.abs(matrix[5] - .3) < 1e-7, 'scale Y in metres');
  assert.ok(Math.abs(matrix[10] - .4) < 1e-7, 'scale Z in metres');
  assert.ok(Math.abs(matrix[12] - .1) < 1e-7, 'centre X in metres');
  assert.ok(Math.abs(matrix[13] - .15) < 1e-7, 'centre Y in metres');
  assert.ok(Math.abs(matrix[14] - .2) < 1e-7, 'centre Z in metres');
  const m = new T.Matrix4();
  mixelMatrix(m1, m);
  assert.deepEqual(m.elements, [
    .2, 0, 0, 0, 0, .3, 0, 0, 0, 0, .4, 0, .1, .15, .2, 1
  ]);
  const fadeAttr = batch.geometry.attributes.aFade;
  assert.equal(fadeAttr.count, 1);
  assert.equal(fadeAttr.array[0], 1, 'chunks installed without dither start fully visible');
  assert.ok(Math.abs(batch.geometry.attributes.aGrid.array[0] - .8) < 1e-6, 'grid attribute is the 80 cm octree root edge');

  // Chunk placement wraps to the nearest periodic copy around the camera.
  terrain.pose(new T.Vector3(1023, 0, 0));
  assert.equal(batch.mesh.position.x, 1000);
  assert.equal(batch.mesh.position.z, 0);
  terrain.pose(new T.Vector3(-1, 0, 0));
  assert.equal(batch.mesh.position.x, 0);
  terrain.pose(new T.Vector3(2, 0, 2));

  const tile1 = {i: 1, k: 0, x: WIDTH, z: 0, mixels: [m2]};
  assert.equal(terrain.apply([{type: 'add', id: tileHash(1, 0), tile: tile1}]), true);
  assert.equal(terrain.count, 2);
  // A non-origin chunk stores chunk-local instance matrices and is posed at
  // its chunk origin, so its boxes land at the Mixel world position once.
  const ox = WIDTH / PER_METER;
  terrain.pose(new T.Vector3(ox + .5, 0, .5));
  const batch1 = terrain.batch(tileHash(1, 0));
  assert.ok(Math.abs(batch1.mesh.position.x - ox) < 1e-6);
  assert.ok(Math.abs(batch1.mesh.position.z) < 1e-6);
  const localMatrix = new T.Matrix4();
  batch1.mesh.getMatrixAt(0, localMatrix);
  const localCenter = new T.Vector3().setFromMatrixPosition(localMatrix);
  const worldCenter = localCenter.clone().add(batch1.mesh.position);
  assert.ok(Math.abs(worldCenter.x - (WIDTH + 1) / PER_METER) < 1e-6, 'world X is not offset twice');
  assert.ok(Math.abs(worldCenter.z - 1 / PER_METER) < 1e-6, 'world Z is not offset twice');
  assert.equal(terrain.apply([{type: 'remove', id: tileHash(1, 0), tile: tile1}]), true);
  assert.equal(terrain.count, 1);
  assert.equal(terrain.batch(tileHash(1, 0)), null);
  assert.equal(terrain.apply([{type: 'remove', id: tileHash(1, 0)}]), false);

  // Chunks outside the camera view are not drawn but stay loaded; turning
  // back to them shows them at once.
  const chunkC = {key: 6000, cx: 0, cy: 0, cz: -10, edge: CHUNK, x: 0, z: -10 * CHUNK, low: 10, high: 20, mixels: [m1]};
  assert.ok(terrain.install(chunkC));
  const culled = terrain.batch(6000);
  const camera = new T.PerspectiveCamera(68, 1, .035, 660);
  camera.position.set(2, 2, 8);
  camera.rotation.set(0, 0, 0, 'YXZ');
  terrain.pose(new T.Vector3(2, 2, 8), camera);
  assert.equal(culled.mesh.visible, true, 'chunk in front of the camera is drawn');
  camera.rotation.set(0, Math.PI, 0, 'YXZ');
  terrain.pose(new T.Vector3(2, 2, 8), camera);
  assert.equal(culled.mesh.visible, false, 'chunk behind the camera is not drawn');
  assert.equal(terrain.batch(6000), culled, 'chunk behind the camera stays loaded');
  assert.equal(world.mixels.has(m1), true, 'its World Mixels stay stored');
  camera.rotation.set(0, 0, 0, 'YXZ');
  terrain.pose(new T.Vector3(2, 2, 8), camera);
  assert.equal(culled.mesh.visible, true, 'chunk shows at once when the camera turns back');
  terrain.remove(6000);

  // Dithered LOD replacement: a new chunk fades in while the replaced chunk
  // fades out; step() advances both and disposes the old chunk at fade 0.
  const chunkA = {key: 5000, cx: 0, cy: 0, cz: 0, lod: 1, cell: 2, edge: CHUNK * 2, x: 0, z: 0, mixels: [m1]};
  const chunkB = {key: 5001, cx: 1, cy: 0, cz: 0, lod: 2, cell: 4, edge: CHUNK * 4, x: 0, z: 0, mixels: [m1]};
  assert.equal(terrain.apply([{type: 'add', id: 5000, chunk: chunkA}], {dither: true}), true);
  const fadedIn = terrain.batch(5000);
  assert.equal(fadedIn.fade, 0, 'replacement chunks start dithered out');
  assert.equal(fadedIn.geometry.attributes.aFade.array[0], 0);
  assert.equal(terrain.step(.1), 1, 'one batch is fading');
  assert.ok(fadedIn.fade > 0 && fadedIn.fade < 1);
  terrain.step(1);
  assert.equal(fadedIn.fade, 1);
  assert.equal(fadedIn.geometry.attributes.aFade.array[0], 1);
  assert.equal(terrain.step(1), 0);

  assert.equal(terrain.apply([{type: 'remove', id: 5000}], {dither: true}), true);
  assert.ok(terrain.batch(5000), 'fading chunk stays drawn while it fades out');
  assert.equal(terrain.step(.1), 1);
  assert.ok(fadedIn.fade > 0 && fadedIn.fade < 1);
  terrain.step(1);
  assert.equal(terrain.batch(5000), null, 'faded-out chunk is disposed');
  assert.equal(terrain.step(1), 0);

  // Shader compiler sees the shared overlay uniforms, the LOD grid attribute
  // and the smooth mist border.
  const shader = {
    uniforms: {},
    vertexShader: '#include <begin_vertex>',
    fragmentShader: '#include <color_fragment>\n#include <opaque_fragment>'
  };
  terrain.material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.showGrid, overlay.grid);
  assert.equal(shader.uniforms.showVolume, overlay.volume);
  assert.ok(shader.vertexShader.includes('instanceMatrix'));
  assert.ok(shader.vertexShader.includes('aFade'));
  assert.ok(shader.vertexShader.includes('aGrid'));
  assert.ok(shader.fragmentShader.includes('ground(wp.y)'));
  assert.ok(shader.fragmentShader.includes('wp.xz/vGrid'));
  assert.equal(terrain.material.transparent, false, 'the mist stays opaque so the ground never goes see-through');
  assert.ok(shader.uniforms.time, 'mist clock uniform');
  assert.ok(shader.fragmentShader.includes('length(wp.xz-cameraPosition.xz)'), 'mist is a circle around the player');
  assert.ok(shader.fragmentShader.includes(`smoother(${MIST_INNER.toFixed(2)},${MIST_OUTER.toFixed(2)},radius+wisp*${MIST_WISP_AMPLITUDE.toFixed(2)})`), 'wide mist band between the clear and load circles');
  assert.ok(shader.uniforms.haze && shader.uniforms.hazeNear && shader.uniforms.hazeFar, 'mist haze uniforms');
  assert.ok(shader.fragmentShader.includes('cameraPosition'));
  assert.ok(shader.fragmentShader.includes('mist('));
  assert.ok(shader.fragmentShader.includes('gl_FragColor.rgb=mix(gl_FragColor.rgb,mistCol,mistAmt)'));
  assert.ok(shader.fragmentShader.includes(`dissolve=smoothstep(${MIST_DISSOLVE_START.toFixed(2)},1.,mistAmt)`));
  assert.ok(shader.fragmentShader.includes('if(dissolve>ign(gl_FragCoord.xy+vec2(19.,7.)))discard'), 'the far handover dissolves with a screen-space dither');
  assert.ok(shader.fragmentShader.includes(`floor(mod(wp.xz,${PERIOD / PER_METER}.)*${GRASS_TINT_FREQUENCY.toFixed(2)})`), 'the grass grain pattern scales with the Planck size');
  assert.ok(shader.fragmentShader.includes(`/${BLOOM_BAND.toFixed(2)}`), 'the chunk bloom dither uses a wide band');
  assert.ok(shader.fragmentShader.includes('if(bloom<=ign(gl_FragCoord.xy+vec2(37.,17.)))discard'), 'new chunks bloom through a soft dither');
  assert.ok(shader.fragmentShader.includes('vNear'));
  assert.ok(shader.vertexShader.includes('vNear'));

  assert.throws(() => new TerrainView({}), TypeError);
  assert.throws(() => new TerrainView({scene, world: {}}), TypeError);
  assert.throws(() => terrain.install({}), TypeError);
  terrain.dispose();
  assert.equal(scene.children.length, 0);
});

test('WaterView builds clean outside water cubes and attaches them to terrain batches', () => {
  const scene = fogScene();
  const tile = {i: 0, k: 0, x: 0, z: 0, heights: new Int16Array(WIDTH * CHUNK)};
  const mesh = new T.Group();
  const batch = {tile, mesh};
  const terrain = {
    scene,
    batches: new Map([[tileHash(0, 0), batch]]),
    batch(id) { return this.batches.get(id) ?? null; }
  };
  const changes = new Map();
  let wetMode = true;
  const water = {
    changes,
    dirty: new Set([tileHash(0, 0)]),
    occupied(x, y, z) {
      if (!wetMode) return false;
      if (changes.has(waterAddress(x, y, z))) return true;
      return y >= -2 && y < 0;
    },
    amount(x, y, z) { return this.occupied(x, y, z) ? 1 : 0; },
    floor() { return -2; }
  };
  const view = new WaterView({terrain, water});
  assert.equal(view.water, water);
  assert.equal(view.material.side, T.DoubleSide);

  // One isolated wet Planck: one top face and four side faces. The bottom
  // face is against solid terrain, and no face is made between wet cells.
  wetMode = false;
  changes.set(waterAddress(4, 0, 3), 1);
  const single = view.buildGeometry(tile);
  assert.ok(single);
  assert.equal(single.index.count, 5 * 6, 'five outside quads');
  assert.equal(single.attributes.position.count, 5 * 4);

  // Two touching wet Plancks merge their top into one run and share no face.
  changes.set(waterAddress(5, 0, 3), 1);
  const merged = view.buildGeometry(tile);
  assert.equal(merged.index.count, 1 * 6 + 6 * 6, 'one merged top plus six side faces');
  assert.equal(merged.attributes.position.count, 7 * 4);

  // A full tile of water below sea level has only merged top faces: a clean
  // outside with no inner faces.
  wetMode = true;
  changes.clear();
  const ocean = view.buildGeometry({
    i: 0, k: 0, x: 0, z: 0, heights: new Int16Array(WIDTH * CHUNK).fill(-2)
  });
  assert.equal(ocean.index.count, ROOT * 6, 'one merged top run per Z row');
  for (let i = 0; i < ocean.attributes.normal.count; i++)
    assert.equal(ocean.attributes.normal.getY(i), 1, 'only upward top faces');

  // Attach, refresh and remove through the terrain batch.
  changes.set(waterAddress(4, 0, 3), 1);
  const surface = view.update(tile);
  assert.ok(surface);
  assert.equal(batch.surface, surface);
  assert.equal(mesh.children.includes(surface), true);
  assert.equal(surface.renderOrder, 2);
  view.tick(2500);
  assert.equal(view.time.value, 2.5);

  const old = surface;
  assert.equal(view.refresh(), 1);
  assert.notEqual(batch.surface, old);
  assert.equal(mesh.children.includes(old), false);
  assert.equal(view.refresh(new Set([tileHash(5, 5)])), 0);

  assert.equal(view.remove(tileHash(0, 0)), true);
  assert.equal(batch.surface, null);
  assert.equal(view.remove(tileHash(0, 0)), false);
  assert.equal(view.buildGeometry({i: 5, k: 5, x: 5 * WIDTH, z: 5 * ROOT,
    heights: new Int16Array(WIDTH * CHUNK)}), null, 'dry tile has no surface');
  assert.throws(() => new WaterView({}), TypeError);
});

test('WaterView columnar passive geometry merges tops, hides terrain sides and skips unloaded walls', () => {
  const scene = fogScene();
  const terrain = {scene, batch() { return null; }};
  const heights = new Int16Array(WIDTH * ROOT);
  for (let lz = 0; lz < ROOT; lz++) for (let lx = 0; lx < WIDTH; lx++)
    heights[lx + WIDTH * lz] = lx >= ROOT ? -5 : -2;
  const tile = {i: 0, k: 0, x: 0, z: 0, heights};
  const columnAt = (x, z) => {
    if (x < 0 || x >= WIDTH || z < 0 || z >= ROOT) return {floor: -LIMIT, surface: -LIMIT};
    return x >= ROOT ? {floor: -5, surface: 3} : {floor: -2, surface: 0};
  };
  const water = {
    changes: new Map(), dirty: new Set(),
    column: columnAt,
    floor: (x, z) => columnAt(x, z).floor,
    surface: (x, z) => columnAt(x, z).surface
  };
  const view = new WaterView({terrain, water});
  const geometry = view.buildGeometry(tile);
  assert.ok(geometry);
  // ROOT Z rows x two merged top runs (left y=0, right y=3) = 2 * ROOT top quads.
  // One west-facing step at x=ROOT from y=0 to y=3 for each row = ROOT side quads.
  // No faces at the loaded tile edge and no inner faces inside each level.
  const topQuads = 2 * ROOT, stepQuads = ROOT;
  assert.equal(geometry.index.count, (topQuads + stepQuads) * 6);
  assert.equal(geometry.attributes.position.count, (topQuads + stepQuads) * 4);
  let tops = 0, steps = 0, other = 0;
  const normal = geometry.attributes.normal;
  for (let i = 0; i < normal.count; i++) {
    const nx = normal.getX(i), ny = normal.getY(i), nz = normal.getZ(i);
    if (ny === 1 && nx === 0 && nz === 0) tops++;
    else if (nx === -1 && ny === 0 && nz === 0) steps++;
    else other++;
  }
  assert.equal(tops, topQuads * 4);
  assert.equal(steps, stepQuads * 4);
  assert.equal(other, 0, 'no unloaded side walls or inner faces');
});

test('OverlayView streams far terrain patches within range and builds water caps', () => {
  const scene = fogScene();
  const field = new ElevationField();
  const overlay = new OverlayView({scene, field, range: 64});
  assert.equal(overlay.grid.value, 0);
  assert.equal(overlay.volume.value, 0);
  assert.equal(overlay.patches.size, 0);

  overlay.stream(new T.Vector3(0, 0, 0));
  assert.equal(overlay.patches.size, 4, 'four 64 m patches cover a 64 m circle');
  assert.equal(scene.children.length, 4);
  for (const mesh of overlay.patches.values()) {
    assert.equal(mesh.visible, true);
    assert.equal(mesh.renderOrder, 1);
  }

  const firstId = [...overlay.patches.keys()][0];
  const keep = overlay.patches.get(firstId);
  overlay.stream(new T.Vector3(500, 0, 500));
  assert.equal(overlay.patches.size, 8, 'eight patches cover the 64 m circle near (500, 500)');
  assert.equal(scene.children.length, 8);
  assert.equal([...overlay.patches.values()].includes(keep), false, 'old patch removed');
  assert.equal(scene.children.includes(keep), false);
  for (const mesh of overlay.patches.values())
    assert.ok(Math.hypot(mesh.position.x - 500, mesh.position.z - 500) < 128);

  // Far water cap: one merged quad when every sample is wet. Detailed cover
  // is resolved by the stencil test, not by clipping the cap;
  // the cap material shares the detailed water uniforms and tests NotEqual 1.
  overlay.waterMaterial = new T.MeshBasicMaterial();
  const mesh = overlay.makePatch(0, 0);
  const water = {occupied: () => true, dirty: new Set()};
  overlay.patchWater(mesh, {water, loaded: {has: () => true}});
  assert.ok(mesh.userData.water);
  assert.equal(mesh.userData.water.geometry.index.count, 6, 'one merged top quad');
  assert.equal(mesh.userData.water.geometry.attributes.position.count, 4);
  const cap = overlay.capMaterial();
  assert.notEqual(cap, overlay.waterMaterial);
  assert.equal(cap.stencilWrite, true);
  assert.equal(cap.stencilFunc, T.NotEqualStencilFunc);
  assert.equal(cap.stencilRef, 1);
  overlay.patchWater(mesh, {water: null});
  assert.equal(mesh.userData.water ?? null, null, 'a null water hides the cap');
  scene.remove(mesh);
  mesh.geometry.dispose();

  overlay.dispose();
  assert.equal(overlay.patches.size, 0);
  assert.equal(scene.children.length, 0);
  assert.throws(() => new OverlayView({}), TypeError);
  assert.throws(() => new OverlayView({scene, field: {}}), TypeError);
});

test('OverlayView far water cap shares the water uniforms and skips detailed stencil pixels', () => {
  const scene = fogScene();
  const overlay = new OverlayView({scene, field: new ElevationField(), range: 32});
  const waterMaterial = new T.ShaderMaterial({uniforms: {time: {value: 0}}, vertexShader: '', fragmentShader: ''});
  overlay.waterMaterial = waterMaterial;
  const cap = overlay.capMaterial();
  assert.equal(cap.uniforms, waterMaterial.uniforms, 'far cap shares the live water uniforms');
  assert.equal(cap.stencilFunc, T.NotEqualStencilFunc);
  assert.equal(cap.stencilRef, 1);
  assert.equal(cap.stencilWrite, true);
  assert.equal(overlay.capMaterial(), cap, 'the cap material is cached per source material');
  const mesh = overlay.makePatch(0, 0);
  mesh.position.set(0, 0, 0);
  const water = {occupied: () => true, dirty: new Set()};
  overlay.patchWater(mesh, {water});
  const surface = mesh.userData.water;
  assert.ok(surface);
  assert.equal(surface.material, cap);
  const pos = surface.geometry.attributes.position, index = surface.geometry.index;
  let area = 0;
  for (let t = 0; t < index.count; t += 3) {
    const a = index.getX(t), b = index.getX(t + 1), c = index.getX(t + 2);
    area += Math.abs(
      (pos.getX(b) - pos.getX(a)) * (pos.getZ(c) - pos.getZ(a)) -
      (pos.getX(c) - pos.getX(a)) * (pos.getZ(b) - pos.getZ(a))
    ) / 2;
  }
  assert.ok(Math.abs(area - 64 * 64) < 1e-3, 'far cap covers the whole patch; the stencil resolves detail');
  // Dirty chunk ids map to far patches: a lodChunkId dirty set refreshes the
  // patches its footprint touches.
  overlay.waterMaterial = null;
  overlay.capMaterialCache?.dispose();
  overlay.dispose();
  assert.equal(overlay.capMaterialCache, null);
});

test('Inspector ray-marches the World: water first, then the owning Mixel, else nothing', () => {
  const world = new World();
  const earth = world.materials.get('earth');
  const mixel = new Mixel(0, 0, 0, 4, 4, 4, earth);
  world.addMixel(mixel);

  const camera = new T.PerspectiveCamera(68, 1, .035, 660);
  // 0.02 m = 0.2 PL, inside the 4 x 4 x 4 Planck Mixel at 10 cm.
  camera.position.set(.02, 2, .02);
  camera.rotation.set(-Math.PI / 2, 0, 0, 'YXZ');
  camera.updateMatrixWorld();
  const origin = {x: .02, y: 2, z: .02};

  const inspector = new Inspector({world, camera});
  const hit = inspector.pick(0, 0, origin);
  assert.ok(hit);
  assert.equal(hit.type, 'mixel');
  assert.equal(hit.mixel, mixel);
  assert.equal(hit.material, earth);
  assert.ok(hit.x >= 0 && hit.x < 4 && hit.y >= 0 && hit.y < 4 && hit.z >= 0 && hit.z < 4);
  assert.equal(inspector.describe(hit), 'MIXEL [0, 0, 0] · 4 × 4 × 4 P · 64 Plancks');
  assert.equal(inspector.inspect(0, 0, origin), 'MIXEL [0, 0, 0] · 4 × 4 × 4 P · 64 Plancks');

  // Water is reported first when the ray crosses a wet Planck.
  const water = {
    occupied: (x, y, z) => y === 10,
    amount: () => .5
  };
  const wet = new Inspector({world, camera, water});
  const wHit = wet.pick(0, 0, origin);
  assert.equal(wHit.type, 'water');
  assert.equal(wHit.y, 10);
  assert.equal(wHit.amount, .5);
  assert.equal(wHit.material, world.materials.get('water'));
  assert.equal(wet.inspect(0, 0, origin), `Water [${wHit.x}, 10, ${wHit.z}] · 0.5`);

  // A ray into empty sky returns nothing and the fallback hint.
  camera.rotation.set(Math.PI / 2, 0, 0, 'YXZ');
  camera.updateMatrixWorld();
  assert.equal(inspector.pick(0, 0, origin), null);
  assert.equal(inspector.inspect(0, 0, origin), 'Tap nearby terrain to inspect a MIXEL');

  assert.throws(() => new Inspector({}), TypeError);
  assert.throws(() => new Inspector({world}), TypeError);
});
