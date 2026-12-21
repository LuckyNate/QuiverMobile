import * as T from 'three';
import {PER_METER} from '../space/mixel.js';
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
  this.waterTime={value:0};
  this.waterMaterial=new T.MeshStandardMaterial({
   ...WATER,transparent:true,opacity:WATER.opacity,depthWrite:true,side:T.DoubleSide
  });
  // Small animated ripples on exposed top faces; sides stay darker and stiller.
  // The distance cutoff matches the terrain visibility cutoff.
  this.waterMaterial.onBeforeCompile=p=>{
   p.uniforms.waterTime=this.waterTime;
   p.vertexShader='uniform float waterTime;\nvarying vec2 waterXZ;varying vec3 waterWorld;varying vec3 waterNormalW;\n'+p.vertexShader.replace('#include <begin_vertex>',`
    #include <begin_vertex>
    vec4 waterPos=vec4(position,1.);
    #ifdef USE_INSTANCING
      waterPos=instanceMatrix*waterPos;
      waterNormalW=normalize(mat3(modelMatrix)*mat3(instanceMatrix)*normal);
    #else
      waterNormalW=normalize(mat3(modelMatrix)*normal);
    #endif
    waterWorld=(modelMatrix*waterPos).xyz;
    waterXZ=waterWorld.xz-cameraPosition.xz;
   `);
   p.fragmentShader='uniform float waterTime;\nvarying vec2 waterXZ;varying vec3 waterWorld;varying vec3 waterNormalW;\n'+p.fragmentShader
    .replace('#include <color_fragment>',`
     #include <color_fragment>
     float top=smoothstep(.45,.85,waterNormalW.y);
     float wx=waterWorld.x*2.6+waterTime*1.9,wz=waterWorld.z*2.2-waterTime*1.5;
     float wave=.5+.5*sin(wx)*sin(wz);
     vec3 waterColor=mix(vec3(.025,.24,.38),vec3(.08,.50,.59),.35+.25*wave+.25*top);
     diffuseColor.rgb=mix(waterColor,diffuseColor.rgb,.22)+vec3(.04,.07,.06)*pow(wave,4.)*top;
     diffuseColor.a=mix(${(WATER.opacity+.08).toFixed(2)},${(WATER.opacity-.06).toFixed(2)},top);
    `)
    .replace('#include <normal_fragment_begin>',`
     #include <normal_fragment_begin>
     if(waterNormalW.y>.5){
      float sx=cos(wx)*sin(wz),sz=sin(wx)*cos(wz);
      vec3 wn=normalize(vec3(-sx*.2,1.,-sz*.2));
      normal=normalize((viewMatrix*vec4(wn,0.)).xyz);
     }
    `)
    .replace('#include <fog_fragment>',`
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
 // Render packed water directly with the shared unit cube.
 updateWater(batch){
  const {tile,mesh}=batch;
  if(batch.surface){mesh.remove(batch.surface);batch.surface.dispose();batch.surface=null}
  const {records}=this.water.pack(tile);
  batch.water=records;
  if(!records.length)return;
  const surface=new T.InstancedMesh(this.unit,this.waterMaterial,records.length),m=new T.Matrix4();
  for(let i=0;i<records.length;i++){
   const {x,y,z,w,h,l}=records[i];
   m.makeScale(w/PER_METER,h/PER_METER,l/PER_METER);
   m.setPosition((x+w/2)/PER_METER,(y+h/2)/PER_METER,(z+l/2)/PER_METER);
   surface.setMatrixAt(i,m);
  }
  surface.renderOrder=2;batch.surface=surface;mesh.add(surface);
 }
 // Far LOD also draws shared cube instances. Greedily combine the
 // coarse wet samples into rectangular MIXELs; omit exact loaded tiles.
 patchWater(mesh){
  const old=mesh.userData.water;
  if(old){mesh.remove(old);old.dispose();mesh.userData.water=null}
  const side=PATCH/STEP,wet=new Uint8Array(side*side);
  const x0=mesh.position.x-PATCH/2,z0=mesh.position.z-PATCH/2;
  for(let z=0;z<side;z++)for(let x=0;x<side;x++){
   const X=x0+(x+.5)*STEP,Z=z0+(z+.5)*STEP;
   if(this.batches.has(tileId(Math.floor(X/TILE_X),Math.floor(Z/TILE_Z))))continue;
   wet[x+z*side]=Number(this.water.occupied(X*PER_METER,-1,Z*PER_METER));
  }
  const boxes=[];
  for(let z=0;z<side;z++)for(let x=0;x<side;x++){
   const p=x+z*side;if(!wet[p])continue;
   let w=1,l=1;
   while(x+w<side&&wet[p+w])w++;
   extend:while(z+l<side){
    for(let i=0;i<w;i++)if(!wet[p+l*side+i])break extend;
    l++;
   }
   for(let j=0;j<l;j++)wet.fill(0,p+j*side,p+j*side+w);
   boxes.push([x,z,w,l]);
  }
  if(!boxes.length)return;
  const surface=new T.InstancedMesh(this.unit,this.waterMaterial,boxes.length),m=new T.Matrix4();
  for(let i=0;i<boxes.length;i++){
   const [x,z,w,l]=boxes[i];
   m.makeScale(w*STEP,1/PER_METER,l*STEP);
   m.setPosition((x+w/2)*STEP-PATCH/2,-.5/PER_METER,(z+l/2)*STEP-PATCH/2);
   surface.setMatrixAt(i,m);
  }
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
   mesh.userData.water?.dispose();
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
  surface?.dispose();this.water.dirty.add(id);
  this.scene.remove(mesh);mesh.dispose();this.batches.delete(id);
 }
 render(position,yaw,pitch){
  const c=this.camera;
  c.position.copy(position);c.rotation.set(pitch,yaw,0,'YXZ');
  this.sky.position.copy(position);
  this.waterTime.value=performance.now()/1000;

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
