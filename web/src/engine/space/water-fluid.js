import {PERIOD,LIMIT,wrap,elevation,waterAddress} from './sandbox.js';
import {PER_METER} from './mixel.js';

// The fluid owns mass, pressure and axial face velocities at the existing
// integer XYZ addresses. There is no player or camera centered domain.
// Resting seeded water is implicit; only disturbed addresses and their
// interacting neighbors need to participate in a solve.
const DT=.025,G=9.81*PER_METER;
const DIR=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
// Numerical precision only. No artificial viscosity or velocity ceiling.
const MASS_EPS=1e-9,VEL_EPS=MASS_EPS/DT,FULL=.99;

export class Fluid {
 constructor(solid){
  if(solid)this.solid=solid;
  else{
   const beds=new Map();
   this.solid=(x,y,z)=>{
    const key=wrap(x,PERIOD)+PERIOD*wrap(z,PERIOD);
    let bed=beds.get(key);if(bed===undefined){bed=elevation(x,z);beds.set(key,bed)}
    return y<bed;
   };
  }this.active=new Map();this.resting=new Map();
  this.changed=new Map();this.time=0;this.solids=new Set();this.dt=DT;this.pressureDt=DT;
  this.blocked=new Set();this.bodyCells=new Set();
 }
 baseline(x,y,z){return y<0&&!this.solid(x,y,z)?1:0}
 sample(x,y,z){
  if(y< -LIMIT||y>=LIMIT)return 0;
  const key=waterAddress(x,y,z);
  return this.active.get(key)?.fill??this.resting.get(key)??this.baseline(wrap(x,PERIOD),y,wrap(z,PERIOD));
 }
 cell(x,y,z){
  if(y< -LIMIT||y>=LIMIT)return null;
  x=wrap(x,PERIOD);z=wrap(z,PERIOD);
  const key=waterAddress(x,y,z),old=this.active.get(key);
  if(old)return old;
  if(this.solids.has(key))return null;
  if(this.solid(x,y,z)){this.solids.add(key);return null}
  const rest=y<0?1:0;
  const c={x,y,z,key,fill:this.resting.get(key)??rest,rest,
   n:Array(6).fill(null),u:[0,0,0],pred:[0,0,0],q:[0,0,0],
   p:0,rhs:0,energy:0,delta:0,out:0,in:0,age:0,touched:false};
  this.resting.delete(key);this.active.set(key,c);
  for(let i=0;i<6;i++){
   const [dx,dy,dz]=DIR[i],d=this.active.get(waterAddress(x+dx,y+dy,z+dz));
   if(d&&d.y===y+dy){c.n[i]=d;d.n[i^1]=c}
  }
  return c;
 }
 neighbor(c,i){
  if(c.n[i])return c.n[i];
  const [dx,dy,dz]=DIR[i];return this.cell(c.x+dx,c.y+dy,c.z+dz);
 }
 touch(c){if(c){c.touched=true;c.age=0}}
 open(c){return c&&!this.blocked.has(c.key)}
 publish(c,fill){
  if(fill===c.fill)return;
  const change=Math.abs(fill-c.fill);
  c.fill=fill;this.changed.set(c.key,fill);
  if(change>MASS_EPS)this.touch(c);
 }
 // Solid motion reserves its real occupied addresses. The swept liquid
 // is displaced along connected adjacent faces into available capacity.
 // The affected addresses remain active after the body leaves.
 solidBoundary(body){
  const prior=this.bodyCells;this.bodyCells=new Set();this.blocked=new Set();
  if(body){
   const r=Math.ceil(body.radius);
   for(let z=-r;z<=r;z++)for(let x=-r;x<=r;x++){
    if(x*x+z*z>body.radius*body.radius)continue;
    for(let y=Math.floor(body.feet);y<Math.ceil(body.feet+17);y++){
     const X=body.x+x,Z=body.z+z,key=waterAddress(X,y,Z);
     this.blocked.add(key);
     if(this.sample(X,y,Z)>MASS_EPS||this.active.has(key)){
      const c=this.cell(X,y,Z);
      if(c)this.bodyCells.add(c);
     }
    }
   }
  }
  for(const c of prior)if(!this.blocked.has(c.key))this.touch(c);
  const covered=[...this.bodyCells].filter(c=>c.fill>0);
  let displaced=covered.reduce((n,c)=>n+c.fill,0);
  if(!displaced)return;
  const queue=[],seen=new Set(),destinations=[];
  // Prefer upward flow for an immersed moving boundary, then the other
  // five faces. This ordering only determines how a swept volume is
  // distributed among connected open space; each transfer preserves mass.
  const order=[2,0,1,4,5,3];
  const visit=c=>{
   if(!c||this.blocked.has(c.key)||seen.has(c.key))return;
   seen.add(c.key);queue.push(c);
  };
  for(const c of covered)for(const d of order)visit(this.neighbor(c,d));
  let capacity=0;
  // A deeply submerged swept face can exchange through a full axial run
  // without enumerating the entire surrounding ocean. The volume moves
  // through contiguous liquid along Y; only the receiving end changes
  // fill. It introduces no synthetic impulse or new spatial structure.
  for(const c of covered){
   if(this.blocked.has(waterAddress(c.x,c.y+1,c.z)))continue;
   let y=c.y+1;
   // Only collapse a genuinely full contiguous run. Local free faces
   // participate in the ordinary adjacent-face displacement below.
   if(this.sample(c.x,y,c.z)<FULL)continue;
   while(y<LIMIT&&!this.blocked.has(waterAddress(c.x,y,c.z))&&
     !this.solid(c.x,y,c.z)&&this.sample(c.x,y,c.z)>=1-MASS_EPS)y++;
   if(y>=LIMIT||this.solid(c.x,y,c.z)||this.blocked.has(waterAddress(c.x,y,c.z)))continue;
   const dest=this.cell(c.x,y,c.z);
   if(dest&&dest.fill<1&&!destinations.includes(dest)){
    destinations.push(dest);capacity+=1-dest.fill;seen.add(dest.key);queue.unshift(dest);
    for(let j=c.y+1;j<y;j++)this.touch(this.cell(c.x,j,c.z));
   }
   if(capacity>=displaced)break;
  }
  // Expand through the hash instead of stopping at a simulation window.
  for(let i=0;i<queue.length&&capacity<displaced;i++){
   const c=queue[i];
   if(c.fill<1&&!destinations.includes(c)){destinations.push(c);capacity+=1-c.fill}
   if(capacity<displaced)for(const d of order)visit(this.neighbor(c,d));
  }
  if(capacity+MASS_EPS<displaced){
   for(const c of covered)this.blocked.delete(c.key);
   return;
  }
  for(const c of covered)this.publish(c,0);
  for(const c of destinations){
   const v=Math.min(displaced,1-c.fill);this.publish(c,c.fill+v);displaced-=v;
   if(displaced<=1e-12)break;
  }
 }
 // The active set expands only from real fluid motion or disturbance.
 // No address is removed because of distance from the player.
 prepare(){
  // Reactivate adjacent addresses wherever fluid has a physical exchange
  // to make. Resting water and air need no allocation. Use round-off
  // tolerance only, rather than discarding small physical disturbances.
  for(const c of [...this.active.values()]){
   if(c.touched||c.energy>VEL_EPS||Math.abs(c.p)>VEL_EPS||
      Math.abs(c.fill-c.rest)>MASS_EPS){
    for(let i=0;i<6;i++){
     if(c.n[i])continue;
     const [dx,dy,dz]=DIR[i],x=wrap(c.x+dx,PERIOD),y=c.y+dy,z=wrap(c.z+dz,PERIOD);
     if(y< -LIMIT||y>=LIMIT)continue;
     const key=waterAddress(x,y,z);
     if(this.solids.has(key)||this.blocked.has(key))continue;
     if(this.solid(x,y,z)){this.solids.add(key);continue}
     const other=this.resting.get(key)??Number(y<0);
     if(c.fill<=MASS_EPS&&other<=MASS_EPS)continue;
     // No pressure or movement is required across undisturbed full faces.
     if(c.fill>=FULL&&other>=FULL){
      // Uniform, fully occupied matter remains implicit until a
      // neighboring free volume or moving solid can change occupancy.
      let exposed=false;
      for(const [a,b,d] of DIR){
       const X=wrap(x+a,PERIOD),Y=y+b,Z=wrap(z+d,PERIOD);
       if(Y< -LIMIT||Y>=LIMIT||this.blocked.has(waterAddress(X,Y,Z)))continue;
       if(!this.solids.has(waterAddress(X,Y,Z))&&this.sample(X,Y,Z)<FULL&&!this.solid(X,Y,Z)){exposed=true;break}
      }
      if(!exposed)continue;
     }
     this.neighbor(c,i);
    }
   }
   c.touched=false;
  }
  for(const c of this.active.values()){
   c.energy=0;c.out=0;c.in=0;c.delta=0;
  }
 }
 // Advect momentum on the staggered axial faces.
 predict(){
  const dt=this.dt;
  for(const c of this.active.values())for(let d=0;d<3;d++){
   const b=c.n[2*d];
   if(!this.open(c)||!this.open(b)||Math.max(c.fill,b.fill)<MASS_EPS){c.pred[d]=0;continue}
   let v=c.u[d],adv=0;
   for(let e=0;e<3;e++){
    const u=c.u[e],from=c.n[2*e+(u>=0?1:0)];
    if(!this.open(from))continue;
    adv+=Math.abs(u)*dt*(from.u[d]-v);
   }
   c.pred[d]=v+adv;
  }
 }
 // Pressure potential incorporates gravity. A partial cell uses its
 // actual fill fraction, so even a shallow amount has a pressure gradient
 // and can continue flowing. There is no heightfield or surface column.
 boundaryHead(c,faceY){
  return G*this.dt*(c.fill>0?c.y+c.fill:faceY);
 }
 project(){
  for(const c of this.active.values()){
   c.pressurized=this.open(c)&&c.fill>=FULL;
  }
  for(const c of this.active.values()){
   if(!c.pressurized){c.p=0;continue}
   let div=0;
   for(let d=0;d<3;d++)div+=c.pred[d]-(c.n[2*d+1]?.pred[d]??0);
   c.rhs=div;
  }
  for(let pass=0;pass<8;pass++)for(const c of this.active.values()){
   if(!c.pressurized)continue;
   let sum=-c.rhs,n=0;
   for(let i=0;i<6;i++){
    const b=c.n[i];if(!this.open(b))continue;
    const face=c.y+.5+(i===2?.5:i===3?-.5:0);
    sum+=b.pressurized?b.p:this.boundaryHead(b,face);n++;
   }
   if(n)c.p+=1.4*(sum/n-c.p);
  }
  for(const c of this.active.values())for(let d=0;d<3;d++){
   const b=c.n[2*d];
   if(!this.open(c)||!this.open(b)||Math.max(c.fill,b.fill)<MASS_EPS){c.u[d]=0;continue}
   const aFull=c.pressurized,bFull=b.pressurized,face=c.y+.5+(d===1?.5:0);
   let force;
   if(aFull||bFull)force=(aFull?c.p:this.boundaryHead(c,face))-(bFull?b.p:this.boundaryHead(b,face));
   else force=G*this.dt*(c.y+c.fill-b.y-b.fill);
   const v=c.pred[d]+force;
   // A dry source cannot push liquid into another cell.
   c.u[d]=v>0&&c.fill<=MASS_EPS||v<0&&b.fill<=MASS_EPS?0:v;
   c.energy=Math.max(c.energy,Math.abs(c.u[d]));b.energy=Math.max(b.energy,Math.abs(c.u[d]));
  }
 }
 // Axial fluxes across shared Planck faces. The destination can receive
 // water while sending its own water onward, including fully wet cells.
 // Donor/receiver constraints are applied to continuous mass, never to
 // the render occupancy count.
 transport(){
  const faces=[];
  for(const c of this.active.values())for(let d=0;d<3;d++){
   const b=c.n[2*d],v=c.u[d];if(!b||!v)continue;
   const donor=v>0?c:b,dest=v>0?b:c;
   if(!this.open(donor)||!this.open(dest)||donor.fill<=0)continue;
   const amount=Math.min(donor.fill,Math.abs(v)*this.dt);
   if(amount<=0)continue;
   donor.out+=amount;dest.in+=amount;faces.push({donor,dest,amount});
  }
  // First constrain total outflow by available water.
  for(const f of faces)f.amount*=Math.min(1,f.donor.fill/f.donor.out);
  // Then constrain receiving volume, accounting for simultaneous outflow.
  // Iterate the capacity constraint down the connected chain.
  for(let pass=0;pass<5;pass++){
   for(const c of this.active.values()){c.in=0;c.out=0}
   for(const f of faces){f.donor.out+=f.amount;f.dest.in+=f.amount}
   let constrained=false;
   for(const f of faces){
    const c=f.dest,capacity=Math.max(0,1-c.fill+c.out);
    if(c.in>capacity+1e-12){f.amount*=capacity/c.in;constrained=true}
   }
   if(!constrained)break;
  }
  // Final conservative application. Remaining capacity is updated on both
  // sides. Several passes let a full neighbor pass on incoming volume.
  for(let pass=0;pass<3;pass++)for(const f of faces){
   const n=Math.min(f.amount,f.donor.fill+f.donor.delta,1-f.dest.fill-f.dest.delta);
   if(n<=0)continue;
   f.donor.delta-=n;f.dest.delta+=n;f.amount-=n;
  }
  for(const c of this.active.values()){
   if(c.delta)this.publish(c,Math.max(0,Math.min(1,c.fill+c.delta)));
  }
 }
 retire(){
  const resting=[];
  for(const c of this.active.values()){
   // Never retire a cell with significant movement or continuing exchange.
   // Retiring does not erase any fractional mass. A neighbor can wake the
   // address through its existing hash at any subsequent tick.
   const quiet=Math.abs(c.delta)<MASS_EPS&&c.energy<VEL_EPS&&!c.touched&&!this.blocked.has(c.key);
   c.age=quiet?1:0;
  }
  for(const c of this.active.values()){
   if(!c.age||c.n.some(d=>d&&!d.age))continue;
   resting.push(c);
  }
  for(const c of resting){
   if(c.fill!==c.rest)this.resting.set(c.key,c.fill);
   this.active.delete(c.key);
   for(let i=0;i<6;i++)if(c.n[i])c.n[i].n[i^1]=null;
  }
 }
 // CFL stability controls duration, not a cap on physical velocity.
 // Read the actual face velocities generated by solid displacement.
 rate(){
  let rate=0;
  for(const c of this.active.values()){
   let sum=0;
   for(let d=0;d<3;d++)sum+=Math.max(Math.abs(c.u[d]),Math.abs(c.n[2*d+1]?.u[d]??0));
   rate=Math.max(rate,sum);
  }
  return rate;
 }
 step(body,remaining=DT){
  this.solidBoundary(body);
  if(!this.active.size)return remaining;
  this.prepare();
  // At most one Planck of total axial displacement per substep. The
  // acceleration term includes gravity starting from zero velocity.
  this.dt=Math.min(remaining,DT,1/(this.rate()+Math.sqrt(G)));
  // A projected velocity can be greater than its prediction. Re-run
  // the substep at a stable duration from the original momentum rather
  // than clamping velocity or advancing with inconsistent timing.
  for(const c of this.active.values()){
   c.oldU0=c.u[0];c.oldU1=c.u[1];c.oldU2=c.u[2];
   c.oldP=c.p/this.pressureDt;
  }
  while(true){
   for(const c of this.active.values()){
    c.u[0]=c.oldU0;c.u[1]=c.oldU1;c.u[2]=c.oldU2;c.p=c.oldP*this.dt;c.energy=0;
   }
   this.predict();this.project();
   const courant=this.rate()*this.dt;
   if(courant<=1+1e-9)break;
   this.dt/=courant;
  }
  this.pressureDt=this.dt;
  this.transport();this.retire();
  return this.dt;
 }
 advance(dt,body){
  this.time+=dt;
  // The full real-time interval is consumed in stable substeps, including
  // the last remainder. No elapsed time is silently discarded.
  while(this.time>1e-10){this.time=Math.max(0,this.time-this.step(body,this.time))}
  const result=new Float64Array(this.changed.size*2);let i=0;
  for(const [key,fill] of this.changed){result[i++]=key;result[i++]=fill}
  this.changed.clear();return result;
 }
}
