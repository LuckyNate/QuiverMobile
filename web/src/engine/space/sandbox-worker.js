// Worker entry for terrain: builds one legacy terrain tile (heights plus
// packed Mixel layer records) off the main thread and transfers the typed
// arrays back. No DOM and no renderer.
import {makeTile} from './sandbox.js';
self.onmessage=({data:[i,k]})=>{
 const tile=makeTile(i,k);
 self.postMessage(tile,[tile.heights.buffer,...tile.layers.map(l=>l.records.buffer)]);
};
