// Worker entry for water: owns one SPH Fluid instance, advances it by dt for
// one player body, and posts the changed wet-Planck records back as one
// transferable buffer. No DOM and no renderer.
import {Fluid} from './water-fluid.js';
const fluid=new Fluid();
self.onmessage=({data:{dt,body}})=>{
 const changes=fluid.advance(dt,body);
 self.postMessage(changes,[changes.buffer]);
};
