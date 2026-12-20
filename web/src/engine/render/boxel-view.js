import * as THREE from 'three';
import {PLANCKS_PER_SPAN} from '../space/units.js';

// Draws the exposed axis-aligned faces of the terrain boxel occupancy.
// Every face that touches vacant space is kept; coplanar faces of the terrain
// body are merged into larger planar rectangles. No separate surface is built:
// the geometry comes only from the occupied boxels.
const TERRAIN_COLOR=0x71934b;
const AXIS_U=[1,2,0], AXIS_V=[2,0,1];

function unionIntervals(rects,side){
 const intervals=[];
 for(const r of rects)if(r.side===side)intervals.push([r.v0,r.v1]);
 if(!intervals.length)return intervals;
 intervals.sort((a,b)=>a[0]-b[0]);
 const out=[intervals[0]];
 for(let i=1;i<intervals.length;i++){
  const last=out[out.length-1],next=intervals[i];
  if(next[0]<=last[1]){if(next[1]>last[1])last[1]=next[1];}
  else out.push(next);
 }
 return out;
}
function subtractIntervals(a,b){
 if(!a.length)return [];
 if(!b.length)return a.map(x=>[x[0],x[1]]);
 const out=[];
 let j=0;
 for(const [start,end] of a){
  let s=start;
  while(j<b.length&&b[j][1]<=s)j++;
  let k=j;
  while(k<b.length&&b[k][0]<end){
   if(b[k][0]>s)out.push([s,Math.min(b[k][0],end)]);
   if(b[k][1]>s)s=b[k][1];
   if(s>=end)break;
   k++;
  }
  if(s<end)out.push([s,end]);
 }
 return out;
}

export function buildTerrainGeometry(boxes){
 const geometry=new THREE.BufferGeometry();
 if(!boxes?.length)return geometry;
 const has=new Set();
 for(const b of boxes)has.add(b.level+':'+b.x+':'+b.y+':'+b.z);
 // Faces that touch a same-level solid boxel are internal and not exposed.
 const planes=new Map();
 const addFace=(axis,p,side,u0,u1,v0,v1)=>{
  const key=axis+':'+p;
  let plane=planes.get(key);
  if(!plane){plane={axis,p,rects:[]};planes.set(key,plane);}
  plane.rects.push({side,u0,u1,v0,v1});
 };
 for(const b of boxes){
  const e=2**b.level;
  const min=[b.x,b.y,b.z],max=[b.x+e,b.y+e,b.z+e];
  for(let axis=0;axis<3;axis++){
   const u=AXIS_U[axis],v=AXIS_V[axis];
   const nmin=min.slice(),nmax=max.slice();
   nmin[axis]-=e;nmax[axis]+=e;
   const lowInside=has.has(b.level+':'+nmin[0]+':'+nmin[1]+':'+nmin[2]);
   const highInside=has.has(b.level+':'+nmax[0]+':'+nmax[1]+':'+nmax[2]);
   // Low face at min[axis]: solid above the plane, normal -axis.
   if(!lowInside)addFace(axis,min[axis],-1,min[u],max[u],min[v],max[v]);
   // High face at max[axis]: solid below the plane, normal +axis.
   if(!highInside)addFace(axis,max[axis],1,min[u],max[u],min[v],max[v]);
  }
 }
 const positions=[],normals=[],indices=[];
 const plancks=PLANCKS_PER_SPAN;
 const emit=(axis,p,side,u0,u1,v0,v1)=>{
  const u=AXIS_U[axis],v=AXIS_V[axis];
  const corner=(uu,vv)=>{
   const out=[0,0,0];
   out[axis]=p/plancks;out[u]=uu/plancks;out[v]=vv/plancks;
   return out;
  };
  const quad=side>0
   ?[corner(u0,v0),corner(u1,v0),corner(u1,v1),corner(u0,v1)]
   :[corner(u0,v0),corner(u0,v1),corner(u1,v1),corner(u1,v0)];
  const base=positions.length/3;
  for(const q of quad)positions.push(q[0],q[1],q[2]);
  const n=[0,0,0];n[axis]=side;
  for(let i=0;i<4;i++)normals.push(n[0],n[1],n[2]);
  indices.push(base,base+1,base+2,base,base+2,base+3);
 };
 for(const plane of planes.values()){
  const rects=plane.rects;
  const starts=new Map(),ends=new Map();
  for(const r of rects){
   if(!starts.has(r.u0))starts.set(r.u0,[]);starts.get(r.u0).push(r);
   if(!ends.has(r.u1))ends.set(r.u1,[]);ends.get(r.u1).push(r);
  }
  const coords=[...new Set(rects.flatMap(r=>[r.u0,r.u1]))].sort((a,b)=>a-b);
  const lastBelow=new Map(),lastAbove=new Map(),exposedBelow=[],exposedAbove=[];
  // Sweep over slabs between consecutive u coordinates.
  const activeBelow=new Set(),activeAbove=new Set();
  for(let i=0;i<coords.length-1;i++){
   const u0=coords[i],u1=coords[i+1];
   for(const r of ends.get(u0)||[]){activeBelow.delete(r);activeAbove.delete(r);}
   for(const r of starts.get(u0)||[]){
    if(r.side>0)activeBelow.add(r);else activeAbove.add(r);
   }
   if(!activeBelow.size&&!activeAbove.size)continue;
   const bUnion=unionIntervals([...activeBelow],1),aUnion=unionIntervals([...activeAbove],-1);
   // Solid below and vacant above: exposed face with normal +axis.
   for(const [v0,v1] of subtractIntervals(bUnion,aUnion)){
    const key=v0+':'+v1,prev=lastBelow.get(key);
    if(prev&&prev.u1===u0)prev.u1=u1;
    else{const rect={u0,u1,v0,v1};lastBelow.set(key,rect);exposedBelow.push(rect);}
   }
   // Solid above and vacant below: exposed face with normal -axis.
   for(const [v0,v1] of subtractIntervals(aUnion,bUnion)){
    const key=v0+':'+v1,prev=lastAbove.get(key);
    if(prev&&prev.u1===u0)prev.u1=u1;
    else{const rect={u0,u1,v0,v1};lastAbove.set(key,rect);exposedAbove.push(rect);}
   }
  }
  for(const r of exposedBelow)emit(plane.axis,plane.p,1,r.u0,r.u1,r.v0,r.v1);
  for(const r of exposedAbove)emit(plane.axis,plane.p,-1,r.u0,r.u1,r.v0,r.v1);
 }
 geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
 geometry.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));
 geometry.setIndex(indices);
 geometry.computeBoundingSphere();
 return geometry;
}

export class BoxelView {
 constructor(scene){
  this.scene=scene;
  this.root=new THREE.Group();
  scene.add(this.root);
  this.material=new THREE.MeshLambertMaterial({color:TERRAIN_COLOR});
  this.mesh=null;
  this.visible=true;
 }
 update(terrain){
  this.clear();
  if(!terrain?.boxels)return;
  const boxes=terrain.boxels();
  if(!boxes.length)return;
  const geometry=buildTerrainGeometry(boxes);
  if(!geometry.getAttribute('position'))return;
  const mesh=new THREE.Mesh(geometry,this.material);
  mesh.frustumCulled=false;
  this.mesh=mesh;
  mesh.visible=this.visible;
  this.root.add(mesh);
 }
 clear(){
  if(!this.mesh)return;
  this.root.remove(this.mesh);
  this.mesh.geometry.dispose();
  this.mesh=null;
 }
 setVisible(visible){
  this.visible=Boolean(visible);
  if(this.mesh)this.mesh.visible=this.visible;
 }
}
