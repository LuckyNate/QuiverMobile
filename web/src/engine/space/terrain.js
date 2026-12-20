import {CHUNK,WIDTH,PER_METER,REGION,EARTH,generateRegion,occupied} from './mixel.js';
import {TerrainHeight} from '../world/terrain-height.js';

// Legacy aligned-cube API retained for callers of BoxelTerrain.
// Solid terrain occupancy. The world is solid below the terrain heightmap.
// The 4 span chunk (level-12 boxel) is the layer: a chunk below the surface is
// that one boxel. Where the surface crosses a chunk, boxels fill the heightmap
// from the solid chunk layer up to the surface; Occupancy merges them as far as
// they fit. There is no separate cube size for terrain.
// Only legacy callers use spans. The runtime uses PER_METER from mixel.js.

import {Occupancy} from './occupancy.js';
import {PLANCK_LEVEL,PLANCKS_PER_SPAN,SPAN_LEVEL,TOP_LEVEL} from './units.js';
import {TERRAIN_AMPLITUDE_RATIO} from '../world/terrain-height.js';

export const CHUNK_LEVEL=SPAN_LEVEL+2; // 2^12 pl = 4096 pl = 4 spans
export const CHUNK_SPANS=2**(CHUNK_LEVEL-SPAN_LEVEL); // 4 spans
export const FILL_LEVEL=PLANCK_LEVEL; // finest surface boxel: 1 planck
const CHUNK_PLANCKS=2**CHUNK_LEVEL;
const CHUNK_MARGIN=2; // spans kept clear when one 4 span chunk test is used
const CLEAR_TOLERANCE=.025; // spans of contact penetration allowed before blocked

function segmentBoxDistanceSquared(a,b,min,max){
 const dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z;
 const at=t=>{
  const x=a.x+dx*t,y=a.y+dy*t,z=a.z+dz*t;
  const ex=x<min[0]?min[0]-x:(x>max[0]?x-max[0]:0);
  const ey=y<min[1]?min[1]-y:(y>max[1]?y-max[1]:0);
  const ez=z<min[2]?min[2]-z:(z>max[2]?z-max[2]:0);
  return ex*ex+ey*ey+ez*ez;
 };
 // Distance squared from a point on the segment to a box is convex in t.
 let lo=0,hi=1;
 for(let i=0;i<32;i++){
  const m1=lo+(hi-lo)/3,m2=hi-(hi-lo)/3;
  if(at(m1)<at(m2))hi=m2;else lo=m1;
 }
 return Math.min(at(0),at(1),at((lo+hi)/2));
}

class TerrainContacts {
 // Static collision boxes for the solids overlapping the query bounds.
 query(bounds){
  const out=[];
  for(const b of this.solids(bounds.min,bounds.max)){
   if(b.max[0]<bounds.min[0]||b.min[0]>bounds.max[0]||
      b.max[1]<bounds.min[1]||b.min[1]>bounds.max[1]||
      b.max[2]<bounds.min[2]||b.min[2]>bounds.max[2])continue;
   out.push({id:b.id,kind:'static',shape:'box',owner:'planet',
    box:{min:[...b.min],max:[...b.max]}});
  }
  return out;
 }
 // Conservative radial band: states whether any planet solidity can be here.
 mayContainBoundary(box){
  const outer=this.radius*(1+TERRAIN_AMPLITUDE_RATIO);
  const inner=this.radius*(1-TERRAIN_AMPLITUDE_RATIO);
  let nearest2=0,farthest2=0;
  for(let i=0;i<3;i++){
   const nearest=Math.max(0,box.min[i],-box.max[i]);
   nearest2+=nearest*nearest;
   const farthest=Math.max(Math.abs(box.min[i]),Math.abs(box.max[i]));
   farthest2+=farthest*farthest;
  }
  return nearest2<=outer*outer&&farthest2>=inner*inner;
 }
 overlapsBox(p,radius,min,max){
  let distance2=0;
  for(let i=0;i<3;i++){
   const v=i===0?p.x:i===1?p.y:p.z;
   const delta=v<min[i]?min[i]-v:(v>max[i]?v-max[i]:0);
   distance2+=delta*delta;
  }
  const threshold=Math.max(0,radius-CLEAR_TOLERANCE);
  return threshold>0?distance2<threshold*threshold:distance2===0;
 }
 // Is this sphere clear of terrain?
 clearSphere(p,extent){
  const b=this.solids([p.x-extent,p.y-extent,p.z-extent],[p.x+extent,p.y+extent,p.z+extent]);
  for(const solid of b){
   if(p.x+extent<solid.min[0]||p.x-extent>solid.max[0]||
      p.y+extent<solid.min[1]||p.y-extent>solid.max[1]||
      p.z+extent<solid.min[2]||p.z-extent>solid.max[2])continue;
   if(this.overlapsBox(p,extent,solid.min,solid.max))return false;
  }
  return true;
 }
 // Is this capsule (axis along local up) clear of terrain?
 clearCapsule(p,halfHeight,radius){
  const length=Math.hypot(p.x,p.y,p.z);
  const up=length>1e-9?{x:p.x/length,y:p.y/length,z:p.z/length}:{x:0,y:0,z:1};
  const a={x:p.x-up.x*halfHeight,y:p.y-up.y*halfHeight,z:p.z-up.z*halfHeight};
  const b={x:p.x+up.x*halfHeight,y:p.y+up.y*halfHeight,z:p.z+up.z*halfHeight};
  const min=[Math.min(a.x,b.x)-radius,Math.min(a.y,b.y)-radius,Math.min(a.z,b.z)-radius];
  const max=[Math.max(a.x,b.x)+radius,Math.max(a.y,b.y)+radius,Math.max(a.z,b.z)+radius];
  const threshold=Math.max(0,radius-CLEAR_TOLERANCE);
  for(const solid of this.solids(min,max)){
   if(solid.max[0]<min[0]||solid.min[0]>max[0]||
      solid.max[1]<min[1]||solid.min[1]>max[1]||
      solid.max[2]<min[2]||solid.min[2]>max[2])continue;
   const distance2=segmentBoxDistanceSquared(a,b,solid.min,solid.max);
   if(threshold>0?distance2<threshold*threshold:distance2===0)return false;
  }
  return true;
 }
 // Radial distance from the planet centre to the top of the terrain along
 // the ray through this point. Used by the walking ground check.
 groundRadius(p){
  const px=p.x??p[0],py=p.y??p[1],pz=p.z??p[2];
  const distance=Math.hypot(px,py,pz);
  if(distance<1e-9)return 0;
  const n=[px/distance,py/distance,pz/distance];
  let best=0;
  const sample=this.height?this.height.radius({x:n[0],y:n[1],z:n[2]},this.radius):this.radius;
  const centre=n.map(v=>v*sample);
  const lo=centre.map(v=>v-1),hi=centre.map(v=>v+1);
  for(const solid of this.solids(lo,hi)){
   let tmin=0,tmax=Infinity,hit=true;
   for(let axis=0;axis<3;axis++){
    const d=n[axis],min=solid.min[axis],max=solid.max[axis];
    if(Math.abs(d)<1e-12){
     if(min>0||max<0){hit=false;break;}
    }else{
     let t1=min/d,t2=max/d;
     if(t1>t2){const t=t1;t1=t2;t2=t;}
     if(t1>tmin)tmin=t1;
     if(t2<tmax)tmax=t2;
     if(tmin>tmax){hit=false;break;}
    }
   }
   if(hit&&tmax>best)best=tmax;
  }
  if(best>0)return best;
  return sample;
 }
}

// Published regions are immutable. Workers only deliver integer records and
// the two occupancy trees. Render and contact queries share the same records.
function bin(x,y,z){return x+REGION[0]*(z+REGION[2]*y)}
function regionKey(x,y,z){return x+','+y+','+z}
function regionAt(p){
 return [Math.floor(p.x/REGION[0]),Math.floor(p.y/REGION[1]),Math.floor(p.z/REGION[2])];
}
function publish(job,{trees,records,count}){
 const {key,origin}=job;
 const min=origin.map(n=>n/PER_METER),max=min.map((n,i)=>n+REGION[i]);
 const mixels=[];
 let remaining=count;
 for(let i=0;i<records.length;i+=6){
  const x=origin[0]+records[i],y=origin[1]+records[i+1],z=origin[2]+records[i+2];
  const w=records[i+3],h=records[i+4],l=records[i+5];
  const lo=[x/PER_METER,y/PER_METER,z/PER_METER];
  const hi=[(x+w)/PER_METER,(y+h)/PER_METER,(z+l)/PER_METER];
  mixels.push({x,y,z,w,h,l,min:lo,max:hi,material:EARTH,
   id:'mixel:'+regionKey(x,y,z)+':'+regionKey(w,h,l)});
  remaining-=w*h*l;
 }
 if(remaining)throw Error('Invalid MIXEL region '+key);
 // Index references in metre bins. Large MIXELs remain single occupants.
 // Only the candidate region needs a dense owner map, discarded after packing.
 const bins=new Array(REGION[0]*REGION[1]*REGION[2]);
 for(const b of mixels){
  const start=b.min.map((v,i)=>Math.floor(v)-min[i]);
  const end=b.max.map((v,i)=>Math.ceil(v)-min[i]);
  for(let y=start[1];y<end[1];y++)for(let z=start[2];z<end[2];z++)for(let x=start[0];x<end[0];x++){
   (bins[bin(x,y,z)]??=[]).push(b);
  }
 }
 return {min,max,origin,trees,mixels,count,bins};
}

export class MixelTerrain extends TerrainContacts {
 constructor({radius,height,reach=16}){
  super();
  this.radius=radius;
  this.height=height;
  this.reach=reach;
  this.regions=new Map();
  this.version=0;
  this.changes=[];
  this.count=0;
  this.pending=[];
  this.completed=[];
  this.workers=[];
  this.center=null;
  this.ready=false;
  if(typeof Worker!=='undefined'&&height.constructor===TerrainHeight){
   try{
    for(let i=0;i<2;i++){
     const worker=new Worker(new URL('./mixel-worker.js',import.meta.url),{type:'module'});
     const slot={worker,job:null};
     this.workers.push(slot);
     worker.onmessage=({data})=>{
      if(this.wanted.has(slot.job.key))this.completed.push({job:slot.job,data});
      slot.job=null;
      this.dispatch();
     };
     worker.onerror=event=>{
      event.preventDefault();
      console.warn('MIXEL worker unavailable, using local generation',event.message);
      for(const s of this.workers)s.worker.terminate();
      this.workers=[];this.center=null;
     };
    }
   }catch{
    for(const s of this.workers)s.worker.terminate();
    this.workers=[];
   }
  }
 }
 dispatch(){
  for(const slot of this.workers){
   if(slot.job||!this.pending.length||this.completed.length>=6)continue;
   slot.job=this.pending.shift();
   slot.worker.postMessage({origin:slot.job.origin,radius:this.radius,seed:this.height.seed});
  }
 }
 plan(player){
  const pos=[player.x,player.y,player.z];
  const wanted=new Set(),pending=[];
  const busy=new Set(this.workers.map(s=>s.job?.key));
  for(const item of this.completed)busy.add(item.job.key);
  const low=pos.map((n,i)=>Math.floor((n-this.reach)/REGION[i]));
  const high=pos.map((n,i)=>Math.floor((n+this.reach)/REGION[i]));
  for(let x=low[0];x<=high[0];x++)for(let y=low[1];y<=high[1];y++)for(let z=low[2];z<=high[2];z++){
   const key=regionKey(x,y,z);
   wanted.add(key);
   if(this.regions.has(key)||busy.has(key))continue;
   const origin=[x*WIDTH,y*CHUNK,z*CHUNK];
   const distance=Math.max(...origin.map((n,i)=>Math.max(0,Math.abs(n/PER_METER+REGION[i]/2-pos[i])-REGION[i]/2)));
   pending.push({key,origin,distance});
  }
  this.wanted=wanted;
  this.pending=pending.sort((a,b)=>a.distance-b.distance);
 }
 covers(p,margin){
  const lo=regionAt({x:p.x-margin,y:p.y-margin,z:p.z-margin});
  const hi=regionAt({x:p.x+margin,y:p.y+margin,z:p.z+margin});
  for(let x=lo[0];x<=hi[0];x++)for(let y=lo[1];y<=hi[1];y++)for(let z=lo[2];z<=hi[2];z++)
   if(!this.regions.has(regionKey(x,y,z)))return false;
  return true;
 }
 update(player){
  const center=regionKey(Math.floor(player.x/2),Math.floor(player.y/2),Math.floor(player.z/2));
  if(center!==this.center){
   this.center=center;
   this.plan(player);
  }
  const version=this.version;
  this.changes=[];
  if(!this.workers.length&&this.pending.length){
   const job=this.pending.shift();
   this.completed.push({job,data:generateRegion(job.origin,this.height,this.radius)});
  }
  while(this.completed.length){
   const {job,data}=this.completed.shift();
   if(!this.wanted.has(job.key)||this.regions.has(job.key))continue;
   const region=publish(job,data);
   this.regions.set(job.key,region);
   this.changes.push(region);
   this.count+=region.mixels.length;
   this.version++;
  }
  this.dispatch();
  // Keep the previous support until the new position is covered, including
  // teleports. Never advance a capsule onto an ungenerated region.
  this.ready=this.covers(player,3);
  if(this.ready&&this.retired!==this.wanted){
   for(const [key,region] of this.regions)if(!this.wanted.has(key)){
    this.count-=region.mixels.length;
    this.regions.delete(key);
    this.changes.push(region);
    this.version++;
   }
   this.retired=this.wanted;
  }
  return this.version!==version;
 }
 // A missing region is unknown, distinct from known empty space.
 occupied(x,y,z){
  const region=this.regions.get(regionKey(Math.floor(x/WIDTH),Math.floor(y/CHUNK),Math.floor(z/CHUNK)));
  if(!region)return undefined;
  const u=x-region.origin[0];
  return occupied(region.trees[u<CHUNK?0:1],u%CHUNK,y-region.origin[1],z-region.origin[2]);
 }
 occupantAt(x,y,z){
  if(!this.occupied(x,y,z))return undefined;
  const region=this.regions.get(regionKey(Math.floor(x/WIDTH),Math.floor(y/CHUNK),Math.floor(z/CHUNK)));
  const bucket=region.bins[bin(Math.floor(x/PER_METER)-region.min[0],
   Math.floor(y/PER_METER)-region.min[1],Math.floor(z/PER_METER)-region.min[2])];
  return bucket?.find(b=>x>=b.x&&x<b.x+b.w&&y>=b.y&&y<b.y+b.h&&z>=b.z&&z<b.z+b.l);
 }
 materialAt(x,y,z){return this.occupantAt(x,y,z)?.material}
 *solids(min,max){
  const small=max.every((v,i)=>v-min[i]<=2);
  const seen=small?new Set():null;
  const lo=min.map((n,i)=>Math.floor(n/REGION[i]));
  const hi=max.map((n,i)=>Math.floor(n/REGION[i]));
  for(let x=lo[0];x<=hi[0];x++)for(let y=lo[1];y<=hi[1];y++)for(let z=lo[2];z<=hi[2];z++){
   const region=this.regions.get(regionKey(x,y,z));
   if(!region||!region.count)continue;
   if(!small){yield* region.mixels;continue}
   const a=min.map((n,i)=>Math.max(0,Math.floor(n)-region.min[i]));
   const b=max.map((n,i)=>Math.min(REGION[i]-1,Math.floor(n)-region.min[i]));
   for(let j=a[1];j<=b[1];j++)for(let k=a[2];k<=b[2];k++)for(let i=a[0];i<=b[0];i++){
    const bucket=region.bins[bin(i,j,k)];
    if(bucket)for(const item of bucket)if(!seen.has(item)){
     seen.add(item);yield item;
    }
   }
  }
 }
}

export class BoxelTerrain extends TerrainContacts {
 constructor({radius,height,reachSpans=16,body=1}={}){
  super();
  if(!(radius>0))throw new RangeError('Invalid terrain radius');
  this.radius=radius;
  this.height=height;
  this.reachSpans=reachSpans;
  this.body=body;
  this.occupancy=new Occupancy({maxLevel:TOP_LEVEL});
  this.chunks=new Map(); // chunk key -> level-12 address in plancks
  this.version=0;
  this._boxels=null;
  this._center=null;
  this._half=null;
 }
 key(ix,iy,iz){return ix+','+iy+','+iz;}
 address(ix,iy,iz){
  return {level:CHUNK_LEVEL,x:ix*CHUNK_PLANCKS,y:iy*CHUNK_PLANCKS,z:iz*CHUNK_PLANCKS};
 }
 // Classify a boxel cube (address in plancks) against the heightmap:
 // 1 = the whole cube is below the surface, 0 = the whole cube is above it,
 // -1 = the surface crosses the cube.
 classify(level,x,y,z){
  const edge=2**level,minX=x/PLANCKS_PER_SPAN,minY=y/PLANCKS_PER_SPAN,minZ=z/PLANCKS_PER_SPAN;
  const maxX=(x+edge)/PLANCKS_PER_SPAN,maxY=(y+edge)/PLANCKS_PER_SPAN,maxZ=(z+edge)/PLANCKS_PER_SPAN;
  const midX=(minX+maxX)/2,midY=(minY+maxY)/2,midZ=(minZ+maxZ)/2;
  let rMin=0;
  const near=(lo,hi)=>lo>0?lo:(hi<0?-hi:0);
  const nx=near(minX,maxX),ny=near(minY,maxY),nz=near(minZ,maxZ);
  rMin=Math.hypot(nx,ny,nz);
  let rMax=0,minSurface=Infinity,maxSurface=-Infinity;
  for(let point=0;point<9;point++){
   let px=midX,py=midY,pz=midZ;
   if(point>0){
    const bits=point-1;
    px=bits&1?maxX:minX;
    py=bits&2?maxY:minY;
    pz=bits&4?maxZ:minZ;
   }
   const d=Math.hypot(px,py,pz);
   if(d>rMax)rMax=d;
   if(d<1e-9)continue;
   const surface=this.height.radius({x:px/d,y:py/d,z:pz/d},this.radius);
   if(surface<minSurface)minSurface=surface;
   if(surface>maxSurface)maxSurface=surface;
  }
  if(rMax<=minSurface)return 1;
  if(rMin>=maxSurface)return 0;
  return -1;
 }
 // Is the centre point of this boxel under the heightmap?
 solidAtCentre(level,x,y,z){
  const half=2**(level-1);
  const px=(x+half)/PLANCKS_PER_SPAN,py=(y+half)/PLANCKS_PER_SPAN,pz=(z+half)/PLANCKS_PER_SPAN;
  const d=Math.hypot(px,py,pz);
  if(d<1e-9)return true;
  return d<=this.height.radius({x:px/d,y:py/d,z:pz/d},this.radius);
 }
 // Put heightmap boxels for the cube at this address. Test the largest cube
 // first: cubes wholly below the surface become one boxel; cubes the surface
 // crosses split one level at a time, down to level 0 only where needed.
 fillCube(level,x,y,z){
  if(level===0){
   if(this.solidAtCentre(0,x,y,z))this.occupancy.putBoxel({level,x,y,z},this.body);
   return;
  }
  const side=this.classify(level,x,y,z);
  if(side===0)return;
  if(side===1){
   this.occupancy.putBoxel({level,x,y,z},this.body);
   return;
  }
  const e=2**(level-1);
  for(let i=0;i<8;i++)
   this.fillCube(level-1,x+(i&1)*e,y+((i>>1)&1)*e,z+((i>>2)&1)*e);
 }
 // Fill one 4 span chunk: whole chunk below the surface, vacant above it, and
 // boxels under the heightmap where the surface crosses the chunk.
 fillChunk(ix,iy,iz){
  const half=CHUNK_SPANS/2,edge=CHUNK_SPANS;
  const cx=ix*edge+half,cy=iy*edge+half,cz=iz*edge+half;
  const distance=Math.hypot(cx,cy,cz);
  const halfDiagonal=Math.sqrt(3)*half;
  const inner=this.radius*(1-TERRAIN_AMPLITUDE_RATIO);
  const outer=this.radius*(1+TERRAIN_AMPLITUDE_RATIO);
  if(distance+halfDiagonal<=inner){
   this.occupancy.putBoxel(this.address(ix,iy,iz),this.body);
   return;
  }
  if(distance-halfDiagonal>=outer)return;
  // Sample the chunk centre and its eight corners to bracket the surface.
  let minSurface=Infinity,maxSurface=-Infinity;
  for(let point=0;point<9;point++){
   let x=cx,y=cy,z=cz;
   if(point>0){
    const bits=point-1;
    x+=bits&1?half:-half;
    y+=bits&2?half:-half;
    z+=bits&4?half:-half;
   }
   const d=Math.hypot(x,y,z);
   if(d<1e-9)continue;
   const surface=this.height.radius({x:x/d,y:y/d,z:z/d},this.radius);
   if(surface<minSurface)minSurface=surface;
   if(surface>maxSurface)maxSurface=surface;
  }
  // One 4 span boxel when the whole chunk is safely below or above the surface.
  if(distance+halfDiagonal<=minSurface-CHUNK_MARGIN){
   this.occupancy.putBoxel(this.address(ix,iy,iz),this.body);
   return;
  }
  if(distance-halfDiagonal>=maxSurface+CHUNK_MARGIN)return;
  // The surface crosses this chunk: fill boxels up to the heightmap.
  const halfChunk=CHUNK_PLANCKS/2;
  for(const ox of [0,halfChunk])for(const oy of [0,halfChunk])for(const oz of [0,halfChunk]){
   const fx=ox===0?ix*CHUNK_PLANCKS:ix*CHUNK_PLANCKS+halfChunk;
   const fy=oy===0?iy*CHUNK_PLANCKS:iy*CHUNK_PLANCKS+halfChunk;
   const fz=oz===0?iz*CHUNK_PLANCKS:iz*CHUNK_PLANCKS+halfChunk;
   this.fillCube(CHUNK_LEVEL-1,fx,fy,fz);
  }
 }
 // Fill the 4 span chunks around the player and vacate chunks that left the range.
 // Returns true when the occupancy changed.
 update(player){
  const px=player.x??player[0],py=player.y??player[1],pz=player.z??player[2];
  const half=Math.max(1,Math.ceil(this.reachSpans/CHUNK_SPANS));
  const cx=Math.floor(px/CHUNK_SPANS),cy=Math.floor(py/CHUNK_SPANS),cz=Math.floor(pz/CHUNK_SPANS);
  if(this._center&&this._center[0]===cx&&this._center[1]===cy&&this._center[2]===cz&&this._half===half)return false;
  this._center=[cx,cy,cz];this._half=half;
  const wanted=new Set();
  let changed=false;
  for(let ix=cx-half;ix<=cx+half;ix++)
   for(let iy=cy-half;iy<=cy+half;iy++)
    for(let iz=cz-half;iz<=cz+half;iz++){
     const key=this.key(ix,iy,iz);
     wanted.add(key);
     if(this.chunks.has(key))continue;
     const address=this.address(ix,iy,iz);
     this.chunks.set(key,address);
     this.fillChunk(ix,iy,iz);
     changed=true;
    }
  for(const [key,address] of this.chunks){
   if(wanted.has(key))continue;
   this.occupancy.vacateBoxel(address);
   this.chunks.delete(key);
   changed=true;
  }
  if(changed){this.version++;this._boxels=null;}
  return changed;
 }
 // Solid boxels in spans, with their level and aligned planck corner.
 boxels(){
  if(this._boxels)return this._boxels;
  this._boxels=this.occupancy.boxels().map(b=>({
   id:'boxel:'+b.level+':'+b.x+':'+b.y+':'+b.z,
   level:b.level,x:b.x,y:b.y,z:b.z,body:b.body,
   min:[b.extent.min[0]/PLANCKS_PER_SPAN,b.extent.min[1]/PLANCKS_PER_SPAN,b.extent.min[2]/PLANCKS_PER_SPAN],
   max:[b.extent.max[0]/PLANCKS_PER_SPAN,b.extent.max[1]/PLANCKS_PER_SPAN,b.extent.max[2]/PLANCKS_PER_SPAN]
  }));
  return this._boxels;
 }
 solids(){return this.boxels();}
}
