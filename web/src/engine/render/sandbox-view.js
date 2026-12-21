import * as T from 'three';
import {PER_METER,WIDTH,CHUNK} from '../space/mixel.js';
import {WATER,SIDE,SIZE,TILE_X,TILE_Z,elevation,tileId,nearest,wrap} from '../space/sandbox.js';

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
  this.waterMaterial=new T.MeshStandardMaterial({...WATER,side:T.DoubleSide});
  // Match the terrain visibility cutoff on the occupied faces.
  this.waterMaterial.onBeforeCompile=p=>{
   p.vertexShader='varying vec2 waterXZ;\n'+p.vertexShader.replace('#include <begin_vertex>',`
    #include <begin_vertex>
    waterXZ=(modelMatrix*vec4(position,1.)).xz-cameraPosition.xz;
   `);
   p.fragmentShader='varying vec2 waterXZ;\n'+p.fragmentShader.replace('#include <fog_fragment>',`
    float radius=length(waterXZ);
    if(radius>=fogFar)discard;
    gl_FragColor.rgb=mix(gl_FragColor.rgb,fogColor,smoothstep(fogNear,fogFar,radius));
   `);
  };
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
 // Emit the boundary of packed water only. Interior faces stay invisible
 // even when two adjacent MIXELs have different beds or cross a wrap.
 updateWater(batch){
  const {tile,mesh}=batch;
  if(batch.surface){mesh.remove(batch.surface);batch.surface.geometry.dispose();batch.surface=null}
  const {records,occupied}=this.water.pack(tile);
  batch.water=records;
  if(!records.length)return;
  const vertices=[],indices=[];
  function quad(a,b,c,d){
   const i=vertices.length/3;
   vertices.push(...a,...b,...c,...d);
   indices.push(i,i+1,i+2,i,i+2,i+3);
  }
  // Extract only exposed faces from the actual three-dimensional
  // occupied bounds. Dry gaps and detached water can exist at any Y.
  const x0=tile.i*WIDTH,z0=tile.k*CHUNK;
  const exposed=(x,y,z)=>!occupied(x,y,z)&&y>=(x>=0&&x<WIDTH&&z>=0&&z<CHUNK?tile.heights[x+WIDTH*z]:this.water.floor(x0+x,z0+z));
  // Merge each rectangular face's visible cells into runs before emitting.
  function face(u0,u1,v0,v1,visible,emit){
   for(let v=v0;v<v1;v++){
    for(let u=u0;u<u1;){
     if(!visible(u,v)){u++;continue}
     let end=u+1;while(end<u1&&visible(end,v))end++;
     emit(u,end,v,v+1);u=end;
    }
   }
  }
  for(const {x,y,z,w,h,l} of records){
   const X=x+w,Y=y+h,Z=z+l;
   face(x,X,z,Z,(i,j)=>exposed(i,Y,j),(i,I,j,J)=>quad([i,Y,j],[i,Y,J],[I,Y,J],[I,Y,j]));
   face(x,X,z,Z,(i,j)=>exposed(i,y-1,j),(i,I,j,J)=>quad([i,y,j],[I,y,j],[I,y,J],[i,y,J]));
   face(x,X,y,Y,(i,j)=>exposed(i,j,z-1),(i,I,j,J)=>quad([i,j,z],[i,J,z],[I,J,z],[I,j,z]));
   face(x,X,y,Y,(i,j)=>exposed(i,j,Z),(i,I,j,J)=>quad([i,j,Z],[I,j,Z],[I,J,Z],[i,J,Z]));
   face(z,Z,y,Y,(i,j)=>exposed(x-1,j,i),(i,I,j,J)=>quad([x,j,i],[x,j,I],[x,J,I],[x,J,i]));
   face(z,Z,y,Y,(i,j)=>exposed(X,j,i),(i,I,j,J)=>quad([X,j,i],[X,J,i],[X,J,I],[X,j,I]));
  }
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
  geo.setIndex(indices);geo.computeVertexNormals();
  const surface=new T.Mesh(geo,this.waterMaterial);
  surface.scale.setScalar(1/PER_METER);
  surface.renderOrder=2;batch.surface=surface;mesh.add(surface);
 }
 // Coarse occupancy samples share the terrain lattice. Dry triangles have
 // no water. Loaded exact tiles take ownership of their entire footprint.
 patchWater(mesh){
  const old=mesh.userData.water;
  if(old){mesh.remove(old);old.geometry.dispose();mesh.userData.water=null}
  const points=mesh.geometry.attributes.position,side=PATCH/STEP;
  const vertices=new Float32Array(points.count*3),wet=new Uint8Array(points.count);
  const x0=mesh.position.x-PATCH/2,z0=mesh.position.z-PATCH/2;
  const indices=[];
  for(let i=0;i<points.count;i++){
   const x=points.getX(i),z=points.getZ(i);
   const bed=Math.round(points.getY(i)*PER_METER);
   wet[i]=Number(this.water.occupied((mesh.position.x+x)*PER_METER,-1,(mesh.position.z+z)*PER_METER,bed));
   vertices[3*i]=x;vertices[3*i+1]=0;vertices[3*i+2]=z;
  }
  for(let z=0;z<side;z++)for(let x=0;x<side;x++){
   const a=z*(side+1)+x,b=a+side+1;
   if(!(wet[a]||wet[b]||wet[a+1]||wet[b+1]))continue;
   if(this.batches.has(tileId(Math.floor((x0+x*STEP)/TILE_X),Math.floor((z0+z*STEP)/TILE_Z))))continue;
   if(wet[a]||wet[b]||wet[a+1])indices.push(a,b,a+1);
   if(wet[b]||wet[b+1]||wet[a+1])indices.push(b,b+1,a+1);
  }
  if(!indices.length)return;
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.BufferAttribute(vertices,3));
  geo.setIndex(indices);geo.computeVertexNormals();
  const surface=new T.Mesh(geo,this.waterMaterial);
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
   mesh.userData.water?.geometry.dispose();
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

  this.streamDistanceField(position);
  let count=0;
  for(const {tile,mesh,water} of this.batches.values()){
   mesh.position.set(nearest(tile.i*TILE_X,position.x),0,nearest(tile.k*TILE_Z,position.z));
   count+=mesh.count+water.length;
  }
  this.renderer.render(this.scene,c);
  return count;
 }
 resize(){
  this.camera.aspect=innerWidth/innerHeight;this.camera.updateProjectionMatrix();
  this.renderer.setSize(innerWidth,innerHeight);
 }
}
