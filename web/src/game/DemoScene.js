/**
 * DemoScene — a small visible diorama built by assigning Boxels to Planck boxes.
 */
import { PLANCK_METRES } from '../core/constants.js';
import { Boxel } from '../core/Boxel.js';
import { MixelPacker } from '../core/MixelPacker.js';

const SOIL = new Boxel(0x5b4636, 214);
const STONE = new Boxel(0x7c8996, 228);
const STONE_LIGHT = new Boxel(0x8c99a7, 242);
const SNOW = new Boxel(0xeef3f8, 255);
const BARK = new Boxel(0x6b4a2f, 220);
const LEAF = new Boxel(0x3a7a3f, 232);
const LEAF_LIGHT = new Boxel(0x4a8f4b, 248);
const WATER = new Boxel(0x3d7fd0, 236);
const AMBER = new Boxel(0xffa62b, 255);

export class DemoScene {
  constructor(partition) {
    this.partition = partition;
  }

  /** Fill the partition with the demo boxels, in Planck coordinates. */
  build() {
    const p = this.partition;
    // Ground: 5.12 m square, soil under a grass top.
    p.assignVolume(0, 0, 0, 512, 32, 512, SOIL);
    // Grass top in 64-Planck tiles, each a 3D pixel with its own brightness.
    for (let gx = 0; gx < 512; gx += 64) {
      for (let gz = 0; gz < 512; gz += 64) {
        const tx = gx / 64;
        const tz = gz / 64;
        const brightness = 224 + ((tx * 37 + tz * 17 + tx * tz * 5) % 27);
        p.assignVolume(gx, 32, gz, gx + 64, 64, gz + 64, new Boxel(0x4f7a3c, brightness));
      }
    }
    // Stepped stone hill with a snow cap.
    p.assignVolume(128, 64, 128, 384, 128, 384, STONE);
    p.assignVolume(192, 128, 192, 320, 192, 320, STONE_LIGHT);
    p.assignVolume(224, 192, 224, 288, 256, 288, STONE);
    p.assignVolume(224, 256, 224, 288, 272, 288, SNOW);
    // Blocky tree.
    p.assignVolume(448, 64, 64, 512, 256, 128, BARK);
    p.assignVolume(384, 256, 0, 576, 384, 192, LEAF);
    p.assignVolume(448, 384, 64, 512, 448, 128, LEAF_LIGHT);
    // Water pond and an amber marker block.
    p.assignVolume(0, 64, 384, 128, 96, 512, WATER);
    p.assignVolume(448, 64, 448, 480, 96, 480, AMBER);
    return this;
  }

  /** Look-at point of the diorama in metres. */
  get centre() {
    return [256 * PLANCK_METRES, 105 * PLANCK_METRES, 256 * PLANCK_METRES];
  }

  /** Greedy Mixels of the diorama. */
  mixels() {
    return new MixelPacker(this.partition).pack();
  }

  /** Render boxes in metres for every Mixel. */
  boxes() {
    return this.mixels().map(mixel => ({
      x: mixel.minX * PLANCK_METRES,
      y: mixel.minY * PLANCK_METRES,
      z: mixel.minZ * PLANCK_METRES,
      width: mixel.width * PLANCK_METRES,
      height: mixel.height * PLANCK_METRES,
      length: mixel.length * PLANCK_METRES,
      colour: mixel.boxel.colour,
      brightness: mixel.boxel.brightness
    }));
  }
}
