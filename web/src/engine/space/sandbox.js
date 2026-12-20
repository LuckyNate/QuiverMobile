import {CHUNK,WIDTH,PER_METER,AREA,pack,offset,occupied} from './mixel.js';

export const SIDE=256, PERIOD=SIDE*CHUNK, SIZE=PERIOD/PER_METER;
export const LIMIT=PERIOD/2, TILE_X=WIDTH/PER_METER, TILE_Z=CHUNK/PER_METER;
export const wrap=(v,n=SIZE)=>v-n*Math.floor(v/n);
export const nearest=(v,reference)=>reference+wrap(v-reference+SIZE/2)-SIZE/2;
export const tileId=(i,k)=>wrap(i,PERIOD/WIDTH)+wrap(k,SIDE)*(PERIOD/WIDTH);

// The lattice repeats in both horizontal directions, including the derivatives
// of the interpolated field. Sample the centre of each integer column.
function lattice(x,z){
 let h=Math.imul(x+11,374761393)^Math.imul(z+83,668265263);
 h=Math.imul(h^(h>>>13),1274126177);
 return ((h^(h>>>16))>>>0)/2147483648-1;
}
function noise(x,z,n){
 const a=x*n/PERIOD,b=z*n/PERIOD,i=Math.floor(a),k=Math.floor(b);
 const f=t=>t*t*(3-2*t),u=f(a-i),v=f(b-k);
 const j=(i+1)%n,l=(k+1)%n;
 return (lattice(i,k)*(1-u)+lattice(j,k)*u)*(1-v)+(lattice(i,l)*(1-u)+lattice(j,l)*u)*v;
}
export function elevation(px,pz){
 const x=wrap(px,PERIOD)+.5,z=wrap(pz,PERIOD)+.5;
 const a=x*2*Math.PI/PERIOD,b=z*2*Math.PI/PERIOD;
 const h=3+6*Math.cos(a*2+b)+4*Math.sin(b*3-a)+
  7*noise(x,z,5)+2.7*noise(x,z,11)+.9*noise(x,z,23)+.21*noise(x,z,59)+.065*noise(x,z,131);
 return Math.round(h*PER_METER);
}

// A column index spans all 256 vertical chunks. Uniform layers have an
// implicit root. Only layers intersecting the surface need occupancy masks.
function layer(heights,base){
 const solid=new Uint8Array(AREA*CHUNK);
 let count=0;
 for(let i=0;i<AREA;i++){
  const n=Math.min(CHUNK,heights[i]-base);
  for(let y=0;y<n;y++){solid[y*AREA+i]=1;count++}
 }
 function visit(x,y,z,s){
  if(s===5){
   const bits=new Uint32Array(4);
   let n=0;
   for(let j=0;j<5;j++)for(let k=0;k<5;k++)for(let i=0;i<5;i++){
    if(!solid[offset(x+i,y+j,z+k)])continue;
    const b=i+5*k+25*j;bits[b>>>5]|=1<<(b&31);n++;
   }
   return n===0?false:n===125?true:bits;
  }
  const children=[],r=s/2;
  for(let i=0;i<8;i++)children.push(visit(x+(i&1)*r,y+((i>>1)&1)*r,z+(i>>2)*r,r));
  return typeof children[0]==='boolean'&&children.every(v=>v===children[0])?children[0]:children;
 }
 return {base,trees:[visit(0,0,0,CHUNK),visit(CHUNK,0,0,CHUNK)],records:pack(solid,count)};
}

export function makeTile(i,k){
 const heights=new Int16Array(AREA);
 let low=LIMIT,high=-LIMIT;
 for(let z=0;z<CHUNK;z++)for(let x=0;x<WIDTH;x++){
  const h=elevation(i*WIDTH+x,k*CHUNK+z);
  heights[x+WIDTH*z]=h;
  low=Math.min(low,h);high=Math.max(high,h);
 }
 // Include one solid support region under the lowest surface.
 const base=(Math.floor(low/CHUNK)-1)*CHUNK,layers=[];
 for(let y=base;y<high;y+=CHUNK)layers.push(layer(heights,y));
 return {i,k,heights,base,high,layers};
}
export function tileOccupied(tile,x,y,z){
 if(y< -LIMIT||y>=LIMIT)return false;
 if(y<tile.base)return true;
 if(y>=tile.high)return false;
 const level=tile.layers[Math.floor((y-tile.base)/CHUNK)];
 return occupied(level.trees[x<CHUNK?0:1],x%CHUNK,y-level.base,z);
}

// Water occupies [floor,top) in each column. Still sea is implicit. Only
// deviations survive streaming, keyed by canonical horizontal Planck address.
export const WATER=Object.freeze({color:0x3396aa,roughness:.34,metalness:0});
const address=(x,z)=>wrap(x,PERIOD)+PERIOD*wrap(z,PERIOD);
export class Water {
 constructor(floor){
  this.floor=floor;
  this.changes=new Map();
  this.active=new Set();
  this.falling=new Map();
  this.dirty=new Set();
  this.time=0;this.phase=0;
 }
 top(x,z,bed=this.floor(x,z)){
  return this.changes.get(address(x,z))??Math.max(0,bed);
 }
 occupied(x,y,z){
  const bed=this.floor(x,z);
  const drop=this.falling.get(address(x,z));
  return (y>=bed&&y<this.top(x,z,bed))||!!(drop&&y>=drop.y&&y<drop.y+drop.h);
 }
 set(x,z,bed,top){
  const key=address(x,z);
  if(top===Math.max(0,bed))this.changes.delete(key);
  else this.changes.set(key,top);
  this.active.add(key);
  this.invalidate(x,z);
 }
 invalidate(x,z){
  const id=(a,b)=>tileId(Math.floor(a/WIDTH),Math.floor(b/CHUNK));
  this.dirty.add(id(x,z));
  this.dirty.add(id(x-1,z));this.dirty.add(id(x+1,z));
  this.dirty.add(id(x,z-1));this.dirty.add(id(x,z+1));
 }
 // Intersect a shared face with terrain and available water. Coalesce
 // neighboring strips with identical head and clearance into one transfer.
 face(x,z,axis,span,push=0,feet=0){
  const dx=axis===0?1:0,dz=1-dx;
  let run=null;
  const flush=()=>{
   if(!run)return;
   const {start,width,a,b,depth,sign}=run;
   // One axial step sweeps a width × depth face. A lower receiving
   // column leaves air under the transferred prism until the Y pass.
   const volume=width*depth;
   const source=sign>0?a:b,target=sign>0?b:a;
   const base=source-depth;
   const drop=base>target?{
    x:x+start*dz+(sign>0?dx:0),z:z+start*dx+(sign>0?dz:0),
    w:dx||width,l:dz||width,y:base,h:depth,target,volume
   }:null;
   for(let i=start;i<start+width;i++){
    const u=x+i*dz,v=z+i*dx;
    const sx=u+(sign<0?dx:0),sz=v+(sign<0?dz:0);
    const tx=sx+sign*dx,tz=sz+sign*dz;
    this.set(sx,sz,this.floor(sx,sz),base);
    if(drop){
     this.falling.set(address(tx,tz),drop);
     this.invalidate(tx,tz);
    }else this.set(tx,tz,this.floor(tx,tz),target+depth);
   }
   run=null;
  };
  for(let i=0;i<span;i++){
   const u=x+i*dz,v=z+i*dx;
   if(this.falling.has(address(u,v))||this.falling.has(address(u+dx,v+dz))){flush();continue}
   const lo=this.floor(u,v),hi=this.floor(u+dx,v+dz);
   const a=this.top(u,v,lo),b=this.top(u+dx,v+dz,hi);
   const sign=push||Math.sign(a-b);
   const available=sign>0?a-lo:b-hi;
   const source=sign>0?a:b,target=sign>0?b:a;
   // A moving body can lift a leading strip. Free flow equalizes heads.
   const amount=push?(feet<source&&target<=source&&target<LIMIT?1:0):Math.floor(Math.abs(a-b)/2);
   const depth=Math.min(available,amount);
   if(run&&(a!==run.a||b!==run.b||depth!==run.depth))flush();
   if(!depth)continue;
   if(!run)run={start:i,width:0,a,b,depth,sign};
   run.width++;
  }
  flush();
 }
 displace(from,to,feet,radius){
  for(let axis=0;axis<2;axis++){
   const s=Math.sign(to[axis]-from[axis]);
   if(!s)continue;
   const edge=from[axis]+s*radius+(s<0?-1:0);
   const start=from[1-axis]-radius;
   this.face(axis?start:edge,axis?edge:start,axis,2*radius+1,s,feet);
  }
 }
 sweep(axis,pending){
  // Both faces of each disturbed column, sorted along their shared edge.
  const faces=new Set();
  for(const key of pending){
   const x=key%PERIOD,z=Math.floor(key/PERIOD);
   const u=axis?z:x,v=axis?x:z;
   faces.add(u*PERIOD+v);faces.add(wrap(u-1,PERIOD)*PERIOD+v);
  }
  const keys=Array.from(faces).sort((a,b)=>a-b);
  for(let i=0;i<keys.length;){
   const u=Math.floor(keys[i]/PERIOD),v=keys[i]%PERIOD;
   let end=i+1;
   while(end<keys.length&&keys[end]===keys[end-1]+1&&keys[end]<(u+1)*PERIOD)end++;
   this.face(axis?v:u,axis?u:v,axis,end-i);
   i=end;
  }
 }
 // All columns under a falling prism have the same support and stay
 // reserved until contact. Move the entire prism by one Y Planck per tick.
 gravity(){
  for(const drop of new Set(this.falling.values())){
   drop.y--;
   const {x,z,w,l,y,target,volume}=drop;
   const height=volume/(w*l);
   for(let i=x;i<x+w;i++)for(let j=z;j<z+l;j++){
    if(y>target)this.invalidate(i,j);
    else{
     this.falling.delete(address(i,j));
     this.set(i,j,this.floor(i,j),target+height);
    }
   }
  }
 }
 advance(dt){
  this.time+=dt;
  while(this.time>=.075){
   this.time-=.075;
   if(this.falling.size)this.gravity();
   if(!this.active.size)continue;
   const pending=this.active;
   this.active=new Set();
   this.phase^=1;
   this.sweep(this.phase,pending);this.sweep(1-this.phase,pending);
  }
 }
 // Pack equal vertical intervals into disjoint rectangular water MIXELs.
 pack(tile){
  const x0=tile.i*WIDTH,z0=tile.k*CHUNK,bed=tile.heights;
  const tops=new Int16Array(AREA),records=[];
  let previous=new Map();
  for(let z=0;z<CHUNK;z++){
   const row=new Map();
   for(let x=0;x<WIDTH;x++){
    const i=z*WIDTH+x;
    tops[i]=this.top(x0+x,z0+z,bed[i]);
   }
   for(let x=0;x<WIDTH;){
    const i=z*WIDTH+x,y=bed[i],h=tops[i]-y;
    if(!h){x++;continue}
    let w=1;
    while(x+w<WIDTH&&bed[i+w]===y&&tops[i+w]===tops[i])w++;
    let m=previous.get(x);
    if(m&&m.y===y&&m.h===h&&m.w===w)m.l++;
    else{m={x,y,z,w,h,l:1};records.push(m)}
    row.set(x,m);x+=w;
   }
   previous=row;
  }
  // Clip the render copies at tile boundaries. The physical prism remains whole.
  for(const d of new Set(this.falling.values())){
   const u=wrap(d.x-x0+PERIOD/2,PERIOD)-PERIOD/2,v=wrap(d.z-z0+PERIOD/2,PERIOD)-PERIOD/2;
   const x=Math.max(0,u),z=Math.max(0,v);
   const w=Math.min(WIDTH,u+d.w)-x,l=Math.min(CHUNK,v+d.l)-z;
   if(w>0&&l>0)records.push({x,y:d.y,z,w,h:d.h,l,falling:true});
  }
  return {records,tops};
 }
}
