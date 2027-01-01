/** Only say the AIs reopened after the ordinary reopen path confirms that. */
export function displayRecoveryNotice(show:(text:string)=>void){
 let pending=false;
 return {
  arm:(restarted:boolean)=>{pending=restarted;},
  finish:(opened:number,missed=false)=>{if(!pending)return;pending=false;show(opened>0&&!missed?'TX restarted because its display stopped. Your AIs were reopened.':'TX restarted because its display stopped.');}
 };
}
