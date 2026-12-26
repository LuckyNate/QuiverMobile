/**
 * MaterialRegistry — stable material identities and shared visual parameters.
 *
 * Material identity is an integer id, never a colour. The registry owns the
 * immutable definitions from the constants layer and cached sRGB channel
 * triples used by presentation code. It does not own occupancy.
 */

import {MATERIALS} from './constants.js';

function failType(message) {
  throw new TypeError(message);
}

function failRange(message) {
  throw new RangeError(message);
}

export class MaterialRegistry {
  /** @param {readonly object[]} [definitions] material definitions from constants */
  constructor(definitions = MATERIALS.DEFINITIONS) {
    if (!Array.isArray(definitions) || definitions.length === 0)
      failType('MaterialRegistry needs a non-empty definition list');
    const byId = new Map();
    const byKey = new Map();
    const rgb = new Map();
    const list = [];
    for (const source of definitions) {
      if (!source || typeof source !== 'object')
        failType('Material definition must be an object');
      if (!Number.isInteger(source.id) || source.id < 0)
        failRange('Material id must be a non-negative integer');
      if (typeof source.key !== 'string' || source.key.length === 0)
        failType('Material key must be a non-empty string');
      if (!Number.isInteger(source.color) || source.color < 0 || source.color > 0xffffff)
        failRange('Material colour must be an integer 0x000000..0xFFFFFF');
      if (typeof source.phase !== 'string' || source.phase.length === 0)
        failType('Material phase must be a non-empty string');
      if (byId.has(source.id))
        failRange(`Duplicate material id ${source.id}`);
      if (byKey.has(source.key))
        failRange(`Duplicate material key '${source.key}'`);
      const def = Object.freeze({
        id: source.id,
        key: source.key,
        name: typeof source.name === 'string' ? source.name : source.key,
        color: source.color,
        phase: source.phase
      });
      const channels = Object.freeze([
        ((def.color >> 16) & 255) / 255,
        ((def.color >> 8) & 255) / 255,
        (def.color & 255) / 255
      ]);
      list.push(def);
      byId.set(def.id, def);
      byKey.set(def.key, def);
      rgb.set(def.id, channels);
    }
    this.definitions = Object.freeze(list);
    this._byId = byId;
    this._byKey = byKey;
    this._rgb = rgb;
  }

  /** Definition for an id, or null when unknown. */
  get(id) {
    return this._byId.get(id) ?? null;
  }

  /** Definition for an id; throws RangeError when unknown. */
  require(id) {
    const def = this._byId.get(id);
    if (!def) failRange(`Unknown material id ${id}`);
    return def;
  }

  /** Definition for a stable key, or null when unknown. */
  byKey(key) {
    return this._byKey.get(key) ?? null;
  }

  has(id) {
    return this._byId.has(id);
  }

  /** Cached sRGB channels in [0, 1] for an id. */
  rgb(id) {
    const channels = this._rgb.get(id);
    if (!channels) failRange(`Unknown material id ${id}`);
    return channels;
  }
}

/** Registry built from the default constants definitions. */
export const DEFAULT_MATERIALS = new MaterialRegistry();
