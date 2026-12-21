import {SandboxView} from '../engine/render/sandbox-view.js';
import {PER_METER,WIDTH,CHUNK} from '../engine/space/mixel.js';
import {Water,SIZE,SIDE,LIMIT,PERIOD,TILE_X,TILE_Z,wrap,tileId,makeTile,elevation,tileOccupied} from '../engine/space/sandbox.js';

const clamp=(n,a,b)=>Math.max(a,Math.min(n,b));
const eye=1.65,head=.15,radius=.25,ceiling=LIMIT/PER_METER;
class Field {
 constructor(view){
  this.view=view;
  this.water=view.water=new Water((x,z)=>this.column(x,z),new Worker(new URL('../engine/space/water-worker.js',import.meta.url),{type:'module'}));
  this.queue=[];this.workers=[];this.wanted=new Set();
  try{
   for(let i=0;i<2;i++){
    const worker=new Worker(new URL('../engine/space/sandbox-worker.js',import.meta.url),{type:'module'});
    const slot={worker,id:null};
    this.workers.push(slot);
    worker.onmessage=({data})=>{
     if(this.wanted.has(slot.id)){
      if(data.type==='start')view.install(data.tile);
      else if(data.type==='records')view.terrainRecords(slot.id,data.base,data.records);
      else if(data.type==='layer')view.terrainLayer(slot.id,data.base,data.trees);
     }
     if(data.type==='done'){
      // The tile may have streamed out and back in during this job.
      const id=slot.id;slot.id=null;
      if(this.wanted.has(id)&&!view.batches.has(id))
       this.queue.unshift({id,i:id%(SIDE/2),k:Math.floor(id/(SIDE/2))});
      this.dispatch();
     }
    };
    worker.onerror=e=>{
     e.preventDefault();
     for(const w of this.workers){
      if(w.id!==null)view.remove(w.id);
      w.worker.terminate();
     }
     this.workers=[];this.anchor=null;
    };
   }
  }catch{
   for(const w of this.workers)w.worker.terminate();
   this.workers=[];
  }
 }
 dispatch(){
  for(const w of this.workers)if(w.id===null&&this.queue.length){
   const {id,i,k}=this.queue.shift();
   w.id=id;w.worker.postMessage([i,k]);
  }
 }
 update(x,z){
  const anchor=Math.floor(x/2)+':'+Math.floor(z/2);
  if(anchor!==this.anchor){
   this.anchor=anchor;
   this.wanted.clear();this.queue=[];
   for(let a=Math.floor((x-16)/TILE_X);a<=Math.floor((x+16)/TILE_X);a++)
    for(let b=Math.floor((z-16)/TILE_Z);b<=Math.floor((z+16)/TILE_Z);b++){
     const i=wrap(a,SIDE/2),k=wrap(b,SIDE),id=tileId(i,k);
     this.wanted.add(id);
     if(this.view.batches.has(id)||this.workers.some(w=>w.id===id))continue;
     const distance=Math.hypot((a+.5)*TILE_X-x,(b+.5)*TILE_Z-z);
     this.queue.push({id,i,k,distance});
    }
   for(const id of this.view.batches.keys())if(!this.wanted.has(id))this.view.remove(id);
   this.queue.sort((a,b)=>a.distance-b.distance);
   this.dispatch();
  }
  if(!this.workers.length&&this.queue.length){
   const {i,k}=this.queue.shift();this.view.install(makeTile(i,k));
  }
 }
 column(x,z){
  const a=wrap(x,PERIOD),b=wrap(z,PERIOD);
  const tile=this.view.batches.get(tileId(Math.floor(a/WIDTH),Math.floor(b/CHUNK)))?.tile;
  return tile?tile.heights[a%WIDTH+WIDTH*(b%CHUNK)]:elevation(a,b);
 }
 occupied(x,y,z){
  if(y< -LIMIT||y>=LIMIT)return false;
  const tile=this.view.batches.get(tileId(Math.floor(x/WIDTH),Math.floor(z/CHUNK)))?.tile;
  return tile?tileOccupied(tile,wrap(x,WIDTH),y,wrap(z,CHUNK)):y<elevation(x,z);
 }
 floor(x,z){
  // Continuous solid columns let us evaluate the swept footprint without
  // expanding the entire 1024 m vertical stack. Use the identical sample
  // during streaming so transitions never change collision height.
  let top=-LIMIT;
  for(let i=Math.floor((x-radius)*PER_METER);i<=Math.floor((x+radius)*PER_METER);i++)
   for(let j=Math.floor((z-radius)*PER_METER);j<=Math.floor((z+radius)*PER_METER);j++){
    const dx=x-clamp(x,i/PER_METER,(i+1)/PER_METER);
    const dz=z-clamp(z,j/PER_METER,(j+1)/PER_METER);
    if(dx*dx+dz*dz<=radius*radius)top=Math.max(top,this.column(i,j));
   }
  return top/PER_METER;
 }
}

export function startSandbox(app){
 app.innerHTML=`<style>
 *{box-sizing:border-box}body{touch-action:none;user-select:none;overscroll-behavior:none}
 #app{font:13px system-ui;color:#f5fffe;position:fixed;inset:0}
 canvas{display:block}header,footer{position:absolute;left:12px;right:12px;display:flex;justify-content:space-between;align-items:flex-start;pointer-events:none}
 header{top:max(12px,env(safe-area-inset-top))}footer{bottom:max(18px,env(safe-area-inset-bottom));align-items:end}
 button,.plate,#stick,#hint{border:1px solid #ffffff40;background:#10262adc;backdrop-filter:blur(7px);color:inherit;border-radius:12px}
 button{pointer-events:auto;cursor:pointer;font:600 13px system-ui;padding:10px 13px;min-height:40px}
 button.active,button:active{background:#c2fa95;color:#143124}
 .plate{padding:10px 13px;font:11px/1.65 monospace;font-variant-numeric:tabular-nums}
 b{font:800 14px system-ui;letter-spacing:2px}em{color:#c2fa95;font-style:normal}
 #actions{display:flex;gap:5px;max-width:47%;flex-wrap:wrap;justify-content:end}
 #stick{width:110px;height:110px;position:relative;border-radius:50%;pointer-events:auto;background:#14272b57;touch-action:none}
 #stick i{position:absolute;top:34px;left:34px;width:40px;height:40px;border-radius:50%;background:#f4fff4a8;border:1px solid white;pointer-events:none}
 #movement{display:flex;gap:8px;align-items:end}#movement button{min-width:57px;min-height:53px}
 #target{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);font:20px monospace;text-shadow:0 1px 3px black;pointer-events:none}
 #hint{position:absolute;bottom:148px;left:50%;transform:translateX(-50%);padding:8px 13px;text-align:center;pointer-events:none;max-width:95%;width:max-content;font-size:12px}
 [hidden]{display:none!important}
 @media(max-width:390px){button{font-size:12px;padding:8px}.plate{font-size:10px;padding:8px}#actions{gap:4px}}
 @media(max-height:450px){#hint{bottom:12px;max-width:45%}#stick{scale:.82;transform-origin:bottom left}}
 </style>
 <canvas></canvas><header><div class="plate"><b>QUIVER <em>${SIDE}³</em></b><div id="pos"></div><div id="chunks"></div><div id="stats"></div></div>
 <div id="actions"><button id="grid">Grid</button><button id="volume">Volume</button><button id="home">Home</button></div></header>
 <div id="target">+</div><div id="hint"></div>
 <footer><div id="stick" aria-label="Movement joystick"><i></i></div><div id="movement">
 <button id="fly">Fly</button><button id="down" hidden>↓</button><button id="up">Jump</button>
 </div></footer>`;
 const el=id=>document.getElementById(id);
 const canvas=app.querySelector('canvas'),view=new SandboxView(canvas),field=new Field(view);
 const p={x:3,y:0,z:3},keys=new Set();
 let yaw,pitch,vy,flying,grounded,moveX=0,moveZ=0,stickId=null,look=null,until=0;
 function message(s,ms=2200){el('hint').textContent=s;el('hint').hidden=false;until=performance.now()+ms}
 function flight(on){
  flying=on;vy=0;keys.delete('down');keys.delete('up');
  el('fly').classList.toggle('active',on);el('fly').textContent=on?'Walk':'Fly';
  el('down').hidden=!on;el('up').textContent=on?'↑':'Jump';
 }
 function home(){
  p.x=p.z=SIZE-3;p.y=field.floor(p.x,p.z)+eye;
  yaw=-3*Math.PI/4;pitch=-.24;grounded=true;flight(false);
  message('Move forward to cross X and Z · Drag to look · Tap to inspect',6000);
 }
 el('home').onclick=home;el('fly').onclick=()=>flight(!flying);
 for(const [id,value] of [['grid',view.grid],['volume',view.mode]]){
  el(id).onclick=()=>{
   value.value=1-value.value;el(id).classList.toggle('active',!!value.value);
   if(value.value)message(id==='grid'?'4 m chunks · Orange marks the wrap':'MIXEL volume · Small blue to large orange');
  };
 }
 function jump(){if(!flying&&grounded){vy=5.2;grounded=false}}
 for(const id of ['up','down']){
  el(id).onpointerdown=e=>{e.currentTarget.setPointerCapture(e.pointerId);keys.add(id);if(id==='up')jump()};
  el(id).onlostpointercapture=()=>keys.delete(id);
 }
 const stick=el('stick');
 function steer(e){
  const r=stick.getBoundingClientRect();
  let x=e.clientX-r.left-r.width/2,z=e.clientY-r.top-r.height/2;
  const scale=Math.max(r.width*.31,Math.hypot(x,z));
  moveX=x/scale;moveZ=z/scale;
  stick.firstElementChild.style.transform='translate('+moveX*34+'px,'+moveZ*34+'px)';
 }
 stick.onpointerdown=e=>{if(stickId!==null)return;stickId=e.pointerId;stick.setPointerCapture(stickId);steer(e)};
 stick.onpointermove=e=>{if(e.pointerId===stickId)steer(e)};
 function release(){stickId=null;moveX=moveZ=0;stick.firstElementChild.style.transform=''}
 stick.onlostpointercapture=e=>{if(stickId===e.pointerId)release()};
 function inspect(x,y){
  const dir=view.camera.position.clone();
  dir.set(x/innerWidth*2-1,1-y/innerHeight*2,.5).unproject(view.camera).sub(view.camera.position).normalize();
  for(let d=.04;d<24;d+=.035){
   const a=wrap(Math.floor((p.x+dir.x*d)*PER_METER),PERIOD),b=Math.floor((p.y+dir.y*d)*PER_METER);
   const c=wrap(Math.floor((p.z+dir.z*d)*PER_METER),PERIOD);
   if(field.water.occupied(a,b,c)){
    message('Water ['+[a,b,c].join(', ')+'] · '+Math.round(field.water.amount(a,b,c)*100)+'% filled',4400);
    return;
   }
   if(!field.occupied(a,b,c))continue;
   const tile=view.batches.get(tileId(Math.floor(a/WIDTH),Math.floor(c/CHUNK)))?.tile;
   const layer=tile?.layers.find(l=>l&&b>=l.base&&b<l.base+CHUNK);
   if(!layer?.records)break;
   const r=layer.records;
   for(let j=0;j<r.length;j+=6){
    const X=r[j]+tile.i*WIDTH,Y=r[j+1]+layer.base,Z=r[j+2]+tile.k*CHUNK;
    const w=r[j+3],h=r[j+4],l=r[j+5];
    if(a>=X&&a<X+w&&b>=Y&&b<Y+h&&c>=Z&&c<Z+l){
     message('MIXEL ['+[X,Y,Z].join(', ')+'] · '+[w,h,l].join(' × ')+' P · '+w*h*l+' Plancks',4400);return;
    }
   }
  }
  message('Tap nearby terrain to inspect a MIXEL');
 }
 canvas.onpointerdown=e=>{if(look)return;canvas.setPointerCapture(e.pointerId);look={id:e.pointerId,x:e.clientX,y:e.clientY,drag:0}};
 canvas.onpointermove=e=>{
  if(e.pointerId!==look?.id)return;
  const dx=e.clientX-look.x,dy=e.clientY-look.y;
  look.drag+=Math.abs(dx)+Math.abs(dy);look.x=e.clientX;look.y=e.clientY;
  yaw-=dx*.005;pitch=clamp(pitch-dy*.005,-1.56,1.56);
 };
 canvas.onpointerup=e=>{if(e.pointerId===look?.id&&look.drag<6)inspect(e.clientX,e.clientY)};
 canvas.onlostpointercapture=e=>{if(e.pointerId===look?.id)look=null};
 window.onkeydown=e=>{
  keys.add(e.code);if(e.code==='Space'){e.preventDefault();if(!e.repeat)jump()}
  if(e.code==='KeyF'&&!e.repeat)flight(!flying);
 };
 window.onkeyup=e=>keys.delete(e.code);
 window.onblur=()=>{release();keys.clear();look=null};
 const pressed=(...names)=>Number(names.some(n=>keys.has(n)));
 function step(dt){
  yaw+=(pressed('ArrowLeft')-pressed('ArrowRight'))*dt*1.8;
  pitch=clamp(pitch+(pressed('ArrowUp')-pressed('ArrowDown'))*dt*1.5,-1.56,1.56);
  const ax=moveX+pressed('KeyD')-pressed('KeyA'),az=moveZ+pressed('KeyS')-pressed('KeyW');
  const speed=(flying?14:6)*dt/Math.max(1,Math.hypot(ax,az));
  const dx=(ax*Math.cos(yaw)+az*Math.sin(yaw))*speed,dz=(az*Math.cos(yaw)-ax*Math.sin(yaw))*speed;
  const beforeX=p.x,beforeZ=p.z,beforeY=p.y;
  const n=Math.max(1,Math.ceil(Math.hypot(dx,dz)*PER_METER));
  for(let i=0;i<n;i++){
   const limit=p.y-eye+(!flying&&grounded ? .41 : .001);
   if(field.floor(p.x+dx/n,p.z)<=limit)p.x=wrap(p.x+dx/n);
   if(field.floor(p.x,p.z+dz/n)<=limit)p.z=wrap(p.z+dz/n);
  }
  const seam=[Math.abs(beforeX-p.x)>SIZE/2?'X':'',Math.abs(beforeZ-p.z)>SIZE/2?'Z':''].filter(Boolean);
  if(seam.length)message('Wrapped '+seam.join(' + '),1300);
  if(flying)vy=10*(pressed('up','Space','KeyE')-pressed('down','ShiftLeft','KeyQ'));
  else vy-=9.81*dt;
  const floor=field.floor(p.x,p.z)+eye;
  p.y=clamp(p.y+vy*dt,floor,ceiling-head);
  grounded=p.y<=floor+.00001;
  if(grounded||p.y>=ceiling-head)vy=0;
  waterBody={
   x:Math.floor(p.x*PER_METER),z:Math.floor(p.z*PER_METER),
   feet:(p.y-eye)*PER_METER,radius:radius*PER_METER,
   vx:(wrap(p.x-beforeX+SIZE/2)-SIZE/2)*PER_METER/dt,
   vz:(wrap(p.z-beforeZ+SIZE/2)-SIZE/2)*PER_METER/dt,
   vy:(p.y-beforeY)*PER_METER/dt
  };
 }
 home();view.resize();window.onresize=()=>view.resize();
 let waterBody=null;
 const framePeriod=1000/30;
 let last=performance.now(),nextFrame=last,tick=last,frames=0;
 function frame(now){
  const elapsed=(now-last)/1000,dt=Math.min(.08,elapsed);last=now;
  const n=Math.ceil(dt*60);
  for(let i=0;i<n;i++)step(dt/n);
  field.update(p.x,p.z);
  field.water.advance(elapsed,waterBody);
  // Simulation follows elapsed time on every browser animation tick.
  // Drawing uses its own 30 Hz deadline and never queues missed frames.
  requestAnimationFrame(frame);
  if(now+.5<nextFrame)return;
  nextFrame+=framePeriod*Math.max(1,Math.floor((now-nextFrame)/framePeriod)+1);
  const count=view.render(p,yaw,pitch);
  frames++;
  if(now>until)el('hint').hidden=true;
  if(now-tick>250){
   el('pos').textContent='XYZ '+[p.x,p.y-eye,p.z].map(v=>v.toFixed(1)).join(' ');
   el('chunks').textContent='Chunk '+[p.x,p.y-eye+ceiling,p.z].map(v=>Math.floor(v/4)).join(' · ');
   el('stats').textContent=count.toLocaleString()+' MIXELs · '+Math.round(1000*frames/(now-tick))+' fps';
   tick=now;frames=0;
  }
 }
 requestAnimationFrame(frame);
}
