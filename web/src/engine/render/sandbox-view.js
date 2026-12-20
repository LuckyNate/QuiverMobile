import * as T from 'three';
import {PER_METER} from '../space/mixel.js';
import {SIZE,TILE_X,TILE_Z,elevation,tileId,nearest} from '../space/sandbox.js';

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
  this.camera=new T.PerspectiveCamera(68,1,.035,420);
  this.scene=new T.Scene();
  this.scene.background=new T.Color(0xc4e2ed);
  this.scene.fog=new T.Fog(0xc4e2ed,24,116);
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
  this.sky=sky;this.scene.add(sky);
  this.water=new T.Mesh(new T.PlaneGeometry(600,600),new T.MeshPhongMaterial({
   color:0x3396aa,shininess:45,transparent:true,opacity:.78,side:T.DoubleSide,depthWrite:false
  }));
  this.water.rotation.x=-Math.PI/2;this.scene.add(this.water);
  this.grid={value:0};
  this.mode={value:0};
  this.unit=new T.BoxGeometry();
  // Mark only samples actually covered by surviving MIXEL fragments.
  this.material=new T.MeshLambertMaterial({
   stencilWrite:true,stencilRef:1,stencilZPass:T.ReplaceStencilOp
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
    vec2 tile=floor(mod(wp.xz,256.)*2.);
    float tint=.92+.16*fract(52.982*fract(dot(tile,vec2(.06711,.00584))));
    diffuseColor.rgb=face>.5?ground(wp.y)*tint:mix(soil,ground(wp.y),.24);
    if(showVolume>.5)diffuseColor.rgb=mix(vec3(.048,.37,.59),vec3(.97,.42,.09),log2(volume+1.)/17.);
    if(showGrid>.5&&face>.5){
      vec2 d=abs(fract(wp.xz/4.+.5)-.5)*4.;
      float g=1.-smoothstep(.012,.036,min(d.x,d.y));
      vec2 seam=abs(fract(wp.xz/256.+.5)-.5)*256.;
      diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.80,1.,.94),g*.84);
      if(min(seam.x,seam.y)<.075)diffuseColor.rgb=vec3(1.,.4,.02);
    }`);
  };
  this.batches=new Map();
  this.buildDistanceField();
 }
 buildDistanceField(){
  // Periodic one-metre visual samples fill the horizon and cover pending jobs.
  const n=SIZE,heights=new Float32Array(n*n);
  for(let z=0;z<n;z++)for(let x=0;x<n;x++)heights[x+z*n]=elevation(x*PER_METER,z*PER_METER)/PER_METER;
  const field=new T.DataTexture(heights,n,n,T.RedFormat,T.FloatType);
  field.wrapS=field.wrapT=T.RepeatWrapping;field.needsUpdate=true;
  const geo=new T.PlaneGeometry(384,384,192,192);
  geo.rotateX(-Math.PI/2);
  const mat=new T.ShaderMaterial({
   // Use the actual coverage so different surface heights cannot leave gaps.
   stencilWrite:true,stencilFunc:T.EqualStencilFunc,stencilRef:0,
   uniforms:{field:{value:field},haze:{value:this.scene.fog.color},range:{value:116}},
   vertexShader:`uniform sampler2D field;varying vec3 w;
    void main(){
     w=position+vec3(floor(cameraPosition.x/2.)*2.,0.,floor(cameraPosition.z/2.)*2.);
     w.y=texture2D(field,(w.xz+.5)/256.).r;
     gl_Position=projectionMatrix*viewMatrix*vec4(w,1.);
    }`,
   fragmentShader:palette+`uniform vec3 haze;uniform float range;varying vec3 w;
    void main(){
     vec3 normal=normalize(cross(dFdx(w),dFdy(w)));
     float light=.55+.59*max(0.,dot(normal,normalize(vec3(-7.,11.,3.))));
     float fog=smoothstep(range*.21,range,length(w-cameraPosition));
     gl_FragColor=vec4(mix(ground(w.y)*light,haze,fog),1.);
     #include <colorspace_fragment>
    }`
  });
  this.far=new T.Mesh(geo,mat);this.far.renderOrder=1;
  this.far.frustumCulled=false;this.scene.add(this.far);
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
  this.batches.set(id,{tile,mesh});
 }
 remove(id){
  const {mesh}=this.batches.get(id);
  this.scene.remove(mesh);mesh.dispose();this.batches.delete(id);
 }
 render(position,yaw,pitch){
  const c=this.camera;
  c.position.copy(position);c.rotation.set(pitch,yaw,0,'YXZ');
  this.sky.position.copy(position);
  this.water.position.set(position.x,0,position.z);
  this.scene.fog.far=Math.min(191,165+Math.max(0,position.y-18)*.33);
  this.scene.fog.near=this.scene.fog.far*.21;
  this.far.material.uniforms.range.value=this.scene.fog.far;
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
