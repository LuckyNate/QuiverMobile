// A pixel is a ray through occupied XYZ volume. The only draw command
// dispatches one full-screen pixel pass; no world surfaces are rasterized.
export const vertex=`#version 300 es
void main(){
 vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 gl_Position=vec4(p*2.-1.,0.,1.);
}`;
export const fragment=`#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
precision highp isampler2D;
uniform usampler2D addresses,volumes;
uniform isampler2D coarse;
uniform uint hashMask;
uniform int hashWidth,volumeWidth;
uniform bool coarseReady;
uniform vec2 resolution;
uniform vec3 eye,forward,right,up;
uniform float lens,showGrid,showVolume;
out vec4 pixel;
const float EPS=.0001,INF=1000000.;
const vec3 haze=vec3(.65,.82,.87);
const vec3 light=normalize(vec3(-7.,11.,3.));
int wrap(int x,int n){return (x%n+n)%n;}
ivec2 texel(int i,int w){return ivec2(i%w,i/w);}
uint address(ivec3 p,int material){
 if(p.y< -128||p.y>=128)return 0u;
 return 1u+2u*uint(wrap(p.x,128)+128*(wrap(p.z,256)+256*(p.y+128)))+uint(material);
}
uvec4 region(ivec3 p,int material){
 uint key=address(p,material);
 if(key==0u)return uvec4(0);
 uint slot=(key*2654435761u)&hashMask;
 for(uint i=0u;i<=hashMask;i++){
  uvec4 item=texelFetch(addresses,texel(int(slot),hashWidth),0);
  if(item.x==key||item.x==0u)return item;
  slot=(slot+1u)&hashMask;
 }
 return uvec4(0);
}
vec3 unpackXYZ(uint a){return vec3(float(a&127u),float((a>>7)&127u),float((a>>14)&127u));}
vec3 safe(vec3 d){return vec3(d.x<0.?min(d.x,-1e-7):max(d.x,1e-7),d.y<0.?min(d.y,-1e-7):max(d.y,1e-7),d.z<0.?min(d.z,-1e-7):max(d.z,1e-7));}
vec2 interval(vec3 lo,vec3 hi,vec3 inv,out vec3 n){
 vec3 a=(lo-eye)*inv,b=(hi-eye)*inv,nearT=min(a,b),farT=max(a,b);
 float entry=max(nearT.x,max(nearT.y,nearT.z)),exitT=min(farT.x,min(farT.y,farT.z));
 n=nearT.x>=nearT.y&&nearT.x>=nearT.z?vec3(-sign(inv.x),0.,0.):
   nearT.y>=nearT.z?vec3(0.,-sign(inv.y),0.):vec3(0.,0.,-sign(inv.z));
 return vec2(entry,exitT);
}
float next3(vec3 p,vec3 size,vec3 d,float t){
 vec3 lo=floor(p/size)*size,hi=lo+size;
 vec3 edge=mix(lo,hi,greaterThan(d,vec3(0.)));
 vec3 step=(edge-eye)/safe(d);
 return max(t+EPS,min(step.x,min(step.y,step.z)));
}
float next2(vec3 p,float size,vec3 d,float t){
 vec2 lo=floor(p.xz/size)*size,hi=lo+size;
 vec2 edge=mix(lo,hi,greaterThan(d.xz,vec2(0.)));
 vec2 q=(edge-eye.xz)/safe(d).xz;
 return max(t+EPS,min(q.x,q.y));
}
ivec2 bounds(vec3 p,int level){
 int n=512>>level;
 ivec2 c=ivec2(floor(p.xz/(2.*float(1<<level))));
 return texelFetch(coarse,ivec2(wrap(c.x,n),wrap(c.y,n)),level).xy;
}
// Coarse LOD is a lookup of seeded occupancy at the existing 2 m scale.
// A mip bound allows an empty spatial extent to be skipped, never drawn.
void coarseRay(vec3 d,float start,float end,out float hit,out vec3 normal,out float wet){
 hit=INF;normal=vec3(0.,1.,0.);wet=0.;
 if(!coarseReady)return;
 vec3 inv=1./safe(d);
 float t=start;
 for(int iteration=0;iteration<320;iteration++){
  if(t>=end-EPS)break;
  vec3 p=eye+d*(t+EPS);
  bool skipped=false;
  for(int level=6;level>=1;level--){
   float edge=min(end,next2(p,2.*float(1<<level),d,t));
   float top=float(bounds(p,level).y)*.1;
   float y0=eye.y+d.y*t,y1=eye.y+d.y*edge;
   // Both endpoints lie in vacant volume, or both in uninterrupted water.
   if(min(y0,y1)>max(top,0.)+EPS){t=edge;skipped=true;break;}
   if(top<0.&&min(y0,y1)>top+EPS&&max(y0,y1)<0.){
    wet+=edge-t;t=edge;skipped=true;break;
   }
  }
  if(skipped)continue;
  vec2 l=floor(p.xz/2.)*2.;
  float top=float(bounds(p,0).x)*.1;
  float endCell=min(end,next2(p,2.,d,t));
  vec3 n;
  vec2 solid=interval(vec3(l.x,-512.,l.y),vec3(l.x+2.,top,l.y+2.),inv,n);
  float a=max(t,solid.x),b=min(endCell,solid.y);
  if(b>a+EPS){hit=a;normal=n;endCell=a;}
  if(top<0.){
   vec2 water=interval(vec3(l.x,top,l.y),vec3(l.x+2.,0.,l.y+2.),inv,n);
   wet+=max(0.,min(endCell,water.y)-max(t,water.x));
  }
  if(hit<INF)return;
  t=endCell;
 }
}
// Exact region lookup and analytic ray/occupied-prism intervals.
// There is no surface primitive per MIXEL. Entering at t=0 is valid.
void exactRay(vec3 d,float end,out float hit,out vec3 normal,out float wet,out float volume){
 hit=INF;normal=vec3(0.,1.,0.);wet=0.;volume=1.;
 vec3 inv=1./safe(d),size=vec3(8.,4.,4.);
 float t=0.;
 for(int iteration=0;iteration<256;iteration++){
  if(t>=end-EPS)break;
  vec3 p=eye+d*(t+EPS);
  ivec3 cell=ivec3(floor(p/size));
  vec3 base=vec3(cell)*size;
  float stop=min(end,next3(p,size,d,t));
  uvec4 earth=region(cell,0),water=region(cell,1);
  float solid=INF;vec3 solidN=normal;
  for(uint j=0u;j<earth.z;j++){
   uvec2 r=texelFetch(volumes,texel(int(earth.y+j),volumeWidth),0).xy;
   vec3 origin=base+unpackXYZ(r.x)*.1,extent=unpackXYZ(r.y)*.1,n;
   vec2 h=interval(origin,origin+extent,inv,n);
   float a=max(t,h.x),b=min(stop,h.y);
   if(b>a+EPS&&a<solid){solid=a;solidN=n;volume=extent.x*extent.y*extent.z*1000.;}
  }
  float coarseHit=INF,coarseWet=0.;vec3 coarseN;
  if(earth.w==0u||water.w==0u)coarseRay(d,t,stop,coarseHit,coarseN,coarseWet);
  if(earth.w==0u&&solid==INF&&coarseHit<INF){solid=coarseHit;solidN=coarseN;volume=8000.;}
  float segmentEnd=min(stop,solid),lengthWater=0.;
  for(uint j=0u;j<water.z;j++){
   uvec2 r=texelFetch(volumes,texel(int(water.y+j),volumeWidth),0).xy;
   vec3 origin=base+unpackXYZ(r.x)*.1,extent=unpackXYZ(r.y)*.1,n;
   vec2 h=interval(origin,origin+extent,inv,n);
   lengthWater+=max(0.,min(segmentEnd,h.y)-max(t,h.x));
  }
  if(water.w==0u)lengthWater=max(lengthWater,min(coarseWet,segmentEnd-t));
  wet+=min(lengthWater,max(0.,segmentEnd-t));
  if(solid<INF){hit=solid;normal=solidN;return;}
  t=stop;
 }
}
vec3 sky(vec3 d){
 vec3 c=mix(vec3(.552,.761,.847),vec3(.09,.36,.71),smoothstep(0.,.76,d.y));
 float a=max(0.,dot(d,normalize(vec3(-.75,.36,-.55))));
 return c+vec3(1.,.87,.6)*(.27*pow(a,40.)+smoothstep(.99945,.99955,a));
}
vec3 soil(float h,vec3 n,vec3 p,float volume){
 vec3 c=mix(vec3(.75,.56,.31),vec3(.085,.26,.115),smoothstep(.28,1.2,h));
 c=mix(c,vec3(.25,.395,.11),smoothstep(3.,11.,h));
 c=mix(c,vec3(.33,.34,.30),smoothstep(12.,17.,h));
 vec3 ground=c;
 if(n.y<.5)c=mix(mix(vec3(.18,.105,.069),vec3(.46,.31,.18),smoothstep(-4.,12.,h)),ground,.24);
 if(showVolume>.5)c=mix(vec3(.048,.37,.59),vec3(.97,.42,.09),clamp(log2(volume+1.)/17.,0.,1.));
 if(showGrid>.5&&n.y>.5){
  vec2 g=abs(fract(p.xz/4.+.5)-.5)*4.;
  if(min(g.x,g.y)<.035)c=mix(c,vec3(.8,1.,.94),.84);
  vec2 seam=abs(fract(p.xz/1024.+.5)-.5)*1024.;
  if(min(seam.x,seam.y)<.075)c=vec3(1.,.4,.02);
 }
 return c*(.64+.48*max(0.,dot(n,light)));
}
void main(){
 vec2 screen=(gl_FragCoord.xy*2.-resolution)/resolution.y;
 vec3 d=normalize(forward+(screen.x*right+screen.y*up)*lens);
 float horizontal=max(length(d.xz),.0001);
 float end=min(660.,256./horizontal);
 float noise=fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))));
 float nearEnd=min(end,(12.+4.*noise)/horizontal);
 float hit,water,volume;vec3 normal;
 exactRay(d,nearEnd,hit,normal,water,volume);
 if(hit==INF&&nearEnd<end){
  float farHit,farWater;vec3 farNormal;
  coarseRay(d,nearEnd,end,farHit,farNormal,farWater);
  if(farHit<INF){hit=farHit;normal=farNormal;volume=8000.;}
  water+=farWater;
 }
 vec3 c=sky(d);
 if(hit<INF){
  vec3 p=eye+d*hit;
  c=soil(p.y,normal,p,volume);
  c=mix(c,haze,smoothstep(160.,256.,hit*horizontal));
 }
 // Integrate the material over the occupied ray length, even if eye is
 // already inside the water. No front/back face or surface is required.
 vec3 transmission=exp(-water*vec3(.72,.27,.18));
 c=c*transmission+vec3(.09,.39,.46)*(1.-transmission);
 pixel=vec4(pow(max(c,vec3(0.)),vec3(1./2.2)),1.);
}
`;
