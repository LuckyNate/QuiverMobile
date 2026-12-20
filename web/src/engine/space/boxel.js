// Address of one boxel in the fixed planck grid.
// Level 0 is one planck. Each level up doubles the edge in plancks.
// A boxel is referred to by its address (level and minimum corner in plancks)
// and its spatial extent.

import {PLANCK_LEVEL} from './units.js';

// Edge of a boxel at this level, in plancks. Level 0 = 1 pl, level 10 = 1024 pl.
export function boxelEdge(level){
 if(!Number.isInteger(level)||level<PLANCK_LEVEL)throw new RangeError('Invalid boxel level: '+level);
 return 2**level;
}

// The boxel at this level whose corner is aligned down from the planck (x, y, z).
// Floor division rounds toward negative infinity, so negative coordinates align right.
export function alignBoxel(x,y,z,level){
 const e=boxelEdge(level);
 return {level,x:Math.floor(x/e)*e,y:Math.floor(y/e)*e,z:Math.floor(z/e)*e};
}

export function isAligned(a){
 const e=boxelEdge(a.level);
 return a.x%e===0&&a.y%e===0&&a.z%e===0;
}

// The boxel one level up that holds this one.
export function boxelParent(a){
 return alignBoxel(a.x,a.y,a.z,a.level+1);
}

// Child i (0..7) of this boxel: bit 0 = x, bit 1 = y, bit 2 = z.
export function boxelChild(a,i){
 if(!Number.isInteger(i)||i<0||i>7)throw new RangeError('Invalid child index: '+i);
 if(a.level<=PLANCK_LEVEL)throw new RangeError('A planck has no children');
 const childLevel=a.level-1;
 const e=boxelEdge(childLevel);
 return {level:childLevel,
  x:a.x+(i&1)*e,
  y:a.y+((i>>1)&1)*e,
  z:a.z+((i>>2)&1)*e};
}

// True when boxel inner sits inside boxel outer. Same level counts as inside.
export function boxelInside(inner,outer){
 if(inner.level>outer.level)return false;
 const e=boxelEdge(outer.level);
 return inner.x>=outer.x&&inner.x<outer.x+e&&
        inner.y>=outer.y&&inner.y<outer.y+e&&
        inner.z>=outer.z&&inner.z<outer.z+e;
}

// Spatial extent of a boxel, in plancks.
export function boxelExtent(a){
 const e=boxelEdge(a.level);
 return {min:[a.x,a.y,a.z],max:[a.x+e,a.y+e,a.z+e]};
}

export function sameBoxel(a,b){
 return a.level===b.level&&a.x===b.x&&a.y===b.y&&a.z===b.z;
}

export function boxelKey(a){
 return a.level+':'+a.x+':'+a.y+':'+a.z;
}
