/**
 * WaterView — draws wet Plancks as filled water cubes with a clean outside.
 *
 * The drawn body is the outside of the wet Planck volume: only faces that
 * touch air are built, faces between wet Plancks or against solid terrain are
 * never made, and flat top runs merge along X. There is no inner face, no
 * surface mesh stored in the world and no tiled wave texture. The water
 * material matches the working view.
 *
 * The view reads the water volume interface:
 *
 *   occupied(x, y, z)   true when the world Planck holds water
 *   amount(x, y, z)     wetness amount for the inspector
 *   floor(x, z)         terrain height in Plancks outside the tile
 *   changes             Map of canonical address -> amount deviations
 *   dirty               Set of core tile hashes whose wet set changed
 *
 * `changes` keys use the canonical water address
 * `wrap(x, PERIOD) + PERIOD * (wrap(z, PERIOD) + PERIOD * (y + LIMIT))`,
 * the same address the working Water bridge uses. The passive `WaterVolume`
 * adapter supplies this interface from the shared World on the live path.
 *
 * Surfaces attach to the TerrainView batch mesh of the same tile, so they
 * share the nearest periodic tile placement. Calling `refresh` rebuilds the
 * loaded tiles listed in the dirty set; the caller clears the dirty set after
 * WaterView and OverlayView have both read it.
 */
import * as T from 'three';
import {PERIOD, LIMIT, PER_METER, WIDTH, ROOT, CHUNK, wrap, tileHash} from '../core/planck.js';
import {HAZE, RANGE} from './scene-rig.js';

/** Decode a canonical water address back to a world Planck (x, y, z). */
function decodeAddress(key) {
  const x = key % PERIOD;
  const yz = Math.floor(key / PERIOD);
  const z = yz % PERIOD;
  const y = Math.floor(yz / PERIOD) - LIMIT;
  return {x, y, z};
}

export class WaterView {
  /**
   * @param {object} options
   * @param {TerrainView} options.terrain TerrainView that owns the tile batches
   * @param {object} options.water water volume interface (see file header)
   * @param {number} [options.haze=HAZE] haze start distance in metres
   * @param {number} [options.range=RANGE] full fog distance in metres
   */
  constructor({terrain, water, haze = HAZE, range = RANGE} = {}) {
    if (!terrain || typeof terrain.batch !== 'function' || !terrain.scene)
      throw new TypeError('WaterView needs a TerrainView');
    this.terrain = terrain;
    this.water = water;
    this.time = {value: 0};
    const fogColor = terrain.scene.fog?.color ?? new T.Color(0xc4e2ed);
    // Detailed water marks its samples in the stencil buffer so the far
    // water caps and far terrain patches skip covered pixels.
    this.material = new T.ShaderMaterial({
      side: T.DoubleSide,
      stencilWrite: true, stencilRef: 1, stencilFunc: T.AlwaysStencilFunc,
      stencilFail: T.KeepStencilOp, stencilZFail: T.KeepStencilOp, stencilZPass: T.ReplaceStencilOp,
      uniforms: {
        time: this.time,
        sun: {value: new T.Vector3(-7, 11, 3).normalize()},
        deep: {value: new T.Color(0x0a4a63)},
        shallow: {value: new T.Color(0x2a9cbc)},
        sky: {value: new T.Color(0xa8d8ec)},
        fogColor: {value: fogColor},
        haze: {value: haze},
        range: {value: range}
      },
      vertexShader: `varying vec3 vWorld;varying vec3 vNormal;
    void main(){
     vec4 w=modelMatrix*vec4(position,1.);
     vWorld=w.xyz;
     vNormal=normalize(mat3(modelMatrix)*normal);
     gl_Position=projectionMatrix*viewMatrix*w;
    }`,
      fragmentShader: `uniform float time,haze,range;
    uniform vec3 sun,deep,shallow,sky,fogColor;
    varying vec3 vWorld;varying vec3 vNormal;
    float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
    float noise(vec2 p){
     vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
     return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);
    }
    void main(){
     vec3 n=normalize(vNormal);
     vec3 v=normalize(cameraPosition-vWorld);
     // Slow swells cross the world in their own directions and bend with
     // noise, so the light moves without ever forming a tile pattern.
     if(n.y>.5){
      vec2 p=vWorld.xz;
      vec2 d1=normalize(vec2(.86,.51)),d2=normalize(vec2(-.42,.91)),d3=normalize(vec2(.71,-.70));
      float bend=.55+.9*noise(p*.19+vec2(time*.045,-time*.03));
      vec2 slope=d1*cos(dot(p,d1)*1.35+time*.95)*.085
                +d2*cos(dot(p,d2)*2.3-time*1.35)*.06
                +d3*cos(dot(p,d3)*4.4+time*2.1)*.035;
      n=normalize(vec3(-slope.x*bend,1.,-slope.y*bend));
     }
     float diff=max(dot(n,sun),0.);
     float fres=pow(1.-max(dot(n,v),0.),3.);
     vec3 h=normalize(sun+v);
     float glint=pow(max(dot(n,h),0.),160.)*2.4;
     vec3 col=mix(deep,shallow,.2+.32*diff);
     col=mix(col,sky,fres*.5);
     col+=vec3(1.,.93,.8)*glint;
     float dist=length(vWorld-cameraPosition);
     col=mix(col,fogColor,smoothstep(haze,range,dist));
     gl_FragColor=vec4(col,1.);
     #include <colorspace_fragment>
    }`
    });
  }

  /**
   * Build the outer water geometry of one terrain tile from its heights and
   * the water volume deviations. Returns null when the tile holds no water.
   */
  buildGeometry(tile) {
    if (this.water && typeof this.water.surface === 'function' &&
        (this.water.changes?.size ?? 0) === 0)
      return this.buildColumnGeometry(tile);
    const W = WIDTH, C = ROOT, water = this.water, heights = tile.heights;
    const gx0 = tile.x, gz0 = tile.z;
    let yLo = 0, yHi = 0;
    for (let p = 0; p < W * C; p++) if (heights[p] < yLo) yLo = heights[p];
    const devs = [];
    if (water?.changes) for (const [key, amount] of water.changes) {
      const d = decodeAddress(key);
      if (d.x < gx0 || d.x >= gx0 + W || d.z < gz0 || d.z >= gz0 + C) continue;
      devs.push({x: d.x, y: d.y, z: d.z, amount});
      if (d.y < yLo) yLo = d.y;
      if (d.y + 1 > yHi) yHi = d.y + 1;
    }
    const H = yHi - yLo;
    if (H <= 0) return null;
    const stride = W * C, wet = new Uint8Array(stride * H);
    for (let lz = 0; lz < C; lz++) for (let lx = 0; lx < W; lx++) {
      const bed = heights[lx + W * lz], start = Math.max(bed, yLo), end = Math.min(0, yHi), i0 = lx + W * lz;
      for (let y = start; y < end; y++) wet[i0 + stride * (y - yLo)] = 1;
    }
    for (const d of devs) {
      const lx = d.x - gx0, lz = d.z - gz0, y = d.y;
      if (lx < 0 || lx >= W || lz < 0 || lz >= C || y < yLo || y >= yHi) continue;
      wet[lx + W * lz + stride * (y - yLo)] = d.amount > 1e-7 ? 1 : 0;
    }
    const filled = (lx, y, lz) => {
      if (y < yLo || y >= yHi) return false;
      if (lx >= 0 && lx < W && lz >= 0 && lz < C) return wet[lx + W * lz + stride * (y - yLo)] === 1;
      return water?.occupied(gx0 + lx, y, gz0 + lz) === true;
    };
    const solid = (lx, y, lz) => lx >= 0 && lx < W && lz >= 0 && lz < C
      ? y < heights[lx + W * lz]
      : y < (water?.floor(gx0 + lx, gz0 + lz) ?? 0);
    const pos = [], nor = [], tri = [], S = 1 / PER_METER;
    const quad = (a, b, c, d, nx, ny, nz) => {
      const base = pos.length / 3;
      pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
      for (let i = 0; i < 4; i++) nor.push(nx, ny, nz);
      tri.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };
    const addFace = (lx, y, lz, nx, ny, nz, points) =>
      quad(...points.map(p => [(lx + p[0]) * S, (y + p[1]) * S, (lz + p[2]) * S]), nx, ny, nz);
    // Side and bottom faces of a unit Planck, wound outward.
    const faces = [
      [1, 0, 0, [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]]],
      [-1, 0, 0, [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]]],
      [0, 0, 1, [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]],
      [0, 0, -1, [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]]],
      [0, -1, 0, [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]]
    ];
    for (let ky = 0; ky < H; ky++) {
      const y = yLo + ky, base = ky * stride;
      // Merge flat top runs along X so calm water costs only a few quads.
      for (let lz = 0; lz < C; lz++) {
        let lx = 0;
        while (lx < W) {
          if (!wet[lx + W * lz + base] || filled(lx, y + 1, lz)) { lx++; continue; }
          const start = lx;
          while (lx < W && wet[lx + W * lz + base] && !filled(lx, y + 1, lz)) lx++;
          const run = lx - start;
          addFace(start, y, lz, 0, 1, 0, [[0, 1, 1], [run, 1, 1], [run, 1, 0], [0, 1, 0]]);
        }
      }
      for (let lz = 0; lz < C; lz++) for (let lx = 0; lx < W; lx++) {
        if (!wet[lx + W * lz + base]) continue;
        for (const [dx, dy, dz, points] of faces) {
          const nx = lx + dx, ny = y + dy, nz = lz + dz;
          if (filled(nx, ny, nz) || solid(nx, ny, nz)) continue;
          addFace(lx, y, lz, dx, dy, dz, points);
        }
      }
    }
    if (!tri.length) return null;
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geometry.setAttribute('normal', new T.Float32BufferAttribute(nor, 3));
    geometry.setIndex(tri);
    geometry.computeBoundingSphere();
    return geometry;
  }

  /**
   * Fast outside geometry for the passive 1-Planck column volume. Every wet
   * column is one interval [floor, surface); only top faces and exposed side
   * faces are emitted, with no per-layer 3D volume scan.
   */
  buildColumnGeometry(tile) {
    const W = WIDTH, C = ROOT, water = this.water, gx0 = tile.x, gz0 = tile.z, S = 1 / PER_METER;
    const floors = new Int32Array(W * C);
    const tops = new Int32Array(W * C);
    let wetColumns = 0;
    const columnAt = typeof water.column === 'function'
      ? (x, z) => water.column(x, z)
      : (x, z) => ({floor: water.floor(x, z), surface: water.surface(x, z)});
    const heights = tile.heights;
    if (heights && heights.length === W * C) {
      // A loaded terrain tile caches its column floors; ask the water volume
      // only for the integer surface above each floor, so tile rebuilds during
      // column waves do not query the World floor per column.
      const surfaceAt = typeof water.surface === 'function'
        ? (x, z, floor) => water.surface(x, z, floor)
        : (x, z) => columnAt(x, z).surface;
      for (let lz = 0; lz < C; lz++) for (let lx = 0; lx < W; lx++) {
        const col = lx + W * lz, floor = heights[col];
        floors[col] = floor;
        const surface = floor === -LIMIT ? -LIMIT : surfaceAt(gx0 + lx, gz0 + lz, floor);
        tops[col] = surface;
        if (floor !== -LIMIT && surface > floor) wetColumns++;
      }
    } else {
      for (let lz = 0; lz < C; lz++) for (let lx = 0; lx < W; lx++) {
        const col = lx + W * lz;
        const {floor, surface} = columnAt(gx0 + lx, gz0 + lz);
        floors[col] = floor;
        tops[col] = surface;
        if (floor !== -LIMIT && surface > floor) wetColumns++;
      }
    }
    if (!wetColumns) return null;
    const pos = [], nor = [], tri = [];
    const quad = (a, b, c, d, nx, ny, nz) => {
      const base = pos.length / 3;
      pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
      for (let i = 0; i < 4; i++) nor.push(nx, ny, nz);
      tri.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };
    // Top plane of each column at its exclusive surface height, merged along X.
    for (let lz = 0; lz < C; lz++) {
      let lx = 0;
      while (lx < W) {
        let col = lx + W * lz;
        const hi = tops[col];
        if (floors[col] === -LIMIT || hi <= floors[col]) { lx++; continue; }
        const start = lx;
        while (lx < W) {
          col = lx + W * lz;
          if (floors[col] === -LIMIT || tops[col] !== hi || tops[col] <= floors[col]) break;
          lx++;
        }
        quad(
          [start * S, hi * S, (lz + 1) * S], [lx * S, hi * S, (lz + 1) * S],
          [lx * S, hi * S, lz * S], [start * S, hi * S, lz * S], 0, 1, 0
        );
      }
    }
    // Side faces: only where the neighbouring column is not solid and not wet.
    const sides = [
      [1, 0, 1, 0, [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]]],
      [-1, 0, -1, 0, [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]]],
      [0, 1, 0, 1, [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]],
      [0, -1, 0, -1, [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]]]
    ];
    for (let lz = 0; lz < C; lz++) for (let lx = 0; lx < W; lx++) {
      const col = lx + W * lz;
      const lo = floors[col], hi = tops[col];
      if (lo === -LIMIT || hi <= lo) continue;
      for (const [dx, dz, nx, nz, points] of sides) {
        const qx = lx + dx, qz = lz + dz;
        let floorB, topB;
        if (qx >= 0 && qx < W && qz >= 0 && qz < C) {
          const nb = qx + W * qz;
          floorB = floors[nb]; topB = tops[nb];
        } else {
          const c = columnAt(gx0 + qx, gz0 + qz);
          floorB = c.floor; topB = c.surface;
        }
        // Empty columns are unloaded territory (no terrain, no stored water);
        // the far overlay fills distant sea, so do not build a wall at the
        // streaming edge of an ocean tile.
        if (floorB === -LIMIT) continue;
        let a, b;
        if (topB > floorB) { a = Math.max(lo, topB); b = hi; }
        else { a = Math.max(lo, floorB); b = hi; }
        if (b <= a) continue;
        const span = b - a;
        const p = points.map(([px, py, pz]) => [(lx + px) * S, (a + py * span) * S, (lz + pz) * S]);
        quad(p[0], p[1], p[2], p[3], nx, 0, nz);
      }
    }
    if (!tri.length) return null;
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geometry.setAttribute('normal', new T.Float32BufferAttribute(nor, 3));
    geometry.setIndex(tri);
    geometry.computeBoundingSphere();
    return geometry;
  }

  /**
   * Outer water geometry of one full-resolution 10 m chunk. Water columns are
   * the chunk's 100 x 100 10 cm columns, each a wet run [floor, surface),
   * matching the water Mixels WetChunkPublisher stores in the shared World.
   * Only top faces and exposed side faces are emitted, in chunk-local metres.
   */
  buildChunkGeometry(record) {
    const C = CHUNK, N = C * C, water = this.water, S = 1 / PER_METER;
    const gx0 = record.x, gz0 = record.z;
    const seaLevel = water.settings?.seaLevel;
    if (Number.isInteger(seaLevel) && record.low !== undefined && record.low >= seaLevel) return null;
    const floors = record.floors;
    if (!floors || floors.length !== N) return null;
    const lows = new Int32Array(N), tops = new Int32Array(N);
    let wetColumns = 0;
    const rangeAt = (wx, wz, floor) => {
      if (floor === -LIMIT || floor >= seaLevel) return null;
      const top = water.surface(wx, wz, floor);
      return top > floor ? {lo: floor, hi: top} : null;
    };
    for (let lz = 0; lz < C; lz++) for (let lx = 0; lx < C; lx++) {
      const col = lx + C * lz, floor = floors[col];
      lows[col] = -LIMIT; tops[col] = -LIMIT;
      const r = rangeAt(gx0 + lx, gz0 + lz, floor);
      if (!r) continue;
      lows[col] = r.lo; tops[col] = r.hi; wetColumns++;
    }
    if (!wetColumns) return null;
    const pos = [], nor = [], tri = [];
    const quad = (a, b, c, d, nx, ny, nz) => {
      const base = pos.length / 3;
      pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
      for (let i = 0; i < 4; i++) nor.push(nx, ny, nz);
      tri.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };
    // Top plane of each wet column at its exclusive surface height, merged along X.
    for (let lz = 0; lz < C; lz++) {
      let lx = 0;
      while (lx < C) {
        let col = lx + C * lz;
        const hi = tops[col];
        if (hi <= lows[col]) { lx++; continue; }
        const start = lx;
        while (lx < C) {
          col = lx + C * lz;
          if (tops[col] !== hi || hi <= lows[col]) break;
          lx++;
        }
        quad(
          [start * S, hi * S, (lz + 1) * S], [lx * S, hi * S, (lz + 1) * S],
          [lx * S, hi * S, lz * S], [start * S, hi * S, lz * S], 0, 1, 0
        );
      }
    }
    // Side faces: only where the neighbouring column is not solid and not wet.
    const sides = [
      [1, 0, 1, 0, [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]]],
      [-1, 0, -1, 0, [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]]],
      [0, 1, 0, 1, [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]],
      [0, -1, 0, -1, [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]]]
    ];
    for (let lz = 0; lz < C; lz++) for (let lx = 0; lx < C; lx++) {
      const col = lx + C * lz;
      const lo = lows[col], hi = tops[col];
      if (hi <= lo) continue;
      for (const [dx, dz, nx, nz, points] of sides) {
        const qx = lx + dx, qz = lz + dz;
        let floorB, wetHi;
        if (qx >= 0 && qx < C && qz >= 0 && qz < C) {
          const nb = qx + C * qz;
          floorB = floors[nb];
          wetHi = tops[nb] > lows[nb] ? tops[nb] : floorB;
        } else {
          const wx = wrap(gx0 + qx, PERIOD), wz = wrap(gz0 + qz, PERIOD);
          floorB = water.floor(wx, wz);
          if (floorB === -LIMIT) continue;
          const r = rangeAt(wx, wz, floorB);
          wetHi = r ? r.hi : floorB;
        }
        // Empty columns are unloaded territory (no terrain, no stored water);
        // the far overlay fills distant sea, so do not build a wall at the
        // streaming edge of an ocean chunk.
        if (floorB === -LIMIT) continue;
        const a = Math.max(lo, wetHi), b = hi;
        if (b <= a) continue;
        const span = b - a;
        const p = points.map(([px, py, pz]) => [(lx + px) * S, (a + py * span) * S, (lz + pz) * S]);
        quad(p[0], p[1], p[2], p[3], nx, 0, nz);
      }
    }
    if (!tri.length) return null;
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geometry.setAttribute('normal', new T.Float32BufferAttribute(nor, 3));
    geometry.setIndex(tri);
    geometry.computeBoundingSphere();
    return geometry;
  }

  /** Rebuild the water surface of one terrain chunk (or legacy tile) on its batch mesh. */
  update(record) {
    const id = record.key ?? tileHash(record.i, record.k);
    const batch = this.terrain.batch(id);
    if (!batch) return null;
    if (batch.surface) {
      batch.mesh.remove(batch.surface);
      batch.surface.geometry.dispose();
      batch.surface = null;
    }
    let geometry;
    if (record.edge !== undefined) {
      const waterRecord = record.floors ? record : this.water?.world?.waterChunks?.get(id);
      geometry = waterRecord ? this.buildChunkGeometry(waterRecord) : null;
    } else {
      geometry = this.buildGeometry(record);
    }
    if (!geometry) return null;
    const surface = new T.Mesh(geometry, this.material);
    surface.renderOrder = 2;
    batch.surface = surface;
    batch.mesh.add(surface);
    return surface;
  }

  /** Remove the water surface attached to one tile batch. */
  remove(id) {
    const batch = this.terrain.batch(id);
    if (!batch?.surface) return false;
    batch.mesh.remove(batch.surface);
    batch.surface.geometry.dispose();
    batch.surface = null;
    return true;
  }

  /** Rebuild every loaded tile listed in the dirty set. */
  refresh(dirty = this.water?.dirty) {
    if (!dirty) return 0;
    let updated = 0;
    for (const id of dirty) {
      const batch = this.terrain.batch(id);
      if (!batch) continue;
      this.update(batch.chunk ?? batch.tile);
      updated++;
    }
    return updated;
  }

  /** Advance the water shader clock to a time in milliseconds. */
  tick(now = performance.now()) { this.time.value = now / 1000; }
}
