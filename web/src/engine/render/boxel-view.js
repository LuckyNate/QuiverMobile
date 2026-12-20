import * as THREE from 'three';
import {PER_METER} from '../space/mixel.js';

// Keep a batch per streamed region. A neighbor arriving never rebuilds an
// existing instance buffer. Up is radial even when the visible face is ±X.
export class MixelView {
 constructor(scene){
  this.root=new THREE.Group();
  scene.add(this.root);
  this.geometry=new THREE.BoxGeometry(1,1,1);
  this.materials=new Map();
  this.batches=new Map();
 }
 materialFor(earth){
  if(this.materials.has(earth))return this.materials.get(earth);
  const material=new THREE.MeshStandardMaterial(earth);
  material.onBeforeCompile=shader=>{
   shader.vertexShader='varying float facing;\n'+shader.vertexShader.replace('#include <begin_vertex>',`
    #include <begin_vertex>
    facing=dot(normal,normalize(instanceMatrix[3].xyz));`);
   shader.fragmentShader='varying float facing;\n'+shader.fragmentShader.replace('#include <color_fragment>',`
    #include <color_fragment>
    diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.16,.32,.078),smoothstep(.22,.68,facing));`);
  };
  this.materials.set(earth,material);
  return material;
 }
 update(terrain){
  for(const [key,mesh] of this.batches)if(!terrain.regions.has(key)){
   this.root.remove(mesh);
   mesh.dispose();
   this.batches.delete(key);
  }
  const matrix=new THREE.Matrix4();
  for(const [key,{mixels}] of terrain.regions){
   if(this.batches.has(key)||!mixels.length)continue;
   const mesh=new THREE.InstancedMesh(this.geometry,this.materialFor(mixels[0].material),mixels.length);
   mixels.forEach(({x,y,z,w,h,l},i)=>{
    matrix.makeScale(w/PER_METER,h/PER_METER,l/PER_METER);
    matrix.setPosition((x+w/2)/PER_METER,(y+h/2)/PER_METER,(z+l/2)/PER_METER);
    mesh.setMatrixAt(i,matrix);
   });
   mesh.instanceMatrix.needsUpdate=true;
   this.batches.set(key,mesh);
   this.root.add(mesh);
  }
 }
 setVisible(visible){this.root.visible=Boolean(visible)}
}
