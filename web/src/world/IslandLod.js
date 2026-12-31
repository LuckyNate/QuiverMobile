/**
 * IslandLod — an xy quadtree of averaged terrain splats over the heightfield.
 *
 * Leaves are 2 cm columns (level 0). A parent node covers four children and
 * stores their averaged splat: mean top height, area-weighted mean colour and
 * brightness, and min/max height for culling. The renderer descends the tree
 * only as far as the screen size needs, and draws one splat per selected node.
 *
 * Levels are built lazily: when a node is drawn at level L, its four children
 * (the next level finer, L-1) are queued and built over the next frames while
 * level L keeps drawing. That is the preload: the next LOD is ready before the
 * camera gets close enough to need it.
 */
export class IslandLod {
  constructor({ height, colourR, colourG, colourB, brightness, cells }) {
    this.height = height;
    this.colourR = colourR;
    this.colourG = colourG;
    this.colourB = colourB;
    this.brightness = brightness;
    this.cells = cells;

    let rootSize = 1;
    let rootLevel = 0;
    while (rootSize < cells) {
      rootSize *= 2;
      rootLevel++;
    }
    this.rootSize = rootSize;
    this.rootLevel = rootLevel;

    const started = performance.now();
    this.root = this.#summarize(0, 0, rootSize, rootLevel);
    this.queue = [];
    this.expanded = 0;
    this.builtMs = 0;
    // Build the coarse top levels now so the first frames have real terrain.
    this.#expandTo(this.root, Math.max(0, rootLevel - 5));
    this.builtMs = performance.now() - started;
  }

  /** True when this column is inside the island grid. */
  #inside(ix, iz) {
    return ix >= 0 && ix < this.cells && iz >= 0 && iz < this.cells;
  }

  /** Height in boxels of a column; zero outside the island. */
  heightAt(ix, iz) {
    return this.#inside(ix, iz) ? this.height[iz * this.cells + ix] : 0;
  }

  /** Averaged summary of the leaf columns in [x0, x0+size) x [z0, z0+size). */
  #summarize(x0, z0, size, level) {
    const cells = this.cells;
    const height = this.height;
    const r = this.colourR;
    const g = this.colourG;
    const b = this.colourB;
    const bright = this.brightness;
    const xEnd = Math.min(x0 + size, cells);
    const zEnd = Math.min(z0 + size, cells);
    let count = 0;
    let sumTop = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumBright = 0;
    let minTop = Infinity;
    let maxTop = -Infinity;
    for (let iz = z0; iz < zEnd; iz++) {
      const row = iz * cells;
      for (let ix = x0; ix < xEnd; ix++) {
        const idx = row + ix;
        const top = height[idx];
        count++;
        sumTop += top;
        sumR += r[idx];
        sumG += g[idx];
        sumB += b[idx];
        sumBright += bright[idx];
        if (top < minTop) minTop = top;
        if (top > maxTop) maxTop = top;
      }
    }
    if (count === 0) {
      return { level, x0, z0, size, count: 0, top: 0, minTop: 0, maxTop: 0, r: 0, g: 0, b: 0, bright: 0, children: null, queued: false };
    }
    return {
      level,
      x0,
      z0,
      size,
      count,
      top: sumTop / count,
      minTop,
      maxTop,
      r: sumR / count / 255,
      g: sumG / count / 255,
      b: sumB / count / 255,
      bright: sumBright / count / 255,
      children: null,
      queued: false
    };
  }

  /** Build the four children of a node now (no-op for leaves). */
  ensureChildren(node) {
    if (node.level === 0) return null;
    if (!node.children) {
      const half = node.size >> 1;
      const level = node.level - 1;
      node.children = [
        this.#summarize(node.x0, node.z0, half, level),
        this.#summarize(node.x0 + half, node.z0, half, level),
        this.#summarize(node.x0, node.z0 + half, half, level),
        this.#summarize(node.x0 + half, node.z0 + half, half, level)
      ];
      node.queued = false;
      this.expanded++;
    }
    return node.children;
  }

  #expandTo(node, level) {
    if (!node || node.count === 0 || node.level <= level) return;
    for (const child of this.ensureChildren(node)) this.#expandTo(child, level);
  }

  /** Queue the next level finer under this node for the background preload. */
  requestChildren(node) {
    if (node.level === 0 || node.children || node.queued) return;
    node.queued = true;
    this.queue.push(node);
  }

  /** Build queued next-level nodes for up to budgetMs, then stop for this frame. */
  pump(budgetMs = 2) {
    if (this.queue.length === 0) return 0;
    const started = performance.now();
    let done = 0;
    while (this.queue.length > 0 && (done === 0 || performance.now() - started < budgetMs)) {
      const node = this.queue.shift();
      if (!node.children) this.ensureChildren(node);
      done++;
    }
    return done;
  }

  /** Number of nodes waiting for the preload queue. */
  get pending() { return this.queue.length; }
}
