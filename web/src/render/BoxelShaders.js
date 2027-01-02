/**
 * BoxelShaders.js — GLSL source for the splat field and the avatar pass.
 * Kept apart from BoxelRenderer.js so each file stays small.
 */
export const VERTEX_SHADER = `#version 300 es
precision highp float;
void main() {
  // One full-screen triangle from the vertex id (no vertex buffer).
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;

out vec4 outColor;

uniform mat4 uInvViewProjection;
uniform mat4 uViewProjection;
uniform vec3 uEye;
uniform vec3 uFocus;
uniform vec2 uResolution;
uniform float uPixelScale;
uniform float uBoxel;
uniform vec3 uHaze;

uniform vec4 uLiveRect;          // live cells x0, z0, x1, z1
uniform highp sampler2DArray uAtlasHeight; // R8: height in boxels, one layer per chunk
uniform highp sampler2DArray uAtlasColour; // RGBA8: rgb colour, a brightness, one layer per chunk
uniform highp sampler2D uFarHeight;   // R8: height in boxels, coarse grid
uniform highp sampler2D uFarColour;   // RGBA8: far surface rgb + brightness
uniform vec4 uFarRect;                // x0 cell, z0 cell, span cells, 0

uniform float uTargetNear;
uniform float uFarBlur;
uniform float uBlurStart;
uniform float uBlurEnd;
uniform float uBlurAmount;
uniform float uSpread;
uniform float uMode;       // 0 = fixed px, 1 = projected size
uniform float uFixedSize;
uniform float uMinPoint;
uniform float uMaxPoint;
uniform float uFalloff;    // 0 = bell, 1 = fade, 2 = flat
uniform float uSoftness;
uniform float uHazeNear;
uniform float uHazeFar;
uniform float uAddBlend;
uniform float uFocusNear;    // metres from the avatar: live detail is sharp
uniform float uFocusFar;     // metres from the avatar: fully the blurred far grid
uniform float uFocusSpread;  // extra dot size at full focus (0 = none)
uniform float uTime;           // seconds: drives the moving water surface

const vec3 EARTH = vec3(0.356863, 0.274510, 0.211765);
const float BELL_EDGE = 0.01831564;
const float CHUNK_CELLS_F = 400.0;
const int ATLAS_RING = 5;

// ---- Cell data helpers -----------------------------------------------------

bool inLiveCell(int ix, int iz) {
  return float(ix) >= uLiveRect.x && float(ix) < uLiveRect.z
      && float(iz) >= uLiveRect.y && float(iz) < uLiveRect.w;
}

// Atlas layers are indexed by chunk coordinates mod ATLAS_RING, so each
// chunk keeps its layer while it sits in the 5 x 5 drawing window.
int chunkLayer(int cx, int cz) {
  int mx = ((cx % ATLAS_RING) + ATLAS_RING) % ATLAS_RING;
  int mz = ((cz % ATLAS_RING) + ATLAS_RING) % ATLAS_RING;
  return mz * ATLAS_RING + mx;
}

float liveHeight(int ix, int iz) {
  ivec2 chunk = ivec2(int(floor(float(ix) / CHUNK_CELLS_F)), int(floor(float(iz) / CHUNK_CELLS_F)));
  ivec2 local = ivec2(ix - chunk.x * int(CHUNK_CELLS_F), iz - chunk.y * int(CHUNK_CELLS_F));
  return texelFetch(uAtlasHeight, ivec3(local, chunkLayer(chunk.x, chunk.y)), 0).r * 255.0;
}

// 0 = live detail (focus), 1 = far blurred grid. It depends only on the
// distance from the avatar, so the blend stays still in the world and
// never jumps when chunks load.
float focusMix(vec2 pos) {
  return smoothstep(uFocusNear, uFocusFar, distance(pos, uFocus.xz));
}

// Height in metres and colour of a world cell, blended from the exact live
// cell toward the coarse far grid by farMix.
void cellInfo(int ix, int iz, float farMix, out float top, out vec3 col, out float bright) {
  vec2 uv = (vec2(float(ix), float(iz)) - uFarRect.xy) / uFarRect.z;
  uv = clamp(uv, 0.0, 1.0);
  top = texture(uFarHeight, uv).r * 255.0;
  vec4 c = texture(uFarColour, uv);
  col = c.rgb;
  bright = c.a;
  if (farMix < 0.999 && inLiveCell(ix, iz)) {
    ivec2 chunk = ivec2(int(floor(float(ix) / CHUNK_CELLS_F)), int(floor(float(iz) / CHUNK_CELLS_F)));
    ivec2 p = ivec2(ix - chunk.x * int(CHUNK_CELLS_F), iz - chunk.y * int(CHUNK_CELLS_F));
    int layer = chunkLayer(chunk.x, chunk.y);
    float h = texelFetch(uAtlasHeight, ivec3(p, layer), 0).r * 255.0;
    if (h > 0.5) {
      vec4 live = texelFetch(uAtlasColour, ivec3(p, layer), 0);
      top = mix(h, top, farMix);
      col = mix(live.rgb, col, farMix);
      bright = mix(live.a, bright, farMix);
    }
  }
}

// Fast height in metres for the march: live atlas height near the avatar,
// fading into the far grid before the preload border.
float marchHeight(vec2 pos) {
  vec2 cellf = floor(pos / uBoxel);
  int ix = int(cellf.x);
  int iz = int(cellf.y);
  float blend = focusMix(pos);
  vec2 uv = (cellf - uFarRect.xy) / uFarRect.z;
  float farH = (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0)
    ? 28.0 * uBoxel
    : texture(uFarHeight, uv).r * 255.0 * uBoxel;
  if (blend >= 0.999 || !inLiveCell(ix, iz)) return farH;
  float h = liveHeight(ix, iz);
  if (h <= 0.5) return farH;
  return mix(h * uBoxel, farH, blend);
}

float splatDensity(float r2) {
  if (r2 > 1.0) return 0.0;
  float density = 1.0;
  if (uFalloff < 0.5) {
    density = clamp((exp(-4.0 * r2) - BELL_EDGE) / (1.0 - BELL_EDGE), 0.0, 1.0);
  } else if (uFalloff < 1.5) {
    density = 1.0 - r2;
  }
  density = mix(1.0, density, uSoftness);
  return clamp(density * 1.35, 0.0, 1.0);
}

// Terrain uses one splat per screen pixel instead of the old stack of
// overlapping splats, so the centre of each dot must stay opaque. The bell
// rim stays soft, but a solid core closes the gaps between dots so the
// haze never shows through the ground.
float terrainDensity(float r2) {
  if (r2 > 1.0) return 0.0;
  float density = splatDensity(r2);
  float core = 1.0 - smoothstep(0.55, 1.0, r2);
  return max(density, core * clamp(uSoftness, 0.0, 1.0));
}

float splatRadius(float footprintMetres, float spreadMix, float dist) {
  float diameter = uMode < 0.5
    ? uFixedSize
    : uPixelScale * footprintMetres * spreadMix / max(dist, 0.01);
  diameter = clamp(diameter, uMinPoint, uMaxPoint);
  return max(0.5 * diameter, 0.25);
}

// ---- Water surface -------------------------------------------------------
// Open ocean cells sit at the flat sea height (4 boxels). The sea floor is
// one chunk (8 m) below, but only the water surface is drawn: water cells
// shade their splats as moving water with a sky shine and shore foam.

float farHeightAtCell(vec2 cell) {
  vec2 uv = clamp((cell - uFarRect.xy) / uFarRect.z, 0.0, 1.0);
  return texture(uFarHeight, uv).r * 255.0;
}

// 0 in open water, 1 where land is within about two far-grid steps.
float shoreProximity(vec2 cell) {
  float r = 140.0;
  float h = max(max(farHeightAtCell(cell + vec2(r, 0.0)), farHeightAtCell(cell - vec2(r, 0.0))),
                max(farHeightAtCell(cell + vec2(0.0, r)), farHeightAtCell(cell - vec2(0.0, r))));
  h = max(h, max(max(farHeightAtCell(cell + vec2(r * 2.0, 0.0)), farHeightAtCell(cell - vec2(r * 2.0, 0.0))),
                 max(farHeightAtCell(cell + vec2(0.0, r * 2.0)), farHeightAtCell(cell - vec2(0.0, r * 2.0)))));
  return smoothstep(5.0, 9.0, h);
}

vec3 shadeWater(vec3 pos, vec3 waterCol) {
  float t = uTime;
  vec2 q = pos.xz;
  // Gentle swells and ripples from a few crossed sine waves.
  float e = 0.9;
  float h0 = sin(q.x * 0.9 + t * 1.1) + 0.8 * sin(q.y * 1.3 - t * 0.9)
    + 0.45 * sin((q.x + q.y) * 2.1 + t * 1.7);
  float hx = sin((q.x + e) * 0.9 + t * 1.1) + 0.8 * sin(q.y * 1.3 - t * 0.9)
    + 0.45 * sin((q.x + e + q.y) * 2.1 + t * 1.7);
  float hz = sin(q.x * 0.9 + t * 1.1) + 0.8 * sin((q.y + e) * 1.3 - t * 0.9)
    + 0.45 * sin((q.x + q.y + e) * 2.1 + t * 1.7);
  vec3 normal = normalize(vec3(-(hx - h0) * 0.4, 1.0, -(hz - h0) * 0.4));
  vec3 viewDir = normalize(uEye - pos);
  float ndv = clamp(dot(normal, viewDir), 0.0, 1.0);
  float fresnel = pow(1.0 - ndv, 4.0);
  // Deep water is darker; low view angles pick up the sky colour.
  vec3 deep = waterCol * 0.6;
  vec3 body = mix(deep, waterCol * 1.1, ndv * 0.75);
  vec3 sky = uHaze * 1.08;
  vec3 col = mix(body, sky, clamp(0.05 + fresnel * 0.85, 0.0, 1.0));
  // Sun glints on the wave slopes.
  vec3 sunDir = normalize(vec3(0.35, 0.72, 0.42));
  vec3 halfV = normalize(sunDir + viewDir);
  float glint = pow(max(dot(normal, halfV), 0.0), 90.0);
  col += vec3(1.0, 0.97, 0.88) * glint * 1.4;
  // Shore foam: a moving white band where land is close.
  float shore = shoreProximity(floor(pos.xz / uBoxel));
  float foamWave = 0.5 + 0.5 * sin(t * 2.4 + q.x * 3.0 + q.y * 2.6);
  float foam = clamp(shore * (0.2 + 0.6 * foamWave), 0.0, 0.85);
  col = mix(col, vec3(0.93, 0.97, 1.0), foam);
  return col;
}

// One terrain splat level: the K x K cell node (power of two) that holds the
// hit cell, drawn as its averaged colour dot. Returns the density at this
// pixel and writes the fogged surface colour to lit.
float terrainLevel(float K, int ix, int iz, vec3 p, float dist, float blur, bool sideWall, float fog, float farMix, out vec3 lit) {
  lit = vec3(0.0);
  float x0c = floor(float(ix) / K) * K;
  float z0c = floor(float(iz) / K) * K;
  float cxW = (x0c + K * 0.5) * uBoxel;
  float czW = (z0c + K * 0.5) * uBoxel;
  float nodeCellX = x0c + K * 0.5;
  float nodeCellZ = z0c + K * 0.5;
  float lod = log2(K);
  // Far node average (blurred grid), always sampled so the drawn dot height
  // can follow the same focus blend as the ray march.
  vec2 fuv = (vec2(nodeCellX, nodeCellZ) - uFarRect.xy) / uFarRect.z;
  fuv = clamp(fuv, 0.0, 1.0);
  float farTop = texture(uFarHeight, fuv).r * 255.0;
  vec4 farColour = texture(uFarColour, fuv);
  vec3 avgCol = farColour.rgb;
  float avgBr = farColour.a;
  float avgTop = farTop;
  if (inLiveCell(ix, iz)) {
    // Live node averages come from the layer of the node centre's chunk.
    int ncx = int(floor(nodeCellX / CHUNK_CELLS_F));
    int ncz = int(floor(nodeCellZ / CHUNK_CELLS_F));
    int layer = chunkLayer(ncx, ncz);
    vec2 uv = vec2(nodeCellX - float(ncx) * CHUNK_CELLS_F, nodeCellZ - float(ncz) * CHUNK_CELLS_F) / CHUNK_CELLS_F;
    float liveTop = textureLod(uAtlasHeight, vec3(uv, float(layer)), lod).r * 255.0;
    if (liveTop >= 0.5) {
      vec4 nodeColour = textureLod(uAtlasColour, vec3(uv, float(layer)), lod);
      // Fade the live colour into the blurred far colour with distance: the
      // live detail melts away smoothly with no dither dots left behind.
      avgCol = mix(nodeColour.rgb, avgCol, farMix);
      avgBr = mix(nodeColour.a, avgBr, farMix);
      // Both colours draw the dot at the same blended height, so
      // dots cannot drift apart and leave gaps.
      avgTop = mix(liveTop, farTop, farMix);
    }
  }
  float centreY = sideWall
    ? (floor(p.y / uBoxel) + 0.5) * uBoxel
    : (avgTop - 0.5) * uBoxel;
  vec4 clip = uViewProjection * vec4(cxW, centreY, czW, 1.0);
  if (clip.w <= 0.001) return 0.0;
  vec2 screen = (clip.xy / clip.w * 0.5 + 0.5) * uResolution;
  vec2 delta = gl_FragCoord.xy - screen;
  float spreadMix = mix(uSpread, uSpread * 0.9, blur);
  // Focused splats are bigger so the close ground stays closed.
  spreadMix *= 1.0 + uFocusSpread * (1.0 - farMix);
  float radius = splatRadius(K * uBoxel, spreadMix, dist);
  float r2 = dot(delta, delta) / (radius * radius);
  float density = terrainDensity(r2);
  // Blur softens the rim of the dot only: the core stays fully opaque.
  density *= 1.0 - uBlurAmount * blur * smoothstep(0.35, 1.0, r2);
  vec3 surface = sideWall ? EARTH : avgCol * avgBr;
  // Sea cells (height 4) draw as a moving water surface; everything else
  // keeps its ground colour.
  if (!sideWall && avgTop < 4.5) {
    surface = shadeWater(vec3(cxW, (avgTop - 0.5) * uBoxel, czW), avgCol * avgBr);
  }
  lit = mix(surface, uHaze, fog);
  return density;
}

void main() {
  vec2 ndc = gl_FragCoord.xy / uResolution * 2.0 - 1.0;
  vec4 nearClip = uInvViewProjection * vec4(ndc, -1.0, 1.0);
  vec4 farClip = uInvViewProjection * vec4(ndc, 1.0, 1.0);
  vec3 rayA = nearClip.xyz / nearClip.w;
  vec3 rayB = farClip.xyz / farClip.w;
  vec3 dir = normalize(rayB - rayA);
  vec3 eye = uEye;
  vec3 colour = uHaze;

  // ---- Terrain -------------------------------------------------------------
  float tTerrain = -1.0;
  int hitIx = 0;
  int hitIz = 0;
  float tEnter = 0.02;
  float tExit = uHazeFar + 2.0;
  if (abs(dir.y) > 1e-5) {
    float tA = (0.06 - eye.y) / dir.y;
    float tB = (2.02 - eye.y) / dir.y;
    tEnter = max(tEnter, min(tA, tB));
    tExit = min(tExit, max(tA, tB));
  } else if (eye.y < 0.06 || eye.y > 2.02) {
    tEnter = tExit + 1.0;
  }
  if (tExit > tEnter) {
    float t = tEnter;
    float tPrev = tEnter;
    bool hit = false;
    float down = max(-dir.y, 0.2);
    for (int i = 0; i < 128; i++) {
      if (t > tExit) break;
      vec3 p = eye + dir * t;
      float h = marchHeight(p.xz);
      if (p.y <= h) {
        hit = true;
        break;
      }
      tPrev = t;
      // Step toward the ground by a safe part of the gap below the ray.
      float step = (p.y - h) * 0.42 / down;
      t += clamp(step, max(0.02, t * 0.015), max(0.05, t * 0.15));
    }
    if (hit) {
      float lo = tPrev;
      float hi = t;
      for (int i = 0; i < 3; i++) {
        float mid = 0.5 * (lo + hi);
        vec3 p = eye + dir * mid;
        if (p.y <= marchHeight(p.xz)) hi = mid;
        else lo = mid;
      }
      tTerrain = hi;
      vec3 p = eye + dir * tTerrain;
      hitIx = int(floor(p.x / uBoxel));
      hitIz = int(floor(p.z / uBoxel));

      float dist = tTerrain;
      float adist = length(p - uFocus);
      float farMix = focusMix(p.xz);
      float blurRamp = clamp((adist - uBlurStart) / max(1.0, uBlurEnd - uBlurStart), 0.0, 1.0);
      float target = uTargetNear * (1.0 + uFarBlur * min(1.0, adist / max(1.0, uBlurEnd)));

      // Continuous splat level: the power-of-two node size (cells) that fits
      // the target screen size at this distance, as a smooth number.
      float unit = max(0.0001, uPixelScale * uBoxel);
      float want = 1.0;
      for (int i = 0; i < 4; i++) {
        float edge = max(0.2, dist - want * uBoxel * 0.375);
        want = clamp(target * edge / unit, 1.0, 512.0);
      }
      float level = clamp(log2(want), 0.0, 9.0);
      float kLo = floor(level);
      float kHi = min(kLo + 1.0, 9.0);
      float w = level - kLo;

      // Cliff side: the ray entered the hit column below its top surface
      // (through the side wall). That face is earth, like the side boxels
      // under a higher column.
      float topHere;
      vec3 colHere;
      float brHere;
      cellInfo(hitIx, hitIz, farMix, topHere, colHere, brHere);
      // Far hits come from the smooth far height grid, so give them a
      // slightly larger margin to avoid false earth colour on gentle slopes.
      float sideDepth = inLiveCell(hitIx, hitIz) && farMix < 0.5 ? 4.0 : 5.0;
      bool sideWall = p.y < (topHere - sideDepth) * uBoxel - 0.001;
      float fog = clamp((dist - uHazeNear) / max(1.0, uHazeFar - uHazeNear), 0.0, 1.0);

      // Cumulative blur: each merged splat level adds to the blur of the
      // levels below it, on top of the distance ramp.
      float blurLo = 1.0 - (1.0 - blurRamp) * pow(1.0 - uBlurAmount, kLo);
      vec3 litLo;
      float densLo = terrainLevel(pow(2.0, kLo), hitIx, hitIz, p, dist, blurLo, sideWall, fog, farMix, litLo);
      float densHi = 0.0;
      vec3 litHi = vec3(0.0);
      if (w > 0.001) {
        float blurHi = 1.0 - (1.0 - blurRamp) * pow(1.0 - uBlurAmount, kHi);
        densHi = terrainLevel(pow(2.0, kHi), hitIx, hitIz, p, dist, blurHi, sideWall, fog, farMix, litHi);
      }
      // Cross-fade the two levels: the finer dots fade out and the blurred,
      // merged dots fade in. The blur builds up with distance with no ring.
      float a = densLo * (1.0 - w);
      float b = densHi * w;
      float density = a + b;
      if (density > 0.0001) {
        vec3 lit = (litLo * a + litHi * b) / density;
        colour = uAddBlend > 0.5 ? uHaze + lit * density : mix(uHaze, lit, density);
      }
    }
  }

  // Write the terrain depth so model objects can hide behind hills.
  if (tTerrain > 0.0) {
    vec3 hp = eye + dir * tTerrain;
    vec4 hc = uViewProjection * vec4(hp, 1.0);
    gl_FragDepth = clamp((hc.z / hc.w) * 0.5 + 0.5, 0.0, 1.0);
  } else {
    gl_FragDepth = 1.0;
  }

  outColor = vec4(colour, 1.0);
}`;

export const AVATAR_VERTEX_SHADER = `#version 300 es
precision highp float;
uniform vec4 uRect; // ndc x0, y0, x1, y1
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(uRect.xy + p * (uRect.zw - uRect.xy), 0.0, 1.0);
}`;

export const AVATAR_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;

out vec4 outColor;

uniform mat4 uInvViewProjection;
uniform mat4 uViewProjection;
uniform vec3 uEye;
uniform vec2 uResolution;
uniform float uPixelScale;
uniform float uSpread;
uniform float uMode;
uniform float uFixedSize;
uniform float uMinPoint;
uniform float uMaxPoint;
uniform float uFalloff;
uniform float uSoftness;
uniform highp sampler3D uAvatar; // R8: material index + 1 (0 = empty)
uniform vec3 uAvatarPalette[32]; // material colours (RGB floats)
uniform vec3 uAvatarPos;         // avatar origin (local cell zero) in world 1 cm cells
uniform vec3 uAvatarMin;         // local corner cell of the stored box
uniform vec3 uAvatarDims;
uniform float uAvatarCos;        // facing turn cos/sin (world -> local)
uniform float uAvatarSin;

const float BELL_EDGE = 0.01831564;

float splatDensity(float r2) {
  if (r2 > 1.0) return 0.0;
  float density = 1.0;
  if (uFalloff < 0.5) {
    density = clamp((exp(-4.0 * r2) - BELL_EDGE) / (1.0 - BELL_EDGE), 0.0, 1.0);
  } else if (uFalloff < 1.5) {
    density = 1.0 - r2;
  }
  density = mix(1.0, density, uSoftness);
  return clamp(density * 1.35, 0.0, 1.0);
}

void main() {
  vec2 ndc = gl_FragCoord.xy / uResolution * 2.0 - 1.0;
  vec4 nearClip = uInvViewProjection * vec4(ndc, -1.0, 1.0);
  vec4 farClip = uInvViewProjection * vec4(ndc, 1.0, 1.0);
  vec3 dir = normalize(farClip.xyz / farClip.w - nearClip.xyz / nearClip.w);
  // Turn the ray into the avatar's own cell space (origin at the feet, the
  // body straight ahead). The stored volume never turns, only this ray does.
  vec3 ocWorld = uEye * 100.0 - uAvatarPos;
  vec3 dcWorld = dir * 100.0;
  vec3 oc = vec3(
    uAvatarCos * ocWorld.x - uAvatarSin * ocWorld.z,
    ocWorld.y,
    uAvatarSin * ocWorld.x + uAvatarCos * ocWorld.z
  );
  vec3 dc = vec3(
    uAvatarCos * dcWorld.x - uAvatarSin * dcWorld.z,
    dcWorld.y,
    uAvatarSin * dcWorld.x + uAvatarCos * dcWorld.z
  );
  vec3 invDc = vec3(
    abs(dc.x) > 1e-6 ? 1.0 / dc.x : 1e20,
    abs(dc.y) > 1e-6 ? 1.0 / dc.y : 1e20,
    abs(dc.z) > 1e-6 ? 1.0 / dc.z : 1e20
  );
  vec3 ta = (uAvatarMin - oc) * invDc;
  vec3 tb = (uAvatarMin + uAvatarDims - oc) * invDc;
  vec3 tminv = min(ta, tb);
  vec3 tmaxv = max(ta, tb);
  float tA0 = max(max(tminv.x, tminv.y), max(tminv.z, 0.02));
  float tA1 = min(min(tmaxv.x, tmaxv.y), tmaxv.z);
  if (tA1 > tA0 && tA0 < 1e6) {
    ivec3 minI = ivec3(uAvatarMin);
    ivec3 dimsI = ivec3(uAvatarDims);
    float t = tA0 + 1e-4;
    vec3 pos = oc + dc * t;
    ivec3 cell = clamp(ivec3(floor(pos)), minI, minI + dimsI - ivec3(1));
    ivec3 stepI = ivec3(dc.x > 0.0 ? 1 : -1, dc.y > 0.0 ? 1 : -1, dc.z > 0.0 ? 1 : -1);
    vec3 tDelta = vec3(
      abs(dc.x) > 1e-6 ? abs(1.0 / dc.x) : 1e20,
      abs(dc.y) > 1e-6 ? abs(1.0 / dc.y) : 1e20,
      abs(dc.z) > 1e-6 ? abs(1.0 / dc.z) : 1e20
    );
    vec3 tMax = vec3(
      abs(dc.x) > 1e-6 ? ((dc.x > 0.0 ? float(cell.x + 1) : float(cell.x)) - oc.x) * invDc.x : 1e20,
      abs(dc.y) > 1e-6 ? ((dc.y > 0.0 ? float(cell.y + 1) : float(cell.y)) - oc.y) * invDc.y : 1e20,
      abs(dc.z) > 1e-6 ? ((dc.z > 0.0 ? float(cell.z + 1) : float(cell.z)) - oc.z) * invDc.z : 1e20
    );
    for (int i = 0; i < 256; i++) {
      if (t > tA1) break;
      ivec3 local = cell - minI;
      if (any(lessThan(local, ivec3(0))) || any(greaterThanEqual(local, dimsI))) break;
      float vox = texelFetch(uAvatar, local, 0).r;
      int material = int(floor(vox * 255.0 + 0.5));
      if (material > 0) {
        float cellSize = 1.0;
        vec3 cellColor = uAvatarPalette[clamp(material - 1, 0, 31)];
        vec3 lc = vec3(cell) + cellSize * 0.5;
        vec3 centreM = (uAvatarPos + vec3(
          uAvatarCos * lc.x + uAvatarSin * lc.z,
          lc.y,
          -uAvatarSin * lc.x + uAvatarCos * lc.z
        )) * 0.01;
        vec4 clip = uViewProjection * vec4(centreM, 1.0);
        if (clip.w > 0.001) {
          vec2 screen = (clip.xy / clip.w * 0.5 + 0.5) * uResolution;
          vec2 delta = gl_FragCoord.xy - screen;
          float diameter = uMode < 0.5
            ? uFixedSize
            : uPixelScale * (cellSize * 0.01) * uSpread / max(t, 0.01);
          diameter = clamp(diameter, uMinPoint, uMaxPoint);
          float radius = max(0.5 * diameter, 0.25);
          float r2 = dot(delta, delta) / (radius * radius);
          // One cell per ray instead of overlapping splats: boost so the
          // 1 cm shell reads as solid as before, and keep a solid core so
          // the background never shows through between the splats.
          float density = max(clamp(splatDensity(r2) * 2.2, 0.0, 1.0), 1.0 - smoothstep(0.60, 1.0, r2));
          if (density > 0.0) {
            outColor = vec4(cellColor, density);
            return;
          }
        }
        // An occupied cell whose splat does not reach this pixel does not
        // hide what is behind it: keep walking to the next occupied cell so
        // the body has no holes between splats when the pose moves.
      }
      if (tMax.x < tMax.y && tMax.x < tMax.z) {
        t = tMax.x;
        tMax.x += tDelta.x;
        cell.x += stepI.x;
      } else if (tMax.y < tMax.z) {
        t = tMax.y;
        tMax.y += tDelta.y;
        cell.y += stepI.y;
      } else {
        t = tMax.z;
        tMax.z += tDelta.z;
        cell.z += stepI.z;
      }
    }
  }
  discard;
}`;
