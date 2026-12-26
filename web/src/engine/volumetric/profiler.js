/**
 * Profiler — presentation intervals, stage timings, counters and memory.
 *
 * Frame intervals are kept in a bounded sample window; stages accumulate
 * total/count/max milliseconds; counters hold rays, hierarchy steps,
 * mixture of work queues, world sizes and upload sizes. `summary()` is a
 * frozen snapshot ready for reporting or the HUD.
 */

function failType(message) {
  throw new TypeError(message);
}

export function percentile(sorted, fraction) {
  if (!sorted.length) return 0;
  const f = fraction <= 0 ? 0 : fraction >= 1 ? 1 : fraction;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(f * sorted.length) - 1));
  return sorted[index];
}

function defaultNow() {
  if (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
    return performance.now();
  return Date.now();
}

export class Profiler {
  constructor({sampleLimit = 600, now = defaultNow} = {}) {
    if (!Number.isInteger(sampleLimit) || sampleLimit < 1)
      throw new RangeError('Profiler sampleLimit must be a positive integer');
    if (typeof now !== 'function') failType('Profiler now must be a function');
    this.sampleLimit = sampleLimit;
    this.now = now;
    this.samples = [];
    this.lastFrameAt = null;
    this.frameCount = 0;
    this.stages = new Map();
    this.counters = new Map();
    this.failures = 0;
  }

  /** Record one presented frame timestamp (milliseconds, monotonic). */
  frame(at = this.now()) {
    if (typeof at !== 'number' || !Number.isFinite(at))
      throw new RangeError('Profiler frame time must be finite');
    this.frameCount++;
    if (this.lastFrameAt !== null) {
      const interval = at - this.lastFrameAt;
      if (interval >= 0) {
        this.samples.push(interval);
        if (this.samples.length > this.sampleLimit) this.samples.shift();
      }
    }
    this.lastFrameAt = at;
    return this.frameCount;
  }

  /** Add a measured stage duration in milliseconds. */
  stage(name, ms) {
    if (typeof name !== 'string' || !name) failType('Stage name must be a string');
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0)
      throw new RangeError('Stage duration must be a finite non-negative number');
    const entry = this.stages.get(name) || {totalMs: 0, count: 0, maxMs: 0};
    entry.totalMs += ms;
    entry.count++;
    if (ms > entry.maxMs) entry.maxMs = ms;
    this.stages.set(name, entry);
    return entry;
  }

  /** Run fn and record its duration under stage name. */
  measure(name, fn) {
    const start = this.now();
    const result = fn();
    this.stage(name, Math.max(0, this.now() - start));
    return result;
  }

  /** Set a named counter (counts, sizes, work queue lengths). */
  count(name, value) {
    if (typeof name !== 'string' || !name) failType('Counter name must be a string');
    if (typeof value !== 'number' || !Number.isFinite(value))
      throw new RangeError('Counter value must be finite');
    this.counters.set(name, value);
    return value;
  }

  /** Increment a named counter by delta (default 1). */
  add(name, delta = 1) {
    if (typeof name !== 'string' || !name) failType('Counter name must be a string');
    if (typeof delta !== 'number' || !Number.isFinite(delta))
      throw new RangeError('Counter delta must be finite');
    const next = (this.counters.get(name) || 0) + delta;
    if (!Number.isFinite(next)) throw new RangeError('Counter value must be finite');
    this.counters.set(name, next);
    return next;
  }

  /** Record one correctness or validation failure. */
  fail() {
    this.failures++;
    return this.failures;
  }

  /** Best-effort JS heap reading when the host exposes it. */
  memory() {
    const perf = typeof performance !== 'undefined' ? performance : null;
    const mem = perf && perf.memory;
    if (!mem) return null;
    return Object.freeze({
      usedJSHeapSize: mem.usedJSHeapSize ?? 0,
      totalJSHeapSize: mem.totalJSHeapSize ?? 0,
      jsHeapSizeLimit: mem.jsHeapSizeLimit ?? 0
    });
  }

  reset() {
    this.samples = [];
    this.lastFrameAt = null;
    this.frameCount = 0;
    this.stages.clear();
    this.counters.clear();
    this.failures = 0;
  }

  summary() {
    const sorted = [...this.samples].sort((a, b) => a - b);
    let sum = 0;
    for (const value of sorted) sum += value;
    const mean = sorted.length ? sum / sorted.length : 0;
    const intervalMs = Object.freeze({
      count: sorted.length,
      mean,
      median: percentile(sorted, 0.5),
      p95: percentile(sorted, 0.95),
      p99: percentile(sorted, 0.99),
      min: sorted.length ? sorted[0] : 0,
      max: sorted.length ? sorted[sorted.length - 1] : 0
    });
    const fps = intervalMs.median > 0 ? 1000 / intervalMs.median : 0;
    const stages = {};
    for (const [name, entry] of [...this.stages].sort((a, b) => a[0].localeCompare(b[0]))) {
      stages[name] = Object.freeze({
        totalMs: entry.totalMs,
        count: entry.count,
        avgMs: entry.count ? entry.totalMs / entry.count : 0,
        maxMs: entry.maxMs
      });
    }
    const counters = {};
    for (const [name, value] of [...this.counters].sort((a, b) => a[0].localeCompare(b[0])))
      counters[name] = value;
    return Object.freeze({
      frames: this.frameCount,
      intervalMs,
      medianFps: fps,
      stages: Object.freeze(stages),
      counters: Object.freeze(counters),
      failures: this.failures,
      memory: this.memory()
    });
  }
}
