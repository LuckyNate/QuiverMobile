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
function layer(heights,base,onMixel){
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
 return {base,trees:[visit(0,0,0,CHUNK),visit(CHUNK,0,0,CHUNK)],records:pack(solid,count,onMixel)};
}

export function makeTile(i,k,stream){
 const heights=new Int16Array(AREA);
 let low=LIMIT,high=-LIMIT;
 for(let z=0;z<CHUNK;z++)for(let x=0;x<WIDTH;x++){
  const h=elevation(i*WIDTH+x,k*CHUNK+z);
  heights[x+WIDTH*z]=h;
  low=Math.min(low,h);high=Math.max(high,h);
 }
 // Include one solid support region under the lowest surface.
 const base=(Math.floor(low/CHUNK)-1)*CHUNK,layers=[];
 const tile={i,k,heights,base,high,layers};
 stream?.start(tile);
 for(let y=base;y<high;y+=CHUNK){
  const level=layer(heights,y,stream?(...r)=>stream.mixel(y,r):undefined);
  layers.push(level);stream?.layer(level);
 }
 return tile;
}
export function tileOccupied(tile,x,y,z){
 if(y< -LIMIT||y>=LIMIT)return false;
 if(y<tile.base)return true;
 if(y>=tile.high)return false;
 const level=tile.layers[Math.floor((y-tile.base)/CHUNK)];
 if(!level)return y<tile.heights[x+WIDTH*z];
 return occupied(level.trees[x<CHUNK?0:1],x%CHUNK,y-level.base,z);
}

// Wetness is sampled from the independent 3D fluid volume. Only deviations
// from seeded liquid are stored, using canonical XYZ Planck addresses.
export const WATER=Object.freeze({color:0x3396aa,roughness:.34,metalness:0});
export const waterAddress=(x,y,z)=>wrap(x,PERIOD)+PERIOD*(wrap(z,PERIOD)+PERIOD*(y+LIMIT));
const wet=amount=>amount>1e-7;
export class Water {
 constructor(floor,worker){
  this.floor=floor;this.changes=new Map();this.byTile=new Map();this.dirty=new Set();this.dirtyLayers=new Map();
  this.pending=0;this.busy=false;this.worker=worker;
  this.worker.onmessage=({data})=>{
   for(let i=0;i<data.length;i+=2){
    const key=data[i],amount=data[i+1],x=key%PERIOD;
    const yz=Math.floor(key/PERIOD),z=yz%PERIOD,y=Math.floor(yz/PERIOD)-LIMIT;
    const rest=this.baseline(x,y,z),before=this.changes.get(key)??rest;
    const id=tileId(Math.floor(x/WIDTH),Math.floor(z/CHUNK));
    if(amount===rest){
     this.changes.delete(key);this.byTile.get(id)?.delete(key);
    }else{
     this.changes.set(key,amount);
     if(!this.byTile.has(id))this.byTile.set(id,new Map());
     this.byTile.get(id).set(key,{x,y,z,amount});
    }
    if(wet(before)!==wet(amount))this.invalidate(x,y,z);
   }
   this.busy=false;this.pump();
  };
  this.worker.onerror=e=>{console.error('Water solver:',e.message);this.busy=false};
 }
 baseline(x,y,z,bed=this.floor(x,z)){
  return Number(y>=bed&&y<0);
 }
 amount(x,y,z,bed=this.floor(x,z)){
  if(y<bed||y>=LIMIT||y< -LIMIT)return 0;
  return this.changes.get(waterAddress(x,y,z))??this.baseline(x,y,z,bed);
 }
 occupied(x,y,z,bed=this.floor(x,z)){return wet(this.amount(x,y,z,bed))}
 advance(dt,body){
  this.pending+=dt;this.body=body;this.pump();
 }
 pump(){
  if(this.busy||this.pending<.025)return;
  // Send complete solver ticks and retain every remaining second. The
  // response pumps the next tick without waiting on a render frame.
  this.pending-=.025;
  this.busy=true;this.worker.postMessage({dt:.025,body:this.body});
 }
 invalidate(x,y,z){
  const id=tileId(Math.floor(x/WIDTH),Math.floor(z/CHUNK));
  this.dirty.add(id);
  let layers=this.dirtyLayers.get(id);
  if(!layers)this.dirtyLayers.set(id,layers=new Set());
  layers.add(Math.floor(y/CHUNK)*CHUNK);
 }
 // Use the same volume-first MIXEL packer as terrain, with a wetness mask
 // built for each bounded 3D region. No assumption about connected water.
 pack(tile){
  const x0=tile.i*WIDTH,z0=tile.k*CHUNK,bed=tile.heights;
  const deviations=this.byTile.get(tileId(tile.i,tile.k));
  let low=Math.min(0,...bed),high=0;
  if(deviations)for(const {y} of deviations.values()){low=Math.min(low,y);high=Math.max(high,y+1)}
  const records=[],layers=new Map();
  for(let base=Math.floor(low/CHUNK)*CHUNK;base<high;base+=CHUNK){
   const {mask,count}=waterLayerMask(tile,base,deviations?.values());
   if(!count)continue;
   layers.set(base,mask);
   const packed=pack(mask,count);
   for(let p=0;p<packed.length;p+=6)records.push({
    x:packed[p],y:base+packed[p+1],z:packed[p+2],
    w:packed[p+3],h:packed[p+4],l:packed[p+5]
   });
  }
  const occupied=(x,y,z)=>{
   if(x<0||z<0||x>=WIDTH||z>=CHUNK)return this.occupied(x0+x,y,z0+z);
   const base=Math.floor(y/CHUNK)*CHUNK;
   return !!layers.get(base)?.[offset(x,y-base,z)];
  };
  return {records,occupied};
 }
}

// Exact water occupancy for one existing vertical packing region. A worker
// takes a snapshot of the changed addresses; no simulation data is modified.
export function waterLayerMask(tile,base,deviations){
 const x0=tile.i*WIDTH,z0=tile.k*CHUNK,bed=tile.heights;
 const mask=new Uint8Array(AREA*CHUNK);
 let count=0;
 for(let i=0;i<AREA;i++){
  const start=Math.max(0,bed[i]-base),end=Math.min(CHUNK,-base);
  for(let y=start;y<end;y++){mask[y*AREA+i]=1;count++}
 }
 if(deviations)for(const {x,y,z,amount} of deviations){
  if(y<base||y>=base+CHUNK)continue;
  const p=offset(x-x0,y-base,z-z0),value=Number(wet(amount));
  count+=value-mask[p];mask[p]=value;
 }
 return {mask,count};
}
