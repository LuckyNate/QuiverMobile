/**
 * EngineRuntime — the live v0.2.0 world loop that ties the engine modules
 * together for the app and tests:
 *
 *   exact streamer (level-4 regions around the player, water included) and
 *   the authoritative WorldStore for physics, objects and dynamic edits
 *   adaptive LodView presentation cache (60 m view, water included) whose
 *   coarse chunks match the generator, with a small hole at the companion
 *   companion exact occupancy rendered as merged 4 cm voxel cubes in the
 *   same flat scene tree as the LOD chunks
 *   SoftwareRenderer (day/night, weather, haze, water, underwater, grain)
 *   Player on exact occupancy; companion moved by validated transactions
 *
 * Per frame it consumes input, steps the player, streams exact regions,
 * updates the LOD cache, rebuilds the scene only when an input revision
 * changes, moves the companion, updates weather and lighting, then lets the
 * caller render the latest coherent world.
 */

import {
  GENERATION, RENDERING, SPATIAL, SIMULATION, PLAYER, OBJECT, MATERIAL_WATER
} from './constants.js';
import {TerrainGenerator} from './terrain-generator.js';
import {WorldStore} from './world-store.js';
import {SpatialQuery} from './spatial-query.js';
import {RegionStreamer} from './region-streamer.js';
import {LodView} from './lod-view.js';
import {SceneTreeBuilder} from './scene.js';
import {SoftwareRenderer} from './software-renderer.js';
import {Player} from './player.js';
import {WorldTransaction} from './world-transaction.js';
import {ObjectOccupancy} from './object-occupancy.js';
import {Profiler} from './profiler.js';
import {WeatherState, phaseAt, dayNightState, clockAt} from './visuals.js';
import {floorDiv} from './spatial-address.js';
import {Mixel, cutMixel, boundsIntersect} from './mixel.js';
import {voxelizePlayerBody, buildBodyRenderTree} from './player-body.js';

const P = SPATIAL.PLANCK_METRES;
const BODY_HEIGHT_PLANCKS = Math.round((PLAYER.PLAYER_EYE_METRES + PLAYER.PLAYER_HEAD_METRES) / P);
const FOCUS_Y_OFFSET = Math.floor(BODY_HEIGHT_PLANCKS / 2);
const HALF_PLANCKS = Math.max(1, Math.round(PLAYER.PLAYER_FOOT_RADIUS_METRES / P));
const COMPANION_CELL = 4; // 4 cm presentation cubes for the exact companion
const COMPANION_CELL_LEVEL = 2;
const LOD_LEAF_EDGE = 2 ** (GENERATION.LOD_MIN_CELL_LEVEL + Math.log2(GENERATION.LOD_CELLS_PER_CHUNK));
const EXACT_PAD = 7;
const OBJECT_SPEED_PLANCKS = Math.max(1, Math.round(OBJECT.OBJECT_STEP_METRES / P * 3));
const ARRIVE_PLANCKS = Math.max(1, Math.round(OBJECT.OBJECT_ARRIVE_METRES / P));
const HARD_MAX_DT = SIMULATION.SIM_FRAME_MAX_DT;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function containsBox(outer, inner) {
  return inner.min.x >= outer.min.x && inner.min.y >= outer.min.y && inner.min.z >= outer.min.z &&
    inner.max.x <= outer.max.x && inner.max.y <= outer.max.y && inner.max.z <= outer.max.z;
}

function partBounds(parts) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const part of parts) {
    if (part.x < minX) minX = part.x;
    if (part.y < minY) minY = part.y;
    if (part.z < minZ) minZ = part.z;
    if (part.x + part.w > maxX) maxX = part.x + part.w;
    if (part.y + part.h > maxY) maxY = part.y + part.h;
    if (part.z + part.l > maxZ) maxZ = part.z + part.l;
  }
  return {minX, minY, minZ, maxX, maxY, maxZ};
}

export class EngineRuntime {
  /**
   * @param {{phase?: number|null, now?: () => number, companion?: boolean}} options
   *   phase fixes the day/night phase (tests); null follows the real clock.
   */
  constructor({phase = null, now = null, companion = true} = {}) {
    if (phase !== null && (typeof phase !== 'number' || !Number.isFinite(phase)))
      throw new TypeError('EngineRuntime phase must be a finite number or null');
    this.fixedPhase = phase === null ? null : ((phase % 1) + 1) % 1;
    this.now = now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.store = new WorldStore();
    this.generator = new TerrainGenerator({
      includeWater: true,
      regionLevel: GENERATION.EXACT_REGION_LEVEL
    });
    this.exactGenerator = this.generator;
    this.query = new SpatialQuery(this.store, {ensure: bounds => this.ensureExact(bounds)});
    this.exact = new RegionStreamer({
      store: this.store,
      generator: this.exactGenerator,
      window: GENERATION.EXACT_WINDOW,
      verticalWindow: GENERATION.EXACT_VERTICAL_WINDOW,
      budget: GENERATION.EXACT_BUDGET,
      cacheLimit: GENERATION.EXACT_CACHE,
      leafLevel: GENERATION.EXACT_LEAF_LEVEL,
      hierarchy: false
    });
    this.lod = new LodView({generator: this.generator});
    this.sceneBuilder = new SceneTreeBuilder();
    this.renderer = new SoftwareRenderer();
    this.profiler = new Profiler({now: this.now});
    this.weather = new WeatherState();
    this.weatherTarget = Object.freeze({rain: 0, snow: 0, fireflies: 0, pollen: 0});
    this.weatherTimer = 0;
    this.aspect = 2;
    this.samplingHeight = RENDERING.SOFTWARE_SAMPLING_SIZES[RENDERING.SOFTWARE_SAMPLING_SIZE_DEFAULT] / 2;
    this.scene = null;
    this.sceneKey = null;
    this.sceneStoreRevision = -1;
    this.sceneStoreRebuiltAt = -1e9;
    this.lodVersion = -1;
    this.exactVersion = -1;
    this.lastStats = null;
    this.updates = 0;
    this.frames = 0;
    this._ensuredBox = null;
    this._companionCacheKey = null;
    this._companionNodes = Object.freeze([]);
    this._companionHole = null;
    this.playerBodyIds = [];
    this.playerBody = null;
    this._playerBodyKey = null;

    const homeWx = Math.floor(GENERATION.HOME_X / P);
    const homeWz = Math.floor(GENERATION.HOME_Z / P);
    const homeTop = this._groundTopAt(homeWx, homeWz, HALF_PLANCKS);
    this.home = Object.freeze({
      x: homeWx * P,
      y: homeTop * P,
      z: homeWz * P,
      yaw: GENERATION.HOME_YAW,
      pitch: GENERATION.HOME_PITCH
    });
    this.player = new Player({
      query: this.query,
      position: {x: this.home.x, y: this.home.y, z: this.home.z},
      yaw: this.home.yaw,
      pitch: this.home.pitch,
      ignoreOwner: 'player'
    });
    this.transaction = new WorldTransaction({store: this.store, query: this.query});
    this.playerOccupancy = new ObjectOccupancy({owner: 'player', parts: OBJECT.OBJECT_PLAYER_PARTS});
    this.bodyYaw = this.home.yaw;
    this._bodyYawKey = null;
    this._bodyLocal = null;
    this._bodyRoot = null;
    this.cameraPosition = null;
    this.camera = null;
    this._cameraAnchor = null;
    this.companion = null;
    if (companion) this.spawnCompanion();
    this.phase = this.fixedPhase ?? phaseAt(new Date());
    this.dayNight = dayNightState(this.phase);
    this._ensureExactAroundPlayer();
    this._updatePlayerBody();
  }

  currentPhase() {
    if (this.fixedPhase !== null) return this.fixedPhase;
    return phaseAt(new Date());
  }

  /** Load exact regions intersecting bounds (integer Planck bounds). */
  ensureExact(bounds) {
    if (!bounds || !bounds.min || !bounds.max) return 0;
    if (this._ensuredBox && containsBox(this._ensuredBox, bounds)) return 0;
    const S = this.exactGenerator.regionSize;
    const tx0 = Math.floor(bounds.min.x / S), tx1 = Math.floor((bounds.max.x - 1) / S);
    const ty0 = Math.floor(bounds.min.y / S), ty1 = Math.floor((bounds.max.y - 1) / S);
    const tz0 = Math.floor(bounds.min.z / S), tz1 = Math.floor((bounds.max.z - 1) / S);
    let loaded = 0;
    for (let ty = ty0; ty <= ty1; ty++)
      for (let tz = tz0; tz <= tz1; tz++)
        for (let tx = tx0; tx <= tx1; tx++)
          if (this.exact.ensureRegion(tx, ty, tz)) loaded++;
    this._ensuredBox = {
      min: {x: tx0 * S, y: ty0 * S, z: tz0 * S},
      max: {x: (tx1 + 1) * S, y: (ty1 + 1) * S, z: (tz1 + 1) * S}
    };
    return loaded;
  }

  _playerBounds(pad = 0) {
    const half = this.player.halfWidth + pad;
    return {
      min: {x: this.player.px - half, y: this.player.py - pad, z: this.player.pz - half},
      max: {
        x: this.player.px + half,
        y: this.player.py + this.player.height + pad,
        z: this.player.pz + half
      }
    };
  }

  _ensureExactAroundPlayer() {
    return this.ensureExact(this._playerBounds(EXACT_PAD));
  }

  _groundTopAt(px, pz, halfWidth) {
    let top = 0;
    const corners = [
      [px - halfWidth, pz - halfWidth],
      [px + halfWidth, pz - halfWidth],
      [px - halfWidth, pz + halfWidth],
      [px + halfWidth, pz + halfWidth],
      [px, pz]
    ];
    for (const [cx, cz] of corners) {
      const col = this.exactGenerator.columnAt(cx, cz);
      let h = col.topY;
      if (h < col.seaLevelPlancks) h = col.seaLevelPlancks;
      if (h > top) top = h;
    }
    return top;
  }

  spawnCompanion() {
    if (this.companion) return this.companion;
    const occupancy = new ObjectOccupancy({owner: 'scout'});
    this.companionOccupancy = occupancy;
    const yaw = this.player.yaw;
    const fwdX = -Math.sin(yaw), fwdZ = -Math.cos(yaw);
    const rightX = Math.cos(yaw), rightZ = -Math.sin(yaw);
    const offsets = [[1.7, 0.6], [-1.7, -0.6], [1.2, -1.2], [-1.2, 1.2], [2.2, 0], [0.6, -2.0]];
    for (const [forwardM, rightM] of offsets) {
      const px = this.player.px + Math.round((fwdX * forwardM + rightX * rightM) / P);
      const pz = this.player.pz + Math.round((fwdZ * forwardM + rightZ * rightM) / P);
      const feet = this._groundTopAt(px, pz, 32);
      const yawQuarter = ((Math.round(Math.atan2(-(this.player.px - px), -(this.player.pz - pz)) /
        (Math.PI / 2)) % 4) + 4) % 4;
      const pose = Object.freeze({x: px, y: feet, z: pz, yaw: yawQuarter});
      this.companion = {
        owner: 'scout',
        occupancy,
        pose,
        bounds: occupancy.boundsAt(pose)
      };
      return this.companion;
    }
    return null;
  }

  /** Apply a pointer drag look in pixels (same sign as the reference app). */
  look(dx, dy) {
    this.player.yaw -= dx * PLAYER.PLAYER_LOOK_SENSITIVITY;
    this.player.pitch = clamp(this.player.pitch - dy * PLAYER.PLAYER_LOOK_SENSITIVITY,
      RENDERING.CAMERA_PITCH_MIN, RENDERING.CAMERA_PITCH_MAX);
    return this.player.state();
  }

  setViewport({aspect = this.aspect, samplingHeight = this.samplingHeight} = {}) {
    if (typeof aspect !== 'number' || !Number.isFinite(aspect) || aspect <= 0)
      throw new RangeError('Runtime aspect must be positive');
    if (typeof samplingHeight !== 'number' || !Number.isFinite(samplingHeight) || samplingHeight <= 0)
      throw new RangeError('Runtime samplingHeight must be positive');
    this.aspect = aspect;
    this.samplingHeight = samplingHeight;
  }

  setFly(flying) {
    this.player.setFlying(flying);
    return this.player.flying;
  }

  goHome() {
    this.player.teleport(
      {x: this.home.x, y: this.home.y, z: this.home.z},
      {yaw: this.home.yaw, pitch: this.home.pitch, flying: false});
    if (this.companion) {
      const yaw = this.player.yaw;
      const px = this.player.px + Math.round((-Math.sin(yaw) * 1.7 + Math.cos(yaw) * 0.6) / P);
      const pz = this.player.pz + Math.round((-Math.cos(yaw) * 1.7 - Math.sin(yaw) * 0.6) / P);
      const feet = this._groundTopAt(px, pz, 32);
      const pose = Object.freeze({x: px, y: feet, z: pz, yaw: this.companion.pose.yaw});
      this.companion.pose = pose;
      this.companion.bounds = this.companion.occupancy.boundsAt(pose);
    }
    this.bodyYaw = this.player.yaw;
    this.cameraPosition = null;
    this.camera = null;
    this._cameraAnchor = null;
    this._ensureExactAroundPlayer();
    this._updatePlayerBody();
    this.sceneKey = null;
    return this.player.state();
  }

  _companionHoleFor(record) {
    const parts = record.occupancy.partsAt(record.pose);
    const b = partBounds(parts);
    const edge = LOD_LEAF_EDGE;
    return {
      minX: floorDiv(b.minX, edge) * edge,
      minY: floorDiv(b.minY, edge) * edge,
      minZ: floorDiv(b.minZ, edge) * edge,
      maxX: Math.ceil(b.maxX / edge) * edge,
      maxY: Math.ceil(b.maxY / edge) * edge,
      maxZ: Math.ceil(b.maxZ / edge) * edge
    };
  }

  /**
   * Companion parts as flat opaque Planck boxes for the renderer overlay pass.
   */
  _companionOverlays(record) {
    if (!record) return null;
    const key = `${record.pose.x},${record.pose.y},${record.pose.z},${record.pose.yaw}`;
    if (this._companionCacheKey === key) return this._companionNodes;
    const parts = record.occupancy.partsAt(record.pose);
    const boxes = parts.map(part => Object.freeze({
      minX: part.x, minY: part.y, minZ: part.z,
      maxX: part.x + part.w, maxY: part.y + part.h, maxZ: part.z + part.l,
      material: part.material
    }));
    this._companionCacheKey = key;
    this._companionNodes = Object.freeze(boxes);
    return this._companionNodes;
  }

  /** Remove cells already held by terrain or other objects from body boxes. */
  _clipPlayerBody(mixels) {
    const out = [];
    for (const mixel of mixels) {
      let pieces = [mixel];
      for (const existing of this.store.index.extentsIn(mixel.bounds)) {
        if (existing.state && existing.state.owner === 'player') continue;
        const next = [];
        for (const piece of pieces) {
          if (boundsIntersect(piece.bounds, existing.bounds))
            next.push(...cutMixel(piece, existing));
          else next.push(piece);
        }
        pieces = next;
        if (pieces.length === 0) break;
      }
      for (const piece of pieces) out.push(piece);
    }
    return out;
  }

  /**
   * Place the player's physical body: exact Planck cells in the world store
   * at the player's Planck pose and facing yaw, drawn by the Planck cube
   * octree of the same cells. The local body cells and their cube tree are
   * rebuilt only when the facing yaw changes; an integer Planck move is a
   * pure translation of the same extents.
   */
  _updatePlayerBody() {
    const p = this.player;
    const yawKey = Math.round(this.bodyYaw * 1000);
    if (this._bodyYawKey !== yawKey) {
      this._bodyLocal = voxelizePlayerBody(this.playerOccupancy, {x: 0, y: 0, z: 0, yaw: this.bodyYaw});
      this._bodyRoot = buildBodyRenderTree(this._bodyLocal);
      this._bodyYawKey = yawKey;
    }
    const key = `${p.px},${p.py},${p.pz},${yawKey}`;
    if (this._playerBodyKey === key) return;
    const body = this._bodyLocal.map(m =>
      new Mixel(m.x + p.px, m.y + p.py, m.z + p.pz, m.w, m.h, m.l, m.material, m.state));
    const additions = this._clipPlayerBody(body);
    const result = this.store.commitBatch({removals: this.playerBodyIds, additions});
    this.playerBodyIds = result.ids;
    this.playerBody = {root: this._bodyRoot, x: p.px, y: p.py, z: p.pz};
    this._playerBodyKey = key;
  }

  _activeOverlays() {
    if (!this.companion) return null;
    const companion = this._companionOverlays(this.companion);
    return companion && companion.length ? companion : null;
  }

  _surfaceTopMetres(x, z) {
    const col = this.generator.columnAt(Math.floor(x / P), Math.floor(z / P));
    let top = col.topY;
    if (top < col.seaLevelPlancks) top = col.seaLevelPlancks;
    return top * P;
  }

  /** Shorten the camera ray toward the player when terrain blocks it. */
  _resolveCameraObstruction(target, pos) {
    const dx = pos.x - target.x, dy = pos.y - target.y, dz = pos.z - target.z;
    const dist = Math.hypot(dx, dy, dz) || 1;
    const clearance = RENDERING.CAMERA_COLLISION_CLEARANCE_METRES;
    const samples = RENDERING.CAMERA_COLLISION_SAMPLES;
    let scale = 1;
    for (let i = 1; i <= samples; i++) {
      const t = i / samples;
      const x = target.x + dx * t, y = target.y + dy * t, z = target.z + dz * t;
      if (y < this._surfaceTopMetres(x, z) + clearance) {
        const minScale = Math.min(1, RENDERING.CAMERA_MIN_DISTANCE_METRES / dist);
        scale = Math.max(minScale, (i - 1) / samples);
        break;
      }
    }
    let x = target.x + dx * scale;
    let y = target.y + dy * scale;
    const z = target.z + dz * scale;
    const floor = this._surfaceTopMetres(x, z) + clearance;
    if (y < floor) y = floor;
    return {x, y, z};
  }

  /** Place the chase camera behind the player and aim it along the look yaw and pitch. */
  _updateCamera(dt) {
    const player = this.player;
    const yaw = player.yaw, pitch = player.pitch;
    const target = {
      x: player.px * P,
      y: player.py * P + RENDERING.CAMERA_TARGET_HEIGHT_METRES,
      z: player.pz * P
    };
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const fwdX = -Math.sin(yaw) * cp, fwdY = sp, fwdZ = -Math.cos(yaw) * cp;
    const rightX = Math.cos(yaw), rightZ = -Math.sin(yaw);
    const distance = RENDERING.CAMERA_DISTANCE_METRES;
    const shoulder = RENDERING.CAMERA_SHOULDER_METRES;
    const desired = {
      x: target.x - fwdX * distance + rightX * shoulder,
      y: target.y - fwdY * distance,
      z: target.z - fwdZ * distance + rightZ * shoulder
    };
    const anchor = this._cameraAnchor;
    const snapped = !this.cameraPosition || !anchor ||
      Math.hypot(target.x - anchor.x, target.y - anchor.y, target.z - anchor.z) >
        RENDERING.CAMERA_SNAP_METRES;
    if (snapped) {
      this.cameraPosition = {x: desired.x, y: desired.y, z: desired.z};
    } else {
      const k = 1 - Math.exp(-RENDERING.CAMERA_FOLLOW_RATE * Math.max(0, dt));
      this.cameraPosition.x += (desired.x - this.cameraPosition.x) * k;
      this.cameraPosition.y += (desired.y - this.cameraPosition.y) * k;
      this.cameraPosition.z += (desired.z - this.cameraPosition.z) * k;
    }
    this._cameraAnchor = target;
    this.cameraPosition = this._resolveCameraObstruction(target, this.cameraPosition);
    this.camera = Object.freeze({
      x: this.cameraPosition.x, y: this.cameraPosition.y, z: this.cameraPosition.z,
      yaw, pitch
    });
  }

  _updateCompanion(dt = 1 / 60) {
    const record = this.companion;
    if (!record) { this._companionHole = null; return; }
    const yaw = this.player.yaw;
    const tx = this.player.px + Math.round((-Math.sin(yaw) * 1.75 + Math.cos(yaw) * 0.6) / P);
    const tz = this.player.pz + Math.round((-Math.cos(yaw) * 1.75 - Math.sin(yaw) * 0.6) / P);
    const dx = tx - record.pose.x, dz = tz - record.pose.z;
    const dist = Math.hypot(dx, dz);
    if (dist < ARRIVE_PLANCKS) return;
    const frameStep = Math.max(1, Math.round(OBJECT_SPEED_PLANCKS * 60 * Math.max(0, dt)));
    const step = Math.min(dist, frameStep);
    const nx = record.pose.x + Math.round(dx / dist * step);
    const nz = record.pose.z + Math.round(dz / dist * step);
    const ny = this._groundTopAt(nx, nz, 32);
    const faceYaw = ((Math.round(Math.atan2(-(this.player.px - nx), -(this.player.pz - nz)) /
      (Math.PI / 2)) % 4) + 4) % 4;
    const pose = Object.freeze({x: nx, y: ny, z: nz, yaw: faceYaw});
    record.pose = pose;
    record.bounds = record.occupancy.boundsAt(pose);
  }

  _rebuildSceneIfNeeded(lodUpdate) {
    const now = this.now();
    const structureChanged = lodUpdate.version !== this.lodVersion;
    const dynamicChanged = false;
    if (!structureChanged && !dynamicChanged && this.scene) return false;
    const cam = this.camera || this.player.eyePosition();
    const scene = this.sceneBuilder.build({
      camera: {x: cam.x, y: cam.y, z: cam.z},
      chunks: lodUpdate.leaves
    });
    this.scene = scene;
    this.lodVersion = lodUpdate.version;
    this.exactVersion = this.exact.version;
    this.sceneStoreRevision = this.store.revision;
    this.sceneStoreRebuiltAt = now;
    this.sceneKey = `${lodUpdate.version}:${this.exact.version}:${this.store.revision}`;
    return true;
  }

  /**
   * Advance one frame: input, player, exact streaming, LOD, scene, companion,
   * weather and lighting. Returns a compact state snapshot.
   */
  update(dt, input = {}) {
    const frameStart = this.now();
    const step = clamp(typeof dt === 'number' && Number.isFinite(dt) ? dt : 0, 0, HARD_MAX_DT);
    this.updates++;

    this._ensureExactAroundPlayer();
    const beforePx = this.player.px, beforePy = this.player.py, beforePz = this.player.pz;
    const beforeYaw = this.player.yaw;
    this.profiler.measure('player', () => this.player.update(step, input));
    const player = this.player;
    player.pitch = clamp(player.pitch, RENDERING.CAMERA_PITCH_MIN, RENDERING.CAMERA_PITCH_MAX);
    // Turn the avatar smoothly to face where it walks. Standing still, it
    // faces the camera look direction.
    let targetYaw = player.yaw;
    const moveX = Number.isFinite(input.moveX) ? input.moveX : 0;
    const moveZ = Number.isFinite(input.moveZ) ? input.moveZ : 0;
    if (moveX !== 0 || moveZ !== 0) {
      const sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
      const walkX = cy * moveX - sy * moveZ;
      const walkZ = -sy * moveX - cy * moveZ;
      if (walkX !== 0 || walkZ !== 0) targetYaw = Math.atan2(-walkX, -walkZ);
    }
    let bodyTurn = targetYaw - this.bodyYaw;
    bodyTurn = ((bodyTurn + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    const maxTurn = RENDERING.CAMERA_BODY_TURN_RATE * step;
    this.bodyYaw += clamp(bodyTurn, -maxTurn, maxTurn);
    this.bodyYaw = ((this.bodyYaw + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    this._ensureExactAroundPlayer();
    this._updatePlayerBody();

    const focus = Object.freeze({x: player.px, y: player.py + FOCUS_Y_OFFSET, z: player.pz});
    const timeScale = Math.min(6, Math.max(1, step * 60));
    const exactBudget = Math.max(GENERATION.EXACT_BUDGET,
      Math.round(GENERATION.EXACT_BUDGET * timeScale));
    this.profiler.measure('streamer', () => this.exact.step(focus, {budget: exactBudget}));
    const releaseBoxes = [{
      min: {x: player.px - 64, y: player.py - 64, z: player.pz - 64},
      max: {x: player.px + 64, y: player.py + BODY_HEIGHT_PLANCKS + 64, z: player.pz + 64}
    }];
    if (this.companion) {
      const b = this.companion.bounds;
      releaseBoxes.push({
        min: {x: b.min.x - 32, y: b.min.y - 32, z: b.min.z - 32},
        max: {x: b.max.x + 32, y: b.max.y + 32, z: b.max.z + 32}
      });
    }
    this.exact.releasePinnedOutside(releaseBoxes);

    this.profiler.measure('companion', () => this._updateCompanion(step));
    this._updateCamera(step);

    this.phase = this.currentPhase();
    this.dayNight = dayNightState(this.phase);
    this.weatherTimer -= step;
    if (this.weatherTimer <= 0) {
      this.weatherTimer = 0.5;
      const area = this.generator.weatherTarget(player.px * P, player.pz * P);
      const day = this.dayNight.day;
      this.weatherTarget = Object.freeze({
        rain: area.rain,
        snow: area.snow,
        fireflies: area.grass * (1 - day),
        pollen: area.grass * day
      });
    }
    this.weather.update(step, this.weatherTarget);

    const eye = this.camera;
    const exactBox = null;
    let prefetch = null;
    const movedX = player.px - beforePx, movedZ = player.pz - beforePz;
    const yawDelta = player.yaw - beforeYaw;
    if (movedX !== 0 || movedZ !== 0) {
      const length = Math.hypot(movedX, movedZ);
      prefetch = {
        position: {
          x: eye.x + movedX / length * GENERATION.LOD_PREFETCH_METRES,
          y: eye.y + (player.py - beforePy) * P,
          z: eye.z + movedZ / length * GENERATION.LOD_PREFETCH_METRES
        },
        yaw: player.yaw
      };
    } else if (yawDelta !== 0) {
      prefetch = {
        position: eye,
        yaw: player.yaw + Math.sign(yawDelta) * GENERATION.LOD_PREFETCH_TURN_RADIANS
      };
    }
    const lodPending = this.lod.pending;
    const lodBudget = Math.round((lodPending > 0
      ? GENERATION.LOD_CHUNKS_PER_STEP * 2 : GENERATION.LOD_CHUNKS_PER_STEP) * timeScale);
    const prefetchBudget = prefetch ? Math.round(GENERATION.LOD_PREFETCH_PER_STEP * timeScale) : 0;
    const lodRequest = prefetch && lodPending === 0 && prefetchBudget > 0
      ? {position: prefetch.position, yaw: prefetch.yaw, budget: prefetchBudget}
      : null;
    const lodSamplingHeight = Math.min(this.samplingHeight, GENERATION.LOD_DETAIL_MAX_SAMPLING_HEIGHT);
    const lodUpdate = this.profiler.measure('lod', () => this.lod.update({
      position: eye,
      yaw: player.yaw,
      aspect: this.aspect,
      samplingHeight: lodSamplingHeight,
      exactBox,
      budget: lodBudget,
      prefetch: lodRequest
    }));
    const rebuilt = this.profiler.measure('scene', () => this._rebuildSceneIfNeeded(lodUpdate));

    this.profiler.count('mixels', this.store.mixelCount);
    this.profiler.count('chunks', lodUpdate.activeCount);
    this.profiler.count('lodPending', lodUpdate.pending);
    this.profiler.count('lodCache', lodUpdate.cacheSize);
    this.profiler.count('exactRegions', this.exact.active.size);
    this.profiler.count('exactCache', this.exact.cache.size);
    if (this.scene) this.profiler.count('sceneNodes', this.scene.stats.nodeCount);
    this.profiler.count('updates', this.updates);
    this.profiler.stage('update', Math.max(0, this.now() - frameStart));

    const state = player.state();
    this.lastStats = Object.freeze({
      player: state,
      phase: this.phase,
      clock: clockAt(this.phase),
      weather: this.weather.state(),
      flying: player.flying,
      loading: lodUpdate.loading,
      lodPending: lodUpdate.pending,
      lodChunks: lodUpdate.activeCount,
      exactRegions: this.exact.active.size,
      mixels: this.store.mixelCount,
      sceneRebuilt: rebuilt,
      sceneStats: this.scene ? this.scene.stats : null
    });
    return this.lastStats;
  }

  /** Presentation record for the current frame. */
  presentation() {
    const eye = this.camera || this.player.eyePosition();
    const ex = Math.round(eye.x / P), ey = Math.round(eye.y / P), ez = Math.round(eye.z / P);
    const underwater = this.query.materialAt(ex, ey, ez) === MATERIAL_WATER;
    return {
      dayNight: this.dayNight,
      weather: this.weather.state(),
      underwater,
      viewMetres: RENDERING.VIEW_METRES
    };
  }

  /** Render the latest coherent scene at a sampling resolution. */
  render({width, height}) {
    if (!this.scene) throw new Error('EngineRuntime has no scene yet; call update() first');
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
      throw new RangeError('Render size must be positive integers');
    const pose = this.camera || this.player.eyePosition();
    const camera = {
      x: pose.x, y: pose.y, z: pose.z,
      yaw: this.player.yaw,
      pitch: this.player.pitch
    };
    const output = this.profiler.measure('render', () => this.renderer.render({
      root: this.scene.root,
      camera,
      width,
      height,
      presentation: this.presentation(),
      overlays: this._activeOverlays(),
      actors: this.playerBody ? [this.playerBody] : null
    }));
    this.frames++;
    this.profiler.add('rays', output.stats.rays);
    this.profiler.add('nodeTests', output.stats.nodeTests);
    this.profiler.count('raysLast', output.stats.rays);
    this.profiler.count('nodeTestsLast', output.stats.nodeTests);
    return output;
  }

  /** Front-end status snapshot for the HUD. */
  hudState() {
    const player = this.player.state();
    const summary = this.profiler.summary();
    return {
      player,
      phase: this.phase,
      clock: clockAt(this.phase),
      weather: this.weather.state(),
      lodPending: this.lod.pending,
      lodChunks: this.lod.leaves.length,
      lodCache: this.lod.cache.size,
      exactRegions: this.exact.active.size,
      mixels: this.store.mixelCount,
      scene: this.scene ? this.scene.stats : null,
      fps: summary.medianFps,
      stage: summary.stages
    };
  }

  dispose() {
    this.exact.dispose();
    this.lod.clear();
    this.scene = null;
  }
}
