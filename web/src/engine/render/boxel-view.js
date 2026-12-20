import * as THREE from 'three';
import {PLANCKS_PER_SPAN} from '../space/units.js';

// Draws the exposed surface of the terrain plancks around the player.
// A planck is occupied when it lies under the terrain heightmap surface.
// Surface heights are whole plancks, so nothing is finer than a planck.
// The surface is a heightfield over a tangent frame at the player: cells are
// smallest next to the player (1/128 span = 8 plancks) and grow with distance,
// so no terraces from a coarse cube size show. All terrain plancks hold the one
// terrain body, so the whole surface shares one material.
const TERRAIN_COLOR=0x71934b;
const EXTENT=16; // spans drawn around the player
const FINEST=128; // grid cells per span at the finest level (1/128 span = 8 pl)
const COARSEST=.5; // spans; largest drawn cell
const GROWTH=24; // a cell is at most 1/GROWTH of its distance from the player

export function buildTerrainGeometry({height,radius,center,extent=EXTENT}={}){
 const geometry=new THREE.BufferGeometry();
 if(!height||!radius||!center)return geometry;
 const cx=center.x??center[0],cy=center.y??center[1],cz=center.z??center[2];
 const length=Math.hypot(cx,cy,cz);
 if(length<1e-9)return geometry;
 const up={x:cx/length,y:cy/length,z:cz/length};
 const ref=Math.abs(up.z)<.9?{x:0,y:0,z:1}:{x:0,y:1,z:0};
 const cross=(a,b)=>({x:a.y*b.z-a.z*b.y,y:a.z*b.x-a.x*b.z,z:a.x*b.y-a.y*b.x});
 const axisA=cross(up,ref),al=Math.hypot(axisA.x,axisA.y,axisA.z);
 const east={x:axisA.x/al,y:axisA.y/al,z:axisA.z/al},north=cross(up,east);
 const g=1/FINEST,N=Math.round(extent*FINEST);
 const side=2*N+1;
 const vertexOf=new Map();
 const positions=[];
 const plancks=PLANCKS_PER_SPAN;
 const vertexAt=(ix,iy)=>{
  const key=ix*side+iy;
  if(vertexOf.has(key))return vertexOf.get(key);
  const u=(ix-N)*g,v=(iy-N)*g;
  let dx=up.x*radius+east.x*u+north.x*v;
  let dy=up.y*radius+east.y*u+north.y*v;
  let dz=up.z*radius+east.z*u+north.z*v;
  const d=Math.hypot(dx,dy,dz);
  dx/=d;dy/=d;dz/=d;
  // The surface sits on a planck boundary: no detail finer than one planck.
  const top=Math.floor(height.radius({x:dx,y:dy,z:dz},radius)*plancks)/plancks;
  const index=positions.length/3;
  positions.push(dx*top,dy*top,dz*top);
  vertexOf.set(key,index);
  return index;
 };
 const indices=[];
 const target=distance=>Math.min(COARSEST,Math.max(g,distance/GROWTH));
 const emit=(ix,iy,size)=>{
  const u=(ix+size/2-N)*g,v=(iy+size/2-N)*g;
  const distance=Math.hypot(u,v);
  if(size>1&&size*g>target(distance)){
   const half=size/2;
   emit(ix,iy,half);emit(ix+half,iy,half);emit(ix,iy+half,half);emit(ix+half,iy+half,half);
   return;
  }
  const a=vertexAt(ix,iy),b=vertexAt(ix+size,iy),c=vertexAt(ix+size,iy+size),d=vertexAt(ix,iy+size);
  indices.push(a,b,c,a,c,d);
 };
 const root=Math.round(COARSEST*FINEST);
 for(let iy=0;iy<2*N;iy+=root)for(let ix=0;ix<2*N;ix+=root)emit(ix,iy,root);
 geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
 geometry.setIndex(indices);
 geometry.computeVertexNormals();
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
  if(!terrain?.height||!terrain?.center)return;
  const geometry=buildTerrainGeometry({height:terrain.height,radius:terrain.radius,center:terrain.center});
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
