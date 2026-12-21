// Render encoding of the existing two 40^3 octree roots in each packing
// region. The same 40/20/10/5 subdivision and 5^3 Planck bricks are used.
// Zero is vacant; high-bit entries name a MIXEL; other entries address
// eight children or a 125-Planck brick. No new world occupancy is created.
const OCCUPIED=0x80000000;
export function buildRegionTree(records){
 const nodes=[0,0];
 let owner=0;
 const allocate=(n,value)=>{
  const at=nodes.length;
  for(let i=0;i<n;i++)nodes.push(value);
  return at;
 };
 function paint(index,x,y,z,size,r,value){
  const X=x+size,Y=y+size,Z=z+size;
  if(r[0]>=X||r[1]>=Y||r[2]>=Z||r[3]<=x||r[4]<=y||r[5]<=z)return;
  if(r[0]<=x&&r[1]<=y&&r[2]<=z&&r[3]>=X&&r[4]>=Y&&r[5]>=Z){nodes[index]=value;return}
  const prior=nodes[index];
  let at;
  if(prior===0||(prior&OCCUPIED)){
   at=allocate(size===5?125:8,prior);nodes[index]=at+1;
  }else at=prior-1;
  if(size===5){
   for(let j=Math.max(y,r[1]);j<Math.min(Y,r[4]);j++)
    for(let k=Math.max(z,r[2]);k<Math.min(Z,r[5]);k++)
     for(let i=Math.max(x,r[0]);i<Math.min(X,r[3]);i++)
      nodes[at+(i-x)+5*(k-z)+25*(j-y)]=value;
   return;
  }
  const half=size/2;
  for(let c=0;c<8;c++)paint(at+c,x+(c&1)*half,y+((c>>1)&1)*half,z+(c>>2)*half,half,r,value);
  const v=nodes[at];
  if((v===0||(v&OCCUPIED))&&nodes.slice(at,at+8).every(n=>n===v))nodes[index]=v;
 }
 for(const r of records){
  const rect=[r[0],r[1],r[2],r[0]+r[3],r[1]+r[4],r[2]+r[5]];
  const value=(OCCUPIED|++owner)>>>0;
  paint(0,0,0,0,40,rect,value);paint(1,40,0,0,40,rect,value);
 }
 return Uint32Array.from(nodes);
}
// Mix every address digit before taking the hash bucket. Using the low
// bits alone aliases adjacent Z/Y chunks into the same probe chains.
export function addressBucket(key,mask){
 let h=key>>>0;
 h=Math.imul(h^(h>>>16),0x7feb352d);h=Math.imul(h^(h>>>15),0x846ca68b);
 return (h^(h>>>16))&mask;
}
