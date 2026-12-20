import test from 'node:test';
import assert from 'node:assert/strict';

import {PLANCKS_PER_SPAN,SPAN_LEVEL} from '../../src/engine/space/units.js';
import {CHUNK_LEVEL,CHUNK_METRES,DETAIL_LEVEL,DETAIL_METRES,PLANCKS_PER_METRE,BoxelTerrain} from '../../src/engine/space/terrain.js';
import {TerrainHeight} from '../../src/engine/world/terrain-height.js';
import {PhysicsWorld} from '../../src/engine/physics/physics.js';

const flat=base=>({radius:(direction,b)=>b});
const surface={x:0,y:0,z:100};

test('a terrain chunk is a level-12 boxel of 4 m and surface detail is one span (1 m)',()=>{
 assert.equal(CHUNK_LEVEL,12);
 assert.equal(CHUNK_LEVEL-SPAN_LEVEL,2);
 assert.equal(CHUNK_METRES,4);
 assert.equal(DETAIL_LEVEL,SPAN_LEVEL);
 assert.equal(DETAIL_METRES,1);
 assert.equal(PLANCKS_PER_METRE,PLANCKS_PER_SPAN);
 assert.equal(2**CHUNK_LEVEL,4096);
 assert.equal(2**DETAIL_LEVEL,1024);
});

test('chunks around the player fill solid boxels from the terrain surface',()=>{
 const terrain=new BoxelTerrain({radius:100,height:flat(),reachMetres:8});
 assert.equal(terrain.update(surface),true);
 assert.equal(terrain.update(surface),false);
 const boxes=terrain.boxels();
 assert.ok(boxes.length>0);
 for(const b of boxes){
  assert.equal(b.max[0]-b.min[0],2**b.level/PLANCKS_PER_METRE);
  assert.equal(b.max[1]-b.min[1],2**b.level/PLANCKS_PER_METRE);
  assert.equal(b.max[2]-b.min[2],2**b.level/PLANCKS_PER_METRE);
  assert.ok(b.level>=DETAIL_LEVEL);
  assert.equal(Number.isInteger(b.x),true);
 }
 // Inside the solid planet.
 assert.equal(terrain.groundRadius({x:0,y:0,z:0}).toFixed(6),'0.000000');
 assert.ok(terrain.query({min:[-1,-1,98],max:[1,1,101]}).length>0);
 const solid=terrain.query({min:[-2,-2,96],max:[2,2,98]});
 assert.ok(solid.length>0);
 assert.equal(solid[0].shape,'box');
 assert.equal(solid.every(entry=>entry.kind==='static'),true);
});

test('flat solid chunks merge into boxels larger than one 4 m chunk',()=>{
 const terrain=new BoxelTerrain({radius:100,height:flat(),reachMetres:12});
 terrain.update(surface);
 const levels=new Set(terrain.boxels().map(b=>b.level));
 assert.equal(levels.has(CHUNK_LEVEL),true);
 assert.ok([...levels].some(level=>level>CHUNK_LEVEL));
});

test('a chunk near the surface refines into 1 m boxels for the difference',()=>{
 // A sloped surface: radius grows with z. The north-pole chunks then straddle
 // the surface and refine to 1 m boxels instead of one 4 m cube.
 const height={radius:(direction,b)=>b+4*direction.z};
 const terrain=new BoxelTerrain({radius:100,height,reachMetres:12});
 terrain.update({x:0,y:0,z:104});
 const boxes=terrain.boxels();
 const levels=new Set(boxes.map(b=>b.level));
 assert.equal(levels.has(DETAIL_LEVEL),true);
 const detail=boxes.find(b=>b.level===DETAIL_LEVEL);
 assert.equal(detail.max[0]-detail.min[0],1);
 assert.equal(detail.max[1]-detail.min[1],1);
 assert.equal(detail.max[2]-detail.min[2],1);
 // The surface sits at z = 104 over the pole: 1 m boxels fill up to z = 104.
 assert.ok(Math.abs(terrain.groundRadius({x:0.5,y:0.5,z:103})-104)<.01);
});

test('the ground radius is the top of the solid boxels along the ray',()=>{
 const terrain=new BoxelTerrain({radius:100,height:flat(),reachMetres:8});
 terrain.update(surface);
 // The chunk holding z=100 ends at the plane z=100.
 const top=terrain.groundRadius({x:0.5,y:0.5,z:100});
 assert.ok(Math.abs(top-100)<.01,'ground radius '+top);
});

test('spheres and capsules are clear only when they do not overlap solid boxels',()=>{
 const terrain=new BoxelTerrain({radius:100,height:flat(),reachMetres:8});
 terrain.update(surface);
 // Top face of the solid boxel is the plane z = 100.
 assert.equal(terrain.clearSphere({x:0,y:0,z:100.5},.3),true);
 assert.equal(terrain.clearSphere({x:0,y:0,z:100.2},.3),false);
 assert.equal(terrain.clearSphere({x:0,y:0,z:99.5},.3),false);
 // Capsule of half-height .55 and radius .35 resting on the boxel top.
 assert.equal(terrain.clearCapsule({x:0,y:0,z:100.9},.55,.35),true);
 assert.equal(terrain.clearCapsule({x:0,y:0,z:100.8},.55,.35),false);
 assert.equal(terrain.clearCapsule({x:0,y:0,z:99},.55,.35),false);
});

test('chunks stream out as the player moves and rebuild the same when the player returns',()=>{
 const terrain=new BoxelTerrain({radius:100,height:flat(),reachMetres:8});
 terrain.update(surface);
 const first=terrain.boxels().map(b=>b.id).sort();
 const away={x:0,y:100,z:0};
 assert.equal(terrain.update(away),true);
 assert.equal(terrain.query({min:[-3,-3,97],max:[3,3,103]}).length,0);
 assert.ok(terrain.query({min:[-3,97,-3],max:[3,103,3]}).length>0);
 terrain.update(surface);
 const second=terrain.boxels().map(b=>b.id).sort();
 assert.deepEqual(second,first);
});

test('the real terrain seed fills 1 m surface boxels and larger merged boxels',()=>{
 const radius=256*Math.sqrt(10+2*Math.sqrt(5))/4;
 const height=new TerrainHeight('QuiverGL',radius);
 const terrain=new BoxelTerrain({radius,height,reachMetres:16});
 const heightAt=height.radius({x:0,y:0,z:1},radius);
 terrain.update({x:0,y:0,z:heightAt});
 const levels=new Set(terrain.boxels().map(b=>b.level));
 assert.equal(levels.has(DETAIL_LEVEL),true);
 assert.ok([...levels].some(level=>level>CHUNK_LEVEL));
 const top=terrain.groundRadius({x:0,y:0,z:heightAt});
 assert.ok(top>radius*(1-.27)&&top<radius*(1+.27));
});

test('Box3D holds a dynamic box on the static boxel boxes',async()=>{
 const physics=await new PhysicsWorld().init();
 const terrain=new BoxelTerrain({radius:100,height:flat(),reachMetres:8});
 terrain.update(surface);
 physics.setPlanetGravity({x:0,y:0,z:103});
 physics.syncStatic(terrain,{min:[-5,-5,95],max:[5,5,105]},terrain);
 assert.ok(physics.staticBodies.size>0);
 const body=physics.world.createBody({type:'dynamic',position:{x:0,y:0,z:103}});
 body.createBox({halfExtents:{x:.3,y:.3,z:.3},density:1,friction:.5});
 for(let i=0;i<180;i++)physics.world.step(1/60,4);
 const p=body.getPosition();
 // Boxel top is z = 100; the 0.3 half-height box rests at z = 100.3.
 assert.ok(Math.abs(p.z-100.3)<.02,'box rest z '+p.z);
});
