export const GEAR_SLOTS=Object.freeze(['head','torso','arms','hands','hips','legs','feet','left-hand','right-hand']);
export const GEAR_RECIPES=Object.freeze({}); // Future biome armor and weapon definitions.
// The cookware costs nothing because nobody crafts it: every camp starts with it.
// It is listed here so it can be equipped and drawn like any other tool. The skewer
// is the exception: it is two sticks, nobody hands one to a new camp, and cooking on
// it spends it.
export const TOOL_RECIPES={axe:{sticks:1,stones:1},knife:{sticks:1,stones:1,fibers:2,pineSap:1},hammer:{sticks:1,logs:1},scythe:{stones:3,logs:1},torch:{sticks:1,fibers:2},club:{sticks:2,logs:1},bow:{sticks:3,fibers:4},skewer:{sticks:2},cup:{},pot:{},pan:{},bowl:{}};
// Granted on arrival, and again to any save that predates them: a player without a
// pot cannot carry water, without a pan cannot cook meat, and without a fire cannot
// drink, so the vessels are not something to be found.
export const STARTING_TOOLS=Object.freeze(['cup','pot','pan','bowl']);
// Hand tools that belong in the weapons tab rather than the tools tab.
export const WEAPON_TOOLS=Object.freeze(['club','bow']);
// Arrows are ammunition, not a tool: crafted in bundles and carried as a count.
export const ARROW_RECIPE=Object.freeze({sticks:1,stones:1,fibers:1});
export const ARROWS_PER_CRAFT=5;
// Gathered resources a species or the ground can award. Species drops add here.
export const RESOURCE_TYPES=Object.freeze(['sticks','stones','dandies','pineSap','rawBacon','hide','tusks','skewered']);
// Which carried items are food, and the section of the Food & Cooking tab each
// belongs in. A new ingredient from any biome or planetary face is added here once,
// by its inventory key; nothing about an item is inferred from its name, where it
// was found, or which recipe unlocked it.
//   ingredient — gathered food, used by recipes rather than served on its own
//   prepared   — cooked food carried in the pack rather than held in a vessel
export const FOOD_ITEMS=Object.freeze({dandies:'ingredient',rawBacon:'ingredient',salt:'ingredient',skewered:'prepared'});
export const foodClassOf=key=>FOOD_ITEMS[key]||null;
// Host-owned save record; peers will exchange snapshots/events when networking is added.
// Simulation and rendering remain local. No server or transport is instantiated here.
export class SharedWorld {
 constructor({ownerId='local-owner',seed='QuiverGL',storage=globalThis.localStorage}={}){
  this.ownerId=ownerId;this.seed=seed;this.storage=storage;
  this.saveKey='quiver-world:'+ownerId+':'+seed;
  this.players=new Map();this.entities=new Map();this.inventories=new Map();this.events=[];
  this.version=0;
  try{
   const saved=JSON.parse(storage?.getItem(this.saveKey)||'null');
   if(saved?.ownerId===ownerId&&saved.seed===seed){
    this.version=saved.version||0;
    for(const [id,state] of saved.entities||[])this.entities.set(id,state);
    for(const [id,items] of saved.inventories||[])this.inventories.set(id,items);
   }
  }catch{}
 }
 join(id,position){
  this.players.set(id,{id,position,logs:this.inventories.get(id)?.logs||0});
  const inventory=this.getInventory(id);
  const crafted=new Set(inventory.craftedTools||[]);
  const missing=STARTING_TOOLS.filter(tool=>!crafted.has(tool));
  if(missing.length)this.inventories.set(id,{...inventory,craftedTools:[...crafted,...missing]});
 }
 getInventory(id){return this.inventories.get(id)||{logs:0,equippedTool:null};}
 canCraftGear(id,slot){
  const candidate=GEAR_RECIPES[slot];
  if(!this.players.has(id)||!GEAR_SLOTS.includes(slot)||!candidate)return false;
  const inv=this.getInventory(id),worn=inv.gear?.[slot];
  return candidate.quality>(worn?.quality||0)&&Object.entries(candidate.cost).every(([type,n])=>(inv[type]||0)>=n);
 }
 craftAndEquipGear(id,slot){
  if(!this.canCraftGear(id,slot))return false;
  const recipe=GEAR_RECIPES[slot],prior=this.getInventory(id),next={...prior};
  for(const [type,n] of Object.entries(recipe.cost))next[type]-=n;
  next.gear={...(prior.gear||{}),[slot]:{name:recipe.name,quality:recipe.quality,equipped:true}};
  this.inventories.set(id,next);
  this.events.push({version:++this.version,type:'gear-crafted',playerId:id,slot});
  if(this.events.length>256)this.events.shift();
  this.save();return true;
 }
 getUnlockedDyes(id){return this.getInventory(id).unlockedDyes||[];}
 unlockDye(id,colorId){
  if(!this.players.has(id)||!Number.isInteger(colorId)||colorId<0||colorId>=64)return false;
  const previous=this.getInventory(id);
  const unlocked=new Set(previous.unlockedDyes||[]);
  if(unlocked.has(colorId))return true;
  unlocked.add(colorId);
  this.inventories.set(id,{...previous,unlockedDyes:[...unlocked].sort((a,b)=>a-b)});
  this.events.push({version:++this.version,type:'dye-unlocked',playerId:id,colorId});
  if(this.events.length>256)this.events.shift();
  this.save();return true;
 }
 getEquippedTool(id){const tool=this.getInventory(id).equippedTool||null;return tool&&this.hasTool(id,tool)?tool:null;}
 setEquippedTool(id,tool){
  if(!this.players.has(id)||!(tool===null||Object.hasOwn(TOOL_RECIPES,tool)))return false;
  if(tool&&!this.hasTool(id,tool))return false;
  const previous=this.getInventory(id);
  if((previous.equippedTool||null)===tool)return true;
  this.inventories.set(id,{...previous,equippedTool:tool});
  this.events.push({version:++this.version,type:'equipment',playerId:id,tool});
  if(this.events.length>256)this.events.shift();
  this.save();return true;
 }
 hasTool(id,tool){return (this.getInventory(id).craftedTools||[]).includes(tool);}
 canCraftTool(id,tool){
  const recipe=TOOL_RECIPES[tool];if(!recipe||this.hasTool(id,tool))return false;
  const inv=this.getInventory(id);
  return Object.entries(recipe).every(([resource,amount])=>(inv[resource]||0)>=amount);
 }
 craftTool(id,tool){
  if(!this.players.has(id)||!this.canCraftTool(id,tool))return false;
  const previous=this.getInventory(id),next={...previous};
  for(const [resource,amount] of Object.entries(TOOL_RECIPES[tool]))next[resource]-=amount;
  next.craftedTools=[...(previous.craftedTools||[]),tool];
  this.inventories.set(id,next);
  this.events.push({version:++this.version,type:'tool-crafted',playerId:id,tool});
  if(this.events.length>256)this.events.shift();
  this.save();return true;
 }
 canCraftArrows(id){
  if(!this.players.has(id))return false;
  const inv=this.getInventory(id);
  return Object.entries(ARROW_RECIPE).every(([resource,amount])=>(inv[resource]||0)>=amount);
 }
 craftArrows(id,count=ARROWS_PER_CRAFT){
  if(!this.canCraftArrows(id)||!Number.isSafeInteger(count)||count<1)return false;
  const previous=this.getInventory(id),next={...previous};
  for(const [resource,amount] of Object.entries(ARROW_RECIPE))next[resource]-=amount;
  next.arrows=(previous.arrows||0)+count;
  this.inventories.set(id,next);
  this.events.push({version:++this.version,type:'arrows-crafted',playerId:id,count});
  if(this.events.length>256)this.events.shift();
  this.save();return true;
 }
 // A generic writer for state a system owns beyond counted resources: what the pot
 // holds, soup in the bowl. Tools and logs have their own rules and never come here.
 updateInventory(id,patch){
  if(!this.players.has(id)||!patch||typeof patch!=='object')return false;
  this.inventories.set(id,{...this.getInventory(id),...patch});
  this.save();return true;
 }
 awardResource(id,type,count=1){
  if(!this.players.has(id)||!RESOURCE_TYPES.includes(type)||!Number.isSafeInteger(count)||count<1)return false;
  const previous=this.getInventory(id);
  this.inventories.set(id,{...previous,[type]:(previous[type]||0)+count});
  this.events.push({version:++this.version,type:'resource',playerId:id,resource:type,count});
  if(this.events.length>256)this.events.shift();
  this.save();return true;
 }
 leave(id){this.players.delete(id);}
 getPlayer(id){return this.players.get(id);}
 updatePlayer(id,position){const p=this.players.get(id);if(p)p.position=position;}
 getEntity(id){return this.entities.get(id);}
 setEntity(id,state){
  const record={...state,id};
  this.entities.set(id,record);
  this.events.push({version:++this.version,type:'entity',id,state:record});
  if(this.events.length>256)this.events.shift();
  this.save();
 }
 spendLogs(id,count){
  if(!this.players.has(id)||!Number.isSafeInteger(count)||count<1)return false;
  const previous=this.getInventory(id),oldCount=previous.logs||0;
  if(oldCount<count)return false;
  const average=(Number.isFinite(previous.logStrength)?previous.logStrength:oldCount)/oldCount;
  const remaining=oldCount-count;
  this.inventories.set(id,{...previous,logs:remaining,logStrength:Math.max(0,(Number.isFinite(previous.logStrength)?previous.logStrength:oldCount)-average*count)});
  this.players.get(id).logs=remaining;
  this.events.push({version:++this.version,type:'logs-spent',playerId:id,count});
  if(this.events.length>256)this.events.shift();
  this.save();return true;
 }
 awardLog(id,count=1,strength=1){
  const p=this.players.get(id);
  if(!p||!Number.isSafeInteger(count)||count<1||!Number.isFinite(strength)||strength<=0)return false;
  const previous=this.getInventory(id);
  const oldCount=previous.logs||0;
  // Legacy inventory logs were Conifer-strength before strength was tracked.
  const oldStrength=Number.isFinite(previous.logStrength)?previous.logStrength:oldCount;
  const logs=oldCount+count;
  const logStrength=oldStrength+count*strength;
  p.logs=logs;
  this.inventories.set(id,{...previous,logs,logStrength});
  this.events.push({version:++this.version,type:'log',playerId:id,count,strength});
  if(this.events.length>256)this.events.shift();
  this.save();return true;
 }
 awardFibers(id,count=5,quality=1){
  if(!this.players.has(id)||!Number.isSafeInteger(count)||count<1||!Number.isFinite(quality)||quality<=0)return false;
  const previous=this.getInventory(id);
  const fibers=(previous.fibers||0)+count;
  const fiberQuality=(previous.fiberQuality||0)+count*quality;
  this.inventories.set(id,{...previous,fibers,fiberQuality});
  this.events.push({version:++this.version,type:'fibers',playerId:id,count,quality});
  if(this.events.length>256)this.events.shift();
  this.save();return true;
 }
 // Explicit owner command. No automatic code path calls this; it clears saved
 // gathering state for one player and writes the empty record immediately.
 wipeGathering(id){
  if(!this.players.has(id))return false;
  this.players.get(id).logs=0;
  this.inventories.delete(id);
  this.entities.clear();
  this.events.push({version:++this.version,type:'gathering-wiped',playerId:id});
  if(this.events.length>256)this.events.shift();
  this.save();return true;
 }

 save(){
  try{this.storage?.setItem(this.saveKey,JSON.stringify(this.snapshot()));}
  catch{} // Storage may be unavailable; network layer must surface persistence failure.
 }
 snapshot(){return {ownerId:this.ownerId,seed:this.seed,version:this.version,entities:[...this.entities],inventories:[...this.inventories]};}
}
