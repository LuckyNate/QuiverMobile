// Solid terrain occupancy made of 4 m chunks (level-12 boxels).
// A chunk is one boxel in the 36-level nested octree. A chunk is solid when its
// centre is inside the procedural terrain surface, and vacant when outside.
// Filled chunks merge in the octree as far as they fit, so the surface stays
// 4 m cubes and the interior becomes larger solid boxels.
// QuiverMobile measures the world in metres; one span is one metre.

import {Occupancy} from './occupancy.js';
import {PLANCKS_PER_SPAN,SPAN_LEVEL,TOP_LEVEL} from './units.js';
import {TERRAIN_AMPLITUDE_RATIO} from '../world/terrain-height.js';

export const PLANCKS_PER_METRE=PLANCKS_PER_SPAN; // 1024 plancks = 1 span = 1 m
export const CHUNK_LEVEL=SPAN_LEVEL+2; // 2^12 pl = 4096 pl = 4 spans = 4 m
export const CHUNK_METRES=2**(CHUNK_LEVEL-SPAN_LEVEL); // 4 m
const CHUNK_PLANCKS=2**CHUNK_LEVEL;
const CLEAR_TOLERANCE=.025; // metres of contact penetration allowed before blocked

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
 constructor({radius,height,reachMetres=20,body=1}={}){
  if(!(radius>0))throw new RangeError('Invalid terrain radius');
  this.radius=radius;
  this.height=height;
  this.reachMetres=reachMetres;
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
 // A chunk is solid when its centre lies inside the surface, or fully inside
 // the guaranteed solid core. It is vacant when fully outside the outer bound.
 solidChunk(ix,iy,iz){
  const half=CHUNK_METRES/2;
  const cx=ix*CHUNK_METRES+half,cy=iy*CHUNK_METRES+half,cz=iz*CHUNK_METRES+half;
  const distance=Math.hypot(cx,cy,cz);
  const halfDiagonal=Math.sqrt(3)*half;
  const inner=this.radius*(1-TERRAIN_AMPLITUDE_RATIO);
  const outer=this.radius*(1+TERRAIN_AMPLITUDE_RATIO);
  if(distance+halfDiagonal<=inner)return true;
  if(distance-halfDiagonal>=outer)return false;
  if(distance<1e-9)return true;
  const direction={x:cx/distance,y:cy/distance,z:cz/distance};
  return distance<=this.height.radius(direction,this.radius);
 }
 // Fill the 4 m chunks around the player and vacate chunks that left the range.
 // Returns true when the occupancy changed.
 update(player){
  const px=player.x??player[0],py=player.y??player[1],pz=player.z??player[2];
  const half=Math.max(1,Math.ceil(this.reachMetres/CHUNK_METRES));
  const cx=Math.floor(px/CHUNK_METRES),cy=Math.floor(py/CHUNK_METRES),cz=Math.floor(pz/CHUNK_METRES);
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
     if(this.solidChunk(ix,iy,iz))this.occupancy.putBoxel(address,this.body);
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
 // Solid boxels in metres, with their level and aligned planck corner.
 boxels(){
  if(this._boxels)return this._boxels;
  this._boxels=this.occupancy.boxels().map(b=>({
   id:'boxel:'+b.level+':'+b.x+':'+b.y+':'+b.z,
   level:b.level,x:b.x,y:b.y,z:b.z,body:b.body,
   min:[b.extent.min[0]/PLANCKS_PER_METRE,b.extent.min[1]/PLANCKS_PER_METRE,b.extent.min[2]/PLANCKS_PER_METRE],
   max:[b.extent.max[0]/PLANCKS_PER_METRE,b.extent.max[1]/PLANCKS_PER_METRE,b.extent.max[2]/PLANCKS_PER_METRE]
  }));
  return this._boxels;
 }
 // Static collision boxes for the boxels that overlap this bounds (metres).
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
