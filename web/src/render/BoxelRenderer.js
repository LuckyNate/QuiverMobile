/**
 * BoxelRenderer — draws the whole splat field in pixel shaders.
 *
 * A boxel is a 3D pixel: address, colour, brightness. It is not a mesh, so
 * the look is a soft splat (a small cloud dot), never a triangle.
 *
 * Terrain is one full-screen triangle. The pixel shader casts a ray for
 * each pixel and computes the same splat field the point renderer used to
 * build on the CPU:
 *
 *  - Terrain: the ray marches over the heightfield. Inside the 9 live
 *    streamed chunks the heights and colours come from the chunk atlas
 *    textures (exact cells, with mip levels for the splat size averages).
 *    Outside them a coarse far height and colour texture guides the march.
 *    Near the avatar the live detail is drawn; it dithers into the blurred
 *    far grid with distance and is fully blurred at the preload border.
 *    At the hit the shader picks the quadtree splat size (lodSize, farBlur),
 *    draws the bell dot, and applies the blur radiating from the avatar and
 *    the aerial haze. No CPU splat list, no sorting, no point sprites.
 *
 *  - Avatar: the posed body is a small 1 cm voxel volume (RGBA 3D texture).
 *    A second small shader draws a quad over the avatar's screen rectangle;
 *    its ray walks the volume cells (DDA) and the first occupied cell is the
 *    surface, drawn as a sharp full-resolution 1 cm splat at the centre of
 *    that cell, blended on top of the terrain.
 *
 * All look knobs still live in SplatLook.js.
 */
import { BOXEL_METRES } from '../base/constants.js';
import { heightAt, surfaceColourAt, brightnessAt } from '../world/Heightfield.js';
import { CHUNK_CELLS } from '../world/StreamingWorld.js';
import { splatLook } from './SplatLook.js';

const HAZE = [0.56, 0.68, 0.77];
const ATLAS_CELLS = CHUNK_CELLS * 3;
const FAR_TEX = 128;
/** Far height texture: one texel per 2 m (100 world cells). */
const FAR_STEP_CELLS = 100;

const VERTEX_SHADER = `#version 300 es
precision highp float;
void main() {
  // One full-screen triangle from the vertex id (no vertex buffer).
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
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
uniform highp sampler2D uAtlasHeight; // R8: height in boxels
uniform highp sampler2D uAtlasColour; // RGBA8: rgb colour, a brightness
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
uniform float uFocusNear;    // metres from avatar: live detail still sharp
uniform float uFocusFar;     // metres from avatar: fully the blurred far grid
uniform float uFocusEdge;    // metres inside the preload border: fully blurred
uniform float uFocusSpread;  // extra dot size at full focus (0 = none)

const vec3 EARTH = vec3(0.356863, 0.274510, 0.211765);
const float BELL_EDGE = 0.01831564;

// ---- Cell data helpers -----------------------------------------------------

bool inLiveCell(int ix, int iz) {
  return float(ix) >= uLiveRect.x && float(ix) < uLiveRect.z
      && float(iz) >= uLiveRect.y && float(iz) < uLiveRect.w;
}

float liveHeight(int ix, int iz) {
  ivec2 p = ivec2(ix - int(uLiveRect.x), iz - int(uLiveRect.y));
  return texelFetch(uAtlasHeight, p, 0).r * 255.0;
}

// 4 x 4 ordered dither threshold in [0, 1) for a screen pixel.
float bayer2(vec2 a) {
  a = floor(a);
  return fract(a.x * 0.5 + a.y * a.y * 0.75);
}

float bayer4(vec2 a) {
  return bayer2(0.5 * a) * 0.25 + bayer2(a);
}

// 0 = live preload detail (focus), 1 = far blurred grid. It rises with
// distance from the avatar and reaches 1 at the preload border, so terrain
// never snaps into or out of focus as the preload moves.
float focusMix(vec2 pos) {
  float dx = min(pos.x - uLiveRect.x * uBoxel, uLiveRect.z * uBoxel - pos.x);
  float dz = min(pos.y - uLiveRect.y * uBoxel, uLiveRect.w * uBoxel - pos.y);
  float edgeDist = min(dx, dz);
  float edgeMix = 1.0 - smoothstep(0.0, uFocusEdge, edgeDist);
  float distMix = smoothstep(uFocusNear, uFocusFar, distance(pos, uFocus.xz));
  return max(distMix, edgeMix);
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
    ivec2 p = ivec2(ix - int(uLiveRect.x), iz - int(uLiveRect.y));
    float h = texelFetch(uAtlasHeight, p, 0).r * 255.0;
    if (h > 0.5) {
      vec4 live = texelFetch(uAtlasColour, p, 0);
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
// overlapping splats, so the centre of each dot must stay opaque.
float terrainDensity(float r2) {
  float density = splatDensity(r2);
  if (r2 <= 1.0 && uFalloff < 0.5 && uSoftness > 0.5) {
    density = clamp(density * 1.5, 0.0, 1.0);
  }
  return density;
}

float splatRadius(float footprintMetres, float spreadMix, float dist) {
  float diameter = uMode < 0.5
    ? uFixedSize
    : uPixelScale * footprintMetres * spreadMix / max(dist, 0.01);
  diameter = clamp(diameter, uMinPoint, uMaxPoint);
  return max(0.5 * diameter, 0.25);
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
    vec2 uv = (vec2(nodeCellX, nodeCellZ) - uLiveRect.xy) / 1200.0;
    float liveTop = textureLod(uAtlasHeight, uv, lod).r * 255.0;
    if (liveTop >= 0.5) {
      vec4 nodeColour = textureLod(uAtlasColour, uv, lod);
      // Ordered dither the colour source: live focus detail vs far blur.
      float threshold = bayer4(gl_FragCoord.xy);
      if (farMix < threshold) {
        avgCol = nodeColour.rgb;
        avgBr = nodeColour.a;
      }
      // Both dither choices draw the dot at the same blended height, so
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
  density *= 1.0 - uBlurAmount * blur;
  vec3 surface = sideWall ? EARTH : avgCol * avgBr;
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

  outColor = vec4(colour, 1.0);
}`;

/**
 * Avatar pass: a quad over the avatar's screen rectangle draws the 1 cm
 * voxel body with its own small shader, so the terrain shader stays light
 * and the avatar sits on top with normal alpha blending.
 */
const AVATAR_VERTEX_SHADER = `#version 300 es
precision highp float;
uniform vec4 uRect; // ndc x0, y0, x1, y1
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(uRect.xy + p * (uRect.zw - uRect.xy), 0.0, 1.0);
}`;

const AVATAR_FRAGMENT_SHADER = `#version 300 es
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
uniform highp sampler3D uAvatar; // RGBA8: colour + cell size (1 cm cells)
uniform vec3 uAvatarOrigin;      // volume origin in 1 cm cells
uniform vec3 uAvatarDims;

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
  vec3 oc = uEye * 100.0;
  vec3 dc = dir * 100.0;
  vec3 invDc = vec3(
    abs(dc.x) > 1e-6 ? 1.0 / dc.x : 1e20,
    abs(dc.y) > 1e-6 ? 1.0 / dc.y : 1e20,
    abs(dc.z) > 1e-6 ? 1.0 / dc.z : 1e20
  );
  vec3 ta = (uAvatarOrigin - oc) * invDc;
  vec3 tb = (uAvatarOrigin + uAvatarDims - oc) * invDc;
  vec3 tminv = min(ta, tb);
  vec3 tmaxv = max(ta, tb);
  float tA0 = max(max(tminv.x, tminv.y), max(tminv.z, 0.02));
  float tA1 = min(min(tmaxv.x, tmaxv.y), tmaxv.z);
  if (tA1 > tA0 && tA0 < 1e6) {
    ivec3 originI = ivec3(uAvatarOrigin);
    ivec3 dimsI = ivec3(uAvatarDims);
    float t = tA0 + 1e-4;
    vec3 pos = oc + dc * t;
    ivec3 cell = clamp(ivec3(floor(pos)), originI, originI + dimsI - ivec3(1));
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
      ivec3 local = cell - originI;
      if (any(lessThan(local, ivec3(0))) || any(greaterThanEqual(local, dimsI))) break;
      vec4 vox = texelFetch(uAvatar, local, 0);
      int a255 = int(floor(vox.a * 255.0 + 0.5));
      if (a255 > 0) {
        float cellSize = a255 > 1 ? 2.0 : 1.0;
        vec3 centreM = (vec3(cell) + cellSize * 0.5) * 0.01;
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
          // 1 cm shell reads as solid as before.
          float density = clamp(splatDensity(r2) * 2.2, 0.0, 1.0);
          if (density > 0.0) {
            outColor = vec4(vox.rgb, density);
            return;
          }
        }
        break;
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

/** Inverse of a column-major 4 x 4 matrix. */
function invert4(m) {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return new Float32Array(16);
  det = 1 / det;
  return new Float32Array([
    (a11 * b11 - a12 * b10 + a13 * b09) * det,
    (a02 * b10 - a01 * b11 - a03 * b09) * det,
    (a31 * b05 - a32 * b04 + a33 * b03) * det,
    (a22 * b04 - a21 * b05 - a23 * b03) * det,
    (a12 * b08 - a10 * b11 - a13 * b07) * det,
    (a00 * b11 - a02 * b08 + a03 * b07) * det,
    (a32 * b02 - a30 * b05 - a33 * b01) * det,
    (a20 * b05 - a22 * b02 + a23 * b01) * det,
    (a10 * b10 - a11 * b08 + a13 * b06) * det,
    (a01 * b08 - a00 * b10 - a03 * b06) * det,
    (a30 * b04 - a31 * b02 + a33 * b00) * det,
    (a21 * b02 - a20 * b04 - a23 * b00) * det,
    (a11 * b07 - a10 * b09 - a12 * b06) * det,
    (a00 * b09 - a01 * b07 + a02 * b06) * det,
    (a31 * b01 - a30 * b03 - a32 * b00) * det,
    (a20 * b03 - a21 * b01 + a22 * b00) * det
  ]);
}

const UNIFORM_NAMES = [
  'uInvViewProjection', 'uViewProjection', 'uEye', 'uFocus', 'uResolution',
  'uPixelScale', 'uBoxel', 'uHaze', 'uLiveRect', 'uAtlasHeight', 'uAtlasColour',
  'uFarHeight', 'uFarColour', 'uFarRect',
  'uTargetNear', 'uFarBlur', 'uBlurStart', 'uBlurEnd', 'uBlurAmount', 'uSpread',
  'uMode', 'uFixedSize', 'uMinPoint', 'uMaxPoint', 'uFalloff', 'uSoftness',
  'uHazeNear', 'uHazeFar', 'uAddBlend', 'uFocusNear', 'uFocusFar', 'uFocusEdge',
  'uFocusSpread'
];

const AVATAR_UNIFORM_NAMES = [
  'uRect', 'uInvViewProjection', 'uViewProjection', 'uEye', 'uResolution',
  'uPixelScale', 'uSpread', 'uMode', 'uFixedSize', 'uMinPoint', 'uMaxPoint',
  'uFalloff', 'uSoftness', 'uAvatar', 'uAvatarOrigin', 'uAvatarDims'
];

export class BoxelRenderer {
  constructor(gl) {
    this.gl = gl;
    this.program = this.#createProgram(VERTEX_SHADER, FRAGMENT_SHADER);
    this.uniforms = {};
    for (const name of UNIFORM_NAMES) this.uniforms[name] = gl.getUniformLocation(this.program, name);
    this.avatarProgram = this.#createProgram(AVATAR_VERTEX_SHADER, AVATAR_FRAGMENT_SHADER);
    this.avatarUniforms = {};
    for (const name of AVATAR_UNIFORM_NAMES) this.avatarUniforms[name] = gl.getUniformLocation(this.avatarProgram, name);
    this.vao = gl.createVertexArray();
    this.world = null;
    this.focus = [0, 0, 0];
    this.avatarVolume = null;

    // Live chunk atlas: 3 x 3 chunks of 400 x 400 cells.
    this.atlasHeight = this.#createTexture2D(gl.R8, gl.RED, ATLAS_CELLS, ATLAS_CELLS, gl.LINEAR_MIPMAP_LINEAR, gl.CLAMP_TO_EDGE);
    this.atlasColour = this.#createTexture2D(gl.RGBA8, gl.RGBA, ATLAS_CELLS, ATLAS_CELLS, gl.LINEAR_MIPMAP_LINEAR, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    // Far height texture (coarse grid covering the view around the focus).
    this.farHeight = this.#createTexture2D(gl.R8, gl.RED, FAR_TEX, FAR_TEX, gl.LINEAR, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, this.farHeight);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, FAR_TEX, FAR_TEX, 0, gl.RED, gl.UNSIGNED_BYTE,
      new Uint8Array(FAR_TEX * FAR_TEX).fill(28));
    this.farColour = this.#createTexture2D(gl.RGBA8, gl.RGBA, FAR_TEX, FAR_TEX, gl.LINEAR, gl.CLAMP_TO_EDGE);
    this.farColourData = new Uint8Array(FAR_TEX * FAR_TEX * 4);
    // Avatar 1 cm voxel volume.
    this.avatarTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, this.avatarTexture);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    this.avatarDims = [0, 0, 0];

    this.atlasX0 = null;
    this.atlasZ0 = null;
    this.atlasKeys = '';
    this.atlasUploaded = new Set();
    this.chunkHeightStage = new Uint8Array(CHUNK_CELLS * CHUNK_CELLS);
    this.chunkColourStage = new Uint8Array(CHUNK_CELLS * CHUNK_CELLS * 4);
    this.atlasZeroHeight = new Uint8Array(ATLAS_CELLS * ATLAS_CELLS);
    this.atlasZeroColour = new Uint8Array(ATLAS_CELLS * ATLAS_CELLS * 4);

    this.farX0 = 0;
    this.farZ0 = 0;
    this.farCentreX = null;
    this.farCentreZ = null;
    this.farData = new Uint8Array(FAR_TEX * FAR_TEX);
  }

  #compile(type, source) {
    const gl = this.gl;
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error(`Shader compile failed: ${gl.getShaderInfoLog(shader)}`);
    return shader;
  }

  #createProgram(vertexSource, fragmentSource) {
    const gl = this.gl;
    const program = gl.createProgram();
    gl.attachShader(program, this.#compile(gl.VERTEX_SHADER, vertexSource));
    gl.attachShader(program, this.#compile(gl.FRAGMENT_SHADER, fragmentSource));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error(`Program link failed: ${gl.getProgramInfoLog(program)}`);
    return program;
  }

  #createTexture2D(internalFormat, format, width, height, filter, wrap) {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    // One-byte alignment so R8 rows are packed without padding.
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, gl.UNSIGNED_BYTE, null);
    return texture;
  }

  /** Set the blurred-from point (avatar position in metres). */
  setFocus(x, y, z) {
    this.focus[0] = x;
    this.focus[1] = y;
    this.focus[2] = z;
  }

  /** Give the renderer the streaming world (live chunks and heightfield). */
  setWorld(world) {
    this.world = world;
    this.atlasX0 = null;
    this.atlasZ0 = null;
    this.atlasKeys = '';
    this.atlasUploaded.clear();
    this.farCentreX = null;
    this.farCentreZ = null;
  }

  /** Set the avatar 1 cm voxel volume to draw, or null to hide it. */
  setAvatarVolume(volume) {
    this.avatarVolume = volume && volume.count > 0 ? volume : null;
  }

  /** Upload any live chunks that are new since the last frame. */
  #uploadAtlas(world) {
    const gl = this.gl;
    const live = world.liveBoundsCells();
    const keys = [...world.chunks.keys()].sort().join('|');
    const keysChanged = keys !== this.atlasKeys;
    const originChanged = live.x0 !== this.atlasX0 || live.z0 !== this.atlasZ0;
    if (!keysChanged && !originChanged) return;
    this.atlasKeys = keys;
    if (originChanged) {
      this.atlasX0 = live.x0;
      this.atlasZ0 = live.z0;
      this.atlasUploaded.clear();
      gl.bindTexture(gl.TEXTURE_2D, this.atlasHeight);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ATLAS_CELLS, ATLAS_CELLS, gl.RED, gl.UNSIGNED_BYTE, this.atlasZeroHeight);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasColour);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ATLAS_CELLS, ATLAS_CELLS, gl.RGBA, gl.UNSIGNED_BYTE, this.atlasZeroColour);
    }
    const area = CHUNK_CELLS * CHUNK_CELLS;
    const heightStage = this.chunkHeightStage;
    const colourStage = this.chunkColourStage;
    for (const [key, chunk] of world.chunks) {
      if (this.atlasUploaded.has(key)) continue;
      const lx = chunk.ox - this.atlasX0;
      const lz = chunk.oz - this.atlasZ0;
      if (lx < 0 || lz < 0 || lx + CHUNK_CELLS > ATLAS_CELLS || lz + CHUNK_CELLS > ATLAS_CELLS) continue;
      const height = chunk.height;
      const r = chunk.colourR, g = chunk.colourG, b = chunk.colourB, bright = chunk.brightness;
      for (let i = 0; i < area; i++) {
        heightStage[i] = height[i] > 0 ? (height[i] > 255 ? 255 : height[i]) : 0;
        const at = i * 4;
        colourStage[at] = r[i];
        colourStage[at + 1] = g[i];
        colourStage[at + 2] = b[i];
        colourStage[at + 3] = bright[i];
      }
      gl.bindTexture(gl.TEXTURE_2D, this.atlasHeight);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, lx, lz, CHUNK_CELLS, CHUNK_CELLS, gl.RED, gl.UNSIGNED_BYTE, heightStage);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasColour);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, lx, lz, CHUNK_CELLS, CHUNK_CELLS, gl.RGBA, gl.UNSIGNED_BYTE, colourStage);
      this.atlasUploaded.add(key);
    }
    // Mip levels give the S x S node averages for the splat shader.
    gl.bindTexture(gl.TEXTURE_2D, this.atlasHeight);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasColour);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  /** Rebuild the far height grid when the focus moves a few metres. */
  #updateFarHeight(world) {
    const fx = this.focus[0];
    const fz = this.focus[2];
    if (this.farCentreX !== null
      && Math.abs(fx - this.farCentreX) < 4
      && Math.abs(fz - this.farCentreZ) < 4) return;
    this.farCentreX = fx;
    this.farCentreZ = fz;
    const span = FAR_TEX * FAR_STEP_CELLS;
    const focusCellX = Math.round(fx / BOXEL_METRES);
    const focusCellZ = Math.round(fz / BOXEL_METRES);
    // Align the grid to the step so heights stay put while walking.
    this.farX0 = Math.round((focusCellX - span / 2) / FAR_STEP_CELLS) * FAR_STEP_CELLS;
    this.farZ0 = Math.round((focusCellZ - span / 2) / FAR_STEP_CELLS) * FAR_STEP_CELLS;
    const data = this.farData;
    const colours = this.farColourData;
    for (let tz = 0; tz < FAR_TEX; tz++) {
      const iz = this.farZ0 + Math.floor((tz + 0.5) * FAR_STEP_CELLS);
      const row = tz * FAR_TEX;
      for (let tx = 0; tx < FAR_TEX; tx++) {
        const ix = this.farX0 + Math.floor((tx + 0.5) * FAR_STEP_CELLS);
        const h = heightAt(ix, iz);
        data[row + tx] = h > 0 ? h : 0;
        const surface = surfaceColourAt(ix, iz, h);
        const at = (row + tx) * 4;
        colours[at] = (surface >> 16) & 255;
        colours[at + 1] = (surface >> 8) & 255;
        colours[at + 2] = surface & 255;
        colours[at + 3] = brightnessAt(ix, iz);
      }
    }
    const gl = this.gl;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.bindTexture(gl.TEXTURE_2D, this.farHeight);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, FAR_TEX, FAR_TEX, 0, gl.RED, gl.UNSIGNED_BYTE, data);
    gl.bindTexture(gl.TEXTURE_2D, this.farColour);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, FAR_TEX, FAR_TEX, 0, gl.RGBA, gl.UNSIGNED_BYTE, colours);
  }

  /** Upload the avatar volume when it changed size or position. */
  #uploadAvatar(volume) {
    if (!volume) return;
    const gl = this.gl;
    const { nx, ny, nz, data } = volume;
    if (nx <= 0 || ny <= 0 || nz <= 0) return;
    const bytes = nx * ny * nz * 4;
    gl.bindTexture(gl.TEXTURE_3D, this.avatarTexture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (this.avatarDims[0] !== nx || this.avatarDims[1] !== ny || this.avatarDims[2] !== nz) {
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, nx, ny, nz, 0, gl.RGBA, gl.UNSIGNED_BYTE, data.subarray(0, bytes));
      this.avatarDims = [nx, ny, nz];
    } else {
      gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, nx, ny, nz, gl.RGBA, gl.UNSIGNED_BYTE, data.subarray(0, bytes));
    }
  }

  /** Draw one frame for the camera and viewport. */
  render(camera, viewport) {
    const gl = this.gl;
    const canvas = viewport.canvas;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);

    const world = this.world;
    if (world) {
      this.#uploadAtlas(world);
      this.#updateFarHeight(world);
    }
    const volume = this.avatarVolume;
    if (volume) this.#uploadAvatar(volume);

    const look = splatLook;
    const matrix = camera.viewProjection(viewport.aspect);
    const invMatrix = invert4(matrix);
    const eye = camera.eye || [0, 0, 0];
    const screenScale = viewport.pixelRatio * viewport.renderScale;
    const pixelScale = canvas.height / (2 * Math.tan(camera.fovY / 2));
    const hazeNear = Math.min(look.hazeNear, look.hazeFar - 1);
    const blurStart = Math.min(look.blurStart, look.blurEnd - 1);
    const live = world ? world.liveBoundsCells() : { x0: 0, z0: 0, x1: 0, z1: 0 };
    const farSpan = FAR_TEX * FAR_STEP_CELLS;

    gl.useProgram(this.program);
    const u = this.uniforms;
    gl.uniformMatrix4fv(u.uInvViewProjection, false, invMatrix);
    gl.uniformMatrix4fv(u.uViewProjection, false, matrix);
    gl.uniform3f(u.uEye, eye[0], eye[1], eye[2]);
    gl.uniform3f(u.uFocus, this.focus[0], this.focus[1], this.focus[2]);
    gl.uniform2f(u.uResolution, canvas.width, canvas.height);
    gl.uniform1f(u.uPixelScale, pixelScale);
    gl.uniform1f(u.uBoxel, BOXEL_METRES);
    gl.uniform3f(u.uHaze, HAZE[0], HAZE[1], HAZE[2]);
    gl.uniform4f(u.uLiveRect, live.x0, live.z0, live.x1, live.z1);
    gl.uniform4f(u.uFarRect, this.farX0, this.farZ0, farSpan, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasHeight);
    gl.uniform1i(u.uAtlasHeight, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasColour);
    gl.uniform1i(u.uAtlasColour, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.farHeight);
    gl.uniform1i(u.uFarHeight, 2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.farColour);
    gl.uniform1i(u.uFarColour, 3);

    gl.uniform1f(u.uTargetNear, Math.max(1, look.lodSize) * screenScale);
    gl.uniform1f(u.uFarBlur, look.farBlur);
    gl.uniform1f(u.uBlurStart, blurStart);
    gl.uniform1f(u.uBlurEnd, Math.max(1, look.blurEnd));
    gl.uniform1f(u.uBlurAmount, 0.25 * Math.max(0, Math.min(1, look.blur)));
    gl.uniform1f(u.uSpread, look.spread);
    gl.uniform1f(u.uMode, look.mode === 'fixed' ? 0 : 1);
    gl.uniform1f(u.uFixedSize, look.size * screenScale);
    gl.uniform1f(u.uMinPoint, look.minSize * screenScale);
    gl.uniform1f(u.uMaxPoint, look.maxSize * screenScale);
    gl.uniform1f(u.uFalloff, look.falloff === 'bell' ? 0 : look.falloff === 'fade' ? 1 : 2);
    gl.uniform1f(u.uSoftness, Math.max(0, Math.min(1, look.softness)));
    gl.uniform1f(u.uHazeNear, hazeNear);
    gl.uniform1f(u.uHazeFar, look.hazeFar);
    gl.uniform1f(u.uAddBlend, look.blend === 'add' ? 1 : 0);
    gl.uniform1f(u.uFocusNear, Math.max(0, Math.min(look.focusNear, look.focusFar - 0.5)));
    gl.uniform1f(u.uFocusFar, Math.max(1, look.focusFar));
    gl.uniform1f(u.uFocusEdge, Math.max(0.5, look.focusEdge));
    gl.uniform1f(u.uFocusSpread, Math.max(0, look.focusSpread));

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (volume) {
      const rect = this.#avatarRect(matrix, volume);
      if (rect) {
        const a = this.avatarUniforms;
        gl.useProgram(this.avatarProgram);
        gl.uniform4f(a.uRect, rect[0], rect[1], rect[2], rect[3]);
        gl.uniformMatrix4fv(a.uInvViewProjection, false, invMatrix);
        gl.uniformMatrix4fv(a.uViewProjection, false, matrix);
        gl.uniform3f(a.uEye, eye[0], eye[1], eye[2]);
        gl.uniform2f(a.uResolution, canvas.width, canvas.height);
        gl.uniform1f(a.uPixelScale, pixelScale);
        gl.uniform1f(a.uSpread, look.spread);
        gl.uniform1f(a.uMode, look.mode === 'fixed' ? 0 : 1);
        gl.uniform1f(a.uFixedSize, look.size * screenScale);
        gl.uniform1f(a.uMinPoint, look.minSize * screenScale);
        gl.uniform1f(a.uMaxPoint, look.maxSize * screenScale);
        gl.uniform1f(a.uFalloff, look.falloff === 'bell' ? 0 : look.falloff === 'fade' ? 1 : 2);
        gl.uniform1f(a.uSoftness, Math.max(0, Math.min(1, look.softness)));
        gl.uniform3f(a.uAvatarOrigin, volume.ox, volume.oy, volume.oz);
        gl.uniform3f(a.uAvatarDims, volume.nx, volume.ny, volume.nz);
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_3D, this.avatarTexture);
        gl.uniform1i(a.uAvatar, 4);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, look.blend === 'add' ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.disable(gl.BLEND);
      }
    }
    gl.bindVertexArray(null);
  }

  /** Screen-space NDC rectangle around the avatar volume, or null if off screen. */
  #avatarRect(matrix, volume) {
    const minX = volume.ox * 0.01, minY = volume.oy * 0.01, minZ = volume.oz * 0.01;
    const maxX = (volume.ox + volume.nx) * 0.01;
    const maxY = (volume.oy + volume.ny) * 0.01;
    const maxZ = (volume.oz + volume.nz) * 0.01;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let c = 0; c < 8; c++) {
      const x = c & 1 ? maxX : minX;
      const y = c & 2 ? maxY : minY;
      const z = c & 4 ? maxZ : minZ;
      const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
      if (w <= 0.01) return [-1, -1, 1, 1];
      const px = (matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) / w;
      const py = (matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) / w;
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
      if (py < y0) y0 = py;
      if (py > y1) y1 = py;
    }
    const margin = 0.04;
    x0 = Math.max(-1, x0 - margin);
    y0 = Math.max(-1, y0 - margin);
    x1 = Math.min(1, x1 + margin);
    y1 = Math.min(1, y1 + margin);
    if (x0 >= x1 || y0 >= y1) return null;
    return [x0, y0, x1, y1];
  }
}
