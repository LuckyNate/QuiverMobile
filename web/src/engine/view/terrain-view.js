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
 * Full-resolution terrain chunks (100 PL = 10 m) are batched one InstancedMesh
 * per chunk (`chunk.key`, a chunkId), positioned at the nearest periodic copy
 * of the chunk for the current camera position. `install`, `remove` and
 * `apply` follow the TerrainStreamer changes; the legacy tile shape
 * `{i, k, x, z, mixels}` is still accepted for the old tile path and tests.
 *
 * Classes in this file:
 *
 *   TerrainShader   builds the material shader from the terrain constants
 *   ChunkBatch      one drawn chunk: mesh, fade state, step and dispose
 *   TerrainView     owns the material, the batches and the scene placement
 *
 * Circle mist and the far handover
 * --------------------------------
 * The load circle is a wide, smooth mist band around the player (constants in
 * `terrain-spec.js`): terrain draws solid inside the clear circle
 * (`CLEAR_RADIUS`, 5 m), blends its colour into the smooth heightfield colour
 * through drifting world-space value noise across the band, and reaches full
 * mist at the load circle (`LOAD_RADIUS`, 10 m). The blend uses a quintic
 * smootherstep over [MIST_INNER, MIST_OUTER] with the wisp noise shifting the
 * radius by up to +-`MIST_NOISE_REACH`; the invariants keep all mist inside
 * the load circle and outside the clear circle. In the outer part of the band
 * (from `MIST_DISSOLVE_START` to 1) the colour is already the heightfield
 * colour and a stable screen-space dither (interleaved gradient noise)
 * dissolves the remaining detailed pixels into the far heightfield patches
 * that OverlayView draws behind, so the handover has no hard line. Terrain
 * stays opaque (no alpha blending): the ground never goes see-through.
 *
 * Grass grain
 * -----------
 * Top faces get a hash tint per cell. The cell is `GRASS_TINT_PLANCKS`
 * Plancks wide (one Planck = 10 cm), so the pattern is proportional to the
 * Planck size: `GRASS_TINT_FREQUENCY = PER_METER / GRASS_TINT_PLANCKS` cells
 * per metre.
 *
 * Chunk bloom
 * -----------
 * `apply(changes, {dither: true})` adds new chunks at fade 0 and fades removed
 * chunks out to 0; `step(dt)` advances the fades (`DITHER_IN` seconds in,
 * `DITHER_OUT` seconds out) and disposes a removed batch at fade 0. A batch
 * that is still fading out comes back when its chunk returns. A new chunk
 * blooms in from its near edge to its far edge: the shader orders pixels by
 * distance from the near chunk edge (`vNear`, the distance to the chunk
 * square) plus a small wisp term, and dissolves them in through the same
 * stable screen-space dither over a wide band (`BLOOM_BAND`), so the chunk
 * never snaps on as a hard line.
 *
 * `pose(position, camera)` hides batches outside the camera view: chunks
 * behind the player stay loaded in the World but are not drawn, and they show
 * at once when the camera turns back to them. `apply(changes)` without
 * `dither` installs and removes immediately. Visibility stays a display
 * choice: no world record is ever edited or removed for display reasons.
 *
 * The shared display-mode uniforms (`overlay.grid`, `overlay.volume`) come
 * from OverlayView; grid lines mark the 10 m chunk boundaries (`chunk.edge`
 * Plancks) and the orange mark shows the periodic world seam.
 */
import * as T from 'three';
import {PERIOD, PER_METER, ROOT, wrap, tileHash} from '../core/planck.js';
import {
  MIST_INNER, MIST_OUTER, MIST_WISP_AMPLITUDE, MIST_DISSOLVE_START, GRASS_TINT_FREQUENCY
} from '../core/terrain-spec.js';

/** World period in metres: wraps the periodic tint cells. */
const SIZE = PERIOD / PER_METER;

/** Seconds a new chunk takes to bloom in. */
export const DITHER_IN = 0.5;
/** Seconds a removed chunk takes to fade out. */
export const DITHER_OUT = 0.4;
/** Width of the bloom dither band as a fraction of the chunk order (0..1). */
export const BLOOM_BAND = 0.45;
/** Extra order noise from the drifting wisp so the bloom edge stays soft. */
export const BLOOM_NOISE = 0.35;
/** Spatial frequency of the drifting mist noise field (cycles per metre). */
export const MIST_NOISE_SCALE = 0.42;
/** Drift speed of the mist noise field in metres per second (x, z). */
export const MIST_DRIFT_X = 0.22;
export const MIST_DRIFT_Y = 0.13;
/** Grid line half-widths in metres (inner opaque, outer soft edge). */
export const GRID_LINE_INNER = 0.012;
export const GRID_LINE_OUTER = 0.036;
/** Width of the orange periodic seam mark in metres. */
export const SEAM_WIDTH = 0.075;

/** Smooth value-noise mist field, quintic smootherstep and screen-space dither. */
const MIST_NOISE = `float hash21(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float vnoise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash21(i),hash21(i+vec2(1.,0.)),f.x),mix(hash21(i+vec2(0.,1.)),hash21(i+vec2(1.,1.)),f.x),f.y);}
float mist(vec2 p){return(vnoise(p)+.5*vnoise(p*2.03+vec2(5.2,1.3)))/1.5;}
float ign(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}
float smoother(float a,float b,float x){float t=clamp((x-a)/(b-a),0.,1.);return t*t*t*(t*(t*6.-15.)+10.);}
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

/** GLSL attribute/varying declarations for the terrain vertex shader. */
const VERTEX_ATTRIBUTES = 'attribute float aFade; attribute float aGrid; varying vec3 wp; varying float face; varying float volume; varying float vFade; varying float vGrid; varying float vNear;\n';

/** Chunk-local instancing, world position and distance to the chunk square. */
const VERTEX_BEGIN = `
    #include <begin_vertex>
    wp=(modelMatrix*instanceMatrix*vec4(position,1.)).xyz;
    face=normal.y;
    volume=instanceMatrix[0].x*instanceMatrix[1].y*instanceMatrix[2].z*1000.;
    vFade=aFade;
    vGrid=aGrid;
    vec2 dv=max(abs(cameraPosition.xz-modelMatrix[3].xz-vec2(aGrid*.5))-vec2(aGrid*.5),0.);
    vNear=length(dv);
   `;

/** GLSL varyings and uniforms shared by the terrain fragment shader. */
const FRAGMENT_HEADER = 'varying vec3 wp;varying float face;varying float volume;varying float vFade;varying float vGrid;varying float vNear;uniform float showGrid;uniform float showVolume;uniform float time;uniform vec3 haze;uniform float hazeNear;uniform float hazeFar;\n';

/**
 * TerrainShader — builds the patched MeshLambertMaterial shader.
 *
 * All distances and widths are injected from the terrain constants so the
 * shader and the streamer always agree:
 *   mist band    smoother(MIST_INNER, MIST_OUTER, radius + wisp * MIST_WISP_AMPLITUDE)
 *   far handover dissolve smoothstep(MIST_DISSOLVE_START, 1, mistAmt) > ign(...)
 *   grass grain  floor(mod(wp.xz, SIZE) * GRASS_TINT_FREQUENCY) hash cells
 *   chunk bloom  order across the chunk + screen-space dither over BLOOM_BAND
 */
class TerrainShader {
  /**
   * @param {object} options
   * @param {{value: number}} options.grid shared grid-mode uniform
   * @param {{value: number}} options.volume shared volume-mode uniform
   * @param {{value: number}} options.time mist clock uniform (seconds)
   * @param {object|null} options.fog scene fog (colour and near/far distances)
   */
  constructor({grid, volume, time, fog}) {
    this.grid = grid;
    this.volume = volume;
    this.time = time;
    this.haze = {value: fog?.color ?? new T.Color(0xc4e2ed)};
    this.hazeNear = {value: fog?.near ?? 160};
    this.hazeFar = {value: fog?.far ?? 256};

    const driftX = MIST_DRIFT_X.toFixed(2), driftY = MIST_DRIFT_Y.toFixed(2);
    const wispAmp = MIST_WISP_AMPLITUDE.toFixed(2);
    const band = BLOOM_BAND.toFixed(2);
    const tintFrequency = GRASS_TINT_FREQUENCY.toFixed(2);

    this.colorBlock = `
    #include <color_fragment>
    // Wide circular mist band around the player: solid inside the clear circle
    // and thickened by soft drifting wisps across the band to the load circle.
    float radius=length(wp.xz-cameraPosition.xz);
    float wisp=mist(wp.xz*${MIST_NOISE_SCALE.toFixed(2)}+vec2(${driftX},${driftY})*time)-.5;
    float mistAmt=smoother(${MIST_INNER.toFixed(2)},${MIST_OUTER.toFixed(2)},radius+wisp*${wispAmp});
    // A new chunk blooms in from its near edge to its far edge; a stable
    // screen-space dither dissolves pixels over a wide band so it never snaps.
    float order=clamp((radius-vNear)/max(vGrid,.001)+wisp*${BLOOM_NOISE.toFixed(2)},0.,1.);
    float bloom=vFade>=1.?1.:(vFade<=0.?0.:clamp((vFade-order*${(1 - BLOOM_BAND).toFixed(2)})/${band},0.,1.));
    if(bloom<=ign(gl_FragCoord.xy+vec2(37.,17.)))discard;
    vec3 soil=mix(vec3(.18,.105,.069),vec3(.46,.31,.18),smoothstep(-4.,12.,wp.y));
    // Grass grain: one hash tint cell per Planck (GRASS_TINT_PLANCKS), evenly
    // spaced over the periodic world, so the pattern scales with the Planck.
    vec2 tile=floor(mod(wp.xz,${SIZE}.)*${tintFrequency});
    float tint=.92+.16*fract(52.982*fract(dot(tile,vec2(.06711,.00584))));
    diffuseColor.rgb=face>.5?ground(wp.y)*tint:mix(soil,ground(wp.y),.24);
    if(showVolume>.5)diffuseColor.rgb=mix(vec3(.048,.37,.59),vec3(.97,.42,.09),log2(volume+1.)/17.);
    if(showGrid>.5&&face>.5){
      vec2 d=abs(fract(wp.xz/vGrid+.5)-.5)*vGrid;
      float g=1.-smoothstep(${GRID_LINE_INNER.toFixed(3)},${GRID_LINE_OUTER.toFixed(3)},min(d.x,d.y));
      vec2 seam=abs(fract(wp.xz/${SIZE}.+.5)-.5)*${SIZE}.;
      diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.80,1.,.94),g*.84);
      if(min(seam.x,seam.y)<${SEAM_WIDTH.toFixed(3)})diffuseColor.rgb=vec3(1.,.4,.02);
    }`;

    this.opaqueBlock = `
    #include <opaque_fragment>
    // Blend misted pixels to the smooth heightfield colour. In the outer part
    // of the band the colour is already mistCol; a stable screen-space dither
    // then dissolves the remaining detailed pixels into the far patches, so
    // the handover is wide and smooth with no hard line.
    vec3 mistNormal=normalize(cross(dFdx(wp),dFdy(wp)));
    float mistLight=.55+.59*max(0.,dot(mistNormal,normalize(vec3(-7.,11.,3.))));
    vec3 mistCol=mix(ground(wp.y)*mistLight,haze,smoothstep(hazeNear,hazeFar,length(wp.xz-cameraPosition.xz)));
    gl_FragColor.rgb=mix(gl_FragColor.rgb,mistCol,mistAmt);
    float dissolve=smoothstep(${MIST_DISSOLVE_START.toFixed(2)},1.,mistAmt);
    if(dissolve>0.)gl_FragColor.rgb=mistCol;
    if(dissolve>ign(gl_FragCoord.xy+vec2(19.,7.)))discard;`;
  }

  /** onBeforeCompile hook: attach uniforms and patch the Lambert shader. */
  patch(shader) {
    shader.uniforms.showGrid = this.grid;
    shader.uniforms.showVolume = this.volume;
    shader.uniforms.time = this.time;
    shader.uniforms.haze = this.haze;
    shader.uniforms.hazeNear = this.hazeNear;
    shader.uniforms.hazeFar = this.hazeFar;
    shader.vertexShader = VERTEX_ATTRIBUTES +
      shader.vertexShader.replace('#include <begin_vertex>', VERTEX_BEGIN);
    shader.fragmentShader = (TERRAIN_PALETTE + MIST_NOISE + FRAGMENT_HEADER +
      shader.fragmentShader.replace('#include <color_fragment>', this.colorBlock))
      .replace('#include <opaque_fragment>', this.opaqueBlock);
  }
}

/**
 * ChunkBatch — one drawn chunk's mesh and its dither fade state.
 *
 * aFade runs 0..1: 0 shows nothing of the chunk, 1 shows all of it. A new
 * chunk fades in (`target = 1`, DITHER_IN seconds) and a removed chunk fades
 * out (`target = 0`, DITHER_OUT seconds). The shader turns aFade into the
 * soft bloom dissolve across the chunk; the batch only advances the number.
 */
class ChunkBatch {
  /**
   * @param {object} options
   * @param {object} options.chunk chunk record or legacy tile
   * @param {T.InstancedMesh} options.mesh drawn instanced mesh
   * @param {T.BufferGeometry} options.geometry mesh geometry (owns aFade)
   * @param {number} options.fade starting aFade value (0..1)
   */
  constructor({chunk, mesh, geometry, fade}) {
    this.chunk = chunk;
    this.tile = chunk;
    this.mesh = mesh;
    this.geometry = geometry;
    this.fade = fade;
    this.target = 1;
    this.rate = 1 / DITHER_IN;
    this.removing = false;
    /** Water surface attached by WaterView, or null. */
    this.surface = null;
  }

  /** Write the current fade to every instance's aFade attribute. */
  writeFade() {
    const attr = this.geometry.attributes.aFade;
    attr.array.fill(this.fade);
    attr.needsUpdate = true;
  }

  /** Bring a fading-out batch back at once when its chunk returns. */
  revive(fade) {
    this.removing = false;
    this.target = 1;
    this.rate = 1 / DITHER_IN;
    this.fade = Math.max(this.fade, fade);
    this.writeFade();
  }

  /** Start fading out; returns false when it was already fading out. */
  fadeOut() {
    if (this.removing) return false;
    this.removing = true;
    this.target = 0;
    this.rate = 1 / DITHER_OUT;
    return true;
  }

  /**
   * Advance the fade by dt seconds.
   * @returns {'idle'|'active'|'done'} done means a removed batch reached 0
   */
  step(dt) {
    if (this.fade === this.target) return 'idle';
    const delta = this.rate * dt;
    this.fade = this.target > this.fade
      ? Math.min(this.target, this.fade + delta)
      : Math.max(this.target, this.fade - delta);
    if (this.removing && this.fade <= 0) return 'done';
    this.writeFade();
    return 'active';
  }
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
    /** Mist shader clock in seconds. */
    this.time = {value: 0};
    // The terrain stays opaque: misted pixels blend to the far heightfield
    // colour and dissolve out, so the far patches behind show through.
    this.shader = new TerrainShader({
      grid: this.grid, volume: this.volume, time: this.time, fog: scene.fog
    });
    this.material = new T.MeshLambertMaterial({
      fog: false, stencilWrite: true, stencilRef: 1, stencilZPass: T.ReplaceStencilOp
    });
    this.material.onBeforeCompile = shader => this.shader.patch(shader);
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

  /** Build the instanced mesh of one chunk from its stored Mixels. */
  buildBatch(chunk, mixels, start) {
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
    return {mesh, geometry, attr};
  }

  /**
   * Build one instanced batch from the Mixels of a built chunk (or legacy
   * tile) that the World actually stores. Returns the batch, or null when
   * nothing is stored or the chunk is already drawn.
   *
   * `fade` is the starting `aFade` value: 1 shows the chunk at once, 0 lets
   * the bloom dissolve fade it in through `step`.
   */
  install(chunk, {fade = 1} = {}) {
    if (!chunk || !Array.isArray(chunk.mixels))
      throw new TypeError('TerrainView.install expects a built terrain chunk');
    if (!Number.isFinite(fade)) throw new TypeError('TerrainView fade must be a number');
    const id = chunk.key ?? tileHash(chunk.i, chunk.k);
    const start = Math.max(0, Math.min(1, fade));
    const live = this.batches.get(id);
    if (live) {
      // A batch that is still fading out comes back when its chunk returns.
      if (!live.removing) return null;
      live.revive(start);
      return live;
    }
    const mixels = chunk.mixels.filter(m => this.world.mixels.has(m));
    if (!mixels.length) return null;
    const {mesh, geometry, attr} = this.buildBatch(chunk, mixels, start);
    if (start < 1) attr.needsUpdate = true;
    const batch = new ChunkBatch({chunk, mesh, geometry, fade: start});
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
      if (batch.fadeOut() && batch.fade <= 0) {
        this.disposeBatch(batch);
        this.batches.delete(id);
      }
      return true;
    }
    this.disposeBatch(batch);
    this.batches.delete(id);
    return true;
  }

  /**
   * Follow the adds and removes of one streamer update. With `dither: true`
   * new chunks bloom in and replaced chunks fade out; otherwise the change is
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
      const state = batch.step(dt);
      if (state === 'done') {
        this.disposeBatch(batch);
        this.batches.delete(id);
      } else if (state === 'active') {
        active++;
      }
    }
    return active;
  }

  /**
   * Place each chunk batch at its nearest periodic copy around the camera.
   * When `camera` is given, batches outside its view are hidden: chunks
   * behind the player stay loaded in the World and are not drawn until the
   * camera turns back to them.
   */
  pose(position, camera = null) {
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
