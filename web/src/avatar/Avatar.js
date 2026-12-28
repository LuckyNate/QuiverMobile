/**
 * Avatar — a Quaternius character from the BoxelEngine avatar set.
 *
 * The GLB is loaded with Three's loader only for its skinned pose and
 * animation clips. Each frame the current pose is evaluated in software and
 * written as world-space triangles for CharacterRenderer. The character
 * scales to 1.76 m tall and keeps the BoxelEngine clothing colour controls.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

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

const loader = new GLTFLoader();

const wrapColour = value => Math.max(0, Math.min(255, Math.round(value)));
const hexToRgb = hex => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];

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
    this.position = new Float32Array(0);
    this.vertex = new THREE.Vector3();

    this.#buildGeometry();
    this.#buildAnimations(gltf.animations);

    this.actions.idle.play();
    this.mixer.update(0);
    const bounds = this.#samplePose();
    const span = bounds.maxY - bounds.minY;
    if (!Number.isFinite(span) || span <= 0) throw new Error('Avatar has an invalid height');
    this.scale = AVATAR_HEIGHT_METRES / span;
    this.#refreshPalette();
  }

  static async load(id, name = '') {
    const base = document.baseURI || globalThis.location?.href || '';
    const url = new URL(`avatars/${id}.glb`, base).href;
    const gltf = await loader.loadAsync(url);
    return new Avatar(gltf, id, name);
  }

  get triangleCount() { return this.triangleOrder.length / 3; }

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
    const grouped = new Map();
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
        let list = grouped.get(materialIndex);
        if (!list) {
          list = [];
          grouped.set(materialIndex, list);
        }
        for (let corner = 0; corner < 3; corner++) {
          const local = index ? index.getX(triangle * 3 + corner) : triangle * 3 + corner;
          list.push(vertexOffset + local);
        }
      }
    });

    const order = [];
    this.drawRanges = [];
    for (let materialIndex = 0; materialIndex < this.materials.length; materialIndex++) {
      const list = grouped.get(materialIndex);
      if (!list || list.length === 0) continue;
      const start = order.length;
      for (const id of list) order.push(id);
      this.drawRanges.push({ materialIndex, start, count: list.length });
    }
    if (order.length === 0 || this.meshes.length === 0 || this.materials.length > 15)
      throw new Error('Unsupported avatar geometry or materials');

    this.triangleOrder = new Int32Array(order);
    this.position = new Float32Array(order.length * 3);
    this.worldPositions = new Float64Array(vertexCount * 3);
    this.palette = new Float32Array(this.materials.length * 3);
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

  /** Advance animation and write the posed triangles at the player body. */
  update(deltaSeconds, player) {
    const desiredState = !player.grounded
      ? 'jump'
      : player.speed > RUN_SPEED_THRESHOLD
        ? 'run'
        : player.speed > WALK_SPEED_THRESHOLD ? 'walk' : 'idle';
    this.#setState(desiredState);
    this.mixer.update(deltaSeconds);

    const { minY } = this.#samplePose();
    const scale = this.scale;
    const cos = Math.cos(player.facing);
    const sin = Math.sin(player.facing);
    const originX = player.x;
    const originY = player.y;
    const originZ = player.z;
    const world = this.worldPositions;
    const order = this.triangleOrder;
    const out = this.position;
    for (let i = 0, offset = 0; i < order.length; i++, offset += 3) {
      const w = order[i] * 3;
      const x = world[w] * scale;
      const y = (world[w + 1] - minY) * scale;
      const z = world[w + 2] * scale;
      out[offset] = originX + cos * x + sin * z;
      out[offset + 1] = originY + y;
      out[offset + 2] = originZ - sin * x + cos * z;
    }
  }

  #refreshPalette() {
    for (let i = 0; i < this.materials.length; i++) {
      const hex = this.materials[i].current;
      this.palette[i * 3] = ((hex >> 16) & 255) / 255;
      this.palette[i * 3 + 1] = ((hex >> 8) & 255) / 255;
      this.palette[i * 3 + 2] = (hex & 255) / 255;
    }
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
    this.#refreshPalette();
  }

  resetColors() {
    for (const material of this.materials) material.current = material.original;
    this.#refreshPalette();
  }

  dispose() {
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
