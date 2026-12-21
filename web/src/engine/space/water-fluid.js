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
import {PERIOD,LIMIT,wrap,elevation,waterAddress} from './sandbox.js';
import {PER_METER} from './mixel.js';
import {WaterGPU} from './water-gpu.js';

// Work in Planck coordinates. Kernels below evaluate in metres, as upstream.
const S=1/PER_METER,H=2,R=H*S,R2=H*H,GRAVITY=-9.81*PER_METER;
const K2=15/(2*Math.PI*R**5),K3=15/(Math.PI*R**6);
const D2=2*K2,D3=3*K3,POLY=315/(64*Math.PI*R**9);
const PRESSURE=288,NEAR=2.25,VISCOSITY=.001;
const DELTA=1/180,EPS=1e-9;
const keyAt=(x,y,z)=>waterAddress(Math.floor(x),Math.floor(y),Math.floor(z));
const seam=d=>d>PERIOD/2?d-PERIOD:d< -PERIOD/2?d+PERIOD:d;
const make=(x,y,z,key)=>({x,y,z,key,px:x,py:y,pz:z,vx:0,vy:0,vz:0,d:0,n:0,ax:0,ay:0,az:0});
const kernel=(r)=>{const q=R-r*S;return K2*q*q};
let TARGET=0;
for(let z=-1;z<=1;z++)for(let y=-1;y<=1;y++)for(let x=-1;x<=1;x++)
 TARGET+=kernel(Math.hypot(x,y,z));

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
 seed(x,y,z){return y<0&&y>=-LIMIT&&!this.removed.has(waterAddress(x,y,z))&&this.baseline(x,y,z)}
 open(x,y,z){return y>=-LIMIT&&y<LIMIT&&!this.solid(wrap(x,PERIOD),y,wrap(z,PERIOD))&&!this.blocked.has(waterAddress(x,y,z))}
 activate(p){
  if(this.removed.has(p.key))return;
  this.removed.add(p.key);this.particles.push(p);
  this.splat(this.missing,p.x,p.y,p.z);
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
 rest(x,y,z,key){
  let result=this.restDensity.get(key);if(result)return result;
  let d=0,n=0;
  for(let Z=-1;Z<=1;Z++)for(let Y=-1;Y<=1;Y++)for(let X=-1;X<=1;X++){
   if(!this.baseline(x+X,y+Y,z+Z))continue;
   const q=R-Math.hypot(X,Y,Z)*S;
   d+=K2*q*q;n+=K3*q*q*q;
  }
  result=[d,n];this.restDensity.set(key,result);return result;
 }
 centreDensity(x,y,z,key){
  const a=this.rest(x,y,z,key),b=this.missing.get(key),c=this.added.get(key);
  return [a[0]-(b?.[0]??0)+(c?.[0]??0),a[1]-(b?.[1]??0)+(c?.[1]??0)];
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
 // Player occupies the same fixed XYZ Plancks as terrain. Resolve contacts
 // on the six faces, not against a second world or surface representation.
 boundary(body){
  this.blocked.clear();
  if(!body)return;
  const r=Math.ceil(body.radius);
  for(let z=-r;z<=r;z++)for(let x=-r;x<=r;x++){
   if(x*x+z*z>body.radius*body.radius)continue;
   const X=wrap(body.x+x,PERIOD),Z=wrap(body.z+z,PERIOD);
   for(let y=Math.max(-LIMIT,Math.floor(body.feet));y<Math.min(LIMIT,Math.ceil(body.feet+17));y++){
    const key=waterAddress(X,y,Z);
    this.blocked.add(key);
    if(this.seed(X,y,Z))this.activate(make(X+.5,y+.5,Z+.5,key));
   }
  }
  for(const p of this.particles)if(this.blocked.has(keyAt(p.x,p.y,p.z))){
   const dirs=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
   let best=null;
   for(const [dx,dy,dz] of dirs){
    let x=Math.floor(p.x),y=Math.floor(p.y),z=Math.floor(p.z),distance=0;
    while(this.blocked.has(waterAddress(x,y,z))&&y>=-LIMIT&&y<LIMIT){
     x=wrap(x+dx,PERIOD);y+=dy;z=wrap(z+dz,PERIOD);distance++;
    }
    if(this.open(x,y,z)&&(!best||distance<best.distance))best={x,y,z,dx,dy,dz,distance};
   }
   if(!best)continue;
   p.x=best.x+.5;p.y=best.y+.5;p.z=best.z+.5;
   // Moving solid supplies its normal velocity on contact.
   if(best.dx)p.vx=body.vx??0;
   if(best.dy)p.vy=body.vy??0;
   if(best.dz)p.vz=body.vz??0;
  }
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
  }
  // Implicit ocean is awakened by density change from actual fluid motion,
  // not by camera distance. A virtual particle remains implicit while
  // its density changes by less than the kernel contribution of a
  // neighbouring particle moving half one Planck. This is a sparse
  // seeded-ocean boundary approximation, not a velocity limit.
  const wake=[];
  for(const p of this.ghosts.values()){
   if(!p||!p.d)continue;
   const rest=this.rest(Math.floor(p.x),Math.floor(p.y),Math.floor(p.z),p.key)[0];
   if(Math.abs(p.d-rest)>kernel(.5)-kernel(1))wake.push(p);
  }
  for(const p of this.particles){
   p.vx+=p.ax*dt;p.vy+=p.ay*dt;p.vz+=p.az*dt;
   if(!Number.isFinite(p.vx+p.vy+p.vz))throw new Error('Non-finite water velocity');
   this.move(p,dt,body);
  }
  for(const p of wake)this.activate(p);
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
  if(this.particles.length||this.lastWet.size)this.publish();
  const result=new Float64Array(this.changed.size*2);let i=0;
  for(const [key,amount] of this.changed){result[i++]=key;result[i++]=amount}
  this.changed.clear();return result;
 }
}
