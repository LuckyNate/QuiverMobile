// Solid terrain occupancy. The world is solid below the terrain heightmap.
// The 4 span chunk (level-12 boxel) is the layer: a chunk below the surface is
// that one boxel. Where the surface crosses a chunk, boxels fill the heightmap
// from the solid chunk layer up to the surface; Occupancy merges them as far as
// they fit. There is no separate cube size for terrain.
// QuiverMobile measures the grid in spans; one span is 1024 plancks.

import {Occupancy} from './occupancy.js';
import {PLANCKS_PER_SPAN,SPAN_LEVEL,TOP_LEVEL} from './units.js';
import {TERRAIN_AMPLITUDE_RATIO} from '../world/terrain-height.js';

export const CHUNK_LEVEL=SPAN_LEVEL+2; // 2^12 pl = 4096 pl = 4 spans
export const CHUNK_SPANS=2**(CHUNK_LEVEL-SPAN_LEVEL); // 4 spans
export const FILL_LEVEL=SPAN_LEVEL-1; // coarsest surface boxel: 0.5 span, then merge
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

export class BoxelTerrain {
 constructor({radius,height,reachSpans=16,body=1,fillLevel=FILL_LEVEL,resolution=16}={}){
  if(!(radius>0))throw new RangeError('Invalid terrain radius');
  this.radius=radius;
  this.height=height;
  this.reachSpans=reachSpans;
  this.body=body;
  this.fillLevel=fillLevel;
  this.resolution=resolution;
  this.occupancy=new Occupancy({maxLevel:TOP_LEVEL});
  this.chunks=new Map(); // chunk key -> level-12 address in plancks
  this.version=0;
  this._boxels=null;
  this._center=null;
  this._half=null;
  this._player=null;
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
 // Put heightmap boxels for the cube at this address. Cubes wholly below the
 // surface are one boxel; cubes the surface crosses split until the fill level.
 fillCube(level,x,y,z){
  // Surface boxels refine to one planck at the player and coarsen with
  // distance. The occupancy and the drawn boxel faces use the same levels.
  const edge=2**level;
  const player=this._player;
  let targetLevel=this.fillLevel;
  if(player){
   const cx=(x+edge/2)/PLANCKS_PER_SPAN-player.x;
   const cy=(y+edge/2)/PLANCKS_PER_SPAN-player.y;
   const cz=(z+edge/2)/PLANCKS_PER_SPAN-player.z;
   const d=Math.hypot(cx,cy,cz);
   const targetPl=Math.max(1,d*PLANCKS_PER_SPAN/this.resolution);
   targetLevel=Math.max(0,Math.min(this.fillLevel,Math.floor(Math.log2(targetPl))));
  }
  if(level<=targetLevel){
   if(this.solidAtCentre(level,x,y,z))this.occupancy.putBoxel({level,x,y,z},this.body);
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
  this._center=[cx,cy,cz];this._half=half;this._player={x:px,y:py,z:pz};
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
 // Static collision boxes for the boxels that overlap this bounds (spans).
 query(bounds){
  const out=[];
  for(const b of this.boxels()){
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
 // Is this sphere clear of all solid boxels?
 clearSphere(p,extent){
  const b=this.boxels();
  for(const boxel of b){
   if(p.x+extent<boxel.min[0]||p.x-extent>boxel.max[0]||
      p.y+extent<boxel.min[1]||p.y-extent>boxel.max[1]||
      p.z+extent<boxel.min[2]||p.z-extent>boxel.max[2])continue;
   if(this.overlapsBox(p,extent,boxel.min,boxel.max))return false;
  }
  return true;
 }
 // Is this capsule (axis along local up) clear of all solid boxels?
 clearCapsule(p,halfHeight,radius){
  const length=Math.hypot(p.x,p.y,p.z);
  const up=length>1e-9?{x:p.x/length,y:p.y/length,z:p.z/length}:{x:0,y:0,z:1};
  const a={x:p.x-up.x*halfHeight,y:p.y-up.y*halfHeight,z:p.z-up.z*halfHeight};
  const b={x:p.x+up.x*halfHeight,y:p.y+up.y*halfHeight,z:p.z+up.z*halfHeight};
  const min=[Math.min(a.x,b.x)-radius,Math.min(a.y,b.y)-radius,Math.min(a.z,b.z)-radius];
  const max=[Math.max(a.x,b.x)+radius,Math.max(a.y,b.y)+radius,Math.max(a.z,b.z)+radius];
  const threshold=Math.max(0,radius-CLEAR_TOLERANCE);
  for(const boxel of this.boxels()){
   if(boxel.max[0]<min[0]||boxel.min[0]>max[0]||
      boxel.max[1]<min[1]||boxel.min[1]>max[1]||
      boxel.max[2]<min[2]||boxel.min[2]>max[2])continue;
   const distance2=segmentBoxDistanceSquared(a,b,boxel.min,boxel.max);
   if(threshold>0?distance2<threshold*threshold:distance2===0)return false;
  }
  return true;
 }
 // Radial distance from the planet centre to the top of the solid boxels along
 // the ray through this point. Used by the walking ground check.
 groundRadius(p){
  const px=p.x??p[0],py=p.y??p[1],pz=p.z??p[2];
  const distance=Math.hypot(px,py,pz);
  if(distance<1e-9)return 0;
  const n=[px/distance,py/distance,pz/distance];
  let best=0;
  for(const boxel of this.boxels()){
   let tmin=0,tmax=Infinity,hit=true;
   for(let axis=0;axis<3;axis++){
    const d=n[axis],min=boxel.min[axis],max=boxel.max[axis];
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
  return this.height?this.height.radius({x:n[0],y:n[1],z:n[2]},this.radius):this.radius;
 }
}
