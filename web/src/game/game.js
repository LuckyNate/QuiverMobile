import * as THREE from 'three';
import {TerrainHeight,TERRAIN_SEED} from '../engine/world/terrain-height.js';
import {WorldTerrain,RADIUS} from '../engine/world/world.js';
import {WORLD_SETUP} from '../engine/world/world-config.js';
import {PlayerSystem} from '../player/player.js';
import {WorldSystem} from '../engine/world/world-system.js';
import {WorldWater} from '../engine/world/water.js';
import {ResourceHandler} from '../engine/resource/resource-handler.js';
import {SharedWorld} from '../engine/entity/shared-world.js';
import {Bonfire} from '../engine/camp/bonfire.js';
import {Kitchen} from '../engine/camp/kitchen.js';
import {Building} from '../engine/build/building.js';
import {GamePanels} from '../ui/game-panels.js';
import {VesselActions} from '../ui/vessel-actions.js';
import {Survival} from './survival.js';
import {StatusReport} from '../gui/status-report.js';
import {LoadingScreen} from '../gui/loading-screen.js';
import {Profiler} from '../gui/profiler.js';
import {GameView} from '../engine/render/game-view.js';
import {SpawnPoint} from '../engine/biome/spawn-point.js';
import {DebugAabb} from '../engine/render/debug-aabb.js';
import {MixelView} from '../engine/render/boxel-view.js';
import {TapController} from './input/tap-controller.js';
import {ConsoleCommands} from '../console/commands.js';
import {gameRuntime} from './game-runtime.js';

// One game instance owns the systems, the panels and the frame loop. Each
// system lives in its own script; this class only wires them together.
export class Game {
 constructor({app}){
  this.app=app;
  this.started=false;
  this.resetting=false;
  this.status=new StatusReport();
  this.loading=new LoadingScreen(app);
  const report=(name,state,detail='')=>this.status.report(name,state,detail);
  this.controls=document.createElement('div');
  this.controls.style.cssText='position:fixed;bottom:12px;left:12px;z-index:3;display:flex;gap:8px';
  app.append(this.controls);
  this.canvas=document.createElement('canvas');
  this.canvas.style.cssText='position:fixed;inset:0;width:100%;height:100%;display:block;touch-action:none';
  app.prepend(this.canvas);
  report('document','READY');
  this.view=new GameView({canvas:this.canvas,report});
  this.renderer=this.view.renderer;
  this.scene=this.view.scene;
  this.camera=this.view.camera;
  this.height=new TerrainHeight(TERRAIN_SEED,RADIUS);
  this.terrain=null;
  this.water=new WorldWater(this.scene,RADIUS,{seaLevelOffset:WORLD_SETUP.seaLevelOffsetMeters});
  this.playerSystem=new PlayerSystem(this.scene,this.camera,this.canvas,RADIUS,report);
  this.playerSystem.setCameraCollision(this.height,RADIUS);
  this.player=this.playerSystem.position;
  // Keep the authoritative start pose; character reset returns here.
  this.spawnPoint=new SpawnPoint({height:this.height,radius:RADIUS}).find();
  this.player.copy(this.spawnPoint);
  // Initialize visual LOD from the actual deterministic spawn, not a placeholder pole.
  try{
   this.terrain=new WorldTerrain(this.scene,this.height,this.player,this.camera.far);
   this.terrain.setRenderEnabled(false); // MIXEL view is the drawn terrain.
   report('terrain setup','READY');
  }catch(error){report('terrain setup','FAILED',error.message);}
  this.sharedWorld=new SharedWorld({ownerId:'local-owner',seed:TERRAIN_SEED});
  this.sharedWorld.join('local-owner',this.player);
  this.survival=new Survival();
  // A creature's hit takes health points off the player's own pool; the conversion
  // lives at this boundary so combat and survival keep their own units.
  this.harvesting=new ResourceHandler(this.scene,this.playerSystem,this.height,RADIUS,{terrain:this.terrain,shared:this.sharedWorld,playerId:'local-owner',camera:this.camera,
   onPlayerDamage:hit=>this.survival.hurt(hit)});
  this.panels=new GamePanels({app,canvas:this.canvas,controls:this.playerSystem.controls,sharedWorld:this.sharedWorld,playerId:'local-owner'});
  this.panels.updateSurvival(this.survival.needs());
  this.bonfire=new Bonfire({scene:this.scene,shared:this.sharedWorld,player:this.playerSystem,playerId:'local-owner',camera:this.camera,app});
  // Cooking belongs to the fire: the world offers the verbs, the kitchen owns the
  // pot and the bowl, and the meters move across the same boundary as damage.
  this.kitchen=new Kitchen({shared:this.sharedWorld,playerId:'local-owner',
   onThirst:(points,rich)=>this.survival.drink(points,rich),onHunger:(points,rich)=>this.survival.eat(points,rich),
   message:text=>this.panels.print(text)});
  this.harvesting.kitchen=this.kitchen;
  this.harvesting.fire=this.bonfire;
  // The inventory refuses to hand over a vessel with nothing to serve, so it asks
  // the kitchen what the pot is holding.
  this.panels.kitchen=this.kitchen;
  // What the vessel in hand can do is offered over the vessel, not over the fire:
  // the pot drinks and cooks, the bowl eats, and a pot on the fire counts down.
  this.vesselActions=new VesselActions({app,camera:this.camera,
   hand:out=>{
    const anchor=this.playerSystem.visual.jim?.handAnchor;
    return anchor?anchor.getWorldPosition(out):null;
   },
   shared:this.sharedWorld,playerId:'local-owner',kitchen:this.kitchen,
   atFire:()=>this.bonfire.cookable,isActive:()=>this.started&&this.simulationReady});
  // The pot is filled from the sea that is already in the world, so the handler
  // needs the water's radius rather than a spawned source.
  this.harvesting.water=this.water;
  // Building lives on the camp the fire permits: cells, shared walls and floors.
  this.building=new Building({scene:this.scene,shared:this.sharedWorld,player:this.playerSystem,height:this.height,radius:RADIUS,
   bonfire:this.bonfire,playerId:'local-owner',message:text=>this.panels.print(text)});
  this.pendingBonfire=null;
  this.status.onFailed=(problems,reported)=>{
   for(const [name,value] of problems){
    const message=name+': FAILED'+(value.detail?' — '+value.detail:'');
    if(reported.get(name)!==message){this.panels.print(message);reported.set(name,message);}
   }
  };
  this.tap=new TapController({
   canvas:this.canvas,camera:this.camera,height:this.height,radius:RADIUS,
   harvesting:this.harvesting,sharedWorld:this.sharedWorld,playerSystem:this.playerSystem,
   bonfire:this.bonfire,building:this.building,message:text=>this.panels.print(text),isActive:()=>this.started&&this.simulationReady,
   setBonfireCandidate:point=>{this.pendingBonfire=point;}
  });
  setInterval(()=>{if(this.panels.openPanel==='inventory')this.panels.refreshInventory();},500);
  this.loading.onStart(()=>{
   this.started=true;
   this.panels.top.panel.style.visibility='visible';
   this.panels.bottom.panel.style.visibility='visible';
   this.panels.setSurvivalVisible(true);
   this.playerSystem.controls.setEnabled(true);
  });
  this.panels.top.panel.style.visibility='hidden';
  this.panels.bottom.panel.style.visibility='hidden';
  this.panels.setSurvivalVisible(false);
  // Visual-only owner commands. Physics and game simulation remain active.
  this.renderLayers={terrain:true,water:true,trees:true,player:true,objects:true};
  this.consoleCommands=new ConsoleCommands(this);
  this.consoleCommands.register();
  for(const [name,value] of this.status.stages)if(value.state==='FAILED')this.status.report(name,value.state,value.detail);
  this.lastLogCount=-1;
  report('biome resources','READY','Player-centered seeded resource zones (20 D20 biomes)');
  // Permanent solidity is the terrain MIXEL occupancy.
  this.physics=null;this.fallingCubes=[];this.playerCollider=null;
  this.physicsLoading=false;this.simulationReady=false;
  this.debugAabb=new DebugAabb(this.scene);
  if(!this.terrain)throw new Error('Terrain geometry unavailable');
  this.worldSystem=new WorldSystem(RADIUS,this.player,this.height);
  this.octree=this.worldSystem.octree;
  this.solidity=this.worldSystem.solidity;
  this.surface=this.worldSystem.surface;
  this.playerSystem.cameraCollision.terrain=this.solidity;
  this.playerSystem.visual.setTerrain({radius:dir=>this.solidity.groundRadius(dir)},RADIUS);
  this.mixelView=new MixelView(this.scene);
  this.mixelView.update(this.solidity);
  this.terrain.setCollisionSurface(this.surface);
  this.terrain.updateCollisionSurface(this.player);
  report('terrain geometry','LOADING','Packing terrain around spawn');
  report('octree solidity','LOADING','4 m chunks / 10 cm Plancks');
  report('Box3D','WAITING','Physics initialization');
  window.addEventListener('resize',()=>this.panels.layout());
  this.profiler=new Profiler(this.panels.top.profiler);
  this.last=performance.now();
  this.elapsed=0;this.frames=0;
  this.frame=this.frame.bind(this);
 }
 start(){
  this.status.report('frame loop','RUNNING');
  requestAnimationFrame(this.frame);
 }
}
Object.assign(Game.prototype,gameRuntime);
