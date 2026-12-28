/**
 * DemoScene — a small visible diorama built by assigning Volumes to Planck boxes.
 */
import { PLANCK_METRES } from '../core/constants.js';
import { Volume } from '../core/Volume.js';

const SOIL = Volume.solid(0x5b4636, 'soil');
const GRASS = Volume.solid(0x4f7a3c, 'grass');
const STONE = Volume.solid(0x7c8996, 'stone');
const STONE_LIGHT = Volume.solid(0x8c99a7, 'stone-light');
const SNOW = Volume.solid(0xeef3f8, 'snow');
const BARK = Volume.solid(0x6b4a2f, 'bark');
const LEAF = Volume.solid(0x3a7a3f, 'leaf');
const LEAF_LIGHT = Volume.solid(0x4a8f4b, 'leaf-light');
const WATER = Volume.solid(0x3d7fd0, 'water');
const AMBER = Volume.solid(0xffa62b, 'amber');

export class DemoScene {
  constructor(partition) {
    this.partition = partition;
  }

  /** Fill the partition with the demo volumes, in Planck coordinates. */
  build() {
    const p = this.partition;
    // Ground: 5.12 m square, soil under a grass top.
    p.assignVolume(0, 0, 0, 512, 32, 512, SOIL);
    p.assignVolume(0, 32, 0, 512, 64, 512, GRASS);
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

  /** Render records for every maximal uniform solid cell. */
  cells() {
    const cells = [];
    this.partition.forEachUniformCell(cell => {
      const address = cell.address;
      cells.push({
        x: address.minX * PLANCK_METRES,
        y: address.minY * PLANCK_METRES,
        z: address.minZ * PLANCK_METRES,
        edge: address.size * PLANCK_METRES,
        colour: cell.volume.colour
      });
    });
    return cells;
  }
}
