import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutAction,cleanLayout,LayoutError} from './core.mjs';
const layout={order:['first','second'],stashed:['second'],appearance:[['first',{color:'green',icon:'🔎',name:'検索'}]],theme:'modern'};
function fixture(){
 const db=new Map();
 const deps={verify:async token=>{if(!['A','B'].includes(token))throw new LayoutError(401,'AUTH_REQUIRED','invalid');return token;},read:async code=>db.get(code)||null,insert:async row=>{if(db.has(row.staff_code))return null;db.set(row.staff_code,row);return row;},update:async (code,rev,row)=>{if(db.get(code)?.revision!==rev)return null;db.set(code,row);return row;}};
 return {db,call:p=>layoutAction(p,deps)};
}
test('auth, private per-staff rows, stale revision conflict, idempotency',async()=>{
 const f=fixture(),id=crypto.randomUUID();
 await assert.rejects(f.call({action:'get',token:'invalid'}),e=>e.status===401);
 assert.equal((await f.call({action:'get',token:'A'})).body.current,null);
 const original={action:'save',token:'A',staff_code:'B',expectedRevision:0,layout,mutationId:id};
 let result=await f.call(original);
 assert.equal(result.body.current.revision,1);assert.equal(f.db.has('B'),false);
 assert.equal((await f.call({action:'get',token:'B',staff_code:'A'})).body.current,null);
 assert.equal((await f.call(original)).body.current.revision,1);
 assert.equal((await f.call({...original,mutationId:crypto.randomUUID()})).status,409);
 let second=await f.call({...original,expectedRevision:1,layout:{...layout,theme:'dark'},mutationId:crypto.randomUUID()});
 assert.equal(second.body.current.revision,2);
 assert.equal((await f.call(original)).status,409);
});
test('validate bounds and style settings',()=>{
 const invalids=[{...layout,theme:'evil'},{...layout,appearance:[['first',{color:'evil',icon:'',name:'x'}]]},{...layout,stashed:['bad\x00key']},{...layout,order:Array(301).fill('x')},{...layout,appearance:[['a',{color:'',icon:'',name:'x'.repeat(49)}]]}];
 for(const x of invalids)assert.throws(()=>cleanLayout(x),e=>e.status===400);
 assert.deepEqual(cleanLayout({...layout,extra:'not stored'}),layout);
});
