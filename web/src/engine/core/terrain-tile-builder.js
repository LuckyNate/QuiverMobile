/**
 * TerrainTileBuilder — builds one fixed terrain tile into full chunk octree
 * roots and greedy Mixel records.
 *
 * A terrain tile is the fixed horizontal tile of the sandbox streamer:
 *
 *   X: [tileI * WIDTH, (tileI + 1) * WIDTH)   WIDTH = 128 PL (two X chunks)
 *   Z: [tileK * CHUNK, (tileK + 1) * CHUNK)   CHUNK = 64 PL (one Z chunk)
 *
 * The tile is built vertically as fixed layers of CHUNK height. Each layer is
 * one Y chunk: it holds the octree roots for the two fixed chunks
 * (2*tileI, cy, tileK) and (2*tileI + 1, cy, tileK), plus the full Mixel
 * records that cover the layer's occupied Plancks. A Mixel may cross the
 * boundary between the two X chunks; the partition, not the shape, decides
 * which tree holds each Planck.
 *
 * The terrain is solid below the height field down to the bottom of the world
 * (-LIMIT), matching the working sandbox's implicit support but stored as real
 * full Mixels so one shared World answers every solidity query. Layers fully
 * below the lowest surface are one full-prism Mixel with boolean `true` roots;
 * layers that the surface crosses are packed greedily from their dense mask.
 * Layers above the highest surface are not built.
 *
 * No mesh, face list or triangle is produced. Tile indices wrap on the fixed
 * world period: X over PERIOD / WIDTH = 80 tiles, Z over SIDE = 160 tiles.
 */
import {CHUNK, WIDTH, SIDE, PERIOD, LIMIT, wrap} from './planck.js';
import {Mixel} from './mixel.js';
import {packHeightfield} from './packer.js';
import {ElevationField} from './elevation-field.js';

const TILE_X = PERIOD / WIDTH;
const TILE_Z = SIDE;

// Build one fixed chunk octree root for a heightfield without visiting every
// empty/solid Planck: a node is full or empty from the min/max column height
// over its XZ footprint, and splits only where the surface crosses it.
function buildHeightRoot(local, xOffset) {
  const visit = (lx, y0, lz, size) => {
    let min = CHUNK, max = 0;
    for (let dz = 0; dz < size; dz++) {
      const row = lz + dz;
      for (let dx = 0; dx < size; dx++) {
        const h = local[xOffset + lx + dx + WIDTH * row];
        if (h < min) min = h;
        if (h > max) max = h;
      }
    }
    if (y0 >= max) return false;
    if (y0 + size <= min) return true;
    const half = size >> 1;
    const children = new Array(8);
    for (let i = 0; i < 8; i++)
      children[i] = visit(
        lx + (i & 1) * half, y0 + ((i >> 1) & 1) * half, lz + ((i >> 2) & 1) * half, half
      );
    return children[0] === children[1] && children[1] === children[2] && children[2] === children[3] &&
      children[3] === children[4] && children[4] === children[5] && children[5] === children[6] &&
      children[6] === children[7] && typeof children[0] === 'boolean' ? children[0] : children;
  };
  return visit(0, 0, 0, CHUNK);
}

export class TerrainTileBuilder {
  /**
   * @param {object} [options]
   * @param {ElevationField} [options.field] height field to sample
   * @param {*} [options.material='earth'] occupant stored on built Mixels
   */
  constructor({field = new ElevationField(), material = 'earth'} = {}) {
    if (!field || typeof field.height !== 'function')
      throw new TypeError('TerrainTileBuilder needs an ElevationField');
    if (material == null)
      throw new TypeError('TerrainTileBuilder needs a material occupant');
    this.field = field;
    this.material = material;
  }

  /**
   * Build one fixed terrain tile.
   *
   * @param {number} i tile index along X (wraps over 80 tiles)
   * @param {number} k tile index along Z (wraps over 160 tiles)
   * @returns {{i:number,k:number,x:number,z:number,heights:Int16Array,
   *   low:number,high:number,base:number,top:number,
   *   layers:Array<{cy:number,base:number,roots:Array, mixels:Array}>,
   *   mixels:Array}} tile record
   */
  buildTile(i, k) {
    if (!Number.isInteger(i) || !Number.isInteger(k))
      throw new TypeError('Tile indices must be integers');
    const ti = wrap(i, TILE_X), tk = wrap(k, TILE_Z);
    const x = ti * WIDTH, z = tk * CHUNK;
    const heights = this.field.heights(x, z, WIDTH, CHUNK);
    let low = Infinity, high = -Infinity;
    for (let n = 0; n < heights.length; n++) {
      const h = heights[n];
      if (h < low) low = h;
      if (h > high) high = h;
    }

    const firstCy = -LIMIT / CHUNK;
    const lastCy = Math.min(LIMIT / CHUNK - 1, Math.floor((high - 1) / CHUNK));
    const layers = [];
    const mixels = [];
    for (let cy = firstCy; cy <= lastCy; cy++) {
      const base = cy * CHUNK;
      let roots, layerMixels;
      if (base + CHUNK <= low) {
        // Every Planck in this layer is below the height field.
        roots = [true, true];
        layerMixels = [new Mixel(x, base, z, WIDTH, CHUNK, CHUNK, this.material)];
      } else {
        // The surface crosses this layer: column extents feed both octree
        // roots and fast columnar packing directly, with no dense 3D mask.
        const local = new Int32Array(WIDTH * CHUNK);
        let count = 0;
        for (let col = 0; col < local.length; col++) {
          const n = Math.max(0, Math.min(CHUNK, heights[col] - base));
          local[col] = n;
          count += n;
        }
        if (!count) continue;
        layerMixels = packHeightfield({
          x, y: base, z, w: WIDTH, h: CHUNK, l: CHUNK, heights: local, occupant: this.material
        });
        roots = [buildHeightRoot(local, 0), buildHeightRoot(local, CHUNK)];
      }
      layers.push({cy, base, roots, mixels: layerMixels});
      for (const mixel of layerMixels) mixels.push(mixel);
    }

    return {
      i: ti, k: tk, x, z, heights, low, high,
      base: firstCy * CHUNK,
      top: layers.length ? layers[layers.length - 1].base + CHUNK : firstCy * CHUNK,
      layers, mixels
    };
  }
}
