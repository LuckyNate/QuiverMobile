/**
 * Avatar — a Quaternius character from the BoxelEngine avatar set.
 *
 * The GLB is loaded with Three's loader only for its skinned pose and
 * animation clips. The avatar owns a PlanckPartition: each frame its posed
 * mesh marks occupied Plancks in that space and fills them with Boxels.
 * MixelPacker combines the Boxels into Mixels, which VoxelRenderer draws
 * through the same path as the terrain. The character scales to 1.76 m tall
 * and keeps the BoxelEngine clothing colour controls.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { PLANCK_METRES } from '../core/constants.js';
import { Boxel, MAX_BRIGHTNESS, MIN_BRIGHTNESS } from '../core/Boxel.js';
import { PlanckPartition } from '../core/PlanckPartition.js';
import { MixelPacker } from '../core/MixelPacker.js';

export const AVATAR_HEIGHT_METRES = 1.76;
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
const WALK_SPEED_THRESHOLD = 0.08;
const RUN_SPEED_THRESHOLD = 4.1;
const FOOT_OFFSET_PLANCKS = 0.25;
const INTERIOR_BRIGHTNESS = 244;
const CELL_HALF = 0.5;
const COORD_EPSILON = 1e-9;

const LIGHT_LENGTH = Math.hypot(0.46, 0.81, 0.36);
const LIGHT_X = 0.46 / LIGHT_LENGTH;
const LIGHT_Y = 0.81 / LIGHT_LENGTH;
const LIGHT_Z = 0.36 / LIGHT_LENGTH;
const NEIGHBOURS = [
  [1, 0, 0], [-1, 0, 0],
  [0, 1, 0], [0, -1, 0],
  [0, 0, 1], [0, 0, -1]
];

const loader = new GLTFLoader();
const boxels = new Map();
const cellKey = (x, y, z) => `${x},${y},${z}`;

const wrapColour = value => Math.max(0, Math.min(255, Math.round(value)));
const hexToRgb = hex => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];

function clothingGroup(name) {
  if (/shoe|boot|sock/i.test(name)) return 'shoes';
  if (/pant|short|skirt/i.test(name)) return 'bottom';
  if (/shirt|jacket|dress/i.test(name)) return 'top';
  return null;
}

/** One shared immutable Boxel for a colour and brightness pair. */
function boxelFor(colour, brightness) {
  const key = colour * 256 + brightness;
  let boxel = boxels.get(key);
  if (!boxel) {
    boxel = new Boxel(colour, brightness);
    boxels.set(key, boxel);
  }
  return boxel;
}

function separatedOnAxis(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, ux, uy, uz) {
  const radius = CELL_HALF * (Math.abs(ux) + Math.abs(uy) + Math.abs(uz));
  const p0 = v0x * ux + v0y * uy + v0z * uz;
  const p1 = v1x * ux + v1y * uy + v1z * uz;
  const p2 = v2x * ux + v2y * uy + v2z * uz;
  return Math.min(p0, p1, p2) > radius || Math.max(p0, p1, p2) < -radius;
}

/** True when triangle (ia, ib, ic) touches the Planck cube around (cx, cy, cz). */
function triangleTouchesPlanck(vertices, ia, ib, ic, cx, cy, cz) {
  const a = ia * 3;
  const b = ib * 3;
  const c = ic * 3;
  const v0x = vertices[a] - cx, v0y = vertices[a + 1] - cy, v0z = vertices[a + 2] - cz;
  const v1x = vertices[b] - cx, v1y = vertices[b + 1] - cy, v1z = vertices[b + 2] - cz;
  const v2x = vertices[c] - cx, v2y = vertices[c + 1] - cy, v2z = vertices[c + 2] - cz;

  if (Math.min(v0x, v1x, v2x) > CELL_HALF || Math.max(v0x, v1x, v2x) < -CELL_HALF) return false;
  if (Math.min(v0y, v1y, v2y) > CELL_HALF || Math.max(v0y, v1y, v2y) < -CELL_HALF) return false;
  if (Math.min(v0z, v1z, v2z) > CELL_HALF || Math.max(v0z, v1z, v2z) < -CELL_HALF) return false;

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

function brightnessForNormal() {
  return INTERIOR_BRIGHTNESS;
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
    this.space = new PlanckPartition();
    this.mixels = [];
    this.occupiedBounds = null;
    this.voxelCount = 0;
    this.vertex = new THREE.Vector3();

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
    this.state = state;
  }

  /** Advance animation, occupy Plancks with Boxels, and pack their Mixels. */
  update(deltaSeconds, player) {
    const desiredState = !player.grounded
      ? 'jump'
      : player.speed > RUN_SPEED_THRESHOLD
        ? 'run'
        : player.speed > WALK_SPEED_THRESHOLD ? 'walk' : 'idle';
    this.#setState(desiredState);
    this.mixer.update(deltaSeconds);

    const { minY } = this.#samplePose();
    const planckScale = this.scale / PLANCK_METRES;
    const cos = Math.cos(player.facing);
    const sin = Math.sin(player.facing);
    const world = this.worldPositions;
    const local = this.localPositions;
    for (let offset = 0; offset < world.length; offset += 3) {
      const x = world[offset] * planckScale;
      const z = world[offset + 2] * planckScale;
      local[offset] = cos * x + sin * z;
      local[offset + 1] = (world[offset + 1] - minY) * planckScale + FOOT_OFFSET_PLANCKS;
      local[offset + 2] = -sin * x + cos * z;
    }

    const originX = Math.round(player.x / PLANCK_METRES);
    const originY = Math.round(player.y / PLANCK_METRES);
    const originZ = Math.round(player.z / PLANCK_METRES);
    this.#occupySpace(originX, originY, originZ);
    this.mixels = new MixelPacker(this.space).pack();
  }

  /**
   * Write the posed avatar into this.space: a Planck is occupied when a posed
   * triangle touches it, enclosed Plancks are filled, and each occupied
   * Planck receives one Boxel.
   */
  #occupySpace(originX, originY, originZ) {
    if (this.occupiedBounds) {
      const b = this.occupiedBounds;
      this.space.assignVolume(b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ, null);
      this.occupiedBounds = null;
    }
    const materialColours = this.materials.map(material => material.current);
    const vertices = this.localPositions;
    const triangles = this.triangles;
    const triangleMaterials = this.triangleMaterials;
    const surface = new Map();
    let minIx = Infinity, maxIx = -Infinity;
    let minIy = Infinity, maxIy = -Infinity;
    let minIz = Infinity, maxIz = -Infinity;

    for (let t = 0; t < triangles.length; t += 3) {
      const ia = triangles[t];
      const ib = triangles[t + 1];
      const ic = triangles[t + 2];
      const material = triangleMaterials[t / 3];
      const a = ia * 3, b = ib * 3, c = ic * 3;
      const ax = vertices[a], ay = vertices[a + 1], az = vertices[a + 2];
      const bx = vertices[b], by = vertices[b + 1], bz = vertices[b + 2];
      const cx = vertices[c], cy = vertices[c + 1], cz = vertices[c + 2];

      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const normalLength = Math.hypot(nx, ny, nz);
      if (!(normalLength > 1e-12)) continue;
      const area = 0.5 * normalLength;
      const unx = nx / normalLength;
      const uny = ny / normalLength;
      const unz = nz / normalLength;
      const centreX = (ax + bx + cx) / 3;
      const centreY = (ay + by + cy) / 3;
      const centreZ = (az + bz + cz) / 3;

      const x0 = Math.floor(Math.min(ax, bx, cx));
      const x1 = Math.max(x0, Math.floor(Math.max(ax, bx, cx) - COORD_EPSILON));
      const y0 = Math.floor(Math.min(ay, by, cy));
      const y1 = Math.max(y0, Math.floor(Math.max(ay, by, cy) - COORD_EPSILON));
      const z0 = Math.floor(Math.min(az, bz, cz));
      const z1 = Math.max(z0, Math.floor(Math.max(az, bz, cz) - COORD_EPSILON));

      for (let iz = z0; iz <= z1; iz++) {
        for (let iy = y0; iy <= y1; iy++) {
          for (let ix = x0; ix <= x1; ix++) {
            const px = ix + 0.5;
            const py = iy + 0.5;
            const pz = iz + 0.5;
            if (!triangleTouchesPlanck(vertices, ia, ib, ic, px, py, pz)) continue;

            const key = cellKey(ix, iy, iz);
            let cell = surface.get(key);
            if (!cell) {
              cell = {
                ix, iy, iz,
                weights: new Float64Array(materialColours.length),
                bestWeight: -1,
                nx: 0, ny: 0, nz: 0,
                material: 0,
                brightness: 235
              };
              surface.set(key, cell);
              if (ix < minIx) minIx = ix;
              if (ix > maxIx) maxIx = ix;
              if (iy < minIy) minIy = iy;
              if (iy > maxIy) maxIy = iy;
              if (iz < minIz) minIz = iz;
              if (iz > maxIz) maxIz = iz;
            }
            const dx = px - centreX;
            const dy = py - centreY;
            const dz = pz - centreZ;
            const weight = area / (0.05 + dx * dx + dy * dy + dz * dz);
            cell.weights[material] += weight;
            if (weight > cell.bestWeight) {
              cell.bestWeight = weight;
              cell.nx = unx;
              cell.ny = uny;
              cell.nz = unz;
            }
          }
        }
      }
    }

    if (surface.size === 0) {
      this.voxelCount = 0;
      this.mixels = [];
      return;
    }

    const surfaceCells = [];
    for (const cell of surface.values()) {
      let material = 0;
      for (let i = 1; i < cell.weights.length; i++) {
        if (cell.weights[i] > cell.weights[material]) material = i;
      }
      cell.material = material;
      cell.brightness = brightnessForNormal(cell.nx, cell.ny, cell.nz);
      surfaceCells.push(cell);
    }

    // Open air reaches the padded boundary. Any empty Planck inside the
    // surface that air cannot reach is enclosed and becomes occupied too.
    const loX = minIx - 1, hiX = maxIx + 1;
    const loY = minIy - 1, hiY = maxIy + 1;
    const loZ = minIz - 1, hiZ = maxIz + 1;
    const exterior = new Set();
    const airQueue = [];
    const markAir = (x, y, z) => {
      const key = cellKey(x, y, z);
      if (surface.has(key) || exterior.has(key)) return;
      exterior.add(key);
      airQueue.push([x, y, z]);
    };
    for (let y = loY; y <= hiY; y++) {
      for (let z = loZ; z <= hiZ; z++) {
        markAir(loX, y, z);
        markAir(hiX, y, z);
      }
    }
    for (let x = loX + 1; x < hiX; x++) {
      for (let z = loZ; z <= hiZ; z++) {
        markAir(x, loY, z);
        markAir(x, hiY, z);
      }
      for (let y = loY + 1; y < hiY; y++) {
        markAir(x, y, loZ);
        markAir(x, y, hiZ);
      }
    }
    for (let head = 0; head < airQueue.length; head++) {
      const [x, y, z] = airQueue[head];
      for (const [dx, dy, dz] of NEIGHBOURS) {
        const nx = x + dx, ny = y + dy, nz = z + dz;
        if (nx < loX || nx > hiX || ny < loY || ny > hiY || nz < loZ || nz > hiZ) continue;
        markAir(nx, ny, nz);
      }
    }

    const interior = new Map();
    const interiorQueue = [];
    const fillInterior = (cell, ix, iy, iz) => {
      if (ix < minIx || ix > maxIx || iy < minIy || iy > maxIy || iz < minIz || iz > maxIz) return;
      const key = cellKey(ix, iy, iz);
      if (surface.has(key) || exterior.has(key) || interior.has(key)) return;
      interior.set(key, { ix, iy, iz, material: cell.material, brightness: INTERIOR_BRIGHTNESS });
      interiorQueue.push(key);
    };
    for (const cell of surfaceCells) {
      for (const [dx, dy, dz] of NEIGHBOURS) fillInterior(cell, cell.ix + dx, cell.iy + dy, cell.iz + dz);
    }
    for (let head = 0; head < interiorQueue.length; head++) {
      const cell = interior.get(interiorQueue[head]);
      for (const [dx, dy, dz] of NEIGHBOURS) fillInterior(cell, cell.ix + dx, cell.iy + dy, cell.iz + dz);
    }

    const place = cell => {
      this.space.assignPlanck(
        originX + cell.ix,
        originY + cell.iy,
        originZ + cell.iz,
        boxelFor(materialColours[cell.material], cell.brightness)
      );
    };
    for (const cell of surfaceCells) place(cell);
    for (const cell of interior.values()) place(cell);

    this.occupiedBounds = {
      minX: originX + minIx,
      minY: originY + minIy,
      minZ: originZ + minIz,
      maxX: originX + maxIx + 1,
      maxY: originY + maxIy + 1,
      maxZ: originZ + maxIz + 1
    };
    this.voxelCount = surfaceCells.length + interior.size;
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
  }

  resetColors() {
    for (const material of this.materials) material.current = material.original;
  }

  dispose() {
    if (this.occupiedBounds) {
      const b = this.occupiedBounds;
      this.space.assignVolume(b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ, null);
      this.occupiedBounds = null;
    }
    this.mixels = [];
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
