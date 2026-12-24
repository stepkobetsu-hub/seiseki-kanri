import {LayoutError,layoutAction} from './core.mjs';
const root=Deno.env.get('SUPABASE_URL')!;
const key=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const cors={'Access-Control-Allow-Origin':'https://stepkobetsu-hub.github.io','Access-Control-Allow-Headers':'content-type','Access-Control-Allow-Methods':'POST,OPTIONS','Cache-Control':'no-store'};
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:cors});
const fields='revision,layout,updated_at,mutation_id';
async function pg(params:URLSearchParams,init:RequestInit={}){
 const r=await fetch(root+'/rest/v1/staff_home_layouts?'+params,{...init,headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json',...(init.headers||{})},signal:AbortSignal.timeout(15000)});
 if(!r.ok)throw new LayoutError(503,'UNAVAILABLE','設定の同期が一時的にできません。');
 return await r.json();
}
async function verify(token:string){
 const r=await fetch(root+'/functions/v1/seiseki-admin-runtime-v1',{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({action:'verifyStaffSession',token}),signal:AbortSignal.timeout(35000)});
 const v=await r.json().catch(()=>({}));
 if(!r.ok||v.success!==true)throw new LayoutError(r.status===403?403:r.status>=500?503:401,r.status>=500?'UNAVAILABLE':'AUTH_REQUIRED','ログイン状態を確認してください。');
 if(![1,2,3,4].includes(Number(v.permissionLevel)))throw new LayoutError(403,'FORBIDDEN','スタッフ権限を確認してください。');
 return String(v.code||'');
}
const deps={
 verify,
 read:async(code:string)=>(await pg(new URLSearchParams({staff_code:'eq.'+code,select:fields,limit:'1'})))[0]||null,
 insert:async(row:unknown)=>(await pg(new URLSearchParams({on_conflict:'staff_code',select:fields}),{method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=representation'},body:JSON.stringify(row)}))[0]||null,
 update:async(code:string,expected:number,row:Record<string,unknown>)=>{
  const {staff_code,...patch}=row;
  return (await pg(new URLSearchParams({staff_code:'eq.'+code,revision:'eq.'+expected,select:fields}),{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify(patch)}))[0]||null;
 }
};
async function bounded(req:Request){
 const limit=65536;
 if(Number(req.headers.get('content-length'))>limit)throw new LayoutError(413,'TOO_LARGE','設定のサイズを確認してください。');
 const reader=req.body?.getReader();
 if(!reader)throw new LayoutError(400,'INVALID_LAYOUT','入力内容を確認してください。');
 const chunks:Uint8Array[]=[];let n=0;
 for(;;){const {value,done}=await reader.read();if(done)break;n+=value.length;if(n>limit){await reader.cancel();throw new LayoutError(413,'TOO_LARGE','設定のサイズを確認してください。');}chunks.push(value);}
 const buf=new Uint8Array(n);let pos=0;for(const x of chunks){buf.set(x,pos);pos+=x.length;}
 try{return JSON.parse(new TextDecoder().decode(buf));}catch{throw new LayoutError(400,'INVALID_LAYOUT','入力内容を確認してください。');}
}
Deno.serve(async req=>{
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
 if(req.method!=='POST')return json({success:false,code:'METHOD',error:'POSTのみ利用できます。'},405);
 if(req.headers.get('origin')&&req.headers.get('origin')!=='https://stepkobetsu-hub.github.io')return json({success:false,code:'FORBIDDEN',error:'アクセスできません。'},403);
 try{const result=await layoutAction(await bounded(req),deps);return json(result.body,result.status);}
 catch(e){if(e instanceof LayoutError)return json({success:false,code:e.code,error:e.message},e.status);console.error('Staff home layout request failed');return json({success:false,code:'UNAVAILABLE',error:'同期に失敗しました。時間をおいてお試しください。'},503);}
});
