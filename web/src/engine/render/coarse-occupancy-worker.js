import {elevation} from '../space/sandbox.js';
// Render cache only: seeded occupancy bounds at the existing 2 m LOD.
// Coarser levels retain exact min/max of the finer occupancy samples.
self.onmessage=()=>{
 let side=512,data=new Int16Array(side*side*2);
 for(let z=0;z<side;z++)for(let x=0;x<side;x++){
  const h=elevation(x*20+10,z*20+10),i=2*(x+side*z);
  data[i]=data[i+1]=h;
 }
 for(let level=0;;level++){
  const old=data,oldSide=side;
  if(side>1){
   side/=2;data=new Int16Array(side*side*2);
   for(let z=0;z<side;z++)for(let x=0;x<side;x++){
    let lo=32767,hi=-32768;
    for(let b=0;b<2;b++)for(let a=0;a<2;a++){
     const i=2*(2*x+a+oldSide*(2*z+b));lo=Math.min(lo,old[i]);hi=Math.max(hi,old[i+1]);
    }
    const i=2*(x+side*z);data[i]=lo;data[i+1]=hi;
   }
  }
  self.postMessage({level,side:oldSide,data:old},[old.buffer]);
  if(oldSide===1)break;
 }
};
