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
 * Full-resolution 400-Planck terrain chunks are batched one InstancedMesh per
 * chunk (`chunk.key`, a chunkId), positioned at the nearest periodic copy of
 * the chunk for the current camera position. `install`, `remove` and `apply`
 * follow the TerrainStreamer changes; the legacy tile shape
 * `{i, k, x, z, mixels}` is still accepted for the old tile path and tests.
 *
 * The court edge is a smooth mist border: terrain stays opaque and blends its
 * colour into the smooth heightfield colour through drifting world-space
 * noise; fully misted pixels are then discarded so the far heightfield patches
 * that OverlayView draws behind it show through with no hole. All 9 squares
 * of the 3 x 3 court draw solid terrain; only the last 1.5 m at the court edge
 * mists out, from solid at 4.5 m from the court centre to gone at the court
 * edge (6 m). The front border clears as the player walks up to it, so the
 * mist blows away on approach. The shell passes the streamer's court shift to
 * `pose`: the court centre follows the shifted loaded square, which holds an
 * extra row out front and no row behind.
 * `apply(changes, {dither: true})` fades every new chunk in as soon as it is
 * ready while removed chunks fade out to 0, and `step(dt)` advances those
 * fades; a chunk is disposed only after its fade reaches 0. A chunk is shown
 * only once it is fully built; an unbuilt chunk is never drawn. A new chunk
 * blooms in from its near edge to its far edge through the per-instance
 * `aFade` attribute (0..1) and the same drifting mist noise.
 * `pose(position, camera)` hides batches outside the camera view: chunks
 * behind the player stay loaded in the World but are not drawn, and they show
 * at once when the camera turns back to them.
 * `apply(changes)` without `dither` installs and removes immediately. Visibility stays a display choice: no
 * world record is ever edited or removed for display reasons.
 *
 * The shared display-mode uniforms (`overlay.grid`, `overlay.volume`) come
 * from OverlayView; grid lines mark the 5 m chunk boundaries (`chunk.edge`
 * Plancks) and the orange mark shows the periodic world seam.
 */
import * as T from 'three';
import {PERIOD, PER_METER, ROOT, CHUNK, wrap, tileHash} from '../core/planck.js';

const SIZE = PERIOD / PER_METER;
// Edge dither: the 3 x 3 court is 1.5 chunks from its centre chunk to each
// outer edge (3 x 3 x CHUNK / 2). The whole court draws solid terrain and
// only the last 1.5 m before the court edge dithers into the smooth
// heightfield, so the loaded terrain meets the heightfield with no hard seam
// while the chunk in front of the player stays fully rendered.
const COURT_HALF = (3 * CHUNK / 2) / PER_METER;
const DITHER_WIDTH = 1.5;
const FADE_START = COURT_HALF - DITHER_WIDTH;
const FADE_END = COURT_HALF;
// Front edge distance from the player runs from APPROACH_NEAR (player at the
// front of their own chunk) to APPROACH_FAR (player at the back).
const APPROACH_NEAR = 2 * COURT_HALF - CHUNK / PER_METER + .5;
const APPROACH_FAR = 2 * COURT_HALF;

/** Seconds to fade a new chunk in or an old chunk out. */
export const DITHER_IN = 0.35;
export const DITHER_OUT = 0.3;

/** Smooth value-noise mist field shared by the court border and chunk fade. */
const MIST_NOISE = `float hash21(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float vnoise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash21(i),hash21(i+vec2(1.,0.)),f.x),mix(hash21(i+vec2(0.,1.)),hash21(i+vec2(1.,1.)),f.x),f.y);}
float mist(vec2 p){return(vnoise(p)+.5*vnoise(p*2.03+vec2(5.2,1.3)))/1.5;}
`;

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

const frustum = new T.Frustum();
const projView = new T.Matrix4();
const box = new T.Box3();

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
    /** Centre of the loaded 3 x 3 chunk court in metres (nearest copy). */
    this.court = {value: new T.Vector2()};
    /** Court shift in chunks (one row out front in the look direction). */
    this.look = {value: new T.Vector2()};
    /** Mist shader clock in seconds. */
    this.time = {value: 0};
    // The terrain stays opaque: misted pixels blend to the far heightfield
    // colour and are discarded, so the far patches behind show through.
    this.material = new T.MeshLambertMaterial({
      fog: false, stencilWrite: true, stencilRef: 1, stencilZPass: T.ReplaceStencilOp
    });
    const fog = scene.fog;
    const haze = {value: fog?.color ?? new T.Color(0xc4e2ed)};
    const hazeNear = {value: fog?.near ?? 160};
    const hazeFar = {value: fog?.far ?? 256};
    const grid = this.grid, volume = this.volume, court = this.court, look = this.look, time = this.time;
    this.material.onBeforeCompile = p => {
      p.uniforms.showGrid = grid;
      p.uniforms.showVolume = volume;
      p.uniforms.court = court;
      p.uniforms.look = look;
      p.uniforms.time = time;
      p.uniforms.haze = haze;
      p.uniforms.hazeNear = hazeNear;
      p.uniforms.hazeFar = hazeFar;
      p.vertexShader = 'attribute float aFade; attribute float aGrid; varying vec3 wp; varying float face; varying float volume; varying float vFade; varying float vGrid; varying float vNear;\n' +
        p.vertexShader.replace('#include <begin_vertex>', `
    #include <begin_vertex>
    wp=(modelMatrix*instanceMatrix*vec4(position,1.)).xyz;
    face=normal.y;
    volume=instanceMatrix[0].x*instanceMatrix[1].y*instanceMatrix[2].z*1000.;
    vFade=aFade;
    vGrid=aGrid;
    vec2 dv=max(abs(cameraPosition.xz-modelMatrix[3].xz-vec2(aGrid*.5))-vec2(aGrid*.5),0.);
    vNear=length(dv);
   `);
      p.fragmentShader = (TERRAIN_PALETTE + MIST_NOISE +
        'varying vec3 wp;varying float face;varying float volume;varying float vFade;varying float vGrid;varying float vNear;uniform float showGrid;uniform float showVolume;uniform vec2 court;uniform vec2 look;uniform float time;uniform vec3 haze;uniform float hazeNear;uniform float hazeFar;\n' +
        p.fragmentShader.replace('#include <color_fragment>', `
    #include <color_fragment>
    // Smooth mist border at the loaded court edge: drifting world-space noise
    // breaks the border into soft wisps.
    vec2 rel=mod(wp.xz-court+${(SIZE / 2).toFixed(1)},${SIZE}.0)-${(SIZE / 2).toFixed(1)};
    float edge=max(abs(rel.x),abs(rel.y));
    float wisp=mist(wp.xz*1.15+vec2(.55,.34)*time)-.5;
    float fade=smoothstep(${FADE_START.toFixed(2)},${FADE_END.toFixed(2)},edge+wisp*1.2);
    // The front border clears as the player walks up to it, so the mist blows
    // away on approach.
    float axis=step(.5,dot(look,look));
    float frontMask=smoothstep(${FADE_START.toFixed(2)},${FADE_END.toFixed(2)},dot(rel,look))*axis;
    float approach=mix(1.,smoothstep(${APPROACH_NEAR.toFixed(2)},${APPROACH_FAR.toFixed(2)},${COURT_HALF.toFixed(2)}-dot(cameraPosition.xz-court,look)),axis);
    float mistAmt=fade*mix(1.,approach,frontMask);
    // A new chunk blooms in from its near edge and fades to its far edge.
    float order=.72*clamp((length(wp.xz-cameraPosition.xz)-vNear)/max(vGrid,.001)+wisp*.3,0.,1.);
    if(vFade<1.&&order>=vFade)discard;
    vec3 soil=mix(vec3(.18,.105,.069),vec3(.46,.31,.18),smoothstep(-4.,12.,wp.y));
    vec2 tile=floor(mod(wp.xz,${SIZE}.)*2.);
    float tint=.92+.16*fract(52.982*fract(dot(tile,vec2(.06711,.00584))));
    diffuseColor.rgb=face>.5?ground(wp.y)*tint:mix(soil,ground(wp.y),.24);
    if(showVolume>.5)diffuseColor.rgb=mix(vec3(.048,.37,.59),vec3(.97,.42,.09),log2(volume+1.)/17.);
    if(showGrid>.5&&face>.5){
      vec2 d=abs(fract(wp.xz/vGrid+.5)-.5)*vGrid;
      float g=1.-smoothstep(.012,.036,min(d.x,d.y));
      vec2 seam=abs(fract(wp.xz/${SIZE}.+.5)-.5)*${SIZE}.;
      diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.80,1.,.94),g*.84);
      if(min(seam.x,seam.y)<.075)diffuseColor.rgb=vec3(1.,.4,.02);
    }`)).replace('#include <opaque_fragment>', `
    #include <opaque_fragment>
    // Blend misted pixels to the smooth heightfield colour, then drop the
    // fully misted ones so the far heightfield patches show through.
    vec3 mistNormal=normalize(cross(dFdx(wp),dFdy(wp)));
    float mistLight=.55+.59*max(0.,dot(mistNormal,normalize(vec3(-7.,11.,3.))));
    vec3 mistCol=mix(ground(wp.y)*mistLight,haze,smoothstep(hazeNear,hazeFar,length(wp.xz-cameraPosition.xz)));
    gl_FragColor.rgb=mix(gl_FragColor.rgb,mistCol,mistAmt);
    if(mistAmt>=.995)discard;`);
    };
    /** Drawn batches keyed by chunkId (or legacy canonical tile hash). */
    this.batches = new Map();
  }

  /** Number of Mixels currently drawn across all batches. */
  get count() {
    let n = 0;
    for (const batch of this.batches.values()) n += batch.mesh.count;
    return n;
  }

  /** Drawn batch for a chunk id (or legacy tile hash), or null. */
  batch(id) { return this.batches.get(id) ?? null; }

  /**
   * Build one instanced batch from the Mixels of a built chunk (or legacy
   * tile) that the World actually stores. Returns the batch, or null when
   * nothing is stored or the chunk is already drawn.
   *
   * `fade` is the starting `aFade` value: 1 shows the chunk at once, 0 lets
   * the dithered replacement fade in through `step`.
   */
  install(chunk, {fade = 1} = {}) {
    if (!chunk || !Array.isArray(chunk.mixels))
      throw new TypeError('TerrainView.install expects a built terrain chunk');
    if (!Number.isFinite(fade)) throw new TypeError('TerrainView fade must be a number');
    const id = chunk.key ?? tileHash(chunk.i, chunk.k);
    const start = Math.max(0, Math.min(1, fade));
    const live = this.batches.get(id);
    if (live) {
      // A batch that is fading out comes back at once when its chunk returns.
      if (!live.removing) return null;
      live.removing = false;
      live.target = 1;
      live.rate = 1 / DITHER_IN;
      live.fade = Math.max(live.fade, start);
      const attr = live.geometry.attributes.aFade;
      attr.array.fill(live.fade);
      attr.needsUpdate = true;
      return live;
    }
    const mixels = chunk.mixels.filter(m => this.world.mixels.has(m));
    if (!mixels.length) return null;
    const geometry = new T.BoxGeometry();
    const attr = new T.InstancedBufferAttribute(new Float32Array(mixels.length).fill(start), 1);
    geometry.setAttribute('aFade', attr);
    const edge = (chunk.edge ?? ROOT) / PER_METER;
    geometry.setAttribute('aGrid', new T.InstancedBufferAttribute(new Float32Array(mixels.length).fill(edge), 1));
    const mesh = new T.InstancedMesh(geometry, this.material, mixels.length);
    const m = new T.Matrix4();
    const ox = chunk.x / PER_METER, oz = chunk.z / PER_METER;
    const local = new T.Vector3();
    for (let i = 0; i < mixels.length; i++) {
      // Instances are stored relative to the chunk origin; mesh.position poses
      // the whole chunk at its nearest periodic copy around the camera.
      mixelMatrix(mixels[i], m);
      local.setFromMatrixPosition(m);
      m.setPosition(local.x - ox, local.y, local.z - oz);
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    this.scene.add(mesh);
    const batch = {
      chunk, tile: chunk, mesh, geometry, fade: start, target: 1, rate: 1 / DITHER_IN, removing: false
    };
    if (start < 1) attr.needsUpdate = true;
    this.batches.set(id, batch);
    return batch;
  }

  /** Release one batch's scene objects and geometry. */
  disposeBatch(batch) {
    if (batch.surface) {
      batch.mesh.remove(batch.surface);
      batch.surface.geometry.dispose();
      batch.surface = null;
    }
    this.scene.remove(batch.mesh);
    batch.mesh.dispose();
    batch.geometry.dispose();
  }

  /**
   * Remove one drawn chunk batch by id. With `dither: true` the batch fades
   * out and is disposed by `step`; otherwise it is removed at once.
   */
  remove(id, {dither = false} = {}) {
    const batch = this.batches.get(id);
    if (!batch) return false;
    if (dither) {
      if (!batch.removing) {
        batch.removing = true;
        batch.target = 0;
        batch.rate = 1 / DITHER_OUT;
        if (batch.fade <= 0) {
          this.disposeBatch(batch);
          this.batches.delete(id);
        }
      }
      return true;
    }
    this.disposeBatch(batch);
    this.batches.delete(id);
    return true;
  }

  /**
   * Follow the adds and removes of one streamer update. With `dither: true`
   * new chunks fade in and replaced chunks fade out; otherwise the change is
   * applied at once.
   */
  apply(changes, {dither = false} = {}) {
    let changed = false;
    for (const change of changes) {
      if (change.type === 'add') {
        const chunk = change.chunk ?? change.tile;
        const start = dither ? 0 : 1;
        if (this.install(chunk, {fade: start})) changed = true;
      } else if (change.type === 'remove') {
        if (this.remove(change.id, {dither})) changed = true;
      }
    }
    return changed;
  }

  /**
   * Advance dither fades by `dt` seconds. Returns the number of batches still
   * fading. A removed batch is disposed when its fade reaches 0.
   */
  step(dt) {
    if (!Number.isFinite(dt) || dt < 0) throw new RangeError('TerrainView step dt must be non-negative');
    let active = 0;
    for (const [id, batch] of [...this.batches]) {
      if (batch.fade === batch.target) continue;
      const delta = batch.rate * dt;
      batch.fade = batch.target > batch.fade
        ? Math.min(batch.target, batch.fade + delta)
        : Math.max(batch.target, batch.fade - delta);
      if (batch.removing && batch.fade <= 0) {
        this.disposeBatch(batch);
        this.batches.delete(id);
        continue;
      }
      const array = batch.geometry.attributes.aFade.array;
      array.fill(batch.fade);
      batch.geometry.attributes.aFade.needsUpdate = true;
      active++;
    }
    return active;
  }

  /**
   * Place each chunk batch at its nearest periodic copy around the camera.
   * When `camera` is given, batches outside its view are hidden: chunks
   * behind the player stay loaded in the World and are not drawn until the
   * camera turns back to them. `shift` is the streamer's court shift in
   * chunks; the court centre (and its edge dither) moves with it.
   */
  pose(position, camera = null, shift = null) {
    // Court centre is the middle of the loaded court's centre chunk.
    const qx = Math.floor(position.x * PER_METER / CHUNK) + (shift?.dx ?? 0);
    const qz = Math.floor(position.z * PER_METER / CHUNK) + (shift?.dz ?? 0);
    this.court.value.set((qx + .5) * CHUNK / PER_METER, (qz + .5) * CHUNK / PER_METER);
    this.look.value.set(shift?.dx ?? 0, shift?.dz ?? 0);
    if (camera) {
      camera.updateMatrixWorld();
      projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projView);
    }
    for (const {chunk, mesh} of this.batches.values()) {
      const x = nearest(chunk.x / PER_METER, position.x);
      const z = nearest(chunk.z / PER_METER, position.z);
      mesh.position.set(x, 0, z);
      if (!camera) { mesh.visible = true; continue; }
      const edge = (chunk.edge ?? ROOT) / PER_METER;
      const low = Number.isFinite(chunk.low) ? chunk.low : 0;
      const high = Number.isFinite(chunk.high) ? chunk.high : low;
      box.min.set(x, Math.min(low, high) / PER_METER - .1, z);
      box.max.set(x + edge, Math.max(low, high) / PER_METER + .1, z + edge);
      mesh.visible = frustum.intersectsBox(box);
    }
  }

  /** Pose the batches and return the number of drawn Mixels. */
  render(position, camera = null) {
    this.pose(position, camera);
    return this.count;
  }

  /** Advance the mist shader clock to a time in milliseconds. */
  tick(now = performance.now()) { this.time.value = now / 1000; }

  /** Remove every batch and release the shared material. */
  dispose() {
    for (const id of [...this.batches.keys()]) this.remove(id);
    this.material.dispose();
  }
}
