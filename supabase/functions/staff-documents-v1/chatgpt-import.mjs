import {AppError,MAX_BYTES,FILE_TYPES,cleanDocument,digest,uuid,documentAction} from './core.mjs';

export const IMPORT_MODE='chatgpt-batch-v1';
const IMPORT_ACTOR=Object.freeze({code:'chatgpt-import',level:3});
const denied=()=>new AppError(401,'資料登録の許可が無効か期限切れです。');
const invalid=()=>new AppError(400,'資料登録の許可内容を確認してください。');
const mismatch=()=>new AppError(403,'許可されたファイルと一致しません。');
const isHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);

// Authorization is a short-lived capability issued via the authenticated
// project-management connection. It binds one new document, ordered file IDs,
// names, sizes, SHA-256 digests and mutation ID; it never grants read/update/delete.
export async function importGrant(id,token,findGrant,now=Date.now()){
 const docId=uuid(id);
 if(!isHash(token))throw denied();
 const row=await findGrant(docId),expiry=Date.parse(row?.expires_at);
 if(!row||row.document_id!==docId||row.metadata?.mode!==IMPORT_MODE||
    !Number.isFinite(expiry)||expiry<=now||expiry>now+60*60*1000||
    await digest(token)!==row.token_hash)throw denied();
 const m=row.metadata,doc=cleanDocument(m.document);
 if(doc.id!==docId||!Array.isArray(doc.file_ids)||!Array.isArray(m.files)||
    doc.file_ids.length!==m.files.length)throw invalid();
 const files=m.files.map((f,i)=>{
  const ext=typeof f?.name==='string'?f.name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase():null;
  if(!ext||!Object.hasOwn(FILE_TYPES,ext)||f.id!==doc.file_ids[i]||
     !isHash(f.sha256)||!Number.isSafeInteger(f.size)||f.size<1||f.size>MAX_BYTES||
     /[\\/\x00-\x1f\x7f]/.test(f.name)||f.name.length>200||
     f.name.replace(/\.[^.]+$/,'').slice(0,199-ext.length)+'.'+ext!==f.name)
   throw invalid();
  return {id:uuid(f.id),name:f.name,size:f.size,sha256:f.sha256};
 });
 return {doc,files,mutationId:uuid(m.mutationId)};
}
function sameFile(f,g,docId){
 return f&&f.id===g.id&&f.document_id===docId&&f.uploaded_by===IMPORT_ACTOR.code&&
   f.name===g.name&&Number(f.size)===g.size&&f.sha256===g.sha256;
}
export async function chatgptUpload(form,findGrant,uploadWithLease){
 const grant=await importGrant(form.get('documentId'),form.get('apiImportToken'),findGrant);
 const fileId=uuid(form.get('fileId')),expected=grant.files.find(x=>x.id===fileId),file=form.get('file');
 if(!expected||!(file instanceof File)||file.size!==expected.size||file.name!==expected.name||
    await digest(new Uint8Array(await file.arrayBuffer()))!==expected.sha256)throw mismatch();
 const result=await uploadWithLease(form,IMPORT_ACTOR,true);
 if(!sameFile(result?.file,expected,grant.doc.id))throw new AppError(409,'保存内容が許可されたファイルと一致しません。');
 return {success:true,file:{id:expected.id,name:expected.name,size:expected.size,sha256:expected.sha256}};
}
export async function chatgptFinalize(p,findGrant,deps){
 const g=await importGrant(p.documentId,p.apiImportToken,findGrant);
 for(const expected of g.files){
  if(!sameFile(await deps.file(expected.id),expected,g.doc.id))throw new AppError(409,'まだ全ての添付ファイルが保存されていません。');
 }
 // Existing RPC commits the document and its first revision atomically.
 // Autofill from the grant, not caller JSON; replay uses the same mutation ID.
 const result=await documentAction({action:'save',document:g.doc,revision:0,mutationId:g.mutationId},IMPORT_ACTOR,deps);
 if(!result?.success||result.id!==g.doc.id||result.revision!==1)throw new Error('Unexpected save result');
 return {success:true,id:result.id,revision:result.revision,replayed:!!result.replayed,fileCount:g.files.length};
}
