const test=require('node:test');
const assert=require('node:assert/strict');
const {create}=require('../assets/js/staff-home-layout-sync.js');
const {randomUUID}=require('node:crypto');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const wait=async (pred,label)=>{for(let i=0;i<200;i++){if(pred())return;await sleep(5);}throw Error('timeout: '+label)};
const L=(theme='cute',order=['a','b'])=>({order,stashed:[],appearance:[],theme});
function service(){
 const rows=new Map();let writes=0,offline=false,delay=5;
 return {rows,get writes(){return writes},set offline(v){offline=v},set delay(v){delay=v},async request(token,p){
  await sleep(delay);if(offline)throw Error('offline');let current=rows.get(token)||null;
  if(p.action==='get')return {current};
  if(current?.mutationId===p.mutationId)return {current};
  if((current?.revision||0)!==p.expectedRevision)return {conflict:true,current};
  current={revision:p.expectedRevision+1,layout:structuredClone(p.layout),mutationId:p.mutationId,updatedAt:new Date().toISOString()};
  rows.set(token,current);writes++;return {current};
 }};
}
function device(api,legacy=L(),meta=new Map()){
 let state,ui=structuredClone(legacy);
 const ctrl=create({request:(token,p)=>api.request(token,p),capture:()=>structuredClone(ui),apply:x=>{ui=structuredClone(x)},status:x=>{state=x},uuid:randomUUID,read:code=>structuredClone(meta.get(code)),write:(code,x)=>meta.set(code,structuredClone(x))});
 return {ctrl,meta,get ui(){return ui},get state(){return state},set(v){ui=structuredClone(v);ctrl.changed()},start(code='A',hasLegacy=false){ctrl.start({code,token:code,legacy:ui,hasLegacy})}};
}
test('fresh browser does not claim empty settings; organized browser seeds and fresh browser loads',async()=>{
 const api=service(),fresh=device(api);fresh.start();
 await wait(()=>fresh.state.state==='empty','empty');assert.equal(api.writes,0);
 const old=device(api,L('modern',['b','a']));old.start('A',true);
 await wait(()=>old.state.state==='synced','legacy saved');assert.equal(api.writes,1);
 fresh.ctrl.sync();await wait(()=>fresh.state.state==='synced','fresh load');assert.deepEqual(fresh.ui,old.ui);
});
test('automatically shares updates, protects conflicts and backs up older legacy layout',async()=>{
 const api=service(),old=device(api,L('modern',['b','a']));old.start('A',true);await wait(()=>old.state.state==='synced','seed');
 const second=device(api,L('natural'));second.start('A',true);await wait(()=>second.state.state==='synced','remote');
 assert.equal(second.state.hasBackup,true);assert.equal(second.ui.theme,'modern');
 old.set(L('dark',['a','b']));await wait(()=>api.rows.get('A').revision===2&&old.state.state==='synced','newer saved');
 second.set(L('cute'));await wait(()=>second.state.state==='conflict','stale blocked');assert.equal(api.rows.get('A').layout.theme,'dark');
 second.ctrl.useRemote();assert.equal(second.ui.theme,'dark');
 second.ctrl.useBackup();await wait(()=>second.state.state==='synced'&&api.rows.get('A').revision===3,'backup adopted');assert.equal(api.rows.get('A').layout.theme,'natural');
 const other=device(api);other.start('B');await wait(()=>other.state.state==='empty','other account');assert.equal(other.ui.theme,'cute');
});
test('serial saves preserve last edit during request and offline edits persist across reopen',async()=>{
 const api=service(),d=device(api,L('cute'));d.start();await wait(()=>d.state.state==='empty','empty');
 api.delay=30;d.set(L('modern'));d.set(L('dark'));d.set(L('natural'));
 await wait(()=>d.state.state==='synced'&&api.rows.get('A').layout.theme==='natural','last edit');
 api.offline=true;d.set(L('cute',['b','a']));await wait(()=>d.state.state==='offline','offline');
 assert.ok(d.meta.get('A').pending);d.ctrl.stop();
 api.offline=false;const reopened=device(api,L(),d.meta);reopened.start();await wait(()=>reopened.state.state==='synced'&&api.rows.get('A').layout.theme==='cute','retry persisted');
 assert.deepEqual(reopened.ui.order,['b','a']);assert.equal(reopened.meta.get('A').pending,null);
});
test('explicit conflict overwrite uses latest revision, without changing other users',async()=>{
 const api=service(),a=device(api,L('modern'));a.start('A',true);await wait(()=>a.state.state==='synced','initial');
 const b=device(api);b.start();await wait(()=>b.state.state==='synced','load');
 a.set(L('dark'));await wait(()=>a.state.state==='synced'&&api.rows.get('A').revision===2,'newer');
 b.set(L('natural'));await wait(()=>b.state.state==='conflict','conflict');b.ctrl.useLocal();
 await wait(()=>b.state.state==='synced'&&api.rows.get('A').revision===3,'explicit override');
 assert.equal(api.rows.get('A').layout.theme,'natural');
});
