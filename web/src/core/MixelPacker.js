/**
 * MixelPacker — greedy packing of a PlanckPartition into Mixels.
 *
 * The packer reads every maximal uniform occupied octree cell of the
 * partition. Cells that share one Boxel and one octree level are one group.
 * Within a group the packer scans cells in (y, z, x) order. For each free
 * cell it grows a new Mixel greedily: all free cells along +X become its
 * width, then whole rows along +Z become its length, then whole slabs
 * along +Y become its height. The claimed cells leave the group and the
 * next free cell starts the next Mixel. Every occupied Planck ends in
 * exactly one Mixel.
 */
import { CellAddress } from './CellAddress.js';
import { Mixel } from './Mixel.js';

const LEVEL_COUNT = 16;
const cellKey = (x, y, z) => `${x},${y},${z}`;

export class MixelPacker {
  constructor(partition) {
    this.partition = partition;
  }

  /** Pack every occupied Planck of the partition into disjoint Mixels. */
  pack() {
    const groups = new Map();
    this.partition.forEachUniformCell(cell => {
      const address = cell.address;
      const boxel = cell.boxel;
      const groupKey = (boxel.colour * 256 + boxel.brightness) * LEVEL_COUNT + address.level;
      let group = groups.get(groupKey);
      if (!group) {
        group = { boxel, size: address.size, cells: new Map() };
        groups.set(groupKey, group);
      }
      group.cells.set(cellKey(address.x, address.y, address.z), { x: address.x, y: address.y, z: address.z });
    });

    const mixels = [];
    for (const group of groups.values()) {
      const { boxel, size, cells } = group;
      const ordered = [...cells.values()].sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
      for (const start of ordered) {
        if (!cells.has(cellKey(start.x, start.y, start.z))) continue;

        let width = 1;
        while (cells.has(cellKey(start.x + width, start.y, start.z))) width++;

        let length = 1;
        growLength: while (true) {
          for (let dx = 0; dx < width; dx++) {
            if (!cells.has(cellKey(start.x + dx, start.y, start.z + length))) break growLength;
          }
          length++;
        }

        let height = 1;
        growHeight: while (true) {
          for (let dz = 0; dz < length; dz++) {
            for (let dx = 0; dx < width; dx++) {
              if (!cells.has(cellKey(start.x + dx, start.y + height, start.z + dz))) break growHeight;
            }
          }
          height++;
        }

        for (let dy = 0; dy < height; dy++) {
          for (let dz = 0; dz < length; dz++) {
            for (let dx = 0; dx < width; dx++) {
              cells.delete(cellKey(start.x + dx, start.y + dy, start.z + dz));
            }
          }
        }

        mixels.push(new Mixel(
          CellAddress.planck(start.x * size, start.y * size, start.z * size),
          width * size,
          height * size,
          length * size,
          boxel
        ));
      }
    }

    mixels.sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
    return mixels;
  }
}
