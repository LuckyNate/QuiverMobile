import {edgeTable,triTable} from 'three/addons/objects/MarchingCubes.js';
import {WIDTH,CHUNK} from '../space/mixel.js';
import {PERIOD,tileId,wrap} from '../space/sandbox.js';

const corners=[[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]];
// Ordered cube faces and the edges that bound them.
const faces=[
 [[0,1,2,3],[0,1,2,3]],[[4,5,6,7],[4,5,6,7]],
 [[0,1,5,4],[0,9,4,8]],[[3,2,6,7],[2,10,6,11]],
 [[0,3,7,4],[3,11,7,8]],[[1,2,6,5],[1,10,5,9]]
];
const edges=[[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];

// Render-only marching cubes over the union of wet MIXELs. Two Plancks
// of shared samples are used around the patch so both the interpolated
// surface and its gradient agree with adjacent tiles, including at wrap.
export function waterSurface(tile,water,records){
 const x0=tile.i*WIDTH,z0=tile.k*CHUNK,spanX=WIDTH+4,spanZ=CHUNK+4,row=spanX,plane=spanX*spanZ;
 const bed=new Int16Array(plane);
 let low=0,high=0;
 for(let z=-2;z<=CHUNK+1;z++)for(let x=-2;x<=WIDTH+1;x++){
  const h=x>=0&&x<WIDTH&&z>=0&&z<CHUNK?tile.heights[x+WIDTH*z]:water.floor(x0+x,z0+z);
  bed[x+2+(z+2)*row]=h;low=Math.min(low,h);
 }
 for(const {y,h} of records){low=Math.min(low,y);high=Math.max(high,y+h)}
 // A surface can extend into this tile even when its own occupancy is dry.
 for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
  const changes=water.byTile.get(tileId(tile.i+i,tile.k+j));
  if(!changes)continue;
  for(const {x,y,z,amount} of changes.values()){
   if(amount<=1e-7)continue;
   const u=wrap(x-x0+PERIOD/2,PERIOD)-PERIOD/2,v=wrap(z-z0+PERIOD/2,PERIOD)-PERIOD/2;
   if(u< -2||u>WIDTH+1||v< -2||v>CHUNK+1)continue;
   low=Math.min(low,y);high=Math.max(high,y+1);
  }
 }
 const bottom=low-2,top=high+1,field=new Uint8Array(plane*(top-bottom+1));
 const at=(x,y,z)=>x+2+(z+2)*row+(y-bottom)*plane;
 // Interior occupancy comes directly from the volume-first packing.
 for(const {x,y,z,w,h,l} of records)for(let j=y;j<y+h;j++)for(let k=z;k<z+l;k++){
  const p=at(x,j,k);field.fill(1,p,p+w);
 }
 // Never treat the tile border as a dry boundary. Query the same
 // authoritative wetness for every halo sample regardless of streaming.
 for(let z=-2;z<=CHUNK+1;z++)for(let x=-2;x<=WIDTH+1;x++){
  if(x>=0&&x<WIDTH&&z>=0&&z<CHUNK)continue;
  const h=bed[x+2+(z+2)*row];
  for(let y=Math.max(bottom,h);y<=top;y++)
   field[at(x,y,z)]=Number(water.occupied(x0+x,y,z0+z,h));
 }

 const positions=[],normals=[],indices=[],cache=new Map();
 const offsets=corners.map(([x,y,z])=>x+y*plane+z*row);
 const ids=new Int32Array(12);
 function vertex(edge,x,y,z,q){
  const [a,b]=edges[edge],A=corners[a],B=corners[b],axis=A.findIndex((v,i)=>v!==B[i]);
  const p=q+offsets[a],r=q+offsets[b],key=Math.min(p,r)*3+axis;
  let index=cache.get(key);
  if(index!==undefined)return index;
  index=positions.length/3;
  positions.push(x+.5+(A[0]+B[0])*.5,y+.5+(A[1]+B[1])*.5,z+.5+(A[2]+B[2])*.5);
  // The derivative points outward, from wet to dry. The same two
  // endpoint gradients are interpolated even on another tile's mesh.
  let gx=field[p-1]-field[p+1]+field[r-1]-field[r+1];
  let gy=field[p-plane]-field[p+plane]+field[r-plane]-field[r+plane];
  let gz=field[p-row]-field[p+row]+field[r-row]-field[r+row];
  let len=Math.hypot(gx,gy,gz);
  if(!len){
   const direction=field[p]-field[r];
   gx=direction*(B[0]-A[0]);gy=direction*(B[1]-A[1]);gz=direction*(B[2]-A[2]);
   len=1;
  }
  normals.push(gx/len,gy/len,gz/len);cache.set(key,index);
  return index;
 }
 // Cubes span sample centers, so the outermost cubes cross the integer
 // tile plane. Clip their triangles to that plane on both tiles, avoiding
 // half-cell gaps at either the neighboring exact mesh or the far mesh.
 function clip(poly,axis,limit,sign){
  const out=[];
  for(let i=0;i<poly.length;i++){
   const a=poly[i],b=poly[(i+1)%poly.length],p=(a[axis]-limit)*sign,q=(b[axis]-limit)*sign;
   if(p>=0)out.push(a);
   if((p>=0)!==(q>=0)){
    const t=p/(p-q);if(t>0&&t<1){const v=a.map((n,j)=>n+(b[j]-n)*t);v[axis]=limit;out.push(v)}
   }
  }
  return out;
 }
 function boundaryTriangle(a,b,c){
  let poly=[a,b,c].map(i=>[...positions.slice(i*3,i*3+3),...normals.slice(i*3,i*3+3)]);
  for(const [axis,limit,sign] of [[0,0,1],[0,WIDTH,-1],[2,0,1],[2,CHUNK,-1]]){
   poly=clip(poly,axis,limit,sign);if(poly.length<3)return;
  }
  // A triangle lying exactly in a tile boundary has one owner.
  if(poly.every(v=>v[0]===WIDTH)||poly.every(v=>v[2]===CHUNK))return;
  const start=positions.length/3;
  for(const v of poly){
   const n=Math.hypot(v[3],v[4],v[5])||1;
   positions.push(v[0],v[1],v[2]);normals.push(v[3]/n,v[4]/n,v[5]/n);
  }
  for(let i=1;i+1<poly.length;i++){
   const [a,b,c]=[poly[0],poly[i],poly[i+1]];
   const u=b.map((v,j)=>v-a[j]),v=c.map((n,j)=>n-a[j]);
   if(Math.hypot(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0])>1e-10)
    indices.push(start,start+i,start+i+1);
  }
 }
 function triangle(a,b,c,border){
  const A=a*3,B=b*3,C=c*3;
  const ux=positions[B]-positions[A],uy=positions[B+1]-positions[A+1],uz=positions[B+2]-positions[A+2];
  const vx=positions[C]-positions[A],vy=positions[C+1]-positions[A+1],vz=positions[C+2]-positions[A+2];
  if((uy*vz-uz*vy)*(normals[A]+normals[B]+normals[C])+
     (uz*vx-ux*vz)*(normals[A+1]+normals[B+1]+normals[C+1])+
     (ux*vy-uy*vx)*(normals[A+2]+normals[B+2]+normals[C+2])<0)[b,c]=[c,b];
  if(border)boundaryTriangle(a,b,c);else indices.push(a,b,c);
 }
 // Resolve checkerboard faces identically on either side: diagonal
 // wet samples remain separate on that face. The conventional MC table
 // alone can choose different connections in neighboring cubes.
 function ambiguous(code,bits,border){
  const graph=Array.from({length:12},()=>[]);
  const join=(a,b)=>{graph[a].push(b);graph[b].push(a)};
  for(const [vertices,sides] of faces){
   const cross=sides.filter(e=>bits&(1<<e));
   if(cross.length===2)join(cross[0],cross[1]);
   else if(cross.length===4)for(let i=0;i<4;i++){
    if(!(code&(1<<vertices[i])))join(sides[(i+3)%4],sides[i]);
   }
  }
  const seen=new Set();
  for(let e=0;e<12;e++){
   if(!(bits&(1<<e))||seen.has(e))continue;
   const loop=[];
   let p=e,prev=-1;
   do{
    seen.add(p);loop.push(ids[p]);
    const next=graph[p].find(v=>v!==prev);prev=p;p=next;
   }while(p!==undefined&&!seen.has(p));
   if(loop.length===3){triangle(...loop,border);continue}
   if(loop.length<3)continue;
   const middle=positions.length/3;
   const pos=[0,0,0],normal=[0,0,0];
   for(const v of loop)for(let j=0;j<3;j++){pos[j]+=positions[v*3+j];normal[j]+=normals[v*3+j]}
   const len=Math.hypot(...normal);
   if(len)for(let j=0;j<3;j++)normal[j]/=len;
   else for(let j=0;j<3;j++)normal[j]=normals[loop[0]*3+j];
   positions.push(...pos.map(v=>v/loop.length));normals.push(...normal);
   for(let i=0;i<loop.length;i++)triangle(middle,loop[i],loop[(i+1)%loop.length],border);
  }
 }
 // Coalesce exactly flat MC surface cells into rectangles. This
 // preserves the isosurface and its normals without tessellating entire
 // quiet bodies of water into thousands of little triangles.
 const flatWidth=WIDTH+1,flatHeight=CHUNK+1,flat=new Int8Array(flatWidth*flatHeight);
 function planeRect(x,z,w,l,y,sign){
  const X=Math.min(WIDTH,x+w+.5),Z=Math.min(CHUNK,z+l+.5);
  x=Math.max(0,x+.5);z=Math.max(0,z+.5);
  const a=positions.length/3;
  positions.push(x,y,z,x,y,Z,X,y,Z,X,y,z);
  for(let i=0;i<4;i++)normals.push(0,sign,0);
  if(sign>0)indices.push(a,a+1,a+2,a,a+2,a+3);
  else indices.push(a,a+2,a+1,a,a+3,a+2);
 }
 for(let y=low-1;y<high;y++){
  flat.fill(0);
  for(let z=-1;z<CHUNK;z++)for(let x=-1;x<WIDTH;x++){
   const q=at(x,y,z);
   let code=0,air=false;
   for(let i=0;i<8;i++)if(!field[q+offsets[i]]){
    code|=1<<i;
    const [dx,dy,dz]=corners[i];
    if(y+dy>=bed[x+dx+2+(z+dz+2)*row])air=true;
   }
   const bits=edgeTable[code];
   // A boundary wholly surrounded by terrain cannot be seen.
   if(!bits||!air)continue;
   if(code===204||code===51){
    const sign=code===204?1:-1;
    let planar=true;
    // Check endpoint gradients so merging never removes rounded lighting.
    for(let i=0;i<8;i++){
     const p=q+offsets[i];
     if(field[p-1]!==field[p+1]||field[p-row]!==field[p+row]){planar=false;break}
    }
    if(planar){flat[x+1+(z+1)*flatWidth]=sign;continue}
   }
   for(let e=0;e<12;e++)if(bits&(1<<e))ids[e]=vertex(e,x,y,z,q);
   const border=x<0||x===WIDTH-1||z<0||z===CHUNK-1;
   if(faces.some(([,sides])=>sides.every(e=>bits&(1<<e))))ambiguous(code,bits,border);
   else for(let p=code*16;triTable[p]!==-1;p+=3){
    triangle(ids[triTable[p]],ids[triTable[p+1]],ids[triTable[p+2]],border);
   }

  }
  for(let z=0;z<flatHeight;z++)for(let x=0;x<flatWidth;x++){
   const p=x+z*flatWidth,sign=flat[p];if(!sign)continue;
   let w=1,l=1;
   while(x+w<flatWidth&&flat[p+w]===sign)w++;
   extend:while(z+l<flatHeight){
    for(let i=0;i<w;i++)if(flat[p+l*flatWidth+i]!==sign)break extend;
    l++;
   }
   for(let j=0;j<l;j++)flat.fill(0,p+j*flatWidth,p+j*flatWidth+w);
   planeRect(x-1,z-1,w,l,y+1,sign);
  }
 }
 return {positions:Float32Array.from(positions),normals:Float32Array.from(normals),indices};
}
