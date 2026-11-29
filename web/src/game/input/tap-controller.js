import * as THREE from 'three';

// A press shorter than this is still a tap; at or beyond it, the hammer holds.
const HOLD_MS=450;
// Two taps in nearly the same place, close together in time, take a placed log back
// out of a partial build instead of laying another.
const DOUBLE_TAP_MS=320;
const DOUBLE_TAP_PX=26;
// A finger aims at the fire, not at a point: the whole flame column answers, from
// the logs to the top of the flames, and a little past the edges of both.
const FIRE_HEIGHT=4.2;
const FIRE_HALF_WIDTH_RATIO=.34;
const FIRE_TAP_PAD=18;

// Tap resources or terrain to walk using the normal player physics path, and
// remember a spot to build a camp bonfire when the player arrives.
export class TapController {
 constructor({canvas,camera,height,radius,harvesting,sharedWorld,playerSystem,bonfire,building,message,isActive,setBonfireCandidate}){
  Object.assign(this,{canvas,camera,height,radius,harvesting,sharedWorld,playerSystem,bonfire,building,message,isActive,setBonfireCandidate});
  this.hammerPress=null;
  this.pendingTap=null;
  this.raycaster=new THREE.Raycaster();
  this.ndc=new THREE.Vector2();
  playerSystem.controls.onManualMove=()=>{
   setBonfireCandidate(null);
   playerSystem.cancelDestination();
   harvesting.ground.clearSelection();
  };
  playerSystem.controls.onTap=(screenX,screenY)=>this.tap(screenX,screenY);
  // Holding on an animal with the bow draws the string; letting go looses the
  // arrow. Out of range the press is not claimed, so nothing is drawn and
  // nothing is loosed. The hammer claims every press instead, so the release can
  // tell a short tap from a long hold; a claimed press never also becomes a tap.
  playerSystem.controls.onPress=(screenX,screenY)=>{
   // Touching the fire is the seat whatever is in hand: the hammer does not
   // claim it for the build menu, so the release still becomes the tap.
   if(this.isActive()&&this.fireAt(screenX,screenY)){this.hammerPress=null;return false;}
   if(this.isActive()&&sharedWorld.getEquippedTool('local-owner')==='hammer'){
    this.hammerPress={x:screenX,y:screenY,at:performance.now()};
    return true;
   }
   this.hammerPress=null;
   return this.press(screenX,screenY);
  };
  playerSystem.controls.onHoldEnd=(screenX,screenY,moved)=>{
   const press=this.hammerPress;
   this.hammerPress=null;
   if(!press)return this.harvesting.releaseBow();
   // A drag across the world is the camera being turned, not the hammer.
   if(moved)return;
   if(performance.now()-press.at>=HOLD_MS)return this.hold();
   this.tap(screenX??press.x,screenY??press.y);
  };
  playerSystem.controls.onHoldCancel=()=>{this.hammerPress=null;this.harvesting.cancelDraw();};
 }
 // What the finger is on: the nearest of the things a touch can mean, else null.
 pick(screenX,screenY){
  if(!this.isActive())return null;
  const {canvas,camera,harvesting}=this;
  const bounds=canvas.getBoundingClientRect();
  this.ndc.set((screenX-bounds.left)/bounds.width*2-1,1-(screenY-bounds.top)/bounds.height*2);
  this.raycaster.setFromCamera(this.ndc,camera);
  let picked=null,best=Infinity;
  // Trees, grass, boars, loose items and the fire all answer to the same touch:
  // the nearest one to the finger is what the touch is aimed at. Water is not in
  // this list because the sea is a surface, not a thing to project.
  const consider=(position,type,id,visible)=>{
   if(!visible)return;
   const projected=position.clone().project(camera);
   if(projected.z<0||projected.z>1)return;
   const sx=(projected.x+1)*bounds.width*.5+bounds.left;
   const sy=(1-projected.y)*bounds.height*.5+bounds.top;
   const pixels=Math.hypot(screenX-sx,screenY-sy);
   if(pixels<Math.max(18,48/position.distanceTo(camera.position)*8)&&pixels<best){
    best=pixels;picked={at:position,id,type};
   }
  };
  // The camp fire answers before anything behind it, because the whole blaze is
  // what the touch is on.
  const fireHit=this.fireAt(screenX,screenY);
  if(fireHit)return fireHit;
  for(const t of harvesting.trees)consider(t.at,'tree',t.id,t.state==='standing'&&t.tree.visible);
  for(const c of harvesting.creatures.creatures())consider(c.at,'boar',c.id,true);
  for(const c of harvesting.grass.clumps.values())consider(c.position,'grass',c.id,c.state==='standing'&&c.group.visible);
  for(const item of harvesting.ground.items.values())consider(item.position,'ground',item.id,item.state==='standing'&&item.group.visible);
  return picked;
 }
 // The fire is a target too, but only while it is burning: a cold pile of logs
 // is not a cook fire, so a tap on it just walks the avatar there. A finger aims
 // at the blaze rather than at a point, so the whole column answers.
 fireAt(screenX,screenY){
  const fire=this.harvesting?.fire;
  if(!fire?.burning)return null;
  const bounds=this.canvas.getBoundingClientRect();
  const base=fire.root.position,crest=base.clone().addScaledVector(base.clone().normalize(),FIRE_HEIGHT);
  const foot=base.clone().project(this.camera),top=crest.project(this.camera);
  if(foot.z<=0||foot.z>=1||top.z<=0||top.z>=1)return null;
  const [fx,fy]=[(foot.x+1)*bounds.width*.5+bounds.left,(1-foot.y)*bounds.height*.5+bounds.top];
  const [tx,ty]=[(top.x+1)*bounds.width*.5+bounds.left,(1-top.y)*bounds.height*.5+bounds.top];
  const halfWidth=Math.max(34,Math.abs(fy-ty)*FIRE_HALF_WIDTH_RATIO);
  if(screenX<Math.min(fx,tx)-halfWidth||screenX>Math.max(fx,tx)+halfWidth)return null;
  if(screenY<Math.min(fy,ty)-FIRE_TAP_PAD||screenY>Math.max(fy,ty)+FIRE_TAP_PAD)return null;
  return {at:base,id:'fire',type:'fire'};
 }
 // A press claims the touch only when the bow can draw at that animal.
 press(screenX,screenY){
  const picked=this.pick(screenX,screenY);
  if(picked?.type!=='boar')return false;
  return this.harvesting.drawBow(picked.id)!==null;
 }
 tap(screenX,screenY){
  if(!this.isActive())return;
  // Seated at the fire, a touch does not lift him: the Stand button is the only
  // way up, so the world takes no taps while he is sitting.
  if(this.bonfire?.seated)return;
  // In build mode the ground itself is the target: a tap lays the next log in the
  // cell under the finger instead of walking or harvesting.
  if(this.building?.mode){
   const ground=this.groundAt(screenX,screenY);
   if(!ground)return;
   this.buildTap(ground,screenX,screenY);
   return;
  }
  this.flushBuildTap();
  const {height,radius,harvesting,sharedWorld,bonfire}=this;
  const picked=this.pick(screenX,screenY);
  const targetId=picked?.id??null,targetType=picked?.type??null;
  let destination=picked?.at??null;
  // The fire is sat at, not walked into: a tap on it is a tap on the seat, and
  // the seat is taken on arrival with the walk.
  if(targetType==='fire'){
   this.setBonfireCandidate(null);
   if(!bonfire.sit())bonfire.approach();
   return;
  }
  // Touch input does its work on the spot: the tap acts now, with what is in
  // hand, if the avatar is already close enough. Nothing here is remembered for
  // a later frame, walk or tool swap to set off. A tap out of reach just walks
  // the avatar toward it, and the next tap acts.
  if(targetType&&targetType!=='ground')harvesting.tapNow(targetType,targetId);
  harvesting.ground.select(targetType==='ground'?targetId:null);
  if(!destination){
   destination=this.groundAt(screenX,screenY);
   if(!destination)return;
  }
  // The sea is not a thing to aim at, it is the ground under it: a tap on water
  // with the pot in hand dips it, and you stay where you are.
  if(!targetId&&harvesting.fillPotAt(destination))return;
  if(!targetId&&sharedWorld.getEquippedTool('local-owner')==='hammer'&&!bonfire.exists&&
   (sharedWorld.getInventory('local-owner').logs||0)>=12){
   this.setBonfireCandidate(destination.clone());
  }else this.setBonfireCandidate(null);
  this.playerSystem.setDestination(destination);
 }
 // A build tap waits out the double-tap window before it acts, so the first tap of a
 // pair never lays a log that the second tap then has to take back. Only the second
 // tap of a pair acts at once, and it takes a log back instead of laying one.
 buildTap(ground,screenX,screenY){
  const pending=this.pendingTap,now=performance.now();
  const paired=Boolean(pending)&&now-pending.at<=DOUBLE_TAP_MS&&
   Math.hypot(screenX-pending.x,screenY-pending.y)<=DOUBLE_TAP_PX;
  if(pending){
   clearTimeout(pending.timer);
   this.pendingTap=null;
   if(paired){this.building.recoverAt(pending.ground);return;}
   // A tap somewhere else is its own action, so the waiting one lands first.
   this.building.tapAt(pending.ground);
  }
  this.pendingTap={x:screenX,y:screenY,at:now,ground,
   timer:setTimeout(()=>this.flushBuildTap(),DOUBLE_TAP_MS)};
 }
 // The waiting tap lands now, once it is clear no second tap is coming.
 flushBuildTap(){
  const pending=this.pendingTap;
  if(!pending)return;
  clearTimeout(pending.timer);
  this.pendingTap=null;
  this.building?.tapAt(pending.ground);
 }
 // The terrain point under a touch: intersect a conservative shell, then refine
 // against the analytic surface until the ray meets the ground.
 groundAt(screenX,screenY){
  const bounds=this.canvas.getBoundingClientRect();
  this.ndc.set((screenX-bounds.left)/bounds.width*2-1,1-(screenY-bounds.top)/bounds.height*2);
  this.raycaster.setFromCamera(this.ndc,this.camera);
  const ray=this.raycaster.ray;
  const sphere=new THREE.Sphere(new THREE.Vector3(),this.radius);
  const hit=ray.intersectSphere(sphere,new THREE.Vector3());
  if(!hit)return null;
  let travel=hit.distanceTo(ray.origin);
  for(let i=0;i<7;i++){
   const point=ray.at(travel,new THREE.Vector3());
   const up=point.clone().normalize(),surfaceRadius=this.height.radius(up,this.radius);
   const error=point.length()-surfaceRadius;
   const slope=ray.direction.dot(up);
   if(Math.abs(slope)<.08)break;
   travel-=error/slope;
   if(travel<0)return null;
  }
  const point=ray.at(travel,new THREE.Vector3());
  if(Math.abs(point.length()-this.height.radius(point.clone().normalize(),this.radius))>3)return null;
  return point;
 }
 // Long press with the hammer: a campfire is planted where the player stands, on
 // the analytic surface rather than at the capsule centre. Once a fire exists the
 // same press opens the build menu.
 hold(){
  const {bonfire,sharedWorld,playerSystem,height,radius}=this;
  if(bonfire.exists){
   this.flushBuildTap();
   return this.building?.toggle();
  }
  const direction=playerSystem.position.clone().normalize();
  const ground=direction.clone().multiplyScalar(height.radius(direction,radius)+.02);
  if(bonfire.build(ground))return;
  this.message?.((sharedWorld.getInventory('local-owner').logs||0)<12
   ?'A campfire needs 12 logs':'Campfire cannot be placed here');
 }
}
