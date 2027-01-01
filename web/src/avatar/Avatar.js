/**
 * Avatar — a Quaternius character from the BoxelEngine avatar set.
 *
 * The GLB is loaded with Three's loader only for its skinned pose and
 * animation clips. The posed mesh marks occupied 1 cm surface cells and
 * writes them into a small RGBA volume (1 cm voxels): R, G, B are the
 * material colour and A is the cell size in cm (1 = surface cell). The
 * volume is built in the avatar's own space, straight ahead and not
 * rotated, so it never changes when the body walks or turns. The renderer
 * moves and turns the volume in its shader, which keeps the body still
 * between pose changes. A pose is only re-sampled when the animation moves
 * on by a fixed step (VOXEL_FRAMES_PER_SECOND), not every tick. The
 * character scales to 1.76 m tall and keeps the BoxelEngine clothing
 * colour controls.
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
/** Animation samples per second baked into the voxel volume (2 ticks each). */
const VOXEL_FRAMES_PER_SECOND = 15;

const loader = new GLTFLoader();

const hexToRgb = hex => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
const wrapColour = value => Math.max(0, Math.min(255, Math.round(value)));

function clothingGroup(name) {
  if (/shoe|boot|sock/i.test(name)) return 'shoes';
  if (/pant|short|skirt/i.test(name)) return 'bottom';
  if (/shirt|jacket|dress/i.test(name)) return 'top';
  return null;
}

function separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, ux, uy, uz) {
  const radius = CELL_HALF * (Math.abs(ux) + Math.abs(uy) + Math.abs(uz));
  const p0 = v0x * ux + v0y * uy + v0z * uz;
  const p1 = v1x * ux + v1y * uy + v1z * uz;
  const p2 = v2x * ux + v2y * uy + v2z * uz;
  return Math.min(p0, p1, p2) > radius || Math.max(p0, p1, p2) < -radius;
}

/** True when triangle (ia, ib, ic) touches the unit cell cube around (cx, cy, cz). */
function triangleTouchesCell(vertices, ia, ib, ic, cx, cy, cz) {
  const a = ia * 3;
  const b = ib * 3;
  const c = ic * 3;
  const v0x = vertices[a] - cx, v0y = vertices[a + 1] - cy, v0z = vertices[a + 2] - cz;
  const v1x = vertices[b] - cx, v1y = vertices[b + 1] - cy, v1z = vertices[b + 2] - cz;
  const v2x = vertices[c] - cx, v2y = vertices[c + 1] - cy, v2z = vertices[c + 2] - cz;

  // The caller walks only cells inside the triangle's cell bounding box, so
  // the cell and triangle ranges already overlap on all three axes.
  const e0x = v1x - v0x, e0y = v1y - v0y, e0z = v1z - v0z;
  const e1x = v2x - v1x, e1y = v2y - v1y, e1z = v2z - v1z;
  const e2x = v0x - v2x, e2y = v0y - v2y, e2z = v0z - v2z;

  const nx = e0y * e1z - e0z * e1y;
  const ny = e0z * e1x - e0x * e1z;
  const nz = e0x * e1y - e0y * e1x;
  const planeDistance = nx * v0x + ny * v0y + nz * v0z;
  const planeRadius = CELL_HALF * (Math.abs(nx) + Math.abs(ny) + Math.abs(nz));
  if (planeDistance > planeRadius || planeDistance < -planeRadius) return false;

  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, 0, e0z, -e0y)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, -e0z, 0, e0x)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, e0y, -e0x, 0)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, 0, e1z, -e1y)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, -e1z, 0, e1x)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, e1y, -e1x, 0)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, 0, e2z, -e2y)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, -e2z, 0, e2x)) return false;
  if (separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, e2y, -e2x, 0)) return false;
  return true;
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
     * 1 cm voxel volume for the shader: RGBA bytes, x fastest, then y, then
     * z. ox, oy, oz are the local cell corner of the box, in avatar cells.
     */
    this.volume = { data: new Uint8Array(0), nx: 0, ny: 0, nz: 0, ox: 0, oy: 0, oz: 0, count: 0, version: 0 };
    this.splatCount = 0;
    // Pose key of the volume (state, frame step, colour revision).
    this.frameKey = '';
    this.colourRevision = 0;
    // Reused voxel grid buffers.
    this.gridCells = 0;
    this.surfMat = new Uint8Array(0);
    this.surfWeight = new Float32Array(0);
    this.touched = new Int32Array(0);

    this.#buildGeometry();
    this.#buildAnimations(gltf.animations);

    this.actions.idle.play();
    this.mixer.update(0);
    const bounds = this.#samplePose();
    const span = bounds.maxY - bounds.minY;
    if (!Number.isFinite(span) || span <= 0) throw new Error('Avatar has an invalid height');
    this.scale = AVATAR_HEIGHT_METRES / span;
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
    if (this.materials.length > 255) throw new Error('Unsupported avatar material count');

    this.triangles = new Int32Array(indices);
    this.triangleMaterials = new Uint8Array(triangleMaterials);
    this.worldPositions = new Float64Array(vertexCount * 3);
    this.localPositions = new Float64Array(vertexCount * 3);
  }

  #buildAnimations(animations = []) {
    for (const state of STATES) {
      const clip = animations.find(animation => animation.name.toLowerCase().endsWith(`_${state}`));
      if (!clip) throw new Error(`Avatar is missing its ${state} animation`);
      const action = this.mixer.clipAction(clip);
      if (state === 'jump') {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      }
      this.actions[state] = action;
    }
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
    this.mixer.update(deltaSeconds);

    // Hold each sampled pose for a fixed time. Between steps the volume
    // stays as it is: the shader moves and turns it, so walking and turning
    // never rebuild it and the body does not shimmer.
    const action = this.actions[desiredState];
    const frame = Math.floor(Math.max(0, action.time) * VOXEL_FRAMES_PER_SECOND);
    const key = `${desiredState}:${frame}:${this.colourRevision}`;
    if (key === this.frameKey) return;
    this.frameKey = key;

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

    this.#voxelize();
  }

  /**
   * Occupied 1 cm surface cells of the posed avatar: a cell is occupied when
   * a posed triangle touches it. Each cell becomes one RGBA texel in the
   * volume (colour + size 1). The cell takes the material of the touching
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
      this.splatCount = 0;
      this.volume.count = 0;
      return;
    }
    const minIx = Math.floor(minVx), maxIx = Math.floor(maxVx);
    const minIy = Math.floor(minVy), maxIy = Math.floor(maxVy);
    const minIz = Math.floor(minVz), maxIz = Math.floor(maxVz);
    const nx = maxIx - minIx + 1;
    const ny = maxIy - minIy + 1;
    const nz = maxIz - minIz + 1;
    const cells = nx * ny * nz;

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
    for (let t = 0; t < triangles.length; t += 3) {
      const ia = triangles[t];
      const ib = triangles[t + 1];
      const ic = triangles[t + 2];
      const a = ia * 3, b = ib * 3, c = ic * 3;
      const ax = vertices[a], ay = vertices[a + 1], az = vertices[a + 2];
      const bx = vertices[b], by = vertices[b + 1], bz = vertices[b + 2];
      const cx = vertices[c], cy = vertices[c + 1], cz = vertices[c + 2];

      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const nxv = e1y * e2z - e1z * e2y;
      const nyv = e1z * e2x - e1x * e2z;
      const nzv = e1x * e2y - e1y * e2x;
      const normalLength = Math.hypot(nxv, nyv, nzv);
      if (!(normalLength > 1e-12)) continue;
      const area = 0.5 * normalLength;
      const centreX = (ax + bx + cx) / 3;
      const centreY = (ay + by + cy) / 3;
      const centreZ = (az + bz + cz) / 3;
      const material = triangleMaterials[t / 3] + 1;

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
            if (!triangleTouchesCell(vertices, ia, ib, ic, px, py, pz)) continue;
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

    const size = cells * 4;
    const volume = this.volume;
    if (volume.data.length < size) volume.data = new Uint8Array(Math.ceil(size * 1.2));
    const data = volume.data;
    data.fill(0, 0, size);
    for (let i = 0; i < touchCount; i++) {
      const g = touched[i];
      const material = this.materials[surfMat[g] - 1];
      const colour = material.current;
      const at = g * 4;
      data[at] = (colour >> 16) & 255;
      data[at + 1] = (colour >> 8) & 255;
      data[at + 2] = colour & 255;
      data[at + 3] = 1;
      surfWeight[g] = 0;
      surfMat[g] = 0;
    }

    volume.nx = nx;
    volume.ny = ny;
    volume.nz = nz;
    volume.ox = minIx;
    volume.oy = minIy;
    volume.oz = minIz;
    volume.count = touchCount;
    volume.version++;
    this.splatCount = touchCount;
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
    this.colourRevision++;
  }

  resetColors() {
    for (const material of this.materials) material.current = material.original;
    this.colourRevision++;
  }

  dispose() {
    this.splatCount = 0;
    this.volume.count = 0;
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.source);
    this.source.traverse(object => {
      if (!object.isMesh) return;
      object.geometry?.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) material?.dispose();
    });
  }
}
