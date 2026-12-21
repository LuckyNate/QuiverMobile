import {PERIOD,wrap,elevation} from './sandbox.js';
import {PER_METER} from './mixel.js';

// Surface-band staggered MAC grid (10 cm cells), in Plancks and seconds.
// The hydrostatic interior below this band remains implicit. The free surface
// is tracked as volume per column; the solver retains fractional volume.
const DT=1/40,G=9.81*PER_METER,DEEP=10,H=22;
const MAX_COLUMNS=1800,ACTIVE_RADIUS=20;
const keyOf=(x,z)=>wrap(x,PERIOD)+PERIOD*wrap(z,PERIOD);
const field=()=>new Float32Array(H+1);
const speed=v=>Math.max(-18,Math.min(18,v));
const links=[[1,0,'right','left'],[-1,0,'left','right'],[0,1,'front','back'],[0,-1,'back','front']];

export class Fluid {
 constructor(bed=elevation){
  this.bed=bed;this.cells=new Map();this.state=new Map();
  this.time=0;
 }
 column(x,z){
  const key=keyOf(x,z);
  let c=this.cells.get(key);
  if(c)return c;
  if(this.cells.size>=MAX_COLUMNS)return null;
  if(this.center&&(Math.abs(wrap(x-this.center.x+PERIOD/2,PERIOD)-PERIOD/2)>ACTIVE_RADIUS||
    Math.abs(wrap(z-this.center.z+PERIOD/2,PERIOD)-PERIOD/2)>ACTIVE_RADIUS))return null;
  x=key%PERIOD;z=Math.floor(key/PERIOD);
  const bed=this.bed(x,z),rest=Math.max(bed,0),saved=this.state.get(key);
  if(bed>=H-DEEP)return null;
  c={x,z,key,bed,rest,h:saved?.h??rest,whole:saved?.whole??rest,
   bottom:Math.max(0,bed+DEEP),n:0,
   u:field(),v:field(),w:field(),U:field(),V:field(),W:field(),
   pressure:field(),rhs:field(),load:0,age:0,energy:1};
  c.pressure.fill(G*DT*c.h);
  this.cells.set(key,c);
  for(const [dx,dz,side,back] of links){
   const other=this.cells.get(keyOf(x+dx,z+dz));
   if(other){c[side]=other;other[back]=c}
  }
  return c;
 }
 // Body velocity and submerged draft impose local momentum and pressure.
 // Pressure, not a scripted wake, drives the subsequent flow.
 body({x,z,feet,radius,vx,vy,vz}){
  this.center={x,z};
  for(const [key,c] of this.cells){
   const dx=wrap(c.x-x+PERIOD/2,PERIOD)-PERIOD/2,dz=wrap(c.z-z+PERIOD/2,PERIOD)-PERIOD/2;
   if(Math.abs(dx)>ACTIVE_RADIUS||Math.abs(dz)>ACTIVE_RADIUS)this.retire(key,c);
  }
  const r=Math.ceil(radius);
  for(let j=-r;j<=r;j++)for(let i=-r;i<=r;i++){
   const d2=i*i+j*j;
   if(d2>radius*radius)continue;
   const c=this.column(x+i,z+j);
   if(!c)continue;
   const draft=Math.min(18,c.h-Math.max(c.bed,feet));
   if(draft<=0)continue;
   c.age=0;
   c.load=Math.min(12,draft)*(1-d2/(radius*radius+1));
   const lo=Math.max(c.bottom,Math.floor(feet)+DEEP);
   const hi=Math.min(H,Math.ceil(Math.min(c.h,feet+18))+DEEP);
   for(let k=lo;k<hi;k++){
    c.u[k]+=.5*(speed(vx)-c.u[k]);
    c.w[k]+=.5*(speed(vz)-c.w[k]);
    c.v[k]+=.5*(speed(vy)-c.v[k]);
   }
  }
 }
 prepare(){
  const front=[];
  for(const c of this.cells.values()){
   if((!c.left||!c.right||!c.back||!c.front)&&
     (c.load||c.energy>.25||Math.abs(c.h-c.rest)>.08))front.push(c);
  }
  for(const c of front)for(const [dx,dz,side] of links)
   if(!c[side])this.column(c.x+dx,c.z+dz);
  for(const c of this.cells.values()){
   c.n=c.h<=c.bed?c.bottom:Math.min(H,Math.max(c.bottom+1,DEEP+Math.ceil(c.h)));
   c.pressure[c.n]=G*DT*(c.h+c.load);
   c.energy=0;c.delta=0;c.out=0;
  }
 }
 // Upwind advection on the three staggered velocity fields.
 advect(){
  for(const c of this.cells.values()){
   const {left:l,right:r,back:b,front:f}=c,lo=c.bottom,hi=c.n;
   c.U.fill(0);c.V.fill(0);c.W.fill(0);
   for(let k=lo;k<hi;k++){
    const u=.5*(c.u[k]+(l?.u[k]||0)),w=.5*(c.w[k]+(b?.w[k]||0));
    const v=.5*(c.v[k]+(k>lo?c.v[k-1]:0));
    const a=u>=0?l:r,d=w>=0?b:f,j=Math.max(lo,Math.min(hi-1,k+(v>=0?-1:1)));
    const scale=DT/Math.max(1,DT*(Math.abs(u)+Math.abs(v)+Math.abs(w)));
    const x=Math.abs(u)*scale,y=Math.abs(v)*scale,z=Math.abs(w)*scale,s=1-x-y-z;
    c.U[k]=.985*(s*c.u[k]+x*(a?.u[k]||0)+y*c.u[j]+z*(d?.u[k]||0));
    c.V[k]=.985*(s*c.v[k]+x*(a?.v[k]||0)+y*c.v[j]+z*(d?.v[k]||0));
    c.W[k]=.985*(s*c.w[k]+x*(a?.w[k]||0)+y*c.w[j]+z*(d?.w[k]||0));
   }
   // A face is shared by two columns, including wet-to-dry faces.
   for(const [other,prev,next] of [[r,c.u,c.U],[f,c.w,c.W]]){
    if(!other){next.fill(0);continue}
    next.fill(0,0,Math.max(lo,other.bottom));
    for(let k=Math.max(hi,other.bottom);k<other.n;k++)next[k]=.985*prev[k];
   }
  }
 }
 project(){
  // Solve for dt * (p/density + g*y). At the free surface p=0,
  // so the Dirichlet boundary is g*h*dt. Hydrostatic water stays still.
  for(const c of this.cells.values())for(let k=c.bottom;k<c.n;k++){
   c.rhs[k]=c.U[k]-(c.left?.U[k]||0)+c.W[k]-(c.back?.W[k]||0)
    +c.V[k]-(k>c.bottom?c.V[k-1]:0);
  }
  // Warm-started pressure projection. Solid faces have no normal flux.
  for(let pass=0;pass<14;pass++)for(const c of this.cells.values()){
   const {left:l,right:r,back:b,front:f,pressure:p}=c;
   for(let k=c.n-1;k>=c.bottom;k--){
    let sum=p[k+1]-c.rhs[k],count=1;
    if(k>c.bottom){sum+=p[k-1];count++}
    const air=(k-DEEP+.5)*G*DT;
    if(l&&k>=l.bottom){sum+=k<l.n?l.pressure[k]:air;count++}
    if(r&&k>=r.bottom){sum+=k<r.n?r.pressure[k]:air;count++}
    if(b&&k>=b.bottom){sum+=k<b.n?b.pressure[k]:air;count++}
    if(f&&k>=f.bottom){sum+=k<f.n?f.pressure[k]:air;count++}
    p[k]+=1.45*(sum/count-p[k]);
   }
  }
  for(const c of this.cells.values()){
   c.v.fill(0);
   for(let k=c.bottom;k<c.n;k++){
    c.v[k]=speed(c.V[k]+c.pressure[k]-c.pressure[k+1]);
    c.energy=Math.max(c.energy,Math.abs(c.v[k]));
   }
   c.fx=projectFace(c,c.right,c.u,c.U);
   c.fz=projectFace(c,c.front,c.w,c.W);
  }
 }
 step(body){
  if(body)this.body(body);
  if(!this.cells.size)return;
  this.prepare();this.advect();this.project();
  // Face area in wet Plancks times axial velocity times dt.
  // Each signed flux is debited and credited exactly once.
  for(const c of this.cells.values()){
   if(c.fx)transfer(c,c.right,c.fx);
   if(c.fz)transfer(c,c.front,c.fz);
  }
  for(const c of this.cells.values()){
   c.h=Math.max(c.bed,c.h+c.delta);
   c.age=c.energy>.15||Math.abs(c.delta)>.004||c.load?0:c.age+1;
   c.load=0;
  }
 }
 // Largest-remainder quantization preserves the total number of occupied
 // Plancks over the active domain. Sub-Planck transport survives in h.
 publish(){
  const changes=[],columns=[];
  let volume=0,base=0;
  for(const c of this.cells.values()){
   volume+=c.whole;
   c.next=Math.max(c.bed,Math.floor(c.h+1e-8));base+=c.next;
   columns.push(c);
  }
  const remaining=volume-base;
  if(remaining>0){
   columns.sort((a,b)=>(b.h-b.next)-(a.h-a.next));
   for(let i=0;i<remaining;i++)columns[i%columns.length].next++;
  }else if(remaining<0){
   columns.sort((a,b)=>(a.h-a.next)-(b.h-b.next));
   let left=-remaining;
   for(const c of columns){const n=Math.min(left,c.next-c.bed);c.next-=n;left-=n;if(!left)break}
  }
  for(const c of columns){
   if(c.next!==c.whole){changes.push(c.key,c.next);c.whole=c.next}
  }
  for(const [key,c] of this.cells){
   if(c.age<40||c.left?.age<24||c.right?.age<24||c.front?.age<24||c.back?.age<24)continue;
   this.retire(key,c);
  }
  return Int32Array.from(changes);
 }
 retire(key,c){
  // Persist physical fractional volume as well as the last published count.
  if(c.whole!==c.rest||Math.abs(c.h-c.rest)>1e-8)this.state.set(key,{whole:c.whole,h:c.h});
  else this.state.delete(key);
  this.cells.delete(key);
  for(const [,,side,back] of links)if(c[side])c[side][back]=null;
 }
 advance(dt,body){
  this.time+=dt;
  while(this.time>=DT){this.time-=DT;this.step(body)}
  return this.publish();
 }
}
function projectFace(c,d,u,pred){
 u.fill(0);
 if(!d)return 0;
 let flux=0;
 for(let k=Math.max(c.bottom,d.bottom);k<Math.max(c.n,d.n);k++){
  const air=(k-DEEP+.5)*G*DT;
  const v=speed(pred[k]+(k<c.n?c.pressure[k]:air)-(k<d.n?d.pressure[k]:air));
  const donor=v>0?c:d,wet=Math.min(1,Math.max(0,donor.h+DEEP-k));
  if(!wet)continue;
  u[k]=v;flux+=v*DT*wet;
  c.energy=Math.max(c.energy,Math.abs(v));d.energy=Math.max(d.energy,Math.abs(v));
 }
 if(flux>0)c.out+=flux;else d.out-=flux;
 return flux;
}
function transfer(c,d,q){
 const donor=q>0?c:d;
 const moved=q*Math.min(1,Math.max(0,donor.h-donor.bed)/donor.out);
 c.delta-=moved;d.delta+=moved;
}
