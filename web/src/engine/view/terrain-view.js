/**
 * TerrainView — draws stored World Mixels as solid boxes.
 *
 * Every instanced box comes from a Mixel record held by the shared World
 * (`world.mixels`): its scale is the Mixel extents in metres and its position
 * is the Mixel centre in metres. Nothing is drawn for a Mixel that the World
 * does not store. The view extracts no surface mesh and has no face list; a
 * Mixel is one box and its neighbouring Mixels hide the faces between them by
 * depth, not by cutting geometry.
 *
 * Streamed tiles are batched like the working view: one InstancedMesh per
 * fixed tile, positioned at the nearest periodic copy of the tile for the
 * current camera position. `install`, `remove` and `apply` follow the
 * RegionStreamer changes. Visibility is camera-only: distance fades discard
 * pixels in the shader, and no world record is ever edited or removed for
 * display reasons.
 *
 * The shared display-mode uniforms (`overlay.grid`, `overlay.volume`) come
 * from OverlayView; grid lines mark fixed chunk boundaries (`CHUNK` Plancks)
 * and the orange mark shows the periodic world seam.
 */
import * as T from 'three';
import {PERIOD, PER_METER, CHUNK, wrap, tileHash} from '../core/planck.js';

const SIZE = PERIOD / PER_METER;
const CHUNK_M = CHUNK / PER_METER;

/** Ground, soil and hill palette shader shared with the far overlay patches. */
export const TERRAIN_PALETTE = `
vec3 ground(float h){
 vec3 sand=vec3(.75,.56,.31),grass=vec3(.085,.26,.115);
 vec3 c=mix(sand,grass,smoothstep(.28,1.2,h));
 c=mix(c,vec3(.25,.395,.11),smoothstep(3.,11.,h));
 return mix(c,vec3(.33,.34,.30),smoothstep(12.,17.,h));
}
`;

/** Nearest periodic copy of a position in metres around a reference. */
const nearest = (v, reference) => reference + wrap(v - reference + SIZE / 2, SIZE) - SIZE / 2;

/**
 * Matrix that scales the unit box to a Mixel's extents in metres and moves it
 * to the Mixel centre. The same formula as the working view.
 */
export function mixelMatrix(mixel, matrix = new T.Matrix4()) {
  const w = mixel.w / PER_METER, h = mixel.h / PER_METER, l = mixel.l / PER_METER;
  matrix.makeScale(w, h, l);
  matrix.setPosition(
    (mixel.x + mixel.w / 2) / PER_METER,
    (mixel.y + mixel.h / 2) / PER_METER,
    (mixel.z + mixel.l / 2) / PER_METER
  );
  return matrix;
}

export class TerrainView {
  /**
   * @param {object} options
   * @param {T.Scene} options.scene scene from SceneRig
   * @param {object} options.world World that owns the stored Mixels
   * @param {object} [options.overlay] OverlayView whose grid/volume uniforms are shared
   */
  constructor({scene, world, overlay = null} = {}) {
    if (!scene) throw new TypeError('TerrainView needs a scene');
    if (!world || !(world.mixels instanceof Set))
      throw new TypeError('TerrainView needs a World');
    this.scene = scene;
    this.world = world;
    this.grid = overlay?.grid ?? {value: 0};
    this.volume = overlay?.volume ?? {value: 0};
    this.unit = new T.BoxGeometry();
    // Only samples covered by surviving Mixel fragments are marked.
    this.material = new T.MeshLambertMaterial({
      fog: false, stencilWrite: true, stencilRef: 1, stencilZPass: T.ReplaceStencilOp
    });
    const grid = this.grid, volume = this.volume;
    this.material.onBeforeCompile = p => {
      p.uniforms.showGrid = grid;
      p.uniforms.showVolume = volume;
      p.vertexShader = 'varying vec3 wp; varying float face; varying float volume;\n' +
        p.vertexShader.replace('#include <begin_vertex>', `
    #include <begin_vertex>
    wp=(modelMatrix*instanceMatrix*vec4(position,1.)).xyz;
    face=normal.y;
    volume=instanceMatrix[0].x*instanceMatrix[1].y*instanceMatrix[2].z*1000.;
   `);
      p.fragmentShader = TERRAIN_PALETTE +
        'varying vec3 wp;varying float face;varying float volume;uniform float showGrid;uniform float showVolume;\n' +
        p.fragmentShader.replace('#include <color_fragment>', `
    #include <color_fragment>
    // Stable screen-space interleaved gradient noise across one chunk.
    float fade=smoothstep(12.,16.,length(wp.xz-cameraPosition.xz));
    float threshold=fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))));
    if(threshold<fade)discard;
    vec3 soil=mix(vec3(.18,.105,.069),vec3(.46,.31,.18),smoothstep(-4.,12.,wp.y));
    vec2 tile=floor(mod(wp.xz,${SIZE}.)*2.);
    float tint=.92+.16*fract(52.982*fract(dot(tile,vec2(.06711,.00584))));
    diffuseColor.rgb=face>.5?ground(wp.y)*tint:mix(soil,ground(wp.y),.24);
    if(showVolume>.5)diffuseColor.rgb=mix(vec3(.048,.37,.59),vec3(.97,.42,.09),log2(volume+1.)/17.);
    if(showGrid>.5&&face>.5){
      vec2 d=abs(fract(wp.xz/${CHUNK_M}+.5)-.5)*${CHUNK_M};
      float g=1.-smoothstep(.012,.036,min(d.x,d.y));
      vec2 seam=abs(fract(wp.xz/${SIZE}.+.5)-.5)*${SIZE}.;
      diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.80,1.,.94),g*.84);
      if(min(seam.x,seam.y)<.075)diffuseColor.rgb=vec3(1.,.4,.02);
    }`);
    };
    /** Drawn tile batches keyed by canonical tile hash. */
    this.batches = new Map();
  }

  /** Number of Mixels currently drawn across all batches. */
  get count() {
    let n = 0;
    for (const batch of this.batches.values()) n += batch.mesh.count;
    return n;
  }

  /** Drawn batch for a canonical tile hash, or null. */
  batch(id) { return this.batches.get(id) ?? null; }

  /**
   * Build one instanced batch from the Mixels of a built tile that the World
   * actually stores. Returns the batch, or null when nothing is stored.
   */
  install(tile) {
    if (!tile || !Array.isArray(tile.mixels))
      throw new TypeError('TerrainView.install expects a built terrain tile');
    const id = tileHash(tile.i, tile.k);
    if (this.batches.has(id)) return null;
    const mixels = tile.mixels.filter(m => this.world.mixels.has(m));
    if (!mixels.length) return null;
    const mesh = new T.InstancedMesh(this.unit, this.material, mixels.length);
    const m = new T.Matrix4();
    const ox = tile.x / PER_METER, oz = tile.z / PER_METER;
    const local = new T.Vector3();
    for (let i = 0; i < mixels.length; i++) {
      // Instances are stored relative to the tile origin; mesh.position poses
      // the whole tile at its nearest periodic copy around the camera.
      mixelMatrix(mixels[i], m);
      local.setFromMatrixPosition(m);
      m.setPosition(local.x - ox, local.y, local.z - oz);
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    this.scene.add(mesh);
    const batch = {tile, mesh};
    this.batches.set(id, batch);
    return batch;
  }

  /** Remove one drawn tile batch by canonical tile hash. */
  remove(id) {
    const batch = this.batches.get(id);
    if (!batch) return false;
    if (batch.surface) {
      batch.mesh.remove(batch.surface);
      batch.surface.geometry.dispose();
      batch.surface = null;
    }
    this.scene.remove(batch.mesh);
    batch.mesh.dispose();
    this.batches.delete(id);
    return true;
  }

  /** Follow the adds and removes of one RegionStreamer update. */
  apply(changes) {
    let changed = false;
    for (const change of changes) {
      if (change.type === 'add') {
        if (this.install(change.tile)) changed = true;
      } else if (change.type === 'remove') {
        if (this.remove(change.id)) changed = true;
      }
    }
    return changed;
  }

  /** Place each tile batch at its nearest periodic copy around the camera. */
  pose(position) {
    for (const {tile, mesh} of this.batches.values())
      mesh.position.set(
        nearest(tile.x / PER_METER, position.x), 0,
        nearest(tile.z / PER_METER, position.z)
      );
  }

  /** Pose the batches and return the number of drawn Mixels. */
  render(position) {
    this.pose(position);
    return this.count;
  }

  /** Remove every batch and release the shared box geometry and material. */
  dispose() {
    for (const id of [...this.batches.keys()]) this.remove(id);
    this.unit.dispose();
    this.material.dispose();
  }
}
