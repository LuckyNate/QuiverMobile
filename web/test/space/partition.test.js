import test from 'node:test';
import assert from 'node:assert/strict';

import {
 PLANCKS_PER_SPAN,SPANS_PER_KILOSPAN,PLANCKS_PER_KILOSPAN,
 SPAN_LEVEL,KILOSPAN_LEVEL,LEVEL_COUNT,TOP_LEVEL,
 planckToSpan,spanToPlanck,spanToKilospan,kilospanToSpan
} from '../../src/engine/space/units.js';
import {
 boxelEdge,alignBoxel,boxelParent,boxelChild,boxelInside,boxelExtent,boxelKey
} from '../../src/engine/space/boxel.js';
import {Occupancy,VACANT} from '../../src/engine/space/occupancy.js';

const span=(x=0,y=0,z=0)=>({level:SPAN_LEVEL,x,y,z});
const kilospan=(x=0,y=0,z=0)=>({level:KILOSPAN_LEVEL,x,y,z});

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

test('the partition has 36 levels from a planck to the top cube',()=>{
 assert.equal(LEVEL_COUNT,36);
 assert.equal(TOP_LEVEL,35);
 assert.equal(boxelEdge(0),1);
 for(let level=1;level<=TOP_LEVEL;level++)
  assert.equal(boxelEdge(level),boxelEdge(level-1)*2);
 assert.equal(boxelEdge(SPAN_LEVEL),1024);
 assert.equal(boxelEdge(TOP_LEVEL),2**35);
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

test('a kilospan boxel is one cube of 1024 spans on an edge',()=>{
 const occ=new Occupancy();
 occ.putBoxel(kilospan(),8);
 assert.equal(occ.getPlanck(0,0,0),8);
 assert.equal(occ.getPlanck(1048575,500,7),8);
 assert.equal(occ.getPlanck(1048576,0,0),VACANT);
 assert.equal(occ.boxelCount(),1);
 assert.deepEqual(occ.boxels(),[{
  level:KILOSPAN_LEVEL,x:0,y:0,z:0,body:8,
  extent:{min:[0,0,0],max:[1048576,1048576,1048576]}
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

test('different bodies do not merge',()=>{
 const occ=new Occupancy();
 const whole=kilospan();
 for(let i=0;i<8;i++)occ.putBoxel(boxelChild(whole,i),i+1);
 assert.equal(occ.boxelCount(),8);
});

test('eight top-level children of one body merge into the top cube',()=>{
 const occ=new Occupancy();
 const top={level:TOP_LEVEL,x:0,y:0,z:0};
 for(let i=0;i<8;i++)occ.putBoxel(boxelChild(top,i),4);
 assert.equal(occ.boxelCount(),1);
 const only=occ.boxels()[0];
 assert.equal(only.level,TOP_LEVEL);
 assert.deepEqual(only.extent,{min:[0,0,0],max:[2**35,2**35,2**35]});
 assert.equal(occ.getPlanck(2**35-1,123,456),4);
});

test('a top-level cube splits dawn to a single planck and merges back',()=>{
 const occ=new Occupancy();
 occ.putBoxel(kilospan(),1);
 assert.equal(occ.getPlanck(0,0,0),1);
 assert.equal(occ.boxelCount(),1);

 const px=2**34+123,py=2**34-5,pz=7;
 occ.putBoxel({level:TOP_LEVEL,x:0,y:0,z:0},6);
 assert.equal(occ.getPlanck(0,0,0),6);
 assert.equal(occ.getPlanck(2**35-1,2**35-1,2**35-1),6);
 assert.equal(occ.getPlanck(2**35,0,0),VACANT);
 assert.equal(occ.getPlanck(px,py,pz),6);

 occ.putBoxel({level:0,x:px,y:py,z:pz},2);
 assert.equal(occ.getPlanck(px,py,pz),2);
 assert.equal(occ.getPlanck(px+1,py,pz),6);
 assert.equal(occ.getPlanck(px-1,py,pz),6);
 assert.ok(occ.boxelCount()>1);

 occ.putBoxel({level:0,x:px,y:py,z:pz},6);
 assert.equal(occ.boxelCount(),1);
 const only=occ.boxels()[0];
 assert.equal(only.level,TOP_LEVEL);
 assert.equal(only.body,6);
 assert.equal(occ.getPlanck(px,py,pz),6);
});

test('a finer body splits the coarser leaf instead of erasing it',()=>{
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

test('vacating a whole top-level cube removes it from the hash',()=>{
 const occ=new Occupancy();
 occ.putBoxel({level:TOP_LEVEL,x:0,y:0,z:0},3);
 occ.vacateBoxel({level:TOP_LEVEL,x:0,y:0,z:0});
 assert.equal(occ.boxelCount(),0);
 assert.equal(occ.getPlanck(0,0,0),VACANT);
});

test('levels beyond the 36-layer tree and bad addresses are rejected',()=>{
 const occ=new Occupancy();
 assert.throws(()=>occ.putBoxel({level:TOP_LEVEL+1,x:0,y:0,z:0},1),RangeError);
 assert.throws(()=>occ.putBoxel({level:-1,x:0,y:0,z:0},1),RangeError);
 assert.throws(()=>occ.putBoxel({level:0,x:.5,y:0,z:0},1),TypeError);
 assert.throws(()=>occ.vacateBoxel({level:TOP_LEVEL+1,x:0,y:0,z:0}),RangeError);
 assert.throws(()=>new Occupancy({maxLevel:TOP_LEVEL+1}),RangeError);
});
