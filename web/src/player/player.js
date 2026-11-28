import * as THREE from 'three';
import {PlayerControls} from './player-controls.js';
import {PlayerAvatar} from '../engine/avatar/player-avatar.js';
import {CameraCollision} from '../engine/physics/camera-collision.js';
import {pendingCampTeleport} from '../engine/camp/camp-respawn.js';

// GTA-style third-person navigation adapted to radial planetary gravity.
// Physics in main.js remains the sole authority for world-space position.

// A tap walks the avatar to a spot. When the ground refuses to let it climb (a
// sheer bank, a ledge lip, a shore) the goal would stay set and the avatar would
// march into it forever, so a walk that stops closing the gap is abandoned.
const WALK_ARRIVE=.65,WALK_PROGRESS=.35,WALK_STALL_SECONDS=1.2,WALK_LIMIT_SECONDS=60;

export class PlayerSystem {
 constructor(scene,camera,canvas,radius,report){
  this.position=new THREE.Vector3(0,0,radius+2);
  this.camera=camera;
  this.controls=new PlayerControls(canvas);
  this.visual=new PlayerAvatar(scene,report);
  this.frameUp=null;this.forward=null;
  this.heading=0;this.cameraHeading=0;this.cameraPitch=.22;
  this.cameraLookCooldown=0;this.isMoving=false;
  this.viewZoom=8;this.cameraPosition=null;this.lastTurn=0;
  this.cameraCollision=null;
  this.walkDestination=null;
  this.walkBest=Infinity;this.walkStall=0;this.walkTime=0;
  this.commandedSpeed=0;this.seated=false;
 }
 // Physics resolution can hold the capsule below the speed the stick asked for;
 // the gait reads the command so the run starts when the player pushes the stick.
 setCommandedSpeed(speed){this.commandedSpeed=speed;}
 setDestination(position){
  this.walkDestination=position.clone();
  this.walkBest=Infinity;this.walkStall=0;this.walkTime=0;
 }
 cancelDestination(){this.walkDestination=null;}
 setCameraCollision(height,radius){
  this.cameraCollision=new CameraCollision(height,radius);
  this.visual.setTerrain(height,radius);
 }
 basis(){
  const up=this.position.clone().normalize();
  if(!this.frameUp){
   const ref=Math.abs(up.y)<.9?new THREE.Vector3(0,1,0):new THREE.Vector3(0,0,1);
   this.forward=ref.addScaledVector(up,-ref.dot(up)).normalize();
  }else{
   this.forward.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(this.frameUp,up));
   this.forward.addScaledVector(up,-this.forward.dot(up)).normalize();
  }
  this.frameUp=up.clone();
  return {up,north:this.forward.clone(),east:new THREE.Vector3().crossVectors(this.forward,up).normalize()};
 }
 // GTA-like movement: stick direction is relative to the orbit camera,
 // character turns smoothly into travel direction instead of tank steering.
 movement(dt){
  // A queued camp respawn moves the avatar and camera before physics lands it.
  const teleport=pendingCampTeleport();
  if(teleport){
   this.position.set(teleport.x,teleport.y,teleport.z);
   this.cameraPosition=null;this.walkDestination=null;
  }
  // Sitting is a promise: no stick, key or walk destination lifts the avatar from
  // the fire. Only the Stand button does, so a touch never runs him into it.
  if(this.seated){
   this.walkDestination=null;
   if(this.isMoving){this.isMoving=false;this.lastTurn=0;this.showAnimation('Idle');}
   return new THREE.Vector3();
  }
  const {north,east}=this.basis(),{x,y}=this.controls.axes();
  // Automatic walking feeds the same physics and avatar animation as manual movement.
  let auto=null;
  if(this.walkDestination){
   const up=this.position.clone().normalize();
   const delta=this.walkDestination.clone().sub(this.position);
   delta.addScaledVector(up,-delta.dot(up));
   const distance=delta.length();
   this.walkTime+=dt;
   if(distance<this.walkBest-WALK_PROGRESS){this.walkBest=distance;this.walkStall=0;}
   else this.walkStall+=dt;
   // Arrived, blocked, or walking far longer than any tap should last.
   if(distance<WALK_ARRIVE||this.walkStall>WALK_STALL_SECONDS||this.walkTime>WALK_LIMIT_SECONDS)
    this.walkDestination=null;
   else auto=delta.multiplyScalar(Math.min(1,distance/2)/distance);
  }
  // Movement uses the two-handed camera-relative stick (or keyboard).
  const cameraForward=north.clone().multiplyScalar(Math.cos(this.cameraHeading))
   .addScaledVector(east,Math.sin(this.cameraHeading));
  const cameraRight=east.clone().multiplyScalar(Math.cos(this.cameraHeading))
   .addScaledVector(north,-Math.sin(this.cameraHeading));
  const move=auto||cameraForward.multiplyScalar(y).addScaledVector(cameraRight,x).clampLength(0,1);
  this.isMoving=move.lengthSq()>.01;
  if(this.isMoving){
   const target=Math.atan2(move.dot(east),move.dot(north));
   const diff=THREE.MathUtils.euclideanModulo(target-this.heading+Math.PI,Math.PI*2)-Math.PI;
   const step=THREE.MathUtils.clamp(diff,-9*dt,9*dt);
   this.heading+=step;this.lastTurn=step/Math.max(dt,.001);
   this.showAnimation('Walking');
  }else{this.lastTurn=0;this.showAnimation('Idle');}
  return move;
 }
 updateView(dt=1/60){
  const {up,north,east}=this.basis();
  const look=this.controls.consumeLook();
  this.cameraHeading+=look.x*.006;
  if(Math.abs(look.x)+Math.abs(look.y)>.01)this.cameraLookCooldown=1.25;
  else this.cameraLookCooldown=Math.max(0,this.cameraLookCooldown-dt);
  // Recenter only while moving and after the right thumb releases camera control.
  if(this.isMoving&&this.cameraLookCooldown===0){
   const delta=THREE.MathUtils.euclideanModulo(this.heading-this.cameraHeading+Math.PI,Math.PI*2)-Math.PI;
   this.cameraHeading+=delta*(1-Math.exp(-1.4*dt));
  }
  this.cameraPitch=THREE.MathUtils.clamp(this.cameraPitch+look.y*.004,-.35,1.15);
  const facing=north.clone().multiplyScalar(Math.cos(this.heading)).addScaledVector(east,Math.sin(this.heading));
  const cameraForward=north.clone().multiplyScalar(Math.cos(this.cameraHeading)).addScaledVector(east,Math.sin(this.cameraHeading));
  const alpha=1-Math.exp(-6*dt);
  this.viewZoom+=(this.controls.zoom-this.viewZoom)*alpha;
  const distance=this.viewZoom;
  const globalZoom=THREE.MathUtils.smoothstep(Math.log(distance),Math.log(40),Math.log(this.camera.far));
  const focus=this.position.clone().addScaledVector(up,1.1);
  const chase=focus.clone().addScaledVector(up,Math.sin(this.cameraPitch)*distance)
   .addScaledVector(cameraForward,-Math.cos(this.cameraPitch)*distance);
  const overhead=focus.clone().addScaledVector(up,distance);
  const desired=chase.lerp(overhead,globalZoom);
  // Immediately shorten on obstruction, slowly extend when the view clears.
  const clearGoal=this.cameraCollision?this.cameraCollision.resolve(focus,desired):desired;
  if(!this.cameraPosition)this.cameraPosition=clearGoal.clone();
  else {
   const currentDistance=this.cameraPosition.distanceTo(focus);
   const wantedDistance=clearGoal.distanceTo(focus);
   this.cameraPosition.lerp(clearGoal,wantedDistance<currentDistance?1:alpha);
   // Smoothing must never push the camera into intervening ground.
   if(this.cameraCollision)this.cameraPosition.copy(this.cameraCollision.resolve(focus,this.cameraPosition));
  }
  this.camera.position.copy(this.cameraPosition);
  this.camera.up.copy(up);
  this.camera.lookAt(focus);
  this.visual.update(this.position,up,facing,dt,this.commandedSpeed);
 }
 setTool(tool){this.visual.setTool(tool);}
 showAnimation(name){this.visual.show(name);}
 setResting(enabled){this.seated=Boolean(enabled);this.visual.setResting(enabled);}
 playIdle(){this.showAnimation('Idle');}
 playWalking(){this.showAnimation('Walking');}
 playStrafeLeft(){this.showAnimation('Walking');}
 playStrafeRight(){this.showAnimation('Walking');}
 playBackpedal(){this.showAnimation('Walking');}
 playTurnLeft(){this.showAnimation('Turning');}
 playTurnRight(){this.showAnimation('Turning');}
 setSwimming(enabled){this.controls.setSwimming(enabled);}
 swimAxis(){return this.controls.swimAxis();}
 diveByLooking(){return Math.max(0,this.controls.axes().y)*THREE.MathUtils.smoothstep(this.cameraPitch,.45,1.15);}
}
