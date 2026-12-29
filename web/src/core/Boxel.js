/**
 * Boxel — a unit of matter that fills an occupied Planck.
 *
 * A Boxel is a cube that exactly fills the Planck it occupies. It is the
 * 3D pixel: a screen pixel has x and y, and a Boxel adds its z position.
 * When a Planck is occupied it lights up with the Boxel of PBR material
 * that occupies it. For now the PBR material is one colour: no albedo
 * texture and no triangle surface. Empty space holds no Boxel.
 */
export class Boxel {
  constructor(colour = 0xffffff) {
    if (!Number.isInteger(colour) || colour < 0 || colour > 0xffffff)
      throw new RangeError('Boxel colour must be an integer in [0, 0xFFFFFF]');
    this.colour = colour;
    Object.freeze(this);
  }

  equals(other) {
    return other instanceof Boxel && other.colour === this.colour;
  }
}
