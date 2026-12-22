/**
 * OverlayView — display-only smoothness and mode overlays.
 *
 * Two parts:
 *
 *   display modes   the `grid` and `volume` uniforms shared with TerrainView.
 *                   Grid lines mark fixed chunk boundaries; volume colouring
 *                   maps Mixel volume from blue to orange. Both are display
 *                   choices, never world state.
 *
 *   far patches     coarse terrain planes and flat sea-level caps drawn beyond
 *                   the loaded tiles, exactly like the working view's distance
 *                   field. They are level-of-detail smoothness only: the World
 *                   still holds every full Mixel and full Planck, and the
 *                   patches are never written back to the partition.
 *
 * Far terrain heights come from the shared ElevationField; far water caps
 * read the water volume's wet Planck query. A loaded terrain batch is left to
 * the exact Mixel and water geometry, never covered by a far cap.
 */
import * as T from 'three';
import {PERIOD, PER_METER, WIDTH, CHUNK, wrap, tileHash} from '../core/planck.js';
import {HAZE, RANGE} from './scene-rig.js';
import {TERRAIN_PALETTE} from './terrain-view.js';

export const PATCH = 64;
export const STEP = 2;

const SIZE = PERIOD / PER_METER;
const TILE_X = PERIOD / WIDTH;
const PATCHES = SIZE / PATCH;

export class OverlayView {
  /**
   * @param {object} options
   * @param {T.Scene} options.scene scene from SceneRig
   * @param {object} options.field ElevationField for far terrain patches
   * @param {number} [options.haze=HAZE] haze start distance in metres
   * @param {number} [options.range=RANGE] full fog distance in metres
   * @param {object} [options.waterMaterial=null] material for far water caps
   */
  constructor({scene, field, haze = HAZE, range = RANGE, waterMaterial = null} = {}) {
    if (!scene) throw new TypeError('OverlayView needs a scene');
    if (!field || typeof field.height !== 'function')
      throw new TypeError('OverlayView needs an ElevationField');
    this.scene = scene;
    this.field = field;
    this.haze = haze;
    this.range = range;
    this.waterMaterial = waterMaterial;
    /** Display-mode uniforms shared with TerrainView. */
    this.grid = {value: 0};
    this.volume = {value: 0};
    /** Far terrain patches keyed by wrapped patch hash. */
    this.patches = new Map();
    this.farMaterial = new T.ShaderMaterial({
      // The stencil reserves samples already covered by detailed terrain.
      stencilWrite: true, stencilFunc: T.EqualStencilFunc, stencilRef: 0,
      uniforms: {haze: {value: scene.fog?.color ?? new T.Color(0xc4e2ed)}},
      vertexShader: `varying vec3 w;
    void main(){
     w=(modelMatrix*vec4(position,1.)).xyz;
     gl_Position=projectionMatrix*viewMatrix*vec4(w,1.);
    }`,
      fragmentShader: TERRAIN_PALETTE + `uniform vec3 haze;varying vec3 w;
    void main(){
     vec3 normal=normalize(cross(dFdx(w),dFdy(w)));
     float radius=length(w.xz-cameraPosition.xz);
     if(radius>=${range}.)discard;
     float light=.55+.59*max(0.,dot(normal,normalize(vec3(-7.,11.,3.))));
     float fog=smoothstep(${haze}.,${range}.,radius);
     gl_FragColor=vec4(mix(ground(w.y)*light,haze,fog),1.);
     #include <colorspace_fragment>
    }`
    });
  }

  /** Build one far terrain patch mesh at horizontal metres (x, z). */
  makePatch(x, z) {
    const geo = new T.PlaneGeometry(PATCH, PATCH, PATCH / STEP, PATCH / STEP);
    geo.rotateX(-Math.PI / 2);
    const points = geo.attributes.position;
    for (let i = 0; i < points.count; i++) {
      const px = (x + points.getX(i)) * PER_METER, pz = (z + points.getZ(i)) * PER_METER;
      points.setY(i, this.field.height(px, pz) / PER_METER);
    }
    const mesh = new T.Mesh(geo, this.farMaterial);
    mesh.renderOrder = 1;
    this.scene.add(mesh);
    return mesh;
  }

  /**
   * Draw the flat sea-level cap over a far terrain patch where the water
   * volume is wet at sea level and no loaded tile covers the sample.
   */
  patchWater(mesh, {water = null, loaded = new Set()} = {}) {
    const old = mesh.userData.water;
    if (old) {
      mesh.remove(old);
      old.geometry.dispose();
      mesh.userData.water = null;
    }
    if (!water || !this.waterMaterial) return;
    const side = PATCH / STEP, wet = new Uint8Array(side * side);
    const x0 = mesh.position.x - PATCH / 2, z0 = mesh.position.z - PATCH / 2;
    for (let z = 0; z < side; z++) for (let x = 0; x < side; x++) {
      const X = x0 + (x + .5) * STEP, Z = z0 + (z + .5) * STEP;
      wet[x + z * side] = Number(water.occupied(X * PER_METER, -1, Z * PER_METER));
    }
    const pos = [], nor = [], tri = [], half = PATCH / 2;
    const quad = (ax, az, bx, bz) => {
      const base = pos.length / 3;
      pos.push(ax - half, 0, bz - half, bx - half, 0, bz - half, bx - half, 0, az - half, ax - half, 0, az - half);
      for (let i = 0; i < 4; i++) nor.push(0, 1, 0);
      tri.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };
    for (let z = 0; z < side; z++) for (let x = 0; x < side; x++) {
      const p = x + z * side;
      if (!wet[p]) continue;
      let w = 1, l = 1;
      while (x + w < side && wet[p + w]) w++;
      extend: while (z + l < side) {
        for (let i = 0; i < w; i++) if (!wet[p + l * side + i]) break extend;
        l++;
      }
      for (let j = 0; j < l; j++) wet.fill(0, p + j * side, p + j * side + w);
      // A wet sample cell is skipped only where loaded tiles cover it. A
      // sample can straddle a loaded tile edge, so clip the merged quad on
      // tile borders: loaded tiles keep their exact column water and the far
      // cap fills the rest with no gap and no overlapping coplanar faces.
      const ax = x * STEP, az = z * STEP, bx = (x + w) * STEP, bz = (z + l) * STEP;
      const wx0 = x0 + ax, wx1 = x0 + bx, wz0 = z0 + az, wz1 = z0 + bz;
      const i0 = Math.floor(wx0 * PER_METER / WIDTH);
      const i1 = Math.floor((wx1 * PER_METER - 1e-6) / WIDTH);
      const k0 = Math.floor(wz0 * PER_METER / CHUNK);
      const k1 = Math.floor((wz1 * PER_METER - 1e-6) / CHUNK);
      let overlaps = false;
      for (let i = i0; i <= i1 && !overlaps; i++)
        for (let k = k0; k <= k1; k++)
          if (loaded.has(tileHash(i, k))) { overlaps = true; break; }
      if (!overlaps) { quad(ax, az, bx, bz); continue; }
      for (let i = i0; i <= i1; i++) {
        const sx0 = Math.max(wx0, i * WIDTH / PER_METER), sx1 = Math.min(wx1, (i + 1) * WIDTH / PER_METER);
        if (sx1 <= sx0) continue;
        for (let k = k0; k <= k1; k++) {
          if (loaded.has(tileHash(i, k))) continue;
          const sz0 = Math.max(wz0, k * CHUNK / PER_METER), sz1 = Math.min(wz1, (k + 1) * CHUNK / PER_METER);
          if (sz1 <= sz0) continue;
          quad(sx0 - x0, sz0 - z0, sx1 - x0, sz1 - z0);
        }
      }
    }
    if (!tri.length) return;
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geometry.setAttribute('normal', new T.Float32BufferAttribute(nor, 3));
    geometry.setIndex(tri);
    geometry.computeBoundingSphere();
    const surface = new T.Mesh(geometry, this.waterMaterial);
    surface.renderOrder = 2;
    mesh.userData.water = surface;
    mesh.add(surface);
  }

  /**
   * Cover the area around a horizontal position in metres with far patches.
   * `loaded` is the set or map of loaded TerrainView batch ids. `dirty` is an
   * optional set of core tile hashes whose wet set changed; when omitted the
   * water volume's dirty set is read. The caller clears the dirty set after
   * both WaterView and OverlayView have read it.
   */
  stream(position, {water = null, loaded = new Set(), dirty = null} = {}) {
    const changed = new Set();
    const dirtyIds = dirty ?? water?.dirty ?? null;
    if (dirtyIds) for (const id of dirtyIds) {
      const i = id % TILE_X, k = Math.floor(id / TILE_X);
      changed.add(
        wrap(Math.floor(i * (WIDTH / PER_METER) / PATCH), PATCHES) +
        PATCHES * wrap(Math.floor(k * (CHUNK / PER_METER) / PATCH), PATCHES)
      );
    }
    const half = PATCH / 2, span = PATCHES;
    for (const mesh of this.patches.values()) mesh.visible = false;
    for (let i = Math.floor((position.x - this.range) / PATCH); i <= Math.floor((position.x + this.range) / PATCH); i++)
      for (let k = Math.floor((position.z - this.range) / PATCH); k <= Math.floor((position.z + this.range) / PATCH); k++) {
        const cx = i * PATCH + half, cz = k * PATCH + half;
        const dx = Math.max(0, Math.abs(cx - position.x) - half);
        const dz = Math.max(0, Math.abs(cz - position.z) - half);
        if (dx * dx + dz * dz >= this.range * this.range) continue;
        const id = wrap(i, span) + span * wrap(k, span);
        let mesh = this.patches.get(id);
        if (!mesh) {
          mesh = this.makePatch(cx, cz);
          this.patches.set(id, mesh);
          changed.add(id);
        }
        mesh.position.set(cx, 0, cz);
        if (changed.has(id)) this.patchWater(mesh, {water, loaded});
        mesh.visible = true;
      }
    for (const [id, mesh] of this.patches) if (!mesh.visible) {
      if (mesh.userData.water) {
        mesh.remove(mesh.userData.water);
        mesh.userData.water.geometry.dispose();
        mesh.userData.water = null;
      }
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      this.patches.delete(id);
    }
  }

  /** Remove every far patch and dispose the shared far material. */
  dispose() {
    for (const mesh of this.patches.values()) {
      if (mesh.userData.water) {
        mesh.remove(mesh.userData.water);
        mesh.userData.water.geometry.dispose();
        mesh.userData.water = null;
      }
      this.scene.remove(mesh);
      mesh.geometry.dispose();
    }
    this.patches.clear();
    this.farMaterial.dispose();
  }
}
