import * as THREE from 'three';
import {FILL_LEVEL} from '../space/terrain.js';

// Draws solid terrain boxels as cubes. Every cube is one leaf in the nested
// octree: the solid chunk layer, plus the boxels that fill a boundary chunk.
const LEVEL_COLORS=[
 0x6fa24f, // 0.5 m heightmap boxel
 0x74a850, // 1 m
 0x7fb35a, // 2 m
 0x8ab961, // 4 m chunk
 0x95bd66, // 8 m
 0xaec574, // 16 m
 0xc4bd7a, // 32 m
 0xb9a273, // 64 m
 0xa98d74, // 128 m
 0x98847a, // 256 m
 0x8a8688
];
const IDENTITY_QUATERNION=new THREE.Quaternion();

export class BoxelView {
 constructor(scene){
  this.scene=scene;
  this.root=new THREE.Group();
  scene.add(this.root);
  this.geometry=new THREE.BoxGeometry(1,1,1);
  this.material=new THREE.MeshLambertMaterial({color:0xffffff});
  this.mesh=null;
  this.visible=true;
 }
 colorFor(level,x,y,z,target){
  const index=Math.max(0,Math.min(LEVEL_COLORS.length-1,level-FILL_LEVEL));
  target.setHex(LEVEL_COLORS[index]);
  // Small shade change per boxel so neighbours read as separate solid cubes.
  const hash=((x*73856093)^(y*19349663)^(z*83492791))>>>0;
  const factor=.9+(hash%17)/17*.18;
  target.multiplyScalar(factor);
  return target;
 }
 update(terrain){
  this.clear();
  const boxes=terrain?.boxels?terrain.boxels():[];
  if(!boxes.length)return;
  const mesh=new THREE.InstancedMesh(this.geometry,this.material,boxes.length);
  mesh.frustumCulled=false;
  const matrix=new THREE.Matrix4(),position=new THREE.Vector3(),scale=new THREE.Vector3(),color=new THREE.Color();
  for(let i=0;i<boxes.length;i++){
   const b=boxes[i];
   scale.set(b.max[0]-b.min[0],b.max[1]-b.min[1],b.max[2]-b.min[2]);
   position.set((b.min[0]+b.max[0])/2,(b.min[1]+b.max[1])/2,(b.min[2]+b.max[2])/2);
   matrix.compose(position,IDENTITY_QUATERNION,scale);
   mesh.setMatrixAt(i,matrix);
   mesh.setColorAt(i,this.colorFor(b.level,b.x,b.y,b.z,color));
  }
  mesh.instanceMatrix.needsUpdate=true;
  if(mesh.instanceColor)mesh.instanceColor.needsUpdate=true;
  this.mesh=mesh;
  mesh.visible=this.visible;
  this.root.add(mesh);
 }
 clear(){
  if(!this.mesh)return;
  this.root.remove(this.mesh);
  this.mesh.dispose();
  this.mesh=null;
 }
 setVisible(visible){
  this.visible=Boolean(visible);
  if(this.mesh)this.mesh.visible=this.visible;
 }
}
