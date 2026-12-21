// Sebastian Lague Fluid-Sim pressure/density kernels, MIT (notice in water-fluid.js).
// WebGL2 general-purpose SPH passes. Textures contain only numerical solver
// state. The renderer never sees them. The Planck address table is the CPU
// spatial hash encoded losslessly as integer XYZ coordinates and bucket heads.
const VERT=`#version 300 es
void main(){
 vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 gl_Position=vec4(p*2.-1.,0.,1.);
}`;
const COMMON=`#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform highp sampler2D posTex,velTex,ghostTex,densityTex;
uniform usampler2D nextTex,hashTex;
uniform int count,w,hw;
uniform uint hashMask;
uniform int period,limit;
uniform float radius,scale,k2,k3,d2,d3,poly,target,pressure,nearPressure,viscosity;
out vec4 value;
ivec2 coord(int i,int width){return ivec2(i%width,i/width);}
int wrap(int x){return (x%period+period)%period;}
vec3 difference(vec3 a,vec3 b){
 vec3 d=a-b;
 float p=float(period);
 if(d.x>p*.5)d.x-=p;else if(d.x< -p*.5)d.x+=p;
 if(d.z>p*.5)d.z-=p;else if(d.z< -p*.5)d.z+=p;
 return d;
}
vec3 position(uint i){return texelFetch(posTex,coord(int(i)-1,w),0).xyz;}
vec3 velocity(uint i){return texelFetch(velTex,coord(int(i)-1,w),0).xyz;}
vec2 density(uint i){return texelFetch(densityTex,coord(int(i)-1,w),0).xy;}
uint hash(ivec3 p){
 return (uint(p.x)*73856093u ^ uint(p.z)*19349663u ^ uint(p.y+limit)*83492791u)&hashMask;
}
bool cell(ivec3 p,out uint head,out vec2 ghost){
 head=0u;ghost=vec2(0.);
 if(p.y< -limit||p.y>=limit)return false;
 p.x=wrap(p.x);p.z=wrap(p.z);
 uvec3 wanted=uvec3(p.x,p.z,p.y+limit);
 uint i=hash(p);
 for(uint j=0u;j<=hashMask;j++){
  uvec4 item=texelFetch(hashTex,coord(int(i),hw),0);
  if(item.x==0xffffffffu)return false;
  if(all(equal(item.xyz,wanted))){
   head=item.w;ghost=texelFetch(ghostTex,coord(int(i),hw),0).xy;
   return true;
  }
  i=(i+1u)&hashMask;
 }
 return false;
}
uint next(uint i){return texelFetch(nextTex,coord(int(i)-1,w),0).r;}
vec2 kernel(float r){
 float q=radius-r*scale;
 return q>0.?vec2(k2*q*q,k3*q*q*q):vec2(0.);
}
vec3 force(vec3 delta,vec3 v,vec3 vOther,vec2 den,vec2 other,float signAtZero){
 float r=length(delta),q=radius-r*scale;
 if(q<=0.||other.x<=0.||other.y<=0.)return vec3(0.);
 float shared=((den.x-target)+(other.x-target))*pressure*.5;
 float sharedNear=(den.y+other.y)*nearPressure*.5;
 // Opposite directions for an exactly coincident active pair avoid
 // injecting net momentum when a solid contact projects two particles.
 vec3 dir=r>1e-7?delta/r:vec3(0.,signAtZero,0.);
 float f=(-d2*q*shared/other.x-d3*q*q*sharedNear/other.y)/den.x/scale;
 float t=radius*radius-r*r*scale*scale;
 return dir*f+(vOther-v)*(poly*t*t*t*viscosity);
}
`;
const DENSITY=COMMON+`
void main(){
 int id=int(gl_FragCoord.x)+w*int(gl_FragCoord.y);
 if(id>=count){value=vec4(0.);return;}
 vec3 p=position(uint(id+1));
 ivec3 lo=ivec3(floor(p-vec3(radius/scale))),hi=ivec3(floor(p+vec3(radius/scale)));
 vec2 d=vec2(0.);
 for(int y=lo.y;y<=hi.y;y++)for(int z=lo.z;z<=hi.z;z++)for(int x=lo.x;x<=hi.x;x++){
  uint a;vec2 g;ivec3 c=ivec3(x,y,z);
  if(!cell(c,a,g))continue;
  while(a!=0u){d+=kernel(length(difference(position(a),p)));a=next(a);}
  if(g.x>0.)d+=kernel(length(vec3(c)+.5-p));
 }
 value=vec4(d,0.,0.);
}`;
const FORCE=COMMON+`
void main(){
 int id=int(gl_FragCoord.x)+w*int(gl_FragCoord.y);
 if(id>=count){value=vec4(0.);return;}
 uint self=uint(id+1);vec3 p=position(self),v=velocity(self);
 vec2 d=density(self);vec3 f=vec3(0.);
 ivec3 lo=ivec3(floor(p-vec3(radius/scale))),hi=ivec3(floor(p+vec3(radius/scale)));
 for(int y=lo.y;y<=hi.y;y++)for(int z=lo.z;z<=hi.z;z++)for(int x=lo.x;x<=hi.x;x++){
  uint a;vec2 g;ivec3 c=ivec3(x,y,z);
  if(!cell(c,a,g))continue;
  while(a!=0u){
   if(a!=self)f+=force(difference(position(a),p),v,velocity(a),d,density(a),a>self?1.:-1.);
   a=next(a);
  }
  if(g.x>0.)f+=force(vec3(c)+.5-p,v,vec3(0.),d,g,1.);
 }
 value=vec4(f,0.);
}`;
export class WaterGPU {
 constructor({period,limit,radius,scale,k2,k3,d2,d3,poly,target,pressure,nearPressure,viscosity}){
  const gl=this.gl=new OffscreenCanvas(1,1).getContext('webgl2',{antialias:false,depth:false,stencil:false});
  if(!gl||!gl.getExtension('EXT_color_buffer_float'))throw new Error('Water solver requires WebGL2 floating-point targets');
  this.max=gl.getParameter(gl.MAX_TEXTURE_SIZE);
  this.vao=gl.createVertexArray();gl.bindVertexArray(this.vao);
  this.fbo=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,this.fbo);
  const compile=(type,src)=>{
   const shader=gl.createShader(type);gl.shaderSource(shader,src);gl.compileShader(shader);
   if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(shader));
   return shader;
  };
  const vertex=compile(gl.VERTEX_SHADER,VERT);
  const link=src=>{
   const fragment=compile(gl.FRAGMENT_SHADER,src),p=gl.createProgram();
   gl.attachShader(p,vertex);gl.attachShader(p,fragment);gl.linkProgram(p);gl.deleteShader(fragment);
   if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(p));
   gl.useProgram(p);
   for(const [name,i] of Object.entries({posTex:0,velTex:1,nextTex:2,hashTex:3,ghostTex:4,densityTex:5}))
    gl.uniform1i(gl.getUniformLocation(p,name),i);
   for(const [name,v] of Object.entries({period,limit}))gl.uniform1i(gl.getUniformLocation(p,name),v);
   for(const [name,v] of Object.entries({radius,scale,k2,k3,d2,d3,poly,target,pressure,nearPressure,viscosity}))
    gl.uniform1f(gl.getUniformLocation(p,name),v);
   return {p,count:gl.getUniformLocation(p,'count'),w:gl.getUniformLocation(p,'w'),hw:gl.getUniformLocation(p,'hw'),mask:gl.getUniformLocation(p,'hashMask')};
  };
  this.density=link(DENSITY);this.force=link(FORCE);gl.deleteShader(vertex);
  this.textures=Array.from({length:7},()=>({t:gl.createTexture(),w:0,h:0}));
  this.period=period;this.limit=limit;
 }
 upload(i,w,h,internal,format,type,data){
  const gl=this.gl,e=this.textures[i];
  gl.activeTexture(gl.TEXTURE0+Math.min(i,5));gl.bindTexture(gl.TEXTURE_2D,e.t);
  if(e.w!==w||e.h!==h){
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
   gl.texImage2D(gl.TEXTURE_2D,0,internal,w,h,0,format,type,data);
   e.w=w;e.h=h;
  }else if(data)gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,w,h,format,type,data);
 }
 solve(particles,grid,ghosts){
  const gl=this.gl,n=particles.length;
  const w=Math.min(this.max,256),h=Math.ceil(n/w);
  if(h>this.max)throw new Error('Water particle texture exceeds device capacity');
  let size=1;
  while(size<2*(grid.size+ghosts.size+1))size*=2;
  const hw=Math.min(size,w),hh=size/hw;
  if(hh>this.max)throw new Error('Water spatial hash exceeds device capacity');
  const pos=new Float32Array(w*h*4),vel=new Float32Array(w*h*4),next=new Uint32Array(w*h);
  const table=new Uint32Array(size*4),ghost=new Float32Array(size*2);
  table.fill(0xffffffff);
  const index=new Map();
  for(let i=0;i<n;i++){
   const p=particles[i];index.set(p,i+1);
   pos.set([p.px,p.py,p.pz,0],i*4);vel.set([p.vx,p.vy,p.vz,0],i*4);
  }
  const find=key=>{
   const x=key%this.period,yz=Math.floor(key/this.period),z=yz%this.period,y=Math.floor(yz/this.period);
   let i=(Math.imul(x,73856093)^Math.imul(z,19349663)^Math.imul(y,83492791))&(size-1);
   while(table[i*4]!==0xffffffff&&(table[i*4]!==x||table[i*4+1]!==z||table[i*4+2]!==y))i=(i+1)&(size-1);
   if(table[i*4]===0xffffffff){table[i*4]=x;table[i*4+1]=z;table[i*4+2]=y;table[i*4+3]=0}
   return i;
  };
  for(const [key,bucket] of grid){
   const b=find(key);let head=0;for(const p of bucket){const id=index.get(p);next[id-1]=head;head=id}table[b*4+3]=head;
  }
  for(const [key,p] of ghosts){const b=find(key);ghost[b*2]=p.d;ghost[b*2+1]=p.n}
  this.upload(0,w,h,gl.RGBA32F,gl.RGBA,gl.FLOAT,pos);
  this.upload(1,w,h,gl.RGBA32F,gl.RGBA,gl.FLOAT,vel);
  this.upload(2,w,h,gl.R32UI,gl.RED_INTEGER,gl.UNSIGNED_INT,next);
  this.upload(3,hw,hh,gl.RGBA32UI,gl.RGBA_INTEGER,gl.UNSIGNED_INT,table);
  this.upload(4,hw,hh,gl.RG32F,gl.RG,gl.FLOAT,ghost);
  this.upload(5,w,h,gl.RGBA32F,gl.RGBA,gl.FLOAT,null);
  this.upload(6,w,h,gl.RGBA32F,gl.RGBA,gl.FLOAT,null);
  const pass=(p,out)=>{
   gl.useProgram(p.p);gl.uniform1i(p.count,n);gl.uniform1i(p.w,w);gl.uniform1i(p.hw,hw);gl.uniform1ui(p.mask,size-1);
   gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,this.textures[out].t,0);
   // Never bind the render target to a sampled texture unit.
   gl.activeTexture(gl.TEXTURE5);gl.bindTexture(gl.TEXTURE_2D,out===5?null:this.textures[5].t);
   gl.viewport(0,0,w,h);gl.drawArrays(gl.TRIANGLES,0,3);
  };
  pass(this.density,5);pass(this.force,6);
  const result=new Float32Array(w*h*4);gl.readPixels(0,0,w,h,gl.RGBA,gl.FLOAT,result);
  const error=gl.getError();if(error!==gl.NO_ERROR)throw new Error('Water GPU error '+error);
  return result;
 }
}
