/**
 * OccupancyStore — binary occupancy on the fixed-address cell grid.
 *
 * Every cell is full or empty: one bit. A full cell also carries its boxel
 * attributes, colour and brightness. Storage is paged in 8 x 8 x 8 blocks;
 * a page is allocated the first time a cell in it becomes full, so empty
 * space costs nothing. Lookups go straight to the page and the bit, with no
 * tree walk. A flat list of full cells is kept for the view and for tools.
 */
import { COORD_LIMIT } from './constants.js';

const PAGE_BITS = 3;
const PAGE_SIZE = 1 << PAGE_BITS;
const PAGE_MASK = PAGE_SIZE - 1;
const PAGE_CELLS = PAGE_SIZE ** 3;
const WORD_COUNT = PAGE_CELLS / 32;
const PAGE_LIMIT = COORD_LIMIT / PAGE_SIZE;
const PAGE_RADIX = PAGE_LIMIT * 2;

function pageKey(px, py, pz) {
  return (px + PAGE_LIMIT) + PAGE_RADIX * ((py + PAGE_LIMIT) + PAGE_RADIX * (pz + PAGE_LIMIT));
}

function localIndex(ix, iy, iz) {
  return (ix & PAGE_MASK) | ((iy & PAGE_MASK) << PAGE_BITS) | ((iz & PAGE_MASK) << (PAGE_BITS * 2));
}

export class OccupancyStore {
  constructor() {
    this.pages = new Map();
    this.fullCount = 0;
    this.cachedFill = null;
  }

  get pageCount() { return this.pages.size; }

  #valid(ix, iy, iz) {
    if (!Number.isInteger(ix) || !Number.isInteger(iy) || !Number.isInteger(iz))
      throw new TypeError('Cell coordinates must be integers');
    if (ix < -COORD_LIMIT || ix >= COORD_LIMIT || iy < -COORD_LIMIT || iy >= COORD_LIMIT
      || iz < -COORD_LIMIT || iz >= COORD_LIMIT) {
      throw new RangeError(`Cell coordinate is outside [-${COORD_LIMIT}, ${COORD_LIMIT})`);
    }
  }

  #page(px, py, pz) {
    const key = pageKey(px, py, pz);
    let page = this.pages.get(key);
    if (!page) {
      page = {
        px, py, pz,
        bits: new Uint32Array(WORD_COUNT),
        colour: new Uint32Array(PAGE_CELLS),
        brightness: new Uint8Array(PAGE_CELLS)
      };
      this.pages.set(key, page);
    }
    return page;
  }

  /** Fill one cell with a colour and brightness. Returns true on a change of occupancy. */
  setFull(ix, iy, iz, colour = 0xffffff, brightness = 255) {
    this.#valid(ix, iy, iz);
    if (!Number.isInteger(colour) || colour < 0 || colour > 0xffffff)
      throw new RangeError('Boxel colour must be an integer in [0, 0xFFFFFF]');
    if (!Number.isInteger(brightness) || brightness < 0 || brightness > 255)
      throw new RangeError('Boxel brightness must be an integer in [0, 255]');
    const page = this.#page(Math.floor(ix / PAGE_SIZE), Math.floor(iy / PAGE_SIZE), Math.floor(iz / PAGE_SIZE));
    const index = localIndex(ix, iy, iz);
    const word = index >>> 5;
    const mask = (1 << (index & 31)) >>> 0;
    const wasFull = (page.bits[word] & mask) !== 0;
    page.bits[word] = (page.bits[word] | mask) >>> 0;
    if (page.colour[index] !== colour || page.brightness[index] !== brightness) {
      page.colour[index] = colour;
      page.brightness[index] = brightness;
      this.cachedFill = null;
    }
    if (wasFull) return false;
    this.fullCount++;
    this.cachedFill = null;
    return true;
  }

  /** Empty one cell. Returns true when the cell was full. */
  clear(ix, iy, iz) {
    this.#valid(ix, iy, iz);
    const page = this.pages.get(pageKey(Math.floor(ix / PAGE_SIZE), Math.floor(iy / PAGE_SIZE), Math.floor(iz / PAGE_SIZE)));
    if (!page) return false;
    const index = localIndex(ix, iy, iz);
    const word = index >>> 5;
    const mask = (1 << (index & 31)) >>> 0;
    if ((page.bits[word] & mask) === 0) return false;
    page.bits[word] = (page.bits[word] & ~mask) >>> 0;
    page.colour[index] = 0;
    page.brightness[index] = 0;
    this.fullCount--;
    this.cachedFill = null;
    if (page.bits.every(wordValue => wordValue === 0)) this.pages.delete(pageKey(page.px, page.py, page.pz));
    return true;
  }

  /** True when the cell is full. Out-of-range cells are empty. */
  isFull(ix, iy, iz) {
    if (!Number.isInteger(ix) || !Number.isInteger(iy) || !Number.isInteger(iz)) return false;
    const page = this.pages.get(pageKey(Math.floor(ix / PAGE_SIZE), Math.floor(iy / PAGE_SIZE), Math.floor(iz / PAGE_SIZE)));
    if (!page) return false;
    const index = localIndex(ix, iy, iz);
    return (page.bits[index >>> 5] & ((1 << (index & 31)) >>> 0)) !== 0;
  }

  /** Flat list of every full cell: parallel typed arrays and a count. */
  fillList() {
    if (this.cachedFill) return this.cachedFill;
    const count = this.fullCount;
    const x = new Int32Array(count);
    const y = new Int32Array(count);
    const z = new Int32Array(count);
    const colour = new Uint32Array(count);
    const brightness = new Uint8Array(count);
    let at = 0;
    for (const page of this.pages.values()) {
      const x0 = page.px * PAGE_SIZE;
      const y0 = page.py * PAGE_SIZE;
      const z0 = page.pz * PAGE_SIZE;
      for (let index = 0; index < PAGE_CELLS; index++) {
        if ((page.bits[index >>> 5] & ((1 << (index & 31)) >>> 0)) === 0) continue;
        x[at] = x0 + (index & PAGE_MASK);
        y[at] = y0 + ((index >> PAGE_BITS) & PAGE_MASK);
        z[at] = z0 + ((index >> (PAGE_BITS * 2)) & PAGE_MASK);
        colour[at] = page.colour[index];
        brightness[at] = page.brightness[index];
        at++;
      }
    }
    this.cachedFill = { count, x, y, z, colour, brightness };
    return this.cachedFill;
  }
}
