// Legacy working terrain packer and chunk octree (4 m chunks, old 5^3 leaf
// bricks). A streamed region pairs two adjacent X chunks: 8 m x 4 m x 4 m.
// occupied(root, x, y, z) reads the chunk tree; pack() emits greedy full-MIXEL
// prisms covering solid occupancy; offset() indexes dense region masks. World
// records only: no faces, no mesh. The new spec lives in engine/core.
//
// Fixed world axes. A packing region pairs two adjacent 4 m chunks on X.
// Shapes may straddle their common boundary. Regions stream independently.
export const PER_METER=10, CHUNK=40, WIDTH=2*CHUNK, AREA=WIDTH*CHUNK;
export const REGION=[WIDTH/PER_METER,CHUNK/PER_METER,CHUNK/PER_METER];
export const EARTH=Object.freeze({color:0xad835f,roughness:.88,metalness:0});
export const offset=(x,y,z)=>x+WIDTH*z+AREA*y;

// Traverse the Morton digits of the 5³ brick. Boolean subtrees answer early.
export function occupied(root,x,y,z){
 for(let half=20;half>=5;half/=2){
  if(typeof root==='boolean')return root;
  root=root[(x>=half?1:0)|(y>=half?2:0)|(z>=half?4:0)];
  x%=half;y%=half;z%=half;
 }
 if(typeof root==='boolean')return root;
 const bit=x+5*z+25*y;
 return !!(root[bit>>>5]&(1<<(bit&31)));
}

// Enumerate maximal prisms, including columns occupied only in the middle.
// For each vertical interval find the maximal XZ rectangles with a monotone
// stack. A candidate extendible in Y is already covered by a larger interval.
function candidates(solid,offer){
 const runs=new Uint8Array(AREA),depths=new Uint8Array(WIDTH+1);
 const stack=new Uint8Array(WIDTH+1),left=new Uint8Array(WIDTH+1);
 const pitch=WIDTH+1,plane=pitch*(CHUNK+1);
 const sums=new Uint16Array(plane*CHUNK);
 for(let y=0;y<CHUNK;y++)for(let z=0;z<CHUNK;z++){
  let sum=0;
  for(let x=0;x<WIDTH;x++){
   const i=plane*y+(z+1)*pitch+x+1;
   sum+=solid[offset(x,y,z)];
   sums[i]=sums[i-pitch]+sum;
  }
 }
 function filled(y,x,z,X,Z){
  if(y<0||y>=CHUNK)return false;
  const lo=y*plane+z*pitch,hi=y*plane+Z*pitch;
  return sums[hi+X]-sums[hi+x]-sums[lo+X]+sums[lo+x]===(X-x)*(Z-z);
 }
 for(let y=CHUNK-1;y>=0;y--){
  let max=0;
  for(let p=0;p<AREA;p++){
   const i=p+y*AREA;
   runs[p]=solid[i]?runs[p]+1:0;
   // A maximal prism must include at least one cell unsupported below.
   if((!y||!solid[i-AREA])&&runs[p]>max)max=runs[p];
  }
  for(let h=1;h<=max;h++){
   depths.fill(0);
   for(let z=0;z<CHUNK;z++){
    let t=0;
    for(let x=0;x<=WIDTH;x++){
     const d=depths[x]=x<WIDTH&&runs[z*WIDTH+x]>=h?depths[x]+1:0;
     let a=x;
     while(t&&stack[t-1]>d){
      const start=z+1-stack[--t];a=left[t];
      if(filled(y-1,a,start,x,z+1)||filled(y+h,a,start,x,z+1))continue;
      let k=a;
      if(z+1<CHUNK)while(k<x&&runs[(z+1)*WIDTH+k]>=h)k++;
      if(k<x)offer(a,y,start,x,y+h,z+1);
     }
     if(d&&(!t||stack[t-1]<d)){left[t]=a;stack[t++]=d}
    }
   }
  }
 }
}

// A maximum-volume greedy packing within the region. Every unclaimed prism
// is contained in at least one queued candidate until it is claimed.
export function pack(solid,count){
 if(!count)return new Uint8Array();
 if(count===solid.length)return Uint8Array.of(0,0,0,WIDTH,CHUNK,CHUNK);
 const owner=new Int32Array(solid.length).fill(-1);
 const heap=[],seen=new Set(),out=[];
 function offer(x,y,z,X,Y,Z){
  if(x>=X||y>=Y||z>=Z)return;
  // Six base-128 digits are exact in a JS Number for these local bounds.
  const key=((x*128+y)*128+z)*2097152+(X*128+Y)*128+Z;
  if(seen.has(key))return;
  seen.add(key);
  const v=(X-x)*(Y-y)*(Z-z);
  let i=heap.length;
  while(i){
   const parent=(i-1)>>1;
   if(heap[parent].v>=v)break;
   heap[i]=heap[parent];i=parent;
  }
  heap[i]={x,y,z,X,Y,Z,v};
 }
 function pop(){
  const top=heap[0],last=heap.pop();
  if(heap.length){
   let i=0;
   while(2*i+1<heap.length){
    let c=2*i+1;
    if(c+1<heap.length&&heap[c+1].v>heap[c].v)c++;
    if(heap[c].v<=last.v)break;
    heap[i]=heap[c];i=c;
   }
   heap[i]=last;
  }
  return top;
 }
 candidates(solid,offer);
 let remaining=count;
 while(heap.length&&remaining){
  const {x,y,z,X,Y,Z,v}=pop();
  let hit=-1;
  scan:for(let j=y;j<Y;j++)for(let k=z;k<Z;k++){
   const p=offset(x,j,k);
   for(let q=p;q<p+X-x;q++)if(owner[q]>=0){hit=owner[q];break scan}
  }
  if(hit>=0){
   // A disjoint prism must lie beyond at least one of the six faces.
   const a=out[hit],b=out[hit+1],c=out[hit+2];
   offer(x,y,z,a,Y,Z);offer(a+out[hit+3],y,z,X,Y,Z);
   offer(x,y,z,X,b,Z);offer(x,b+out[hit+4],z,X,Y,Z);
   offer(x,y,z,X,Y,c);offer(x,y,c+out[hit+5],X,Y,Z);
   continue;
  }
  for(let j=y;j<Y;j++)for(let k=z;k<Z;k++){
   const p=offset(x,j,k);owner.fill(out.length,p,p+X-x);
  }
  out.push(x,y,z,X-x,Y-y,Z-z);
  remaining-=v;
 }
 if(remaining)throw Error('MIXEL coverage mismatch');
 return Uint8Array.from(out);
}

export function generateRegion(origin,height,radius){
 const solid=new Uint8Array(AREA*CHUNK);
 let count=0;
 function visit(x,y,z,size){
  const cx=(origin[0]+x+size/2)/PER_METER;
  const cy=(origin[1]+y+size/2)/PER_METER;
  const cz=(origin[2]+z+size/2)/PER_METER;
  const r=Math.sqrt(cx*cx+cy*cy+cz*cz);
  const delta=Math.sqrt(3)*(size-1)/(2*PER_METER);
  const uniform=height.classifyBall?.(cx,cy,cz,r,delta,radius);
  if(uniform===false)return false;
  if(uniform===true){
   for(let j=y;j<y+size;j++)for(let k=z;k<z+size;k++){
    const p=offset(x,j,k);solid.fill(1,p,p+size);
   }
   count+=size**3;
   return true;
  }
  if(size===5){
   const bits=new Uint32Array(4);
   let n=0;
   for(let j=0;j<5;j++)for(let k=0;k<5;k++)for(let i=0;i<5;i++){
    const a=(origin[0]+x+i+.5)/PER_METER;
    const b=(origin[1]+y+j+.5)/PER_METER;
    const c=(origin[2]+z+k+.5)/PER_METER;
    const d=Math.sqrt(a*a+b*b+c*c);
    if(d>=height.radius({x:a/d,y:b/d,z:c/d},radius))continue;
    const bit=i+5*k+25*j;
    bits[bit>>>5]|=1<<(bit&31);
    solid[offset(x+i,y+j,z+k)]=1;n++;
   }
   count+=n;
   return !n?false:n===125?true:bits;
  }
  const children=[],s=size/2;
  for(let i=0;i<8;i++)children.push(visit(x+(i&1)*s,y+((i>>1)&1)*s,z+(i>>2)*s,s));
  const first=children[0];
  return typeof first==='boolean'&&children.every(c=>c===first)?first:children;
 }
 const trees=[visit(0,0,0,CHUNK),visit(CHUNK,0,0,CHUNK)];
 return {trees,records:pack(solid,count),count};
}
