import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {World} from '../../src/engine/core/world.js';
import {Mixel} from '../../src/engine/core/mixel.js';
import {ElevationField} from '../../src/engine/core/elevation-field.js';
import {TerrainSource} from '../../src/engine/core/terrain-source.js';
import {WIDTH, CHUNK, PERIOD, LIMIT, PER_METER, wrap} from '../../src/engine/core/planck.js';
import {SceneRig, HAZE, RANGE} from '../../src/engine/view/scene-rig.js';
import {TerrainView} from '../../src/engine/view/terrain-view.js';
import {OverlayView} from '../../src/engine/view/overlay-view.js';
import {WaterView} from '../../src/engine/view/water-view.js';
import {Inspector} from '../../src/engine/view/inspector.js';
import {SandboxView} from '../../src/engine/render/sandbox-view.js';
import {
  makeTile, tileOccupied, nearest as legacyNearest,
  waterAddress, tileId as legacyTileId
} from '../../src/engine/space/sandbox.js';
import {
  WIDTH as LEGACY_WIDTH, CHUNK as LEGACY_CHUNK
} from '../../src/engine/space/mixel.js';

// Parity gate before the legacy sandbox view (engine/render/sandbox-view.js
// and the tap inspector in game/sandbox.js) is replaced by the new view
// classes on the shared World. The new view must draw the same terrain
// occupancy, the same water body, the same far patches, the same render setup
// and the same inspector results at sampled inputs.

const fogScene = () => {
  const scene = new T.Scene();
  scene.fog = new T.Fog(0xc4e2ed, HAZE, RANGE);
  return scene;
};

test('TerrainView draws boxes that match the working legacy tile occupancy and matrices', () => {
  const world = new World();
  const source = new TerrainSource({world});
  const tile = source.buildTile(0, 0);
  source.install(tile);
  const scene = new T.Scene();
  const overlay = new OverlayView({scene, field: new ElevationField()});
  const terrain = new TerrainView({scene, world, overlay});
  const batch = terrain.install(tile);
  assert.ok(batch);
  assert.equal(batch.mesh.count, tile.mixels.length);
  assert.equal(batch.mesh.count, world.mixelCount, 'the view draws exactly the stored World Mixels');

  // Every drawn box must be exactly one stored World Mixel.
  const matrix = new T.Matrix4();
  const drawn = [];
  for (let i = 0; i < batch.mesh.count; i++) {
    batch.mesh.getMatrixAt(i, matrix);
    const e = matrix.elements;
    const w = Math.round(e[0] * PER_METER), h = Math.round(e[5] * PER_METER), l = Math.round(e[10] * PER_METER);
    const x = Math.round((e[12] - e[0] / 2) * PER_METER);
    const y = Math.round((e[13] - e[5] / 2) * PER_METER);
    const z = Math.round((e[14] - e[10] / 2) * PER_METER);
    drawn.push(`${x},${y},${z},${w},${h},${l}`);
  }
  const stored = [...tile.mixels].map(m => `${m.x},${m.y},${m.z},${m.w},${m.h},${m.l}`);
  assert.deepEqual(drawn.sort(), stored.sort());
  for (const m of tile.mixels) assert.equal(world.mixels.has(m), true);

  // Box coverage of sampled Plancks must equal the working legacy tile at the
  // same addresses inside their shared 8 m x 4 m region.
  const legacy = makeTile(0, 0);
  assert.ok(legacy.high > legacy.base);
  const boxes = [];
  for (let i = 0; i < batch.mesh.count; i++) {
    batch.mesh.getMatrixAt(i, matrix);
    const e = matrix.elements;
    boxes.push({
      x: Math.round((e[12] - e[0] / 2) * PER_METER), y: Math.round((e[13] - e[5] / 2) * PER_METER),
      z: Math.round((e[14] - e[10] / 2) * PER_METER),
      w: Math.round(e[0] * PER_METER), h: Math.round(e[5] * PER_METER), l: Math.round(e[10] * PER_METER)
    });
  }
  const covered = (x, y, z) => boxes.some(b =>
    x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h && z >= b.z && z < b.z + b.l);
  let solidSamples = 0, airSamples = 0, mismatches = 0, first = null;
  for (let x = 0; x < LEGACY_WIDTH; x += 7) for (let z = 0; z < LEGACY_CHUNK; z += 5) {
    const h = legacy.heights[x + LEGACY_WIDTH * z];
    for (const y of [h - 2, h - 1, h, h + 1, 0, -CHUNK, legacy.base, -LIMIT, -LIMIT + 1, LIMIT - 1]) {
      if (y < -LIMIT || y >= LIMIT) continue;
      const expected = tileOccupied(legacy, x, y, z);
      const actual = covered(x, y, z);
      if (actual !== expected) {
        mismatches++;
        first ??= {x, y, z, expected, actual};
      }
      if (expected) solidSamples++; else airSamples++;
    }
  }
  assert.equal(mismatches, 0, `drawn box occupancy mismatch: ${JSON.stringify(first)}`);
  assert.ok(solidSamples > 100 && airSamples > 100, 'sample covers terrain solid and air');

  // Periodic tile placement matches the working view's nearest() helper.
  terrain.pose(new T.Vector3(1023, 0, 0));
  assert.equal(batch.mesh.position.x, legacyNearest(0, 1023));
  assert.equal(batch.mesh.position.x, 1024);
  assert.equal(batch.mesh.position.z, 0);
});

test('SceneRig and overlay mode defaults keep the working view render setup', () => {
  const calls = [];
  const rig = new SceneRig({renderer: {setSize() {}, render() { calls.push(1); }}});
  assert.equal(HAZE, 160);
  assert.equal(RANGE, 256);
  assert.equal(rig.camera.fov, 68);
  assert.equal(rig.camera.near, .035);
  assert.equal(rig.camera.far, 660);
  assert.equal(rig.scene.background.getHex(), 0xc4e2ed);
  assert.equal(rig.scene.fog.color.getHex(), 0xc4e2ed);
  assert.equal(rig.scene.fog.near, 160);
  assert.equal(rig.scene.fog.far, 256);
  const hemi = rig.scene.children.find(c => c.isHemisphereLight);
  assert.equal(hemi.color.getHex(), 0xfff8ec);
  assert.equal(hemi.groundColor.getHex(), 0xaba3a4);
  assert.equal(hemi.intensity, 1.7);
  const sun = rig.scene.children.find(c => c.isDirectionalLight);
  assert.equal(sun.color.getHex(), 0xffefd3);
  assert.equal(sun.intensity, 2.05);
  assert.deepEqual(sun.position.toArray(), [-7, 11, 3]);
  assert.equal(rig.sky.geometry.parameters.radius, 370);
  assert.equal(rig.sky.geometry.parameters.widthSegments, 32);
  assert.equal(rig.sky.geometry.parameters.heightSegments, 20);
  assert.equal(rig.sky.renderOrder, -1);
  assert.equal(rig.sky.material.side, T.BackSide);
  assert.equal(rig.sky.material.depthWrite, false);

  // Display mode uniforms start off, as in the working view.
  const scene = fogScene();
  const overlay = new OverlayView({scene, field: new ElevationField()});
  assert.equal(overlay.grid.value, 0);
  assert.equal(overlay.volume.value, 0);
});

test('far terrain patches and far water caps match the working SandboxView geometry', () => {
  const field = new ElevationField();
  const scene = fogScene();
  const overlay = new OverlayView({scene, field});
  overlay.waterMaterial = new T.MeshBasicMaterial();

  for (const [x, z] of [[0, 0], [64, -128], [-320, 512]]) {
    const mesh = overlay.makePatch(x, z);
    const legacyStub = {farMaterial: new T.MeshBasicMaterial(), scene: new T.Scene()};
    const legacyMesh = SandboxView.prototype.makePatch.call(legacyStub, x, z);
    assert.equal(mesh.position.x, legacyMesh.position.x);
    assert.equal(mesh.position.z, legacyMesh.position.z);
    assert.equal(mesh.renderOrder, legacyMesh.renderOrder);
    assert.equal(mesh.geometry.attributes.position.count, legacyMesh.geometry.attributes.position.count);
    assert.deepEqual(
      Array.from(mesh.geometry.attributes.position.array),
      Array.from(legacyMesh.geometry.attributes.position.array),
      `far patch heights at (${x}, ${z})`
    );
  }

  // Flat sea-level caps for unloaded far tiles: compare the generated faces
  // of a patch at the origin with the working view's patchWater.
  const water = {occupied: (x, y, z) => y < 0 && ((Math.floor(x / 220) + Math.floor(z / 170)) & 1) === 0};
  const mesh = overlay.makePatch(0, 0);
  mesh.position.set(0, 0, 0);
  overlay.patchWater(mesh, {water, loaded: new Set()});
  assert.ok(mesh.userData.water);
  const legacyMesh = new T.Mesh(new T.PlaneGeometry(1, 1), overlay.waterMaterial);
  legacyMesh.position.set(0, 0, 0);
  SandboxView.prototype.patchWater.call(
    {batches: new Map(), water, waterMaterial: overlay.waterMaterial}, legacyMesh
  );
  assert.ok(legacyMesh.userData.water);
  assert.deepEqual(
    Array.from(mesh.userData.water.geometry.attributes.position.array),
    Array.from(legacyMesh.userData.water.geometry.attributes.position.array),
    'far water cap positions'
  );
  assert.deepEqual(
    Array.from(mesh.userData.water.geometry.attributes.normal.array),
    Array.from(legacyMesh.userData.water.geometry.attributes.normal.array),
    'far water cap normals'
  );
  assert.deepEqual(
    Array.from(mesh.userData.water.geometry.index.array),
    Array.from(legacyMesh.userData.water.geometry.index.array),
    'far water cap triangles'
  );
});

test('WaterView builds the same outer water faces as the working legacy water geometry', () => {
  // Deviations confined to the shared 8 m x 4 m region so the legacy tile
  // (80 x 40 PL) and the new tile (128 x 64 PL) see the same wet set.
  const wet = [[10, 0, 10], [11, 0, 10], [12, 0, 10], [10, 0, 11], [20, 0, 20], [20, 1, 20]];
  const changes = new Map();
  const legacyDevs = new Map();
  for (const [x, y, z] of wet) {
    const key = waterAddress(x, y, z);
    changes.set(key, 1);
    legacyDevs.set(key, {x, y, z, amount: 1});
  }
  const water = {
    changes,
    dirty: new Set(),
    byTile: new Map([[legacyTileId(0, 0), legacyDevs]]),
    occupied(x, y, z) { return (changes.get(waterAddress(x, y, z)) ?? 0) > 1e-7; },
    amount(x, y, z) { return changes.get(waterAddress(x, y, z)) ?? 0; },
    floor() { return 0; }
  };
  const scene = fogScene();
  const view = new WaterView({terrain: {scene, batch() { return null; }}, water});
  const newTile = {i: 0, k: 0, x: 0, z: 0, heights: new Int16Array(WIDTH * CHUNK)};
  const legacyTile = {i: 0, k: 0, heights: new Int16Array(LEGACY_WIDTH * LEGACY_CHUNK)};
  const geometry = view.buildGeometry(newTile);
  const legacyGeometry = SandboxView.prototype.buildWaterGeometry.call({water}, legacyTile);
  assert.ok(geometry);
  assert.ok(legacyGeometry);
  assert.equal(geometry.attributes.position.count, legacyGeometry.attributes.position.count);
  assert.deepEqual(
    Array.from(geometry.attributes.position.array),
    Array.from(legacyGeometry.attributes.position.array),
    'water face positions'
  );
  assert.deepEqual(
    Array.from(geometry.attributes.normal.array),
    Array.from(legacyGeometry.attributes.normal.array),
    'water face normals'
  );
  assert.deepEqual(
    Array.from(geometry.index.array),
    Array.from(legacyGeometry.index.array),
    'water face triangles and winding'
  );
});

test('Inspector returns the working sandbox inspector results for sampled rays', () => {
  const world = new World();
  const earth = world.materials.get('earth');
  const legacyTile = makeTile(0, 0);
  for (const layer of legacyTile.layers) {
    const r = layer.records;
    for (let j = 0; j < r.length; j += 6)
      world.addMixel(new Mixel(r[j], layer.base + r[j + 1], r[j + 2], r[j + 3], r[j + 4], r[j + 5], earth));
  }

  const camera = new T.PerspectiveCamera(68, 1, .035, 660);
  camera.position.set(4, 20, 2);
  camera.rotation.set(-1.56, 0, 0, 'YXZ');
  camera.updateMatrixWorld();
  const origin = {x: 4, y: 20, z: 2};

  // Mirrors the working tap inspector in game/sandbox.js against the legacy
  // tile and the legacy analytic occupancy.
  function legacyInspect(ndcX, ndcY, water) {
    camera.updateMatrixWorld();
    const dir = camera.position.clone();
    dir.set(ndcX, ndcY, .5).unproject(camera).sub(camera.position).normalize();
    for (let d = .04; d < 24; d += .035) {
      const a = wrap(Math.floor((origin.x + dir.x * d) * PER_METER), PERIOD);
      const b = Math.floor((origin.y + dir.y * d) * PER_METER);
      const c = wrap(Math.floor((origin.z + dir.z * d) * PER_METER), PERIOD);
      if (water.occupied(a, b, c))
        return {type: 'water', text: 'Water [' + [a, b, c].join(', ') + '] · ' + water.amount(a, b, c)};
      if (!tileOccupied(legacyTile, a, b, c)) continue;
      const layer = legacyTile.layers.find(l => b >= l.base && b < l.base + LEGACY_CHUNK);
      if (!layer) break;
      const r = layer.records;
      for (let j = 0; j < r.length; j += 6) {
        const X = r[j], Y = r[j + 1] + layer.base, Z = r[j + 2];
        const w = r[j + 3], h = r[j + 4], l = r[j + 5];
        if (a >= X && a < X + w && b >= Y && b < Y + h && c >= Z && c < Z + l)
          return {
            type: 'mixel',
            text: 'MIXEL [' + [X, Y, Z].join(', ') + '] · ' + [w, h, l].join(' × ') + ' P · ' + w * h * l + ' Plancks',
            box: {X, Y, Z, w, h, l}
          };
      }
    }
    return {type: null, text: 'Tap nearby terrain to inspect a MIXEL'};
  }

  // Dry pass: the new Inspector must report the same Mixel from the World.
  const dryWater = {occupied: () => false, amount: () => 0};
  const dryInspector = new Inspector({world, camera, water: dryWater});
  let mixelHits = 0, misses = 0;
  for (let nx = -.02; nx <= .0201; nx += .005) for (let ny = -.02; ny <= .0201; ny += .005) {
    const legacy = legacyInspect(nx, ny, dryWater);
    const hit = dryInspector.pick(nx, ny, origin);
    const text = dryInspector.inspect(nx, ny, origin);
    assert.equal(text, legacy.text, `inspect text at (${nx}, ${ny})`);
    if (legacy.type === 'mixel') {
      mixelHits++;
      assert.equal(hit.type, 'mixel');
      assert.equal(hit.material, earth);
      assert.deepEqual(
        [hit.mixel.x, hit.mixel.y, hit.mixel.z, hit.mixel.w, hit.mixel.h, hit.mixel.l],
        [legacy.box.X, legacy.box.Y, legacy.box.Z, legacy.box.w, legacy.box.h, legacy.box.l],
        `owning Mixel at (${nx}, ${ny})`
      );
    } else {
      misses++;
      assert.equal(hit, null);
    }
  }
  assert.ok(mixelHits > 20, 'sampled rays hit terrain');
  assert.ok(misses >= 0);
  assert.equal(dryInspector.inspect(0, 0.9, origin), legacyInspect(0, 0.9, dryWater).text, 'sky miss text');

  // Wet pass: water is reported first, exactly like the working inspector.
  const wetWater = {
    occupied: (x, y, z) => y >= 150 && y < 160 && x === 40 && z === 20,
    amount: () => .75
  };
  const wetInspector = new Inspector({world, camera, water: wetWater});
  let waterHits = 0;
  for (let nx = -.02; nx <= .0201; nx += .01) for (let ny = -.02; ny <= .0201; ny += .01) {
    const legacy = legacyInspect(nx, ny, wetWater);
    const hit = wetInspector.pick(nx, ny, origin);
    assert.equal(wetInspector.inspect(nx, ny, origin), legacy.text, `water inspect text at (${nx}, ${ny})`);
    if (legacy.type === 'water') {
      waterHits++;
      assert.equal(hit.type, 'water');
      assert.equal(hit.amount, .75);
      assert.equal(hit.material, world.materials.get('water'));
    }
  }
  assert.ok(waterHits > 0, 'sampled rays cross wet Plancks');
});
