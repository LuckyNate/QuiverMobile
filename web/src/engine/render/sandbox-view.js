// Display for the shipped sandbox. SandboxView owns the WebGL2 renderer,
// camera, sky, lights and fog. Terrain is drawn as instanced boxes built from
// the legacy Mixel records: one batch per streamed tile plus a ring of coarse
// far patches, with no inner faces. Water is drawn from the full-Planck wet
// records as one outside volume with a clean surface. Visibility skipping is
// camera-only: world records stay untouched, this module never edits
// occupancy, and it extracts no surface mesh from the world.
import * as T from 'three';
import {PER_METER,WIDTH,CHUNK} from '../space/mixel.js';
import {SIDE,SIZE,TILE_X,TILE_Z,elevation,tileId,nearest,wrap} from '../space/sandbox.js';

const HAZE=160, RANGE=256, PATCH=64, STEP=2;

const palette=`
vec3 ground(float h){
 vec3 sand=vec3(.75,.56,.31),grass=vec3(.085,.26,.115);
 vec3 c=mix(sand,grass,smoothstep(.28,1.2,h));
 c=mix(c,vec3(.25,.395,.11),smoothstep(3.,11.,h));
 return mix(c,vec3(.33,.34,.30),smoothstep(12.,17.,h));
}
`;
export class SandboxView {
 constructor(canvas){
  this.renderer=new T.WebGLRenderer({canvas,antialias:true,stencil:true,powerPreference:'high-performance'});
  this.renderer.setPixelRatio(Math.min(devicePixelRatio,1.6));
  this.camera=new T.PerspectiveCamera(68,1,.035,660);
  this.scene=new T.Scene();
  this.scene.background=new T.Color(0xc4e2ed);
  this.scene.fog=new T.Fog(0xc4e2ed,HAZE,RANGE);
  this.scene.add(new T.HemisphereLight(0xfff8ec,0xaba3a4,1.7));
  const sun=new T.DirectionalLight(0xffefd3,2.05);
  sun.position.set(-7,11,3);this.scene.add(sun);
  const sky=new T.Mesh(new T.SphereGeometry(370,32,20),new T.ShaderMaterial({
   side:T.BackSide,depthWrite:false,
   vertexShader:`varying vec3 v; void main(){v=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
   fragmentShader:`varying vec3 v;void main(){
    vec3 d=normalize(v);
    vec3 c=mix(vec3(.552,.761,.847),vec3(.09,.36,.71),smoothstep(0.,.76,d.y));
    float a=max(0.,dot(d,normalize(vec3(-.75,.36,-.55))));
    gl_FragColor=vec4(c+vec3(1.,.87,.6)*(.27*pow(a,40.)+smoothstep(.99945,.99955,a)),1.);
    #include <colorspace_fragment>
   }`
  }));
  sky.renderOrder=-1;this.sky=sky;this.scene.add(sky);
  this.waterTime={value:0};
  // Water is drawn as the outside of the full-Planck volume: one clean body,
  // no inner faces and no repeating wave texture.
  this.waterMaterial=new T.ShaderMaterial({
   side:T.DoubleSide,
   uniforms:{
    time:this.waterTime,
    sun:{value:new T.Vector3(-7,11,3).normalize()},
    deep:{value:new T.Color(0x0a4a63)},
    shallow:{value:new T.Color(0x2a9cbc)},
    sky:{value:new T.Color(0xa8d8ec)},
    fogColor:{value:this.scene.fog.color},
    haze:{value:HAZE},
    range:{value:RANGE}
   },
   vertexShader:`varying vec3 vWorld;varying vec3 vNormal;
    void main(){
     vec4 w=modelMatrix*vec4(position,1.);
     vWorld=w.xyz;
     vNormal=normalize(mat3(modelMatrix)*normal);
     gl_Position=projectionMatrix*viewMatrix*w;
    }`,
   fragmentShader:`uniform float time,haze,range;
    uniform vec3 sun,deep,shallow,sky,fogColor;
    varying vec3 vWorld;varying vec3 vNormal;
    float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
    float noise(vec2 p){
     vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
     return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);
    }
    void main(){
     vec3 n=normalize(vNormal);
     vec3 v=normalize(cameraPosition-vWorld);
     // Slow swells cross the world in their own directions and bend with
     // noise, so the light moves without ever forming a tile pattern.
     if(n.y>.5){
      vec2 p=vWorld.xz;
      vec2 d1=normalize(vec2(.86,.51)),d2=normalize(vec2(-.42,.91)),d3=normalize(vec2(.71,-.70));
      float bend=.55+.9*noise(p*.19+vec2(time*.045,-time*.03));
      vec2 slope=d1*cos(dot(p,d1)*1.35+time*.95)*.085
                +d2*cos(dot(p,d2)*2.3-time*1.35)*.06
                +d3*cos(dot(p,d3)*4.4+time*2.1)*.035;
      n=normalize(vec3(-slope.x*bend,1.,-slope.y*bend));
     }
     float diff=max(dot(n,sun),0.);
     float fres=pow(1.-max(dot(n,v),0.),3.);
     vec3 h=normalize(sun+v);
     float glint=pow(max(dot(n,h),0.),160.)*2.4;
     vec3 col=mix(deep,shallow,.2+.32*diff);
     col=mix(col,sky,fres*.5);
     col+=vec3(1.,.93,.8)*glint;
     float dist=length(vWorld-cameraPosition);
     col=mix(col,fogColor,smoothstep(haze,range,dist));
     gl_FragColor=vec4(col,1.);
     #include <colorspace_fragment>
    }`
  });
  this.grid={value:0};
  this.mode={value:0};
  this.unit=new T.BoxGeometry();
  // Mark only samples actually covered by surviving MIXEL fragments.
  this.material=new T.MeshLambertMaterial({
   fog:false,stencilWrite:true,stencilRef:1,stencilZPass:T.ReplaceStencilOp
  });
  this.material.onBeforeCompile=p=>{
   p.uniforms.showGrid=this.grid;p.uniforms.showVolume=this.mode;
   p.vertexShader='varying vec3 wp; varying float face; varying float volume;\n'+p.vertexShader.replace('#include <begin_vertex>',`
    #include <begin_vertex>
    wp=(modelMatrix*instanceMatrix*vec4(position,1.)).xyz;
    face=normal.y;
    volume=instanceMatrix[0].x*instanceMatrix[1].y*instanceMatrix[2].z*1000.;
   `);
   p.fragmentShader=palette+'varying vec3 wp;varying float face;varying float volume;uniform float showGrid;uniform float showVolume;\n'+p.fragmentShader.replace('#include <color_fragment>',`
    #include <color_fragment>
    // Stable screen-space interleaved gradient noise across one chunk.
    float fade=smoothstep(12.,16.,length(wp.xz-cameraPosition.xz));
    float threshold=fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))));
    if(threshold<fade)discard;
    vec3 soil=mix(vec3(.18,.105,.069),vec3(.46,.31,.18),smoothstep(-4.,12.,wp.y));
    vec2 tile=floor(mod(wp.xz,${SIZE}.)*2.);
    float tint=.92+.16*fract(52.982*fract(dot(tile,vec2(.06711,.00584))));
    diffuseColor.rgb=face>.5?ground(wp.y)*tint:mix(soil,ground(wp.y),.24);
    if(showVolume>.5)diffuseColor.rgb=mix(vec3(.048,.37,.59),vec3(.97,.42,.09),log2(volume+1.)/17.);
    if(showGrid>.5&&face>.5){
      vec2 d=abs(fract(wp.xz/4.+.5)-.5)*4.;
      float g=1.-smoothstep(.012,.036,min(d.x,d.y));
      vec2 seam=abs(fract(wp.xz/${SIZE}.+.5)-.5)*${SIZE}.;
      diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.80,1.,.94),g*.84);
      if(min(seam.x,seam.y)<.075)diffuseColor.rgb=vec3(1.,.4,.02);
    }`);
  };
  this.batches=new Map();
  this.buildDistanceField();
 }
 buildDistanceField(){
  this.patches=new Map();
  this.farMaterial=new T.ShaderMaterial({
   // The stencil reserves samples already covered by detailed terrain.
   stencilWrite:true,stencilFunc:T.EqualStencilFunc,stencilRef:0,
   uniforms:{haze:{value:this.scene.fog.color}},
   vertexShader:`varying vec3 w;
    void main(){
     w=(modelMatrix*vec4(position,1.)).xyz;
     gl_Position=projectionMatrix*viewMatrix*vec4(w,1.);
    }`,
   fragmentShader:palette+`uniform vec3 haze;varying vec3 w;
    void main(){
     vec3 normal=normalize(cross(dFdx(w),dFdy(w)));
     float radius=length(w.xz-cameraPosition.xz);
     if(radius>=${RANGE}.)discard;
     float light=.55+.59*max(0.,dot(normal,normalize(vec3(-7.,11.,3.))));
     float fog=smoothstep(${HAZE}.,${RANGE}.,radius);
     gl_FragColor=vec4(mix(ground(w.y)*light,haze,fog),1.);
     #include <colorspace_fragment>
    }`
  });
 }
 makePatch(x,z){
  const geo=new T.PlaneGeometry(PATCH,PATCH,PATCH/STEP,PATCH/STEP);
  geo.rotateX(-Math.PI/2);
  const points=geo.attributes.position;
  for(let i=0;i<points.count;i++){
   const px=(x+points.getX(i))*PER_METER,pz=(z+points.getZ(i))*PER_METER;
   points.setY(i,elevation(px,pz)/PER_METER);
  }
  const mesh=new T.Mesh(geo,this.farMaterial);
  mesh.renderOrder=1;
  this.scene.add(mesh);
  return mesh;
 }
 // A wet Planck is a full cube of water. Build only the faces of the
 // full-Planck volume that touch air; faces between full Plancks or against
 // solid terrain are never created.
 buildWaterGeometry(tile){
  const W=WIDTH,C=CHUNK,water=this.water,heights=tile.heights,devs=water.byTile.get(tileId(tile.i,tile.k));
  let yLo=0,yHi=0;
  for(let p=0;p<W*C;p++)if(heights[p]<yLo)yLo=heights[p];
  if(devs)for(const d of devs.values()){if(d.y<yLo)yLo=d.y;if(d.y+1>yHi)yHi=d.y+1;}
  const H=yHi-yLo;
  if(H<=0)return null;
  const stride=W*C,wet=new Uint8Array(stride*H);
  for(let lz=0;lz<C;lz++)for(let lx=0;lx<W;lx++){
   const bed=heights[lx+W*lz],start=Math.max(bed,yLo),end=Math.min(0,yHi),i0=lx+W*lz;
   for(let y=start;y<end;y++)wet[i0+stride*(y-yLo)]=1;
  }
  if(devs)for(const d of devs.values()){
   const lx=d.x-tile.i*W,lz=d.z-tile.k*C,y=d.y;
   if(lx<0||lx>=W||lz<0||lz>=C||y<yLo||y>=yHi)continue;
   wet[lx+W*lz+stride*(y-yLo)]=d.amount>1e-7?1:0;
  }
  const gx0=tile.i*W,gz0=tile.k*C;
  const filled=(lx,y,lz)=>{
   if(y<yLo||y>=yHi)return false;
   if(lx>=0&&lx<W&&lz>=0&&lz<C)return wet[lx+W*lz+stride*(y-yLo)]===1;
   return water.occupied(gx0+lx,y,gz0+lz);
  };
  const solid=(lx,y,lz)=>lx>=0&&lx<W&&lz>=0&&lz<C?y<heights[lx+W*lz]:y<water.floor(gx0+lx,gz0+lz);
  const pos=[],nor=[],tri=[],S=1/PER_METER;
  const quad=(a,b,c,d,nx,ny,nz)=>{
   const base=pos.length/3;
   pos.push(a[0],a[1],a[2],b[0],b[1],b[2],c[0],c[1],c[2],d[0],d[1],d[2]);
   for(let i=0;i<4;i++)nor.push(nx,ny,nz);
   tri.push(base,base+1,base+2,base,base+2,base+3);
  };
  const addFace=(lx,y,lz,nx,ny,nz,points)=>quad(...points.map(p=>[(lx+p[0])*S,(y+p[1])*S,(lz+p[2])*S]),nx,ny,nz);
  // Side and bottom faces of a unit Planck, wound outward.
  const faces=[[1,0,0,[[1,0,1],[1,0,0],[1,1,0],[1,1,1]]],
   [-1,0,0,[[0,0,0],[0,0,1],[0,1,1],[0,1,0]]],
   [0,0,1,[[0,0,1],[1,0,1],[1,1,1],[0,1,1]]],
   [0,0,-1,[[1,0,0],[0,0,0],[0,1,0],[1,1,0]]],
   [0,-1,0,[[0,0,0],[1,0,0],[1,0,1],[0,0,1]]]];
  for(let ky=0;ky<H;ky++){
   const y=yLo+ky,base=ky*stride;
   // Merge flat top runs along X so calm water costs only a few quads.
   for(let lz=0;lz<C;lz++){
    let lx=0;
    while(lx<W){
     if(!wet[lx+W*lz+base]||filled(lx,y+1,lz)){lx++;continue}
     const start=lx;
     while(lx<W&&wet[lx+W*lz+base]&&!filled(lx,y+1,lz))lx++;
     const run=lx-start;
     addFace(start,y,lz,0,1,0,[[0,1,1],[run,1,1],[run,1,0],[0,1,0]]);
    }
   }
   for(let lz=0;lz<C;lz++)for(let lx=0;lx<W;lx++){
    if(!wet[lx+W*lz+base])continue;
    for(const [dx,dy,dz,points] of faces){
     const nx=lx+dx,ny=y+dy,nz=lz+dz;
     if(filled(nx,ny,nz)||solid(nx,ny,nz))continue;
     addFace(lx,y,lz,dx,dy,dz,points);
    }
   }
  }
  if(!tri.length)return null;
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  geometry.setAttribute('normal',new T.Float32BufferAttribute(nor,3));
  geometry.setIndex(tri);
  geometry.computeBoundingSphere();
  return geometry;
 }
 updateWater(batch){
  const {tile,mesh}=batch;
  if(batch.surface){mesh.remove(batch.surface);batch.surface.geometry.dispose();batch.surface=null}
  const geometry=this.buildWaterGeometry(tile);
  if(!geometry)return;
  const surface=new T.Mesh(geometry,this.waterMaterial);
  surface.renderOrder=2;batch.surface=surface;mesh.add(surface);
 }
 // Far LOD draws flat sea-level top faces over coarse wet samples. Loaded
 // tiles are left to exact water geometry; no side or inner faces are made.
 patchWater(mesh){
  const old=mesh.userData.water;
  if(old){mesh.remove(old);old.geometry.dispose();mesh.userData.water=null}
  const side=PATCH/STEP,wet=new Uint8Array(side*side);
  const x0=mesh.position.x-PATCH/2,z0=mesh.position.z-PATCH/2;
  for(let z=0;z<side;z++)for(let x=0;x<side;x++){
   const X=x0+(x+.5)*STEP,Z=z0+(z+.5)*STEP;
   if(this.batches.has(tileId(Math.floor(X/TILE_X),Math.floor(Z/TILE_Z))))continue;
   wet[x+z*side]=Number(this.water.occupied(X*PER_METER,-1,Z*PER_METER));
  }
  const pos=[],nor=[],tri=[],half=PATCH/2;
  const quad=(ax,az,bx,bz)=>{
   const base=pos.length/3;
   pos.push(ax-half,0,bz-half,bx-half,0,bz-half,bx-half,0,az-half,ax-half,0,az-half);
   for(let i=0;i<4;i++)nor.push(0,1,0);
   tri.push(base,base+1,base+2,base,base+2,base+3);
  };
  for(let z=0;z<side;z++)for(let x=0;x<side;x++){
   const p=x+z*side;if(!wet[p])continue;
   let w=1,l=1;
   while(x+w<side&&wet[p+w])w++;
   extend:while(z+l<side){
    for(let i=0;i<w;i++)if(!wet[p+l*side+i])break extend;
    l++;
   }
   for(let j=0;j<l;j++)wet.fill(0,p+j*side,p+j*side+w);
   quad(x*STEP,z*STEP,(x+w)*STEP,(z+l)*STEP);
  }
  if(!tri.length)return;
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  geometry.setAttribute('normal',new T.Float32BufferAttribute(nor,3));
  geometry.setIndex(tri);
  geometry.computeBoundingSphere();
  const surface=new T.Mesh(geometry,this.waterMaterial);
  surface.renderOrder=2;mesh.userData.water=surface;mesh.add(surface);
 }
 streamDistanceField({x,z}){
  const changed=new Set();
  for(const id of this.water.dirty){
   const batch=this.batches.get(id);
   if(batch)this.updateWater(batch);
   const i=id%(SIDE/2),k=Math.floor(id/(SIDE/2));
   changed.add(Math.floor(i*TILE_X/PATCH)+SIZE/PATCH*Math.floor(k*TILE_Z/PATCH));
  }
  this.water.dirty.clear();
  // Cache by wrapped address, draw in the nearest unwrapped copy.
  const half=PATCH/2,span=SIZE/PATCH;
  for(const mesh of this.patches.values())mesh.visible=false;
  for(let i=Math.floor((x-RANGE)/PATCH);i<=Math.floor((x+RANGE)/PATCH);i++)
   for(let k=Math.floor((z-RANGE)/PATCH);k<=Math.floor((z+RANGE)/PATCH);k++){
    const cx=i*PATCH+half,cz=k*PATCH+half;
    const dx=Math.max(0,Math.abs(cx-x)-half),dz=Math.max(0,Math.abs(cz-z)-half);
    if(dx*dx+dz*dz>=RANGE*RANGE)continue;
    const id=wrap(i,span)+span*wrap(k,span);
    let mesh=this.patches.get(id);
    if(!mesh){
     mesh=this.makePatch(cx,cz);
     this.patches.set(id,mesh);changed.add(id);
    }
    mesh.position.set(cx,0,cz);
    if(changed.has(id))this.patchWater(mesh);
    mesh.visible=true;
   }
  for(const [id,mesh] of this.patches)if(!mesh.visible){
   if(mesh.userData.water){mesh.remove(mesh.userData.water);mesh.userData.water.geometry.dispose();mesh.userData.water=null}
   this.scene.remove(mesh);mesh.geometry.dispose();this.patches.delete(id);
  }
 }
 install(tile){
  const id=tileId(tile.i,tile.k);
  if(this.batches.has(id))return;
  const count=tile.layers.reduce((n,l)=>n+l.records.length/6,0);
  const mesh=new T.InstancedMesh(this.unit,this.material,count);
  const m=new T.Matrix4();let i=0;
  for(const {records:r,base} of tile.layers)for(let p=0;p<r.length;p+=6){
   const w=r[p+3],h=r[p+4],l=r[p+5];
   m.makeScale(w/PER_METER,h/PER_METER,l/PER_METER);
   m.setPosition((r[p]+w/2)/PER_METER,(base+r[p+1]+h/2)/PER_METER,(r[p+2]+l/2)/PER_METER);
   mesh.setMatrixAt(i++,m);
  }
  this.scene.add(mesh);
  this.batches.set(id,{tile,mesh});this.water.dirty.add(id);
 }
 remove(id){
  const {mesh,surface}=this.batches.get(id);
  surface?.geometry.dispose();this.water.dirty.add(id);
  this.scene.remove(mesh);mesh.dispose();this.batches.delete(id);
 }
 render(position,yaw,pitch){
  const c=this.camera;
  c.position.copy(position);c.rotation.set(pitch,yaw,0,'YXZ');
  this.sky.position.copy(position);
  this.waterTime.value=performance.now()/1000;

  this.streamDistanceField(position);
  let count=0;
  for(const {tile,mesh} of this.batches.values()){
   mesh.position.set(nearest(tile.i*TILE_X,position.x),0,nearest(tile.k*TILE_Z,position.z));
   count+=mesh.count;
  }
  this.renderer.render(this.scene,c);
  return count;
 }
 resize(){
  this.camera.aspect=innerWidth/innerHeight;this.camera.updateProjectionMatrix();
  this.renderer.setSize(innerWidth,innerHeight);
 }
}
