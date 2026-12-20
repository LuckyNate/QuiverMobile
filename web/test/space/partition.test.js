import test from 'node:test';
import assert from 'node:assert/strict';

import {
 PLANCKS_PER_SPAN,SPANS_PER_KILOSPAN,PLANCKS_PER_KILOSPAN,
 SPAN_LEVEL,KILOSPAN_LEVEL,
 planckToSpan,spanToPlanck,spanToKilospan,kilospanToSpan
} from '../../src/engine/space/units.js';
import {
 boxelEdge,alignBoxel,boxelParent,boxelChild,boxelInside,boxelExtent,boxelKey
} from '../../src/engine/space/boxel.js';
import {Occupancy,VACANT} from '../../src/engine/space/occupancy.js';

const span=(x=0,y=0,z=0)=>({level:SPAN_LEVEL,x,y,z});

test('1024 planck is one span and 1024 span is one kilospan',()=>{
 assert.equal(PLANCKS_PER_SPAN,1024);
 assert.equal(SPANS_PER_KILOSPAN,1024);
 assert.equal(PLANCKS_PER_KILOSPAN,1048576);
 assert.equal(planckToSpan(1024),1);
 assert.equal(spanToPlanck(1),1024);
 assert.equal(spanToKilospan(1024),1);
 assert.equal(kilospanToSpan(1),1024);
 assert.equal(boxelEdge(SPAN_LEVEL),PLANCKS_PER_SPAN);
 assert.equal(boxelEdge(KILOSPAN_LEVEL),PLANCKS_PER_KILOSPAN);
});

test('boxel edge doubles each level from a planck to a span',()=>{
 assert.equal(boxelEdge(0),1);
 for(let level=1;level<=SPAN_LEVEL;level++)
  assert.equal(boxelEdge(level),boxelEdge(level-1)*2);
 assert.equal(boxelEdge(SPAN_LEVEL),1024);
});

test('addresses align down to their level, including negative corners',()=>{
 assert.deepEqual(alignBoxel(1023,1024,-1,SPAN_LEVEL),{level:SPAN_LEVEL,x:0,y:1024,z:-1024});
 assert.deepEqual(alignBoxel(-1,-1,-1,0),{level:0,x:-1,y:-1,z:-1});
 assert.deepEqual(boxelParent({level:0,x:3,y:2,z:1}),{level:1,x:2,y:2,z:0});
 assert.deepEqual(boxelExtent(span(0,0,0)),{min:[0,0,0],max:[1024,1024,1024]});
});

test('eight children tile their parent and address bits match the axes',()=>{
 const parent={level:3,x:8,y:16,z:-8};
 const children=Array.from({length:8},(_,i)=>boxelChild(parent,i));
 assert.equal(new Set(children.map(boxelKey)).size,8);
 for(const child of children){
  assert.equal(child.level,2);
  assert.equal(boxelInside(child,parent),true);
 }
 assert.deepEqual(children[5],{level:2,x:12,y:16,z:-4});
});

test('a planck is vacant by default and holds nothing itself',()=>{
 const occ=new Occupancy();
 assert.equal(occ.getPlanck(5,6,7),VACANT);
 assert.equal(occ.isOccupied(5,6,7),false);
 occ.putBoxel({level:0,x:5,y:6,z:7},9);
 assert.equal(occ.getPlanck(5,6,7),9);
 assert.equal(occ.getPlanck(5,6,8),VACANT);
 assert.equal(occ.boxelCount(),1);
});

test('a span boxel occupies every planck in it and reports address and extent',()=>{
 const occ=new Occupancy();
 occ.putBoxel(span(0,2048,-1024),3);
 assert.equal(occ.getPlanck(0,2048,-1024),3);
 assert.equal(occ.getPlanck(1023,3071,-1),3);
 assert.equal(occ.getPlanck(1024,2048,-1024),VACANT);
 assert.deepEqual(occ.boxels(),[{
  level:SPAN_LEVEL,x:0,y:2048,z:-1024,body:3,
  extent:{min:[0,2048,-1024],max:[1024,3072,0]}
 }]);
});

test('unaligned addresses align down to the boxel that contains them',()=>{
 const occ=new Occupancy();
 occ.putBoxel({level:SPAN_LEVEL,x:500,y:-300,z:1700},6);
 assert.equal(occ.getPlanck(500,-300,1700),6);
 assert.deepEqual(occ.boxels()[0].extent,{min:[0,-1024,1024],max:[1024,0,2048]});
});

test('eight sibling boxels of one body merge into their parent and cascade to a span',()=>{
 const occ=new Occupancy();
 const whole=span();
 for(let i=0;i<8;i++)occ.putBoxel(boxelChild(whole,i),7);
 assert.equal(occ.boxelCount(),1);
 assert.equal(occ.boxels()[0].level,SPAN_LEVEL);
 assert.equal(occ.getPlanck(512,512,512),7);
});

test('different bodies do not merge and merging stops at level ten',()=>{
 const occ=new Occupancy();
 const whole=span();
 for(let i=0;i<8;i++)occ.putBoxel(boxelChild(whole,i),i+1);
 assert.equal(occ.boxelCount(),8);

 const same=new Occupancy();
 const above={level:SPAN_LEVEL+1,x:0,y:0,z:0};
 for(let i=0;i<8;i++)same.putBoxel(boxelChild(above,i),4);
 assert.equal(same.boxelCount(),8); // eight spans stay eight spans
});

test('a finer body splits the coarser entry instead of erasing it',()=>{
 const occ=new Occupancy();
 occ.putBoxel(span(),1);
 occ.putBoxel({level:0,x:3,y:4,z:5},2);
 assert.equal(occ.getPlanck(3,4,5),2);
 assert.equal(occ.getPlanck(3,4,6),1);
 assert.equal(occ.getPlanck(4,4,5),1);
 assert.equal(occ.getPlanck(1023,1023,1023),1);
 assert.equal(occ.getPlanck(1024,0,0),VACANT);
});

test('a coarser body replaces the finer entries inside it',()=>{
 const occ=new Occupancy();
 occ.putBoxel({level:0,x:10,y:10,z:10},2);
 occ.putBoxel({level:5,x:0,y:0,z:0},3);
 assert.equal(occ.getPlanck(10,10,10),3);
 occ.putBoxel(span(),4);
 assert.equal(occ.boxelCount(),1);
 assert.equal(occ.getPlanck(10,10,10),4);
 assert.equal(occ.getPlanck(1023,1023,1023),4);
});

test('vacating part of a coarser boxel splits it and keeps the rest occupied',()=>{
 const occ=new Occupancy();
 occ.putBoxel(span(),5);
 occ.vacateBoxel({level:0,x:10,y:10,z:10});
 assert.equal(occ.getPlanck(10,10,10),VACANT);
 assert.equal(occ.getPlanck(11,10,10),5);
 assert.equal(occ.getPlanck(1023,1023,1023),5);

 occ.putBoxel({level:0,x:1,y:2,z:3},4);
 occ.putBoxel({level:0,x:1,y:2,z:3},VACANT);
 assert.equal(occ.getPlanck(1,2,3),VACANT);
});

test('levels beyond the first ten and bad addresses are rejected',()=>{
 const occ=new Occupancy();
 assert.throws(()=>occ.putBoxel({level:SPAN_LEVEL+1,x:0,y:0,z:0},1),RangeError);
 assert.throws(()=>occ.putBoxel({level:-1,x:0,y:0,z:0},1),RangeError);
 assert.throws(()=>occ.putBoxel({level:0,x:.5,y:0,z:0},1),TypeError);
 assert.throws(()=>occ.vacateBoxel({level:SPAN_LEVEL+1,x:0,y:0,z:0}),RangeError);
});
