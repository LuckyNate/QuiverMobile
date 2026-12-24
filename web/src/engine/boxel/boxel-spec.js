/**
 * BoxelSpec — the one place for the numbers of the cubic-pixel world.
 *
 * A Planck is the atomic volumetric spatial unit: the smallest cell of the
 * world, one 1 cm cube. A solid boxel fills a Planck and has a `color`
 * property: an sRGB hex colour `0xRRGGBB`. A Mixel is a greedy box of solid
 * boxels that share one color. Empty space has no boxel and no color: color 0
 * means air. Terrain layers set the color: the top boxel of a column is grass,
 * the next `SOIL_DEPTH` boxels are soil and deeper boxels are stone.
 *
 * Level k of detail has a cell edge of `PLANCK_METRES * 2^k` metres (1 cm,
 * 2 cm, 4 cm ...). A cell holds the boxel-averaged color of the boxels it
 * covers; the renderer uses the finest level where one cell still covers at
 * least `SCREEN_PIXEL_SIZE` screen pixels. Boxels stay clear inside
 * `CLEAR_METRES` around the camera and the view blends to smooth, soft hills
 * out to `BLUR_METRES`, so no coarse step pattern shows in the distance.
 */

/** Edge of one Planck (one atomic volume) in metres: 1 cm. */
export const PLANCK_METRES = 0.01;
/** Screen pixels one cell must cover before the next coarser level is used. */
export const SCREEN_PIXEL_SIZE = 1;
/** Number of levels of detail: level 0 is 1x1x1 Plancks, level k is 2^k wide. */
export const LOD_LEVELS = 6;
/** Far distance of the raymarch in metres. */
export const VIEW_METRES = 90;
/** Radius in metres around the camera where 1 cm cubes stay sharp and clear. */
export const CLEAR_METRES = 5;
/** Distance in metres where the far view is fully blurred into smooth colour. */
export const BLUR_METRES = 22;

/** Terrain layers: the rule that picks the color of a solid boxel. */
export const AIR = 0;
export const SOIL = 1;
export const GRASS = 2;
export const STONE = 3;

/** sRGB hex colors of solid terrain boxels (`0xRRGGBB`). */
export const GRASS_COLOR = 0x307829;
export const SOIL_COLOR = 0x634024;
export const STONE_COLOR = 0x707378;
/** Color of the boxel placed by a place edit: a warm sandstone, so placed
 * cubes stand apart from the green ground and the grey stone. */
export const PLACE_COLOR = 0xc98a4b;
/** Highest boxel color value (white). Color 0 means air. */
export const MAX_COLOR = 0xffffff;
/** Number of soil boxels under the grass top boxel. */
export const SOIL_DEPTH = 2;
/** Maximum number of greedy-merged edit boxes the renderer holds. */
export const EDIT_BOX_CAPACITY = 2048;
/** Maximum block edge in boxels for the dig and place size slider (32^3 = 32768 boxels). */
export const BRUSH_MAX = 32;

/** Seed for the default seeded terrain curve. */
export const TERRAIN_SEED = 'QuiverGL';
/** Streamed boxel tile edge in cells (64 columns = 0.64 m at 1 cm). */
export const TILE_CELLS = 64;
/** Streamed tile window edge in tiles (8 x 8 tiles = 5.12 m square). */
export const STREAM_WINDOW = 8;
/** Maximum streamed tiles built per update. */
export const STREAM_BUDGET = 8;
/** Maximum built tiles kept for reuse outside the window. */
export const STREAM_CACHE = 512;
/** Prefetch ring depth around the window in tiles. */
export const STREAM_PREFETCH = 4;

/** Player numbers, same as the simple sandbox. */
export const EYE = 1.65;
export const FOOT_RADIUS = 0.25;
export const HEAD = 0.15;
export const WALK_SPEED = 6;
export const FLY_SPEED = 14;
export const GRAVITY = 9.81;
export const JUMP_SPEED = 5.2;
export const STEP_UP = 0.45;

/** Color of a solid boxel of a terrain layer; 0 (air) when there is none. */
export function materialColor(material) {
  if (material === GRASS) return GRASS_COLOR;
  if (material === SOIL) return SOIL_COLOR;
  if (material === STONE) return STONE_COLOR;
  return 0;
}

/** Red, green and blue channels of a `0xRRGGBB` color, each in [0, 1]. */
export function colorRgb(color) {
  return [((color >> 16) & 255) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255];
}
