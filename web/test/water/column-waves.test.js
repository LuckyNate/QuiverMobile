import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../../src/engine/core/world.js';
import {Mixel} from '../../src/engine/core/mixel.js';
import {LIMIT, PER_METER, WIDTH, ROOT, CHUNK, tileHash} from '../../src/engine/core/planck.js';
import {LiveSession} from '../../src/game/live-session.js';
import {WaterVolume} from '../../src/engine/water/water-volume.js';
import {ColumnWaveSolver, WAVE_STEP} from '../../src/engine/water/column-waves.js';

const flat = () => -100;

function poke(solver, x, z, height) {
  const i = solver.indexOf(x, z);
  assert.ok(i >= 0, `column ${x},${z} is inside the wave window`);
  solver.height[i] = height;
  solver.velocity[i] = 0;
  return i;
}

test('ColumnWaveSolver validates its options and inputs', () => {
  assert.throws(() => new ColumnWaveSolver({radius: 3}), RangeError);
  assert.throws(() => new ColumnWaveSolver({radius: 4.5}), RangeError);
  assert.throws(() => new ColumnWaveSolver({speed: 0}), RangeError);
  assert.throws(() => new ColumnWaveSolver({speed: Infinity}), RangeError);
  assert.throws(() => new ColumnWaveSolver({damping: -1}), RangeError);
  assert.throws(() => new ColumnWaveSolver({maxRise: 0}), RangeError);
  assert.throws(() => new ColumnWaveSolver({maxRise: 64}), RangeError);
  assert.throws(() => new ColumnWaveSolver({seaLevel: -LIMIT}), RangeError);
  assert.throws(() => new ColumnWaveSolver({follow: 0}), RangeError);
  assert.throws(() => new ColumnWaveSolver({follow: 30}), RangeError);
  assert.throws(() => new ColumnWaveSolver({wind: -1}), RangeError);
  assert.throws(() => new ColumnWaveSolver({gustInterval: 0}), RangeError);
  assert.throws(() => new ColumnWaveSolver({bodyPush: -1}), RangeError);

  const solver = new ColumnWaveSolver({radius: 8});
  assert.equal(solver.size, 17);
  assert.equal(solver.ready, false);
  assert.equal(solver.offset(1000, 1000), 0, 'unready solver is flat');
  assert.equal(solver.advance(1 / 60), 0, 'advance before follow does nothing');
  assert.throws(() => solver.follow(1000, 1000), TypeError);
  assert.throws(() => solver.follow(NaN, 1000, flat), TypeError);
  assert.throws(() => solver.advance(-1), RangeError);
  assert.throws(() => solver.advance(NaN), RangeError);

  solver.follow(1000, 1000, flat);
  assert.equal(solver.ready, true);
  assert.equal(solver.offset(1000, 1000), 0);
  assert.equal(solver.offset(1000 + 8, 1000), 0, 'border column is inside');
  assert.equal(solver.offset(1000 + 9, 1000), 0, 'outside the window');
  assert.equal(solver.offset(1000 - 9, 1000), 0);
  assert.equal(solver.indexOf(1000, 1000), 8 + 8 * 17);
  assert.equal(solver.indexOf(1000 + 9, 1000), -1);
});

test('ColumnWaveSolver spreads a poke symmetrically and clamps to bed and maxRise', () => {
  const solver = new ColumnWaveSolver({
    radius: 16, speed: 12, damping: 0.05, maxRise: 3, wind: 0, bodyPush: 0
  });
  solver.follow(1000, 1000, flat);
  const c = poke(solver, 1000, 1000, 8);
  solver.step(WAVE_STEP, null);
  assert.ok(solver.height[c] <= 3 + 1e-6, 'surface is clamped to maxRise');
  assert.ok(solver.height[c] > 0);

  solver.calm();
  poke(solver, 1000, 1000, 2);
  for (let n = 0; n < 14; n++) solver.step(WAVE_STEP, null);
  const n = solver.size, r = solver.radius, center = r + n * r;
  assert.ok(solver.height[center] > 0.2, 'the centre still carries the wave');
  assert.ok(Math.abs(solver.height[center + 1]) > 0.05, 'the wave spread to neighbours');
  assert.ok(Math.abs(solver.height[center + 2]) > 0.02, 'the wave spread two columns out');
  assert.ok(Math.abs(solver.height[center + 3]) > 0.01, 'the wave spread three columns out');
  assert.ok(Math.abs(solver.height[center + 3] - solver.height[center - 3]) < 1e-3,
    'the wave is symmetric around the poke');
  assert.ok(Math.abs(solver.height[center + 4] - solver.height[center - 4]) < 1e-3);
  assert.ok(Math.abs(solver.height[center + 5] - solver.height[center - 5]) < 1e-3);
  assert.equal(solver.offset(1000 + 30, 1000), 0, 'wave stays inside the window');
  assert.ok(solver.active);

  // A trough cannot go below the terrain floor.
  const shallow = new ColumnWaveSolver({
    radius: 10, speed: 12, damping: 0.2, wind: 0, bodyPush: 0
  });
  shallow.follow(2000, 2000, (x, z) => x >= 2000 ? -2 : -100);
  poke(shallow, 2000, 2000, -6);
  for (let k = 0; k < 30; k++) shallow.step(WAVE_STEP, null);
  for (let lz = 0; lz < shallow.size; lz++) for (let lx = 0; lx < shallow.size; lx++) {
    const i = lx + shallow.size * lz;
    if (!shallow.wet[i]) continue;
    assert.ok(shallow.height[i] >= shallow.floor[i] - shallow.seaLevel - 1e-6,
      'wave top stays at or above the bed');
  }

  // Dry land is a reflecting wall and never stores height.
  const coast = new ColumnWaveSolver({
    radius: 12, speed: 12, damping: 0.05, wind: 0, bodyPush: 0
  });
  coast.follow(3000, 3000, (x) => x < 3003 ? -100 : 20);
  poke(coast, 3001, 3000, 3);
  for (let k = 0; k < 40; k++) coast.step(WAVE_STEP, null);
  assert.ok(coast.wetCount < coast.size * coast.size, 'part of the window is dry land');
  assert.equal(coast.offset(3003, 3000), 0, 'dry column stays flat');
  assert.equal(coast.offset(3005, 3000), 0);
  let best = 0;
  for (let x = 2985; x < 3003; x++) for (let z = 2985; z <= 3015; z++)
    best = Math.max(best, Math.abs(coast.offset(x, z)));
  assert.ok(best > 0.2, `the wave stays on the wet side of the coast (${best})`);
});

test('ColumnWaveSolver recenters while keeping overlapping waves and decays to rest', () => {
  const solver = new ColumnWaveSolver({
    radius: 12, speed: 12, damping: 0.3, wind: 0, follow: 4, bodyPush: 0
  });
  solver.follow(4000, 4000, flat, false);
  const i = poke(solver, 4004, 4003, 2.5);
  solver.follow(4005, 4000, flat, false);
  assert.equal(solver.cx, 4005, 'the window followed the point');
  assert.ok(Math.abs(solver.offset(4004, 4003) - 2.5) < 1e-6, 'overlap keeps the wave');
  assert.equal(solver.offset(4004 - 20, 4003), 0);
  assert.equal(solver.offset(4004, 4003 - 20), 0);
  solver.follow(4050, 4000, flat, false);
  assert.equal(solver.cx, 4050);
  assert.equal(solver.offset(4004, 4003), 0, 'the old wave is outside the new window');
  assert.equal(solver.height.length, solver.size * solver.size);

  // With wind off the wave damps to rest and offsets stop changing.
  const rest = new ColumnWaveSolver({
    radius: 12, speed: 12, damping: 0.6, wind: 0, bodyPush: 0
  });
  rest.follow(-500, -500, flat);
  poke(rest, -500, -500, 3);
  for (let k = 0; k < 1200; k++) rest.step(WAVE_STEP, null);
  assert.equal(rest.active, false, 'no column keeps a visible wave');
  assert.ok(Math.abs(rest.offset(-500, -500)) < 1e-3, 'the centre damped to rest');
  assert.ok(Math.abs(rest.offset(-500 + 6, -500)) < 1e-3);
});

test('ColumnWaveSolver wind gusts are deterministic, two-sided and leave dry land alone', () => {
  const run = () => {
    const solver = new ColumnWaveSolver({
      radius: 16, wind: 6, damping: 0.35, gustInterval: 0.2, bodyPush: 0
    });
    solver.follow(5000, 5000, (x) => x < 5000 ? -100 : 20);
    for (let k = 0; k < 140; k++) {
      solver.follow(5000, 5000, flat, false);
      solver.advance(WAVE_STEP, null);
    }
    let pos = 0, neg = 0, dryMoved = 0;
    for (let lz = 0; lz < solver.size; lz++) for (let lx = 0; lx < solver.size; lx++) {
      const i = lx + solver.size * lz;
      if (!solver.wet[i]) {
        if (solver.height[i] !== 0 || solver.velocity[i] !== 0) dryMoved++;
        continue;
      }
      const h = solver.height[i];
      if (h > 0.5) pos++;
      if (h < -0.5) neg++;
    }
    return {solver, pos, neg, dryMoved};
  };
  const a = run(), b = run();
  for (let i = 0; i < a.solver.height.length; i++)
    assert.equal(a.solver.height[i], b.solver.height[i], `deterministic sample ${i}`);
  assert.equal(a.dryMoved, 0, 'dry land columns never store height');
  assert.ok(a.solver.wetCount > 0 && a.solver.wetCount < a.solver.size * a.solver.size);
  assert.ok(a.pos > 0 && a.neg > 0, `wind makes both crests (${a.pos}) and troughs (${a.neg})`);
  assert.ok(a.pos + a.neg > 10, 'wind visibly moves more than a few columns');
  assert.ok(a.solver.time > 2);
});

test('ColumnWaveSolver body push makes a trough under the body, a rim and a bow wave', () => {
  const make = () => {
    const solver = new ColumnWaveSolver({
      radius: 16, speed: 12, damping: 0.2, wind: 0, bodyPush: 180
    });
    solver.follow(6000, 6000, flat);
    return solver;
  };
  const body = {x: 6000, z: 6000, feet: -50, radius: 2.5, vx: 0, vz: 0, vy: 0};
  const idle = make();
  idle.step(WAVE_STEP, body);
  assert.ok(idle.velocity[idle.indexOf(6000, 6000)] < 0, 'water is pushed down under the body');
  assert.ok(idle.velocity[idle.indexOf(6004, 6000)] > 0, 'a rim just outside is lifted');

  // A body above the sea does not touch the waves.
  const high = make();
  high.step(WAVE_STEP, {...body, feet: 20});
  for (let i = 0; i < high.height.length; i++) {
    assert.equal(high.height[i], 0);
    assert.equal(high.velocity[i], 0);
  }

  // A moving body raises a bow wave in the direction of travel.
  const moving = make();
  const run = {x: 6000, z: 6000, feet: -50, radius: 2.5, vx: 60, vz: 0, vy: 0};
  moving.step(WAVE_STEP, run);
  assert.ok(moving.velocity[moving.indexOf(6003, 6000)] > 0, 'the bow wave lifts water ahead');
  assert.ok(moving.velocity[moving.indexOf(6003, 6000)] > idle.velocity[idle.indexOf(6003, 6000)],
    'the bow wave is stronger than the idle rim');
  for (let k = 0; k < 20; k++) moving.step(WAVE_STEP, run);
  assert.ok(moving.active, 'the kayak body leaves a wake');

  // Push is scaled by horizontal speed, so standing still wakes less.
  const still = make(), fast = make();
  for (let k = 0; k < 10; k++) {
    still.step(WAVE_STEP, body);
    fast.step(WAVE_STEP, run);
  }
  const energy = s => s.velocity.reduce((n, v) => n + Math.abs(v), 0);
  assert.ok(energy(fast) > energy(still), 'moving faster pushes harder');
});

test('ColumnWaveSolver calm clears heights and velocities and keeps the floors', () => {
  const solver = new ColumnWaveSolver({radius: 8, wind: 0, bodyPush: 0});
  solver.follow(7000, 7000, flat);
  poke(solver, 7002, 7001, 3);
  solver.step(WAVE_STEP, null);
  assert.ok(solver.active);
  const floors = solver.floor.slice();
  solver.calm();
  assert.equal(solver.active, false);
  assert.deepEqual(solver.floor, floors);
  for (let i = 0; i < solver.height.length; i++) {
    assert.equal(solver.height[i], 0);
    assert.equal(solver.velocity[i], 0);
  }
  assert.equal(solver.offset(7002, 7001), 0);
  assert.equal(solver.wetCount, solver.size * solver.size, 'wet columns are still known');
});

test('WaterVolume rounds wave offsets to whole wet Plancks and respects bed, sea and land', () => {
  const world = new World();
  const earth = world.materials.get('earth');
  world.addMixel(new Mixel(0, -30, 0, 4, 10, 4, earth));   // floor -20
  world.addMixel(new Mixel(4, -30, 0, 4, 10, 4, earth));   // floor -20
  world.addMixel(new Mixel(8, -30, 0, 4, 40, 4, earth));   // floor 10 (land)
  const offsets = new Map([
    [0, 3.4], [1, 0.4], [2, -0.6], [3, -3], [4, -30], [5, 4.6], [8, 6]
  ]);
  const wave = {
    offset(x, z) {
      if (x >= 0 && x < 9 && z >= 0 && z < 4) return offsets.get(x) ?? 0;
      return 0;
    }
  };
  const volume = new WaterVolume({world, wave});
  assert.equal(volume.surface(0, 0), 3, '3.4 rounds up to a +3 Planck top');
  assert.equal(volume.surface(1, 0), 0, '0.4 rounds back to sea level');
  assert.equal(volume.surface(2, 0), -1, '-0.6 rounds to a -1 trough top');
  assert.equal(volume.surface(3, 0), -3, '-3 lowers the top three Plancks');
  assert.equal(volume.surface(4, 0), -20, 'a trough never drops below the bed');
  assert.equal(volume.surface(5, 0), 5, 'a crest raises the top above sea level');
  assert.equal(volume.surface(8, 0), 10, 'land above sea level stays dry');
  assert.equal(volume.surface(12, 0), -LIMIT, 'an empty column stays empty');

  // amount and occupied follow the quantized top.
  assert.equal(volume.amount(0, 2, 0), 1);
  assert.equal(volume.amount(0, 3, 0), 0);
  assert.equal(volume.occupied(0, 2, 0), true);
  assert.equal(volume.amount(2, -2, 0), 1, 'column y=-2 is still wet under a -1 top');
  assert.equal(volume.amount(2, -1, 0), 0, 'the top Planck is exclusive');
  assert.equal(volume.amount(3, -3, 0), 0);
  assert.equal(volume.amount(3, -4, 0), 1, 'a -3 trough keeps water below its top');
  assert.equal(volume.occupied(4, -20, 0), false, 'a trough down to the bed is dry');
  assert.equal(volume.occupied(5, 4, 0), true, 'a crest adds full wet Plancks above sea level');
  assert.equal(volume.occupied(5, 5, 0), false);
  assert.equal(volume.occupied(8, 5, 0), false, 'land is never flooded by waves');
  assert.equal(volume.amount(12, -5, 0), 0);
  assert.deepEqual(volume.column(2, 0), {floor: -20, surface: -1});
  assert.deepEqual(volume.column(5, 0), {floor: -20, surface: 5});
  assert.equal(volume.baseline(5, 4, 0), 0, 'baseline ignores the wave');
  assert.equal(volume.baseline(5, -1, 0), 1);

  // Zero offset and no wave solver both keep the flat baseline.
  const flatWave = new WaterVolume({world, wave: {offset: () => 0}});
  assert.equal(flatWave.surface(0, 0), 0);
  assert.equal(flatWave.amount(0, -1, 0), 1);
  assert.equal(flatWave.amount(0, 0, 0), 0);
  const plain = new WaterVolume({world});
  assert.equal(plain.surface(2, 0), 0);
  assert.equal(plain.amount(2, -1, 0), 1);
  assert.throws(() => new WaterVolume({world, wave: {}}), TypeError);
});

// Deep ocean world point: the terrain bed is about 11 m below sea level.
const lowCenter = {x: 838.4, z: 899.2};

/** Stream a session around lowCenter until its load circle is complete. */
function lowSession(wave, budget = 4) {
  const session = new LiveSession({budget, wave});
  for (let n = 0; n < 200 && (n === 0 || session.streamer.pendingCount); n++)
    session.update(lowCenter.x, lowCenter.z);
  session.takeChanges();
  return session;
}

test('LiveSession stepWater publishes quantized wave Mixels and restores sea level', () => {
  const solver = new ColumnWaveSolver({wind: 0, bodyPush: 0});
  const session = lowSession(solver);
  const px = Math.floor(lowCenter.x * PER_METER), pz = Math.floor(lowCenter.z * PER_METER);
  const chunk = session.streamer.chunkAt(px, pz);
  assert.equal(chunk.edge, CHUNK, 'the chunk under the player is a full-resolution 10 m chunk');
  const id = chunk.key;
  const record = session.publisher.published.get(id);
  const mixels = record.mixels;
  const flatCount = mixels.length;
  const terrainMixels = [...session.streamer.chunks.values()]
    .reduce((n, c) => n + c.mixels.length, 0);
  const earth = session.world.materials.get('earth');
  const water = session.world.materials.get('water');
  assert.equal(session.world.materialAt(px, 0, pz), null, 'sea level is dry at rest');

  // Position the wave window on the column, then poke its centre column.
  const at = {x: px, z: pz, feet: -500, radius: 25, vx: 0, vz: 0, vy: 0};
  session.stepWater(WAVE_STEP, at);
  const i = session.wave.indexOf(px, pz);
  assert.ok(i >= 0);
  session.wave.height[i] = 4;
  session.wave.velocity[i] = 0;
  session.volume.dirty.clear();
  const changed = session.stepWater(0.05, at);
  assert.ok(changed >= 1, 'the wave chunks are refreshed');
  assert.equal(record.mixels, mixels, 'the published Mixel array identity is stable');
  assert.equal(session.publisher.published.get(id).mixels, mixels);
  assert.equal(session.volume.dirty.has(id), true);
  const raised = session.volume.surface(px, pz);
  assert.ok(raised > 0, `wave raised the surface (${raised})`);
  assert.equal(session.world.topOccupiedAt(px, pz), raised - 1, 'shared World top matches the wave');
  assert.equal(session.world.topSolidAt(px, pz), session.volume.floor(px, pz) - 1,
    'physical ground is still under water');
  for (let y = session.volume.floor(px, pz); y <= raised + 1; y++) {
    if (y < raised) assert.equal(session.world.materialAt(px, y, pz), water);
    else assert.equal(session.world.occupiedAt(px, y, pz), false);
  }
  assert.equal(session.world.materialAt(px, session.volume.floor(px, pz) - 1, pz), earth);
  assert.equal(session.world.mixelCount, terrainMixels + session.publisher.mixelCount);

  // Sampled columns across the 10 m chunk match the volume's integer tops.
  for (let lz = 1; lz < CHUNK; lz += 97) for (let lx = 2; lx < CHUNK; lx += 89) {
    const x = chunk.x + lx, z = chunk.z + lz;
    const top = session.volume.surface(x, z);
    assert.equal(session.world.topOccupiedAt(x, z), top - 1, `top at ${x},${z}`);
  }

  // Calm the solver: the next publish drops the crest back to flat sea level.
  session.wave.calm();
  session.volume.dirty.clear();
  session.stepWater(0.05, at);
  assert.equal(session.volume.dirty.has(id), true);
  assert.equal(session.volume.surface(px, pz), 0);
  assert.equal(session.world.topOccupiedAt(px, pz), -1, 'water top returns to -1');
  assert.equal(session.world.materialAt(px, 0, pz), null, 'raised Planck is cleared');
  assert.equal(record.mixels, mixels);
  assert.equal(mixels.length, flatCount, 'flat Mixels are restored exactly');
  assert.equal(session.world.mixelCount, terrainMixels + session.publisher.mixelCount);
  assert.equal(session.world.topSolidAt(px, pz), session.volume.floor(px, pz) - 1);
  assert.equal(session.world.occupiedAt(px, session.volume.floor(px, pz), pz), true);

  // No wave changes means no dirty chunk and no World churn on the next publish.
  session.volume.dirty.clear();
  assert.equal(session.stepWater(0.05, at), 0);
  assert.equal(session.volume.dirty.size, 0);
  session.publisher.dispose();
});

test('LiveSession stepWater excites waves with the player body wake and skips dry land', () => {
  const solver = new ColumnWaveSolver({wind: 0});
  const session = lowSession(solver);
  const px = Math.floor(lowCenter.x * PER_METER), pz = Math.floor(lowCenter.z * PER_METER);
  const chunk = session.streamer.chunkAt(px, pz);
  const id = chunk.key;
  const body = {x: px - 10, z: pz, feet: -500, radius: 25, vx: 60, vz: 0, vy: 0};
  let dirty = false;
  for (let f = 0; f < 24; f++) {
    body.x = px - 10 + f;
    session.volume.dirty.clear();
    session.stepWater(1 / 60, body);
    if (session.volume.dirty.has(id)) dirty = true;
  }
  assert.ok(solver.active, 'the moving body leaves a wake');
  assert.ok(dirty, 'the wake was published to the shared chunk');
  let waveColumns = 0;
  for (let lz = 0; lz < CHUNK; lz += 25) for (let lx = 0; lx < CHUNK; lx += 25) {
    if (session.volume.surface(chunk.x + lx, chunk.z + lz) !== 0) waveColumns++;
  }
  assert.ok(waveColumns > 0, 'quantized wave tops are visible in the chunk');
  assert.equal(session.world.topSolidAt(px, pz), session.volume.floor(px, pz) - 1,
    'the wake never changes the ground');

  // On dry land the same step publishes no water Mixels.
  const home = new LiveSession({budget: 4, wave: new ColumnWaveSolver({wind: 0})});
  home.home();
  home.takeChanges();
  home.volume.dirty.clear();
  const homePx = Math.floor(home.player.x * PER_METER);
  for (let f = 0; f < 12; f++) home.stepWater(1 / 60, {
    x: homePx, z: homePx, feet: home.player.y * PER_METER - 165, radius: 25, vx: 60, vz: 0
  });
  assert.equal(home.wave.wetCount, 0);
  assert.equal(home.volume.dirty.size, 0, 'no wave refresh on dry land');
  assert.equal(home.publisher.mixelCount, 0);
});
