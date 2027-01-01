import {readFileSync} from 'node:fs';
import {expect,test,type Page} from '@playwright/test';
import {opened} from './shell-fixture';
/** What Rust really sends, written by its own serializer and checked there on every test run (src-tauri/tests/pairing_contract.rs). */
const real=JSON.parse(readFileSync("tests/fixtures/task-records/pairing-response.json","utf8"));
async function connect(page:Page,answer:object){
 await page.addInitScript(answer=>{const w=window as any;let inner:any;Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>inner,set:v=>{const old=v.invoke.bind(v);v.invoke=async(c:string,a:any)=>{
  if(c!=='machines')return old(c,a);w.calls.push({c,a});if(a.given.action==='pair_request')return{ok:true,value:structuredClone(answer)};if(a.given.action==='pair_poll')return{ok:true,value:{state:'pending'}};
  return{ok:true,value:{machine:{id:'me',name:'Laptop'},on:false,address:null,network_id:null,projects:[],peers:[],requests:[],grants:[],capabilities:{start:false},transport:''}};};inner=v;}});},answer);
 await opened(page,{accounts:1});await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('your machines');await page.keyboard.press('Enter');await page.locator('#machines-join').click();
 await page.locator('#machines-address-in').fill('http://pc.tail1.ts.net:47900');await page.locator('#machines-code-in').fill('0A1B2C3D4E5F');await page.locator('#machines-connect').click();
}
test('the window shows the six digits of the answer that Rust really sends',async({page})=>{await connect(page,real);await expect(page.locator('.machines output')).toHaveText(`${real.digits.slice(0,3)} ${real.digits.slice(3)}`);});
for(const [name,change] of [['another name',(r:any)=>{const {digits,...rest}=r;return{...rest,confirmation:digits};}],['too short',(r:any)=>({...r,digits:'4029'})]] as const)
 test(`without digits to compare (${name}) the window refuses to go on`,async({page})=>{await connect(page,change(real));await expect(page.locator('.ax-dialog-error')).toContainText('six digits');await expect(page.locator('.machines')).not.toContainText('Waiting…');await expect(page.locator('#machines-connect')).toBeVisible();});
