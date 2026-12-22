/**
 * TerrainSource — terrain data and World installation for the fixed tiles.
 *
 * The source pairs one ElevationField with one TerrainTileBuilder and one
 * World. It builds tiles, installs a tile's prebuilt chunk roots and full
 * Mixel records into the World in bulk, and removes those records again when
 * a streamed tile retires. The terrain material is taken from the World's
 * shared MaterialRegistry, so view, solidity and material collision all read
 * the same record.
 *
 * `tileOccupied()` reads occupancy straight from one tile's stored chunk
 * roots. Once a tile is installed, `world.occupiedAt()` and this query agree;
 * the parity test checks both against the working legacy terrain.
 *
 * The source keeps no tile cache: RegionStreamer owns the set of loaded
 * tiles around the player and calls buildTile / install / remove.
 */
import {CHUNK, WIDTH, LIMIT, localCoord} from './planck.js';
import {chunkOccupied} from './octree.js';
import {ElevationField} from './elevation-field.js';
import {TerrainTileBuilder} from './terrain-tile-builder.js';

export class TerrainSource {
  /**
   * @param {object} options
   * @param {object} options.world World that owns the shared partition
   * @param {ElevationField} [options.field] height field to sample
   * @param {string} [options.materialId='earth'] registry id for terrain
   * @param {TerrainTileBuilder} [options.builder] optional custom tile builder
   */
  constructor({world, field = new ElevationField(), materialId = 'earth', builder = null} = {}) {
    if (!world || typeof world.install !== 'function' || typeof world.removeMixels !== 'function')
      throw new TypeError('TerrainSource needs a World');
    this.world = world;
    this.field = field;
    const material = world.materials.get(materialId);
    if (!material) throw new Error(`Terrain material is not registered: ${materialId}`);
    this.material = material;
    this.builder = builder ?? new TerrainTileBuilder({field, material});
  }

  /** Terrain height in Plancks at a horizontal Planck column. */
  height(px, pz) { return this.field.height(px, pz); }

  /** Dense height rectangle indexed `x + width * z`, in Plancks. */
  heights(px, pz, width = WIDTH, depth = CHUNK) {
    return this.field.heights(px, pz, width, depth);
  }

  /** Build one fixed terrain tile without touching the World. */
  buildTile(i, k) { return this.builder.buildTile(i, k); }

  /**
   * Install one built tile into the World in bulk. The tile's prebuilt chunk
   * roots are used as given; every Mixel of the tile is stored and registered
   * in the fixed chunks it overlaps.
   */
  install(tile) {
    if (!tile || !Array.isArray(tile.layers) || !Array.isArray(tile.mixels))
      throw new TypeError('TerrainSource.install expects a built terrain tile');
    const chunks = [];
    for (const layer of tile.layers) {
      // An all-empty root holds no Mixel; skip its entry so bulk install stores
      // exactly the chunks that store Mixels.
      if (layer.roots[0] !== false)
        chunks.push({cx: 2 * tile.i, cy: layer.cy, cz: tile.k, root: layer.roots[0]});
      if (layer.roots[1] !== false)
        chunks.push({cx: 2 * tile.i + 1, cy: layer.cy, cz: tile.k, root: layer.roots[1]});
    }
    this.world.install({chunks, mixels: tile.mixels});
    return tile;
  }

  /** Remove one installed tile from the World: every Mixel it added is gone. */
  remove(tile) {
    if (!tile || !Array.isArray(tile.mixels))
      throw new TypeError('TerrainSource.remove expects a built terrain tile');
    this.world.removeMixels(tile.mixels);
    return tile;
  }

  /**
   * Occupancy query from one tile's stored chunk roots.
   * @param {object} tile built tile record
   * @param {number} lx tile-local X in [0, WIDTH)
   * @param {number} y world Planck Y
   * @param {number} lz tile-local Z in [0, CHUNK)
   */
  tileOccupied(tile, lx, y, lz) {
    if (!Number.isInteger(lx) || !Number.isInteger(y) || !Number.isInteger(lz))
      throw new TypeError('Planck address must be integers');
    if (lx < 0 || lx >= WIDTH || lz < 0 || lz >= CHUNK)
      throw new RangeError(`Tile-local column out of range: (${lx}, ${lz})`);
    if (y < -LIMIT || y >= LIMIT) return false;
    if (y < tile.base || y >= tile.top) return false;
    const layer = tile.layers[Math.floor((y - tile.base) / CHUNK)];
    if (!layer) return false;
    const root = layer.roots[lx < CHUNK ? 0 : 1];
    return chunkOccupied(root, lx % CHUNK, localCoord(y), lz);
  }
}
