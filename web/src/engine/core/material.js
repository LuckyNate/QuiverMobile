/**
 * Material records and the shared Material registry.
 *
 * Every occupied Planck has one occupant: the matter inside it. The view
 * palette, physical solidity and material collision read the same frozen
 * material record, so no system keeps a private copy of material data.
 *
 * A Material record holds:
 *   id         stable key in the registry (for example 'earth' or 'water')
 *   name       display name
 *   color      sRGB hex colour 0xRRGGBB, for the view palette
 *   roughness  0..1 surface roughness, for shading
 *   metalness  0..1 surface metalness, for shading
 *   opacity    0..1 optical opacity (1 is opaque)
 *   density    mass per cubic metre, read by material collision
 *   hardness   non-negative resistance, read by material collision
 *   solid      true when the matter blocks movement on its own
 *
 * Empty space has no occupant and no material record. There is no air entry:
 * an empty Planck is not stored and not acknowledged. Material collision reads
 * only the occupants of two adjacent occupied Plancks.
 *
 * The built-in `earth` and `water` records keep the exact palette values of
 * the working sandbox (`EARTH` in engine/space/mixel.js and `WATER` in
 * engine/space/sandbox.js) so an adapter can swap them without a visual
 * change. Parity is checked in test/core/world-parity.test.js. The legacy
 * sandbox still uses its own objects until the adapter lands.
 */

const finite = value => typeof value === 'number' && Number.isFinite(value);

/** One frozen material record shared by every system. */
export class Material {
  /**
   * @param {object} definition
   * @param {string} definition.id stable non-empty key
   * @param {string} [definition.name=id] display name
   * @param {number} [definition.color=0xffffff] sRGB hex colour 0xRRGGBB
   * @param {number} [definition.roughness=1] surface roughness in [0, 1]
   * @param {number} [definition.metalness=0] surface metalness in [0, 1]
   * @param {number} [definition.opacity=1] optical opacity in [0, 1]
   * @param {number} [definition.density=0] mass per cubic metre
   * @param {number} [definition.hardness=0] collision resistance
   * @param {boolean} [definition.solid=true] blocks movement on its own
   */
  constructor({
    id, name = id, color = 0xffffff, roughness = 1, metalness = 0,
    opacity = 1, density = 0, hardness = 0, solid = true
  } = {}) {
    if (typeof id !== 'string' || id.length === 0)
      throw new TypeError('Material id must be a non-empty string');
    if (typeof name !== 'string' || name.length === 0)
      throw new TypeError('Material name must be a non-empty string');
    if (!Number.isInteger(color) || color < 0 || color > 0xffffff)
      throw new RangeError(`Material color must be an integer in [0, ${0xffffff}]`);
    for (const [label, value] of [['roughness', roughness], ['metalness', metalness], ['opacity', opacity]]) {
      if (!finite(value) || value < 0 || value > 1)
        throw new RangeError(`Material ${label} must be a number in [0, 1]`);
    }
    if (!finite(density) || density < 0)
      throw new RangeError('Material density must be a non-negative number');
    if (!finite(hardness) || hardness < 0)
      throw new RangeError('Material hardness must be a non-negative number');
    if (typeof solid !== 'boolean')
      throw new TypeError('Material solid must be a boolean');
    this.id = id;
    this.name = name;
    this.color = color;
    this.roughness = roughness;
    this.metalness = metalness;
    this.opacity = opacity;
    this.density = density;
    this.hardness = hardness;
    this.solid = solid;
    Object.freeze(this);
  }

  toString() {
    return `MATERIAL(${this.id})`;
  }
}

/**
 * Shared table of material records keyed by id.
 *
 * Systems resolve an occupant id or Mixel occupant record through one registry
 * instead of hard-coding palette or physics values. Ids are unique; registering
 * an existing id throws so two records can never disagree under one key.
 */
export class MaterialRegistry {
  constructor(definitions = []) {
    this.entries = new Map();
    this.registerAll(definitions);
  }

  /** Number of registered records. */
  get size() { return this.entries.size; }

  /**
   * Register one material from a Material instance or a plain definition.
   * @returns {Material} the frozen registered record
   */
  register(definition) {
    const material = definition instanceof Material ? definition : new Material(definition);
    if (this.entries.has(material.id))
      throw new Error(`Material already registered: ${material.id}`);
    this.entries.set(material.id, material);
    return material;
  }

  /** Register several materials in order. */
  registerAll(definitions) {
    for (const definition of definitions) this.register(definition);
    return this;
  }

  /** Registered record for an id, or null when the id is unknown. */
  get(id) {
    return this.entries.get(id) ?? null;
  }

  /** True when an id is registered. */
  has(id) {
    return this.entries.has(id);
  }

  /** Registered ids in insertion order. */
  ids() {
    return [...this.entries.keys()];
  }

  /** Registered records in insertion order. */
  list() {
    return [...this.entries.values()];
  }
}

/**
 * Built-in material definitions for the sandbox world.
 * Palette values match the legacy working sandbox; see the file header.
 */
export const BUILTIN_MATERIALS = Object.freeze([
  Object.freeze({
    id: 'earth', name: 'Earth', color: 0xad835f, roughness: 0.88, metalness: 0,
    opacity: 1, density: 1600, hardness: 2, solid: true
  }),
  Object.freeze({
    id: 'water', name: 'Water', color: 0x2a8fb0, roughness: 0.22, metalness: 0,
    opacity: 0.78, density: 1000, hardness: 0, solid: false
  })
]);

/** New registry holding the built-in sandbox materials. */
export function createMaterialRegistry() {
  return new MaterialRegistry(BUILTIN_MATERIALS);
}
