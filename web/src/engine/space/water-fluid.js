/*!
MIT License

Copyright (c) 2023 Sebastian Lague

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
// JavaScript port of Sebastian Lague Fluid-Sim, FluidSim.compute and
// FluidMaths3D.hlsl (4717b7259718d349b0001c82836f24ce5fec81d7).
// Solver only: no Unity, rendering, spray, foam or artificial airborne drag.
//
// Volumetric water source for the legacy sandbox. An implicit ocean fills
// every column below sea level; only deviations (wakes, waves, splashes) near
// the player are simulated as SPH particles in Planck coordinates. Wet Plancks
// are published into the same grid the bridge and view read. The solver runs
// a fixed 1/60 s substep, wakes near-surface particles by density error, and
// puts the density/pressure passes on WebGL2 inside the worker (water-gpu.js).
// It is not a mesh and emits no surface; the view draws full wet Plancks.
// Known state: better than no water, but its tests do not fully pass yet.
import {PERIOD,LIMIT,wrap,elevation,waterAddress} from './sandbox.js';
import {PER_METER} from './mixel.js';
import {WaterGPU} from './water-gpu.js';

// Work in Planck coordinates. Kernels below evaluate in metres, as upstream.
const S=1/PER_METER,H=2,R=H*S,R2=H*H,GRAVITY=-9.81*PER_METER;
const K2=15/(2*Math.PI*R**5),K3=15/(Math.PI*R**6);
const D2=2*K2,D3=3*K3,POLY=315/(64*Math.PI*R**9);
const PRESSURE=288,NEAR=2.25,VISCOSITY=.001;
const DELTA=1/60,EPS=1e-9;
// Protection for weak devices and for a wake estimate that runs too hot.
export const MAX_ACTIVE=12000;
// Waking is limited to the near-surface band and to real compression. Deep
// water changes density through active particles without waking the whole ocean.
const WAKE_FRACTION=.3,WAKE_MIN_Y=-4,WAKE_PER_STEP=8,WAKE_ACTIVE_LIMIT=2000;
// A settled particle gives its cell back to the implicit ocean.
const SLEEP_SPEED=1,SLEEP_DENSITY=.03,SLEEP_TIME=.4;
const keyAt=(x,y,z)=>waterAddress(Math.floor(x),Math.floor(y),Math.floor(z));
const seam=d=>d>PERIOD/2?d-PERIOD:d< -PERIOD/2?d+PERIOD:d;
const make=(x,y,z,key)=>({x,y,z,key,px:x,py:y,pz:z,vx:0,vy:0,vz:0,d:0,n:0,ax:0,ay:0,az:0,calm:0});
const kernel=(r)=>{const q=R-r*S;return K2*q*q};
let TARGET=0;
// Nonzero kernel weights for the neighbours of one Planck centre. The
// implicit ocean lattice and removed-cell splats both reuse this table.
const NEIGHBOURS=[];
for(let z=-1;z<=1;z++)for(let y=-1;y<=1;y++)for(let x=-1;x<=1;x++){
 const q=R-Math.sqrt(x*x+y*y+z*z)*S;
 if(q<=0)continue;
 const d=K2*q*q;NEIGHBOURS.push([x,y,z,d,K3*q*q*q]);
 if(x===0&&y===0&&z===0)TARGET+=d;
}
for(const [x,y,z,d] of NEIGHBOURS)if(x||y||z)TARGET+=d;

export class Fluid {
 constructor(solid){
  const beds=new Map();
  this.solid=solid??((x,y,z)=>{
   const key=wrap(x,PERIOD)+PERIOD*wrap(z,PERIOD);
   let h=beds.get(key);if(h===undefined){h=elevation(x,z);beds.set(key,h)}
   return y<h;
  });
  this.particles=[];this.removed=new Set();this.grid=new Map();
  this.ghosts=new Map();this.restDensity=new Map();this.missing=new Map();this.added=new Map();this.lastWet=new Map();this.changed=new Map();
  this.blocked=new Set();this.time=0;
  this.gpu=null;
 }
 baseline(x,y,z){return y<0&&y>=-LIMIT&&!this.solid(wrap(x,PERIOD),y,wrap(z,PERIOD))}
 seed(x,y,z){return this.baseline(x,y,z)&&!this.removed.has(waterAddress(x,y,z))}
 open(x,y,z){return y>=-LIMIT&&y<LIMIT&&!this.solid(wrap(x,PERIOD),y,wrap(z,PERIOD))&&!this.blocked.has(waterAddress(x,y,z))}
 activate(p){
  if(this.particles.length>=MAX_ACTIVE)return false;
  this.particles.push(p);
  return true;
 }
 // The seeded ocean supplies unallocated particles at Planck centres.
 // Only disturbed particles become persistent. The spatial hash uses the
 // same integer addresses as terrain and render occupancy.
 // Samples at fixed Planck centres reuse the regular-lattice stencil.
 // These are density contributions from the very same SPH particles.
 splat(map,x,y,z){
  const X0=Math.ceil(x-H-.5),Y0=Math.max(-LIMIT,Math.ceil(y-H-.5)),Z0=Math.ceil(z-H-.5);
  for(let Y=Y0;Y+.5<y+H&&Y<LIMIT;Y++)for(let Z=Z0;Z+.5<z+H;Z++)for(let X=X0;X+.5<x+H;X++){
   const dx=X+.5-x,dy=Y+.5-y,dz=Z+.5-z,rr=dx*dx+dy*dy+dz*dz;
   if(rr>=R2)continue;
   const key=waterAddress(X,Y,Z),q=R-Math.sqrt(rr)*S,d=K2*q*q,n=K3*q*q*q;
   let v=map.get(key);if(v){v[0]+=d;v[1]+=n}else map.set(key,[d,n]);
  }
 }
 // Splat an implicit particle fixed at a Planck centre with the same weights.
 splatCentre(map,x,y,z,sign){
  for(const [dx,dy,dz,kd,kn] of NEIGHBOURS){
   const Y=y+dy;if(Y< -LIMIT||Y>=LIMIT)continue;
   const d=kd*sign,n=kn*sign,key=waterAddress(x+dx,Y,z+dz);
   let v=map.get(key);if(v){v[0]+=d;v[1]+=n}else map.set(key,[d,n]);
  }
 }
 rest(x,y,z,key){
  let result=this.restDensity.get(key);if(result)return result;
  let d=0,n=0;
  for(const [dx,dy,dz,kd,kn] of NEIGHBOURS){
   if(!this.baseline(x+dx,y+dy,z+dz))continue;
   d+=kd;n+=kn;
  }
  result=[d,n];this.restDensity.set(key,result);return result;
 }
 centreDensity(x,y,z,key){
  const a=this.rest(x,y,z,key),b=this.missing.get(key),c=this.added.get(key);
  return [a[0]-(b?.[0]??0)+(c?.[0]??0),a[1]-(b?.[1]??0)+(c?.[1]??0)];
 }
 // A cell has no implicit particle while active water occupies it or the
 // player's body suppresses it. Everything else stays in the ocean background.
 // Missing density is updated only for cells that enter or leave the set.
 updateRemoved(){
  const old=this.removed,next=new Set();
  const add=key=>{
   const x=key%PERIOD,yz=Math.floor(key/PERIOD),z=yz%PERIOD,y=Math.floor(yz/PERIOD)-LIMIT;
   if(this.baseline(x,y,z))next.add(key);
  };
  for(const key of this.blocked)add(key);
  for(const p of this.particles)add(waterAddress(Math.floor(p.px),Math.floor(p.py),Math.floor(p.pz)));
  const splat=(key,sign)=>{
   const x=key%PERIOD,yz=Math.floor(key/PERIOD),z=yz%PERIOD,y=Math.floor(yz/PERIOD)-LIMIT;
   this.splatCentre(this.missing,x,y,z,sign);
  };
  for(const key of old)if(!next.has(key))splat(key,-1);
  for(const key of next)if(!old.has(key))splat(key,1);
  for(const [key,v] of this.missing)if(Math.abs(v[0])<1e-9&&Math.abs(v[1])<1e-11)this.missing.delete(key);
  this.removed=next;
 }
 // The GPU receives the existing hash and its virtual, seeded particles.
 // Static seed density is a lattice sum, updated by the same SPH kernel
 // when water particles leave or enter nearby Plancks.
 prepareGhosts(){
  this.ghosts.clear();
  for(const key of this.added.keys()){
   const x=key%PERIOD,yz=Math.floor(key/PERIOD),z=yz%PERIOD,y=Math.floor(yz/PERIOD)-LIMIT;
   if(!this.seed(x,y,z))continue;
   const p=make(x+.5,y+.5,z+.5,key),a=this.centreDensity(x,y,z,key);
   p.d=a[0];p.n=a[1];this.ghosts.set(key,p);
  }
 }
 pushOut(p,body){
  const r=body.radius,bx=body.x,bz=body.z;
  const bottom=Math.max(-LIMIT,Math.floor(body.feet)),top=Math.min(LIMIT,Math.ceil(body.feet+17));
  let dx=wrap(p.x-bx+PERIOD/2,PERIOD)-PERIOD/2;
  let dz=wrap(p.z-bz+PERIOD/2,PERIOD)-PERIOD/2;
  const length=Math.hypot(dx,dz);
  if(length>1e-5){dx/=length;dz/=length}
  else{const a=((p.key??0)%360)*Math.PI/180;dx=Math.cos(a);dz=Math.sin(a)}
  let x,z;
  const y=Math.min(Math.max(p.y,bottom+.05),top-.05);
  // Move radially until the cell is clear of the stair-stepped body and open.
  for(let rr=r+.55,step=0;step<12;step++,rr+=.25){
   x=wrap(bx+dx*rr,PERIOD);z=wrap(bz+dz*rr,PERIOD);
   const X=Math.floor(x),Y=Math.floor(y),Z=Math.floor(z),key=waterAddress(X,Y,Z);
   if(this.blocked.has(key))continue;
   if(this.open(X,Y,Z)){
    p.x=x;p.y=y;p.z=z;
    const vn=(body.vx??0)*dx+(body.vz??0)*dz;
    const pn=p.vx*dx+p.vz*dz;
    p.vx+=(vn-pn)*dx;p.vz+=(vn-pn)*dz;
    p.calm=0;return;
   }
   break;
  }
  // Side exit is blocked by terrain: rise to the first open cell above the body.
  x=wrap(bx+dx*(r+.55),PERIOD);z=wrap(bz+dz*(r+.55),PERIOD);
  let yTop=top+.05;
  if(yTop<LIMIT&&this.open(Math.floor(x),Math.floor(yTop),Math.floor(z))){
   p.x=x;p.y=yTop;p.z=z;p.vy=body.vy??p.vy;p.calm=0;return;
  }
  // Last resort: step along one face to the nearest open cell.
  const dirs=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
  let best=null;
  const sx=Math.floor(p.x),sy=Math.floor(p.y),sz=Math.floor(p.z);
  for(const [ux,uy,uz] of dirs){
   let cx=sx,cy=sy,cz=sz,distance=0;
   while(this.blocked.has(waterAddress(cx,cy,cz))&&cy>=-LIMIT&&cy<LIMIT){
    cx=ux?wrap(cx+ux,PERIOD):cx;cy+=uy;cz=uz?wrap(cz+uz,PERIOD):cz;distance++;
   }
   if(this.open(cx,cy,cz)&&(!best||distance<best.distance))best={x:cx,y:cy,z:cz,ux,uy,uz,distance};
  }
  if(!best)return;
  if(best.ux)p.x=wrap(best.x+(best.ux>0?.05:.95),PERIOD);
  else if(best.uy)p.y=best.y+(best.uy>0?.05:.95);
  else p.z=wrap(best.z+(best.uz>0?.05:.95),PERIOD);
  if(best.ux)p.vx=body.vx??p.vx;
  if(best.uy)p.vy=body.vy??p.vy;
  if(best.uz)p.vz=body.vz??p.vz;
  p.calm=0;
 }
 // Player occupies the same fixed XYZ Plancks as terrain. Resolve contacts
 // on the six faces, not against a second world or surface representation.
 boundary(body){
  this.blocked=new Set();
  if(!body)return;
  const r=Math.ceil(body.radius);
  const bottom=Math.max(-LIMIT,Math.floor(body.feet)),top=Math.min(LIMIT,Math.ceil(body.feet+17));
  for(let z=-r;z<=r;z++)for(let x=-r;x<=r;x++){
   if(x*x+z*z>body.radius*body.radius)continue;
   const X=wrap(body.x+x,PERIOD),Z=wrap(body.z+z,PERIOD);
   for(let y=bottom;y<top;y++){
    const key=waterAddress(X,y,Z);
    this.blocked.add(key);
    if(this.seed(X,y,Z))this.activate(make(X+.5,y+.5,Z+.5,key));
   }
  }
  for(const p of this.particles)if(this.blocked.has(keyAt(p.x,p.y,p.z)))this.pushOut(p,body);
 }
 rebuild(dt,predict){
  this.grid.clear();this.ghosts.clear();this.added.clear();
  for(const p of this.particles){
   p.px=wrap(p.x+(predict?p.vx*dt:0),PERIOD);
   p.py=Math.max(-LIMIT,Math.min(LIMIT-EPS,p.y+(predict?p.vy*dt:0)));
   p.pz=wrap(p.z+(predict?p.vz*dt:0),PERIOD);
   p.d=0;p.n=0;
   this.splat(this.added,p.px,p.py,p.pz);
   const key=keyAt(p.px,p.py,p.pz);
   const bucket=this.grid.get(key);
   if(bucket)bucket.push(p);else this.grid.set(key,[p]);
  }
  this.updateRemoved();
 }
 move(p,dt,body){
  // Integrate position using axial terrain and player contacts. Smaller
  // steps prevent crossing a Planck without testing its occupancy.
  const n=Math.max(1,Math.ceil(Math.max(Math.abs(p.vx),Math.abs(p.vy),Math.abs(p.vz))*dt));
  const h=dt/n;
  for(let j=0;j<n;j++)for(const [a,v] of [['x','vx'],['y','vy'],['z','vz']]){
   let q=p[a]+p[v]*h;if(a!=='y')q=wrap(q,PERIOD);
   const x=Math.floor(a==='x'?q:p.x),y=Math.floor(a==='y'?q:p.y),z=Math.floor(a==='z'?q:p.z);
   if(this.open(x,y,z))p[a]=q;
   else p[v]=this.blocked.has(waterAddress(x,y,z))?(body?.[v]??0):0;
  }
 }
 settle(dt){
  if(!this.particles.length)return;
  const counts=new Map();
  for(const p of this.particles){
   const key=keyAt(p.x,p.y,p.z);
   counts.set(key,(counts.get(key)??0)+1);
  }
  let removed=false;
  for(const p of this.particles){
   const x=Math.floor(p.x),y=Math.floor(p.y),z=Math.floor(p.z),key=waterAddress(x,y,z);
   if(counts.get(key)!==1||this.blocked.has(key)||!this.baseline(x,y,z)){p.calm=0;continue}
   let calm=(p.vx*p.vx+p.vy*p.vy+p.vz*p.vz)<=SLEEP_SPEED*SLEEP_SPEED;
   if(calm){
    const rest=this.rest(x,y,z,key)[0];
    const density=p.d>0?p.d:this.centreDensity(x,y,z,key)[0];
    calm=Math.abs(density-rest)<=rest*SLEEP_DENSITY;
   }
   p.calm=calm?p.calm+dt:0;
   if(p.calm>=SLEEP_TIME)removed=true;
  }
  if(removed)this.particles=this.particles.filter(p=>p.calm<SLEEP_TIME);
 }
 step(dt,body){
  this.boundary(body);
  if(!this.particles.length)return;
  for(const p of this.particles)p.vy+=GRAVITY*dt;
  this.rebuild(1/120,true);
  this.prepareGhosts();
  this.gpu??=new WaterGPU({period:PERIOD,limit:LIMIT,radius:R,scale:S,k2:K2,k3:K3,d2:D2,d3:D3,poly:POLY,target:TARGET,pressure:PRESSURE,nearPressure:NEAR,viscosity:VISCOSITY});
  const acceleration=this.gpu.solve(this.particles,this.grid,this.ghosts);
  for(let i=0;i<this.particles.length;i++){
   const p=this.particles[i];p.ax=acceleration[i*4];p.ay=acceleration[i*4+1];p.az=acceleration[i*4+2];
   p.d=acceleration[i*4+3]||0;
  }
  // Implicit ocean is awakened only by compression from actual fluid motion,
  // not by camera distance and not by rarefaction behind a moving body.
  const wake=[];
  if(this.particles.length<WAKE_ACTIVE_LIMIT)for(const p of this.ghosts.values()){
   if(!p||!p.d)continue;
   const x=Math.floor(p.x),y=Math.floor(p.y),z=Math.floor(p.z);
   if(y<WAKE_MIN_Y)continue;
   const rest=this.rest(x,y,z,p.key)[0];
   if(p.d>rest*(1+WAKE_FRACTION))wake.push(p);
  }
  for(const p of this.particles){
   p.vx+=p.ax*dt;p.vy+=p.ay*dt;p.vz+=p.az*dt;
   if(!Number.isFinite(p.vx+p.vy+p.vz))throw new Error('Non-finite water velocity');
   this.move(p,dt,body);
  }
  let woken=0;
  for(const p of wake){if(woken>=WAKE_PER_STEP)break;if(this.activate(p))woken++}
  this.settle(dt);
 }
 // Render occupancy is sampled from the solver density at Planck centres,
 // not used as an invariant or fed back into its pressure calculation.
 publish(){
  this.rebuild(0,false);
  const candidates=new Set(this.lastWet.keys());
  for(const key of this.missing.keys())candidates.add(key);
  for(const key of this.blocked)candidates.add(key);
  for(const key of this.added.keys())candidates.add(key);
  for(const key of candidates){
   const x=key%PERIOD,yz=Math.floor(key/PERIOD),z=yz%PERIOD,y=Math.floor(yz/PERIOD)-LIMIT;
   const rest=+this.baseline(x,y,z),before=this.lastWet.get(key)??rest;
   let density=0;
   if(this.open(x,y,z))density=this.centreDensity(x,y,z,key)[0];
   const after=+(density>=TARGET*.5);
   if(after!==before)this.changed.set(key,after);
   if(after===rest)this.lastWet.delete(key);else this.lastWet.set(key,after);
  }
 }
 sample(x,y,z){return this.lastWet.get(waterAddress(x,y,z))??+this.baseline(x,y,z)}
 advance(dt,body){
  this.time+=dt;
  while(this.time>EPS){const step=Math.min(this.time,DELTA);this.step(step,body);this.time-=step}
  if(this.particles.length||this.lastWet.size||this.removed.size)this.publish();
  const result=new Float64Array(this.changed.size*2);let i=0;
  for(const [key,amount] of this.changed){result[i++]=key;result[i++]=amount}
  this.changed.clear();return result;
 }
}
