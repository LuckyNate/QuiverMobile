// Camp rest ownership: taking a seat at the fire makes that camp the respawn
// point. Visual only for the body; the seat itself is the fire's to give.
export class CampRest {
 constructor({shared,player,playerId}){
  this.shared=shared;this.player=player;this.playerId=playerId;this.wasResting=false;
 }
 saveAt(position){
  this.shared.setEntity('camp:respawn:'+this.playerId,
   {state:'camp',position:position.toArray(),ownerId:this.playerId});
 }
 update(seated){
  this.player.setResting?.(seated);
  if(seated&&!this.wasResting)this.saveAt(this.player.position);
  this.wasResting=seated;
  return seated;
 }
 clear(){
  this.player.setResting?.(false);
  this.wasResting=false;
 }
}
