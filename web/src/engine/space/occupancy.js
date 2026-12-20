// Sparse hash of boxel occupancy for the first ten boxel levels (0..10).
// A planck holds nothing. It is occupied when a boxel entry in this hash
// covers it, and vacant otherwise. Occupied space is stored; vacant space is
// only an answer from the hash.

import {PLANCK_LEVEL,SPAN_LEVEL} from './units.js';
import {alignBoxel,boxelChild,boxelEdge,boxelExtent,boxelInside,boxelKey,boxelParent} from './boxel.js';

// 0 means vacant. Any other value names the occupying body.
export const VACANT=0;

function checkAddress(a,maxLevel){
 if(!a||typeof a!=='object')throw new TypeError('Boxel address must be an object');
 if(!Number.isInteger(a.level)||a.level<PLANCK_LEVEL||a.level>maxLevel)
  throw new RangeError('Boxel level out of range: '+a.level);
 if(!Number.isInteger(a.x)||!Number.isInteger(a.y)||!Number.isInteger(a.z))
  throw new TypeError('Boxel corner must be whole plancks');
}

function keyAddress(key){
 const [level,x,y,z]=key.split(':').map(Number);
 return {level,x,y,z};
}

export class Occupancy
{
 constructor({maxLevel=SPAN_LEVEL}={}){
  if(!Number.isInteger(maxLevel)||maxLevel<PLANCK_LEVEL)
   throw new RangeError('Invalid maximum boxel level: '+maxLevel);
  this.maxLevel=maxLevel;
  this.entries=new Map();
 }

 // Mark one boxel as held by a body.
 // - A coarser entry that covers the boxel is split down to its level first.
 // - Finer entries inside the boxel are replaced.
 // - Then boxels merge as far as they fit: 8 children of one body become one parent.
 putBoxel(raw,body){
  checkAddress(raw,this.maxLevel);
  if(body===VACANT||body===null||body===undefined){this.vacateBoxel(raw);return;}

  const a=alignBoxel(raw.x,raw.y,raw.z,raw.level);

  // Split any coarser entry that covers this boxel, down to its level.
  for(let level=this.maxLevel;level>a.level;--level){
   const above=alignBoxel(a.x,a.y,a.z,level);
   const k=boxelKey(above);
   const covered=this.entries.get(k);
   if(covered===undefined)continue;
   if(covered===body)return; // the same body already covers this boxel
   this.entries.delete(k);
   for(let i=0;i<8;i++){
    const child=boxelChild(above,i);
    this.entries.set(boxelKey(child),covered);
   }
  }

  // Finer entries inside this boxel are replaced by this one.
  this._removeInside(a);
  this.entries.set(boxelKey(a),body);
  this._mergeFrom(a);
 }

 // Vacate one boxel: the whole cube becomes vacant.
 // A coarser entry that covers it is split down to its level first.
 vacateBoxel(raw){
  checkAddress(raw,this.maxLevel);
  const a=alignBoxel(raw.x,raw.y,raw.z,raw.level);

  for(let level=this.maxLevel;level>a.level;--level){
   const above=alignBoxel(a.x,a.y,a.z,level);
   const k=boxelKey(above);
   const covered=this.entries.get(k);
   if(covered===undefined)continue;
   this.entries.delete(k);
   for(let i=0;i<8;i++){
    const child=boxelChild(above,i);
    this.entries.set(boxelKey(child),covered);
   }
  }

  this._removeInside(a);
  this.entries.delete(boxelKey(a));
 }

 // Who is in this planck? VACANT means vacant.
 // Checks the planck first, then each level up, so a merged boxel answers for its plancks.
 getPlanck(x,y,z){
  for(let level=PLANCK_LEVEL;level<=this.maxLevel;++level){
   const e=boxelEdge(level);
   const a={level,x:Math.floor(x/e)*e,y:Math.floor(y/e)*e,z:Math.floor(z/e)*e};
   const body=this.entries.get(boxelKey(a));
   if(body!==undefined)return body;
  }
  return VACANT;
 }

 isOccupied(x,y,z){
  return this.getPlanck(x,y,z)!==VACANT;
 }

 clear(){this.entries.clear();}
 boxelCount(){return this.entries.size;}

 // Entries for bounds, render hand-off and tests. Each boxel has its address and extent.
 boxels(){
  const out=[];
  for(const [key,body] of this.entries){
   const a=keyAddress(key);
   out.push({level:a.level,x:a.x,y:a.y,z:a.z,body,extent:boxelExtent(a)});
  }
  return out;
 }

 _removeInside(a){
  if(a.level===PLANCK_LEVEL)return; // a planck holds nothing finer
  for(const key of [...this.entries.keys()]){
   const entry=keyAddress(key);
   if(entry.level<a.level&&boxelInside(entry,a))this.entries.delete(key);
  }
 }

 _mergeFrom(a){
  let current=a;
  while(current.level<this.maxLevel){
   const body=this.entries.get(boxelKey(current));
   if(body===undefined)break;

   const parent=boxelParent(current);
   let allSame=true;
   for(let i=0;i<8;i++){
    const child=boxelChild(parent,i);
    if(this.entries.get(boxelKey(child))!==body){allSame=false;break;}
   }
   if(!allSame)break;

   for(let i=0;i<8;i++)this.entries.delete(boxelKey(boxelChild(parent,i)));
   this.entries.set(boxelKey(parent),body);
   current=parent;
  }
 }
}
