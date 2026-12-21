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

// Rendering adapter. The fluid worker supplies continuous surface heights;
// integer occupancy is derived locally, never sent back to the solver.
export const WATER=Object.freeze({color:0x3396aa,roughness:.34,metalness:0});
const address=(x,z)=>wrap(x,PERIOD)+PERIOD*wrap(z,PERIOD);
export class Water {
 constructor(floor,worker){
  this.floor=floor;this.changes=new Map();this.dirty=new Set();
  this.pending=0;this.busy=false;
  this.worker=worker;
  this.worker.onmessage=({data})=>{
   for(let i=0;i<data.length;i+=2){
    const key=data[i],height=data[i+1],x=key%PERIOD,z=Math.floor(key/PERIOD);
    const bed=this.floor(x,z),before=this.top(x,z,bed);
    if(height===Math.max(bed,0))this.changes.delete(key);
    else this.changes.set(key,height);
    if(this.top(x,z,bed)!==before)this.invalidate(x,z);
   }
   this.busy=false;
  };
  this.worker.onerror=e=>{console.error('Water solver:',e.message);this.busy=false};
 }
 surface(x,z,bed=this.floor(x,z)){
  return this.changes.get(address(x,z))??Math.max(0,bed);
 }
 top(x,z,bed=this.floor(x,z)){
  // Any positive intersection counts as wet. Ignore floating-point noise
  // at integer boundaries (one ten-millionth of a Planck).
  return Math.max(bed,Math.ceil(this.surface(x,z,bed)-1e-7));
 }
 occupied(x,y,z){
  const bed=this.floor(x,z);
  return y>=bed&&y<this.top(x,z,bed);
 }
 advance(dt,body){
  this.pending=Math.min(.075,this.pending+dt);
  if(this.busy||this.pending<.025)return;
  this.busy=true;this.worker.postMessage({dt:this.pending,body});
  this.pending=0;
 }
 invalidate(x,z){
  const id=(a,b)=>tileId(Math.floor(a/WIDTH),Math.floor(b/CHUNK));
  this.dirty.add(id(x,z));
  this.dirty.add(id(x-1,z));this.dirty.add(id(x+1,z));
  this.dirty.add(id(x,z-1));this.dirty.add(id(x,z+1));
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
  return {records,tops};
 }
}
