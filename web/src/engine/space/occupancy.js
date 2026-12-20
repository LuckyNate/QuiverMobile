// Nested fractal octree of boxel occupancy for all 36 levels (0..35).
// Each boxel has 8 children. Level 0 is one planck; level 35 covers 2^35 plancks
// on an edge. A planck holds nothing. It is occupied when a boxel leaf in this
// tree covers it, and vacant otherwise. Occupied space is stored; vacant space is
// a missing child, so it costs nothing.

import {PLANCK_LEVEL,TOP_LEVEL} from './units.js';
import {alignBoxel,boxelExtent,boxelKey} from './boxel.js';

// 0 means vacant. Any other value names the occupying body.
export const VACANT=0;

function checkAddress(a,maxLevel){
 if(!a||typeof a!=='object')throw new TypeError('Boxel address must be an object');
 if(!Number.isInteger(a.level)||a.level<PLANCK_LEVEL||a.level>maxLevel)
  throw new RangeError('Boxel level out of range: '+a.level);
 if(!Number.isInteger(a.x)||!Number.isInteger(a.y)||!Number.isInteger(a.z))
  throw new TypeError('Boxel corner must be whole plancks');
}

function leaf(body){
 return {body,children:null};
}

// Turn a uniform leaf into 8 children of the same body.
function splitLeaf(node){
 const body=node.body;
 node.body=VACANT;
 node.children=new Array(8);
 for(let i=0;i<8;i++)node.children[i]=leaf(body);
}

// Merge 8 vacant children into nothing, or 8 same-body leaves into one parent leaf.
// Returns the replacement for this node, or null when it is vacant.
function collapse(node){
 if(!node)return null;
 if(node.body!==VACANT)return node; // uniform leaf
 const kids=node.children;
 if(!kids)return null;

 const first=kids[0];
 if(!first){
  for(let i=1;i<8;i++)if(kids[i])return node;
  return null; // all children vacant
 }
 if(first.body===VACANT||first.children)return node; // first child is a branch
 const body=first.body;
 for(let i=1;i<8;i++){
  const child=kids[i];
  if(!child||child.body!==body||child.children)return node;
 }
 node.body=body;
 node.children=null;
 return node;
}

export class Occupancy
{
 constructor({maxLevel=TOP_LEVEL}={}){
  if(!Number.isInteger(maxLevel)||maxLevel<PLANCK_LEVEL||maxLevel>TOP_LEVEL)
   throw new RangeError('Invalid maximum boxel level: '+maxLevel);
  this.maxLevel=maxLevel;
  // Sparse hash of top-level cubes. Nothing exists until matter is put in it.
  this.roots=new Map();
 }

 // Mark one boxel as held by a body.
 // - A coarser leaf that covers the boxel splits along one path.
 // - Finer entries inside the boxel are replaced.
 // - Then 8 same-body siblings merge back into their parent, as far as it fits.
 putBoxel(raw,body){
  checkAddress(raw,this.maxLevel);
  if(body===VACANT||body===null||body===undefined){this.vacateBoxel(raw);return;}

  const a=alignBoxel(raw.x,raw.y,raw.z,raw.level);
  const top=alignBoxel(a.x,a.y,a.z,this.maxLevel);
  const rootKey=boxelKey(top);
  let root=this.roots.get(rootKey);
  if(!root){root={body:VACANT,children:new Array(8)};}

  let localX=a.x-top.x,localY=a.y-top.y,localZ=a.z-top.z;
  let node=root;
  const chain=[node];
  const indices=[];

  for(let level=this.maxLevel;level>a.level;--level){
   if(node.body!==VACANT){
    if(node.body===body)return; // the same body already covers this boxel
    splitLeaf(node);
   }else if(!node.children){
    node.children=new Array(8);
   }

   const half=2**(level-1);
   let index=0;
   if(localX>=half){index|=1;localX-=half;}
   if(localY>=half){index|=2;localY-=half;}
   if(localZ>=half){index|=4;localZ-=half;}
   indices.push(index);

   let child=node.children[index];
   if(!child){child={body:VACANT,children:null};node.children[index]=child;}
   node=child;
   chain.push(node);
  }

  // This boxel becomes one leaf; finer entries inside it are gone.
  node.body=body;
  node.children=null;

  // Merge back up while 8 siblings are one body (or all vacant).
  let replacement=node;
  for(let k=chain.length-2;k>=0;--k){
   const parent=chain[k];
   parent.children[indices[k]]=replacement;
   replacement=collapse(parent);
  }
  if(replacement)this.roots.set(rootKey,replacement);
  else this.roots.delete(rootKey);
 }

 // Vacate one boxel: the whole cube becomes vacant.
 // A coarser leaf that covers it splits along one path first.
 vacateBoxel(raw){
  checkAddress(raw,this.maxLevel);
  const a=alignBoxel(raw.x,raw.y,raw.z,raw.level);
  const top=alignBoxel(a.x,a.y,a.z,this.maxLevel);
  const rootKey=boxelKey(top);
  const root=this.roots.get(rootKey);
  if(!root)return;

  let localX=a.x-top.x,localY=a.y-top.y,localZ=a.z-top.z;
  let node=root;
  const chain=[node];
  const indices=[];

  for(let level=this.maxLevel;level>a.level;--level){
   if(node.body!==VACANT)splitLeaf(node);
   if(!node.children)return;

   const half=2**(level-1);
   let index=0;
   if(localX>=half){index|=1;localX-=half;}
   if(localY>=half){index|=2;localY-=half;}
   if(localZ>=half){index|=4;localZ-=half;}
   indices.push(index);

   const child=node.children[index];
   if(!child)return; // already vacant
   node=child;
   chain.push(node);
  }

  // Drop this boxel entirely; the whole cube is vacant.
  let replacement=null;
  for(let k=chain.length-2;k>=0;--k){
   const parent=chain[k];
   parent.children[indices[k]]=replacement;
   replacement=collapse(parent);
  }
  if(replacement)this.roots.set(rootKey,replacement);
  else this.roots.delete(rootKey);
 }

 // Who is in this planck? VACANT means vacant.
 // Descends the nested octree from the top cube to the planck. A merged leaf
 // answers for every planck under it, so a read stops early.
 getPlanck(x,y,z){
  const top=alignBoxel(x,y,z,this.maxLevel);
  const root=this.roots.get(boxelKey(top));
  if(!root)return VACANT;

  let localX=x-top.x,localY=y-top.y,localZ=z-top.z;
  let node=root;
  for(let level=this.maxLevel;level>PLANCK_LEVEL;--level){
   if(node.body!==VACANT)return node.body;
   if(!node.children)return VACANT;

   const half=2**(level-1);
   let index=0;
   if(localX>=half){index|=1;localX-=half;}
   if(localY>=half){index|=2;localY-=half;}
   if(localZ>=half){index|=4;localZ-=half;}

   const child=node.children[index];
   if(!child)return VACANT;
   node=child;
  }
  return node.body;
 }

 isOccupied(x,y,z){
  return this.getPlanck(x,y,z)!==VACANT;
 }

 clear(){this.roots.clear();}

 boxelCount(){
  let count=0;
  const visit=node=>{
   if(!node)return;
   if(node.body!==VACANT){count++;return;}
   if(!node.children)return;
   for(const child of node.children)visit(child);
  };
  for(const root of this.roots.values())visit(root);
  return count;
 }

 // Entries for bounds, render hand-off and tests. Each boxel has its address and extent.
 boxels(){
  const out=[];
  const collect=(node,level,x,y,z)=>{
   if(!node)return;
   if(node.body!==VACANT){
    out.push({level,x,y,z,body:node.body,extent:boxelExtent({level,x,y,z})});
    return;
   }
   if(!node.children||level===PLANCK_LEVEL)return;
   const childLevel=level-1;
   const e=2**childLevel;
   for(let i=0;i<8;i++){
    const child=node.children[i];
    if(!child)continue;
    collect(child,childLevel,
     x+(i&1)*e,
     y+((i>>1)&1)*e,
     z+((i>>2)&1)*e);
   }
  };
  for(const [key,root] of this.roots){
   const [level,x,y,z]=key.split(':').map(Number);
   collect(root,level,x,y,z);
  }
  return out;
 }
}
