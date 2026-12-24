/**
 * BoxelTile — stage 3 of the boxel data pipeline: one streamed square of the
 * boxel world.
 *
 * Data goes one way: spec -> curve -> field -> tile -> streamer -> consumers.
 * This module imports only the spec and the field stage (plus the Mixel
 * record). It is data-oriented: `buildTile` returns a frozen tile record, and
 * every other function is a pure derivation of a field record plus a tile
 * record. A tile holds no reference to the field it came from, no cached
 * surface grid and no cached Mixels.
 *
 * Tile record:
 *
 *   {
 *     kind: 'boxel-tile', key: 'tx,tz',
 *     level, tx, tz, cells, planck, floorMetres,
 *     cellBoxels, cellMetres,         2^level fine Plancks per cell edge
 *     originX, originZ,               first fine Planck column of the tile
 *     sizeBoxels, sizeMetres,         tile edge in fine Plancks / metres
 *     heights,                        Int32Array cells*cells solid coarse cells
 *                                     per column, index lx + cells * lz
 *     solidCells, solidBoxels,        solid coarse cells / fine boxels
 *     soilCells, rockCells            band cells at this level
 *   }
 *
 * A Planck is the atomic volumetric spatial unit (1 x 1 x 1 fine cell). A tile
 * holds `cells x cells` columns at level k of detail. One level-k cell is
 * `2^k` fine Plancks wide, tall and deep, so a tile covers `cells * 2^k` fine
 * Planck columns. Whatever lies below the curve is solid: a coarse column
 * (lx, lz) has its centre at `((origin + (lx + 0.5) * S) * P)` and holds
 * `heights[lx + cells * lz] = max(0, floor((curveHeight(centre) - floorMetres)
 * / cellMetres + 0.5))` solid coarse cells stacked from y = 0 (boxel row 0
 * is elevation `floorMetres`; the seeded field floor is -100 m). Level 0 cells
 * are true 1 x 1 x 1
 * Plancks; higher levels are boxel-averaged cells (the top cell has the
 * surface material color of the column centre, `floor(SOIL_DEPTH / 2^k)` cells
 * the soil color and the rest the stone color; a rock surface keeps
 * `floor(ROCK_DEPTH / 2^k)` rock cells instead of soil).
 *
 * Pure derivations:
 *
 *   tileSurface(field, tile)          surface material grid (Uint8Array)
 *   tileSurfaceAtCell(field, tile, lx, lz)
 *   tileMaterialAtCell / tileColorAtCell     one coarse cell
 *   tileMaterialAt / tileColorAt / tileSolidAt   one fine boxel
 *   tileColumnTop / tileColumnTopMetres      column height queries
 *   tileContains / tileCellX / tileCellZ     geometry queries
 *   tileMixels(field, tile)           greedy disjoint Mixel boxes in fine
 *                                     Planck coordinates, each with its color
 *
 * Every solid boxel has a `color` property (sRGB hex `0xRRGGBB`); the color
 * functions answer it and 0 means air. `tileMixels` turns the tile's boxels
 * into greedy disjoint Mixel boxes: the stone body is packed with a
 * heightfield greedy merge (X runs, then Y, then Z), the surface, soil and
 * rock layers with X then Z runs.
 */
import {
  SOIL_DEPTH, ROCK_DEPTH, AIR, SOIL, STONE, ROCK,
  TILE_CELLS, STONE_COLOR, SOIL_COLOR, ROCK_COLOR, materialColor
} from './boxel-spec.js';
import {isTerrainField, layerMaterial, fieldSurfaceMaterial} from './terrain-field.js';
import {Mixel} from './boxel-edits.js';

/** Streamer key of tile column (tx, tz). */
export function tileKey(tx, tz) {
  return tx + ',' + tz;
}

/**
 * Build the frozen tile record at level `level`, tile column (tx, tz) for the
 * curve of `field`. Pure: the same field and coordinates always give the same
 * tile.
 * @param {object} field terrain field record
 * @param {{level?: number, tx?: number, tz?: number, cells?: number}} [options]
 */
export function buildTile(field, {level = 0, tx = 0, tz = 0, cells = TILE_CELLS} = {}) {
  if (!isTerrainField(field))
    throw new TypeError('buildTile needs a TerrainField');
  if (!Number.isInteger(level) || level < 0 || level > 30)
    throw new RangeError('BoxelTile level must be an integer 0..30');
  if (!Number.isInteger(cells) || cells < 1)
    throw new RangeError('BoxelTile cells must be a positive integer');
  if (!Number.isInteger(tx) || !Number.isInteger(tz))
    throw new RangeError('BoxelTile coordinates must be integers');
  const S = 1 << level;
  const P = field.planck;
  const cellMetres = P * S;
  const originX = tx * cells * S, originZ = tz * cells * S;
  const sizeBoxels = cells * S;
  const heights = new Int32Array(cells * cells);
  const curve = field.curve;
  let solid = 0;
  const floor = field.floorMetres ?? 0;
  for (let lz = 0; lz < cells; lz++) {
    const cz = (originZ + lz * S + S * 0.5) * P;
    for (let lx = 0; lx < cells; lx++) {
      const cx = (originX + lx * S + S * 0.5) * P;
      const h = Math.max(0, Math.floor((curve.heightMetres(cx, cz) - floor) / cellMetres + 0.5));
      heights[lx + cells * lz] = h;
      solid += h;
    }
  }
  return Object.freeze({
    kind: 'boxel-tile',
    key: tileKey(tx, tz),
    level, tx, tz, cells, planck: P, floorMetres: floor,
    cellBoxels: S,
    cellMetres,
    originX, originZ,
    sizeBoxels,
    sizeMetres: sizeBoxels * P,
    heights,
    solidCells: solid,
    solidBoxels: solid * S * S * S,
    /** Soil cells under a grass top cell (boxel-averaged for coarse cells). */
    soilCells: SOIL_DEPTH >> level,
    /** Rock cells under a rock top cell (boxel-averaged for coarse cells). */
    rockCells: ROCK_DEPTH >> level
  });
}

/** True when fine Planck column (wx, wz) lies inside `tile`. Pure. */
export function tileContains(tile, wx, wz) {
  return wx >= tile.originX && wx < tile.originX + tile.sizeBoxels &&
    wz >= tile.originZ && wz < tile.originZ + tile.sizeBoxels;
}

/** Local cell column index along X of fine Planck column wx. Pure. */
export function tileCellX(tile, wx) {
  return Math.floor((wx - tile.originX) / tile.cellBoxels);
}

/** Local cell column index along Z of fine Planck column wz. Pure. */
export function tileCellZ(tile, wz) {
  return Math.floor((wz - tile.originZ) / tile.cellBoxels);
}

/** Highest solid fine boxel index of column (wx, wz), or -1 when empty. Pure. */
export function tileColumnTop(tile, wx, wz) {
  const h = tile.heights[tileCellX(tile, wx) + tile.cells * tileCellZ(tile, wz)];
  return h * tile.cellBoxels - 1;
}

/** Top surface elevation of column (wx, wz) in metres. Pure. */
export function tileColumnTopMetres(tile, wx, wz) {
  const h = tile.heights[tileCellX(tile, wx) + tile.cells * tileCellZ(tile, wz)];
  return h * tile.cellMetres + (tile.floorMetres ?? 0);
}

/** Surface material of coarse column (lx, lz) from the field surface rule. Pure. */
export function tileSurfaceAtCell(field, tile, lx, lz) {
  const S = tile.cellBoxels, P = field.planck;
  const cx = (tile.originX + lx * S + S * 0.5) * P;
  const cz = (tile.originZ + lz * S + S * 0.5) * P;
  return fieldSurfaceMaterial(field, cx, cz);
}

/** Surface material grid of `tile`: cells*cells Uint8Array, index lx + cells*lz. Pure. */
export function tileSurface(field, tile) {
  if (!isTerrainField(field))
    throw new TypeError('tileSurface needs a TerrainField');
  const N = tile.cells, S = tile.cellBoxels, P = field.planck;
  const surface = new Uint8Array(N * N);
  for (let lz = 0; lz < N; lz++) {
    const cz = (tile.originZ + lz * S + S * 0.5) * P;
    for (let lx = 0; lx < N; lx++) {
      const cx = (tile.originX + lx * S + S * 0.5) * P;
      surface[lx + N * lz] = fieldSurfaceMaterial(field, cx, cz);
    }
  }
  return surface;
}

/** Terrain material of coarse cell (lx, cy, lz). Pure. */
export function tileMaterialAtCell(field, tile, lx, cy, lz) {
  if (cy < 0) return STONE;
  const i = lx + tile.cells * lz;
  const h = tile.heights[i];
  if (cy >= h) return AIR;
  const depth = h - 1 - cy;
  const surface = tileSurfaceAtCell(field, tile, lx, lz);
  return depth === 0 ? surface : layerMaterial(surface, depth, tile.level);
}

/** Color (`0xRRGGBB`) of coarse cell (lx, cy, lz); 0 for air. Pure. */
export function tileColorAtCell(field, tile, lx, cy, lz) {
  return materialColor(tileMaterialAtCell(field, tile, lx, cy, lz));
}

/** Terrain material of fine boxel (wx, wy, wz) inside the tile. Pure. */
export function tileMaterialAt(field, tile, wx, wy, wz) {
  const S = tile.cellBoxels;
  return tileMaterialAtCell(field, tile,
    Math.floor((wx - tile.originX) / S), Math.floor(wy / S), Math.floor((wz - tile.originZ) / S));
}

/** Color (`0xRRGGBB`) of fine boxel (wx, wy, wz) inside the tile; 0 for air. Pure. */
export function tileColorAt(field, tile, wx, wy, wz) {
  const S = tile.cellBoxels;
  return tileColorAtCell(field, tile,
    Math.floor((wx - tile.originX) / S), Math.floor(wy / S), Math.floor((wz - tile.originZ) / S));
}

/** True when fine boxel (wx, wy, wz) is solid. Pure. */
export function tileSolidAt(field, tile, wx, wy, wz) {
  return tileColorAt(field, tile, wx, wy, wz) !== 0;
}

/**
 * Greedy disjoint Mixel boxes of `tile` in fine Planck coordinates. Pure: the
 * boxes depend only on the field and the tile record.
 * @returns {Mixel[]}
 */
export function tileMixels(field, tile) {
  if (!isTerrainField(field))
    throw new TypeError('tileMixels needs a TerrainField');
  const N = tile.cells, S = tile.cellBoxels, H = tile.heights, surf = tileSurface(field, tile);
  const ox = tile.originX, oz = tile.originZ;
  const soil = tile.soilCells, rock = tile.rockCells;
  const out = [];

  // Stone body: every column is stone below its soil or rock band. Grow X, then Y, then Z.
  const tops = new Int32Array(N * N);
  for (let i = 0; i < H.length; i++) tops[i] = Math.max(0, H[i] - 1 - (surf[i] === ROCK ? rock : soil));
  const filled = new Int32Array(N * N);
  const order = Array.from({length: N * N}, (_, i) => i).sort((a, b) => tops[a] - tops[b] || a - b);
  for (const i of order) {
    const top = tops[i];
    const y = filled[i];
    if (y >= top) continue;
    const x = i % N, z = (i - x) / N;
    let w = 1;
    while (x + w < N && filled[i + w] === y && tops[i + w] > y) w++;
    let h = 1;
    growH: while (true) {
      const next = y + h;
      for (let k = 0; k < w; k++) {
        if (tops[i + k] <= next || filled[i + k] !== y) break growH;
      }
      h++;
    }
    let l = 1;
    growL: while (z + l < N) {
      const row = i + l * N;
      for (let k = 0; k < w; k++) {
        if (filled[row + k] !== y || tops[row + k] < y + h) break growL;
      }
      l++;
    }
    for (let j = 0; j < l; j++) for (let k = 0; k < w; k++) filled[i + j * N + k] = y + h;
    out.push(new Mixel(ox + x * S, y * S, oz + z * S, w * S, h * S, l * S, STONE_COLOR));
  }

  // Surface cell of every column: runs along X then Z where height and material match.
  const covered = new Uint8Array(N * N);
  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      const i = x + z * N;
      if (covered[i]) continue;
      const h = H[i];
      if (h <= 0) continue;
      const m = surf[i], color = materialColor(m);
      let w = 1;
      while (x + w < N && !covered[i + w] && H[i + w] === h && surf[i + w] === m) w++;
      let l = 1;
      grow: while (z + l < N) {
        const row = i + l * N;
        for (let k = 0; k < w; k++) {
          if (covered[row + k] || H[row + k] !== h || surf[row + k] !== m) break grow;
        }
        l++;
      }
      for (let j = 0; j < l; j++) for (let k = 0; k < w; k++) covered[i + j * N + k] = 1;
      out.push(new Mixel(ox + x * S, (h - 1) * S, oz + z * S, w * S, S, l * S, color));
    }
  }

  // Soil band under non-rock surfaces, then rock band under rock surfaces: X then Z runs.
  for (const band of [{material: SOIL, color: SOIL_COLOR, depth: soil, rock: false},
                      {material: ROCK, color: ROCK_COLOR, depth: rock, rock: true}]) {
    if (band.depth <= 0) continue;
    for (let d = 1; d <= band.depth; d++) {
      covered.fill(0);
      for (let z = 0; z < N; z++) {
        for (let x = 0; x < N; x++) {
          const i = x + z * N;
          if (covered[i] || H[i] <= d || (surf[i] === ROCK) !== band.rock) continue;
          const h = H[i];
          let w = 1;
          while (x + w < N && !covered[i + w] && H[i + w] === h && (surf[i + w] === ROCK) === band.rock) w++;
          let l = 1;
          grow: while (z + l < N) {
            const row = i + l * N;
            for (let k = 0; k < w; k++) {
              if (covered[row + k] || H[row + k] !== h || (surf[row + k] === ROCK) !== band.rock) break grow;
            }
            l++;
          }
          for (let j = 0; j < l; j++) for (let k = 0; k < w; k++) covered[i + j * N + k] = 1;
          out.push(new Mixel(ox + x * S, (h - 1 - d) * S, oz + z * S, w * S, S, l * S, band.color));
        }
      }
    }
  }
  return out;
}
