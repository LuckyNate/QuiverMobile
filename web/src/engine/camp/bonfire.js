import * as THREE from 'three';
import {VoxelFireEmitter} from '../fx/voxel-fire-emitter.js';
import {CampRest} from './camp-rest.js';

const HOUR=3600000;
const MAX_FUEL=720*HOUR;
// A seat is a ring at one radius around the fire: clear of the logs and the
// flames, and the only place a seat can be taken. Sitting on that ring is what
// makes it a cook fire; the fire owns this the way a tree owns its own reach.
const SEAT_DISTANCE=3.6;
const SEAT_TOLERANCE=.7;
// The fuel control hangs above the 4.1 m flames so it never covers the fire.
const FUEL_BUTTON_HEIGHT=4.7;

// Permanent twelve-log camp bonfire, with a separate, persistent real-time fuel reserve.
export class Bonfire {
 constructor({scene,shared,player,playerId,camera,app}){
  Object.assign(this,{scene,shared,player,playerId,camera});
  this.recordId='camp:bonfire:'+playerId;
  this.root=new THREE.Group();
  this.logs=new THREE.Group();this.root.add(this.logs);
  const wood=new THREE.MeshStandardMaterial({color:0x745039,roughness:1});
  const cylinder=new THREE.CylinderGeometry(.16,.22,3.7,7);
  for(let i=0;i<12;i++){
   const angle=i*Math.PI/6;
   const mesh=new THREE.Mesh(cylinder,wood);
   const base=new THREE.Vector3(Math.sin(angle)*1.35,.22,Math.cos(angle)*1.35);
   const tip=new THREE.Vector3(0,3.35,0);
   mesh.position.copy(base).add(tip).multiplyScalar(.5);
   mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),tip.sub(base).normalize());
   this.logs.add(mesh);
  }
  this.fire=new VoxelFireEmitter();
  this.root.add(this.fire.group);scene.add(this.root);
  this.button=document.createElement('button');this.button.type='button';this.button.textContent='Add Fuel';
  // The fuel control floats clear above the flames, so the fire itself stays
  // touchable: a tap on the fire is the seat, never the button.
  this.button.style.cssText='display:none;position:fixed;z-index:5;transform:translate(-50%,-100%);padding:9px 12px;background:#5b341c;color:#fff2d0;border:1px solid #df9b44;border-radius:6px;font:600 13px system-ui;touch-action:manipulation';
  this.info=document.createElement('div');this.info.style.cssText='font:11px system-ui;margin-top:3px';
  this.button.append(this.info);app.append(this.button);
  this.button.addEventListener('click',()=>this.addFuel());
  const saved=shared.getEntity(this.recordId);
  this.exists=Boolean(saved?.position);
  this.endAt=saved?.endAt||0;
  if(this.exists)this.positionAt(saved.position);
  else this.root.visible=false;
  this.rest=new CampRest({shared,player,playerId});
  this.seated=false;
  this.pendingSit=false;
  this.seatTarget=null;
  // The only way up from the fire: sitting owns the body until this is pressed.
  this.standButton=document.createElement('button');
  this.standButton.type='button';this.standButton.textContent='Stand';
  this.standButton.style.cssText='display:none;position:fixed;bottom:24px;right:16px;z-index:6;padding:14px 26px;background:#20313f;color:#eaf4ff;border:1px solid #4899e8;border-radius:24px;font:600 15px system-ui;touch-action:manipulation';
  this.standButton.addEventListener('click',()=>this.stand());
  app.append(this.standButton);
 }
 // A built fire only cooks while it still has fuel in it: the pile of logs is the
 // camp, and the burning hour is what makes it a cook fire.
 get burning(){return this.exists&&this.endAt>Date.now();}
 // How far the avatar stands from the fire's heart.
 get distance(){return this.player.position.distanceTo(this.root.position);}
 // Inside the seat ring: the only place a seat can be taken, and never so close
 // that the logs or the flames are under him.
 inRing(){return Math.abs(this.distance-SEAT_DISTANCE)<=SEAT_TOLERANCE;}
 // Close enough to sit at, and still burning: the two things cooking needs.
 get cookable(){return this.burning&&this.distance<=SEAT_DISTANCE+SEAT_TOLERANCE;}
 // Sitting is a choice, taken by tapping the fire in reach. Nothing walks the
 // avatar into the flames, and nothing but the Stand button lifts him again.
 sit(){
  if(!this.exists||this.seated)return false;
  if(!this.inRing())return false;
  this.seated=true;
  this.pendingSit=false;
  this.seatTarget=null;
  this.player.cancelDestination();
  this.faceFire();
  this.rest.update(true);
  return true;
 }
 // Sitting is facing the fire: he turns on the ring to look at it.
 faceFire(){
  const {north,east}=this.player.basis();
  const up=this.player.position.clone().normalize();
  const toFire=this.root.position.clone().sub(this.player.position);
  toFire.addScaledVector(up,-toFire.dot(up));
  if(toFire.lengthSq()<1e-6)return;
  toFire.normalize();
  this.player.heading=Math.atan2(toFire.dot(east),toFire.dot(north));
 }
 // A tap on the fire from farther off is still a seat: walk to it and take the
 // seat on arrival, unless the walk is abandoned on the way.
 approach(){
  if(!this.exists||this.seated)return false;
  this.pendingSit=true;
  this.seatTarget=this.seatPoint();
  this.player.setDestination(this.seatTarget);
  return true;
 }
 stand(){
  if(!this.seated)return false;
  this.seated=false;
  this.pendingSit=false;
  this.seatTarget=null;
  this.rest.update(false);
  return true;
 }
 // Where a tap from anywhere walks to: on the ring, outside the logs, never into
 // the flames. The seat is taken when the walk arrives there.
 seatPoint(from=this.player.position){
  const outward=from.clone().sub(this.root.position);
  if(outward.lengthSq()<1e-6){
   const up=this.root.position.clone().normalize();
   outward.set(0,1,0);
   if(Math.abs(up.y)>.9)outward.set(1,0,0);
   outward.cross(up);
  }
  return this.root.position.clone().addScaledVector(outward.normalize(),SEAT_DISTANCE);
 }
 positionAt(position){
  this.root.position.fromArray(position);
  this.root.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),this.root.position.clone().normalize());
  this.root.visible=true;this.exists=true;
 }
 build(position){
  if(this.exists||this.shared.getEquippedTool(this.playerId)!=='hammer')return false;
  const inv=this.shared.getInventory(this.playerId);
  if((inv.logs||0)<12)return false;
  if(!this.shared.spendLogs(this.playerId,12))return false;
  this.positionAt(position.toArray());
  // Building a fire lights it. The twelve logs are the camp, and the first hour of
  // cooking comes with them rather than needing a log added before it will burn.
  this.endAt=Date.now()+HOUR;
  this.persist();
  // Standing beside the new camp becomes the respawn spot.
  this.rest.saveAt(this.player.position);
  return true;
 }
 persist(){this.shared.setEntity(this.recordId,{state:'standing',position:this.root.position.toArray(),endAt:this.endAt,ownerId:this.playerId});}
 addFuel(){
  if(!this.exists||this.player.position.distanceTo(this.root.position)>5)return false;
  const now=Date.now(),next=Math.max(now,this.endAt)+HOUR;
  if(next>now+MAX_FUEL)return false;
  if(!this.shared.spendLogs(this.playerId,1))return false;
  this.endAt=next;this.persist();return true;
 }
 update(time){
  if(!this.exists){this.seated=false;this.pendingSit=false;this.seatTarget=null;this.button.style.display='none';this.standButton.style.display='none';this.rest.clear();return;}
  // A seat asked for from across the camp is taken when the walk reaches the
  // ring, never on the way to it.
  if(this.pendingSit){
   const arrived=this.seatTarget&&this.player.position.distanceTo(this.seatTarget)<=SEAT_TOLERANCE;
   if(arrived&&this.inRing())this.sit();
   else if(!this.player.walkDestination)this.pendingSit=false;
  }
  const now=Date.now(),burning=this.endAt>now;
  this.fire.setEnabled(burning);
  this.fire.update(time);
  const close=this.player.position.distanceTo(this.root.position)<5;
  this.standButton.style.display=this.seated?'block':'none';
  this.rest.update(this.seated);
  const visible=close&&this.root.visible;
  const screen=this.root.position.clone().addScaledVector(this.root.position.clone().normalize(),FUEL_BUTTON_HEIGHT).project(this.camera);
  if(!visible||screen.z<0||screen.z>1||Math.abs(screen.x)>1||Math.abs(screen.y)>1){this.button.style.display='none';return;}
  this.button.style.display='block';
  this.button.style.left=((screen.x+1)*.5*window.innerWidth)+'px';
  this.button.style.top=((1-screen.y)*.5*window.innerHeight)+'px';
  const hours=Math.max(0,Math.ceil((this.endAt-now)/HOUR));
  const capacity=Math.max(now,this.endAt)+HOUR<=now+MAX_FUEL;
  this.info.textContent=hours+'/720 hours · '+(this.shared.getInventory(this.playerId).logs||0)+' logs';
  this.button.disabled=!capacity||!(this.shared.getInventory(this.playerId).logs>0);
 }
}
