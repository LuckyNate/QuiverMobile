/**
 * Avatar — a Quaternius character from the BoxelEngine avatar set.
 *
 * The GLB is loaded with Three's loader only for its skinned pose and
 * animation clips. The posed mesh marks occupied 1 cm surface cells and
 * writes them into a small byte volume (1 cm voxels): 0 is empty and
 * 1..N is the material index, whose colour (RGB) comes from the avatar
 * palette. The volume is built in the avatar's own space, straight ahead
 * and not rotated, so it never changes when the body walks or turns. The
 * renderer moves and turns the volume in its shader, which keeps the body
 * still between pose changes. Each pose frame is voxelized only once and
 * kept as a compact cell list in a cache; every later visit to the same
 * frame just copies that list into the shader volume. The avatar owns its
 * frame queue: it starts with a baked idle pose, bakes the rest of the
 * frames in small slices on its own clock, and on every update moves the
 * next few frames of the animation to the front of the queue. A frame that
 * is not baked yet never clears the body; the last good pose stays on
 * screen until the next one is ready, so the avatar is never seen through.
 * The walk and run clips play at
 * the speed that keeps the planted foot on the ground: their foot speed is
 * measured once from the foot bones, and the clip time scale is the
 * player's real speed over that measured speed, so the steps move with the
 * floor instead of skating. The character scales to 1.76 m tall and keeps
 * the BoxelEngine clothing colour controls.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BOXEL_METRES } from '../base/constants.js';
import { JUMP_SPEED_METRES_PER_SECOND } from '../game/Player.js';

export const AVATAR_HEIGHT_METRES = 1.76;
/** Avatar surface cells are 1 cm (half a terrain boxel). */
export const AVATAR_CELL_METRES = BOXEL_METRES / 2;
export const AVATAR_CHOICES = Object.freeze([
  { id: 'DLptRuewTn', name: 'Man · Long sleeves' },
  { id: 'HMnuH5geEG', name: 'Man · T-shirt' },
  { id: 'fjHyMd5Wxw', name: 'Man · Casual' },
  { id: 'mQnGoME1ez', name: 'Man · Suit' },
  { id: 'jpKRgGDxhk', name: 'Woman · Casual' },
  { id: 'AQsd9ngvKU', name: 'Woman · Jacket' },
  { id: 'XqzeZGB7iU', name: 'Woman · Tank top' },
  { id: 'zMyPlQXBzq', name: 'Woman · Dress' }
]);

const STATES = ['idle', 'walk', 'run', 'jump'];
// Jump clip seconds: the clip starts with a crouch (0..0.3 s) and ends with a
// landing crouch (0.72..1.04 s). The air pose uses only the part between.
const JUMP_TAKEOFF_TIME = 0.30;
const JUMP_LANDING_TIME = 0.72;
const WALK_SPEED_THRESHOLD = 0.08;
const RUN_SPEED_THRESHOLD = 4.1;
const FOOT_OFFSET_CELLS = 0.5;
const CELL_HALF = 0.5;
const COORD_EPSILON = 1e-9;
/** Pose frames baked per second of clip time, per state. */
const POSE_SAMPLE_RATES = Object.freeze({ idle: 10, walk: 30, run: 30, jump: 30 });
/** Clip order for the background bake queue (the states used most first). */
const WARM_STATES = Object.freeze(['walk', 'run', 'jump', 'idle']);
/** Frames kept queued ahead of the current animation frame. */
const LOOKAHEAD_FRAMES = 8;
/** Time slice for one background bake pump, in milliseconds. */
const BAKE_SLICE_MS = 6;
/** Material colours the avatar shader can hold. */
const AVATAR_PALETTE_SIZE = 32;
const EMPTY_CELLS = new Uint32Array(0);
/** Steps per walk or run clip used to measure how fast the planted foot moves. */
const STRIDE_SAMPLES = 120;
/** A foot is planted while its bone stays this close to the clip's lowest foot point. */
const STRIDE_PLANT_LIFT_METRES = 0.025;
/** Foot speeds used when an avatar has no foot bones to measure. */
const FALLBACK_STRIDE_SPEEDS = Object.freeze({ idle: 0, walk: 1.6, run: 4.4 });
const MIN_LOCOMOTION_TIME_SCALE = 0.3;
const MAX_LOCOMOTION_TIME_SCALE = 4;

const loader = new GLTFLoader();

const hexToRgb = hex => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
const wrapColour = value => Math.max(0, Math.min(255, Math.round(value)));

function clothingGroup(name) {
  if (/shoe|boot|sock/i.test(name)) return 'shoes';
  if (/pant|short|skirt/i.test(name)) return 'bottom';
  if (/shirt|jacket|dress/i.test(name)) return 'top';
  return null;
}


export class Avatar {
  constructor(gltf, id, name = '') {
    this.id = id;
    this.name = name || id;
    this.source = gltf.scene;
    this.materials = [];
    this.meshes = [];
    this.mixer = new THREE.AnimationMixer(this.source);
    this.actions = {};
    this.state = 'idle';
    this.vertex = new THREE.Vector3();
    /**
     * 1 cm voxel volume for the shader: one byte per cell (0 = empty,
     * 1..N = material index), x fastest, then y, then z. ox, oy, oz are the
     * local cell corner of the box, in avatar cells. palette holds the
     * material colours as RGB floats (AVATAR_PALETTE_SIZE x 3).
     */
    this.palette = new Float32Array(AVATAR_PALETTE_SIZE * 3);
    this.volume = {
      data: new Uint8Array(0), nx: 0, ny: 0, nz: 0, ox: 0, oy: 0, oz: 0,
      count: 0, version: 0, palette: this.palette
    };
    this.splatCount = 0;
    // Pose key of the volume (state and frame step).
    this.frameKey = '';
    // Baked pose frames: key 'state:frame' -> compact frame object.
    this.poseCache = new Map();
    // Frame bake queue: keys waiting to be voxelized, most urgent first.
    this.bakeQueue = [];
    this.bakeQueued = new Set();
    this.pumpHandle = 0;
    this.pumpUsesRaf = false;
    this.warmDone = false;
    this.probeMixer = null;
    // Reused voxel grid buffers.
    this.gridCells = 0;
    this.surfMat = new Uint8Array(0);
    this.surfWeight = new Float32Array(0);
    this.touched = new Int32Array(0);

    this.#buildGeometry();
    this.#syncPalette();
    this.#buildAnimations(gltf.animations);

    this.actions.idle.play();
    this.mixer.update(0);
    const bounds = this.#samplePose();
    const span = bounds.maxY - bounds.minY;
    if (!Number.isFinite(span) || span <= 0) throw new Error('Avatar has an invalid height');
    this.scale = AVATAR_HEIGHT_METRES / span;
    this.strideSpeeds = this.#measureStrideSpeeds();

    // Start with a baked pose in the volume so the body is solid from the
    // first frame, then queue every remaining pose frame. The background
    // pump bakes them in small slices; update() moves the frames the
    // animation is about to show to the front.
    this.frameKey = 'idle:0';
    this.#writeVolume(this.#frameAt('idle', 0));
    for (const state of WARM_STATES) this.#enqueueState(state);
    this.#schedulePump();
  }

  static async load(id, name = '') {
    const base = document.baseURI || globalThis.location?.href || '';
    const url = new URL(`avatars/${id}.glb`, base).href;
    const gltf = await loader.loadAsync(url);
    return new Avatar(gltf, id, name);
  }

  #materialIndex(material) {
    const name = material?.name || 'Material';
    let index = this.materials.findIndex(entry => entry.name === name);
    if (index >= 0) return index;
    const original = material?.color ? material.color.getHex() : 0xffffff;
    index = this.materials.length;
    this.materials.push({ name, group: clothingGroup(name), original, current: original });
    return index;
  }

  #buildGeometry() {
    const indices = [];
    const triangleMaterials = [];
    let vertexCount = 0;

    this.source.traverse(object => {
      if (!object.isMesh) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      const materialIndices = materials.map(material => this.#materialIndex(material));
      const geometry = object.geometry;
      const position = geometry.attributes.position;
      if (!position) return;
      const index = geometry.index;
      const vertexOffset = vertexCount;
      vertexCount += position.count;
      this.meshes.push({ object, position, index, vertexOffset, vertexCount: position.count });

      const indexCount = index ? index.count : position.count;
      const triangles = Math.floor(indexCount / 3);
      for (let triangle = 0; triangle < triangles; triangle++) {
        let materialSlot = 0;
        if (materials.length > 1) {
          const start = triangle * 3;
          const group = geometry.groups.find(g => start >= g.start && start < g.start + g.count);
          if (group && group.materialIndex < materialIndices.length) materialSlot = group.materialIndex;
        }
        const materialIndex = materialIndices[materialSlot] ?? materialIndices[0];
        for (let corner = 0; corner < 3; corner++) {
          const local = index ? index.getX(triangle * 3 + corner) : triangle * 3 + corner;
          indices.push(vertexOffset + local);
        }
        triangleMaterials.push(materialIndex);
      }
    });

    if (indices.length === 0 || this.meshes.length === 0 || this.materials.length === 0)
      throw new Error('Unsupported avatar geometry or materials');
    if (this.materials.length > AVATAR_PALETTE_SIZE) throw new Error('Unsupported avatar material count');

    this.triangles = new Int32Array(indices);
    this.triangleMaterials = new Uint8Array(triangleMaterials);
    this.worldPositions = new Float64Array(vertexCount * 3);
    this.localPositions = new Float64Array(vertexCount * 3);
  }

  /** Write the current material colours into the palette as RGB floats. */
  #syncPalette() {
    const palette = this.palette;
    palette.fill(0);
    const count = Math.min(this.materials.length, AVATAR_PALETTE_SIZE);
    for (let i = 0; i < count; i++) {
      const colour = this.materials[i].current;
      palette[i * 3] = ((colour >> 16) & 255) / 255;
      palette[i * 3 + 1] = ((colour >> 8) & 255) / 255;
      palette[i * 3 + 2] = (colour & 255) / 255;
    }
  }

  #buildAnimations(animations = []) {
    this.clips = {};
    for (const state of STATES) {
      const clip = animations.find(animation => animation.name.toLowerCase().endsWith(`_${state}`));
      if (!clip) throw new Error(`Avatar is missing its ${state} animation`);
      const action = this.mixer.clipAction(clip);
      if (state === 'jump') {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      }
      this.actions[state] = action;
      this.clips[state] = clip;
    }
  }

  /**
   * Ground speed each walk and run clip was authored for: the median speed
   * at which a planted foot (one bone near the clip's lowest foot point)
   * slides backwards in the clip, scaled to metres per second. Time scaling
   * the clip by player.speed / this speed keeps the planted foot still on
   * the ground.
   */
  #measureStrideSpeeds() {
    const speeds = { ...FALLBACK_STRIDE_SPEEDS };
    const feet = [];
    this.source.traverse(object => {
      if (object.isBone && /^Foot.?[LR]$/.test(object.name)) feet.push(object);
    });
    if (feet.length < 2) return speeds;
    const point = new THREE.Vector3();
    for (const state of ['walk', 'run']) {
      const clip = this.clips[state];
      const probe = new THREE.AnimationMixer(this.source);
      probe.clipAction(clip).play();
      const dt = clip.duration / STRIDE_SAMPLES;
      const rows = [];
      let groundY = Infinity;
      for (let i = 0; i < STRIDE_SAMPLES; i++) {
        probe.setTime(i * dt);
        this.source.updateMatrixWorld(true);
        const row = new Float64Array(feet.length * 2);
        for (let f = 0; f < feet.length; f++) {
          feet[f].getWorldPosition(point);
          if (point.y < groundY) groundY = point.y;
          row[f * 2] = point.y;
          row[f * 2 + 1] = point.z;
        }
        rows.push(row);
      }
      probe.stopAllAction();
      probe.uncacheRoot(this.source);
      const lift = STRIDE_PLANT_LIFT_METRES / this.scale;
      const samples = [];
      for (let i = 0; i < STRIDE_SAMPLES; i++) {
        const a = rows[i];
        const b = rows[(i + 1) % STRIDE_SAMPLES];
        for (let f = 0; f < feet.length; f++) {
          if (a[f * 2] - groundY > lift || b[f * 2] - groundY > lift) continue;
          samples.push(((a[f * 2 + 1] - b[f * 2 + 1]) * this.scale) / dt);
        }
      }
      if (samples.length === 0) continue;
      samples.sort((x, y) => x - y);
      const speed = samples[samples.length >> 1];
      if (Number.isFinite(speed) && speed > 0.2) speeds[state] = speed;
    }
    // The probe clips moved the bones; put the idle pose back on the main mixer.
    this.actions.idle.reset().play();
    this.mixer.update(0);
    this.source.updateMatrixWorld(true);
    return speeds;
  }

  /** Evaluate every skinned vertex into avatar-local metres. */
  #samplePose() {
    this.source.updateMatrixWorld(true);
    const world = this.worldPositions;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const entry of this.meshes) {
      const { object, vertexOffset, vertexCount } = entry;
      for (let i = 0; i < vertexCount; i++) {
        object.getVertexPosition(i, this.vertex);
        this.vertex.applyMatrix4(object.matrixWorld);
        const offset = (vertexOffset + i) * 3;
        world[offset] = this.vertex.x;
        world[offset + 1] = this.vertex.y;
        world[offset + 2] = this.vertex.z;
        if (this.vertex.y < minY) minY = this.vertex.y;
        if (this.vertex.y > maxY) maxY = this.vertex.y;
      }
    }
    return { minY, maxY };
  }

  #setState(state) {
    if (state === this.state) return;
    const previous = this.actions[this.state];
    const next = this.actions[state];
    previous.fadeOut(0.12);
    next.reset().fadeIn(0.12).play();
    // The jump pose is set from the body's fall speed each frame, not by time.
    if (state === 'jump') next.paused = true;
    this.state = state;
  }

  /** Advance the animation and re-sample the 1 cm volume on each frame step. */
  update(deltaSeconds, player) {
    const desiredState = !player.grounded
      ? 'jump'
      : player.speed > RUN_SPEED_THRESHOLD
        ? 'run'
        : player.speed > WALK_SPEED_THRESHOLD ? 'walk' : 'idle';
    this.#setState(desiredState);
    if (desiredState === 'jump') {
      // Rise with the takeoff pose, fall with the legs-down pose. The body
      // moves straight up and down, so the legs never crouch in mid-air.
      const speed = JUMP_SPEED_METRES_PER_SECOND;
      const descent = Math.max(0, Math.min(1, (speed - player.vy) / (2 * speed)));
      this.actions.jump.time = JUMP_TAKEOFF_TIME + descent * (JUMP_LANDING_TIME - JUMP_TAKEOFF_TIME);
    }
    // Sync the step cycle to the ground: the clip plays at the player's real
    // speed over the speed its planted foot was authored for.
    const strideSpeed = this.strideSpeeds[desiredState];
    if (strideSpeed > 0) {
      const timeScale = player.speed / strideSpeed;
      this.actions[desiredState].timeScale = Math.max(
        MIN_LOCOMOTION_TIME_SCALE,
        Math.min(MAX_LOCOMOTION_TIME_SCALE, timeScale)
      );
    }
    this.mixer.update(deltaSeconds);

    // Show the pose frame for this clip time. Queue the current frame and
    // the next few frames of the clip first, so walking and running swap
    // pre-baked poses. A frame that is not baked yet never clears the body:
    // the last good pose stays on screen, so the avatar is never seen
    // through while the pump catches up.
    const action = this.actions[desiredState];
    const rate = POSE_SAMPLE_RATES[desiredState];
    const frames = this.#frameCount(desiredState);
    const frame = Math.min(frames - 1, Math.floor(Math.max(0, action.time) * rate));
    const ahead = [];
    for (let step = 0; step <= LOOKAHEAD_FRAMES; step++) {
      const next = desiredState === 'jump'
        ? Math.min(frames - 1, frame + step)
        : (frame + step) % frames;
      ahead.push(`${desiredState}:${next}`);
    }
    this.#enqueueAhead(ahead);
    if (this.bakeQueue.length > 0) this.#schedulePump();
    const key = `${desiredState}:${frame}`;
    if (key === this.frameKey) return;
    let showKey = key;
    let baked = this.poseCache.get(key);
    if (!baked) {
      // The current frame is still building: draw the clip frame that just
      // happened instead. If no earlier frame of this clip is baked yet,
      // keep the last good pose on screen.
      for (let step = 1; step < frames; step++) {
        const prev = desiredState === 'jump' ? frame - step : (frame - step + frames) % frames;
        if (prev < 0) break;
        const prevKey = `${desiredState}:${prev}`;
        const candidate = this.poseCache.get(prevKey);
        if (candidate) {
          showKey = prevKey;
          baked = candidate;
          break;
        }
      }
    }
    if (!baked || showKey === this.frameKey) return;
    this.frameKey = showKey;
    this.#writeVolume(baked);
  }

  /** Fraction of all pose frames baked so far, 0..1. */
  get warmProgress() {
    if (this.warmDone) return 1;
    let total = 0;
    for (const state of STATES) total += this.#frameCount(state);
    return Math.min(1, this.poseCache.size / total);
  }

  /** Number of pose frames in one clip at its state sample rate. */
  #frameCount(state) {
    const duration = this.clips[state].duration;
    return Math.max(1, Math.ceil(duration * POSE_SAMPLE_RATES[state] - 1e-6));
  }

  /** Bake one pose frame with the probe mixer and put the main pose back. */
  #frameAt(state, frame) {
    const key = `${state}:${frame}`;
    const cached = this.poseCache.get(key);
    if (cached) return cached;
    if (!this.probeMixer) this.probeMixer = new THREE.AnimationMixer(this.source);
    const probe = this.probeMixer;
    probe.stopAllAction();
    probe.clipAction(this.clips[state]).reset().play();
    probe.setTime(frame / POSE_SAMPLE_RATES[state]);
    this.source.updateMatrixWorld(true);
    const baked = this.#sampleCompact();
    this.poseCache.set(key, baked);
    // The probe moved the bones: put the main animation pose back.
    probe.stopAllAction();
    this.mixer.update(0);
    this.source.updateMatrixWorld(true);
    return baked;
  }

  /** Queue one pose frame unless it is already cached or queued. */
  #enqueue(key) {
    if (this.poseCache.has(key) || this.bakeQueued.has(key)) return;
    this.bakeQueued.add(key);
    this.bakeQueue.push(key);
  }

  /** Queue every uncached frame of one state in clip order. */
  #enqueueState(state) {
    const frames = this.#frameCount(state);
    for (let frame = 0; frame < frames; frame++) this.#enqueue(`${state}:${frame}`);
  }

  /** Move frames the animation is about to show to the front of the queue. */
  #enqueueAhead(keys) {
    const missing = keys.filter(key => !this.poseCache.has(key));
    if (missing.length === 0) return;
    const urgent = new Set(missing);
    this.bakeQueue = this.bakeQueue.filter(key => !urgent.has(key));
    for (let i = missing.length - 1; i >= 0; i--) {
      this.bakeQueued.add(missing[i]);
      this.bakeQueue.unshift(missing[i]);
    }
  }

  /** Bake queued frames for up to budgetMs; leaves the main pose in place. */
  #pump(budgetMs) {
    if (this.bakeQueue.length === 0 || !(budgetMs > 0)) return;
    const started = performance.now();
    let baked = 0;
    while (this.bakeQueue.length > 0) {
      const key = this.bakeQueue.shift();
      this.bakeQueued.delete(key);
      if (this.poseCache.has(key)) continue;
      const split = key.indexOf(':');
      this.#frameAt(key.slice(0, split), Number(key.slice(split + 1)));
      baked++;
      if (baked > 0 && performance.now() - started >= budgetMs) break;
    }
    if (this.bakeQueue.length === 0) this.warmDone = true;
  }

  /** Keep pumping the bake queue on the browser's clock until it is empty. */
  #schedulePump() {
    if (this.pumpHandle || this.warmDone || this.bakeQueue.length === 0) return;
    if (typeof requestAnimationFrame === 'function') {
      this.pumpUsesRaf = true;
      this.pumpHandle = requestAnimationFrame(() => this.#runPump());
    } else {
      this.pumpUsesRaf = false;
      this.pumpHandle = setTimeout(() => this.#runPump(), 16);
    }
  }

  #runPump() {
    this.pumpHandle = 0;
    this.#pump(BAKE_SLICE_MS);
    if (this.bakeQueue.length > 0) this.#schedulePump();
  }

  #cancelPump() {
    if (!this.pumpHandle) return;
    if (this.pumpUsesRaf) cancelAnimationFrame(this.pumpHandle);
    else clearTimeout(this.pumpHandle);
    this.pumpHandle = 0;
  }

  /** Sample the current pose into avatar local cells and voxelize it. */
  #sampleCompact() {
    const { minY } = this.#samplePose();
    const cellScale = this.scale / AVATAR_CELL_METRES;
    const world = this.worldPositions;
    const local = this.localPositions;
    for (let offset = 0; offset < world.length; offset += 3) {
      // Avatar space: straight ahead, feet on the ground, 1 cm cells.
      local[offset] = world[offset] * cellScale;
      local[offset + 1] = (world[offset + 1] - minY) * cellScale + FOOT_OFFSET_CELLS;
      local[offset + 2] = world[offset + 2] * cellScale;
    }
    return this.#voxelize();
  }

  /** Copy a baked pose frame into the shader byte volume. */
  #writeVolume(frame) {
    const { nx, ny, nz, ox, oy, oz, count, cells } = frame;
    const total = nx * ny * nz;
    const volume = this.volume;
    if (volume.data.length < total) volume.data = new Uint8Array(Math.ceil(total * 1.2));
    const data = volume.data;
    data.fill(0, 0, total);
    for (let i = 0; i < count; i++) {
      const packed = cells[i];
      data[packed & 0xffffff] = packed >>> 24;
    }
    volume.nx = nx;
    volume.ny = ny;
    volume.nz = nz;
    volume.ox = ox;
    volume.oy = oy;
    volume.oz = oz;
    volume.count = count;
    volume.version++;
    this.splatCount = count;
  }

  /**
   * Occupied 1 cm surface cells of the posed avatar: a cell is occupied when
   * a posed triangle touches it. Returns a compact frame: box origin and
   * size plus one packed entry per occupied cell (material index in the top
   * byte, grid index below). The cell takes the material of the touching
   * triangle with the largest weight (triangle area over distance to the
   * cell). Interior cells are not stored: the surface shell is closed, and
   * the splat shader stops at the first occupied cell along each ray.
   */
  #voxelize() {
    const vertices = this.localPositions;
    let minVx = Infinity, maxVx = -Infinity;
    let minVy = Infinity, maxVy = -Infinity;
    let minVz = Infinity, maxVz = -Infinity;
    for (let offset = 0; offset < vertices.length; offset += 3) {
      const x = vertices[offset], y = vertices[offset + 1], z = vertices[offset + 2];
      if (x < minVx) minVx = x;
      if (x > maxVx) maxVx = x;
      if (y < minVy) minVy = y;
      if (y > maxVy) maxVy = y;
      if (z < minVz) minVz = z;
      if (z > maxVz) maxVz = z;
    }
    if (!(maxVx >= minVx)) {
      return { nx: 0, ny: 0, nz: 0, ox: 0, oy: 0, oz: 0, count: 0, cells: EMPTY_CELLS };
    }
    const minIx = Math.floor(minVx), maxIx = Math.floor(maxVx);
    const minIy = Math.floor(minVy), maxIy = Math.floor(maxVy);
    const minIz = Math.floor(minVz), maxIz = Math.floor(maxVz);
    const nx = maxIx - minIx + 1;
    const ny = maxIy - minIy + 1;
    const nz = maxIz - minIz + 1;
    const cells = nx * ny * nz;
    if (cells > 0xffffff) throw new Error('Avatar pose is too large to voxelize');

    if (this.gridCells < cells) {
      this.gridCells = Math.ceil(cells * 1.2);
      this.surfMat = new Uint8Array(this.gridCells);
      this.surfWeight = new Float32Array(this.gridCells);
      this.touched = new Int32Array(this.gridCells);
    }
    const surfMat = this.surfMat;
    const surfWeight = this.surfWeight;
    const touched = this.touched;
    const slice = nx * ny;
    let touchCount = 0;

    const triangles = this.triangles;
    const triangleMaterials = this.triangleMaterials;
    // Triangle / cell separating axes, filled once per triangle.
    const axisX = new Float64Array(9);
    const axisY = new Float64Array(9);
    const axisZ = new Float64Array(9);
    const axisMin = new Float64Array(9);
    const axisMax = new Float64Array(9);
    const axisRadius = new Float64Array(9);
    for (let t = 0; t < triangles.length; t += 3) {
      const ia = triangles[t];
      const ib = triangles[t + 1];
      const ic = triangles[t + 2];
      const a = ia * 3, b = ib * 3, c = ic * 3;
      const ax = vertices[a], ay = vertices[a + 1], az = vertices[a + 2];
      const bx = vertices[b], by = vertices[b + 1], bz = vertices[b + 2];
      const cx = vertices[c], cy = vertices[c + 1], cz = vertices[c + 2];

      const e0x = bx - ax, e0y = by - ay, e0z = bz - az;
      const e1x = cx - bx, e1y = cy - by, e1z = cz - bz;
      const e2x = ax - cx, e2y = ay - cy, e2z = az - cz;
      const nxv = e0y * e1z - e0z * e1y;
      const nyv = e0z * e1x - e0x * e1z;
      const nzv = e0x * e1y - e0y * e1x;
      const normalLength = Math.hypot(nxv, nyv, nzv);
      if (!(normalLength > 1e-12)) continue;
      const area = 0.5 * normalLength;
      const centreX = (ax + bx + cx) / 3;
      const centreY = (ay + by + cy) / 3;
      const centreZ = (az + bz + cz) / 3;
      const material = triangleMaterials[t / 3] + 1;

      // The caller walks only cells inside the triangle's cell bounding box,
      // so the cell and triangle ranges already overlap on all three axes.
      // Everything that depends on the triangle alone is worked out here; in
      // the cell loop only the cell centre is left to project.
      const planeOffset = nxv * ax + nyv * ay + nzv * az;
      const planeRadius = CELL_HALF * (Math.abs(nxv) + Math.abs(nyv) + Math.abs(nzv));
      for (let edge = 0; edge < 3; edge++) {
        const ex = edge === 0 ? e0x : edge === 1 ? e1x : e2x;
        const ey = edge === 0 ? e0y : edge === 1 ? e1y : e2y;
        const ez = edge === 0 ? e0z : edge === 1 ? e1z : e2z;
        for (let axis = 0; axis < 3; axis++) {
          let ux = 0, uy = 0, uz = 0;
          if (axis === 0) {
            uy = ez;
            uz = -ey;
          } else if (axis === 1) {
            ux = -ez;
            uz = ex;
          } else {
            ux = ey;
            uy = -ex;
          }
          const k = edge * 3 + axis;
          const pa = ax * ux + ay * uy + az * uz;
          const pb = bx * ux + by * uy + bz * uz;
          const pc = cx * ux + cy * uy + cz * uz;
          axisX[k] = ux;
          axisY[k] = uy;
          axisZ[k] = uz;
          axisMin[k] = Math.min(pa, pb, pc);
          axisMax[k] = Math.max(pa, pb, pc);
          axisRadius[k] = CELL_HALF * (Math.abs(ux) + Math.abs(uy) + Math.abs(uz));
        }
      }

      const x0 = Math.floor(Math.min(ax, bx, cx));
      const x1 = Math.max(x0, Math.floor(Math.max(ax, bx, cx) - COORD_EPSILON));
      const y0 = Math.floor(Math.min(ay, by, cy));
      const y1 = Math.max(y0, Math.floor(Math.max(ay, by, cy) - COORD_EPSILON));
      const z0 = Math.floor(Math.min(az, bz, cz));
      const z1 = Math.max(z0, Math.floor(Math.max(az, bz, cz) - COORD_EPSILON));

      for (let iz = z0; iz <= z1; iz++) {
        const lz = iz - minIz;
        for (let iy = y0; iy <= y1; iy++) {
          const ly = iy - minIy;
          const rowBase = lz * slice + ly * nx - minIx;
          for (let ix = x0; ix <= x1; ix++) {
            const px = ix + 0.5, py = iy + 0.5, pz = iz + 0.5;
            const planeDistance = planeOffset - (nxv * px + nyv * py + nzv * pz);
            if (planeDistance > planeRadius || planeDistance < -planeRadius) continue;
            let inside = true;
            for (let k = 0; k < 9; k++) {
              const s = axisX[k] * px + axisY[k] * py + axisZ[k] * pz;
              const radius = axisRadius[k];
              if (axisMin[k] - s > radius || axisMax[k] - s < -radius) {
                inside = false;
                break;
              }
            }
            if (!inside) continue;
            const g = rowBase + ix;
            const dx = px - centreX, dy = py - centreY, dz = pz - centreZ;
            const weight = area / (0.05 + dx * dx + dy * dy + dz * dz);
            const previous = surfWeight[g];
            if (weight > previous) {
              if (previous === 0) touched[touchCount++] = g;
              surfWeight[g] = weight;
              surfMat[g] = material;
            }
          }
        }
      }
    }

    const packed = new Uint32Array(touchCount);
    for (let i = 0; i < touchCount; i++) {
      const g = touched[i];
      packed[i] = ((surfMat[g] << 24) | g) >>> 0;
      surfWeight[g] = 0;
      surfMat[g] = 0;
    }
    return { nx, ny, nz, ox: minIx, oy: minIy, oz: minIz, count: touchCount, cells: packed };
  }

  /** Current colour of a clothing group as #rrggbb, or null when absent. */
  groupColor(key) {
    const material = this.materials.find(entry => entry.group === key);
    return material ? `#${material.current.toString(16).padStart(6, '0')}` : null;
  }

  /** Recolour one clothing group while keeping secondary panel variation. */
  recolor(key, hex) {
    const materials = this.materials.filter(entry => entry.group === key);
    if (materials.length === 0) return;
    const target = hexToRgb(Number.parseInt(hex.slice(1), 16));
    const reference = hexToRgb(materials[0].original);
    for (const material of materials) {
      const original = hexToRgb(material.original);
      const colour = original.map((value, i) => wrapColour(target[i] + value - reference[i]));
      material.current = (colour[0] << 16) | (colour[1] << 8) | colour[2];
    }
    this.#syncPalette();
  }

  resetColors() {
    for (const material of this.materials) material.current = material.original;
    this.#syncPalette();
  }

  dispose() {
    this.splatCount = 0;
    this.volume.count = 0;
    this.#cancelPump();
    this.bakeQueue.length = 0;
    this.bakeQueued.clear();
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.source);
    if (this.probeMixer) {
      this.probeMixer.stopAllAction();
      this.probeMixer.uncacheRoot(this.source);
    }
    this.poseCache.clear();
    this.source.traverse(object => {
      if (!object.isMesh) return;
      object.geometry?.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) material?.dispose();
    });
  }
}
