import {Fluid} from './water-fluid.js';
const fluid=new Fluid();
self.onmessage=({data:{dt,body}})=>{
 const changes=fluid.advance(dt,body);
 self.postMessage(changes,[changes.buffer]);
};
