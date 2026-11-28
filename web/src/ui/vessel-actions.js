import * as THREE from 'three';

// What the vessel in the hand can do, offered over it: the pot and the pan are
// cooked in and show what they are holding, the skewer is threaded with a meat and
// held in the fire, the cup drinks a serving of clean water or tea, the bowl eats a
// serving of a meal. Only what is possible right now is offered, so the cook button
// never opens onto an empty list of recipes.
const BUTTON_STYLE='pointer-events:auto;padding:8px 14px;background:#20313f;color:#eaf4ff;border:1px solid #4899e8;border-radius:16px;font:600 13px system-ui;touch-action:manipulation';
const NOTE_STYLE='pointer-events:none;padding:4px 8px;background:#0c1620cc;color:#cfe6f7;border-radius:10px;font:600 12px system-ui;white-space:nowrap';
// Ingredient keys as words; anything unlisted still reads as its key.
const ITEM_NAMES={dandies:'Dandies',rawBacon:'Raw bacon',salt:'Salt',grilled:'Grilled meat',skewered:'Meat skewer'};
const itemName=key=>ITEM_NAMES[key]||key;
// A wait is shown as colour filling the label from the left, never as digits: the
// colour is the clock, and the label says what is being waited for.
function fillLabel(progress){
 const percent=Math.round(Math.max(0,Math.min(1,progress))*100);
 return 'linear-gradient(to right, #a8761f 0 '+percent+'%, #0c1620cc '+percent+'% 100%)';
}

export class VesselActions {
 // hand(point) writes the world position of the held vessel into point; the game
 // supplies it, since the fist that holds the tool belongs to the avatar.
 constructor({app,camera,hand,shared,playerId='local-owner',kitchen,atFire,isActive}){
  Object.assign(this,{app,camera,hand,shared,playerId,kitchen,atFire,isActive});
  this.root=document.createElement('div');
  this.root.style.cssText='position:fixed;left:0;top:0;z-index:6;display:none;flex-direction:column-reverse;gap:6px;align-items:center;transform:translate(-50%,-100%)';
  app.append(this.root);
  // What the overlay currently shows, so the DOM is only rebuilt when it changes.
  this.signature='';
  this.point=new THREE.Vector3();
 }
 hide(){
  this.root.style.display='none';
  this.signature='';
 }
 update(){
  if(!this.isActive())return this.hide();
  const equipped=this.shared.getEquippedTool(this.playerId);
  const actions=this.actionsFor(equipped),note=this.noteFor(equipped);
  if(!actions.length&&!note)return this.hide();
  const hand=this.hand(this.point);
  if(!hand||!this.place(hand))return this.hide();
  const timer=this.timerFor(equipped);
  const signature=actions.map(action=>action.label).join('|')+'#'+note+'#'+(timer===null?'':Math.round(timer*24));
  if(signature!==this.signature){
   this.signature=signature;
   this.root.replaceChildren();
   if(note){
    const label=document.createElement('div');
    label.style.cssText=NOTE_STYLE;label.textContent=note;
    if(timer!==null)label.style.background=fillLabel(timer);
    this.root.append(label);
   }
   for(const action of actions){
    const button=document.createElement('button');
    button.type='button';button.textContent=action.label;button.style.cssText=BUTTON_STYLE;
    button.addEventListener('click',()=>{action.run();this.update();});
    this.root.append(button);
   }
  }
  this.root.style.display='flex';
 }
 // Sits just above the fist, so the buttons belong to the thing being held.
 place(hand){
  const screen=hand.project(this.camera);
  if(screen.z<0||screen.z>1)return false;
  if(Math.abs(screen.x)>1||Math.abs(screen.y)>1)return false;
  this.root.style.left=((screen.x+1)*.5*window.innerWidth)+'px';
  this.root.style.top=((1-screen.y)*.5*window.innerHeight-26)+'px';
  return true;
 }
 actionsFor(equipped){
  const kitchen=this.kitchen;
  // A cup drinks a serving of clean water or tea, a bowl eats a serving of a meal.
  if(equipped==='cup')return kitchen.canDrink()?[{label:'Drink',run:()=>kitchen.drink()}]:[];
  if(equipped==='bowl')return kitchen.canEat()?[{label:'Eat',run:()=>kitchen.eat()}]:[];
  // A skewer is a stick, not a vessel: it offers the meats in the pack, and the one
  // picked comes off it cooked while the stick is spent.
  if(equipped==='skewer'){
   const recipes=kitchen.recipes(this.atFire(),'skewer');
   return recipes.length?[{label:'Cook',run:()=>this.openRecipes(recipes)}]:[];
  }
  // The pot and the pan are what things are made in, and each offers only its own:
  // the pot its water dishes, the pan its meat.
  if(equipped!=='pot'&&equipped!=='pan')return [];
  // Cooking needs the fire under the vessel; a dish that needs no cooking is offered
  // anywhere, so the first meal can be made before the first log is cut.
  const recipes=kitchen.recipes(this.atFire(),equipped);
  return recipes.length?[{label:'Cook',run:()=>this.openRecipes(recipes)}]:[];
 }
 // The one thing the vessel is waiting for, when it is not something to press.
 noteFor(equipped){
  const kitchen=this.kitchen;
  // The serving vessels only speak when there is something to serve.
  if(equipped==='cup'){
   if(kitchen.teaServings>0)return 'Dandy tea · '+kitchen.teaServings+' in the pot';
   return kitchen.waterServings>0?'Clean water · '+kitchen.waterServings+' in the pot':'';
  }
  if(equipped==='bowl')return kitchen.servings>0?kitchen.mealName+' · '+kitchen.servings:'';
  // The stick only asks for meat when the pack has none: with a meat in the pack
  // the fire offers the Cook button and the stick itself says nothing.
  if(equipped==='skewer')return (this.shared.getInventory(this.playerId).rawBacon||0)>0?'':'A fire cooks what the stick holds';
  if(equipped!=='pot'&&equipped!=='pan')return '';
  const contents=kitchen.contentsOf(equipped);
  if(equipped==='pot'&&kitchen.boiling)return 'Boiling';
  if(contents==='raw')return 'Boil it on a fire';
  if(contents==='clean')return 'Clean water · '+kitchen.waterServings+' · drink from a cup';
  const dish=kitchen.dishIn(equipped);
  if(!dish)return equipped==='pan'?'Empty · meat fries here':'Empty · a salad needs only dandies';
  return dish.name+' · '+kitchen.servingsOf(equipped)+(dish.drink?' · drink from a cup':' · eat from a bowl');
 }
 // How much of a wait is spent, 0..1, or null when the vessel is not waiting for
 // anything.
 timerFor(equipped){
  if(equipped==='pot'&&this.kitchen.boiling)return this.kitchen.boilProgress();
  return null;
 }
 // Only the recipes the pack can cover are listed; with nothing to cook there is
 // nothing to open.
 openRecipes(recipes){
  if(!recipes.length)return;
  const sheet=document.createElement('div');
  sheet.style.cssText='position:fixed;inset:0;z-index:20;display:grid;place-items:center;background:#050a0fcc';
  const card=document.createElement('div');
  card.style.cssText='min-width:250px;max-width:80vw;padding:16px;display:flex;flex-direction:column;gap:8px;background:#101923;border:1px solid #526477;border-radius:10px;color:#eaf4ff;font:600 14px system-ui';
  const title=document.createElement('strong');
  title.textContent='Cook';
  card.append(title);
  for(const recipe of recipes){
   const button=document.createElement('button');
   button.type='button';
   button.style.cssText=BUTTON_STYLE+'border-radius:6px;text-align:left';
   const needs=Object.entries(recipe.needs).map(([item,count])=>itemName(item)+' ×'+count).join(', ');
   button.textContent=recipe.name+(needs?' — '+needs:'');
   button.addEventListener('click',()=>{sheet.remove();this.kitchen.cook(recipe.id);this.update();});
   card.append(button);
  }
  const cancel=document.createElement('button');
  cancel.type='button';cancel.textContent='Cancel';
  cancel.style.cssText=BUTTON_STYLE+'border-radius:6px;background:#1b2530;border-color:#526477;color:#9fb3c2';
  cancel.addEventListener('click',()=>sheet.remove());
  card.append(cancel);
  sheet.append(card);
  this.app.append(sheet);
 }
}
