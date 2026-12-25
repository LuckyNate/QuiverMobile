/**
 * BoxelShaderParts — the static GLSL of the boxel fragment shader, one class
 * per part. `boxelFragmentSource` composes the preamble (field twin, water
 * uniforms) with these parts in order: the ray march, the water test and the
 * fragment entry point. The parts hold no state, so the generated shader is
 * exactly the same on every call.
 */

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

// Pixel blur in [0, 1]: sharp up to BLUR, fully blurred at VIEW.
float pixelBlur(float t) {
  return smoothstep(BLUR, VIEW, t);
}

// Level of detail for a distance in metres: near the camera the finest cell
// that still covers at least SPAN screen pixels. As pixel blur grows, a cell
// may cover more pixels, so blurred far terrain walks fewer probe columns.
int lodLevel(float t) {
  float span = SPAN * (1.0 + 3.0 * pixelBlur(t));
  float d0 = P * uRes.y / (2.0 * uTan.y * span);
  float r = t / d0;
  if (r <= 1.0) return 0;
  return min(int(ceil(log2(r))), LEVELS - 1);
}

float cellSize(int k) {
  return P * exp2(float(k));
}

// Top surface elevation in metres of a coarse column (one coarse cell per
// column) at detail level k with cell edge c. FLOOR is the elevation of boxel
// row 0, so boxel columns reach this far up.
float coarseTop(ivec2 col, float c) {
  vec2 ctr = (vec2(col) + 0.5) * c;
  return floor((terrainHeight(ctr) - FLOOR) / c + 0.5) * c + FLOOR;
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
  for (int i = 0; i < 2048; i++) {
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
  h.t = max(tEnter, t0 + c * 0.5);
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
  for (int i = 0; i < 192; i++) {
    vec3 p = ro + rd * t;
    float clear = p.y - terrainHeight(p.xz);
    float c = cellSize(lodLevel(t));
    if (clear < nearClear) { nearClear = clear; nearT = t; }
    // Probe as soon as the ray is within 3 cells of the smooth surface: on a
    // steep slope a coarse column top (curve height at the column centre) can
    // stand up to slope * 0.71 + 0.5 cells above the smooth curve under the
    // ray, about 2.9 cells with the slope bound. A ray that comes this close
    // probes the boxels below it instead of passing through a raised column
    // and showing a see-through pixel on a steep slope.
    if (clear <= c * 3.0) {
      Hit hh = probeBoxels(ro, rd, t, c);
      if (hh.got) return hh;
      t = max(hh.t, t + c * 0.5);
      if (t > VIEW) break;
      continue;
    }
    // Aim the step at the edge of the probe band (3 cells), not at the
    // smooth curve: the next sample then lands inside the band where the
    // probe checks the boxel columns, so a crest or thin boxel top that
    // stands above the curve cannot pass between two samples and show sky.
    float s = (clear - c * 3.0) / (SLOPE - rd.y);
    s = max(s, c * 0.5);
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

vec3 skyColour(vec3 dir) {
  float t = clamp(dir.y, 0.0, 1.0);
  vec3 low = mix(HAZE, vec3(0.88, 0.94, 0.97), smoothstep(0.0, 0.16, t));
  return mix(low, vec3(0.24, 0.47, 0.80), smoothstep(0.05, 0.65, t));
}

// Smooth hill lighting from the terrain gradient at the hit column: slopes
// that face the sun are bright, slopes that face away are in soft shade.
float hillLight(vec2 grad) {
  vec3 n = normalize(vec3(-grad.x, 1.0, -grad.y));
  return 0.58 + 0.5 * max(dot(n, SUN), 0.0);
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

/** Fragment entry point: one ray per pixel, terrain or sky, then water and tint. */
export class BoxelMainSource {
  /** @returns {string} GLSL for main() */
  glsl() {
    return `void main() {
  vec2 ndc = gl_FragCoord.xy / uRes * 2.0 - 1.0;
  vec3 rd = normalize(uFwd + uRight * ndc.x * uTan.x + uUp * ndc.y * uTan.y);
  vec3 ro = uCam;
  Hit hit = marchBase(ro, rd, 0.0);
  vec3 c;
  if (hit.got) {
    float cw = cellSize(hit.level);
    vec2 ctr = (vec2(hit.cell.xz) + 0.5) * cw;
    float hm = terrainHeight(ctr);
    vec2 grad = terrainGrad(ctr, hm);
    float slope = length(grad);
    float lit = hillLight(grad);
    int surf = surfaceMaterial(ctr, hm, slope);
    int hc = int(floor((hm - FLOOR) / cw + 0.5));
    int depth = hc - 1 - hit.cell.y;
    // The hit boxel (or coarse cell) keeps its material and layer color, a
    // gentle grain per cell near the camera and no dark seams at every
    // distance: a mosaic of cubes near, a soft blur far away.
    int col;
    if (hit.n.y > 0.5) {
      col = layerColor(surf, depth, hit.level);
    } else {
      // Side face: draw the boxel by its own colour property: the layer of
      // the row it sits in, counted from the smooth curve at the column
      // centre, not from the rounded column top.
      float rowTop = FLOOR + float(hit.cell.y + 1) * cw;
      int sdepth = int(floor((hm - rowTop) / cw + 0.5));
      col = layerColor(surf, max(sdepth, 0), hit.level);
    }
    // Procedural boxel texture: one square per fine boxel (edge P) painted
    // onto the Mixel face. Each square gets its own field boxel colour times
    // a random brightness, so big Mixels still show the true boxel layers.
    vec3 hp = ro + rd * hit.t;
    vec2 finePos = hp.xz - hit.n.xz * (P * 0.25);
    ivec2 fineCol = ivec2(floor(finePos / P));
    vec2 fineCtr = (vec2(fineCol) + 0.5) * P;
    int fineTop = int(floor((terrainHeight(fineCtr) - FLOOR) / P + 0.5));
    int fineY;
    if (hit.n.y > 0.5) {
      fineY = max(fineTop - 1, 0);
    } else if (hit.n.y < -0.5) {
      fineY = 0;
    } else {
      fineY = clamp(int(floor((hp.y - FLOOR) / P)), 0, max(fineTop - 1, 0));
    }
    ivec3 texel = ivec3(fineCol.x, fineY, fineCol.y);
    int texCol = baseColor(texel);
    if (texCol == 0) {
      texel.y = max(fineTop - 1, 0);
      texCol = baseColor(texel);
    }
    if (texCol == 0) texCol = col;
    vec3 cellCol = colorRgb(texCol) * lit;
    // Rock and stone get blotchy tone patches a few metres wide so an outcrop
    // is not one flat grey sheet.
    if (texCol == ROCK_COLOR || texCol == STONE_COLOR)
      cellCol *= 0.86 + 0.24 * curveTone(ctr * 5.0 + vec2(12.0, -7.0));
    // One random brightness per 2 cm boxel square; it fades with the same
    // blur from BLUR to the view edge, where the hit colour is fully haze.
    float gfade = 1.0 - smoothstep(BLUR, HAZE_END, hit.t);
    cellCol *= 1.0 + (hashCell(texel, 0) - 0.5) * 0.16 * gfade;
    c = cellCol;
    c = mix(c, HAZE, smoothstep(BLUR, HAZE_END, hit.t));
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
      float seaDepth = max(0.0, wTop - terrainHeight(p.xz));
      float litSea = 0.70 + 0.38 * max(SUN.y, 0.0);
      vec3 deep = colorRgb(WATER_COLOR);
      vec3 shallow = vec3(0.33, 0.70, 0.70);
      wc = mix(shallow, deep, smoothstep(0.0, 14.0, seaDepth)) * litSea;
    } else if (wTop < -0.5) {
      // Sand box: an opaque coloured box using its own boxel colour.
      float litSand = 0.64 + 0.44 * max(dot(nW, SUN), 0.0);
      wc = colorRgb(int(-wTop + 0.5)) * litSand;
    } else {
      float litW = 0.66 + 0.42 * max(dot(nW, SUN), 0.0);
      wc = colorRgb(WATER_COLOR) * litW;
    }
    c = mix(wc, HAZE, smoothstep(BLUR, HAZE_END, tBox));
  }
  // Inside water (a water box or the sea volume below sea level): filter the
  // view blue-green. Multiply instead of mixing to a flat colour, so the boxel
  // grain and the material colours keep their contrast and never smooth out.
  if (uUnderwater == 1) c *= vec3(0.30, 0.62, 0.78);
  outColor = vec4(c, 1.0);
}`;
  }
}
