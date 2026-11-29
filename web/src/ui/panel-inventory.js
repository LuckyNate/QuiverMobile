// Inventory tabs, resource and tool slots, and their refresh logic.
import {DYE_COLORS} from '../engine/avatar/dye-palette.js';
import {TOOL_RECIPES,WEAPON_TOOLS,foodClassOf} from '../engine/entity/shared-world.js';
import {toolIcon} from './tool-icon.js';
// Recipe ingredients read as inventory keys; species drops get a proper name.
const RESOURCE_NAMES={logs:'4 m Logs',fibers:'Fibers',sticks:'Sticks',stones:'Stones',pineSap:'Pine Sap',rawBacon:'Raw Bacon',skewered:'Meat Skewer'};
// Unmapped keys still read as words: birchBark -> Birch Bark.
const resourceName=key=>RESOURCE_NAMES[key]||key.replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/^./,c=>c.toUpperCase());
// Inventory keys that are bookkeeping rather than something you carry in a slot.
const NOT_A_RESOURCE=new Set(['equippedTool','craftedTools','unlockedDyes','gear','logStrength','fiberQuality','arrows','pot','potServings','pan','panServings']);
// The vessels carry their contents, so their slots say what is in them: the water is
// salt until the fire has boiled it, and then it is a dish.
const POT_STATE={empty:'Empty pot',raw:'Salt water',clean:'Clean water',soup:'Dandy soup',salad:'Dandy salad',tea:'Dandy tea',grilled:'Grilled meat'};
// What is eaten from a bowl; tea is served the same way but drunk from a cup.
const EATEN_STATES=new Set(['soup','salad','grilled']);
// The picture of the pot with its contents: the same vessel, coloured by what is
// in it. Anything not listed here is a dish and has a picture of its own.
const POT_PICTURE={raw:'saltWater',clean:'cleanWater'};
// The carried-content slot of each vessel, and the vessel it shows.
const CONTENTS_SLOT={potContents:'pot',panContents:'pan'};
const SLOT_STYLE='min-height:84px;padding:8px;border:1px solid #ffffff14;border-radius:10px;display:flex;flex-direction:column;justify-content:center;gap:4px;background:#1a2836;box-shadow:inset 0 1px 0 #ffffff08';
// The strip is a recessed track and each tab is a pill inside it: one row that
// scrolls sideways on a narrow screen instead of growing a second row.
const TAB_BAR_STYLE='position:relative;display:flex;flex-wrap:nowrap;align-items:center;gap:4px;flex:0 0 auto;margin:0 0 10px;padding:4px;border:1px solid #ffffff12;border-radius:12px;background:#ffffff08;overflow-x:auto;overflow-y:hidden;scrollbar-width:none';
const TAB_STYLE='flex:0 0 auto;padding:7px 13px;border:0;border-radius:8px;background:transparent;color:#9fb3c2;font:600 12.5px system-ui;white-space:nowrap;cursor:pointer;touch-action:manipulation;transition:background .16s ease,color .16s ease';
// A section heading and its one line of explanation, so the cooking tab reads as
// separate shelves rather than one long grid.
const SECTION_STYLE='margin:14px 0 6px;color:#eaf4ff;font:600 12px system-ui;text-transform:uppercase;letter-spacing:.05em';
const HINT_STYLE='margin:0 0 8px;color:#9fb3c2;font-size:12px';
// A carried-item picture sits above its own words: the slot is the bucket, and the
// name and state stay readable under it rather than being replaced by the drawing.
function showPicture(entry,icon){
 entry.slot.style.backgroundImage=icon?'url('+icon+')':'none';
 entry.slot.style.backgroundSize=icon?'46px 46px':'auto';
 entry.slot.style.backgroundPosition=icon?'center 6px':'center';
 entry.slot.style.backgroundRepeat='no-repeat';
 entry.slot.style.paddingTop=icon?'54px':'8px';
}
const label=id=>id[0].toUpperCase()+id.slice(1);
// The things a camp cooks with and eats from, in the alphabetical order every
// inventory grid reads in: the bowl to serve a meal, the cup to drink, the pan for
// meat, the pot for water and dishes, the skewer for one piece of meat. They live in
// their own tab so the tools tab is tools.
const COOKING_TOOLS=Object.freeze(['bowl','cup','pan','pot','skewer']);
export const panelInventory={
 registerInventoryTab(id,label,content){
  if(this.inventoryTabs.has(id))throw new Error('Duplicate inventory tab: '+id);
  const button=document.createElement('button');
  button.type='button';button.textContent=label;
  button.setAttribute('role','tab');
  button.style.cssText=TAB_STYLE;
  button.addEventListener('click',()=>this.selectInventoryTab(id));
  content.setAttribute('role','tabpanel');
  content.style.cssText='padding:2px 0 6px';
  this.inventoryTabBar.append(button);
  this.inventoryTabContents.append(content);
  this.inventoryTabs.set(id,{button,content});
 }
,
 selectInventoryTab(id){
  if(!this.inventoryTabs.has(id))return;
  for(const [key,tab] of this.inventoryTabs){
   const active=key===id;
   tab.content.style.display=active?'block':'none';
   tab.button.setAttribute('aria-selected',String(active));
   tab.button.style.background=active?'#2d5374':'transparent';
   tab.button.style.color=active?'#f2f9ff':'#9fb3c2';
   tab.button.style.boxShadow=active?'inset 0 0 0 1px #4a7ba5':'none';
  }
  // The chosen tab is brought fully into the one visible row, wherever the strip
  // happens to be scrolled.
  const button=this.inventoryTabs.get(id).button,bar=this.inventoryTabBar;
  if(button.offsetLeft<bar.scrollLeft||button.offsetLeft+button.offsetWidth>bar.scrollLeft+bar.clientWidth)
   bar.scrollLeft=Math.max(0,button.offsetLeft-(bar.clientWidth-button.offsetWidth)/2);
  if(this.inventoryScroll)this.inventoryScroll.scrollTop=0;
  this.activeInventoryTab=id;
  this.refreshInventory();
  if(id==='gear')this.renderGearPreview();
 }
,
 makeInventory(){
  this.inventoryTabs=new Map();
  this.inventoryTabBar=document.createElement('div');
  this.inventoryTabBar.setAttribute('role','tablist');
  // Hide the strip's own scrollbar: the track is the affordance, not a bar.
  if(!document.getElementById('inventory-tab-scroll')){
   const scrollStyle=document.createElement('style');
   scrollStyle.id='inventory-tab-scroll';
   scrollStyle.textContent='.inventory-tabs::-webkit-scrollbar{display:none}.inventory-pane{scrollbar-width:thin;scrollbar-color:#3d5568 transparent}.inventory-pane::-webkit-scrollbar{width:8px}.inventory-pane::-webkit-scrollbar-thumb{background:#3d5568;border-radius:8px}.inventory-pane::-webkit-scrollbar-track{background:transparent}';
   document.head.append(scrollStyle);
  }
  this.inventoryTabBar.className='inventory-tabs';
  this.inventoryTabBar.style.cssText=TAB_BAR_STYLE;
  this.inventoryTabContents=document.createElement('div');
  const toolsPane=document.createElement('div'),cookingPane=document.createElement('div'),weaponsPane=document.createElement('div'),resourcesPane=document.createElement('div'),dyePane=document.createElement('div'),gearPane=document.createElement('div');
  const makeGrid=()=>{
   const grid=document.createElement('div');
   grid.style.cssText='display:grid;grid-template-columns:repeat(auto-fill,minmax(90px,1fr));gap:8px';
   return grid;
  };
  const makeSlot=(id,label,{interactive=false,tag=null,note='',onClick=null}={})=>{
   const slot=document.createElement(interactive?'button':'div');
   if(interactive){
    slot.type='button';
    slot.addEventListener('click',onClick||(()=>{
     const current=this.sharedWorld.getEquippedTool(this.playerId);
     if(current===id)this.sharedWorld.setEquippedTool(this.playerId,null);
     else if(this.sharedWorld.hasTool(this.playerId,id)){
      // A vessel only comes to hand when it has something to do; tapping it with
      // nothing to serve says so instead of leaving an idle thing in the fist.
      const problem=this.vesselProblem(id);
      if(problem){this.print?.(problem);return;}
      this.sharedWorld.setEquippedTool(this.playerId,id);
     }else this.sharedWorld.craftTool(this.playerId,id);
     this.refreshInventory();
    }));
   }
   slot.style.cssText=SLOT_STYLE;
   const name=document.createElement('strong');name.textContent=label;
   const quantity=document.createElement('span');quantity.style.fontSize='12px';
   if(note)quantity.textContent=note;
   slot.append(name,quantity);
   this.slots.set(id,{slot,name,quantity,isTool:interactive&&Object.hasOwn(TOOL_RECIPES,id),tag});
   return slot;
  };
  // Craftable tools are fixed slots: they exist whether or not you have one yet.
  // The weapons craft the same way, they just live in their own tab. Both grids read
  // alphabetically by the name each slot shows.
  const toolsGrid=makeGrid();
  const toolIds=Object.keys(TOOL_RECIPES)
   .filter(id=>!WEAPON_TOOLS.includes(id)&&!COOKING_TOOLS.includes(id))
   .sort((a,b)=>label(a).localeCompare(label(b)));
  for(const id of toolIds)toolsGrid.append(makeSlot(id,label(id),{interactive:true}));
  toolsPane.append(toolsGrid);
  // The cooking tab is three shelves: the utensils themselves, the ingredients
  // picked for them, and everything cooked — what the pot and pan are holding and
  // food carried ready to eat. Each shelf is its own alphabetical grid.
  const makeSection=title=>{
   const heading=document.createElement('p');
   heading.textContent=title;
   heading.style.cssText=SECTION_STYLE;
   const hint=document.createElement('p');
   hint.style.cssText=HINT_STYLE;
   cookingPane.append(heading,hint);
   return {hint,grid:makeGrid()};
  };
  const utensils=makeSection('Utensils');
  utensils.hint.textContent='Pot, pan and skewer cook. A cup drinks, a bowl eats.';
  for(const id of COOKING_TOOLS.filter(id=>Object.hasOwn(TOOL_RECIPES,id)))utensils.grid.append(makeSlot(id,label(id),{interactive:true}));
  cookingPane.append(utensils.grid);
  // Ingredients are not listed up front either: every slot here is one you have
  // picked up, created by growResources() the first time it is carried.
  const ingredients=makeSection('Ingredients');
  ingredients.hint.textContent='Food gathered on the way; each ingredient appears here as it is picked.';
  cookingPane.append(ingredients.grid);
  this.ingredientGrid=ingredients.grid;
  // What a vessel holds is carried too, so it belongs here beside food carried in
  // the pack; an empty vessel shows no slot at all.
  const prepared=makeSection('Prepared Food & Drink');
  prepared.hint.textContent='What the pot and pan hold, and food carried ready to eat.';
  cookingPane.append(prepared.grid);
  this.preparedGrid=prepared.grid;
  const weaponsGrid=makeGrid();
  // Arrows are ammunition: a count you spend, not something you equip. They lead
  // the alphabet here, then the hand weapons.
  weaponsGrid.append(makeSlot('arrows','Arrows',{interactive:true,tag:'arrows',note:'Count: 0',onClick:()=>{
   this.sharedWorld.craftArrows(this.playerId);
   this.refreshInventory();
  }}));
  for(const id of [...WEAPON_TOOLS].sort((a,b)=>label(a).localeCompare(label(b))))weaponsGrid.append(makeSlot(id,label(id),{interactive:true}));
  const weaponsHint=document.createElement('p');
  weaponsHint.textContent='Club, bow and arrows. Arrows come in fives.';
  weaponsPane.append(weaponsHint,weaponsGrid);
  // Resources are not listed up front: every slot here is one you have picked up,
  // created by growResources() as the inventory gains a new kind of item.
  const resourcesHint=document.createElement('p');
  resourcesHint.textContent='Nothing gathered yet.';
  resourcesHint.style.cssText='margin:0 0 8px;color:#9fb3c2;font-size:12px';
  this.resourceGrid=makeGrid();
  this.emptyResourcesHint=resourcesHint;
  resourcesPane.append(resourcesHint,this.resourceGrid);
  // What a vessel is holding is carried too, so it gets a slot in the prepared
  // section. An empty vessel shows no slot at all.
  const carriedSlot=(id,title,vessel,grid=this.preparedGrid)=>{
   const slot=document.createElement('button');
   slot.type='button';
   slot.style.cssText=SLOT_STYLE+'cursor:pointer;touch-action:manipulation';
   slot.style.display='none';
   // Tapping what a vessel holds takes that vessel in hand: the bucket of clean
   // water is taken up the same way any other carried thing would be.
   slot.addEventListener('click',()=>{
    if(!this.sharedWorld.hasTool(this.playerId,vessel))return;
    const current=this.sharedWorld.getEquippedTool(this.playerId);
    this.sharedWorld.setEquippedTool(this.playerId,current===vessel?null:vessel);
    this.refreshInventory();
   });
   const name=document.createElement('strong');name.textContent=title;
   const quantity=document.createElement('span');quantity.style.fontSize='12px';
   slot.append(name,quantity);
   grid.append(slot);
   this.slots.set(id,{slot,name,quantity,isTool:false,tag:id});
  };
  // The vessels' own slots are the utensils above; these are what they are carrying.
  carriedSlot('potContents','Pot','pot',this.preparedGrid);
  carriedSlot('panContents','Pan','pan',this.preparedGrid);
  const dyeGrid=document.createElement('div');
  dyeGrid.style.cssText='display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:3px;max-width:420px';
  this.dyeSwatches=[];
  for(let i=0;i<DYE_COLORS.length;i++){
   const swatch=document.createElement('div');
   swatch.style.cssText='aspect-ratio:1;min-width:0;border:1px solid #7777;border-radius:3px;display:grid;place-items:center;box-sizing:border-box;background:'+DYE_COLORS[i];
   const lock=document.createElement('span');
   lock.textContent='🔒';lock.style.cssText='font-size:clamp(10px,3vw,16px);text-shadow:0 1px 3px #000';
   swatch.append(lock);dyeGrid.append(swatch);
   this.dyeSwatches.push({swatch,lock,color:DYE_COLORS[i]});
  }
  const dyeHint=document.createElement('p');
  dyeHint.textContent='Discover dye colors to unlock them permanently.';
  dyePane.append(dyeHint,dyeGrid);
  // The strip stays at the top of the panel and only the pane under it scrolls,
  // so the tabs never leave the screen while you read a long grid.
  this.inventoryScroll=document.createElement('div');
  this.inventoryScroll.className='inventory-pane';
  this.inventoryScroll.style.cssText='flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding-right:2px';
  this.inventoryScroll.append(this.inventoryTabContents);
  const inventoryRoot=document.createElement('div');
  inventoryRoot.style.cssText='display:flex;flex-direction:column;height:100%;min-height:0';
  inventoryRoot.append(this.inventoryTabBar,this.inventoryScroll);
  this.bottom.content.style.overflow='hidden';
  this.bottom.content.append(inventoryRoot);
  this.registerInventoryTab('tools','Tools',toolsPane);
  this.registerInventoryTab('cooking','Food & Cooking',cookingPane);
  this.registerInventoryTab('weapons','Weapons',weaponsPane);
  this.registerInventoryTab('resources','Resources',resourcesPane);
  this.registerInventoryTab('dyes','Dyes',dyePane);
  this.makeGear(gearPane);
  this.registerInventoryTab('gear','Gear',gearPane);
  this.selectInventoryTab('tools');
 }
,
 // A vessel only comes to hand when it has something to do: the cup needs clean
 // water or a tea in the pot, the bowl needs a meal. The pot and the pan are the
 // carriers themselves, so they always come, and anything that is not a vessel is
 // never refused.
 vesselProblem(vessel){
  const kitchen=this.kitchen;
  if(!kitchen)return null;
  if(vessel==='cup'&&kitchen.waterServings===0&&kitchen.teaServings===0)return 'Nothing to drink — boil salt water, or steep a dandy tea.';
  if(vessel==='bowl'&&kitchen.servings===0)return 'Nothing to eat — a dandy salad needs only dandies.';
  return null;
 }
,
 // A new kind of item only appears once it is actually carried; the slot then stays
 // so counts do not jump around the grid as things are spent.
 growResources(inventory){
  let resourceAdded=false;
  for(const [key,value] of Object.entries(inventory)){
   if(NOT_A_RESOURCE.has(key)||this.slots.has(key))continue;
   if(typeof value!=='number'||value<=0)continue;
   // A food item is routed by its class, never by its name: ingredients to the
   // ingredients shelf, cooked food carried in the pack to the prepared shelf, and
   // everything else to Resources, which no longer lists any food.
   const food=foodClassOf(key);
   const grid=food==='ingredient'?this.ingredientGrid:food==='prepared'?this.preparedGrid:this.resourceGrid;
   if(grid===this.resourceGrid)resourceAdded=true;
   // Food cooked on a stick is carried rather than served, so its slot is what eats
   // it: no bowl to take up for one piece of meat.
   const slot=document.createElement(key==='skewered'?'button':'div');
   slot.style.cssText=SLOT_STYLE;
   if(key==='skewered'){
    slot.type='button';
    slot.style.cursor='pointer';slot.style.touchAction='manipulation';
    slot.addEventListener('click',()=>{this.kitchen?.eatCarried();this.refreshInventory();});
   }
   const name=document.createElement('strong');name.textContent=resourceName(key);
   const quantity=document.createElement('span');quantity.style.fontSize='12px';
   slot.append(name,quantity);
   grid.append(slot);
   this.slots.set(key,{slot,name,quantity,isTool:false,tag:key,grid});
  }
  if(resourceAdded&&this.emptyResourcesHint)this.emptyResourcesHint.style.display='none';
 }
,
 // The lowest level of every inventory grid reads alphabetically by the name the
 // slot is showing, so a new item takes its place by name and a vessel's slot moves
 // when what it holds changes. Ties fall back to the slot key so the order is stable.
 sortGrid(grid){
  const entries=[...this.slots].filter(([,entry])=>entry.grid===grid&&entry.slot.style.display!=='none');
  entries.sort(([aId,a],[bId,b])=>a.name.textContent.localeCompare(b.name.textContent,undefined,{sensitivity:'base'})||aId.localeCompare(bId));
  for(const [,entry] of entries)grid.append(entry.slot);
 }
,
 refreshInventory(){
  const inventory=this.sharedWorld.getInventory(this.playerId);
  const count=inventory.logs||0;
  const totalStrength=Number.isFinite(inventory.logStrength)?inventory.logStrength:count;
  const averageStrength=count>0?totalStrength/count:0;
  const unlocked=new Set(this.sharedWorld.getUnlockedDyes(this.playerId));
  for(let i=0;i<this.dyeSwatches.length;i++){
   const {swatch,lock,color}=this.dyeSwatches[i],available=unlocked.has(i);
   lock.style.display=available?'none':'block';
   swatch.style.filter=available?'none':'grayscale(1) brightness(.40)';
   swatch.title=available?color:'Undiscovered dye';
  }
  this.refreshGear();
  this.growResources(inventory);
  const equipped=this.sharedWorld.getEquippedTool(this.playerId);
  for(const [id,entry] of this.slots){
   if(entry.isTool){
    const active=id===equipped,crafted=this.sharedWorld.hasTool(this.playerId,id),ready=this.sharedWorld.canCraftTool(this.playerId,id);
    entry.slot.style.borderColor=active?'#4899e8':crafted?'#4eac69':ready?'#d6b243':'#667078';
    entry.slot.style.backgroundColor=active?'#20558b':crafted?'#225937':ready?'#796420':'#34383c';
    entry.slot.style.color=active?'#e3f2ff':crafted?'#d6ffe0':ready?'#fff0b3':'#b2b5b7';
    entry.slot.setAttribute('aria-pressed',String(active));
    // Owned tools draw their own model; the recipe or state text stays for the
    // ones you cannot make yet, and as a fallback where WebGL is unavailable.
    const icon=(crafted||active)?toolIcon(id):null;
    entry.slot.style.backgroundImage=icon?'url('+icon+')':'none';
    entry.slot.style.backgroundSize='contain';
    entry.slot.style.backgroundPosition='center';
    entry.slot.style.backgroundRepeat='no-repeat';
    entry.name.style.display=icon?'none':'block';
    entry.quantity.style.display=icon?'none':'block';
    entry.quantity.textContent=active?'Equipped':crafted?'Tap to equip':ready?'Tap to craft':Object.entries(TOOL_RECIPES[id]).map(([item,n])=>resourceName(item)+' '+(inventory[item]||0)+'/'+n).join(' · ');
    const held=active?'Equipped':'Tap to equip';
    const pours=inventory.potServings||0;
    // The bowl eats from whichever vessel is holding something eatable, the pot
    // first, which is the order the kitchen reads them in.
    const eaten=EATEN_STATES.has(inventory.pot)?'pot':EATEN_STATES.has(inventory.pan)?'pan':null;
    const servings=eaten?(eaten==='pot'?pours:inventory.panServings||0):0;
    const water=inventory.pot==='clean'?pours:0;
    const tea=inventory.pot==='tea'?pours:0;
    if(id==='pot')entry.quantity.textContent=held+' · '+POT_STATE[inventory.pot||'empty'];
    if(id==='pan')entry.quantity.textContent=held+' · '+(POT_STATE[inventory.pan]||'Empty pan');
    if(id==='cup')entry.quantity.textContent=held+' · '+(tea>0?'Tea: '+tea+' servings':water>0?'Water: '+water+' servings':'Nothing to drink');
    if(id==='bowl')entry.quantity.textContent=held+' · '+(servings>0?POT_STATE[inventory[eaten]]+': '+servings+' servings':'Nothing to eat');
    const title=entry.name.textContent+(active?' — equipped':crafted?' — tap to equip':'');
    entry.slot.title=title;
    entry.slot.setAttribute('aria-label',title);
   }
   else if(entry.tag==='arrows'){
    const ready=this.sharedWorld.canCraftArrows(this.playerId);
    entry.slot.style.borderColor=ready?'#d6b243':'#667078';
    entry.slot.style.backgroundColor=ready?'#796420':'#34383c';
    entry.slot.style.color=ready?'#fff0b3':'#b2b5b7';
    entry.quantity.textContent='Count: '+(inventory.arrows||0)+(ready?' · Tap to craft':'');
   }
   else if(CONTENTS_SLOT[entry.tag]){
    // A carried vessel: the picture is the vessel with its contents showing, so salt
    // water, boiled water and each dish differ by colour as well as by name.
    const vessel=CONTENTS_SLOT[entry.tag];
    const contents=inventory[vessel];
    entry.slot.style.display=contents?'flex':'none';
    showPicture(entry,toolIcon(contents?(POT_PICTURE[contents]||contents):null));
    entry.name.textContent=POT_STATE[contents]||('Empty '+(vessel==='pot'?'pot':vessel));
    const servings=contents&&contents!=='raw'?(inventory[vessel+'Servings']||0):0;
    entry.quantity.textContent=contents==='raw'?'Boil it on a fire'
     :contents?'Servings: '+servings+' · tap to equip':'';
   }
   else if(entry.tag==='skewered')entry.quantity.textContent='Count: '+(inventory.skewered||0)+((inventory.skewered||0)>0?' · tap to eat':'');
   else if(entry.tag==='logs')entry.quantity.textContent='Count: '+count+' | Strength: '+averageStrength.toFixed(2);
   else if(entry.tag==='fibers'){
    const fibers=inventory.fibers||0;
    entry.quantity.textContent='Count: '+fibers+' | Quality: '+(fibers?(inventory.fiberQuality||0)/fibers:0).toFixed(2);
   }
   else if(entry.tag)entry.quantity.textContent='Count: '+(inventory[entry.tag]||0);
  }
  // Names are final by now, so every dynamic grid is put back in alphabetical order:
  // new items land by name, and a vessel's slot moves when its contents change.
  this.sortGrid(this.ingredientGrid);
  this.sortGrid(this.preparedGrid);
  this.sortGrid(this.resourceGrid);
 }

};
