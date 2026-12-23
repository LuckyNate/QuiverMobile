import test from 'node:test';
import assert from 'node:assert/strict';
import {Fluid,MAX_ACTIVE} from '../../src/engine/space/water-fluid.js';
import {waterAddress} from '../../src/engine/space/sandbox.js';

// A support-only fake GPU isolates boundary, wake and sleep bookkeeping from SPH
// forces. It cancels gravity so particles stay where the CPU placed them.
const supported={solve(particles){
 const a=new Float32Array(particles.length*4);
 for(let i=0;i<particles.length;i++)a[i*4+1]=98.1;
 return a;
}};
const deepest={x:8175,z:8775,feet:-25,radius:2.5,vx:0,vy:0,vz:0};
const cellCounts=particles=>{
 const counts=new Map();
 for(const p of particles){
  const key=waterAddress(Math.floor(p.x),Math.floor(p.y),Math.floor(p.z));
  counts.set(key,(counts.get(key)??0)+1);
 }
 return counts;
};
const particle=(x,y,z)=>({x,y,z,px:x,py:y,pz:z,vx:0,vy:0,vz:0,d:0,n:0,ax:0,ay:0,az:0,calm:0});

test('player boundary pushes water out radially instead of stacking it in one cell',()=>{
 const fluid=new Fluid();
 fluid.boundary(deepest);
 assert.ok(fluid.particles.length>300&&fluid.particles.length<400,'one particle per displaced Planck');
 const counts=cellCounts(fluid.particles);
 assert.ok(counts.size>200,'particles spread over the body surface');
 assert.ok(Math.max(...counts.values())<=2,'no cell receives a stack of displaced particles');
});

test('a stationary player in deep water stabilizes instead of waking the ocean',()=>{
 const fluid=new Fluid();fluid.gpu=supported;
 const samples=[];
 for(let i=0;i<8;i++){
  fluid.advance(.125,deepest);
  const counts=cellCounts(fluid.particles);
  samples.push([fluid.particles.length,Math.max(...counts.values())]);
 }
 assert.ok(samples[0][0]<1000,'initial displacement stays bounded');
 for(const [count,max] of samples)assert.ok(count<1000,'active set does not run away: '+count);
 for(const [,max] of samples)assert.ok(max<=2,'water does not collapse into a cell stack');
 assert.equal(fluid.sample(8175,-20,8775),0,'the player volume is dry while occupied');
});

test('water at the surface stays bounded instead of waking ring after ring',()=>{
 const fluid=new Fluid();fluid.gpu=supported;
 const surface={x:8175,z:8775,feet:-3,radius:2.5,vx:0,vy:0,vz:0};
 for(let i=0;i<8;i++){
  fluid.advance(.125,surface);
  assert.ok(fluid.particles.length<=200,'surface wake stays local: '+fluid.particles.length);
 }
 assert.equal(fluid.sample(8175,-2,8775),0,'the surface body volume is dry while occupied');
});

test('leaving water restores the baseline cells immediately',()=>{
 const fluid=new Fluid();fluid.gpu=supported;
 fluid.advance(.125,deepest);
 assert.equal(fluid.sample(8175,-20,8775),0);
 fluid.advance(.025,null);
 assert.equal(fluid.sample(8175,-20,8775),1,'old body cell refills from the implicit ocean');
});

test('implicit particles occupy only cells held by active water or the player',()=>{
 const fluid=new Fluid();
 const p=particle(8175.5,-25.5,8775.5);
 fluid.activate(p);
 fluid.rebuild(0,false);
 const start=waterAddress(8175,-26,8775);
 assert.equal(fluid.removed.has(start),true);
 assert.ok(Math.abs(fluid.centreDensity(8175,-26,8775,start)[0]-fluid.rest(8175,-26,8775,start)[0])<1e-6,
  'an active particle at the cell centre exactly replaces its implicit particle');
 p.x+=1;p.px+=1;
 fluid.rebuild(0,false);
 assert.equal(fluid.removed.has(start),false,'the vacated cell returns to the implicit ocean');
 assert.equal(fluid.removed.has(waterAddress(8176,-26,8775)),true);
});

test('a calm particle returns to the implicit ocean and clears its deviation',()=>{
 const fluid=new Fluid();fluid.gpu=supported;
 const p=particle(8175.5,-25.5,8775.5);
 fluid.activate(p);
 for(let i=0;i<40;i++)fluid.advance(.025,null);
 assert.equal(fluid.particles.length,0,'calm water sleeps');
 assert.equal(fluid.removed.size,0,'sleeping releases its occupied cell');
 assert.equal(fluid.sample(8175,-26,8775),1);
});

test('active water has a hard particle cap',()=>{
 const fluid=new Fluid();
 fluid.particles.length=MAX_ACTIVE;
 assert.equal(fluid.activate(particle(0.5,-1.5,0.5)),false);
 assert.equal(fluid.particles.length,MAX_ACTIVE);
});
