import test from 'node:test';
import assert from 'node:assert/strict';

import {PLANCK_LEVEL,PLANCKS_PER_SPAN,SPAN_LEVEL} from '../../src/engine/space/units.js';
import {CHUNK_LEVEL,CHUNK_SPANS,FILL_LEVEL,BoxelTerrain} from '../../src/engine/space/terrain.js';
import {TerrainHeight} from '../../src/engine/world/terrain-height.js';
import {PhysicsWorld} from '../../src/engine/physics/physics.js';

const flat=base=>({radius:(direction,b)=>b});
const surface={x:0,y:0,z:100};

// Find a small cube the surface crosses so tests stay fast at planck detail.
function crossingCube(terrain,level){
 const radius=terrain.height.radius({x:0,y:0,z:1},terrain.radius);
 const zPl=Math.floor(radius*PLANCKS_PER_SPAN);
 const edge=2**level;
 const x=-(edge>>1),y=-(edge>>1);
 let z=Math.floor((zPl-edge)/edge)*edge;
 for(let k=0;k<4;k++,z+=edge)
  if(terrain.classify(level,x,y,z)===-1)return {x,y,z};
 throw new Error('no crossing cube at level '+level);
}

test('a terrain chunk is a level-12 boxel of 4 spans and the finest surface boxel is 1 planck',()=>{
 assert.equal(CHUNK_LEVEL,12);
 assert.equal(CHUNK_LEVEL-SPAN_LEVEL,2);
 assert.equal(CHUNK_SPANS,4);
 assert.equal(FILL_LEVEL,PLANCK_LEVEL);
 assert.equal(FILL_LEVEL,0);
 assert.equal(SPAN_LEVEL,10);
 assert.equal(2**CHUNK_LEVEL,4096);
});

test('a crossing cube is filled with boxels down to level 0 and keeps solid below vacant',()=>{
 const sloped={radius:(direction,b)=>b+8*direction.x};
 const terrain=new BoxelTerrain({radius:100,height:sloped,reachSpans:8});
 const cube=crossingCube(terrain,4);
 terrain.fillCube(4,cube.x,cube.y,cube.z);
 const boxes=terrain.boxels();
 assert.ok(boxes.length>0);
 const levels=new Set(boxes.map(b=>b.level));
 assert.equal(levels.has(0),true);
 for(const b of boxes){
  assert.equal(b.max[0]-b.min[0],2**b.level/PLANCKS_PER_SPAN);
  assert.equal(b.max[1]-b.min[1],2**b.level/PLANCKS_PER_SPAN);
  assert.equal(b.max[2]-b.min[2],2**b.level/PLANCKS_PER_SPAN);
  assert.ok(Number.isInteger(b.level)&&b.level>=0);
  assert.equal(Number.isInteger(b.x),true);
 }
 const inside=(p)=>boxes.some(b=>p.z>b.min[2]&&p.z<b.max[2]&&
  p.x>b.min[0]&&p.x<b.max[0]&&p.y>b.min[1]&&p.y<b.max[1]);
 const x=(cube.x+7.5)/PLANCKS_PER_SPAN,y=(cube.y+7.5)/PLANCKS_PER_SPAN;
 for(const z of [cube.z/PLANCKS_PER_SPAN,cube.z/PLANCKS_PER_SPAN+14/PLANCKS_PER_SPAN]){
  const p={x,y,z:z+0.5/PLANCKS_PER_SPAN};
  const d=Math.hypot(p.x,p.y,p.z);
  const surfaceAt=terrain.height.radius({x:p.x/d,y:p.y/d,z:p.z/d},terrain.radius);
  assert.equal(inside(p),d<surfaceAt,'point '+p.z);
 }
});

test('full chunks below the surface are single boxels and merge upward',()=>{
 const terrain=new BoxelTerrain({radius:100,height:{radius:(direction,b)=>b+20},reachSpans:12});
 for(const ox of [0,4096])for(const oy of [0,4096])for(const oz of [0,4096])
  terrain.fillCube(12,ox,oy,oz);
 const boxes=terrain.boxels();
 assert.equal(boxes.length,1);
 assert.ok(boxes[0].level>CHUNK_LEVEL);
});

test('a sloped surface puts level-0 boxels at the surface and larger boxels below',()=>{
 const height={radius:(direction,b)=>b+8*direction.x};
 const terrain=new BoxelTerrain({radius:100,height,reachSpans:12});
 const cube=crossingCube(terrain,5);
 terrain.fillCube(5,cube.x,cube.y,cube.z);
 const boxes=terrain.boxels();
 const levels=new Set(boxes.map(b=>b.level));
 assert.equal(levels.has(0),true);
 assert.ok([...levels].some(level=>level>=2));
 const detail=boxes.find(b=>b.level===0);
 assert.equal(detail.max[0]-detail.min[0],1/PLANCKS_PER_SPAN);
 const inside=(p)=>boxes.some(b=>p.z>b.min[2]&&p.z<b.max[2]&&
  p.x>b.min[0]&&p.x<b.max[0]&&p.y>b.min[1]&&p.y<b.max[1]);
 const insidePoint=(x,y,z)=>{
  // Match the heightmap test: a planck is solid when its centre is below the surface.
  const p={x,y,z};
  const d=Math.hypot(p.x,p.y,p.z);
  const surfaceAt=height.radius({x:p.x/d,y:p.y/d,z:p.z/d},terrain.radius);
  return d<surfaceAt;
 };
 for(const p of [
  {x:cube.x/PLANCKS_PER_SPAN+.001,y:cube.y/PLANCKS_PER_SPAN+.001,z:(cube.z+1.5)/PLANCKS_PER_SPAN},
  {x:cube.x/PLANCKS_PER_SPAN+.001,y:cube.y/PLANCKS_PER_SPAN+.001,z:(cube.z+30-1.5)/PLANCKS_PER_SPAN}
 ])assert.equal(inside(p),insidePoint(p.x,p.y,p.z),'planck at '+p.z);
 const top=terrain.groundRadius({x:(cube.x+2)/PLANCKS_PER_SPAN,y:(cube.y+2)/PLANCKS_PER_SPAN,z:100});
 assert.ok(top>99&&top<102,'ground radius '+top);
});

test('the ground radius is the top of the solid boxels along the ray',()=>{
 const terrain=new BoxelTerrain({radius:100,height:flat(),reachSpans:8});
 const cube=crossingCube(terrain,4);
 terrain.fillCube(4,cube.x,cube.y,cube.z);
 const top=terrain.groundRadius({x:0.001,y:0.001,z:100});
 assert.ok(Math.abs(top-100)<.6,'ground radius '+top);
});

test('spheres and capsules are clear only when they do not overlap solid boxels',()=>{
 const terrain=new BoxelTerrain({radius:100,height:flat(),reachSpans:8});
 const cube=crossingCube(terrain,4);
 terrain.fillCube(4,cube.x,cube.y,cube.z);
 // Top face of the solid boxel is the plane z = 100.
 assert.equal(terrain.clearSphere({x:0,y:0,z:100.5},.3),true);
 assert.equal(terrain.clearSphere({x:0,y:0,z:100.2},.3),false);
 assert.equal(terrain.clearSphere({x:0,y:0,z:99.9},.3),false);
 // Capsule of half-height .55 and radius .35 resting on the boxel top.
 assert.equal(terrain.clearCapsule({x:0,y:0,z:100.9},.55,.35),true);
 assert.equal(terrain.clearCapsule({x:0,y:0,z:100.8},.55,.35),false);
 assert.equal(terrain.clearCapsule({x:0,y:0,z:99.9},.55,.35),false);
});

test('the real terrain seed fills heightmap boxels down to level 0',()=>{
 const radius=256*Math.sqrt(10+2*Math.sqrt(5))/4;
 const height=new TerrainHeight('QuiverGL',radius);
 const terrain=new BoxelTerrain({radius,height,reachSpans:16});
 const cube=crossingCube(terrain,6);
 terrain.fillCube(6,cube.x,cube.y,cube.z);
 const boxes=terrain.boxels();
 const levels=new Set(boxes.map(b=>b.level));
 assert.equal(levels.has(0),true);
 assert.ok([...levels].some(level=>level>=4));
 const inside=(p)=>boxes.some(b=>p.z>b.min[2]&&p.z<b.max[2]&&
  p.x>b.min[0]&&p.x<b.max[0]&&p.y>b.min[1]&&p.y<b.max[1]);
 const p={x:(cube.x+32.5)/PLANCKS_PER_SPAN,y:(cube.y+32.5)/PLANCKS_PER_SPAN,z:(cube.z+1.5)/PLANCKS_PER_SPAN};
 const d=Math.hypot(p.x,p.y,p.z);
 assert.equal(inside(p),d<height.radius({x:p.x/d,y:p.y/d,z:p.z/d},radius));
 const top=terrain.groundRadius({x:(cube.x+32)/PLANCKS_PER_SPAN,y:(cube.y+32)/PLANCKS_PER_SPAN,z:height.radius({x:0,y:0,z:1},radius)});
 assert.ok(top>radius*(1-.27)&&top<radius*(1+.27));
});

test('Box3D holds a dynamic box on the static boxel boxes',async()=>{
 const physics=await new PhysicsWorld().init();
 const terrain=new BoxelTerrain({radius:100,height:flat(),reachSpans:8});
 const cube=crossingCube(terrain,4);
 terrain.fillCube(4,cube.x,cube.y,cube.z);
 physics.setPlanetGravity({x:0,y:0,z:103});
 physics.syncStatic(terrain,{min:[-5,-5,95],max:[5,5,105]},terrain);
 assert.ok(physics.staticBodies.size>0);
 const body=physics.world.createBody({type:'dynamic',position:{x:0,y:0,z:103}});
 body.createBox({halfExtents:{x:.004,y:.004,z:.004},density:1,friction:.5});
 for(let i=0;i<180;i++)physics.world.step(1/60,4);
 const p=body.getPosition();
 // Boxel top is z = 100; the 0.004 half-height box rests at z = 100.004.
 assert.ok(Math.abs(p.z-100.004)<.02,'box rest z '+p.z);
});
