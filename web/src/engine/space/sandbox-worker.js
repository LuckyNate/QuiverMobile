import {makeTile} from './sandbox.js';
self.onmessage=({data:[i,k]})=>{
 const tile=makeTile(i,k);
 self.postMessage(tile,[tile.heights.buffer,...tile.layers.map(l=>l.records.buffer)]);
};
