import test from 'node:test';
import assert from 'node:assert/strict';
import {Water,waterAddress} from '../../src/engine/space/sandbox.js';
import {AREA} from '../../src/engine/space/mixel.js';

class FakeWorker {
 constructor(){this.posted=[];this.onmessage=null;this.onerror=null}
 postMessage(data){this.posted.push(data)}
}

test('water ticks coalesce and drop stale backlog when the worker is slow',()=>{
 const worker=new FakeWorker(),water=new Water(()=>-100,worker);
 const body={x:1,z:1,feet:-2,radius:2.5,vx:0,vy:0,vz:0};
 water.advance(.02,body);
 assert.equal(worker.posted.length,0);
 water.advance(.02,body);
 assert.equal(worker.posted.length,1);
 assert.ok(Math.abs(worker.posted[0].dt-.04)<1e-9);
 assert.equal(water.pending,0);
 water.advance(.2,body);
 assert.equal(worker.posted.length,1,'one request stays in flight');
 worker.onmessage({data:new Float64Array(0)});
 assert.equal(worker.posted.length,2);
 assert.equal(worker.posted[1].dt,.05,'backlog is capped at 50 ms');
 assert.equal(water.pending,0);
});

test('worker deviations pack wet Plancks into the tile and restore the surface',()=>{
 const worker=new FakeWorker(),water=new Water(()=>-10,worker);
 const tile={i:0,k:0,heights:new Int16Array(AREA).fill(-10)};
 let packed=water.pack(tile);
 assert.equal(packed.occupied(5,-5,5),true,'seeded water is wet');
 assert.equal(packed.occupied(5,0,5),false,'space above sea level is dry');
 assert.equal(packed.occupied(5,-11,5),false,'space below the bed is dry');
 const key=waterAddress(5,0,5);
 worker.onmessage({data:Float64Array.of(key,1)});
 assert.equal(water.dirty.has(0),true,'wetness change invalidates the tile');
 assert.equal(water.occupied(5,0,5),true);
 packed=water.pack(tile);
 assert.equal(packed.occupied(5,0,5),true,'worker water is packed as an upper MIXEL layer');
 assert.equal(packed.occupied(5,-5,5),true);
 water.dirty.clear();
 worker.onmessage({data:Float64Array.of(key,0)});
 assert.equal(water.occupied(5,0,5),false);
 assert.equal(water.dirty.has(0),true);
});
