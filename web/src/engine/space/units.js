// QuiverGL spatial partition units.
// 1024 planck = 1 span. 1024 span = 1 kilospan.
// These units belong to the partition, not to the planet shape.

export const PLANCKS_PER_SPAN=1024;
export const SPANS_PER_KILOSPAN=1024;
export const PLANCKS_PER_KILOSPAN=PLANCKS_PER_SPAN*SPANS_PER_KILOSPAN;

// A level-0 boxel is one planck. Each level up doubles the edge in plancks.
export const PLANCK_LEVEL=0;
export const SPAN_LEVEL=10; // 2^10 pl = 1024 pl = 1 span
export const KILOSPAN_LEVEL=20; // 2^20 pl = 1024 span = 1 kilospan

// 36 levels: level 0 (planck) through level 35 (top cube).
export const LEVEL_COUNT=36;
export const TOP_LEVEL=LEVEL_COUNT-1;

export function planckToSpan(pl){return pl/PLANCKS_PER_SPAN;}
export function spanToPlanck(sp){return sp*PLANCKS_PER_SPAN;}
export function spanToKilospan(sp){return sp/SPANS_PER_KILOSPAN;}
export function kilospanToSpan(ksp){return ksp*SPANS_PER_KILOSPAN;}
