import * as T from 'three';
import {PER_METER,CHUNK,WIDTH,offset} from '../space/mixel.js';
import {tileId} from '../space/sandbox.js';
import {vertex,fragment} from './occupancy-ray.js';
import {buildRegionTree,addressBucket} from './occupancy-tree.js';

// A region contains only occupied volume records at integer Planck origins.
// The GPU cache is an address table and extent array, not geometric data.
class Region {
 constructor(){this.records=new Map();this.ready=false;this.tree=null}
 add(records,seen){
  let changed=false;
  for(let i=0;i<records.length;i+=6){
   const x=records[i],y=records[i+1],z=records[i+2],key=offset(x,y,z);
   seen?.add(key);
   const incoming=records.slice(i,i+6),old=this.records.get(key);
   if(!old||incoming.some((v,j)=>v!==old[j])){this.records.set(key,incoming);this.tree=null;changed=true}
  }
  return changed;
 }
 finish(seen){
  let changed=!this.ready;
  for(const key of this.records.keys())if(!seen.has(key)){this.records.delete(key);this.tree=null;changed=true}
  this.ready=true;return changed;
 }
 index(){return this.tree??=buildRegionTree(this.records.values())}
 array(){
  const result=new Uint8Array(this.records.size*6);let i=0;
  for(const r of this.records.values()){result.set(r,i);i+=6}
  return result;
 }
}
const packed=(a,b,c)=>a|(b<<7)|(c<<14);
const regionAddress=(tile,base,material)=>1+2*(tile.i+128*(tile.k+256*(base/CHUNK+128)))+material;
export class SandboxView {
 constructor(canvas){
  this.canvas=canvas;
  const gl=this.gl=canvas.getContext('webgl2',{antialias:false,depth:false,stencil:false,powerPreference:'high-performance'});
  if(!gl)throw Error('Volumetric rendering requires WebGL2');
  const compile=(type,src)=>{
   const shader=gl.createShader(type);gl.shaderSource(shader,src);gl.compileShader(shader);
   if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader));
   return shader;
  };
  const program=this.program=gl.createProgram(),vs=compile(gl.VERTEX_SHADER,vertex),fs=compile(gl.FRAGMENT_SHADER,fragment);
  gl.attachShader(program,vs);gl.attachShader(program,fs);gl.linkProgram(program);
  gl.deleteShader(vs);gl.deleteShader(fs);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);gl.bindVertexArray(gl.createVertexArray());
  this.uniform={};
  for(const key of ['addresses','volumes','coarse','nodes','hashMask','hashWidth','volumeWidth','nodeWidth','coarseReady','resolution','eye','forward','right','up','lens','showGrid','showVolume','maxNearY'])
   this.uniform[key]=gl.getUniformLocation(program,key);
  this.textures=Array.from({length:4},()=>gl.createTexture());this.textureSizes=new Map();
  for(let i=0;i<4;i++){
   gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,this.textures[i]);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,i===2?gl.NEAREST_MIPMAP_NEAREST:gl.NEAREST);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  }
  gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,this.textures[2]);
  gl.texStorage2D(gl.TEXTURE_2D,10,gl.RG16I,512,512);
  gl.uniform1i(this.uniform.addresses,0);gl.uniform1i(this.uniform.volumes,1);gl.uniform1i(this.uniform.coarse,2);gl.uniform1i(this.uniform.nodes,3);
  this.coarseReady=false;
  this.coarseWorker=new Worker(new URL('./coarse-occupancy-worker.js',import.meta.url),{type:'module'});
  this.coarseWorker.onmessage=({data:{level,side,data}})=>{
   gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,this.textures[2]);
   gl.texSubImage2D(gl.TEXTURE_2D,level,0,0,side,side,gl.RG_INTEGER,gl.SHORT,data);
   if(level===3)this.coarseBounds=data;
   if(side===1){this.coarseReady=true;this.coarseWorker.terminate()}
  };
  this.coarseWorker.postMessage(0);
  this.camera=new T.PerspectiveCamera(68,1,.035,660);
  this.forward=new T.Vector3();this.right=new T.Vector3();this.up=new T.Vector3();
  this.grid={value:0};this.mode={value:0};
  this.batches=new Map();this.waterJobs=new Map();this.waterJob=null;this.dataDirty=true;this.count=0;
  this.waterPacker=new Worker(new URL('../space/water-pack-worker.js',import.meta.url),{type:'module'});
  this.waterPacker.onmessage=({data})=>this.waterPacked(data);
  this.waterPacker.onerror=e=>{console.error('Water packer:',e.message);this.waterJob=null};
 }
 queueWater(id,base){
  const batch=this.batches.get(id);if(!batch)return;
  this.waterJobs.set(id+':'+base,{id,base,batch});this.pumpWater();
 }
 pumpWater(){
  if(this.waterJob)return;
  for(const [key,job] of this.waterJobs){
   this.waterJobs.delete(key);
   if(this.batches.get(job.id)!==job.batch)continue;
   this.waterJob={...job,seen:new Set()};
   const {i,k,heights}=job.batch.tile,deviations=[];
   for(const v of this.water.byTile.get(job.id)?.values()??[])
    if(v.y>=job.base&&v.y<job.base+CHUNK)deviations.push(v);
   this.waterPacker.postMessage({tile:{i,k,heights},base:job.base,deviations});return;
  }
 }
 waterPacked({records,done}){
  const job=this.waterJob;if(!job)return;
  const {id,base,batch,seen}=job;
  if(this.batches.get(id)===batch){
   let layer=batch.water.get(base);
   if(!layer){batch.water.set(base,layer=new Region());this.dataDirty=true}
   if(records?.length&&layer.add(records,seen))this.dataDirty=true;
   if(done&&layer.finish(seen))this.dataDirty=true;
  }
  if(done){this.waterJob=null;this.pumpWater()}
 }
 install(tile){
  const id=tileId(tile.i,tile.k);if(this.batches.has(id))return;
  const batch={tile,terrain:new Map(),water:new Map()};this.batches.set(id,batch);
  for(const level of tile.layers)if(level){
   this.terrainRecords(id,level.base,level.records);this.terrainLayer(id,level.base,level.trees);
  }
  let low=Math.min(0,...tile.heights),high=0;
  for(const {y} of this.water.byTile.get(id)?.values()??[]){low=Math.min(low,y);high=Math.max(high,y+1)}
  for(let base=Math.floor(low/CHUNK)*CHUNK;base<high;base+=CHUNK)this.queueWater(id,base);
  this.dataDirty=true;
 }
 terrainRecords(id,base,records){
  const batch=this.batches.get(id);if(!batch||!records?.length)return;
  let layer=batch.terrain.get(base);if(!layer)batch.terrain.set(base,layer=new Region());
  layer.add(records);this.dataDirty=true;
 }
 terrainLayer(id,base,trees){
  const batch=this.batches.get(id);if(!batch)return;
  let layer=batch.terrain.get(base);if(!layer)batch.terrain.set(base,layer=new Region());
  layer.ready=true;
  batch.tile.layers[(base-batch.tile.base)/CHUNK]={base,trees,records:layer.array()};
  this.dataDirty=true;
 }
 remove(id){
  if(!this.batches.has(id))return;
  for(const [key,job] of this.waterJobs)if(job.id===id)this.waterJobs.delete(key);
  this.batches.delete(id);this.dataDirty=true;
 }
 // Keep GPU storage across snapshots; only the addressed data changes.
 uploadData(unit,w,h,internal,format,data){
  const gl=this.gl,prior=this.textureSizes.get(unit);
  gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,this.textures[unit]);
  if(!prior||prior.w!==w||prior.h<h){
   const height=Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE),2**Math.ceil(Math.log2(h)));
   if(height<h)throw Error('Occupancy cache exceeds GPU texture capacity');
   gl.texImage2D(gl.TEXTURE_2D,0,internal,w,height,0,format,gl.UNSIGNED_INT,null);
   this.textureSizes.set(unit,{w,h:height});
  }
  gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,w,h,format,gl.UNSIGNED_INT,data);
 }
 // Each occupied prism is encoded as two integers: its address and extent.
 // A sparse hash of the original region addresses indexes those records.
 upload(){
  const gl=this.gl,regions=[];
  let count=0,nodeCount=0;this.detailMaxY=-512;
  for(const {tile,terrain,water} of this.batches.values())
   for(const [material,layers] of [[0,terrain],[1,water]])
    for(const [base,layer] of layers){
     const tree=layer.index();
     let low=40,high=0;
     for(const r of layer.records.values()){low=Math.min(low,r[1]);high=Math.max(high,r[1]+r[4])}
     if(layer.records.size)this.detailMaxY=Math.max(this.detailMaxY,(base+high)/PER_METER);
     regions.push({key:regionAddress(tile,base,material),layer,start:count,tree,nodeStart:nodeCount,low,high});
     count+=layer.records.size;nodeCount+=tree.length;
    }
  let capacity=1;while(capacity<2*(regions.length+1))capacity*=2;
  const hashWidth=Math.min(256,capacity),hashHeight=capacity/hashWidth;
  const volumeWidth=256,volumeHeight=Math.max(1,Math.ceil(count/volumeWidth));
  const nodeWidth=1024,nodeHeight=Math.max(1,Math.ceil(nodeCount/nodeWidth));
  const table=new Uint32Array(capacity*4),volumes=new Uint32Array(volumeWidth*volumeHeight*2),nodes=new Uint32Array(nodeWidth*nodeHeight);
  for(const {key,layer,start,tree,nodeStart,low,high} of regions){
   let slot=addressBucket(key,capacity-1);
   while(table[slot*4])slot=(slot+1)&(capacity-1);
   table.set([key,nodeStart,start,(+layer.ready)|(layer.records.size?2:0)|(low<<2)|(high<<8)],slot*4);nodes.set(tree,nodeStart);
   let i=start*2;
   for(const r of layer.records.values()){
    volumes[i++]=packed(r[0],r[1],r[2]);volumes[i++]=packed(r[3],r[4],r[5]);
   }
  }
  this.uploadData(0,hashWidth,hashHeight,gl.RGBA32UI,gl.RGBA_INTEGER,table);
  this.uploadData(1,volumeWidth,volumeHeight,gl.RG32UI,gl.RG_INTEGER,volumes);
  this.uploadData(3,nodeWidth,nodeHeight,gl.R32UI,gl.RED_INTEGER,nodes);
  gl.uniform1i(this.uniform.nodeWidth,nodeWidth);
  gl.uniform1ui(this.uniform.hashMask,capacity-1);gl.uniform1i(this.uniform.hashWidth,hashWidth);gl.uniform1i(this.uniform.volumeWidth,volumeWidth);
  this.count=count;this.dataDirty=false;
 }
 render(position,yaw,pitch){
  for(const [id,layers] of this.water.dirtyLayers)for(const base of layers)this.queueWater(id,base);
  this.water.dirtyLayers.clear();this.water.dirty.clear();
  const gl=this.gl,c=this.camera,u=this.uniform;
  c.position.copy(position);c.rotation.set(pitch,yaw,0,'YXZ');c.updateMatrixWorld();
  this.forward.set(0,0,-1).applyQuaternion(c.quaternion);
  this.right.set(1,0,0).applyQuaternion(c.quaternion);
  this.up.set(0,1,0).applyQuaternion(c.quaternion);
  gl.useProgram(this.program);if(this.dataDirty)this.upload();
  gl.uniform2f(u.resolution,this.canvas.width,this.canvas.height);
  gl.uniform3f(u.eye,position.x,position.y,position.z);
  gl.uniform3f(u.forward,this.forward.x,this.forward.y,this.forward.z);
  gl.uniform3f(u.right,this.right.x,this.right.y,this.right.z);
  gl.uniform3f(u.up,this.up.x,this.up.y,this.up.z);
  gl.uniform1f(u.lens,Math.tan(c.fov*Math.PI/360));
  gl.uniform1f(u.showGrid,this.grid.value);gl.uniform1f(u.showVolume,this.mode.value);
  gl.uniform1i(u.coarseReady,+this.coarseReady);
  // Upper bound of all occupied detailed regions and the same coarse
  // cells intersecting the 16 m detailed traversal. Skip sky, not matter.
  let maxNearY=Math.max(0,this.detailMaxY);
  if(this.coarseReady&&this.coarseBounds){
   for(let z=Math.floor((position.z-16)/16);z<=Math.floor((position.z+16)/16);z++)
    for(let x=Math.floor((position.x-16)/16);x<=Math.floor((position.x+16)/16);x++){
     const i=2*((x&63)+64*(z&63))+1;
     maxNearY=Math.max(maxNearY,this.coarseBounds[i]/PER_METER);
    }
  }
  gl.uniform1f(u.maxNearY,maxNearY);
  // A single screen-space invocation launches camera rays. It represents
  // no matter, and no geometric primitive is created for any occupied cell.
  gl.drawArrays(gl.TRIANGLES,0,3);
  return this.count;
 }
 resize(){
  const scale=Math.min(devicePixelRatio,1.6);
  this.canvas.width=Math.round(innerWidth*scale);this.canvas.height=Math.round(innerHeight*scale);
  this.canvas.style.width=innerWidth+'px';this.canvas.style.height=innerHeight+'px';
  this.camera.aspect=innerWidth/innerHeight;this.camera.updateProjectionMatrix();
  this.gl.viewport(0,0,this.canvas.width,this.canvas.height);
 }
}
