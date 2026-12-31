/**
 * SplatLook — every look knob for the boxel splats, in one live object.
 *
 * Play with it in two ways:
 *   - in the browser console: splatLook.size = 6; splatLook.dots = 3;
 *   - in the page address:    ?mode=fixed&size=4&lod=6,12,20&dots=3
 *
 * mode:     'projected' dot = spread x boxel projected on screen (grows near)
 *           'fixed'     dot = size CSS px at every distance
 * size:     dot diameter on screen in CSS px, for 'fixed'
 * spread:   dot diameter in boxels, for 'projected' (3 = the old blobs)
 * minSize, maxSize: screen px clamps for the dot
 * falloff:  'bell' (dense centre, soft rim), 'fade' (even fade), 'flat' (hard disc)
 * softness: 0 = hard edge, 1 = full falloff
 * blend:    'mix' (normal) or 'add' (glow)
 * lod:      [d1, d2, d3] metres; beyond each cut draw every 2nd, 4th, 8th
 *           column (x and z). Empty list = no thinning.
 * dots:     1 (one dot per boxel) or 3 (three camera-facing face dots)
 * sort:     true = draw far to near (terrain blocks and avatar splats)
 */
export const SPLAT_LOOK = {
  mode: 'projected',
  size: 4,
  spread: 3,
  minSize: 3,
  maxSize: 36,
  falloff: 'bell',
  softness: 1,
  blend: 'mix',
  lod: [],
  dots: 1,
  sort: true
};

export const splatLook = { ...SPLAT_LOOK, lod: [...SPLAT_LOOK.lod] };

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
  if (params.has('falloff')) {
    const falloff = params.get('falloff');
    if (['bell', 'fade', 'flat'].includes(falloff)) splatLook.falloff = falloff;
  }
  splatLook.softness = Math.max(0, Math.min(1, toNumber(params.get('softness'), splatLook.softness)));
  if (params.has('blend')) {
    const blend = params.get('blend');
    if (blend === 'mix' || blend === 'add') splatLook.blend = blend;
  }
  if (params.has('lod')) {
    const raw = params.get('lod').trim();
    splatLook.lod = raw === ''
      ? []
      : raw.split(',').map(Number).filter(Number.isFinite).slice(0, 3);
  }
  splatLook.dots = toNumber(params.get('dots'), splatLook.dots) === 3 ? 3 : 1;
  splatLook.sort = toBool(params.get('sort'), splatLook.sort);
  return splatLook;
}

if (globalThis.location) applySplatLook(globalThis.location.search);
if (globalThis.window) globalThis.window.splatLook = splatLook;
