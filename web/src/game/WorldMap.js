/**
 * WorldMap — the overlay map of the toroidal world.
 *
 * The map is drawn as a 6 km x 3 km rectangle: the west half is the 3 x 3
 * land biomes (each 1 km square in its grass colour), the east half is
 * open ocean. The world wraps, so the player marker is drawn at the wrapped
 * position: walking off an edge brings the marker in on the far side.
 */
import { LAND_BIOMES, OCEAN_BIOME } from '../world/Biomes.js';
import {
  WORLD_WIDTH_M,
  WORLD_DEPTH_M,
  LAND_WIDTH_M,
  BIOME_METRES,
  LAND_BIOMES_PER_SIDE,
  wrapMetresX,
  wrapMetresZ
} from '../world/WorldGrid.js';

const MAP_WIDTH = 600;
const MAP_HEIGHT = 300;
const MAP_ROWS = Math.round(WORLD_DEPTH_M / BIOME_METRES);
const MAP_COLS = Math.round(WORLD_WIDTH_M / BIOME_METRES);
const LAND_COLS = Math.round(LAND_WIDTH_M / BIOME_METRES);

const hexColour = value => `#${value.toString(16).padStart(6, '0')}`;

function label(ctx, text, x, y, size = 11) {
  ctx.font = `600 ${size}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.5)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = '#f4f8f2';
  ctx.fillText(text, x, y);
}

export class WorldMap {
  constructor({ root, canvas, closeButton }) {
    this.root = root;
    this.canvas = canvas;
    this.closeButton = closeButton;
    this.open = false;
    this.background = document.createElement('canvas');
    this.#drawBackground();
  }

  get isOpen() { return this.open; }

  /** Show or hide the map overlay. */
  setOpen(open) {
    this.open = open;
    this.root.hidden = !open;
  }

  toggled() {
    this.setOpen(!this.open);
    return this.open;
  }

  /** Draw the static biome grid once into an offscreen canvas. */
  #drawBackground() {
    const canvas = this.background;
    canvas.width = MAP_WIDTH;
    canvas.height = MAP_HEIGHT;
    const ctx = canvas.getContext('2d');
    const cellW = MAP_WIDTH / MAP_COLS;
    const cellH = MAP_HEIGHT / MAP_ROWS;
    for (let row = 0; row < MAP_ROWS; row++) {
      for (let col = 0; col < MAP_COLS; col++) {
        const x = col * cellW;
        const y = row * cellH;
        if (col < LAND_COLS) {
          const biome = LAND_BIOMES[row * LAND_BIOMES_PER_SIDE + col];
          ctx.fillStyle = hexColour(biome.surfaces.grass);
          ctx.fillRect(x, y, cellW, cellH);
          label(ctx, biome.name, x + cellW / 2, y + cellH / 2);
        } else {
          ctx.fillStyle = hexColour(OCEAN_BIOME.surfaces.water);
          ctx.fillRect(x, y, cellW, cellH);
        }
      }
    }
    label(ctx, 'Open Ocean', MAP_WIDTH * 0.75, MAP_HEIGHT / 2, 14);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.28)';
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

  /** Draw the map and the player marker at the wrapped position (metres). */
  render(x, z) {
    if (!this.open) return;
    const canvas = this.canvas;
    if (canvas.width !== MAP_WIDTH) canvas.width = MAP_WIDTH;
    if (canvas.height !== MAP_HEIGHT) canvas.height = MAP_HEIGHT;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(this.background, 0, 0);
    const mx = wrapMetresX(x) / WORLD_WIDTH_M * MAP_WIDTH;
    const mz = wrapMetresZ(z) / WORLD_DEPTH_M * MAP_HEIGHT;
    ctx.beginPath();
    ctx.arc(mx, mz, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#101820';
    ctx.stroke();
  }
}
