/**
 * BoxelTile — one streamed square of the boxel world.
 *
 * A Planck is the atomic volumetric spatial unit (1 x 1 x 1 fine cell). A tile
 * holds `cells x cells` columns at level k of detail. One level-k cell is
 * `2^k` fine Plancks wide, tall and deep, so a tile covers `cells * 2^k` fine
 * Planck columns. Whatever lies below the curve is solid: a coarse column
 * (lx, lz) has its centre at `((origin + (lx + 0.5) * S) * P)` and holds
 * `heights[lx + cells * lz] = floor(curveHeight(centre) / cellMetres + 0.5)`
 * solid coarse cells stacked from y = 0. Level 0 cells are true 1 x 1 x 1
 * Plancks; higher levels are boxel-averaged cells (the top cell has the
 * surface material color of the column centre, `floor(SOIL_DEPTH / 2^k)` cells
 * the soil color and the rest the stone color; a rock surface keeps
 * `floor(ROCK_DEPTH / 2^k)` rock cells instead of soil).
 *
 * Every solid boxel has a `color` property (sRGB hex `0xRRGGBB`); `colorAt`
 * and `colorAtCell` answer it and 0 means air. `mixels()` turns the tile's
 * boxels into greedy disjoint Mixel boxes in fine Planck coordinates: the
 * stone body is packed with a heightfield greedy merge (X runs, then Y, then
 * Z), the surface, soil and rock layers with X then Z runs. Each Mixel carries
 * its `color`.
 */
import {
  PLANCK_METRES, SOIL_DEPTH, ROCK_DEPTH, AIR, SOIL, GRASS, STONE, ROCK,
  TILE_CELLS, GRASS_COLOR, SOIL_COLOR, STONE_COLOR, ROCK_COLOR, materialColor
} from './boxel-spec.js';
import {layerMaterial} from './terrain-field.js';
import {Mixel} from './boxel-edits.js';

export class BoxelTile {
  /**
   * @param {object} options
   * @param {number} [options.level=0] level of detail; cell edge is 2^level Plancks
   * @param {number} [options.tx=0] tile column coordinate at this level
   * @param {number} [options.tz=0] tile row coordinate at this level
   * @param {number} [options.cells=TILE_CELLS] columns per tile edge
   * @param {number} [options.planck] fine Planck edge in metres
   * @param {Int32Array} [options.heights] solid coarse cells per column
   * @param {Uint8Array} [options.surface] surface material per column
   */
  constructor({level = 0, tx = 0, tz = 0, cells = TILE_CELLS,
    planck = PLANCK_METRES, heights = new Int32Array(cells * cells), surface = null} = {}) {
    if (!Number.isInteger(level) || level < 0 || level > 30)
      throw new RangeError('BoxelTile level must be an integer 0..30');
    if (!Number.isInteger(cells) || cells < 1)
      throw new RangeError('BoxelTile cells must be a positive integer');
    if (heights.length !== cells * cells)
      throw new RangeError('BoxelTile heights must hold cells * cells columns');
    if (surface && surface.length !== cells * cells)
      throw new RangeError('BoxelTile surface must hold cells * cells columns');
    this.level = level;
    this.tx = tx;
    this.tz = tz;
    this.cells = cells;
    this.planck = planck;
    /** Fine Plancks per cell edge: 1 at level 0, 2^k at level k. */
    this.cellBoxels = 1 << level;
    this.cellMetres = this.cellBoxels * planck;
    /** Fine Planck coordinates of the first column of the tile. */
    this.originX = tx * cells * this.cellBoxels;
    this.originZ = tz * cells * this.cellBoxels;
    /** Tile edge in fine Plancks and in metres. */
    this.sizeBoxels = cells * this.cellBoxels;
    this.sizeMetres = this.sizeBoxels * planck;
    /** Solid coarse cells per column, index lx + cells * lz. */
    this.heights = heights;
    /** Surface material per column; built from the field on first use. */
    this.surface = surface ?? new Uint8Array(cells * cells).fill(GRASS);
    this._surfaceReady = Boolean(surface);
    this._field = null;
    let solid = 0;
    for (let i = 0; i < heights.length; i++) solid += heights[i];
    /** Solid coarse cells in the tile and the fine boxels they cover. */
    this.solidCells = solid;
    this.solidBoxels = solid * this.cellBoxels * this.cellBoxels * this.cellBoxels;
    this._mixels = null;
  }

  /**
   * Build the tile for the curve of `field`.
   * @param {import('./terrain-field.js').TerrainField} field terrain field
   * @param {{level?: number, tx?: number, tz?: number, cells?: number}} [options]
   */
  static build(field, {level = 0, tx = 0, tz = 0, cells = TILE_CELLS} = {}) {
    if (!field || typeof field.heightMetres !== 'function' || !field.curve)
      throw new TypeError('BoxelTile.build needs a TerrainField');
    const S = 1 << level;
    const P = field.planck;
    const cellMetres = P * S;
    const originX = tx * cells * S, originZ = tz * cells * S;
    const heights = new Int32Array(cells * cells);
    const curve = field.curve;
    for (let lz = 0; lz < cells; lz++) {
      const cz = (originZ + lz * S + S * 0.5) * P;
      for (let lx = 0; lx < cells; lx++) {
        const cx = (originX + lx * S + S * 0.5) * P;
        heights[lx + cells * lz] = Math.max(0, Math.floor(curve.heightMetres(cx, cz) / cellMetres + 0.5));
      }
    }
    const tile = new BoxelTile({level, tx, tz, cells, planck: P, heights});
    tile._field = field;
    return tile;
  }

  /**
   * Surface material per column (lazy: built from the field on first use, so
   * height streaming does not pay for the slope and tone samples).
   */
  getSurface() {
    if (this._surfaceReady) return this.surface;
    const N = this.cells, S = this.cellBoxels, P = this.planck, field = this._field;
    const surface = new Uint8Array(N * N);
    for (let lz = 0; lz < N; lz++) {
      const cz = (this.originZ + lz * S + S * 0.5) * P;
      for (let lx = 0; lx < N; lx++) {
        const cx = (this.originX + lx * S + S * 0.5) * P;
        surface[lx + N * lz] = field.surfaceMaterial(cx, cz);
      }
    }
    this.surface = surface;
    this._surfaceReady = true;
    return surface;
  }

  /** Streamer key of this tile. */
  get key() { return this.tx + ',' + this.tz; }

  /** Soil cells under a grass top cell (boxel-averaged for coarse cells). */
  get soilCells() { return SOIL_DEPTH >> this.level; }

  /** Rock cells under a rock top cell (boxel-averaged for coarse cells). */
  get rockCells() { return ROCK_DEPTH >> this.level; }

  /** True when fine Planck column (wx, wz) lies inside this tile. */
  contains(wx, wz) {
    return wx >= this.originX && wx < this.originX + this.sizeBoxels &&
      wz >= this.originZ && wz < this.originZ + this.sizeBoxels;
  }

  /** Local cell column index along X of fine Planck column wx. */
  cellX(wx) { return Math.floor((wx - this.originX) / this.cellBoxels); }
  /** Local cell column index along Z of fine Planck column wz. */
  cellZ(wz) { return Math.floor((wz - this.originZ) / this.cellBoxels); }

  /** Highest solid fine boxel index of column (wx, wz), or -1 when empty. */
  columnTop(wx, wz) {
    const h = this.heights[this.cellX(wx) + this.cells * this.cellZ(wz)];
    return h * this.cellBoxels - 1;
  }

  /** Top surface height of column (wx, wz) in metres. */
  columnTopMetres(wx, wz) {
    const h = this.heights[this.cellX(wx) + this.cells * this.cellZ(wz)];
    return h * this.cellMetres;
  }

  /** Terrain material of coarse cell (lx, cy, lz). */
  materialAtCell(lx, cy, lz) {
    if (cy < 0) return STONE;
    const i = lx + this.cells * lz;
    const h = this.heights[i];
    if (cy >= h) return AIR;
    const depth = h - 1 - cy;
    const surface = this.getSurface()[i];
    return depth === 0 ? surface : layerMaterial(surface, depth, this.level);
  }

  /** Color (`0xRRGGBB`) of coarse cell (lx, cy, lz); 0 for air. */
  colorAtCell(lx, cy, lz) {
    return materialColor(this.materialAtCell(lx, cy, lz));
  }

  /** Terrain material of fine boxel (wx, wy, wz) inside the tile. */
  materialAt(wx, wy, wz) {
    const S = this.cellBoxels;
    return this.materialAtCell(
      Math.floor((wx - this.originX) / S), Math.floor(wy / S), Math.floor((wz - this.originZ) / S));
  }

  /** Color (`0xRRGGBB`) of fine boxel (wx, wy, wz) inside the tile; 0 for air. */
  colorAt(wx, wy, wz) {
    const S = this.cellBoxels;
    return this.colorAtCell(
      Math.floor((wx - this.originX) / S), Math.floor(wy / S), Math.floor((wz - this.originZ) / S));
  }

  /** True when fine boxel (wx, wy, wz) is solid. */
  solidAt(wx, wy, wz) { return this.colorAt(wx, wy, wz) !== 0; }

  /**
   * Greedy disjoint Mixel boxes of the tile in fine Planck coordinates.
   * Computed once and kept on the tile.
   */
  mixels() {
    if (this._mixels) return this._mixels;
    const N = this.cells, S = this.cellBoxels, H = this.heights, surf = this.getSurface();
    const ox = this.originX, oz = this.originZ;
    const soil = this.soilCells, rock = this.rockCells;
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
    this._mixels = out;
    return out;
  }
}
