/**
 * ObjectShaders.js — GLSL source for static model objects (GLB voxel
 * volumes). Same splat look and ray walk as the avatar pass, but the volume
 * has its own cell size (cellCm) and the fragment writes depth so terrain in
 * front of the object hides it.
 */
export const OBJECT_FRAGMENT_SHADER = `#version 300 es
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
uniform highp sampler3D uAvatar; // RGBA8: colour + occupied flag, one cell per texel
uniform vec3 uAvatarOrigin;      // volume origin in 1 cm cells
uniform vec3 uAvatarDims;        // volume dims in cells
uniform float uCellCm;           // cell size in cm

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
  float cs = max(1.0, uCellCm);
  vec3 originC = uAvatarOrigin;
  vec3 boxMin = originC;
  vec3 boxMax = originC + uAvatarDims * cs;
  vec3 invDc = vec3(
    abs(dc.x) > 1e-6 ? 1.0 / dc.x : 1e20,
    abs(dc.y) > 1e-6 ? 1.0 / dc.y : 1e20,
    abs(dc.z) > 1e-6 ? 1.0 / dc.z : 1e20
  );
  vec3 ta = (boxMin - oc) * invDc;
  vec3 tb = (boxMax - oc) * invDc;
  vec3 tminv = min(ta, tb);
  vec3 tmaxv = max(ta, tb);
  float tA0 = max(max(tminv.x, tminv.y), max(tminv.z, 0.02));
  float tA1 = min(min(tmaxv.x, tmaxv.y), tmaxv.z);
  if (tA1 > tA0 && tA0 < 1e6) {
    ivec3 dimsI = ivec3(uAvatarDims);
    ivec3 lo = ivec3(0);
    ivec3 hi = dimsI - ivec3(1);
    float t = tA0 + 1e-3;
    vec3 pos = oc + dc * t;
    ivec3 cell = clamp(ivec3(floor((pos - originC) / cs)), lo, hi);
    ivec3 stepI = ivec3(dc.x > 0.0 ? 1 : -1, dc.y > 0.0 ? 1 : -1, dc.z > 0.0 ? 1 : -1);
    vec3 tDelta = vec3(
      abs(dc.x) > 1e-6 ? abs(cs / dc.x) : 1e20,
      abs(dc.y) > 1e-6 ? abs(cs / dc.y) : 1e20,
      abs(dc.z) > 1e-6 ? abs(cs / dc.z) : 1e20
    );
    vec3 tMax = vec3(
      abs(dc.x) > 1e-6 ? ((dc.x > 0.0 ? float(cell.x + 1) : float(cell.x)) * cs + originC.x - oc.x) * invDc.x : 1e20,
      abs(dc.y) > 1e-6 ? ((dc.y > 0.0 ? float(cell.y + 1) : float(cell.y)) * cs + originC.y - oc.y) * invDc.y : 1e20,
      abs(dc.z) > 1e-6 ? ((dc.z > 0.0 ? float(cell.z + 1) : float(cell.z)) * cs + originC.z - oc.z) * invDc.z : 1e20
    );
    for (int i = 0; i < 512; i++) {
      if (t > tA1) break;
      if (any(lessThan(cell, lo)) || any(greaterThan(cell, hi))) break;
      vec4 vox = texelFetch(uAvatar, cell, 0);
      if (vox.a > 0.0) {
        vec3 centreM = (originC + (vec3(cell) + 0.5) * cs) * 0.01;
        vec4 clip = uViewProjection * vec4(centreM, 1.0);
        if (clip.w > 0.001) {
          vec2 screen = (clip.xy / clip.w * 0.5 + 0.5) * uResolution;
          vec2 delta = gl_FragCoord.xy - screen;
          float diameter = uMode < 0.5
            ? uFixedSize
            : uPixelScale * (cs * 0.01) * uSpread / max(t, 0.01);
          diameter = clamp(diameter, uMinPoint, uMaxPoint);
          float radius = max(0.5 * diameter, 0.25);
          float r2 = dot(delta, delta) / (radius * radius);
          // One cell per ray draws the dot, like the avatar.
          float density = clamp(splatDensity(r2) * 2.2, 0.0, 1.0);
          if (density > 0.0) {
            gl_FragDepth = clamp((clip.z / clip.w) * 0.5 + 0.5, 0.0, 1.0);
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
