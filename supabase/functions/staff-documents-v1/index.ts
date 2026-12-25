import {AppError,MAX_BYTES,digest,uuid,uploadDocument,documentAction,permanentDelete} from './core.mjs';
import {isModernImportMode,chatgptUpload,chatgptFinalize,chatgptStagedReplace} from './chatgpt-import.mjs';
const BUCKET='step-staff-documents';
const cors={'Access-Control-Allow-Origin':'https://stepkobetsu-hub.github.io','Access-Control-Allow-Headers':'content-type','Access-Control-Allow-Methods':'POST,OPTIONS','Cache-Control':'no-store'};
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:cors});
const root=Deno.env.get('SUPABASE_URL')!;
const key=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const headers={apikey:key,Authorization:'Bearer '+key};
async function pg(path:string,init:RequestInit={}){
 const r=await fetch(root+'/rest/v1/'+path,{...init,headers:{...headers,'Content-Type':'application/json',...(init.headers||{})},signal:AbortSignal.timeout(20000)});
 if(!r.ok){const v=await r.json().catch(()=>({}));const msg=String(v.message||'');if(/ARCHIVE_REQUIRED/.test(msg))throw new AppError(409,'先に資料をアーカイブ保存してください。');if(/DELETE_PENDING/.test(msg))throw new AppError(409,'この資料は完全削除の処理中か、削除済みです。');if(/UPLOAD_IN_PROGRESS/.test(msg))throw new AppError(409,'他のスタッフが添付を保存中です。時間をおいて再度お試しください。');if(/DOCUMENT_NOT_FOUND/.test(msg))throw new AppError(404,'資料が見つかりません。');if(/DELETE_STORAGE_REMAINS/.test(msg))throw new AppError(503,'添付ファイルの削除が完了していません。「削除を再試行」してください。');if(/REVISION_CONFLICT|MUTATION_CONFLICT/.test(msg))throw new AppError(409,'別の変更が保存されています。「一覧を更新」してから編集し直してください。');if(/FILE_REQUIRED|FILE_FORBIDDEN|INVALID_READING/.test(msg))throw new AppError(400,'資料のファイルを選択して保存してください。');throw new Error('Database request failed');}
 const body=await r.text();return body?JSON.parse(body):null;
}
async function actor(token:unknown){
 if(typeof token!=='string'||!token||token.length>2000)throw new AppError(401,'スタッフ用アプリからログインしてください。');
 const r=await fetch(root+'/functions/v1/seiseki-admin-runtime-v1',{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({action:'verifyStaffSession',token,permissionAppId:'public-12'}),signal:AbortSignal.timeout(35000)});
 const v=await r.json().catch(()=>({}));if(!r.ok||!v.success)throw new AppError(r.status===403?403:r.status>=500?503:401,v.error||'ログインを確認できませんでした。');
 const a={code:String(v.code||''),level:Number(v.permissionLevel)};
 if(!a.code||![1,2,3,4].includes(a.level))throw new AppError(403,'スタッフ権限を確認してください。');return a;
}
// Only return metadata for attachments linked to the requested saved revisions.
async function attachFiles(rows:any[],legacyKey:string){
 const ids=[...new Set(rows.flatMap(r=>r.file_ids||[r[legacyKey]]))].map(uuid),map=new Map();
 for(let i=0;i<ids.length;i+=100){
  const files=await pg('staff_document_files?select=id,name,size,document_id&id=in.('+ids.slice(i,i+100).join(',')+')');
  for(const f of files)map.set(f.id,f);
 }
 return rows.map(r=>({...r,files:(r.file_ids||[r[legacyKey]]).map((id:string)=>map.get(id)).filter((f:any)=>f&&f.document_id===(r.document_id||r.id)).map(({id,name,size}:any)=>({id,name,size}))}));
}
async function isDeleting(id:string){
 return (await pg('staff_document_deletions?select=document_id&document_id=eq.'+uuid(id)+'&limit=1')).length>0;
}
async function annotateDeletion(rows:any[]){
 const pending=new Set();
 for(let i=0;i<rows.length;i+=100){
  const ids=rows.slice(i,i+100).map(x=>uuid(x.id));if(!ids.length)continue;
  const markers=await pg('staff_document_deletions?select=document_id&finished=eq.false&document_id=in.('+ids.join(',')+')');
  for(const m of markers)pending.add(m.document_id);
 }
 return rows.map(r=>({...r,deleting:pending.has(r.id)}));
}
async function deleteDocument(id:string,revision:number){
 return permanentDelete(id,revision,{
  begin:(id:string,rev:number)=>pg('rpc/staff_documents_delete_begin',{method:'POST',body:JSON.stringify({p_id:id,p_expected:rev})}),
  remove:async(paths:string[])=>{
   const r=await fetch(root+'/storage/v1/object/'+BUCKET,{method:'DELETE',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({prefixes:paths}),signal:AbortSignal.timeout(25000)});
   if(!r.ok)throw new AppError(503,'添付ファイルの削除が途中です。「削除を再試行」してください。');
  },
  finish:(id:string)=>pg('rpc/staff_documents_delete_finish',{method:'POST',body:JSON.stringify({p_id:id})})
 });
}
const deps={
 currentRevision:async(id:string)=>(await pg('staff_documents?select=revision&id=eq.'+uuid(id)+'&limit=1'))[0]?.revision,
 file:async(id:string)=>(await pg('staff_document_files?id=eq.'+uuid(id)+'&limit=1'))[0],
 insertFile:async(row:unknown)=>pg('staff_document_files',{method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=minimal'},body:JSON.stringify(row)}),
 put:async(path:string,bytes:Uint8Array,hash:string,mime:string)=>{
  const r=await fetch(root+'/storage/v1/object/'+BUCKET+'/'+path,{method:'POST',headers:{...headers,'Content-Type':mime,'x-upsert':'false'},body:bytes,signal:AbortSignal.timeout(60000)});
  if(r.ok)return;
  const e=await r.json().catch(()=>({}));if(r.status!==409&&Number(e.statusCode)!==409)throw new Error('File upload failed');
  const old=await fetch(root+'/storage/v1/object/'+BUCKET+'/'+path,{headers,signal:AbortSignal.timeout(30000)});
  if(!old.ok||await digest(new Uint8Array(await old.arrayBuffer()))!==hash)throw new AppError(409,'別のファイルが保存されています。ファイルを選択し直してください。');
 },
 list:async()=>{
  const all:any[]=[];for(let offset=0;;offset+=500){const page=await pg('staff_documents?select=*,file:staff_document_files!current_file_id(name,size)&order=pinned.desc,updated_at.desc,id&limit=500&offset='+offset);all.push(...page);if(page.length<500)return annotateDeletion(await attachFiles(all,'current_file_id'));}
 },
 history:async(id:string)=>{if(await isDeleting(id))throw new AppError(404,'資料は削除済みか削除処理中です。');return attachFiles(await pg('staff_document_versions?document_id=eq.'+id+'&select=document_id,revision,metadata,file_id,file_ids,created_at,file:staff_document_files!file_id(name,size)&order=revision.desc'),'file_id');},
 isLinked:async(id:string,fileId:string)=>!await isDeleting(id)&&(await pg('staff_document_versions?document_id=eq.'+id+'&file_ids=cs.'+encodeURIComponent('{'+fileId+'}')+'&select=revision&limit=1')).length>0,
 sign:async(path:string)=>{
  const r=await fetch(root+'/storage/v1/object/sign/'+BUCKET+'/'+path,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({expiresIn:300}),signal:AbortSignal.timeout(15000)});
  const v=await r.json();if(!r.ok||typeof v.signedURL!=='string'||!v.signedURL.startsWith('/object/sign/'+BUCKET+'/'))throw new Error('File open failed');return root+'/storage/v1'+v.signedURL;
 },
 deleteDocument,
 save:async(doc:unknown,revision:number,code:string,mutationId:string,hash:string)=>pg('rpc/staff_documents_save',{method:'POST',body:JSON.stringify({p_doc:doc,p_expected:revision,p_actor:code,p_mutation:mutationId,p_hash:hash})})
};
async function uploadWithLease(f:FormData,a:{code:string,level:number},allowZip=false){
 if(a.level<3)throw new AppError(403,'資料の登録・変更には権限3以上が必要です。');
 const id=uuid(f.get('documentId')),lease=crypto.randomUUID();
 await pg('rpc/staff_documents_upload_begin',{method:'POST',body:JSON.stringify({p_id:id,p_lease:lease})});
 try{return await uploadDocument(f,a,deps,{allowZip});}
 finally{try{await pg('staff_document_upload_leases?lease_id=eq.'+lease,{method:'DELETE'});}catch{console.error('Document upload lease cleanup failed');}}
}
async function findImportGrant(id:string){return (await pg('staff_document_imports?document_id=eq.'+uuid(id)+'&limit=1'))[0];}
async function bounded(req:Request,limit:number){
 if(Number(req.headers.get('content-length'))>limit)throw new AppError(413,'ファイルは1点20MBまでです。');
 const reader=req.body?.getReader();if(!reader)throw new AppError(400,'入力がありません。');
 const chunks:Uint8Array[]=[];let size=0;for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>limit){await reader.cancel();throw new AppError(413,'ファイルは1点20MBまでです。');}chunks.push(value);}
 const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}return bytes;
}
Deno.serve(async(req:Request)=>{
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
 if(req.method!=='POST')return json({success:false,error:'POSTのみ利用できます。'},405);
 if(req.headers.get('origin')&&req.headers.get('origin')!=='https://stepkobetsu-hub.github.io')return json({success:false,error:'アクセスできません。'},403);
 try{
  if(req.headers.get('content-type')?.startsWith('multipart/form-data')){
   const bytes=await bounded(req,MAX_BYTES+30000);const f=await new Response(bytes,{headers:{'Content-Type':req.headers.get('content-type')!}}).formData();
   if(f.has('apiImportToken'))return json(await chatgptUpload(f,findImportGrant,uploadWithLease));
   if(f.has('importToken')){
    const id=uuid(f.get('documentId')),row=(await pg('staff_document_imports?document_id=eq.'+id+'&limit=1'))[0];
    if(!row||isModernImportMode(row.metadata?.mode)||Date.parse(row.expires_at)<Date.now()||await digest(String(f.get('importToken')))!==row.token_hash)throw new AppError(401,'取り込み権限がありません。');
    const file=f.get('file');if(!(file instanceof File)||file.size>MAX_BYTES||String(f.get('fileId'))!==row.metadata.document.current_file_id||await digest(new Uint8Array(await file.arrayBuffer()))!==row.file_hash)throw new AppError(403,'取り込み対象と一致しません。');
    await uploadWithLease(f,{code:'initial-import',level:4});
    return json(await documentAction({action:'save',document:row.metadata.document,revision:0,mutationId:row.metadata.mutationId},{code:'initial-import',level:4},deps));
   }
   return json(await uploadWithLease(f,await actor(f.get('token'))));
  }
  const raw=await bounded(req,16000);const p=JSON.parse(new TextDecoder().decode(raw));
  if(!p||typeof p!=='object'||Array.isArray(p))throw new AppError(400,'入力内容を確認してください。');
  if(p.action==='apiImportFinalize')return json(await chatgptFinalize(p,findImportGrant,deps));
  if(p.action==='apiImportProcessStaged')return json(await chatgptStagedReplace(p,findImportGrant,deps,uploadWithLease));
  return json(await documentAction(p,await actor(p.token),deps));
 }catch(e){if(e instanceof AppError)return json({success:false,error:e.message},e.status);if(e instanceof SyntaxError)return json({success:false,error:'入力内容を確認してください。'},400);console.error('Staff document request failed');return json({success:false,error:'資料の保存先に接続できませんでした。入力を残したまま、再度お試しください。'},503);}
});

