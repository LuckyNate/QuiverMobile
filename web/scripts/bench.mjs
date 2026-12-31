/**
 * Fixed test scene benchmark for the base layer: one floor, two walls, one
 * body bouncing between the walls under gravity. Prints time per physics
 * step and the collision count, with no drawing.
 */
import { OccupancyStore } from '../src/base/OccupancyStore.js';
import { PhysicsWorld, createBody } from '../src/base/PhysicsWorld.js';

const store = new OccupancyStore();
const started = performance.now();
for (let z = -40; z < 120; z++) {
  for (let x = -10; x < 210; x++) {
    for (let y = 0; y < 3; y++) store.setFull(x, y, z, 0x6e9c47, 180);
  }
}
for (const wallX of [50, 146]) {
  for (let z = 20; z < 80; z++) {
    for (let y = 3; y < 43; y++) {
      for (let x = wallX; x < wallX + 3; x++) store.setFull(x, y, z, 0x8a9098, 200);
    }
  }
}
const builtMs = performance.now() - started;

const physics = new PhysicsWorld(store);
const body = createBody({ x: 0.6, y: 1.2, z: 0.5, hx: 0.3, hy: 0.4, hz: 0.3, vx: 4, vy: 0, vz: 0.6 });
physics.addBody(body);

const STEPS = 600;
let collisions = 0;
let stepMs = 0;
let coarse = 0;
let exact = 0;
const stepStarted = performance.now();
for (let i = 0; i < STEPS; i++) {
  body.vy -= 9.8 / 60;
  body.vy = Math.max(body.vy, -40);
  const events = physics.step(1 / 60);
  collisions += events.length;
  coarse += physics.stats.coarse;
  exact += physics.stats.exact;
  for (const event of events) {
    if (event.axis === 'x') body.vx = -body.vx;
    if (event.axis === 'z') body.vz = -body.vz;
  }
}
stepMs = performance.now() - stepStarted;

console.log(`scene: ${store.fullCount.toLocaleString()} boxels, ${store.pageCount} pages, built in ${builtMs.toFixed(1)} ms`);
console.log(`steps: ${STEPS}, avg ${(stepMs / STEPS).toFixed(4)} ms/step, total ${stepMs.toFixed(2)} ms`);
console.log(`collisions: ${collisions}, coarse candidates: ${coarse}, AABB tests: ${exact}`);
