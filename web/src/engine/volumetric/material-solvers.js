/**
 * MaterialSolvers — water, sand and mud behaviour on the shared store.
 *
 * A solver step works on a bounded exact region: occupancy inside the
 * region is read from the store, water and sand cells evolve on a dense
 * patch grid (water falls and spreads, sand falls, slides and displaces
 * water by paired swaps; mud is cohesive and stays at rest), and every
 * changed cell is committed atomically as rebuilt exact Mixels. Static
 * materials are never touched; movable extents crossing the region
 * boundary keep their outside remainder exactly. Region bounds act as the
 * patch walls, so a region plus its halo defines the exchange boundary.
 *
 * Conservation is exact: every move relocates one Planck cell, so water
 * and sand cell counts before and after a step are identical.
 */

import {
  MATERIAL_AIR, MATERIAL_WATER, MATERIAL_SAND, MATERIAL_MUD, MATERIAL_SWAMP_MUD, FLUIDS
} from './constants.js';
import {Mixel, cutMixel} from './mixel.js';

function failType(message) {
  throw new TypeError(message);
}
function failRange(message) {
  throw new RangeError(message);
}

const MOVABLE = new Set([MATERIAL_WATER, MATERIAL_SAND]);
const DIRS = Object.freeze([[1, 0], [-1, 0], [0, 1], [0, -1]]);
const SLEEP_LIMIT = Math.max(FLUIDS.WATER_SLEEP_STEPS, FLUIDS.SAND_REST_STEPS, FLUIDS.MUD_SETTLE_STEPS);

function normalizeBounds(bounds) {
  const b = bounds && bounds.bounds ? bounds.bounds : bounds;
  if (!b || !b.min || !b.max) failType('MaterialSolvers needs bounds');
  const minX = b.min.x, minY = b.min.y, minZ = b.min.z;
  const maxX = b.max.x, maxY = b.max.y, maxZ = b.max.z;
  for (const v of [minX, minY, minZ, maxX, maxY, maxZ])
    if (!Number.isInteger(v)) failType('Region bounds must be integer Plancks');
  const nx = maxX - minX, ny = maxY - minY, nz = maxZ - minZ;
  if (nx <= 0 || ny <= 0 || nz <= 0) failRange('Region bounds must have positive size');
  const volume = nx * ny * nz;
  if (volume > FLUIDS.FLUID_SOLVER_MAX_VOLUME_PLANCKS)
    failRange('Material solver region exceeds FLUID_SOLVER_MAX_VOLUME_PLANCKS');
  return {minX, minY, minZ, maxX, maxY, maxZ, nx, ny, nz, volume};
}

function frozenResult(result) {
  return Object.freeze({...result, bounds: Object.freeze(result.bounds)});
}

export class MaterialSolvers {
  constructor({store, budget = FLUIDS.FLUID_MAX_MOVES_PER_STEP, merge = true} = {}) {
    if (!store || !(store.mixels instanceof Map) || typeof store.commitBatch !== 'function' ||
        !store.index || typeof store.index.extentsIn !== 'function')
      failType('MaterialSolvers needs a WorldStore');
    if (!Number.isInteger(budget) || budget < 1)
      failRange('MaterialSolvers budget must be a positive integer');
    this.store = store;
    this.budget = budget;
    this.merge = Boolean(merge);
    this.time = 0;
    this.steps = 0;
    this.sleepSteps = 0;
    this.sleeping = false;
    this.lastResult = null;
  }

  /** Wake a sleeping patch (contact, changed boundaries or forces). */
  wake() {
    this.sleepSteps = 0;
    this.sleeping = false;
  }

  isSleeping() {
    return this.sleeping;
  }

  _grid(region) {
    const {minX, minY, minZ, maxX, maxY, maxZ, nx, ny, nz} = region;
    const grid = new Int16Array(region.volume);
    const regionPrism = {x: minX, y: minY, z: minZ, w: nx, h: ny, l: nz};
    const regionBounds = {
      min: {x: minX, y: minY, z: minZ},
      max: {x: maxX, y: maxY, z: maxZ}
    };
    for (const extent of this.store.index.extentsIn(regionBounds)) {
      if (extent.material === MATERIAL_AIR) continue;
      const b = extent.bounds;
      const x0 = Math.max(b.min.x, minX), x1 = Math.min(b.max.x, maxX);
      const y0 = Math.max(b.min.y, minY), y1 = Math.min(b.max.y, maxY);
      const z0 = Math.max(b.min.z, minZ), z1 = Math.min(b.max.z, maxZ);
      for (let y = y0; y < y1; y++) {
        const ly = y - minY;
        for (let z = z0; z < z1; z++) {
          const row = (ly * nz + (z - minZ)) * nx;
          for (let x = x0; x < x1; x++) grid[row + (x - minX)] = extent.material;
        }
      }
    }
    return {grid, regionPrism, regionBounds};
  }

  _simulate(grid, region, budget) {
    const {nx, ny, nz} = region;
    const plane = nx * nz;
    const moved = new Uint8Array(region.volume);
    let moves = 0;

    // Water pass: gravity, then lateral spreading over supported cells.
    for (let ly = 0; ly < ny && moves < budget; ly++) {
      for (let lz = 0; lz < nz && moves < budget; lz++) {
        for (let lx = 0; lx < nx && moves < budget; lx++) {
          const idx = lx + nx * (lz + nz * ly);
          if (grid[idx] !== MATERIAL_WATER || moved[idx]) continue;
          let down = -1;
          if (ly > 0) {
            down = idx - plane;
            const below = grid[down];
            if (below === MATERIAL_AIR) {
              grid[idx] = MATERIAL_AIR;
              grid[down] = MATERIAL_WATER;
              moved[idx] = 1;
              moved[down] = 1;
              moves++;
              continue;
            }
          }
          // Surface flow and leveling: the top cell of a column moves to a
          // supported empty cell in a neighbour column that is strictly
          // lower. Every such move lowers the cell, so flow always settles
          // into flat layers and never sloshes.
          if (ly === 0) continue;
          if (ly + 1 < ny && grid[idx + plane] === MATERIAL_WATER) continue;
          const start = (lx * 3 + ly * 5 + lz * 7 + this.steps) & 3;
          let bestIdx = -1, bestY = ly;
          for (let k = 0; k < 4; k++) {
            const dir = DIRS[(k + start) & 3];
            const maxD = dir[0] !== 0 ? nx : nz;
            for (let d = 1; d < maxD; d++) {
              const tx = lx + dir[0] * d, tz = lz + dir[1] * d;
              if (tx < 0 || tx >= nx || tz < 0 || tz >= nz) break;
              // Highest occupied cell below the source level in this column.
              let top = -1;
              for (let yy = ly - 1; yy >= 0; yy--) {
                const cIdx = tx + nx * (tz + nz * yy);
                if (grid[cIdx] !== MATERIAL_AIR) { top = yy; break; }
              }
              const placeY = top + 1;
              if (placeY >= bestY) continue;
              const pIdx = tx + nx * (tz + nz * placeY);
              if (moved[pIdx] || grid[pIdx] !== MATERIAL_AIR) continue;
              // Supported by the cell below or by the patch floor.
              if (placeY > 0 && grid[pIdx - plane] === MATERIAL_AIR) continue;
              bestIdx = pIdx;
              bestY = placeY;
            }
          }
          if (bestIdx >= 0) {
            grid[idx] = MATERIAL_AIR;
            grid[bestIdx] = MATERIAL_WATER;
            moved[idx] = 1;
            moved[bestIdx] = 1;
            moves++;
          }
        }
      }
    }

    // Sand pass: fall, displace water, slide diagonally when supported.
    for (let ly = 0; ly < ny && moves < budget; ly++) {
      for (let lz = 0; lz < nz && moves < budget; lz++) {
        for (let lx = 0; lx < nx && moves < budget; lx++) {
          const idx = lx + nx * (lz + nz * ly);
          if (grid[idx] !== MATERIAL_SAND || moved[idx]) continue;
          if (ly > 0) {
            const down = idx - plane;
            const below = grid[down];
            if (below === MATERIAL_AIR) {
              grid[idx] = MATERIAL_AIR;
              grid[down] = MATERIAL_SAND;
              moved[idx] = 1;
              moved[down] = 1;
              moves++;
              continue;
            }
            if (below === MATERIAL_WATER) {
              // Paired displacement: sand falls, the water cell rises.
              grid[down] = MATERIAL_SAND;
              grid[idx] = MATERIAL_WATER;
              moved[down] = 1;
              moved[idx] = 1;
              moves++;
              continue;
            }
          }
          if (ly === 0) continue;
          const start = (lx * 5 + ly * 3 + lz * 7 + this.steps) & 3;
          for (let k = 0; k < 4; k++) {
            const dir = DIRS[(k + start) & 3];
            const tx = lx + dir[0], tz = lz + dir[1];
            if (tx < 0 || tx >= nx || tz < 0 || tz >= nz) continue;
            const sideIdx = tx + nx * (tz + nz * ly);
            const sideMat = grid[sideIdx];
            if (sideMat !== MATERIAL_AIR && sideMat !== MATERIAL_WATER) continue;
            const tIdx = tx + nx * (tz + nz * (ly - 1));
            if (moved[tIdx]) continue;
            const targetMat = grid[tIdx];
            if (targetMat === MATERIAL_AIR) {
              grid[idx] = MATERIAL_AIR;
              grid[tIdx] = MATERIAL_SAND;
              moved[idx] = 1;
              moved[tIdx] = 1;
              moves++;
              break;
            }
            if (targetMat === MATERIAL_WATER) {
              grid[tIdx] = MATERIAL_SAND;
              grid[idx] = MATERIAL_WATER;
              moved[idx] = 1;
              moved[tIdx] = 1;
              moves++;
              break;
            }
          }
        }
      }
    }

    // Mud (MATERIAL_MUD, MATERIAL_SWAMP_MUD) is cohesive and stays at rest.
    void MATERIAL_MUD;
    void MATERIAL_SWAMP_MUD;
    return moves;
  }

  _counts(grid, region, material) {
    let count = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === material) count++;
    return count;
  }

  _packMaterial(grid, material, region, additions) {
    const {minX, minY, minZ, nx, ny, nz} = region;
    const used = new Uint8Array(region.volume);
    for (let ly = 0; ly < ny; ly++) {
      for (let lz = 0; lz < nz; lz++) {
        for (let lx = 0; lx < nx; lx++) {
          const idx = lx + nx * (lz + nz * ly);
          if (used[idx] || grid[idx] !== material) continue;
          let w = 1;
          while (lx + w < nx) {
            const j = idx + w;
            if (used[j] || grid[j] !== material) break;
            w++;
          }
          let l = 1;
          growZ: while (lz + l < nz) {
            for (let dx = 0; dx < w; dx++) {
              const j = (lx + dx) + nx * ((lz + l) + nz * ly);
              if (used[j] || grid[j] !== material) break growZ;
            }
            l++;
          }
          let h = 1;
          growY: while (ly + h < ny) {
            for (let dz = 0; dz < l; dz++) {
              for (let dx = 0; dx < w; dx++) {
                const j = (lx + dx) + nx * ((lz + dz) + nz * (ly + h));
                if (used[j] || grid[j] !== material) break growY;
              }
            }
            h++;
          }
          for (let dy = 0; dy < h; dy++) {
            for (let dz = 0; dz < l; dz++) {
              for (let dx = 0; dx < w; dx++) {
                const j = (lx + dx) + nx * ((lz + dz) + nz * (ly + dy));
                used[j] = 1;
              }
            }
          }
          additions.push(new Mixel(minX + lx, minY + ly, minZ + lz, w, h, l, material, null));
        }
      }
    }
  }

  /**
   * Advance one solver step over a bounded region.
   * @param {{min:{x,y,z}, max:{x,y,z}}} bounds integer Planck bounds
   * @param {number} dt seconds (metadata for the solver clock)
   */
  step(bounds, dt = FLUIDS.WATER_FIXED_STEP) {
    const region = normalizeBounds(bounds);
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt < 0)
      failRange('MaterialSolvers step needs a finite non-negative dt');
    const boundsKey = Object.freeze({
      min: Object.freeze({x: region.minX, y: region.minY, z: region.minZ}),
      max: Object.freeze({x: region.maxX, y: region.maxY, z: region.maxZ})
    });
    if (this.sleeping) {
      const sleepingResult = frozenResult({
        changed: false, moves: 0, sleeping: true,
        bounds: boundsKey, steps: this.steps, time: this.time
      });
      this.lastResult = sleepingResult;
      return sleepingResult;
    }
    this.time += dt;
    this.steps++;
    const {grid, regionPrism, regionBounds} = this._grid(region);
    const waterBefore = this._counts(grid, region, MATERIAL_WATER);
    const sandBefore = this._counts(grid, region, MATERIAL_SAND);
    const moves = this._simulate(grid, region, this.budget);
    const waterCells = this._counts(grid, region, MATERIAL_WATER);
    const sandCells = this._counts(grid, region, MATERIAL_SAND);
    if (waterCells !== waterBefore || sandCells !== sandBefore)
      throw new Error('MaterialSolvers conservation check failed');

    let changed = false;
    if (moves > 0) {
      const removals = [];
      const additions = [];
      for (const extent of this.store.index.extentsIn(regionBounds)) {
        if (!MOVABLE.has(extent.material)) continue;
        const id = this.store.mixelIds.get(extent);
        if (id === undefined) continue;
        removals.push(id);
        const remainder = cutMixel(extent, regionPrism);
        for (const piece of remainder) additions.push(piece);
      }
      this._packMaterial(grid, MATERIAL_WATER, region, additions);
      this._packMaterial(grid, MATERIAL_SAND, region, additions);
      const committed = this.store.commitBatch({removals, additions});
      if (this.merge) {
        for (const id of committed.ids) {
          if (this.store.mixels.has(id)) this.store.mergeNeighbors(id);
        }
      }
      changed = true;
      this.sleepSteps = 0;
      this.sleeping = false;
    } else {
      this.sleepSteps++;
      if (this.sleepSteps >= SLEEP_LIMIT) this.sleeping = true;
    }
    const result = frozenResult({
      changed, moves, sleeping: this.sleeping, bounds: boundsKey,
      steps: this.steps, time: this.time,
      waterCells, sandCells,
      waterVolumePL: waterCells, sandVolumePL: sandCells
    });
    this.lastResult = result;
    return result;
  }

  /** Step until a step makes no change or maxSteps is reached. */
  settle(bounds, {maxSteps = 64, dt = FLUIDS.WATER_FIXED_STEP} = {}) {
    if (!Number.isInteger(maxSteps) || maxSteps < 1)
      failRange('settle maxSteps must be a positive integer');
    let result = null;
    for (let i = 0; i < maxSteps; i++) {
      result = this.step(bounds, dt);
      if (!result.changed) break;
    }
    return result;
  }
}
