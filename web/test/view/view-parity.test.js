import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {World} from '../../src/engine/core/world.js';
import {Mixel} from '../../src/engine/core/mixel.js';
import {ElevationField} from '../../src/engine/core/elevation-field.js';
import {TerrainChunkBuilder} from '../../src/engine/core/lod-terrain.js';
import {CHUNK, LIMIT, PERIOD, PER_METER, wrap} from '../../src/engine/core/planck.js';
import {WaterVolume} from '../../src/engine/water/water-volume.js';
import {WetChunkPublisher} from '../../src/engine/water/wet-chunks.js';
import {SceneRig, HAZE, RANGE} from '../../src/engine/view/scene-rig.js';
import {TerrainView} from '../../src/engine/view/terrain-view.js';
import {OverlayView} from '../../src/engine/view/overlay-view.js';
import {WaterView} from '../../src/engine/view/water-view.js';
import {Inspector} from '../../src/engine/view/inspector.js';
import {SandboxView} from '../../src/engine/render/sandbox-view.js';
import {nearest as legacyNearest} from '../../src/engine/space/sandbox.js';

// Parity gate for the view classes on the 1 cm Planck and LOD chunks. Drawn
// boxes must be exactly the stored World Mixels and match the terrain height
// field; far patches keep the working view structure; the water view builds
// the outside of the water Mixels stored in the shared World; the inspector
// reports the same hits as a sampled reference walk over the same World.

const fogScene = () => {
  const scene = new T.Scene();
  scene.fog = new T.Fog(0xc4e2ed, HAZE, RANGE);
  return scene;
};

const LOW_X = 838.4, LOW_Z = 899.2;

function installChunk(world, chunk) {
  world.install({
    chunks: chunk.layers.map(l => ({cx: chunk.cx, cy: l.cy, cz: chunk.cz, lod: chunk.lod, root: l.root})),
    mixels: chunk.mixels
  });
}

test('TerrainView draws boxes that match the stored World Mixels and the elevation field', () => {
  const world = new World();
  const field = new ElevationField();
  const builder = new TerrainChunkBuilder({field, material: world.materials.get('earth')});
  const chunk = builder.buildChunk(0, 0, 0);
  installChunk(world, chunk);
  const scene = new T.Scene();
  const overlay = new OverlayView({scene, field});
  const terrain = new TerrainView({scene, world, overlay});
  const batch = terrain.install(chunk);
  assert.ok(batch);
  assert.equal(batch.mesh.count, chunk.mixels.length);
  assert.equal(batch.mesh.count, world.mixelCount, 'the view draws exactly the stored World Mixels');

  // Every drawn box must be exactly one stored World Mixel.
  const matrix = new T.Matrix4();
  const drawn = [];
  for (let i = 0; i < batch.mesh.count; i++) {
    batch.mesh.getMatrixAt(i, matrix);
    const e = matrix.elements;
    const w = Math.round(e[0] * PER_METER), h = Math.round(e[5] * PER_METER), l = Math.round(e[10] * PER_METER);
    const x = Math.round((e[12] - e[0] / 2) * PER_METER) + chunk.x;
    const y = Math.round((e[13] - e[5] / 2) * PER_METER);
    const z = Math.round((e[14] - e[10] / 2) * PER_METER) + chunk.z;
    drawn.push(`${x},${y},${z},${w},${h},${l}`);
  }
  const stored = [...chunk.mixels].map(m => `${m.x},${m.y},${m.z},${m.w},${m.h},${m.l}`);
  assert.deepEqual(drawn.sort(), stored.sort());
  for (const m of chunk.mixels) assert.equal(world.mixels.has(m), true);

  // Box coverage of sampled Plancks equals the elevation field on the 1 cm grid.
  const boxes = [];
  for (let i = 0; i < batch.mesh.count; i++) {
    batch.mesh.getMatrixAt(i, matrix);
    const e = matrix.elements;
    boxes.push({
      x: Math.round((e[12] - e[0] / 2) * PER_METER) + chunk.x,
      y: Math.round((e[13] - e[5] / 2) * PER_METER),
      z: Math.round((e[14] - e[10] / 2) * PER_METER) + chunk.z,
      w: Math.round(e[0] * PER_METER), h: Math.round(e[5] * PER_METER), l: Math.round(e[10] * PER_METER)
    });
  }
  const covered = (x, y, z) => boxes.some(b =>
    x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h && z >= b.z && z < b.z + b.l);
  let solidSamples = 0, airSamples = 0, mismatches = 0, first = null;
  for (let lx = 0; lx < CHUNK; lx += 5) for (let lz = 0; lz < CHUNK; lz += 7) {
    const x = chunk.x + lx, z = chunk.z + lz;
    const h = chunk.heights[lx + CHUNK * lz];
    for (const y of [h - 2, h - 1, h, h + 1, -CHUNK, -LIMIT, -LIMIT + 1, LIMIT - 1]) {
      if (y < -LIMIT || y >= LIMIT) continue;
      const expected = y < h;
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

  // Periodic chunk placement matches the working view's nearest() helper.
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

  const scene = fogScene();
  const overlay = new OverlayView({scene, field: new ElevationField()});
  assert.equal(overlay.grid.value, 0);
  assert.equal(overlay.volume.value, 0);
});

test('far terrain patches keep the working structure and sample the shared field', () => {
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
    // Both sample the same world with different Planck grids (1 cm vs 10 cm):
    // heights agree within a few centimetres.
    const a = mesh.geometry.attributes.position, b = legacyMesh.geometry.attributes.position;
    let maxDiff = 0;
    for (let i = 0; i < a.count; i++) {
      assert.ok(Math.abs(a.getX(i) - b.getX(i)) < 1e-9);
      assert.ok(Math.abs(a.getZ(i) - b.getZ(i)) < 1e-9);
      const expected = field.height((x + a.getX(i)) * PER_METER, (z + a.getZ(i)) * PER_METER) / PER_METER;
      assert.ok(Math.abs(a.getY(i) - expected) < 1e-5, 'far patch vertex uses the shared field height');
      maxDiff = Math.max(maxDiff, Math.abs(a.getY(i) - b.getY(i)));
    }
    assert.ok(maxDiff <= .07, `far patch heights agree with the legacy 10 cm grid within ${maxDiff} m`);
  }

  // Flat sea-level caps for a fully wet far patch keep the working geometry.
  const water = {occupied: () => true, dirty: new Set()};
  const mesh = overlay.makePatch(0, 0);
  mesh.position.set(0, 0, 0);
  overlay.patchWater(mesh, {water});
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

test('WaterView chunk geometry draws the outside of the stored water Mixels', () => {
  const world = new World();
  const field = new ElevationField();
  const builder = new TerrainChunkBuilder({field, material: world.materials.get('earth')});
  const edge = CHUNK * 8;
  const coarse = builder.buildChunk(Math.floor(LOW_X * PER_METER / edge), Math.floor(LOW_Z * PER_METER / edge), 3);
  installChunk(world, coarse);
  const volume = new WaterVolume({world});
  const publisher = new WetChunkPublisher({world, volume});
  const mixels = publisher.publish(coarse);
  assert.ok(mixels.length > 0, 'coarse ocean chunk publishes water');

  const scene = fogScene();
  const view = new WaterView({terrain: {scene, batch() { return null; }}, water: volume});
  const geometry = view.buildChunkGeometry(coarse);
  assert.ok(geometry);
  const normal = geometry.attributes.normal;
  const position = geometry.attributes.position;
  let tops = 0, maxY = -Infinity;
  for (let i = 0; i < position.count; i++) {
    maxY = Math.max(maxY, position.getY(i));
    if (normal.getY(i) > .9) tops++;
  }
  assert.ok(maxY <= 1e-5, 'water top is at sea level');
  assert.ok(tops > 0, 'chunk geometry has top faces');
  // The geometry top matches the stored water Mixel top exactly.
  let storedTop = -Infinity;
  for (const m of mixels) storedTop = Math.max(storedTop, m.maxY);
  assert.equal(Math.round(maxY * PER_METER), storedTop, 'geometry top matches the stored water Mixel top');
  // A full 8 cm ocean chunk below sea level has only top faces, no walls.
  assert.equal(tops, position.count, 'no inner faces or walls at the streaming edge');
  // A dry chunk has no geometry.
  const dry = builder.buildChunk(0, 0, 3);
  assert.equal(new WaterView({
    terrain: {scene, batch() { return null; }},
    water: new WaterVolume({world: new World()})
  }).buildChunkGeometry(dry), null, 'dry chunk has no water surface');
});

test('Inspector reports the same hits as a sampled reference walk on the shared World', () => {
  const world = new World();
  const field = new ElevationField();
  const builder = new TerrainChunkBuilder({field, material: world.materials.get('earth')});
  const chunk = builder.buildChunk(0, 0, 0);
  installChunk(world, chunk);

  const camera = new T.PerspectiveCamera(68, 1, .035, 660);
  camera.position.set(.32, 20, .32);
  camera.rotation.set(-Math.PI / 2, 0, 0, 'YXZ');
  camera.updateMatrixWorld();
  const origin = {x: .32, y: 20, z: .32};

  function direction(ndcX, ndcY) {
    camera.updateMatrixWorld();
    const dir = camera.position.clone();
    dir.set(ndcX, ndcY, .5).unproject(camera).sub(camera.position).normalize();
    return dir;
  }

  // Exact Planck-by-Planck DDA over the shared World: the first occupied
  // Planck along the ray owns the hit Mixel.
  function referenceDDA(ndcX, ndcY) {
    const dir = direction(ndcX, ndcY);
    const ox = origin.x * PER_METER, oy = origin.y * PER_METER, oz = origin.z * PER_METER;
    const start = 4, reach = 2400;
    let t = start, ix = Math.floor(ox + dir.x * t), iy = Math.floor(oy + dir.y * t), iz = Math.floor(oz + dir.z * t);
    const sx = Math.sign(dir.x), sy = Math.sign(dir.y), sz = Math.sign(dir.z);
    const tdx = dir.x ? Math.abs(1 / dir.x) : Infinity;
    const tdy = dir.y ? Math.abs(1 / dir.y) : Infinity;
    const tdz = dir.z ? Math.abs(1 / dir.z) : Infinity;
    let tmx = dir.x > 0 ? (ix + 1 - ox) / dir.x : dir.x < 0 ? (ix - ox) / dir.x : Infinity;
    let tmy = dir.y > 0 ? (iy + 1 - oy) / dir.y : dir.y < 0 ? (iy - oy) / dir.y : Infinity;
    let tmz = dir.z > 0 ? (iz + 1 - oz) / dir.z : dir.z < 0 ? (iz - oz) / dir.z : Infinity;
    while (t < reach) {
      if (iy >= -LIMIT && iy < LIMIT) {
        const a = wrap(ix, PERIOD), c = wrap(iz, PERIOD);
        const owner = world.mixelAt(a, iy, c);
        if (owner) return {
          type: 'mixel',
          text: 'MIXEL [' + [owner.x, owner.y, owner.z].join(', ') + '] · ' +
            [owner.w, owner.h, owner.l].join(' × ') + ' P · ' + owner.w * owner.h * owner.l + ' Plancks',
          box: owner
        };
      }
      const next = Math.min(tmx, tmy, tmz);
      if (!Number.isFinite(next) || next > reach) break;
      t = next;
      if (tmx === next) { ix += sx; tmx += tdx; }
      else if (tmy === next) { iy += sy; tmy += tdy; }
      else { iz += sz; tmz += tdz; }
    }
    return {type: null, text: 'Tap nearby terrain to inspect a MIXEL'};
  }

  // Dry pass: the new Inspector reports the same Mixel as the exact DDA.
  const dryWater = {occupied: () => false, amount: () => 0};
  const dryInspector = new Inspector({world, camera, water: dryWater});
  let mixelHits = 0, misses = 0;
  for (let nx = -.02; nx <= .0201; nx += .005) for (let ny = -.02; ny <= .0201; ny += .005) {
    const legacy = referenceDDA(nx, ny);
    const hit = dryInspector.pick(nx, ny, origin);
    const text = dryInspector.inspect(nx, ny, origin);
    assert.equal(text, legacy.text, `inspect text at (${nx}, ${ny})`);
    if (legacy.type === 'mixel') {
      mixelHits++;
      assert.equal(hit.type, 'mixel');
      assert.equal(hit.material, world.materials.get('earth'));
      assert.equal(hit.mixel, legacy.box);
    } else {
      misses++;
      assert.equal(hit, null);
    }
  }
  assert.ok(mixelHits > 20, 'sampled rays hit terrain');
  assert.equal(dryInspector.inspect(0, 0.9, origin), referenceDDA(0, 0.9).text, 'sky miss text');

  // Wet pass: water is reported first for the simple-predicate sampled path.
  const wetWater = {
    occupied: (x, y, z) => y >= 1500 && y < 1510,
    amount: () => .75
  };
  function referenceWater(ndcX, ndcY) {
    const dir = direction(ndcX, ndcY);
    const worldHit = referenceDDA(ndcX, ndcY);
    let limit = 24;
    if (worldHit.type === 'mixel') {
      // Distance in metres to the first hit Planck along the ray, plus one step.
      const box = worldHit.box;
      const step = .001;
      for (let d = .04; d < 24; d += step) {
        const a = wrap(Math.floor((origin.x + dir.x * d) * PER_METER), PERIOD);
        const b = Math.floor((origin.y + dir.y * d) * PER_METER);
        const c = wrap(Math.floor((origin.z + dir.z * d) * PER_METER), PERIOD);
        if (a >= box.x && a < box.maxX && b >= box.y && b < box.maxY && c >= box.z && c < box.maxZ) {
          limit = Math.min(24, d + .035);
          break;
        }
      }
    }
    for (let d = .04; d < limit; d += .035) {
      const a = wrap(Math.floor((origin.x + dir.x * d) * PER_METER), PERIOD);
      const b = Math.floor((origin.y + dir.y * d) * PER_METER);
      const c = wrap(Math.floor((origin.z + dir.z * d) * PER_METER), PERIOD);
      if (wetWater.occupied(a, b, c))
        return {type: 'water', text: 'Water [' + [a, b, c].join(', ') + '] · ' + wetWater.amount(a, b, c)};
    }
    return worldHit;
  }
  const wetInspector = new Inspector({world, camera, water: wetWater});
  let waterHits = 0;
  for (let nx = -.02; nx <= .0201; nx += .01) for (let ny = -.02; ny <= .0201; ny += .01) {
    const legacy = referenceWater(nx, ny);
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
