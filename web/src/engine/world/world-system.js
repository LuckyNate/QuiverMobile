import {TerrainHeight} from './terrain-height.js';
import {WorldOctree} from './world-octree.js';
import {BoxelTerrain} from '../space/terrain.js';
import {WORLD_SCALE} from './world-config.js';

// World owns the spatial index and solid planet construction.
// Do not mix renderer terrain, sea level or input into collision geometry.
export class WorldSystem {
 constructor(radius,playerPosition,height=new TerrainHeight()){
  this.height=height;
  // Root biomes are the 20 triangular D20 faces; cache chunks remain separate.
  this.octree=new WorldOctree({center:[0,0,0],halfSize:WORLD_SCALE.octreeHalfSize,maxDepth:WORLD_SCALE.octreeMaxDepth});
  // Solid terrain is 4 m boxel chunks in the 36-level nested octree.
  // The same occupancy is the render shape and the physics shape.
  this.boxels=new BoxelTerrain({radius,height});
  this.boxels.update(playerPosition);
  this.solidity=this.boxels;
  this.surface=this.boxels;
 }
}
