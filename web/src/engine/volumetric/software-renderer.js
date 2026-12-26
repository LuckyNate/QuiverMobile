/**
 * SoftwareRenderer — hierarchical volumetric ray renderer.
 *
 * Two entry shapes share one shading model:
 *
 *   roots[]   legacy prototype traversal over a list of published cached
 *             roots (hierarchical empty skipping, direct full hits, mixed
 *             coverage proxies selected by projected pixel size, prototype
 *             ambient/diffuse lighting and flat sky).
 *   root      fast scene traversal over one assembled hierarchy (SceneTreeBuilder).
 *             With `presentation` it draws the reference look: day/night sky,
 *             sun and moon discs, hill light, world-space grain, rock and
 *             stone blotches, aerial haze, depth-tinted water, underwater
 *             tint and particle weather. Without `presentation` it uses the
 *             prototype lighting.
 *
 * The renderer consumes cached nodes only; it never changes occupancy,
 * builds world data or evaluates terrain rules. Full uniform nodes are
 * direct hits; mixed nodes descend while their cells could exceed the
 * configured pixel footprint and otherwise present cached coverage as a
 * partial-overlay proxy. Water is a material-bearing volume, not a special
 * geometry type.
 */

import {SPATIAL, WORLD, RENDERING, MATERIAL_WATER, MATERIAL_STONE, MATERIAL_ROCK} from './constants.js';
import {DEFAULT_MATERIALS} from './material-registry.js';
import {nodeAverageColor} from './scene.js';
import {
  hillLight, hazeAmount, hazeColour, skyColour, pixelBlur, rockBlotch, hashCell,
  weatherOverlay, clamp, mix, smoothstep
} from './visuals.js';

function failType(message) {
  throw new TypeError(message);
}
function failRange(message) {
  throw new RangeError(message);
}
function finite(value, name) {
  if (typeof value !== 'number') failType(`${name} must be a number`);
  if (!Number.isFinite(value)) failRange(`${name} must be finite`);
  return value;
}
function positiveInt(value, name) {
  if (typeof value !== 'number' || !Number.isInteger(value))
    failType(`${name} must be an integer`);
  if (value <= 0) failRange(`${name} must be positive`);
  return value;
}
function normalize3(x, y, z) {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

/** Ray-box intersection with half-open Planck bounds (legacy path). */
function rayBox(ox, oy, oz, dx, dy, dz, bounds) {
  let tmin = 0;
  let tmax = Infinity;
  let nx = 0, ny = 0, nz = 0;
  const axes = [
    [ox, dx, bounds.min.x, bounds.max.x],
    [oy, dy, bounds.min.y, bounds.max.y],
    [oz, dz, bounds.min.z, bounds.max.z]
  ];
  for (let axis = 0; axis < 3; axis++) {
    const [o, d, lo, hi] = axes[axis];
    if (Math.abs(d) < 1e-12) {
      if (o < lo || o > hi) return null;
      continue;
    }
    const inv = 1 / d;
    let near = (lo - o) * inv;
    let far = (hi - o) * inv;
    let sign = -1;
    if (near > far) {
      const temp = near;
      near = far;
      far = temp;
      sign = 1;
    }
    if (near > tmin) {
      tmin = near;
      nx = axis === 0 ? sign : 0;
      ny = axis === 1 ? sign : 0;
      nz = axis === 2 ? sign : 0;
    }
    if (far < tmax) tmax = far;
    if (tmin > tmax) return null;
  }
  return {t: tmin, nx, ny, nz};
}

function shade(baseRgb, nx, ny, nz, sun, ambient, diffuse) {
  const ndl = Math.max(0, nx * sun[0] + ny * sun[1] + nz * sun[2]);
  const light = ambient + diffuse * ndl;
  return [baseRgb[0] * light, baseRgb[1] * light, baseRgb[2] * light];
}

/** Octant visit order for each ray direction sign, front to back. */
const OCTANT_ORDER = [];
for (let sign = 0; sign < 8; sign++) {
  const sx = sign & 1, sy = (sign >> 1) & 1, sz = (sign >> 2) & 1;
  const list = [];
  for (let i = 0; i < 8; i++) {
    const cx = i & 1, cy = (i >> 1) & 1, cz = (i >> 2) & 1;
    const kx = sx ? cx : 1 - cx;
    const ky = sy ? cy : 1 - cy;
    const kz = sz ? cz : 1 - cz;
    list.push({i, sum: kx + ky + kz, key: kx * 16 + ky * 4 + kz});
  }
  list.sort((a, b) => a.sum - b.sum || a.key - b.key);
  OCTANT_ORDER.push(list.map(entry => entry.i));
}
const EDGES = new Array(31);
for (let i = 0; i <= 30; i++) EDGES[i] = 2 ** i;
const MAX_PROXIES = 128;

export class SoftwareRenderer {
  constructor({
    materials = DEFAULT_MATERIALS,
    pixelFootprint = RENDERING.PIXEL_FOOTPRINT,
    fovDegrees = RENDERING.CAMERA_FOV_DEGREES,
    planckMetres = SPATIAL.PLANCK_METRES,
    datumMetres = WORLD.WORLD_DATUM_METRES,
    ambient = RENDERING.AMBIENT_LIGHT,
    diffuse = RENDERING.DIFFUSE_LIGHT,
    sunDirection = RENDERING.SUN_DIRECTION,
    skyColor = RENDERING.SKY_COLOR
  } = {}) {
    if (!materials || typeof materials.rgb !== 'function')
      failType('SoftwareRenderer needs a MaterialRegistry');
    finite(pixelFootprint, 'pixelFootprint');
    if (pixelFootprint <= 0) failRange('pixelFootprint must be positive');
    finite(fovDegrees, 'fovDegrees');
    if (fovDegrees <= 0 || fovDegrees >= 180)
      failRange('fovDegrees must be between 0 and 180');
    finite(planckMetres, 'planckMetres');
    if (planckMetres <= 0) failRange('planckMetres must be positive');
    if (!datumMetres || !Number.isFinite(datumMetres.x) ||
        !Number.isFinite(datumMetres.y) || !Number.isFinite(datumMetres.z))
      failRange('datumMetres needs finite x, y and z');
    finite(ambient, 'ambient');
    finite(diffuse, 'diffuse');
    if (!sunDirection || !Number.isFinite(sunDirection.x) ||
        !Number.isFinite(sunDirection.y) || !Number.isFinite(sunDirection.z))
      failRange('sunDirection needs finite x, y and z');
    if (!Array.isArray(skyColor) || skyColor.length !== 3)
      failType('skyColor must have three channels');
    for (const channel of skyColor) finite(channel, 'skyColor channel');
    this.materials = materials;
    this.pixelFootprint = pixelFootprint;
    this.fovDegrees = fovDegrees;
    this.planckMetres = planckMetres;
    this.datumMetres = datumMetres;
    this.ambient = ambient;
    this.diffuse = diffuse;
    this.sun = normalize3(sunDirection.x, sunDirection.y, sunDirection.z);
    this.sky = Object.freeze([skyColor[0], skyColor[1], skyColor[2]]);
    this.width = 0;
    this.height = 0;
    this.pixels = null;
    this._proxyColor = new WeakMap();
    this._proxyT = new Float64Array(MAX_PROXIES);
    this._proxyNx = new Int8Array(MAX_PROXIES);
    this._proxyNy = new Int8Array(MAX_PROXIES);
    this._proxyNz = new Int8Array(MAX_PROXIES);
    this._proxyNode = new Array(MAX_PROXIES).fill(null);
    this._proxyOrder = new Array(MAX_PROXIES).fill(0);
  }

  _colorFor(materialCounts, occupiedCount, nx, ny, nz) {
    let r = 0, g = 0, b = 0;
    const total = Number(occupiedCount);
    if (!(total > 0)) return [0, 0, 0];
    for (const [material, count] of materialCounts) {
      const weight = Number(count) / total;
      const rgb = this.materials.rgb(material);
      r += rgb[0] * weight;
      g += rgb[1] * weight;
      b += rgb[2] * weight;
    }
    return shade([r, g, b], nx, ny, nz, this.sun, this.ambient, this.diffuse);
  }

  _mixedAverage(node) {
    const cached = this._proxyColor.get(node);
    if (cached) return cached;
    const color = nodeAverageColor(node, this.materials);
    this._proxyColor.set(node, color);
    return color;
  }

  _checkPresentation(presentation) {
    if (presentation === null || presentation === undefined) return null;
    if (typeof presentation !== 'object') failType('presentation must be an object');
    const state = presentation.dayNight;
    if (!state || !state.sun || !state.moon || !state.light ||
        !Array.isArray(state.sun) || !Array.isArray(state.light))
      failType('presentation.dayNight needs sun, moon, light and day');
    finite(state.day, 'presentation.dayNight.day');
    for (const key of ['rain', 'snow', 'time']) {
      if (presentation.weather && presentation.weather[key] !== undefined)
        finite(presentation.weather[key], `presentation.weather.${key}`);
    }
    return presentation;
  }

  /**
   * Render one frame from published cached roots or one assembled scene root.
   * @param {{roots?: object[], root?: object, camera: object, width: number, height: number, presentation?: object}} frame
   * @returns {{width: number, height: number, pixels: Uint8ClampedArray, stats: object}}
   */
  render({roots = null, root = null, camera, width, height, presentation = null, overlays = null}) {
    if (roots === null && root === null) failType('render needs roots array or scene root');
    if (roots !== null && !Array.isArray(roots)) failType('render needs roots array');
    if (root !== null && (typeof root !== 'object' || !root.bounds && root.minX === undefined))
      failType('render needs a scene root node');
    if (!camera || typeof camera !== 'object') failType('render needs a camera');
    const camX = finite(camera.x, 'camera.x');
    const camY = finite(camera.y, 'camera.y');
    const camZ = finite(camera.z, 'camera.z');
    const yaw = finite(camera.yaw ?? 0, 'camera.yaw');
    const pitch = finite(camera.pitch ?? 0, 'camera.pitch');
    const w = positiveInt(width, 'width');
    const h = positiveInt(height, 'height');
    const preset = this._checkPresentation(presentation);
    if (this.width !== w || this.height !== h || !this.pixels) {
      this.width = w;
      this.height = h;
      this.pixels = new Uint8ClampedArray(w * h * 4);
    }
    const pixels = this.pixels;

    const ox = (camX - this.datumMetres.x) / this.planckMetres;
    const oy = (camY - this.datumMetres.y) / this.planckMetres;
    const oz = (camZ - this.datumMetres.z) / this.planckMetres;
    const cp = Math.cos(pitch), sy = Math.sin(yaw), cy = Math.cos(yaw);
    const fwd = [-sy * cp, Math.sin(pitch), -cy * cp];
    let rx = -fwd[2], rz = fwd[0];
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl;
    rz /= rl;
    const right = [rx, 0, rz];
    const up = [-rz * fwd[1], rz * fwd[0] - rx * fwd[2], rx * fwd[1]];
    const tanS = Math.tan(this.fovDegrees * Math.PI / 360);
    const aspect = w / h;
    const tanX = aspect >= 1 ? tanS * aspect : tanS;
    const tanY = aspect >= 1 ? tanS : tanS / aspect;
    const fPixels = Math.min(w, h) / (2 * tanS);
    const stats = {
      width: w, height: h, rays: w * h, fPixels,
      nodeTests: 0, boundsMisses: 0, emptySkips: 0,
      fullHits: 0, mixedProxies: 0, descentSteps: 0, waterHits: 0
    };
    if (root !== null) {
      this._renderScene({
        root, w, h, pixels, stats, ox, oy, oz, camX, camY, camZ,
        fwd, right, up, tanX, tanY, fPixels, preset, overlays
      });
      delete stats.waterHits;
      return {width: w, height: h, pixels, stats: Object.freeze(stats)};
    }

    const rootList = roots.map(entry => (entry && entry.root !== undefined ? entry.root : entry));
    const sun = this.sun;
    const ambient = this.ambient;
    const diffuse = this.diffuse;
    const sky = this.sky;
    const materials = this.materials;
    const footprint = this.pixelFootprint;

    const rayBoxLocal = (dx, dy, dz, bounds) => rayBox(ox, oy, oz, dx, dy, dz, bounds);

    const projectedPixels = (node, dx, dy, dz) => {
      const b = node.bounds;
      let minZ = Infinity, maxZ = -Infinity;
      for (let corner = 0; corner < 8; corner++) {
        const x = (corner & 1) ? b.max.x : b.min.x;
        const y = (corner & 2) ? b.max.y : b.min.y;
        const z = (corner & 4) ? b.max.z : b.min.z;
        const depth = (x - ox) * fwd[0] + (y - oy) * fwd[1] + (z - oz) * fwd[2];
        if (depth < minZ) minZ = depth;
        if (depth > maxZ) maxZ = depth;
      }
      if (maxZ <= 0) return 0;
      if (minZ <= 0) return Infinity;
      const edge = Math.max(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z);
      return fPixels * edge / minZ;
    };

    for (let py = 0; py < h; py++) {
      const ndcY = (1 - (py + 0.5) / h * 2) * tanY;
      for (let px = 0; px < w; px++) {
        const ndcX = ((px + 0.5) / w * 2 - 1) * tanX;
        const dir = normalize3(
          fwd[0] + right[0] * ndcX + up[0] * ndcY,
          fwd[1] + right[1] * ndcX + up[1] * ndcY,
          fwd[2] + right[2] * ndcX + up[2] * ndcY
        );
        const dx = dir[0], dy = dir[1], dz = dir[2];
        const events = [];
        const visit = node => {
          if (!node) return;
          stats.nodeTests++;
          const hit = rayBoxLocal(dx, dy, dz, node.bounds);
          if (!hit) {
            stats.boundsMisses++;
            return;
          }
          if (node.kind === 'full') {
            const rgb = materials.rgb(node.material);
            const color = shade(rgb, hit.nx, hit.ny, hit.nz, sun, ambient, diffuse);
            events.push({t: hit.t, kind: 'full', color});
            stats.fullHits++;
            return;
          }
          const projected = projectedPixels(node, dx, dy, dz);
          if (!node.children || projected <= footprint) {
            const color = this._colorFor(node.materialCounts, node.occupiedCount,
              hit.nx, hit.ny, hit.nz);
            events.push({t: hit.t, kind: 'proxy', alpha: node.occupancyFraction, color});
            stats.mixedProxies++;
            return;
          }
          stats.descentSteps++;
          for (let idx = 0; idx < 8; idx++) {
            const child = node.children[idx];
            if (!child) {
              stats.emptySkips++;
              continue;
            }
            visit(child);
          }
        };
        for (const entry of rootList) {
          if (entry) visit(entry);
        }
        events.sort((a, b) => a.t - b.t);
        let outR = 0, outG = 0, outB = 0, transmittance = 1;
        for (const event of events) {
          if (event.kind === 'full') {
            outR += transmittance * event.color[0];
            outG += transmittance * event.color[1];
            outB += transmittance * event.color[2];
            transmittance = 0;
            break;
          }
          const alpha = Math.min(1, Math.max(0, event.alpha));
          outR += transmittance * alpha * event.color[0];
          outG += transmittance * alpha * event.color[1];
          outB += transmittance * alpha * event.color[2];
          transmittance *= (1 - alpha);
          if (transmittance < 1e-6) break;
        }
        if (transmittance > 0) {
          outR += transmittance * sky[0];
          outG += transmittance * sky[1];
          outB += transmittance * sky[2];
        }
        const offset = (py * w + px) * 4;
        pixels[offset] = Math.round(Math.min(1, Math.max(0, outR)) * 255);
        pixels[offset + 1] = Math.round(Math.min(1, Math.max(0, outG)) * 255);
        pixels[offset + 2] = Math.round(Math.min(1, Math.max(0, outB)) * 255);
        pixels[offset + 3] = 255;
      }
    }
    return {width: w, height: h, pixels, stats: Object.freeze(stats)};
  }

  /**
   * Fast traversal over one assembled scene root. Uses flat node bounds,
   * scalar ray-box tests, front-to-back octant order and a per-pixel scratch
   * ray with no per-node allocations.
   */
  _renderScene({root, w, h, pixels, stats, ox, oy, oz, camX, camY, camZ,
    fwd, right, up, tanX, tanY, fPixels, preset, overlays = null}) {
    const overlayList = overlays && overlays.length ? overlays : null;
    let stOverlayHits = 0;
    const P = this.planckMetres;
    const materials = this.materials;
    const footprint = this.pixelFootprint;
    const state = preset ? preset.dayNight : null;
    const day = state ? state.day : 0;
    const light = state ? state.light : this.sun;
    const weather = preset ? preset.weather : null;
    const underwater = !!(preset && preset.underwater);
    const camMetres = [camX, camY, camZ];
    const skyFlat = this.sky;
    const prototypeSun = this.sun;
    const ambient = this.ambient;
    const diffuse = this.diffuse;
    const viewPlanck = (preset && preset.viewMetres ? preset.viewMetres : RENDERING.VIEW_METRES) / P;
    const proxyT = this._proxyT, proxyNx = this._proxyNx, proxyNy = this._proxyNy,
      proxyNz = this._proxyNz, proxyNode = this._proxyNode, proxyOrder = this._proxyOrder;
    const proxyColorCache = this._proxyColor;
    const lx = light[0], ly = light[1], lz = light[2];
    const hillBase = mix(RENDERING.HILL_LIGHT_NIGHT_BASE, RENDERING.HILL_LIGHT_DAY_BASE, day);
    const hillDir = mix(RENDERING.HILL_LIGHT_NIGHT_SUN, RENDERING.HILL_LIGHT_DAY_SUN, day);
    const hzN = RENDERING.HAZE_NIGHT_COLOR, hzD = RENDERING.HAZE_COLOR;
    const hazeR = mix(hzN[0], hzD[0], day);
    const hazeG = mix(hzN[1], hzD[1], day);
    const hazeB = mix(hzN[2], hzD[2], day);
    const hazeStart = RENDERING.HAZE_START_METRES;
    const hazeSpan = RENDERING.HAZE_METRES - hazeStart;
    const blurStart = RENDERING.BLUR_METRES, blurEnd = RENDERING.VIEW_METRES;
    const R2 = RENDERING;
    const seaLit = mix(R2.SEA_LIGHT_NIGHT_BASE, R2.SEA_LIGHT_DAY_BASE, day) +
      mix(R2.SEA_LIGHT_NIGHT_DIR, R2.SEA_LIGHT_DAY_DIR, day) * Math.max(ly, 0);
    const wbBase = mix(R2.WATER_BOX_LIGHT_NIGHT_BASE, R2.WATER_BOX_LIGHT_DAY_BASE, day);
    const wbDir = mix(R2.WATER_BOX_LIGHT_NIGHT_DIR, R2.WATER_BOX_LIGHT_DAY_DIR, day);
    const waterCol = materials.rgb(MATERIAL_WATER);
    const shallowCol = R2.SEA_SHALLOW_COLOR;
    const underTint = R2.UNDERWATER_TINT;
    // Sky constants for the current day/night state (mirrors skyColour).
    let sunX = 0, sunY = 1, sunZ = 0, moonX = 0, moonY = -1, moonZ = 0;
    let skyHorizonR = hazeR, skyHorizonG = hazeG, skyHorizonB = hazeB;
    let skyZenR = hazeR, skyZenG = hazeG, skyZenB = hazeB;
    let sunsetSideX = 1, sunsetSideZ = 0, sunsetSun = 0, sunHorizon = 0, moonHorizon = 0;
    if (state) {
      const sun = state.sun, moon = state.moon;
      sunX = sun[0]; sunY = sun[1]; sunZ = sun[2];
      moonX = moon[0]; moonY = moon[1]; moonZ = moon[2];
      skyHorizonR = mix(R2.SKY_HORIZON_NIGHT[0], R2.SKY_HORIZON_DAY[0], day);
      skyHorizonG = mix(R2.SKY_HORIZON_NIGHT[1], R2.SKY_HORIZON_DAY[1], day);
      skyHorizonB = mix(R2.SKY_HORIZON_NIGHT[2], R2.SKY_HORIZON_DAY[2], day);
      skyZenR = mix(R2.SKY_ZENITH_NIGHT[0], R2.SKY_ZENITH_DAY[0], day);
      skyZenG = mix(R2.SKY_ZENITH_NIGHT[1], R2.SKY_ZENITH_DAY[1], day);
      skyZenB = mix(R2.SKY_ZENITH_NIGHT[2], R2.SKY_ZENITH_DAY[2], day);
      const sunFlatLen = Math.hypot(sun[0], sun[2]) || 1e-4;
      sunsetSideX = sun[0] / sunFlatLen;
      sunsetSideZ = sun[2] / sunFlatLen;
      sunsetSun = R2.SUNSET_GLOW_STRENGTH *
        (1 - smoothstep(0, R2.SUNSET_GLOW_SUN_HEIGHT, Math.abs(sun[1])));
      sunHorizon = smoothstep(R2.DISC_HORIZON_MIN, R2.DISC_HORIZON_MAX, sun[1]);
      moonHorizon = smoothstep(R2.DISC_HORIZON_MIN, R2.DISC_HORIZON_MAX, moon[1]);
    }
    let stNodeTests = 0, stBoundsMisses = 0, stEmptySkips = 0;
    let stFullHits = 0, stMixedProxies = 0, stDescentSteps = 0;
    const pcol = [0, 0, 0];
    const ray = {
      ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: 0,
      invDx: 0, invDy: 0, invDz: 0,
      dirFwd: 0, fPixels, footprint,
      limitT: Infinity, opaqueT: Infinity, opaqueNode: null,
      opaqueNx: 0, opaqueNy: 0, opaqueNz: 0,
      waterT: Infinity, waterNode: null, waterNx: 0, waterNy: 0, waterNz: 0,
      proxyCount: 0
    };

    const addProxy = (t, node, nx, ny, nz) => {
      if (ray.proxyCount >= MAX_PROXIES) return;
      const i = ray.proxyCount++;
      proxyT[i] = t;
      proxyNode[i] = node;
      proxyNx[i] = nx;
      proxyNy[i] = ny;
      proxyNz[i] = nz;
    };

    // Octree DDA: visitNode is given the ray interval [tEnter, tExit] inside
    // the node box and the normal of the face it entered through. Children are
    // split at the node midpoint, so the crossed octants are found by stepping
    // across the three midpoint planes; no per-child box tests are needed.
    const visitNode = (node, tEnter, tExit, nx, ny, nz) => {
      stNodeTests++;
      if (tEnter >= ray.limitT) return;
      if (node.kind === 'full') {
        if (node.material === MATERIAL_WATER) {
          if (!underwater && tEnter < ray.waterT) {
            ray.waterT = tEnter;
            ray.waterNode = node;
            ray.waterNx = nx;
            ray.waterNy = ny;
            ray.waterNz = nz;
          }
          return;
        }
        stFullHits++;
        ray.limitT = tEnter;
        ray.opaqueT = tEnter;
        ray.opaqueNode = node;
        ray.opaqueNx = nx;
        ray.opaqueNy = ny;
        ray.opaqueNz = nz;
        return;
      }
      const children = node.children;
      if (!children) {
        addProxy(tEnter, node, nx, ny, nz);
        stMixedProxies++;
        return;
      }
      let descend = true;
      const depth = tEnter * ray.dirFwd;
      if (depth > 1e-6) {
        const projected = ray.fPixels * EDGES[node.level] / depth;
        if (projected <= ray.footprint) descend = false;
      }
      if (!descend) {
        addProxy(tEnter, node, nx, ny, nz);
        stMixedProxies++;
        return;
      }
      stDescentSteps++;
      const dx = ray.dx, dy = ray.dy, dz = ray.dz;
      const ox = ray.ox, oy = ray.oy, oz = ray.oz;
      const midX = (node.minX + node.maxX) * 0.5;
      const midY = (node.minY + node.maxY) * 0.5;
      const midZ = (node.minZ + node.maxZ) * 0.5;
      let tmx = Math.abs(dx) < 1e-15 ? Infinity : (midX - ox) * ray.invDx;
      let tmy = Math.abs(dy) < 1e-15 ? Infinity : (midY - oy) * ray.invDy;
      let tmz = Math.abs(dz) < 1e-15 ? Infinity : (midZ - oz) * ray.invDz;
      let bx = Math.abs(dx) < 1e-15 ? (ox >= midX ? 1 : 0) : (tEnter >= tmx ? (dx > 0 ? 1 : 0) : (dx > 0 ? 0 : 1));
      let by = Math.abs(dy) < 1e-15 ? (oy >= midY ? 1 : 0) : (tEnter >= tmy ? (dy > 0 ? 1 : 0) : (dy > 0 ? 0 : 1));
      let bz = Math.abs(dz) < 1e-15 ? (oz >= midZ ? 1 : 0) : (tEnter >= tmz ? (dz > 0 ? 1 : 0) : (dz > 0 ? 0 : 1));
      if (tmx <= tEnter) tmx = Infinity;
      if (tmy <= tEnter) tmy = Infinity;
      if (tmz <= tEnter) tmz = Infinity;
      let tc = tEnter;
      let enx = nx, eny = ny, enz = nz;
      for (let step = 0; step < 8; step++) {
        let tNext = tExit;
        if (tmx < tNext) tNext = tmx;
        if (tmy < tNext) tNext = tmy;
        if (tmz < tNext) tNext = tmz;
        const child = children[bx + 2 * by + 4 * bz];
        if (child) visitNode(child, tc, tNext, enx, eny, enz);
        else stEmptySkips++;
        if (tNext >= tExit || ray.limitT <= tNext) break;
        const cross = tNext;
        let cnx = 0, cny = 0, cnz = 0;
        if (tmx === cross) { bx ^= 1; tmx = Infinity; cnx = dx > 0 ? -1 : 1; }
        if (tmy === cross) { by ^= 1; tmy = Infinity; cny = dy > 0 ? -1 : 1; }
        if (tmz === cross) { bz ^= 1; tmz = Infinity; cnz = dz > 0 ? -1 : 1; }
        enx = cnx; eny = cny; enz = cnz;
        tc = cross;
      }
    };

    const rootHit = rootNode => {
      let tmin = -Infinity, tmax = Infinity;
      let axis = -1;
      let t1 = (rootNode.minX - ray.ox) * ray.invDx;
      let t2 = (rootNode.maxX - ray.ox) * ray.invDx;
      if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
      tmin = t1; tmax = t2; axis = 0;
      t1 = (rootNode.minY - ray.oy) * ray.invDy;
      t2 = (rootNode.maxY - ray.oy) * ray.invDy;
      if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
      if (t1 > tmin) { tmin = t1; axis = 1; }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax || tmax < 0) return false;
      t1 = (rootNode.minZ - ray.oz) * ray.invDz;
      t2 = (rootNode.maxZ - ray.oz) * ray.invDz;
      if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
      if (t1 > tmin) { tmin = t1; axis = 2; }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax || tmax < 0) return false;
      if (tmin < 0) {
        ray.rootT = 0;
        ray.rootExit = tmax;
        ray.rootNx = 0; ray.rootNy = 0; ray.rootNz = 0;
      } else {
        ray.rootT = tmin;
        ray.rootExit = tmax;
        if (axis === 0) { ray.rootNx = ray.dx > 0 ? -1 : 1; ray.rootNy = 0; ray.rootNz = 0; }
        else if (axis === 1) { ray.rootNx = 0; ray.rootNy = ray.dy > 0 ? -1 : 1; ray.rootNz = 0; }
        else { ray.rootNx = 0; ray.rootNy = 0; ray.rootNz = ray.dz > 0 ? -1 : 1; }
      }
      return true;
    };

    const shadeProxyInto = (node, nx, ny, nz, t, out) => {
      let cr, cg, cb;
      if (typeof node.colR === 'number') {
        cr = node.colR; cg = node.colG; cb = node.colB;
      } else {
        let rgb = proxyColorCache.get(node);
        if (!rgb) rgb = nodeAverageColor(node, materials, proxyColorCache);
        cr = rgb[0]; cg = rgb[1]; cb = rgb[2];
      }
      const nl = nx * lx + ny * ly + nz * lz;
      const lit = hillBase + hillDir * (nl > 0 ? nl : 0);
      let r = cr * lit, g = cg * lit, b = cb * lit;
      const tm = t * P;
      if (tm > hazeStart) {
        let ha = (tm - hazeStart) / hazeSpan;
        if (ha > 1) ha = 1;
        r += (hazeR - r) * ha; g += (hazeG - g) * ha; b += (hazeB - b) * ha;
      }
      out[0] = r; out[1] = g; out[2] = b;
    };
    const weatherActive = !!(preset && !underwater && weather &&
      (weather.rain > 0.001 || weather.snow > 0.001));

    for (let py = 0; py < h; py++) {
      const ndcY = (1 - (py + 0.5) / h * 2) * tanY;
      const rowBase = py * w * 4;
      for (let px = 0; px < w; px++) {
        const ndcX = ((px + 0.5) / w * 2 - 1) * tanX;
        const vx = fwd[0] + right[0] * ndcX + up[0] * ndcY;
        const vy = fwd[1] + right[1] * ndcX + up[1] * ndcY;
        const vz = fwd[2] + right[2] * ndcX + up[2] * ndcY;
        const invLen = 1 / (Math.hypot(vx, vy, vz) || 1);
        const dx = vx * invLen, dy = vy * invLen, dz = vz * invLen;
        ray.ox = ox; ray.oy = oy; ray.oz = oz;
        ray.dx = dx; ray.dy = dy; ray.dz = dz;
        ray.invDx = Math.abs(dx) < 1e-15 ? (dx >= 0 ? 1e15 : -1e15) : 1 / dx;
        ray.invDy = Math.abs(dy) < 1e-15 ? (dy >= 0 ? 1e15 : -1e15) : 1 / dy;
        ray.invDz = Math.abs(dz) < 1e-15 ? (dz >= 0 ? 1e15 : -1e15) : 1 / dz;
        ray.dirFwd = dx * fwd[0] + dy * fwd[1] + dz * fwd[2];
        ray.limitT = Infinity;
        ray.opaqueT = Infinity;
        ray.opaqueNode = null;
        ray.waterT = Infinity;
        ray.waterNode = null;
        ray.proxyCount = 0;

        if (rootHit(root)) {
          visitNode(root, ray.rootT, ray.rootExit, ray.rootNx, ray.rootNy, ray.rootNz);
        } else {
          stBoundsMisses++;
        }

        let surfaceT = Infinity;
        let r = 0, g = 0, b = 0;
        // Opaque character overlays (flat Planck boxes) tested against the
        // ray before selecting the visible surface.
        let ovT = Infinity, ovAx = -1, ovMat = -1;
        if (overlayList) {
          for (let i = 0; i < overlayList.length; i++) {
            const box = overlayList[i];
            let t1 = (box.minX - ox) * ray.invDx, t2 = (box.maxX - ox) * ray.invDx;
            if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
            let tmn = t1, tmx = t2, ax = 0;
            t1 = (box.minY - oy) * ray.invDy; t2 = (box.maxY - oy) * ray.invDy;
            if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
            if (t1 > tmn) { tmn = t1; ax = 1; }
            if (t2 < tmx) tmx = t2;
            if (tmn > tmx) continue;
            t1 = (box.minZ - oz) * ray.invDz; t2 = (box.maxZ - oz) * ray.invDz;
            if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
            if (t1 > tmn) { tmn = t1; ax = 2; }
            if (t2 < tmx) tmx = t2;
            if (tmn > tmx || tmx < 0 || tmn < 0) continue;
            if (tmn < ovT) { ovT = tmn; ovAx = ax; ovMat = box.material; }
          }
        }
        const waterFront = !underwater && ray.waterNode && ray.waterT < ray.opaqueT;
        const overlayFront = ovMat >= 0 && ovT < (waterFront ? ray.waterT : ray.opaqueT);
        const ovNx = ovAx === 0 ? (dx > 0 ? -1 : 1) : 0;
        const ovNy = ovAx === 1 ? (dy > 0 ? -1 : 1) : 0;
        const ovNz = ovAx === 2 ? (dz > 0 ? -1 : 1) : 0;
        if (overlayFront) {
          surfaceT = ovT;
          stOverlayHits++;
          const rgb = materials.rgb(ovMat);
          if (!preset) {
            const c = shade(rgb, ovNx, ovNy, ovNz, prototypeSun, ambient, diffuse);
            r = c[0]; g = c[1]; b = c[2];
          } else {
            const nl = ovNx * lx + ovNy * ly + ovNz * lz;
            const lit = hillBase + hillDir * (nl > 0 ? nl : 0);
            r = rgb[0] * lit; g = rgb[1] * lit; b = rgb[2] * lit;
            const tm = ovT * P;
            if (tm > hazeStart) {
              let ha = (tm - hazeStart) / hazeSpan;
              if (ha > 1) ha = 1;
              r += (hazeR - r) * ha; g += (hazeG - g) * ha; b += (hazeB - b) * ha;
            }
          }
        } else if (waterFront) {
          surfaceT = ray.waterT;
          const nx = ray.waterNx, ny = ray.waterNy, nz = ray.waterNz;
          if (!preset) {
            const c = shade(waterCol, nx, ny, nz, prototypeSun, ambient, diffuse);
            r = c[0]; g = c[1]; b = c[2];
          } else {
            const behindT = ray.opaqueT < Infinity ? ray.opaqueT : ray.waterT + viewPlanck;
            const depthM = Math.max(0, (behindT - ray.waterT) * P) * Math.max(Math.abs(dy), 0.15);
            const dm = smoothstep(0, R2.SEA_DEPTH_METRES, depthM);
            if (Math.abs(ny) < 0.5) {
              const nl = nx * lx + ny * ly + nz * lz;
              const litW = wbBase + wbDir * (nl > 0 ? nl : 0);
              r = waterCol[0] * litW; g = waterCol[1] * litW; b = waterCol[2] * litW;
            } else {
              r = (shallowCol[0] + (waterCol[0] - shallowCol[0]) * dm) * seaLit;
              g = (shallowCol[1] + (waterCol[1] - shallowCol[1]) * dm) * seaLit;
              b = (shallowCol[2] + (waterCol[2] - shallowCol[2]) * dm) * seaLit;
            }
            const tm = ray.waterT * P;
            if (tm > hazeStart) {
              let ha = (tm - hazeStart) / hazeSpan;
              if (ha > 1) ha = 1;
              r += (hazeR - r) * ha; g += (hazeG - g) * ha; b += (hazeB - b) * ha;
            }
          }
        } else if (ray.opaqueNode) {
          surfaceT = ray.opaqueT;
          const node = ray.opaqueNode;
          const rgb = materials.rgb(node.material);
          if (!preset) {
            const c = shade(rgb, ray.opaqueNx, ray.opaqueNy, ray.opaqueNz,
              prototypeSun, ambient, diffuse);
            r = c[0]; g = c[1]; b = c[2];
          } else {
            const nx = ray.opaqueNx, ny = ray.opaqueNy, nz = ray.opaqueNz;
            const nl = nx * lx + ny * ly + nz * lz;
            const lit = hillBase + hillDir * (nl > 0 ? nl : 0);
            r = rgb[0] * lit; g = rgb[1] * lit; b = rgb[2] * lit;
            const hx = ox + dx * ray.opaqueT;
            const hy = oy + dy * ray.opaqueT;
            const hz = oz + dz * ray.opaqueT;
            if (node.material === MATERIAL_STONE || node.material === MATERIAL_ROCK) {
              const blotch = rockBlotch(hx * P, hz * P);
              r *= blotch; g *= blotch; b *= blotch;
            }
            const tm = ray.opaqueT * P;
            const gfade = tm <= blurStart ? 1 :
              (tm >= blurEnd ? 0 : 1 - smoothstep(blurStart, blurEnd, tm));
            if (gfade > 0) {
              const edge = EDGES[node.level];
              const gx = Math.floor(hx / edge), gy = Math.floor(hy / edge), gz = Math.floor(hz / edge);
              const grain = 1 + (hashCell(gx, gy, gz, node.level + 17) - 0.5) *
                R2.GRAIN_BRIGHTNESS * gfade;
              r *= grain; g *= grain; b *= grain;
            }
            if (tm > hazeStart) {
              let ha = (tm - hazeStart) / hazeSpan;
              if (ha > 1) ha = 1;
              r += (hazeR - r) * ha; g += (hazeG - g) * ha; b += (hazeB - b) * ha;
            }
          }
        } else if (!preset) {
          r = skyFlat[0]; g = skyFlat[1]; b = skyFlat[2];
        } else {
          // Sky gradient, sunset glow, sun disc and moon disc (mirrors skyColour).
          const tSky = dy < 0 ? 0 : (dy > 1 ? 1 : dy);
          const hb = smoothstep(0, R2.SKY_HORIZON_BLEND, tSky);
          const hrefR = hazeR + (skyHorizonR - hazeR) * hb;
          const hrefG = hazeG + (skyHorizonG - hazeG) * hb;
          const hrefB = hazeB + (skyHorizonB - hazeB) * hb;
          const zb = smoothstep(R2.SKY_ZENITH_BLEND_MIN, R2.SKY_ZENITH_BLEND_MAX, tSky);
          r = hrefR + (skyZenR - hrefR) * zb;
          g = hrefG + (skyZenG - hrefG) * zb;
          b = hrefB + (skyZenB - hrefB) * zb;
          const flatLen = Math.hypot(dx, dz) || 1e-4;
          let side = (dx / flatLen) * sunsetSideX + (dz / flatLen) * sunsetSideZ;
          if (side < 0) side = 0;
          const band = 1 - smoothstep(0, R2.SUNSET_GLOW_BAND, Math.abs(dy));
          const glow = sunsetSun * band * (R2.SUNSET_GLOW_SIDE_MIN + R2.SUNSET_GLOW_SIDE_MAX * side);
          const sgc = R2.SUNSET_GLOW_COLOR;
          r += (sgc[0] - r) * glow; g += (sgc[1] - g) * glow; b += (sgc[2] - b) * glow;
          const sunDot = dx * sunX + dy * sunY + dz * sunZ;
          const sunEdge = Math.cos(R2.SUN_DISC_RADIANS);
          const sunCore = Math.cos(R2.SUN_DISC_RADIANS * R2.DISC_CORE_FACTOR);
          const sunFace = smoothstep(sunEdge, sunCore, sunDot) * sunHorizon;
          if (sunFace > 0) {
            const s = R2.SUN_COLOR;
            r += (s[0] - r) * sunFace; g += (s[1] - g) * sunFace; b += (s[2] - b) * sunFace;
          }
          let moonDot = dx * moonX + dy * moonY + dz * moonZ;
          if (moonDot < 0) moonDot = 0;
          const moonEdge = Math.cos(R2.MOON_DISC_RADIANS);
          const moonCore = Math.cos(R2.MOON_DISC_RADIANS * R2.DISC_CORE_FACTOR);
          const moonFace = smoothstep(moonEdge, moonCore, moonDot) * moonHorizon;
          const moonGlow = Math.pow(moonDot, R2.MOON_GLOW_POWER) * (1 - day) * moonHorizon;
          const moon = R2.MOON_COLOR;
          const moonAmt = moonFace * R2.MOON_DISC_STRENGTH + moonGlow * R2.MOON_GLOW_STRENGTH;
          r += moon[0] * moonAmt; g += moon[1] * moonAmt; b += moon[2] * moonAmt;
        }

        // Mixed coverage proxies in front of the visible surface blend over it.
        const count = ray.proxyCount;
        if (count > 0) {
          for (let i = 0; i < count; i++) proxyOrder[i] = i;
          for (let i = 1; i < count; i++) {
            const key = proxyOrder[i];
            const tKey = proxyT[key];
            let j = i - 1;
            while (j >= 0 && proxyT[proxyOrder[j]] > tKey) {
              proxyOrder[j + 1] = proxyOrder[j];
              j--;
            }
            proxyOrder[j + 1] = key;
          }
          let alphaLeft = 1;
          for (let i = 0; i < count; i++) {
            const idx = proxyOrder[i];
            const t = proxyT[idx];
            if (t >= surfaceT) break;
            const node = proxyNode[idx];
            let alpha = node.occupancyFraction ?? 0;
            if (alpha <= 0) continue;
            if (alpha > 1) alpha = 1;
            if (preset) shadeProxyInto(node, proxyNx[idx], proxyNy[idx], proxyNz[idx], t, pcol);
            else {
              const pc = shade(nodeAverageColor(node, materials, proxyColorCache),
                proxyNx[idx], proxyNy[idx], proxyNz[idx], prototypeSun, ambient, diffuse);
              pcol[0] = pc[0]; pcol[1] = pc[1]; pcol[2] = pc[2];
            }
            r = r * (1 - alpha) + pcol[0] * alpha;
            g = g * (1 - alpha) + pcol[1] * alpha;
            b = b * (1 - alpha) + pcol[2] * alpha;
            alphaLeft *= (1 - alpha);
            if (alphaLeft < 1e-6) break;
          }
        }
        if (preset) {
          if (underwater) {
            r *= underTint[0]; g *= underTint[1]; b *= underTint[2];
          } else if (weatherActive) {
            const wet = weatherOverlay([r, g, b], camMetres, [dx, dy, dz], weather, state);
            r = wet[0]; g = wet[1]; b = wet[2];
          }
        }
        const offset = rowBase + px * 4;
        pixels[offset] = r <= 0 ? 0 : r >= 1 ? 255 : (r * 255 + 0.5) | 0;
        pixels[offset + 1] = g <= 0 ? 0 : g >= 1 ? 255 : (g * 255 + 0.5) | 0;
        pixels[offset + 2] = b <= 0 ? 0 : b >= 1 ? 255 : (b * 255 + 0.5) | 0;
        pixels[offset + 3] = 255;
      }
    }
    stats.nodeTests = stNodeTests;
    stats.boundsMisses = stBoundsMisses;
    stats.emptySkips = stEmptySkips;
    stats.fullHits = stFullHits;
    stats.mixedProxies = stMixedProxies;
    stats.descentSteps = stDescentSteps;
    if (overlayList) stats.overlayHits = stOverlayHits;
  }
}
