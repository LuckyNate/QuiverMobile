/**
 * BoxelSpec — the one place for the numbers of the cubic-pixel world.
 *
 * The world basis is a cubic pixel (a Planck). Its edge in metres comes from
 * the screen-space pixel constant:
 *
 *   PLANCK_METRES = SCREEN_PIXEL_SIZE * 2 * FOCUS_METRES * tan(FOV_Y / 2)
 *                   / REFERENCE_VIEW_PIXELS
 *
 * So one cubic pixel covers `SCREEN_PIXEL_SIZE` screen pixels at the focus
 * distance on a view that is `REFERENCE_VIEW_PIXELS` tall. Raise
 * `SCREEN_PIXEL_SIZE` for a chunkier world with bigger atoms; lower it for
 * finer atoms. The renderer uses the same constant to pick the level of
 * detail for each pixel, so one lumped cell is never much smaller than
 * `SCREEN_PIXEL_SIZE` screen pixels.
 *
 * Level k of detail has a cell edge of `PLANCK_METRES * 2^k` metres. A cell
 * holds the boxel-averaged material of the boxels it covers.
 */

/** Tunable screen-space size: screen pixels per cubic pixel at the focus. */
export const SCREEN_PIXEL_SIZE = 1;
/** Distance in metres at which the screen-space size is defined. */
export const FOCUS_METRES = 2;
/** Height of the reference view in pixels. */
export const REFERENCE_VIEW_PIXELS = 1080;
/** Vertical field of view in radians. */
export const FOV_Y = 68 * Math.PI / 180;

/** Edge of one cubic pixel (Planck) in metres: about 2.5 mm. */
export const PLANCK_METRES = SCREEN_PIXEL_SIZE * 2 * FOCUS_METRES
  * Math.tan(FOV_Y / 2) / REFERENCE_VIEW_PIXELS;

/** Number of levels of detail: level 0 is 1x1x1 boxels, level k is 2^k wide. */
export const LOD_LEVELS = 6;
/** Far distance of the raymarch in metres. */
export const VIEW_METRES = 90;

/** Material ids stored per boxel. */
export const AIR = 0;
export const SOIL = 1;
export const GRASS = 2;
export const STONE = 3;
/** Material placed by a place edit. */
export const PLACE_MATERIAL = STONE;
/** Number of soil boxels under the grass top boxel. */
export const SOIL_DEPTH = 2;
/** Maximum number of greedy-merged edit boxes the renderer holds. */
export const EDIT_BOX_CAPACITY = 2048;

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
