/**
 * BoxelShaderParts — the static GLSL of the boxel fragment shader, one class
 * per part. `boxelFragmentSource` composes the preamble (field twin, water
 * uniforms) with these parts in order: the ray march, the water test, the
 * weather particle overlay and the fragment entry point. The parts hold no
 * state, so the generated shader is exactly the same on every call.
 */
import {
  SLOPE_SAMPLE_METRES,
  HEIGHT_MAP_TEXELS, HEIGHT_MAP_LOW_METRES, HEIGHT_MAP_SPAN_METRES
} from '../engine/boxel/boxel-spec.js';

/** Height sample: the baked camera height map with the analytic curve as fallback, plus its gradient. */
export class BoxelHeightSource {
  /** @returns {string} GLSL for heightAt() and heightGrad() */
  glsl() {
    return `
const float HM_TEXELS = ${Number(HEIGHT_MAP_TEXELS).toFixed(1)};
const float HM_LOW = ${Number(HEIGHT_MAP_LOW_METRES).toFixed(2)};
const float HM_SPAN = ${Number(HEIGHT_MAP_SPAN_METRES).toFixed(2)};

// One map texel holds a 16-bit height in its red and green bytes, scaled over
// HM_SPAN metres from HM_LOW. Plain RGBA8 texels work on every WebGL2 device.
float heightDecode(vec2 hiLo) {
  float n = floor(hiLo.x * 255.0 + 0.5) * 256.0 + floor(hiLo.y * 255.0 + 0.5);
  return HM_LOW + n / 65535.0 * HM_SPAN;
}

// Terrain height in metres: the baked camera height map when it is ready and
// the point is inside it, else the analytic curve. The map is baked from the
// same terrainHeight GLSL, so CPU and GPU stay in step. Four nearest texels
// are fetched and filtered by hand, so the map needs no float filtering.
float heightAt(vec2 p) {
  if (uMapReady == 0) return terrainHeight(p);
  vec2 uv = (p - uMapOrigin) / uMapMetres;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return terrainHeight(p);
  vec2 f = uv * HM_TEXELS - 0.5;
  ivec2 i0 = ivec2(floor(f));
  vec2 w = f - vec2(i0);
  ivec2 last = ivec2(${HEIGHT_MAP_TEXELS - 1});
  ivec2 a = clamp(i0, ivec2(0), last);
  ivec2 b = clamp(i0 + ivec2(1, 0), ivec2(0), last);
  ivec2 c = clamp(i0 + ivec2(0, 1), ivec2(0), last);
  ivec2 d = clamp(i0 + ivec2(1, 1), ivec2(0), last);
  float h00 = heightDecode(texelFetch(uHeightMap, a, 0).rg);
  float h10 = heightDecode(texelFetch(uHeightMap, b, 0).rg);
  float h01 = heightDecode(texelFetch(uHeightMap, c, 0).rg);
  float h11 = heightDecode(texelFetch(uHeightMap, d, 0).rg);
  return mix(mix(h00, h10, w.x), mix(h01, h11, w.x), w.y);
}

// Gradient of the height field at p (metres per metre), forward differences
// over SLOPE_SAMPLE_METRES, like terrainGrad but through heightAt.
vec2 heightGrad(vec2 p, float h0) {
  float e = ${Number(SLOPE_SAMPLE_METRES).toFixed(2)};
  return vec2(heightAt(p + vec2(e, 0.0)) - h0, heightAt(p + vec2(0.0, e)) - h0) / e;
}

`;
  }
}

/** Ray march: cell hash, level of detail, boxel column probe, hill light, sky. */
export class BoxelMarchSource {
  /** @returns {string} GLSL for the terrain ray march and its helpers */
  glsl() {
    return `
struct Hit {
  bool got;
  float t;
  vec3 n;
  ivec3 cell;
  int level;
};

// Per-cell grain in [0, 1). A 32-bit integer hash: no sin() and no float
// precision dependence, so mobile GPUs keep the grain at large world
// coordinates just like desktop.
float hashCell(ivec3 p, int level) {
  uint h = 0x9e3779b9u;
  h = (h ^ uint(p.x)) * 0x85ebca6bu;
  h = (h ^ uint(p.y)) * 0xc2b2ae35u;
  h = (h ^ uint(p.z)) * 0x7feb352du;
  h = (h ^ uint(level)) * 0x846ca68bu;
  h = (h ^ (h >> 16u)) * 0x7feb352du;
  h = (h ^ (h >> 15u)) * 0x846ca68bu;
  h = h ^ (h >> 16u);
  return float(h & 0xffffu) / 65536.0;
}

// RGB of a boxel color int (0xRRGGBB).
vec3 colorRgb(int c) {
  return vec3(float((c >> 16) & 255), float((c >> 8) & 255), float(c & 255)) / 255.0;
}

// Aerial haze in [0, 1], normalized from HAZE_START to HAZE_END: 0 before the
// start, 1 from the end on. mix(colour, HAZE, hazeAmount(t)) lerps to haze.
float hazeAmount(float t) {
  return clamp((t - HAZE_START) / (HAZE_END - HAZE_START), 0.0, 1.0);
}

// Pixel blur in [0, 1]: sharp up to BLUR, fully blurred at VIEW.
float pixelBlur(float t) {
  return smoothstep(BLUR, VIEW, t);
}

// Level of detail for a distance in metres: one fixed band of LOD_STEP
// metres per level. Level 0 is 0..LOD_STEP metres, level 1 is
// LOD_STEP..2*LOD_STEP, and so on, up to the last level at the view edge
// (4 bands of 15 m fill the 60 m view by default).
int lodLevel(float t) {
  return clamp(int(floor(t / LOD_STEP)), 0, LEVELS - 1);
}

float cellSize(int k) {
  return P * exp2(float(k));
}

// Top surface elevation in metres of a coarse column (one coarse cell per
// column) at detail level k with cell edge c. FLOOR is the elevation of boxel
// row 0, so boxel columns reach this far up.
float coarseTop(ivec2 col, float c) {
  vec2 ctr = (vec2(col) + 0.5) * c;
  return floor((heightAt(ctr) - FLOOR) / c + 0.5) * c + FLOOR;
}

// Walk coarse boxel columns from t0 at cell edge c and return the first boxel
// hit (top face of a column or side face of a taller column). When the ray
// stays above the boxels in the checked window, h.got is false and h.t is the
// distance reached: the caller keeps marching from there.
Hit probeBoxels(vec3 ro, vec3 rd, float t0, float c) {
  Hit h;
  h.got = false; h.t = t0; h.n = vec3(0.0, 1.0, 0.0);
  h.cell = ivec3(0); h.level = 0;
  int k = lodLevel(t0);
  vec3 q = ro + rd * t0;
  ivec2 col = ivec2(floor(q.xz / c));
  float invRy = 1.0 / rd.y;
  float ax = abs(rd.x) > 1e-7 ? 1.0 / abs(rd.x) : 1e9;
  float az = abs(rd.z) > 1e-7 ? 1.0 / abs(rd.z) : 1e9;
  float tx = ax > 1e8 ? 1e9 : (((float(col.x) + (rd.x > 0.0 ? 1.0 : 0.0)) * c) - ro.x) / rd.x;
  float tz = az > 1e8 ? 1e9 : (((float(col.y) + (rd.z > 0.0 ? 1.0 : 0.0)) * c) - ro.z) / rd.z;
  float tEnter = t0;
  vec3 nEnter = vec3(0.0, 1.0, 0.0);
  // Walk columns until a boxel hit or the far edge of the view; the grid
  // coarsens with distance as the level of detail changes.
  for (int i = 0; i < PROBE_STEPS; i++) {
    if (tEnter >= VIEW) break;
    int nk = lodLevel(tEnter);
    if (nk != k) {
      k = nk; c = cellSize(k);
      col = ivec2(floor(q.xz / c));
      tx = ax > 1e8 ? 1e9 : (((float(col.x) + (rd.x > 0.0 ? 1.0 : 0.0)) * c) - ro.x) / rd.x;
      tz = az > 1e8 ? 1e9 : (((float(col.y) + (rd.z > 0.0 ? 1.0 : 0.0)) * c) - ro.z) / rd.z;
    }
    float top = coarseTop(col, c);
    int hc = int(floor((top - FLOOR) / c + 0.5));
    // Do not stop at a column whose top is below the ray: on the far side
    // of a crest the next columns stand up above the ray again.
    if (hc > 0 && q.y < top) {
      float tHit = tEnter;
      vec3 nHit = nEnter;
      if (i == 0) {
        // Already below the top: the hit is on the boundary behind t0.
        vec2 f = fract(q.xz / c);
        float bx = abs(rd.x) > 1e-7 ? (rd.x > 0.0 ? f.x : 1.0 - f.x) * c / abs(rd.x) : 1e9;
        float bz = abs(rd.z) > 1e-7 ? (rd.z > 0.0 ? f.y : 1.0 - f.y) * c / abs(rd.z) : 1e9;
        float db = min(bx, bz);
        if (db < 1e8) {
          tHit = max(tEnter - db, 0.0);
          nHit = bx <= bz ? vec3(rd.x > 0.0 ? -1.0 : 1.0, 0.0, 0.0)
                          : vec3(0.0, 0.0, rd.z > 0.0 ? -1.0 : 1.0);
        }
      }
      vec3 e = ro + rd * tHit;
      int ly = clamp(int(floor((e.y - FLOOR) / c)), 0, max(hc - 1, 0));
      h.got = true; h.t = tHit; h.n = nHit;
      h.cell = ivec3(col.x, ly, col.y); h.level = k;
      return h;
    }
    float tTop = (top - ro.y) * invRy;
    float tNext = min(tx, tz);
    if (hc > 0 && tTop > tEnter && tTop <= tNext) {
      h.got = true; h.t = tTop; h.n = vec3(0.0, 1.0, 0.0);
      h.cell = ivec3(col.x, hc - 1, col.y); h.level = k;
      return h;
    }
    if (tx <= tz) {
      col.x += rd.x > 0.0 ? 1 : -1;
      tEnter = tx; tx += c * ax;
      nEnter = vec3(rd.x > 0.0 ? -1.0 : 1.0, 0.0, 0.0);
    } else {
      col.y += rd.z > 0.0 ? 1 : -1;
      tEnter = tz; tz += c * az;
      nEnter = vec3(0.0, 0.0, rd.z > 0.0 ? -1.0 : 1.0);
    }
    q = ro + rd * tEnter;
  }
  h.t = max(tEnter, t0 + c * PROBE_MIN_STEP);
  return h;
}

// March the smooth height field from startT with clearance-sized steps. When
// the ray comes within one level cell of the surface, probe the boxel columns
// of that level until a boxel is hit or the ray is clear of the terrain again.
Hit marchBase(vec3 ro, vec3 rd, float startT) {
  Hit h;
  h.got = false; h.t = startT; h.n = vec3(0.0, 1.0, 0.0);
  h.cell = ivec3(0); h.level = 0;
  // A ray that rises steeper than the step slope always stays above the
  // terrain; any other ray can meet a hill that stands above the camera.
  if (rd.y >= SLOPE) return h;
  float t = startT;
  float nearT = -1.0;
  float nearClear = 1e9;
  for (int i = 0; i < MARCH_STEPS; i++) {
    vec3 p = ro + rd * t;
    float clear = p.y - heightAt(p.xz);
    float c = cellSize(lodLevel(t));
    if (clear < nearClear) { nearClear = clear; nearT = t; }
    // Probe as soon as the ray is within PROBE_CLEARANCE cells of the smooth
    // surface: on a steep slope a coarse column top (curve height at the
    // column centre) can stand up to slope * 0.71 + 0.5 cells above the smooth
    // curve under the ray, about 2.9 cells with the slope bound. A ray that
    // comes this close probes the boxels below it instead of passing through a
    // raised column and showing a see-through pixel on a steep slope.
    if (clear <= c * PROBE_CLEARANCE) {
      Hit hh = probeBoxels(ro, rd, t, c);
      if (hh.got) return hh;
      t = max(hh.t, t + c * PROBE_MIN_STEP);
      if (t > VIEW) break;
      continue;
    }
    // Aim the step at the edge of the probe band (PROBE_CLEARANCE cells), not
    // at the smooth curve: the next sample then lands inside the band where
    // the probe checks the boxel columns, so a crest or thin boxel top that
    // stands above the curve cannot pass between two samples and show sky.
    float s = (clear - c * PROBE_CLEARANCE) / (SLOPE - rd.y);
    s = max(s, c * PROBE_MIN_STEP);
    t += s;
    if (t > VIEW) break;
  }
  // The loop ran out of steps while the ray was creeping along the ground
  // (a grazing ray near a crest takes steps of half a cell and covers only
  // about a metre): hand the rest of the ray to the boxel probe, which walks
  // columns to a boxel hit or the far edge, coarsening with distance. The
  // ray is above every boxel only if the probe walks all the way and finds
  // nothing: then the sky behind the hill is real.
  if (nearT >= 0.0 && t <= VIEW) {
    Hit hh = probeBoxels(ro, rd, nearT, cellSize(lodLevel(nearT)));
    if (hh.got) return hh;
  }
  return h;
}

// Day amount in [0, 1]: 0 deep night, 1 full day, smooth around the horizon.
float dayAmount() {
  return smoothstep(DAY_SUN_MIN, DAY_SUN_FULL, uSun.y);
}

// Direction to the light: the sun by day, the moon (opposite the sun) by night.
vec3 lightDir() {
  return normalize(mix(-uSun, uSun, dayAmount()));
}

// Aerial haze colour: pale by day, deep blue-grey by night.
vec3 hazeColour() {
  return mix(HAZE_NIGHT, HAZE, dayAmount());
}

vec3 skyColour(vec3 dir) {
  float day = dayAmount();
  float t = clamp(dir.y, 0.0, 1.0);
  vec3 hz = hazeColour();
  vec3 horizon = mix(hz, mix(SKY_HORIZON_NIGHT, SKY_HORIZON_DAY, day), smoothstep(0.0, SKY_HORIZON_BLEND, t));
  vec3 zenith = mix(SKY_ZENITH_NIGHT, SKY_ZENITH_DAY, day);
  vec3 sky = mix(horizon, zenith, smoothstep(SKY_ZENITH_BLEND_MIN, SKY_ZENITH_BLEND_MAX, t));
  // Warm glow near the horizon on the sun side at dawn and dusk.
  vec2 flatDir = normalize(vec2(dir.x, dir.z) + vec2(1e-4));
  vec2 flatSun = normalize(vec2(uSun.x, uSun.z) + vec2(1e-4));
  float lowSun = 1.0 - smoothstep(0.0, SUNSET_GLOW_SUN_HEIGHT, abs(uSun.y));
  float band = 1.0 - smoothstep(0.0, SUNSET_GLOW_BAND, abs(dir.y));
  sky = mix(sky, SUNSET_GLOW, SUNSET_GLOW_STRENGTH * lowSun * band * (SUNSET_GLOW_SIDE_MIN + SUNSET_GLOW_SIDE_MAX * max(dot(flatDir, flatSun), 0.0)));
  // Sun and moon discs: opposite points of the same orbit.
  float sunFace = smoothstep(SUN_EDGE, SUN_CORE, dot(dir, uSun)) * smoothstep(DISC_HORIZON_MIN, DISC_HORIZON_MAX, uSun.y);
  sky = mix(sky, SUN_COLOR, sunFace);
  vec3 moonDir = -uSun;
  float moonFace = smoothstep(MOON_EDGE, MOON_CORE, dot(dir, moonDir)) * smoothstep(DISC_HORIZON_MIN, DISC_HORIZON_MAX, moonDir.y);
  float moonGlow = pow(max(dot(dir, moonDir), 0.0), MOON_GLOW_POWER) * (1.0 - day) * smoothstep(DISC_HORIZON_MIN, DISC_HORIZON_MAX, moonDir.y);
  sky += MOON_COLOR * (moonFace * MOON_DISC_STRENGTH + moonGlow * MOON_GLOW_STRENGTH);
  return sky;
}

// Smooth hill lighting from the terrain gradient at the hit column: slopes
// that face the light are bright, slopes that face away are in soft shade.
// Day light is the sun; night light is the dimmer, cooler moon.
float hillLight(vec2 grad) {
  vec3 n = normalize(vec3(-grad.x, 1.0, -grad.y));
  float day = dayAmount();
  float lit = max(dot(n, lightDir()), 0.0);
  return mix(HILL_LIGHT_NIGHT_BASE + HILL_LIGHT_NIGHT_SUN * lit, HILL_LIGHT_DAY_BASE + HILL_LIGHT_DAY_SUN * lit, day);
}

`;
  }
}

/** Water test: nearest water box from the render snapshot in front of the terrain. */
export class BoxelWaterSource {
  /** @returns {string} GLSL for the water slab test */
  glsl() {
    return `// Nearest water box from the snapshot list in front of tLimit. The snapshot
// boxes are disjoint. A box with the camera inside it (entry behind the near
// plane) is skipped, so the underwater camera sees the terrain. uWaterMin.w
// is 1 for an anchored sea box and 0 for a dynamic box; topY returns the
// box top elevation in metres for the sea depth tint. Underwater, sea boxes
// are skipped so the sea volume never shows a wall in front of the seabed.
bool waterHit(vec3 ro, vec3 rd, float tLimit, out float tHit, out vec3 nHit, out bool seaBox, out float topY) {
  bool got = false;
  tHit = tLimit;
  nHit = vec3(0.0, 1.0, 0.0);
  seaBox = false;
  topY = 0.0;
  vec3 d = rd;
  if (abs(d.x) < 1e-9) d.x = 1e-9;
  if (abs(d.y) < 1e-9) d.y = 1e-9;
  if (abs(d.z) < 1e-9) d.z = 1e-9;
  vec3 inv = 1.0 / d;
  for (int i = 0; i < WATER_BOXES; i++) {
    if (i >= uWaterCount) break;
    if (uWaterMin[i].w > 0.5 && uUnderwater == 1) continue;
    vec3 t0 = (uWaterMin[i].xyz - ro) * inv;
    vec3 t1 = (uWaterMax[i].xyz - ro) * inv;
    vec3 tmin = min(t0, t1);
    vec3 tmax = max(t0, t1);
    float tNear = max(max(tmin.x, tmin.y), tmin.z);
    float tFar = min(min(tmax.x, tmax.y), tmax.z);
    if (tFar < 0.0 || tNear > tFar || tNear <= 0.0 || tNear >= tHit) continue;
    tHit = tNear;
    got = true;
    seaBox = uWaterMin[i].w > 0.5;
    topY = uWaterMax[i].y;
    if (uWaterMax[i].w > 0.5) topY = -uWaterMax[i].w;
    if (tmin.x >= tmin.y && tmin.x >= tmin.z) nHit = vec3(rd.x > 0.0 ? -1.0 : 1.0, 0.0, 0.0);
    else if (tmin.y >= tmin.z) nHit = vec3(0.0, rd.y > 0.0 ? -1.0 : 1.0, 0.0);
    else nHit = vec3(0.0, 0.0, rd.z > 0.0 ? -1.0 : 1.0);
  }
  return got;
}

`;
  }
}

/**
 * Weather particle overlay: rain streaks and snow flakes drawn in the same
 * single pass. `uWeather` is `{rain, snow, time}`: rain and snow amounts in
 * [0, 1] and the particle time in seconds. Particles live on a world-space
 * layer a few metres in front of the camera: each pixel looks at one point on
 * that layer through its ray, and a hashed grid cell around that point holds
 * one rain streak or snow flake. A snow cell is taller than it is wide
 * (`SNOW_SPAN` against `SNOW_CELL`), so each flake falls a long way before it
 * recycles at the top of the cell. Nothing is drawn underwater.
 */
export class BoxelWeatherSource {
  /** @returns {string} GLSL for weatherOverlay() */
  glsl() {
    return `// Rain streaks and snow flakes over the finished terrain, sky and water
// colour. uWeather = (rain amount, snow amount, particle time, unused).
vec3 weatherOverlay(vec3 col, vec3 ro, vec3 rd) {
  float rainAmt = uWeather.x;
  float snowAmt = uWeather.y;
  float t = uWeather.z;
  float light = mix(WEATHER_LIGHT_NIGHT, WEATHER_LIGHT_DAY, dayAmount());
  if (rainAmt > 0.001) {
    vec3 p = ro + rd * RAIN_LAYER;
    vec2 wind = RAIN_WIND * t;
    vec3 q = vec3((p.x + wind.x) / RAIN_CELL, (p.y + t * RAIN_FALL) / RAIN_STREAK, (p.z + wind.y) / RAIN_CELL);
    ivec3 cell = ivec3(floor(q));
    vec3 f = fract(q);
    float h1 = hashCell(cell, 11);
    float h2 = hashCell(cell, 12);
    float h3 = hashCell(cell, 13);
    vec2 off = vec2(0.2 + 0.6 * h1, 0.2 + 0.6 * h2);
    float lateral = 1.0 - smoothstep(0.0, RAIN_WIDTH, length(f.xz - off));
    float y = fract(f.y + h3);
    float streak = lateral * smoothstep(0.0, RAIN_TIP, y) * smoothstep(0.0, RAIN_TIP, 1.0 - y);
    col = mix(col, WEATHER_RAIN_COLOR * light, streak * rainAmt * RAIN_OPACITY);
  }
  if (snowAmt > 0.001) {
    vec3 p = ro + rd * SNOW_LAYER;
    vec3 span = vec3(SNOW_CELL, SNOW_SPAN, SNOW_CELL);
    vec3 q = vec3(p.x, p.y + t * SNOW_FALL, p.z) / span;
    ivec3 cell = ivec3(floor(q));
    vec3 f = fract(q);
    float h1 = hashCell(cell, 21);
    float h2 = hashCell(cell, 22);
    float h3 = hashCell(cell, 23);
    vec3 off = vec3(0.2 + 0.6 * h1, 0.2 + 0.6 * h2, 0.2 + 0.6 * h3);
    off.x += sin(t * SNOW_DRIFT_SPEED + h1 * 6.2832) * SNOW_DRIFT / SNOW_CELL;
    off.z += cos(t * SNOW_DRIFT_SPEED * 0.8 + h2 * 6.2832) * SNOW_DRIFT / SNOW_CELL;
    vec3 d = (f - off) * span;
    float flake = 1.0 - smoothstep(SNOW_RADIUS * 0.3 * SNOW_CELL, SNOW_RADIUS * SNOW_CELL, length(d));
    col = mix(col, WEATHER_SNOW_COLOR * light, flake * snowAmt * SNOW_OPACITY);
  }
  return col;
}

`;
  }
}

/** Fragment entry point: one ray per pixel, terrain or sky, then water, tint and weather. */
export class BoxelMainSource {
  /** @returns {string} GLSL for main() */
  glsl() {
    return `void main() {
  vec2 ndc = gl_FragCoord.xy / uRes * 2.0 - 1.0;
  vec3 rd = normalize(uFwd + uRight * ndc.x * uTan.x + uUp * ndc.y * uTan.y);
  vec3 ro = uCam;
  float day = dayAmount();
  vec3 L = lightDir();
  vec3 hz = hazeColour();
  Hit hit = marchBase(ro, rd, 0.0);
  vec3 c;
  if (hit.got) {
    float cw = cellSize(hit.level);
    vec2 ctr = (vec2(hit.cell.xz) + 0.5) * cw;
    float hm = heightAt(ctr);
    vec2 grad = heightGrad(ctr, hm);
    float slope = length(grad);
    float lit = hillLight(grad);
    int surf = surfaceMaterial(ctr, hm, slope);
    int hc = int(floor((hm - FLOOR) / cw + 0.5));
    int depth = hc - 1 - hit.cell.y;
    // One boxel, one colour: a hit draws the colour property of the boxel it
    // hits, with no top or side cases and no fallback lookup.
    int col = layerColor(surf, depth, hit.level);
    vec3 cellCol = colorRgb(col) * lit;
    // Rock and stone get blotchy tone patches a few metres wide so an outcrop
    // is not one flat grey sheet.
    if (col == ROCK_COLOR || col == STONE_COLOR)
      cellCol *= ROCK_BLOTCH_BASE + ROCK_BLOTCH_SWING * curveTone(ctr * ROCK_BLOTCH_FREQUENCY + ROCK_BLOTCH_SHIFT);
    // One random brightness per hit boxel; it fades with the same blur from
    // BLUR to the view edge, then the colour lerps into haze by the normalized
    // amount from HAZE_START to HAZE_END.
    float gfade = 1.0 - pixelBlur(hit.t);
    cellCol *= 1.0 + (hashCell(hit.cell, hit.level) - 0.5) * GRAIN_BRIGHTNESS * gfade;
    c = cellCol;
    c = mix(c, hz, hazeAmount(hit.t));
  } else {
    c = skyColour(rd);
  }
  float tW = hit.got ? hit.t : VIEW;
  float tBox;
  vec3 nW;
  bool wSea;
  float wTop;
  if (uWaterCount > 0 && waterHit(ro, rd, tW, tBox, nW, wSea, wTop)) {
    vec3 wc;
    if (wSea) {
      // Anchored sea box: water from sea level down to the terrain, so the
      // depth at the hit point sets the colour from shallow teal to deep blue.
      vec3 p = ro + rd * tBox;
      float seaDepth = max(0.0, wTop - heightAt(p.xz));
      float litSea = mix(SEA_LIGHT_NIGHT_BASE, SEA_LIGHT_DAY_BASE, day) + mix(SEA_LIGHT_NIGHT_DIR, SEA_LIGHT_DAY_DIR, day) * max(L.y, 0.0);
      vec3 deep = colorRgb(WATER_COLOR);
      vec3 shallow = SEA_SHALLOW_COLOR;
      wc = mix(shallow, deep, smoothstep(0.0, SEA_DEPTH_METRES, seaDepth)) * litSea;
    } else if (wTop < -0.5) {
      // Sand box: an opaque coloured box using its own boxel colour.
      float litSand = mix(SAND_LIGHT_NIGHT_BASE, SAND_LIGHT_DAY_BASE, day) + mix(SAND_LIGHT_NIGHT_DIR, SAND_LIGHT_DAY_DIR, day) * max(dot(nW, L), 0.0);
      wc = colorRgb(int(-wTop + 0.5)) * litSand;
    } else {
      float litW = mix(WATER_BOX_LIGHT_NIGHT_BASE, WATER_BOX_LIGHT_DAY_BASE, day) + mix(WATER_BOX_LIGHT_NIGHT_DIR, WATER_BOX_LIGHT_DAY_DIR, day) * max(dot(nW, L), 0.0);
      wc = colorRgb(WATER_COLOR) * litW;
    }
    c = mix(wc, hz, hazeAmount(tBox));
  }
  // Inside water (a water box or the sea volume below sea level): filter the
  // view blue-green. Multiply instead of mixing to a flat colour, so the boxel
  // grain and the material colours keep their contrast and never smooth out.
  if (uUnderwater == 1) c *= UNDERWATER_TINT;
  // Particle weather: rain in the swamp and snow on snow ground, drawn in
  // this same pass over the finished terrain, sky and water colour.
  if (uUnderwater == 0) c = weatherOverlay(c, ro, rd);
  // Distance blur lives in this one pass: far probe cells average wider
  // columns and the grain fades out by VIEW. Aerial haze is a normalized lerp
  // from HAZE_START to HAZE_END in the same pass. No offscreen target and no
  // separate screen-space filter pass.
  outColor = vec4(c, 1.0);
}
`;
  }
}
