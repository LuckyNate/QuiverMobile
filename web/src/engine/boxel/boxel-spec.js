/**
 * BoxelSpec — the one place for the numbers of the cubic-pixel world.
 *
 * A Planck is the atomic volumetric spatial unit: the smallest cell of the
 * world, one cubic pixel. Its edge in metres comes from the screen-space
 * pixel constant:
 *
 *   PLANCK_METRES = SCREEN_PIXEL_SIZE * 2 * FOCUS_METRES * tan(FOV_Y / 2)
 *                   / REFERENCE_VIEW_PIXELS
 *
 * So one cubic pixel covers `SCREEN_PIXEL_SIZE` screen pixels at the focus
 * distance on a view that is `REFERENCE_VIEW_PIXELS` tall. Raise
 * `SCREEN_PIXEL_SIZE` for a chunkier world with bigger Plancks; lower it for
 * finer Plancks. The renderer uses the same constant to pick the level of
 * detail for each pixel, so one lumped cell is never much smaller than
 * `SCREEN_PIXEL_SIZE` screen pixels.
 *
 * Solid terrain fills Plancks with boxels. Each solid boxel has a `color`
 * property: an sRGB hex colour `0xRRGGBB`. A Mixel is a greedy box of solid
 * boxels that share one color. Empty space has no boxel and no color: color 0
 * means air. Terrain layers set the color: the top boxel of a column is grass,
 * the next `SOIL_DEPTH` boxels are soil and deeper boxels are stone.
 *
 * Level k of detail has a cell edge of `PLANCK_METRES * 2^k` metres. A cell
 * holds the boxel-averaged color of the boxels it covers. The renderer keeps
 * boxels sharp inside `CLEAR_METRES` around the camera and blends the view to
 * smooth, soft hills out to `BLUR_METRES`, so no coarse step pattern shows in
 * the distance.
 */

/** Tunable screen-space size: screen pixels per Planck at the focus. */
export const SCREEN_PIXEL_SIZE = 1;
/** Distance in metres at which the screen-space size is defined. */
export const FOCUS_METRES = 2;
/** Height of the reference view in pixels. */
export const REFERENCE_VIEW_PIXELS = 1080;
/** Vertical field of view in radians. */
export const FOV_Y = 68 * Math.PI / 180;

/** Edge of one Planck (one cubic pixel) in metres: about 2.5 mm. */
export const PLANCK_METRES = SCREEN_PIXEL_SIZE * 2 * FOCUS_METRES
  * Math.tan(FOV_Y / 2) / REFERENCE_VIEW_PIXELS;

/** Number of levels of detail: level 0 is 1x1x1 Plancks, level k is 2^k wide. */
export const LOD_LEVELS = 6;
/** Far distance of the raymarch in metres. */
export const VIEW_METRES = 90;
/** Radius in metres around the camera where boxels stay sharp and clear. */
export const CLEAR_METRES = 4;
/** Distance in metres where the far view is fully blurred into smooth colour. */
export const BLUR_METRES = 18;

/** Terrain layers: the rule that picks the color of a solid boxel. */
export const AIR = 0;
export const SOIL = 1;
export const GRASS = 2;
export const STONE = 3;

/** sRGB hex colors of solid terrain boxels (`0xRRGGBB`). */
export const GRASS_COLOR = 0x307829;
export const SOIL_COLOR = 0x634024;
export const STONE_COLOR = 0x707378;
/** Color of the boxel placed by a place edit. */
export const PLACE_COLOR = STONE_COLOR;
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
/** Streamed boxel tile edge in cells (64 columns = 0.16 m at 2.5 mm). */
export const TILE_CELLS = 64;
/** Streamed tile window edge in tiles (8 x 8 tiles = 1.28 m square). */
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
