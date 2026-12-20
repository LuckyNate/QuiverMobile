import {TerrainHeight} from '../world/terrain-height.js';
import {generateRegion} from './mixel.js';

self.onmessage=({data:{origin,seed,radius}})=>{
 const result=generateRegion(origin,new TerrainHeight(seed,radius),radius);
 self.postMessage(result,[result.records.buffer]);
};
