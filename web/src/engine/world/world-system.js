import {TerrainHeight} from './terrain-height.js';
import {WorldOctree} from './world-octree.js';
import {MixelTerrain} from '../space/terrain.js';
import {WORLD_SCALE} from './world-config.js';

// World owns the spatial index and solid planet construction.
// Do not mix renderer terrain, sea level or input into collision geometry.
export class WorldSystem {
 constructor(radius,playerPosition,height=new TerrainHeight(undefined,radius)){
  this.height=height;
  // Root biomes are the 20 triangular D20 faces; cache chunks remain separate.
  this.octree=new WorldOctree({center:[0,0,0],halfSize:WORLD_SCALE.octreeHalfSize,maxDepth:WORLD_SCALE.octreeMaxDepth});
  // Dynamic broad phase and fixed Planck occupancy have separate indices.
  this.solidity=new MixelTerrain({radius,height});
  this.solidity.update(playerPosition);
  this.surface=this.solidity;
 }
}
