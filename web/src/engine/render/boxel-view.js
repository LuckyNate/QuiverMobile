import * as THREE from 'three';
import {FILL_LEVEL} from '../space/terrain.js';
import {PLANCKS_PER_SPAN} from '../space/units.js';

// Draws the terrain boxel occupancy the way the engine describes: every drawn
// face is the exposed face of a boxel (the face touches vacant space), and
// coplanar faces of the same material merge into one planar quad. All terrain
// boxels belong to the one terrain body, so they share its material.
const TERRAIN_COLOR=0x71934b;
const AXIS_U=[1,2,0], AXIS_V=[2,0,1];

export function buildTerrainGeometry(boxes){
 if(!boxes.length)return new THREE.BufferGeometry();
 let cellLevel=FILL_LEVEL;
 for(const b of boxes)if(b.level<cellLevel)cellLevel=b.level;
 const cell=2**cellLevel/PLANCKS_PER_SPAN;
 let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
 for(const b of boxes){
  if(b.min[0]<x0)x0=b.min[0];if(b.min[1]<y0)y0=b.min[1];if(b.min[2]<z0)z0=b.min[2];
  if(b.max[0]>x1)x1=b.max[0];if(b.max[1]>y1)y1=b.max[1];if(b.max[2]>z1)z1=b.max[2];
 }
 const ix0=Math.round(x0/cell),iy0=Math.round(y0/cell),iz0=Math.round(z0/cell);
 const nx=Math.round(x1/cell)-ix0,ny=Math.round(y1/cell)-iy0,nz=Math.round(z1/cell)-iz0;
 const solid=new Uint8Array(nx*ny*nz);
 for(const b of boxes){
  const bx0=Math.round(b.min[0]/cell)-ix0,by0=Math.round(b.min[1]/cell)-iy0,bz0=Math.round(b.min[2]/cell)-iz0;
  const bx1=Math.round(b.max[0]/cell)-ix0,by1=Math.round(b.max[1]/cell)-iy0,bz1=Math.round(b.max[2]/cell)-iz0;
  for(let z=bz0;z<bz1;z++)for(let y=by0;y<by1;y++){
   const row=(z*ny+y)*nx;
   for(let x=bx0;x<bx1;x++)solid[row+x]=1;
  }
 }
 const dims=[nx,ny,nz];
 const origin=[ix0*cell,iy0*cell,iz0*cell];
 const positions=[],normals=[],indices=[];
 for(let axis=0;axis<3;axis++){
  const u=AXIS_U[axis],v=AXIS_V[axis];
  const du=dims[u],dv=dims[v],da=dims[axis];
  const mask=new Uint8Array(du*dv);
  const c=[0,0,0];
  for(let s=0;s<da;s++){
   mask.fill(0);
   const n=s+1;
   for(let jv=0;jv<dv;jv++)for(let ju=0;ju<du;ju++){
    c[axis]=s;c[u]=ju;c[v]=jv;
    if(!solid[(c[2]*ny+c[1])*nx+c[0]])continue;
    let exposed=true;
    if(n<da){c[axis]=n;exposed=!solid[(c[2]*ny+c[1])*nx+c[0]];}
    if(exposed)mask[jv*du+ju]=1;
   }
   for(let jv=0;jv<dv;jv++)for(let ju=0;ju<du;ju++){
    if(!mask[jv*du+ju])continue;
    let w=1;
    while(ju+w<du&&mask[jv*du+ju+w])w++;
    let h=1;
    extend: while(jv+h<dv){
     for(let k=0;k<w;k++)if(!mask[(jv+h)*du+ju+k])break extend;
     h++;
    }
    for(let hh=0;hh<h;hh++)for(let k=0;k<w;k++)mask[(jv+hh)*du+ju+k]=0;
    emitQuad(positions,normals,indices,axis,u,v,s+1,ju,ju+w,jv,jv+h,cell,origin,1);
   }
  }
  // Low-side faces (normal -axis): expose solid cells whose -axis neighbour is vacant.
  for(let s=0;s<da;s++){
   mask.fill(0);
   const n=s-1;
   for(let jv=0;jv<dv;jv++)for(let ju=0;ju<du;ju++){
    c[axis]=s;c[u]=ju;c[v]=jv;
    if(!solid[(c[2]*ny+c[1])*nx+c[0]])continue;
    let exposed=true;
    if(n>=0){c[axis]=n;exposed=!solid[(c[2]*ny+c[1])*nx+c[0]];}
    if(exposed)mask[jv*du+ju]=1;
   }
   for(let jv=0;jv<dv;jv++)for(let ju=0;ju<du;ju++){
    if(!mask[jv*du+ju])continue;
    let w=1;
    while(ju+w<du&&mask[jv*du+ju+w])w++;
    let h=1;
    extend: while(jv+h<dv){
     for(let k=0;k<w;k++)if(!mask[(jv+h)*du+ju+k])break extend;
     h++;
    }
    for(let hh=0;hh<h;hh++)for(let k=0;k<w;k++)mask[(jv+hh)*du+ju+k]=0;
    emitQuad(positions,normals,indices,axis,u,v,s,ju,ju+w,jv,jv+h,cell,origin,-1);
   }
  }
 }
 const g=new THREE.BufferGeometry();
 g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
 g.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));
 g.setIndex(indices);
 g.computeBoundingSphere();
 return g;
}

function emitQuad(positions,normals,indices,axis,u,v,plane,ju0,ju1,jv0,jv1,cell,origin,sign){
 const p=[0,0,0],a=origin.slice();
 a[axis]=origin[axis]+plane*cell;
 const corner=(uu,vv)=>{
  const out=[0,0,0];
  out[axis]=a[axis];
  out[u]=origin[u]+uu*cell;
  out[v]=origin[v]+vv*cell;
  return out;
 };
 const verts=sign>0
  ?[corner(ju0,jv0),corner(ju1,jv0),corner(ju1,jv1),corner(ju0,jv1)]
  :[corner(ju0,jv0),corner(ju0,jv1),corner(ju1,jv1),corner(ju1,jv0)];
 const base=positions.length/3;
 for(const q of verts)positions.push(q[0],q[1],q[2]);
 p[axis]=sign;
 for(let i=0;i<4;i++)normals.push(p[0],p[1],p[2]);
 indices.push(base,base+1,base+2,base,base+2,base+3);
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
  const boxes=terrain?.boxels?terrain.boxels():[];
  if(!boxes.length)return;
  const geometry=buildTerrainGeometry(boxes);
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
