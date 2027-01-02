/**
 * WorldMap — the live corner minimap of the toroidal world.
 *
 * The minimap is a small canvas in the top-right corner, in the place of
 * the old Map and Avatar buttons. The map is drawn as a 6 km x 6 km
 * square: the 3 x 3 land biomes (each 1 km square in its grass colour) sit
 * in the middle, 1 km of ocean on their west and north sides and 2 km on
 * their east and south sides, so 3 km of open ocean crosses the wrap.
 *
 * Open water is coloured by the distance to the shore, like the 3D water:
 * light cyan at the coast, dark blue-black in the middle of the ocean.
 *
 * The minimap scrolls with the player: the marker stays at the centre with
 * an arrow for the facing, and the land and ocean tiles slide around it.
 * The tiles repeat on the wrapped world, so the minimap stays continuous
 * across every edge.
 */
import { LAND_BIOMES, OCEAN_BIOME } from '../world/Biomes.js';
import { waterColourAt } from '../world/Heightfield.js';
import {
  WORLD_WIDTH_M,
  WORLD_DEPTH_M,
  LAND_WIDTH_M,
  LAND_DEPTH_M,
  LAND_ORIGIN_X_M,
  LAND_ORIGIN_Z_M,
  BIOME_METRES,
  LAND_BIOMES_PER_SIDE,
  shoreDistanceMetres
} from '../world/WorldGrid.js';

const MAP_WIDTH = 600;
const MAP_HEIGHT = 600;
const MAP_COLS = Math.round(WORLD_WIDTH_M / BIOME_METRES);
const MAP_ROWS = Math.round(WORLD_DEPTH_M / BIOME_METRES);
const LAND_COL = Math.round(LAND_ORIGIN_X_M / BIOME_METRES);
const LAND_ROW = Math.round(LAND_ORIGIN_Z_M / BIOME_METRES);
const LAND_COLS = Math.round(LAND_WIDTH_M / BIOME_METRES);
const LAND_ROWS = Math.round(LAND_DEPTH_M / BIOME_METRES);

const hexColour = value => `#${value.toString(16).padStart(6, '0')}`;

export class WorldMap {
  constructor({ canvas }) {
    this.canvas = canvas;
    this.background = document.createElement('canvas');
    this.#drawBackground();
  }

  /** Draw the static biome grid once into an offscreen canvas. */
  #drawBackground() {
    const canvas = this.background;
    canvas.width = MAP_WIDTH;
    canvas.height = MAP_HEIGHT;
    const ctx = canvas.getContext('2d');
    // Ocean colour follows the same shore-distance ramp as the 3D water.
    const metresPerPixel = BIOME_METRES / (MAP_WIDTH / MAP_COLS);
    const image = ctx.createImageData(MAP_WIDTH, MAP_HEIGHT);
    const pixels = image.data;
    const ramp = OCEAN_BIOME.waterRamp;
    for (let py = 0; py < MAP_HEIGHT; py++) {
      const z = (py + 0.5) * metresPerPixel;
      for (let px = 0; px < MAP_WIDTH; px++) {
        const x = (px + 0.5) * metresPerPixel;
        const colour = waterColourAt(shoreDistanceMetres(x, z), ramp);
        const at = (py * MAP_WIDTH + px) * 4;
        pixels[at] = (colour >> 16) & 255;
        pixels[at + 1] = (colour >> 8) & 255;
        pixels[at + 2] = colour & 255;
        pixels[at + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    const cellW = MAP_WIDTH / MAP_COLS;
    const cellH = MAP_HEIGHT / MAP_ROWS;
    for (let row = 0; row < MAP_ROWS; row++) {
      for (let col = 0; col < MAP_COLS; col++) {
        const landCol = col - LAND_COL;
        const landRow = row - LAND_ROW;
        if (landCol >= 0 && landCol < LAND_COLS && landRow >= 0 && landRow < LAND_ROWS) {
          const biome = LAND_BIOMES[landRow * LAND_BIOMES_PER_SIDE + landCol];
          ctx.fillStyle = hexColour(biome.surfaces.grass);
          ctx.fillRect(col * cellW, row * cellH, cellW, cellH);
        }
      }
    }
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.22)';
    ctx.lineWidth = 1;
    for (let col = 0; col <= MAP_COLS; col++) {
      const x = Math.round(col * cellW) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, MAP_HEIGHT);
      ctx.stroke();
    }
    for (let row = 0; row <= MAP_ROWS; row++) {
      const y = Math.round(row * cellH) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(MAP_WIDTH, y);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.strokeRect(0.5, 0.5, MAP_WIDTH - 1, MAP_HEIGHT - 1);
  }

  /**
   * Draw the minimap scrolled so the player is at the centre. x, z are the
   * player's unwrapped position in metres; facing is the heading (0 = +z).
   */
  render(x, z, facing = 0) {
    const canvas = this.canvas;
    if (canvas.width !== MAP_WIDTH) canvas.width = MAP_WIDTH;
    if (canvas.height !== MAP_HEIGHT) canvas.height = MAP_HEIGHT;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#1c3a4a';
    ctx.fillRect(0, 0, MAP_WIDTH, MAP_HEIGHT);
    const centreX = MAP_WIDTH / 2;
    const centreY = MAP_HEIGHT / 2;
    const scaleX = MAP_WIDTH / WORLD_WIDTH_M;
    const scaleY = MAP_HEIGHT / WORLD_DEPTH_M;
    // A copy of the map sits at every wrap lattice point: 6 km in x and
    // 6 km in z. Draw the copies around the player so the centre of the
    // canvas is the player's own spot.
    const a0 = Math.floor(x / WORLD_WIDTH_M);
    const b0 = Math.floor(z / WORLD_DEPTH_M);
    for (let b = b0 - 1; b <= b0 + 1; b++) {
      for (let a = a0 - 1; a <= a0 + 1; a++) {
        const tx = centreX + (a * WORLD_WIDTH_M - x) * scaleX;
        const ty = centreY + (b * WORLD_DEPTH_M - z) * scaleY;
        ctx.drawImage(this.background, tx, ty);
      }
    }
    // Facing arrow under the fixed marker; facing 0 points down (+z).
    ctx.save();
    ctx.translate(centreX, centreY);
    ctx.rotate(-facing);
    ctx.beginPath();
    ctx.moveTo(0, 22);
    ctx.lineTo(-9, 7);
    ctx.lineTo(9, 7);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#101820';
    ctx.stroke();
    ctx.restore();
    ctx.beginPath();
    ctx.arc(centreX, centreY, 8, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#101820';
    ctx.stroke();
  }
}
