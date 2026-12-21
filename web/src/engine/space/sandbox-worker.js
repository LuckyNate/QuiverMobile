import {makeTile} from './sandbox.js';
// Publish finalized MIXELs while the remaining regions are being packed.
self.onmessage=({data:[i,k]})=>{
 let pending=[];
 const flush=base=>{
  if(!pending.length)return;
  const records=Uint8Array.from(pending);pending=[];
  self.postMessage({type:'records',base,records},[records.buffer]);
 };
 makeTile(i,k,{
  start:tile=>self.postMessage({type:'start',tile}),
  mixel:(base,record)=>{
   pending.push(...record);
   if(pending.length>=32*6)flush(base);
  },
  layer:({base,trees})=>{flush(base);self.postMessage({type:'layer',base,trees})}
 });
 self.postMessage({type:'done'});
};
