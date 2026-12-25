import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLANCK_METRES,
  LOD_LEVELS, LOD_LEVEL_METRES, VIEW_METRES, BLUR_METRES, HAZE_START_METRES, HAZE_METRES, FRAME_MAX_DT,
  HEIGHT_MAP_TEXELS, HEIGHT_MAP_TEXEL_METRES, HEIGHT_MAP_METRES, HEIGHT_MAP_REBAKE_METRES,
  HEIGHT_MAP_LOW_METRES, HEIGHT_MAP_HIGH_METRES, HEIGHT_MAP_SPAN_METRES, HEIGHT_MAP_LEVELS,
  SOIL_DEPTH_METRES, ROCK_DEPTH_METRES, SOIL_DEPTH, ROCK_DEPTH,
  GRASS_COLOR, GRASS_DRY_COLOR, GRASS_LUSH_COLOR, SOIL_COLOR, STONE_COLOR, ROCK_COLOR,
  SAND_COLOR, SNOW_COLOR, GRAVEL_COLOR, MUD_COLOR, MOSS_COLOR, SWAMP_MUD_COLOR, SWAMP_MOSS_COLOR, PLACE_COLOR,
  AIR, SOIL, GRASS, STONE, ROCK, SAND, SNOW, GRASS_DRY, GRASS_LUSH, GRAVEL, MUD, MOSS, SWAMP_MUD, SWAMP_MOSS,
  MAX_COLOR, materialColor, colorRgb,
  SLOPE_SAMPLE_METRES, BIOME_SLOTS, TONE_PATCH_DRY, TONE_PATCH_LUSH,
  SWAMP_X, SWAMP_Z, SWAMP_RADIUS_METRES, SWAMP_EDGE_METRES, SWAMP_LEVEL_METRES, SWAMP_RELIEF_METRES, SWAMP_MUD_HEIGHT,
  BRUSH_MAX, EDIT_BOX_CAPACITY, HOME_YAW, HOME_PITCH, HOME_X, HOME_Z,
  SEA_LEVEL_METRES, WORLD_FLOOR_METRES, WORLD_TOP_METRES, WATER_COLOR,
  HAZE_COLOR, HAZE_NIGHT_COLOR, SKY_HORIZON_DAY, SKY_ZENITH_DAY, SUNSET_GLOW_COLOR, SUN_COLOR, MOON_COLOR,
  GRAIN_BRIGHTNESS, ROCK_BLOTCH_BASE, ROCK_BLOTCH_SWING, ROCK_BLOTCH_FREQUENCY, ROCK_BLOTCH_SHIFT_X, ROCK_BLOTCH_SHIFT_Z,
  SEA_SHALLOW_COLOR, SEA_DEPTH_METRES, UNDERWATER_TINT, HILL_LIGHT_DAY_SUN,
  MARCH_STEPS, PROBE_STEPS, PROBE_CLEARANCE_CELLS, PROBE_STEP_CELLS,
  CAMERA_FOV_DEGREES, DISPLAY_ASPECT, SCREEN_SIZES, SAMPLING_SIZES, SCREEN_SIZE_DEFAULT, SAMPLING_SIZE_DEFAULT,
  HEIGHT_MAP_CHECK_TOLERANCE_METRES
} from '../../src/engine/boxel/boxel-spec.js';
import {
  DEFAULT_FIELD, heightAt, fieldHeightBoxels, fieldSurfaceAt, fieldSurfaceMaterial,
  fieldColorAt, fieldSolidAt, fieldColumnTop, fieldColumnTopMetres, fieldGlsl,
  fieldSeaLevelBoxels, fieldSeaAt, fieldSeaDepthMetres
} from '../../src/engine/boxel/terrain-field.js';
import {BoxelEdits, Mixel} from '../../src/engine/boxel/boxel-edits.js';
import {BoxelWorld} from '../../src/engine/boxel/boxel-world.js';
import {BoxelPlayer} from '../../src/engine/boxel/boxel-player.js';
import * as boxelRendererModule from '../../src/game/boxel-renderer.js';

const {boxelFragmentSource} = boxelRendererModule;

test('one Planck is a 1 cm atomic volume', () => {
  assert.equal(PLANCK_METRES, 0.01, 'the Planck cube is 1 cm on each edge, 100 to a metre');
  assert.ok(Number.isInteger(LOD_LEVELS) && LOD_LEVELS > 0, 'the number of LOD levels is a positive whole number');
  assert.ok(LOD_LEVEL_METRES > 0, 'each level of detail covers a positive distance band');
  assert.equal(VIEW_METRES, LOD_LEVELS * LOD_LEVEL_METRES, 'the view is the LOD bands end to end');
  assert.equal(Math.ceil(VIEW_METRES / LOD_LEVEL_METRES), LOD_LEVELS, 'the LOD bands fill the view');
  assert.ok(BLUR_METRES > 0, 'blur starts at a positive distance');
  assert.ok(BLUR_METRES < VIEW_METRES, 'blur starts before the view edge');
  assert.ok(FRAME_MAX_DT > 0 && FRAME_MAX_DT <= 0.1, 'one frame step is capped so a pause cannot cause a huge catch-up');
});

test('distance blur and aerial haze are normalized lerps from the distance constants', () => {
  const src = boxelFragmentSource(DEFAULT_FIELD);
  assert.ok(src.includes('float pixelBlur(float t) {') && src.includes('return smoothstep(BLUR, VIEW, t);'), 'blur grows from BLUR to VIEW');
  assert.ok(src.includes(`const int LEVELS = ${LOD_LEVELS};`), 'LOD level count comes from the spec constant');
  assert.ok(src.includes(`const float LOD_STEP = ${LOD_LEVEL_METRES.toFixed(2)};`), 'LOD band length comes from the spec constant');
  assert.ok(src.includes('int lodLevel(float t) {') && src.includes('return clamp(int(floor(t / LOD_STEP)), 0, LEVELS - 1);'), 'each LOD level covers one fixed LOD_STEP band of distance');
  assert.ok(src.includes(`const float VIEW = ${VIEW_METRES.toFixed(1)};`));
  assert.ok(src.includes(`const float BLUR = ${BLUR_METRES.toFixed(1)};`));
  assert.ok(src.includes(`const float HAZE_START = ${HAZE_START_METRES.toFixed(1)};`));
  assert.ok(src.includes(`const float HAZE_END = ${HAZE_METRES.toFixed(1)};`));
  assert.ok(HAZE_START_METRES > 0 && HAZE_START_METRES < HAZE_METRES && HAZE_METRES <= VIEW_METRES, 'haze runs from its start to its end, no later than the view edge');
  assert.ok(HAZE_START_METRES >= BLUR_METRES, 'haze starts no earlier than the distance blur');
  assert.ok(VIEW_METRES - HAZE_METRES > 0 && VIEW_METRES - HAZE_METRES <= 4, 'haze completes just before the view edge');
  assert.ok(src.includes('float hazeAmount(float t) {') && src.includes('return clamp((t - HAZE_START) / (HAZE_END - HAZE_START), 0.0, 1.0);'), 'haze amount is normalized to 0..1 between its two distance constants');
  assert.ok(src.includes('c = mix(c, hz, hazeAmount(hit.t));'), 'terrain lerps into haze by the normalized amount');
  assert.ok(src.includes('c = mix(wc, hz, hazeAmount(tBox));'), 'water and sand lerp into haze by the normalized amount');
  assert.ok(src.includes('float gfade = 1.0 - pixelBlur(hit.t);'), 'grain fades out by full blur');
  assert.ok(src.includes('outColor = vec4(c, 1.0);'), 'the single pass writes opaque colour straight to the canvas');
  assert.ok(!src.includes('uScene') && !src.includes('blurMask'), 'no offscreen screen-space filter pass');
  assert.equal(boxelRendererModule.boxelBlurFragmentSource, undefined, 'the screen-space blur pass is gone');
});

test('shader look, sky, march and renderer constants come from the spec', () => {
  const src = boxelFragmentSource(DEFAULT_FIELD);
  const vec3 = c => `vec3(${c.map(v => v.toFixed(3)).join(', ')})`;
  const f = v => v.toFixed(3);
  assert.ok(src.includes(`const vec3 HAZE = ${vec3(HAZE_COLOR)};`));
  assert.ok(src.includes(`const vec3 HAZE_NIGHT = ${vec3(HAZE_NIGHT_COLOR)};`));
  assert.ok(src.includes(`const vec3 SKY_HORIZON_DAY = ${vec3(SKY_HORIZON_DAY)};`) && src.includes(`const vec3 SKY_ZENITH_DAY = ${vec3(SKY_ZENITH_DAY)};`));
  assert.ok(src.includes(`const vec3 SUNSET_GLOW = ${vec3(SUNSET_GLOW_COLOR)};`) && src.includes(`const vec3 SUN_COLOR = ${vec3(SUN_COLOR)};`) && src.includes(`const vec3 MOON_COLOR = ${vec3(MOON_COLOR)};`));
  assert.ok(src.includes(`const vec3 SEA_SHALLOW_COLOR = ${vec3(SEA_SHALLOW_COLOR)};`) && src.includes(`const vec3 UNDERWATER_TINT = ${vec3(UNDERWATER_TINT)};`));
  assert.ok(src.includes(`const float GRAIN_BRIGHTNESS = ${f(GRAIN_BRIGHTNESS)};`));
  assert.ok(src.includes(`const float ROCK_BLOTCH_BASE = ${f(ROCK_BLOTCH_BASE)};`) && src.includes(`const float ROCK_BLOTCH_SWING = ${f(ROCK_BLOTCH_SWING)};`) && src.includes(`const float ROCK_BLOTCH_FREQUENCY = ${f(ROCK_BLOTCH_FREQUENCY)};`) && src.includes(`const vec2 ROCK_BLOTCH_SHIFT = vec2(${f(ROCK_BLOTCH_SHIFT_X)}, ${f(ROCK_BLOTCH_SHIFT_Z)});`));
  assert.ok(src.includes(`const float SEA_DEPTH_METRES = ${f(SEA_DEPTH_METRES)};`) && src.includes(`const float HILL_LIGHT_DAY_SUN = ${f(HILL_LIGHT_DAY_SUN)};`));
  assert.ok(src.includes(`const int MARCH_STEPS = ${MARCH_STEPS};`) && src.includes(`const int PROBE_STEPS = ${PROBE_STEPS};`));
  assert.ok(src.includes(`const float PROBE_CLEARANCE = ${f(PROBE_CLEARANCE_CELLS)};`) && src.includes(`const float PROBE_MIN_STEP = ${f(PROBE_STEP_CELLS)};`));
  assert.ok(src.includes('for (int i = 0; i < MARCH_STEPS; i++) {') && src.includes('for (int i = 0; i < PROBE_STEPS; i++) {'), 'march and probe loops use the spec step caps');
  assert.ok(CAMERA_FOV_DEGREES > 0 && HEIGHT_MAP_CHECK_TOLERANCE_METRES > 0, 'renderer tuning constants are valid');
  assert.equal(DISPLAY_ASPECT, 2, 'the display frame is 2:1 long:short and turns with the screen orientation');
  for (const list of [SCREEN_SIZES, SAMPLING_SIZES]) {
    assert.ok(list.length > 1, 'there are several direct resolution presets');
    for (const w of list) {
      assert.ok(Number.isInteger(w) && w > 0, 'resolution widths are whole pixels');
      assert.ok(Number.isInteger(w / DISPLAY_ASPECT), 'every preset has a whole 2:1 height');
    }
  }
  assert.ok(SCREEN_SIZE_DEFAULT >= 0 && SCREEN_SIZE_DEFAULT < SCREEN_SIZES.length, 'the default screen preset exists');
  assert.ok(SAMPLING_SIZE_DEFAULT >= 0 && SAMPLING_SIZE_DEFAULT < SAMPLING_SIZES.length, 'the default sampling preset exists');
  assert.ok(SAMPLING_SIZES[SAMPLING_SIZE_DEFAULT] <= SCREEN_SIZES[SCREEN_SIZE_DEFAULT], 'the default sampling buffer is no larger than the default screen');
});

test('the camera height map covers the view and the shader samples it with an analytic fallback', () => {
  assert.equal(HEIGHT_MAP_TEXEL_METRES, HEIGHT_MAP_METRES / HEIGHT_MAP_TEXELS, 'texel edge is the map side split into texels');
  assert.equal(HEIGHT_MAP_TEXELS * HEIGHT_MAP_TEXEL_METRES, HEIGHT_MAP_METRES, 'map side is texels times texel edge');
  assert.ok(HEIGHT_MAP_METRES > VIEW_METRES, 'the height map side follows the view');
  assert.ok(HEIGHT_MAP_METRES / 2 > VIEW_METRES + HEIGHT_MAP_REBAKE_METRES / 2 + SLOPE_SAMPLE_METRES,
    'half the map covers the view, half a re-bake snap and one gradient sample');
  assert.ok(HEIGHT_MAP_LOW_METRES < WORLD_FLOOR_METRES, 'height encoding reaches below the world floor');
  assert.ok(HEIGHT_MAP_HIGH_METRES > WORLD_TOP_METRES, 'height encoding reaches above the world top');
  assert.equal(HEIGHT_MAP_SPAN_METRES, HEIGHT_MAP_HIGH_METRES - HEIGHT_MAP_LOW_METRES);
  assert.ok(HEIGHT_MAP_SPAN_METRES / (HEIGHT_MAP_LEVELS - 1) < HEIGHT_MAP_TEXEL_METRES / 16,
    '16-bit height steps are far finer than a texel edge');
  const src = boxelFragmentSource(DEFAULT_FIELD);
  assert.ok(src.includes('uniform highp sampler2D uHeightMap;'));
  assert.ok(src.includes('float heightDecode(vec2 hiLo) {'), 'packed height bytes decode to metres');
  assert.ok(src.includes(`const float HM_TEXELS = ${Number(HEIGHT_MAP_TEXELS).toFixed(1)};`));
  assert.ok(src.includes(`const float HM_LOW = ${Number(HEIGHT_MAP_LOW_METRES).toFixed(2)};`));
  assert.ok(src.includes(`const float HM_SPAN = ${Number(HEIGHT_MAP_SPAN_METRES).toFixed(2)};`));
  assert.ok(src.includes('float heightAt(vec2 p) {'));
  assert.ok(src.includes('if (uMapReady == 0) return terrainHeight(p);'), 'analytic curve is the fallback');
  assert.ok(src.includes('if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return terrainHeight(p);'), 'outside the map uses the analytic curve');
  assert.ok(src.includes('texelFetch(uHeightMap, a, 0).rg'), 'the map is fetched as plain RGBA8 texels, with no float filter');
  assert.ok(src.includes('return mix(mix(h00, h10, w.x), mix(h01, h11, w.x), w.y);'), 'heightAt filters the four nearest texels by hand');
  assert.ok(!src.includes('texture(uHeightMap'), 'heightAt never uses filtered float sampling');
  assert.ok(src.includes('float clear = p.y - heightAt(p.xz);'), 'the march steps on the baked height map');
  assert.ok(src.includes('return floor((heightAt(ctr) - FLOOR) / c + 0.5) * c + FLOOR;'), 'coarse columns snap the baked height to boxel rows');
  assert.ok(src.includes('float hm = heightAt(ctr);') && src.includes('vec2 grad = heightGrad(ctr, hm);'), 'the hit reads height and gradient through the map');
  assert.ok(!src.includes('float clear = p.y - terrainHeight(p.xz);'), 'the march step no longer computes the curve noise');
  const bake = boxelRendererModule.boxelHeightBakeSource(DEFAULT_FIELD);
  assert.ok(bake.includes('float n = floor(t * 65535.0 + 0.5);') && bake.includes('outColor = vec4(hi / 255.0, (n - hi * 256.0) / 255.0, 0.0, 1.0);'), 'the bake pass packs a 16-bit height into two bytes of each RGBA8 texel');
  assert.ok(bake.includes(`gl_FragCoord.xy / ${HEIGHT_MAP_TEXELS.toFixed(1)} * uMapMetres`), 'bake texel centres cover the map');
});

test('terrain layers give solid boxels a color property: material top, soil, stone, air is 0', () => {
  assert.equal(materialColor(GRASS), GRASS_COLOR);
  assert.equal(materialColor(GRASS_DRY), GRASS_DRY_COLOR);
  assert.equal(materialColor(GRASS_LUSH), GRASS_LUSH_COLOR);
  assert.equal(materialColor(SOIL), SOIL_COLOR);
  assert.equal(materialColor(STONE), STONE_COLOR);
  assert.equal(materialColor(ROCK), ROCK_COLOR);
  assert.equal(materialColor(SAND), SAND_COLOR);
  assert.equal(materialColor(SNOW), SNOW_COLOR);
  assert.equal(materialColor(GRAVEL), GRAVEL_COLOR);
  assert.equal(materialColor(MUD), MUD_COLOR);
  assert.equal(materialColor(MOSS), MOSS_COLOR);
  assert.equal(materialColor(SWAMP_MUD), SWAMP_MUD_COLOR);
  assert.equal(materialColor(SWAMP_MOSS), SWAMP_MOSS_COLOR);
  assert.equal(materialColor(AIR), 0, 'air has no boxel color');
  assert.equal(SOIL_DEPTH, Math.max(1, Math.round(SOIL_DEPTH_METRES / PLANCK_METRES)));
  assert.equal(ROCK_DEPTH, Math.max(1, Math.round(ROCK_DEPTH_METRES / PLANCK_METRES)));
  for (const c of [GRASS_COLOR, GRASS_DRY_COLOR, GRASS_LUSH_COLOR, SOIL_COLOR, STONE_COLOR,
    ROCK_COLOR, SAND_COLOR, SNOW_COLOR, GRAVEL_COLOR, MUD_COLOR, MOSS_COLOR,
    SWAMP_MUD_COLOR, SWAMP_MOSS_COLOR]) {
    assert.ok(Number.isInteger(c) && c > 0 && c <= MAX_COLOR, 'colors are 0xRRGGBB integers');
    assert.equal(colorRgb(c).length, 3);
    for (const v of colorRgb(c)) assert.ok(v >= 0 && v <= 1);
  }
  const f = DEFAULT_FIELD;
  for (const [wx, wz] of [[0, 0], [-37, 112], [400, -250], [-900, -700]]) {
    const cx = (wx + 0.5) * PLANCK_METRES, cz = (wz + 0.5) * PLANCK_METRES;
    const h = fieldHeightBoxels(f, wx, wz);
    assert.equal(h, Math.max(0, Math.floor((heightAt(cx, cz) - f.floorMetres) / PLANCK_METRES + 0.5)));
    assert.ok(h > ROCK_DEPTH + 4, 'column is several boxels tall');
    const surface = fieldSurfaceAt(f, wx, wz);
    assert.equal(fieldColorAt(f, wx, h - 1, wz), materialColor(surface), 'top boxel has the surface material color');
    const band = surface === ROCK ? ROCK_DEPTH : SOIL_DEPTH;
    const bandColor = surface === ROCK ? ROCK_COLOR : SOIL_COLOR;
    for (let d = 1; d <= band; d++)
      assert.equal(fieldColorAt(f, wx, h - 1 - d, wz), bandColor, 'band boxel under the top');
    assert.equal(fieldColorAt(f, wx, h - 2 - band, wz), STONE_COLOR, 'stone below the band');
    assert.equal(fieldColorAt(f, wx, 0, wz), STONE_COLOR);
    assert.equal(fieldColorAt(f, wx, h, wz), 0, 'air has color 0');
    assert.equal(fieldColorAt(f, wx, h + 40, wz), 0);
    assert.equal(fieldColorAt(f, wx, -1, wz), STONE_COLOR, 'below the world floor is stone');
    assert.equal(fieldSolidAt(f, wx, h - 1, wz), true);
    assert.equal(fieldSolidAt(f, wx, h, wz), false);
    assert.equal(fieldColumnTop(f, wx, wz), h - 1);
    assert.ok(Math.abs(fieldColumnTopMetres(f, wx, wz) - heightAt(cx, cz)) <= PLANCK_METRES * 0.5);
  }
  // The GLSL twin answers the same boxel colors from one color rule.
  const glsl = fieldGlsl(f);
  assert.match(glsl, /int baseColor\(ivec3 c\)/);
  assert.match(glsl, /int surfaceMaterial\(vec2 p, float h\)/);
  assert.match(glsl, /int layerColor\(int surface, int depth, int level\)/);
  for (const [name, color] of [['GRASS_COLOR', GRASS_COLOR], ['GRASS_DRY_COLOR', GRASS_DRY_COLOR],
    ['GRASS_LUSH_COLOR', GRASS_LUSH_COLOR], ['SOIL_COLOR', SOIL_COLOR], ['STONE_COLOR', STONE_COLOR],
    ['ROCK_COLOR', ROCK_COLOR], ['SAND_COLOR', SAND_COLOR], ['SNOW_COLOR', SNOW_COLOR],
    ['GRAVEL_COLOR', GRAVEL_COLOR], ['MUD_COLOR', MUD_COLOR], ['MOSS_COLOR', MOSS_COLOR],
    ['SWAMP_MUD_COLOR', SWAMP_MUD_COLOR], ['SWAMP_MOSS_COLOR', SWAMP_MOSS_COLOR]])
    assert.ok(glsl.includes(`const int ${name} = ${color};`), name + ' is in the shader');
  const f1 = v => /[.eE]/.test(String(v)) ? String(v) : v + '.0';
  assert.ok(glsl.includes(`if (distance(p, vec2(${f1(SWAMP_X)}, ${f1(SWAMP_Z)})) <= ${f1(SWAMP_RADIUS_METRES + SWAMP_EDGE_METRES)}) {`));
  assert.ok(glsl.includes(`if (h <= ${f1(SWAMP_MUD_HEIGHT)}) return ${SWAMP_MUD};`));
  assert.ok(glsl.includes(`return ${SWAMP_MOSS};`));
  assert.ok(glsl.includes('int biomeMaterial(int slot) {'));
  for (let i = 0; i < BIOME_SLOTS.length; i++)
    assert.ok(glsl.includes(`  if (slot == ${i}) return ${BIOME_SLOTS[i]};`), 'biome slot ' + i + ' is in the shader');
  assert.ok(glsl.includes(`  return ${GRASS};`));
  assert.ok(glsl.includes('int biome = biomeMaterial(int(curveBiome(p) + 0.5));'));
  assert.ok(glsl.includes(`if (curveTone(p) > ${f1(TONE_PATCH_DRY)}) return ${GRASS_DRY};`));
  assert.ok(glsl.includes(`if (curveTone(p) < ${f1(TONE_PATCH_LUSH)}) return ${GRASS_LUSH};`));
});

test('terrain surface materials come from the biome cell, with grass tone patches and the swamp', () => {
  const f = DEFAULT_FIELD;
  const found = new Map();
  const checkRule = (x, z) => {
    const h = f.curve.heightMetres(x, z);
    const tone = f.curve.tone(x, z);
    const biome = BIOME_SLOTS[f.curve.biome(x, z)];
    const m = fieldSurfaceMaterial(f, x, z);
    if (Math.hypot(x - SWAMP_X, z - SWAMP_Z) <= SWAMP_RADIUS_METRES + SWAMP_EDGE_METRES)
      assert.equal(m, h <= SWAMP_MUD_HEIGHT ? SWAMP_MUD : SWAMP_MOSS, 'swamp ground is swamp mud or swamp moss');
    else if (biome === GRASS)
      assert.equal(m, tone > TONE_PATCH_DRY ? GRASS_DRY : tone < TONE_PATCH_LUSH ? GRASS_LUSH : GRASS, 'plain grass biome with tone patches');
    else if (biome === GRASS_DRY)
      assert.equal(m, tone < TONE_PATCH_LUSH ? GRASS_LUSH : GRASS_DRY, 'dry grass biome with lush patches');
    else if (biome === GRASS_LUSH)
      assert.equal(m, tone > TONE_PATCH_DRY ? GRASS_DRY : GRASS_LUSH, 'lush grass biome with dry patches');
    else assert.equal(m, biome, 'bare and rock biomes keep their material');
    if (!found.has(m)) found.set(m, {x, z});
  };
  // Every sample over 12 km follows the rule, and all eleven surfaces appear.
  for (let z = -6000; z <= 6000; z += 50) for (let x = -6000; x <= 6000; x += 50) checkRule(x, z);
  for (let z = SWAMP_Z - SWAMP_RADIUS_METRES; z <= SWAMP_Z + SWAMP_RADIUS_METRES; z += 1)
    for (let x = SWAMP_X - SWAMP_RADIUS_METRES; x <= SWAMP_X + SWAMP_RADIUS_METRES; x += 1) checkRule(x, z);
  for (const m of [GRASS, GRASS_DRY, GRASS_LUSH, ROCK, SAND, SNOW, GRAVEL, MUD, MOSS, SWAMP_MUD, SWAMP_MOSS])
    assert.ok(found.has(m), 'the default world shows material ' + m);
  // A sampled column of each kind has the matching boxel colors and layers.
  for (const [m, p] of found) {
    const wx = Math.round(p.x / PLANCK_METRES), wz = Math.round(p.z / PLANCK_METRES);
    const surface = fieldSurfaceAt(f, wx, wz);
    const top = fieldColumnTop(f, wx, wz);
    assert.equal(fieldColorAt(f, wx, top, wz), materialColor(surface), 'top boxel color for material ' + m);
    if (surface === ROCK) {
      for (let d = 1; d <= ROCK_DEPTH; d++)
        assert.equal(fieldColorAt(f, wx, top - d, wz), ROCK_COLOR, 'rock band under a rock top');
      assert.equal(fieldColorAt(f, wx, top - 1 - ROCK_DEPTH, wz), STONE_COLOR, 'stone under the rock band');
    } else {
      for (let d = 1; d <= SOIL_DEPTH; d++)
        assert.equal(fieldColorAt(f, wx, top - d, wz), SOIL_COLOR, 'soil band under a soft top');
      assert.equal(fieldColorAt(f, wx, top - 1 - SOIL_DEPTH, wz), STONE_COLOR, 'stone under the soil band');
    }
  }
  // The default curve has a tone noise in GLSL too.
  assert.equal(f.curve.hasTone, true);
  assert.equal(f.hasTone, true);
  assert.match(fieldGlsl(f), /float curveTone\(vec2 p\)/);
  assert.ok(!fieldGlsl(f).includes('float curveTone(vec2 p) { return 0.0; }'));
});

test('biomes are cells of about a square kilometre that pick one terrain material each', () => {
  const f = DEFAULT_FIELD;
  const curve = f.curve;
  const step = 50, lo = -6000, hi = 6000, side = Math.round((hi - lo) / step) + 1;
  const slots = new Int8Array(side * side);
  const count = new Map();
  for (let iz = 0; iz < side; iz++) for (let ix = 0; ix < side; ix++) {
    const slot = curve.biome(lo + ix * step, lo + iz * step);
    assert.ok(Number.isInteger(slot) && slot >= 0 && slot < BIOME_SLOTS.length, 'a biome slot is an integer in range');
    slots[ix + side * iz] = slot;
    count.set(slot, (count.get(slot) || 0) + 1);
  }
  assert.equal(count.size, BIOME_SLOTS.length, 'every biome slot fills at least one cell over 12 km');
  // Each slot fills a region at least half a kilometre across.
  const seen = new Uint8Array(slots.length);
  const spans = new Map();
  for (let i = 0; i < slots.length; i++) {
    if (seen[i]) continue;
    const slot = slots[i];
    seen[i] = 1;
    const stack = [i];
    let minX = side, maxX = 0, minZ = side, maxZ = 0;
    while (stack.length) {
      const k = stack.pop();
      const x = k % side, z = (k - x) / side;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, nz = z + dz;
        if (nx < 0 || nz < 0 || nx >= side || nz >= side) continue;
        const nk = nx + side * nz;
        if (seen[nk] || slots[nk] !== slot) continue;
        seen[nk] = 1;
        stack.push(nk);
      }
    }
    const span = Math.max((maxX - minX + 1) * step, (maxZ - minZ + 1) * step);
    spans.set(slot, Math.max(spans.get(slot) || 0, span));
  }
  for (let slot = 0; slot < BIOME_SLOTS.length; slot++)
    assert.ok((spans.get(slot) || 0) >= 500, `biome slot ${slot} forms a region at least 500 m across (${spans.get(slot)} m)`);
  // Biome borders are far apart, so the cells stay compartmentalized.
  let changes = 0, adj = 0;
  for (let iz = 0; iz < side; iz++) for (let ix = 0; ix < side - 1; ix++) {
    adj++;
    if (slots[ix + side * iz] !== slots[ix + 1 + side * iz]) changes++;
  }
  assert.ok(changes / adj < 0.15, `biome borders are far apart (change fraction ${(changes / adj).toFixed(3)})`);
  // The home cell is lush grass, and home ground is lush grass.
  assert.equal(BIOME_SLOTS[curve.biome(HOME_X, HOME_Z)], GRASS_LUSH);
  assert.equal(fieldSurfaceMaterial(f, HOME_X, HOME_Z), GRASS_LUSH);
});

test('the swamp basin is about half water and half land within a few boxels of the water surface', () => {
  const f = DEFAULT_FIELD;
  let land = 0, water = 0, mud = 0, moss = 0, deepest = 0;
  const loX = Math.floor((SWAMP_X - SWAMP_RADIUS_METRES) / PLANCK_METRES);
  const hiX = Math.ceil((SWAMP_X + SWAMP_RADIUS_METRES) / PLANCK_METRES);
  const loZ = Math.floor((SWAMP_Z - SWAMP_RADIUS_METRES) / PLANCK_METRES);
  const hiZ = Math.ceil((SWAMP_Z + SWAMP_RADIUS_METRES) / PLANCK_METRES);
  for (let wx = loX; wx <= hiX; wx += 3) for (let wz = loZ; wz <= hiZ; wz += 3) {
    const cx = (wx + 0.5) * PLANCK_METRES, cz = (wz + 0.5) * PLANCK_METRES;
    if (Math.hypot(cx - SWAMP_X, cz - SWAMP_Z) > SWAMP_RADIUS_METRES) continue;
    const depth = fieldSeaDepthMetres(f, wx, wz);
    deepest = Math.max(deepest, depth);
    if (depth > 0) water++; else land++;
    const surface = fieldSurfaceAt(f, wx, wz);
    assert.ok(surface === SWAMP_MUD || surface === SWAMP_MOSS, 'swamp floor is swamp mud or swamp moss');
    if (surface === SWAMP_MUD) mud++; else moss++;
    assert.equal(surface === SWAMP_MUD, f.curve.heightMetres(cx, cz) <= SWAMP_MUD_HEIGHT, 'flooded swamp ground is mud');
  }
  const total = land + water;
  assert.ok(land / total > 0.42 && land / total < 0.58, `about half the swamp floor is land (${(land / total * 100).toFixed(1)}%)`);
  assert.ok(water / total > 0.42, 'about half the swamp floor is shallow water');
  assert.ok(deepest > 0 && deepest <= SWAMP_RELIEF_METRES + Math.abs(SWAMP_LEVEL_METRES) + PLANCK_METRES,
    `swamp water stays shallow (${deepest.toFixed(2)} m)`);
  assert.ok(mud > total * 0.2 && moss > total * 0.2, 'the swamp has both mud and moss ground');
});

test('terrain spans about -100 m to +100 m around sea level 0 and the sea fills every column below it down to the terrain', () => {
  const f = DEFAULT_FIELD;
  assert.equal(SEA_LEVEL_METRES, 0, 'sea level is elevation 0 m');
  assert.equal(WORLD_FLOOR_METRES, -100, 'boxel row 0 sits at -100 m');
  assert.equal(WORLD_TOP_METRES, 100);
  assert.equal(f.floorMetres, WORLD_FLOOR_METRES);
  const seaRow = Math.round((SEA_LEVEL_METRES - WORLD_FLOOR_METRES) / PLANCK_METRES);
  assert.equal(fieldSeaLevelBoxels(f), seaRow, 'sea level is the first boxel row above sea level');
  assert.ok(Math.abs(heightAt(HOME_X, HOME_Z) - 8.05) < 0.05, 'the home rise keeps its elevation of about 8 m');
  // Far from home the shelf lifts regions above sea level and pulls others below it.
  let lo = Infinity, hi = -Infinity, sea = 0, land = 0;
  let deepSea = null, highLand = null, shelfFar = null;
  for (let z = -2500; z <= 2500; z += 25) for (let x = -2500; x <= 2500; x += 25) {
    const h = f.curve.heightMetres(x, z);
    lo = Math.min(lo, h); hi = Math.max(hi, h);
    if (h < 0) sea++; else land++;
    if (h < -70 && !deepSea) deepSea = {x, z, h};
    if (h > 70 && !highLand) highLand = {x, z, h};
    if (!shelfFar && Math.hypot(x - HOME_X, z - HOME_Z) < 100 && Math.abs(h - heightAt(x, z)) > 0.01) shelfFar = {x, z};
  }
  assert.ok(lo <= -94 && lo >= -100, `the sea floor reaches about -100 m (${lo.toFixed(1)})`);
  assert.ok(hi >= 94 && hi <= 100, `land rises to about +100 m (${hi.toFixed(1)})`);
  assert.ok(sea > 0.3 * (sea + land) && land > 0.3 * (sea + land), 'the world has both sea and land');
  assert.ok(deepSea && highLand, 'sampled a deep sea column and a high land column');
  assert.equal(shelfFar, null, 'terrain within 60 m of home keeps the original shape');
  // A deep sea column: every row from the terrain top up to sea level is water.
  const swx = Math.round(deepSea.x / PLANCK_METRES), swz = Math.round(deepSea.z / PLANCK_METRES);
  const top = fieldHeightBoxels(f, swx, swz) - 1;
  assert.ok(top < seaRow - 1, 'terrain top is under sea level');
  assert.equal(fieldSeaAt(f, swx, top, swz), false, 'terrain top is solid, not water');
  for (let wy = top + 1; wy < seaRow; wy++) assert.equal(fieldSeaAt(f, swx, wy, swz), true, 'water row ' + wy);
  assert.equal(fieldSeaAt(f, swx, seaRow, swz), false, 'above sea level is air');
  assert.ok(Math.abs(fieldSeaDepthMetres(f, swx, swz) - (SEA_LEVEL_METRES - fieldColumnTopMetres(f, swx, swz))) < 1e-9);
  assert.ok(fieldSeaDepthMetres(f, swx, swz) > 60, 'deep sea at least 60 m deep');
  // A land column: no sea water at all.
  const lwx = Math.round(highLand.x / PLANCK_METRES), lwz = Math.round(highLand.z / PLANCK_METRES);
  const ltop = fieldHeightBoxels(f, lwx, lwz) - 1;
  assert.ok(ltop > seaRow, 'high land is above sea level');
  assert.equal(fieldSeaAt(f, lwx, ltop + 1, lwz), false);
  assert.equal(fieldSeaAt(f, lwx, seaRow - 1, lwz), false);
  assert.equal(fieldSeaAt(f, lwx, ltop, lwz), false);
  assert.equal(fieldSeaDepthMetres(f, lwx, lwz), 0);
  // The world and the player use the floor datum: boxel row 0 is -100 m, flight ceiling 100 m.
  const w = new BoxelWorld();
  assert.equal(w.floorMetres, WORLD_FLOOR_METRES);
  assert.equal(w.topMetres, WORLD_TOP_METRES);
  assert.equal(w.maxBoxelY, Math.round((WORLD_TOP_METRES - WORLD_FLOOR_METRES) / PLANCK_METRES), 'edits reach from -100 m up to 100 m');
  const p = new BoxelPlayer({world: w});
  assert.equal(p.minFeet, WORLD_FLOOR_METRES);
  assert.equal(p.maxFeet, WORLD_TOP_METRES);
  // The renderer shader carries the floor datum, the boxel sea depth tint and
  // the underwater filter; the sea is boxel water, not an analytic plane.
  const src = boxelFragmentSource(f);
  assert.ok(src.includes(`const float FLOOR = ${WORLD_FLOOR_METRES}.0;`));
  assert.ok(!src.includes('seaHit'), 'the shader has no analytic sea ray test');
  assert.ok(!src.includes('SEA_BOXES'), 'the shader has no analytic sea volume');
  assert.ok(!src.includes('const float SEA ='), 'the shader has no sea plane');
  assert.ok(src.includes('uniform int uUnderwater;'));
  assert.ok(src.includes('if (uWaterMin[i].w > 0.5 && uUnderwater == 1) continue;'), 'underwater rays skip sea boxes');
  assert.ok(src.includes('float seaDepth = max(0.0, wTop - heightAt(p.xz));'));
  assert.ok(src.includes('wc = mix(shallow, deep, smoothstep(0.0, SEA_DEPTH_METRES, seaDepth)) * litSea;'));
  assert.ok(src.includes('if (uUnderwater == 1) c *= UNDERWATER_TINT;'));
  assert.ok(!src.includes('mix(c, vec3(0.06, 0.26, 0.34), 0.55)'), 'the underwater filter keeps grain and material contrast');
  assert.ok(src.includes('return floor((heightAt(ctr) - FLOOR) / c + 0.5) * c + FLOOR;'));
  assert.ok(src.includes('int col = layerColor(surf, depth, hit.level);'), 'a hit draws only the colour of the boxel it hits');
  assert.ok(!src.includes('float rowTop') && !src.includes('texCol = baseColor(texel)') && !src.includes('if (texCol == 0)'), 'no top or side colour rules and no fine-lookup fallback');
  assert.ok(!src.includes('texCol') && !src.includes('texelCol'), 'the per-boxel texel colour lookup is gone');
  assert.ok(src.includes('cellCol *= 1.0 + (hashCell(hit.cell, hit.level) - 0.5) * GRAIN_BRIGHTNESS * gfade;'), 'each hit boxel gets one random brightness on its material base colour');
  assert.ok(src.includes('if (clear <= c * PROBE_CLEARANCE) {'), 'the probe margin covers a coarse column top on a steep slope');
  assert.ok(src.includes('float s = (clear - c * PROBE_CLEARANCE) / (SLOPE - rd.y);'), 'steps land on the probe band edge so no crest slips between samples');
});

test('BoxelWorld edits one cubic pixel color and removes edits back at the base color', () => {
  const w = new BoxelWorld();
  assert.equal(w.field, DEFAULT_FIELD, 'the world uses the shared frozen default field');
  const wx = 10, wz = 20;
  const top = fieldColumnTop(w.field, wx, wz);
  const topColor = w.colorAt(wx, top, wz);
  assert.notEqual(topColor, 0, 'top boxel is solid with a color');
  assert.equal(w.setVoxel(wx, top, wz, 0), true);
  assert.equal(w.colorAt(wx, top, wz), 0);
  assert.equal(w.columnTop(wx, wz), top - 1);
  assert.equal(w.editCount, 1);
  // Recolor the next boxel, then restore both edits.
  assert.equal(w.setVoxel(wx, top - 1, wz, PLACE_COLOR), true);
  assert.equal(w.colorAt(wx, top - 1, wz), PLACE_COLOR);
  assert.equal(w.editCount, 2);
  assert.equal(w.setVoxel(wx, top, wz, topColor), true); // base color -> edit removed
  assert.equal(w.colorAt(wx, top, wz), topColor);
  assert.equal(w.editCount, 1);
  // Placing a sandstone pixel above the ground.
  assert.equal(w.setVoxel(wx, top + 1, wz, PLACE_COLOR), true);
  assert.equal(w.columnTop(wx, wz), top + 1);
  assert.equal(w.columnTopMetres(wx, wz), (top + 2) * PLANCK_METRES + w.floorMetres);
  assert.equal(w.setVoxel(wx, top + 1, wz, PLACE_COLOR), false, 'same edit is not stored twice');
  assert.equal(w.setVoxel(wx, top + 1, wz, SOIL_COLOR), true, 'a new color replaces the edit');
  assert.equal(w.colorAt(wx, top + 1, wz), SOIL_COLOR);
  assert.throws(() => w.setVoxel(wx, top + 1, wz, -1), RangeError);
  assert.throws(() => w.setVoxel(wx, top + 1, wz, MAX_COLOR + 1), RangeError);
});

test('BoxelWorld setBlock edits a whole n x n x n cube of boxels', () => {
  assert.ok(BRUSH_MAX >= 16, 'the size slider reaches blocks of many boxels per edge');
  const w = new BoxelWorld();
  const wx = 30, wz = -12;
  const top = fieldColumnTop(w.field, wx, wz);
  // Dig a 3 x 3 x 3 cube from two boxels under the top up to the top boxel.
  const x0 = wx - 1, y0 = top - 2, z0 = wz - 1, n = 3;
  assert.equal(w.setBlock(x0, y0, z0, n, 0), n * n * n);
  for (let y = 0; y < n; y++) for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    assert.equal(w.colorAt(x0 + x, y0 + y, z0 + z), 0, 'every boxel of the dug cube is air');
  }
  assert.equal(w.colorAt(x0 - 1, y0, z0), fieldColorAt(w.field, x0 - 1, y0, z0), 'boxels outside the cube stay the same');
  // Place a 2 x 2 x 2 sandstone-colored cube on top of the ground.
  const up = top + 1;
  assert.equal(w.setBlock(wx, up, wz, 2, PLACE_COLOR), 8);
  for (let y = 0; y < 2; y++) for (let z = 0; z < 2; z++) for (let x = 0; x < 2; x++) {
    assert.equal(w.colorAt(wx + x, up + y, wz + z), PLACE_COLOR);
    assert.equal(w.solidAt(wx + x, up + y, wz + z), true);
  }
  // Placing the same cube again changes nothing.
  assert.equal(w.setBlock(wx, up, wz, 2, PLACE_COLOR), 0);
  assert.throws(() => w.setBlock(0, 0, 0, 0, 0), RangeError);
  assert.throws(() => w.setBlock(0, 0, 0, 1.5, 0), RangeError);
});

test('BoxelEdits greedily merges colored boxels into Mixel boxes with a color property', () => {
  const e = new BoxelEdits();
  // Three placed boxels in a row merge into one 3x1x1 Mixel of one color.
  for (let x = 0; x < 3; x++) e.set(x, 50, 0, STONE_COLOR, 0);
  // A 2x2 dug slab at another height merges into one 2x1x2 air Mixel (color 0).
  for (let x = 10; x < 12; x++) for (let z = 4; z < 6; z++) e.set(x, 40, z, 0, GRASS_COLOR);
  // A 1x2x1 stack of soil-colored boxels at one column merges vertically.
  e.set(20, 41, 9, SOIL_COLOR, 0);
  e.set(20, 42, 9, SOIL_COLOR, 0);
  const boxes = e.mixels();
  assert.equal(boxes.length, 3);
  assert.ok(boxes.every(b => b instanceof Mixel));
  const row = boxes.find(b => b.color === STONE_COLOR);
  assert.deepEqual([row.x, row.y, row.z, row.w, row.h, row.l], [0, 50, 0, 3, 1, 1]);
  const slab = boxes.find(b => b.color === 0);
  assert.deepEqual([slab.x, slab.y, slab.z, slab.w, slab.h, slab.l], [10, 40, 4, 2, 1, 2]);
  const stack = boxes.find(b => b.color === SOIL_COLOR);
  assert.deepEqual([stack.x, stack.y, stack.z, stack.w, stack.h, stack.l], [20, 41, 9, 1, 2, 1]);
  const packed = e.pack();
  assert.equal(packed.count, 3);
  assert.equal(packed.data.length, EDIT_BOX_CAPACITY * 2 * 4);
  assert.deepEqual(packed.min, [0, 40, 0]);
  assert.deepEqual(packed.max, [21, 51, 10]);
  // The packed rows hold (x, y, z, color) and (w, h, l, 0), Mixels sorted by y.
  assert.deepEqual([...packed.data.slice(0, 4)], [10, 40, 4, 0]);
  assert.deepEqual([...packed.data.slice(EDIT_BOX_CAPACITY * 4, EDIT_BOX_CAPACITY * 4 + 3)], [2, 1, 2]);
  assert.deepEqual([...packed.data.slice(8, 12)], [0, 50, 0, STONE_COLOR]);
  assert.deepEqual([...packed.data.slice(EDIT_BOX_CAPACITY * 4 + 8, EDIT_BOX_CAPACITY * 4 + 11)], [3, 1, 1]);
  // No box overlaps another and every edited boxel is covered exactly once.
  let volume = 0;
  for (const b of boxes) volume += b.w * b.h * b.l;
  assert.equal(volume, e.count);
  // Boxels of different colors never merge.
  const two = new BoxelEdits();
  two.set(0, 0, 0, STONE_COLOR, 0);
  two.set(1, 0, 0, SOIL_COLOR, 0);
  assert.equal(two.mixels().length, 2);
});

test('BoxelWorld raycast hits the top cubic pixel and respects colored edits', () => {
  const w = new BoxelWorld();
  const px = 4, pz = -6;
  const top = fieldColumnTop(w.field, px, pz);
  const origin = {x: (px + 0.5) * PLANCK_METRES, y: w.columnTopMetres(px, pz) + 10, z: (pz + 0.5) * PLANCK_METRES};
  const hit = w.raycast(origin, {x: 0, y: -1, z: 0}, 20);
  assert.ok(hit, 'ray hits the ground');
  assert.equal(hit.wy, top);
  assert.equal(hit.color, fieldColorAt(w.field, px, top, pz));
  assert.deepEqual([hit.nx, hit.ny, hit.nz], [0, 1, 0]);
  assert.ok(Math.abs(hit.distance - (origin.y - (top + 1) * PLANCK_METRES - w.floorMetres)) < PLANCK_METRES * 2);
  // Dig that pixel: the same ray now hits one boxel lower.
  w.setVoxel(hit.wx, hit.wy, hit.wz, 0);
  const hit2 = w.raycast(origin, {x: 0, y: -1, z: 0}, 20);
  assert.equal(hit2.wy, top - 1);
  assert.equal(hit2.color, fieldColorAt(w.field, px, top - 1, pz));
});

test('BoxelPlayer stands on the cubic-pixel column top and walks and jumps', () => {
  const w = new BoxelWorld();
  const p = new BoxelPlayer({world: w});
  assert.equal(p.yaw, HOME_YAW);
  assert.equal(p.pitch, HOME_PITCH);
  const wx = Math.floor(p.x / PLANCK_METRES), wz = Math.floor(p.z / PLANCK_METRES);
  assert.ok(p.feet > 0.3 && p.feet < 18, 'stands on the seeded hills, feet at ' + p.feet);
  assert.ok(Math.abs(p.feet - w.columnTopMetres(wx, wz)) < 0.1);
  assert.ok(p.grounded);
  // Walk forward with W (advance = -1).
  const input = {moveX: 0, moveZ: 0, strafe: 0, advance: -1, turn: 0, tilt: 0, rise: 0};
  const x0 = p.x, z0 = p.z;
  for (let i = 0; i < 30; i++) p.advance(1 / 60, input);
  const moved = Math.hypot(p.x - x0, p.z - z0);
  assert.ok(moved > 1 && moved < 4, 'walks about 3 m in half a second, moved ' + moved);
  // Settle on the ground, then jump: it rises and lands again.
  for (let i = 0; i < 10; i++) p.advance(1 / 60, {});
  assert.ok(p.grounded, 'lands after walking uphill or downhill');
  const from = p.feet;
  p.jump();
  let peak = p.feet;
  for (let i = 0; i < 90; i++) {
    p.advance(1 / 60, {});
    peak = Math.max(peak, p.feet);
  }
  assert.ok(peak > from + 0.8, 'jump lifts the feet, peak ' + peak + ' from ' + from);
  assert.ok(p.grounded);
});
