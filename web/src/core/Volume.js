/**
 * Volume — the material volume assigned to a Planck or to an octree cell.
 *
 * A Volume is either empty (air) or solid with one sRGB colour 0xRRGGBB.
 * Two Volumes are equal when their solid flag, colour and name match; the
 * octree uses this to collapse eight equal children into one uniform cell.
 */
export class Volume {
  static EMPTY = new Volume(0x000000, 'air', false);

  static solid(colour, name = 'solid') {
    return new Volume(colour, name, true);
  }

  constructor(colour, name = 'solid', solid = true) {
    if (!Number.isInteger(colour) || colour < 0 || colour > 0xffffff)
      throw new RangeError('Volume colour must be an integer in [0, 0xFFFFFF]');
    this.colour = colour;
    this.name = name;
    this.solid = solid;
    Object.freeze(this);
  }

  get isEmpty() { return !this.solid; }
  get isSolid() { return this.solid; }

  equals(other) {
    return other instanceof Volume
      && other.solid === this.solid
      && other.colour === this.colour
      && other.name === this.name;
  }
}
