import {pack} from './mixel.js';
import {waterLayerMask} from './sandbox.js';
// Same greedy volumetric packing; emit only finalized, non-overlapping
// MIXELs in small messages so the render thread never performs packing.
self.onmessage=({data:{tile,base,deviations}})=>{
 const {mask,count}=waterLayerMask(tile,base,deviations);
 let pending=[];
 const flush=()=>{
  if(!pending.length)return;
  const records=Uint8Array.from(pending);pending=[];
  self.postMessage({records},[records.buffer]);
 };
 pack(mask,count,(...r)=>{
  pending.push(...r);
  if(pending.length>=32*6)flush();
 });
 flush();self.postMessage({done:true});
};
