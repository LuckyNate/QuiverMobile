/**
 * Boxel — the filled volume of an occupied Planck, a 3D pixel.
 *
 * A Boxel has one colour property (sRGB 0xRRGGBB) and one brightness
 * property in [200, 255]. Brightness scales the colour: 255 is full colour
 * and 200 is the dimmest allowed pixel. Empty space holds no Boxel.
 */
export const MIN_BRIGHTNESS = 200;
export const MAX_BRIGHTNESS = 255;

export class Boxel {
  static MIN_BRIGHTNESS = MIN_BRIGHTNESS;
  static MAX_BRIGHTNESS = MAX_BRIGHTNESS;

  constructor(colour, brightness = MAX_BRIGHTNESS) {
    if (!Number.isInteger(colour) || colour < 0 || colour > 0xffffff)
      throw new RangeError('Boxel colour must be an integer in [0, 0xFFFFFF]');
    if (!Number.isInteger(brightness) || brightness < MIN_BRIGHTNESS || brightness > MAX_BRIGHTNESS)
      throw new RangeError(`Boxel brightness must be an integer in [${MIN_BRIGHTNESS}, ${MAX_BRIGHTNESS}]`);
    this.colour = colour;
    this.brightness = brightness;
    Object.freeze(this);
  }

  equals(other) {
    return other instanceof Boxel
      && other.colour === this.colour
      && other.brightness === this.brightness;
  }
}
