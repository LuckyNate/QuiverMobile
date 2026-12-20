import * as THREE from 'three';
import {PLANCKS_PER_SPAN} from '../space/units.js';

// Draws each solid terrain boxel as its own axis-aligned solid box.
// Boxels come only from the terrain occupancy; vacant plancks have no box.
const TERRAIN_COLOR=0x71934b;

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
  const geometry=new THREE.BoxGeometry(1,1,1);
  const mesh=new THREE.InstancedMesh(geometry,this.material,boxes.length);
  const matrix=new THREE.Matrix4();
  for(let i=0;i<boxes.length;i++){
   const b=boxes[i];
   const edge=2**b.level/PLANCKS_PER_SPAN;
   const x=(b.min[0]+b.max[0])/2;
   const y=(b.min[1]+b.max[1])/2;
   const z=(b.min[2]+b.max[2])/2;
   matrix.makeScale(edge,edge,edge);
   matrix.setPosition(x,y,z);
   mesh.setMatrixAt(i,matrix);
  }
  mesh.instanceMatrix.needsUpdate=true;
  mesh.frustumCulled=false;
  this.mesh=mesh;
  mesh.visible=this.visible;
  this.root.add(mesh);
 }
 clear(){
  if(!this.mesh)return;
  this.root.remove(this.mesh);
  this.mesh.geometry.dispose();
  this.mesh.dispose();
  this.mesh=null;
 }
 setVisible(visible){
  this.visible=Boolean(visible);
  if(this.mesh)this.mesh.visible=this.visible;
 }
}
