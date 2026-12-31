/**
 * SplatLook — every look knob for the boxel splats, in one live object.
 *
 * Play with it in two ways:
 *   - in the browser console: splatLook.spread = 1.8; splatLook.lodSize = 5;
 *   - in the page address:    ?spread=1.8&lodSize=5&falloff=fade
 *
 * mode:     'projected' dot = spread x splat footprint on screen (a leaf is
 *                       1 boxel, an averaged quadtree node is its width)
 *           'fixed'     dot = size CSS px at every distance
 * size:     dot diameter on screen in CSS px, for 'fixed'
 * spread:   dot diameter in footprints, for 'projected' (1 = dots just touch)
 * minSize, maxSize: screen px clamps for the dot
 * lodSize:  target screen size (CSS px) of a quadtree node right at the
 *           avatar; bigger nodes are split into their four children, smaller
 *           ones draw as one splat. Small values mean dense, sharp splats
 *           near the avatar
 * farBlur:  how much the node target grows with distance from the avatar;
 *           2 = nodes may grow to 3x lodSize at blurEnd, so far terrain is
 *           fewer, bigger averaged splats
 * hazeNear, hazeFar: distance in metres where aerial haze starts and ends;
 *           at hazeFar the ground colour is the haze (sky) colour
 * blurStart, blurEnd: distance in metres from the avatar where the
 *           continuous splat blur starts and reaches full strength
 * blur:     cumulative splat blur strength, 0..1; each merged splat level
 *           adds blur on top of the nearer levels, so blur builds up with
 *           distance with no hard edge
 * focusNear, focusFar: distance in metres from the avatar where the live
 *           preload detail is sharp and where it has fully dithered into
 *           the blurred far grid
 * focusEdge: width in metres inside the preload border where the detail has
 *           fully dithered into the blurred far grid, so nothing pops when
 *           the preload moves
 * focusSpread: extra splat diameter at full focus, 0..1; focused dots grow
 *           so the close ground stays closed with no gaps between dots
 * falloff:  'bell' (dense centre, soft rim), 'fade' (even fade), 'flat' (hard disc)
 * softness: 0 = hard edge, 1 = full falloff
 * blend:    'mix' (normal) or 'add' (glow)
 * dots:     kept for old links; the splat shader draws one dot per splat
 * sort:     kept for old links; the splat shader resolves depth per pixel
 */
export const SPLAT_LOOK = {
  mode: 'projected',
  size: 4,
  spread: 3,
  minSize: 3,
  maxSize: 48,
  lodSize: 3.5,
  farBlur: 2,
  hazeNear: 20,
  hazeFar: 64,
  blurStart: 1,
  blurEnd: 64,
  blur: 1,
  focusNear: 2,
  focusFar: 8,
  focusEdge: 3,
  focusSpread: 0.8,
  falloff: 'bell',
  softness: 1,
  blend: 'mix',
  dots: 1,
  sort: true
};

export const splatLook = { ...SPLAT_LOOK };

const toNumber = (value, fallback) => {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const toBool = (value, fallback) => {
  if (value == null || value === '') return fallback;
  return !['0', 'false', 'off', 'no'].includes(String(value).toLowerCase());
};

/** Apply look settings from a query string (for example location.search). */
export function applySplatLook(query) {
  const params = new URLSearchParams(query ?? '');
  if (params.has('mode')) {
    const mode = params.get('mode');
    if (mode === 'fixed' || mode === 'projected') splatLook.mode = mode;
  }
  splatLook.size = toNumber(params.get('size'), splatLook.size);
  splatLook.spread = toNumber(params.get('spread'), splatLook.spread);
  splatLook.minSize = toNumber(params.get('minSize'), splatLook.minSize);
  splatLook.maxSize = toNumber(params.get('maxSize'), splatLook.maxSize);
  splatLook.lodSize = toNumber(params.get('lodSize'), splatLook.lodSize);
  splatLook.farBlur = Math.max(0, toNumber(params.get('farBlur'), splatLook.farBlur));
  splatLook.hazeNear = Math.max(0, toNumber(params.get('hazeNear'), splatLook.hazeNear));
  splatLook.hazeFar = Math.max(1, toNumber(params.get('hazeFar'), splatLook.hazeFar));
  splatLook.blurStart = Math.max(0, toNumber(params.get('blurStart'), splatLook.blurStart));
  splatLook.blurEnd = Math.max(1, toNumber(params.get('blurEnd'), splatLook.blurEnd));
  splatLook.blur = Math.max(0, Math.min(1, toNumber(params.get('blur'), splatLook.blur)));
  splatLook.focusNear = Math.max(0, toNumber(params.get('focusNear'), splatLook.focusNear));
  splatLook.focusFar = Math.max(1, toNumber(params.get('focusFar'), splatLook.focusFar));
  splatLook.focusEdge = Math.max(0.5, toNumber(params.get('focusEdge'), splatLook.focusEdge));
  splatLook.focusSpread = Math.max(0, toNumber(params.get('focusSpread'), splatLook.focusSpread));
  if (params.has('falloff')) {
    const falloff = params.get('falloff');
    if (['bell', 'fade', 'flat'].includes(falloff)) splatLook.falloff = falloff;
  }
  splatLook.softness = Math.max(0, Math.min(1, toNumber(params.get('softness'), splatLook.softness)));
  if (params.has('blend')) {
    const blend = params.get('blend');
    if (blend === 'mix' || blend === 'add') splatLook.blend = blend;
  }
  splatLook.dots = toNumber(params.get('dots'), splatLook.dots) === 3 ? 3 : 1;
  splatLook.sort = toBool(params.get('sort'), splatLook.sort);
  return splatLook;
}

if (globalThis.location) applySplatLook(globalThis.location.search);
if (globalThis.window) globalThis.window.splatLook = splatLook;
