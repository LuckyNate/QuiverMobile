import {PERIOD,LIMIT,wrap,elevation,waterAddress} from './sandbox.js';
import {PER_METER} from './mixel.js';

// Finite-volume liquid on fixed XYZ addresses. Fill is fluid volume in
// units of a Planck volume, solely a solver property. The three velocity
// arrays represent the positive faces of each cell (a staggered MAC grid).
const N=32, NY=24, SLICE=N*N, COUNT=SLICE*NY;
const DT=.025,G=9.81*PER_METER,MAX_SPEED=11;
const STRIDE=[1,SLICE,N];
const signSpeed=v=>Math.max(-MAX_SPEED,Math.min(MAX_SPEED,v));
const idx=(x,y,z)=>x+N*z+SLICE*y;
const array=()=>new Float64Array(COUNT);

export class Fluid {
 constructor(solid=(x,y,z)=>y<elevation(x,z)){
  this.solid=solid;
  this.state=new Map();this.changed=new Map();
  this.fill=array();this.p=array();this.rhs=array();
  this.u=[array(),array(),array()];this.pred=[array(),array(),array()];
  this.q=[array(),array(),array()];this.inflow=array();this.outflow=array();
  this.delta=array();this.terrain=new Uint8Array(COUNT);this.blocked=new Uint8Array(COUNT);
  this.neighbors=STRIDE.map(()=>new Int32Array(COUNT).fill(-1));
  this.prev=STRIDE.map(()=>new Int32Array(COUNT).fill(-1));
  this.keys=array();this.time=0;this.origin=null;
 }
 baseline(x,y,z){return y<0&&!this.solid(x,y,z)?1:0}
 sample(x,y,z){
  const key=waterAddress(x,y,z);
  if(this.origin){
   const [ox,oy,oz]=this.origin,dx=wrap(x-ox,PERIOD),dz=wrap(z-oz,PERIOD),dy=y-oy;
   if(dx<N&&dy>=0&&dy<NY&&dz<N)return this.fill[idx(dx,dy,dz)];
  }
  return this.state.get(key)?.fill??this.baseline(x,y,z);
 }
 submerged(body){
  if(!body)return false;
  const {x,z,feet,radius}=body,r=Math.ceil(radius+1);
  for(let j=-r;j<=r;j++)for(let i=-r;i<=r;i++){
   if(i*i+j*j>(radius+1)**2)continue;
   for(let y=Math.floor(feet);y<Math.ceil(feet+17);y++)
    if(this.sample(x+i,y,z+j)>1e-6)return true;
  }
  return false;
 }
 save(persist=false){
  const [ox,oy,oz]=this.origin;
  for(let y=0;y<NY;y++)for(let z=0;z<N;z++)for(let x=0;x<N;x++){
   const i=idx(x,y,z),key=this.keys[i],v=this.fill[i];
   if(this.terrain[i])continue;
   const rest=oy+y<0?1:0;
   if(persist){
    const velocity=this.u.map(a=>a[i]);
    if(v!==rest||velocity.some(a=>Math.abs(a)>1e-5))this.state.set(key,{fill:v,velocity});
    else this.state.delete(key);
   }
   if(v!==(this.last?.get(key)??rest)){
    this.changed.set(key,v);
    if(v===rest)this.last.delete(key);else this.last.set(key,v);
   }
  }
 }
 load(body){
  if(this.origin)this.save(true);
  const x=body.x,z=body.z,feet=Math.floor(body.feet);
  // Active 3D window follows the disturbance, using the canonical world
  // coordinates. All unmodified water and terrain outside it are implicit.
  const cy=Math.abs(feet)<NY/2?0:feet+5;
  this.origin=[x-(N>>1),Math.max(-LIMIT,Math.min(LIMIT-NY,cy-(NY>>1))),z-(N>>1)];
  if(!this.last)this.last=new Map();
  const [ox,oy,oz]=this.origin;
  for(let j=0;j<NY;j++)for(let k=0;k<N;k++)for(let i=0;i<N;i++){
   const a=idx(i,j,k),X=ox+i,Y=oy+j,Z=oz+k,key=waterAddress(X,Y,Z);
   this.keys[a]=key;
   this.terrain[a]=Number(this.solid(X,Y,Z));
   const stored=this.state.get(key);
   this.fill[a]=this.terrain[a]?0:stored?.fill??Number(Y<0);
   this.p[a]=0;
   for(let d=0;d<3;d++){
    this.u[d][a]=stored?.velocity[d]??0;
    const coord=[i,j,k][d],size=d===1?NY:N;
    this.neighbors[d][a]=coord+1<size?a+STRIDE[d]:-1;
    this.prev[d][a]=coord>0?a-STRIDE[d]:-1;
   }
  }
 }
 track(body){
  if(!body)return;
  // While active, read the current simulation, not a render-derived query.
  if(!this.submerged(body))return;
  if(!this.origin){this.load(body);return}
  const [x,y,z]=this.origin;
  const dx=wrap(body.x-x,PERIOD),dz=wrap(body.z-z,PERIOD);
  if(dx<8||dx>=N-8||dz<8||dz>=N-8||body.feet<y-2||body.feet>=y+NY-4)this.load(body);
 }
 // A newly occupied solid cell cannot keep its water. Move its volume
 // along connected open cells to the nearest available capacity. This is
 // the conservative swept-volume boundary update for a moving occupant.
 solidBoundary(body){
  this.blocked.set(this.terrain);
  if(!body)return;
  const [ox,oy,oz]=this.origin,covered=[];
  const r=Math.ceil(body.radius),bx=wrap(body.x-ox,PERIOD),bz=wrap(body.z-oz,PERIOD);
  let displaced=0;
  for(let j=-r;j<=r;j++)for(let i=-r;i<=r;i++){
   if(i*i+j*j>body.radius*body.radius)continue;
   const x=bx+i,z=bz+j;
   if(x<0||z<0||x>=N||z>=N)continue;
   for(let y=Math.max(0,Math.floor(body.feet)-oy);y<Math.min(NY,Math.ceil(body.feet+17)-oy);y++){
    const a=idx(x,y,z);
    if(this.terrain[a])continue;
    this.blocked[a]=1;covered.push(a);displaced+=this.fill[a];
   }
  }
  if(!displaced)return;
  // Flood the connected fluid/air domain from the body's swept faces.
  // Capacity is gathered before writing so a closed, full region cannot
  // lose liquid when the moving boundary cannot make room.
  const seen=new Uint8Array(COUNT),queue=[],destinations=[];
  let capacity=0;
  for(const a of covered){
   seen[a]=1;
   for(let d=0;d<3;d++)for(const b of [this.neighbors[d][a],this.prev[d][a]]){
    if(b>=0&&!this.blocked[b]&&!seen[b]){seen[b]=1;queue.push(b)}
   }
  }
  for(let i=0;i<queue.length&&capacity<displaced;i++){
   const a=queue[i],free=1-this.fill[a];
   if(free>0){destinations.push(a);capacity+=free}
   for(let d=0;d<3;d++)for(const b of [this.neighbors[d][a],this.prev[d][a]]){
    if(b>=0&&!this.blocked[b]&&!seen[b]){seen[b]=1;queue.push(b)}
   }
  }
  if(capacity+1e-9<displaced){for(const a of covered)this.blocked[a]=0;return}
  for(const a of covered)this.fill[a]=0;
  for(const a of destinations){
   const amount=Math.min(displaced,1-this.fill[a]);this.fill[a]+=amount;displaced-=amount;
   if(displaced<=1e-12)break;
  }
 }
 // Advection of the three velocity fields with a CFL-limited upwind step.
 // Gravity acts on Y; a moving body transfers momentum into intersecting
 // fluid faces. Pressure propagates this input through neighboring cells.
 predict(body){
  const [ox,oy,oz]=this.origin;
  for(let a=0;a<COUNT;a++){
   const x=a%N,y=Math.floor(a/SLICE),z=Math.floor(a/N)%N;
   const X=ox+x,Y=oy+y,Z=oz+z;
   for(let d=0;d<3;d++){
    const b=this.neighbors[d][a],out=this.pred[d];
    if(b<0||this.blocked[a]||this.blocked[b]||Math.max(this.fill[a],this.fill[b])<1e-8){out[a]=0;continue}
    let value=this.u[d][a],total=0,adv=0;
    for(let e=0;e<3;e++){
     const v=this.u[e][a],from=v>=0?this.prev[e][a]:this.neighbors[e][a];
     if(from<0||this.blocked[from])continue;
     const t=Math.abs(v)*DT;total+=t;adv+=t*(this.u[d][from]-value);
    }
    value+=adv/Math.max(1,total);
    // Gravity is included in the pressure potential below.
    if(body){
     const dx=wrap(X-body.x+PERIOD/2,PERIOD)-PERIOD/2,dz=wrap(Z-body.z+PERIOD/2,PERIOD)-PERIOD/2;
     const distance=dx*dx+dz*dz;
     if(distance<=(body.radius+2)**2&&Y>=body.feet-1&&Y<body.feet+18){
      const weight=.75*(1-distance/(body.radius+2)**2);
      value+=(signSpeed([body.vx,body.vy,body.vz][d])-value)*weight;
     }
    }
    out[a]=signSpeed(value*.997);
   }
  }
 }
 project(){
  const p=this.p,terrain=this.blocked,oy=this.origin[1],g=G*DT;
  // Solve for dt*(pressure/density + g*y). This exactly balances the
  // hydrostatic seed. Air pressure is zero at the local shared face.
  // Gravity remains active on partially filled, freely moving cells.
  for(let a=0;a<COUNT;a++){
   if(terrain[a]||this.fill[a]<.99){p[a]=0;continue}
   let div=0;
   for(let d=0;d<3;d++){
    const b=this.prev[d][a];
    div+=this.pred[d][a]-(b>=0?this.pred[d][b]:0);
   }
   this.rhs[a]=div;
  }
  for(let pass=0;pass<18;pass++)for(let a=0;a<COUNT;a++){
   if(terrain[a]||this.fill[a]<.99)continue;
   const y=oy+Math.floor(a/SLICE)+.5;
   let sum=-this.rhs[a],n=0;
   for(let d=0;d<3;d++){
    const b=this.neighbors[d][a],c=this.prev[d][a],half=d===1?.5:0;
    if(b>=0&&!terrain[b]){sum+=this.fill[b]>=.99?p[b]:g*(y+half);n++}
    if(c>=0&&!terrain[c]){sum+=this.fill[c]>=.99?p[c]:g*(y-half);n++}
   }
   if(n)p[a]+=1.5*(sum/n-p[a]);
  }
  for(let a=0;a<COUNT;a++)for(let d=0;d<3;d++){
   const b=this.neighbors[d][a];
   if(b<0||terrain[a]||terrain[b]||Math.max(this.fill[a],this.fill[b])<1e-8){this.u[d][a]=0;continue}
   const A=this.fill[a]>=.99,B=this.fill[b]>=.99;
   const face=g*(oy+Math.floor(a/SLICE)+.5+(d===1?.5:0));
   const force=A||B?(A?p[a]:face)-(B?p[b]:face):(d===1?-g:0);
   this.u[d][a]=signSpeed(this.pred[d][a]+force);
  }
 }
 // Flux = axial velocity * open face area * dt. All three axes
 // exchange mass simultaneously. No fill is created or deleted. The
 // destination capacity and donor mass limit exchanges at free surfaces.
 transport(){
  const fill=this.fill;
  this.inflow.fill(0);this.outflow.fill(0);this.delta.fill(0);
  for(let a=0;a<COUNT;a++)for(let d=0;d<3;d++){
   const b=this.neighbors[d][a],v=this.u[d][a];
   let q=0;
   if(b>=0&&v){
    const donor=v>0?a:b,dest=v>0?b:a;
    if(fill[donor]>0&&fill[dest]<1)q=v*DT*Math.min(1,fill[donor])*Math.min(1,1-fill[dest]);
    this.outflow[donor]+=Math.abs(q);this.inflow[dest]+=Math.abs(q);
   }
   this.q[d][a]=q;
  }
  for(let a=0;a<COUNT;a++)for(let d=0;d<3;d++){
   const q=this.q[d][a];
   if(!q)continue;
   const b=this.neighbors[d][a],donor=q>0?a:b,dest=q>0?b:a;
   const moved=q*Math.min(1,fill[donor]/this.outflow[donor],(1-fill[dest])/this.inflow[dest]);
   this.delta[a]-=moved;this.delta[b]+=moved;
  }
  for(let a=0;a<COUNT;a++)fill[a]=Math.max(0,Math.min(1,fill[a]+this.delta[a]));
 }
 step(body){
  this.track(body);
  if(!this.origin)return;
  this.solidBoundary(body);this.predict(body);this.project();this.transport();
  this.save();
 }
 advance(dt,body){
  this.time+=dt;
  while(this.time>=DT){this.time-=DT;this.step(body)}
  const result=new Float64Array(this.changed.size*2);
  let i=0;
  for(const [key,fill] of this.changed){result[i++]=key;result[i++]=fill}
  this.changed.clear();return result;
 }
}
