import {AppError,MAX_BYTES,FILE_TYPES,cleanDocument,digest,uuid,documentAction} from './core.mjs';

export const IMPORT_MODE='chatgpt-batch-v1';
export const REPLACE_MODE='chatgpt-replace-v1';
export const STAGED_REPLACE_MODE='chatgpt-staged-replace-v1';
export const isModernImportMode=mode=>[IMPORT_MODE,REPLACE_MODE,STAGED_REPLACE_MODE].includes(mode);
const IMPORT_ACTOR=Object.freeze({code:'chatgpt-import',level:3});
const denied=()=>new AppError(401,'資料登録の許可が無効か期限切れです。');
const invalid=()=>new AppError(400,'資料登録の許可内容を確認してください。');
const mismatch=()=>new AppError(403,'許可されたファイルと一致しません。');
const isHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);

function validRow(row,id,now){
 const expiry=Date.parse(row?.expires_at);
 return row && row.document_id===id && Number.isFinite(expiry) && expiry>now && expiry<=now+60*60*1000;
}
// Only an administrator-issued, expiring grant can specify the document,
// expected revision, ordered attachments, hashes, mutation and metadata.
function parseGrant(row,docId){
 const m=row.metadata,doc=cleanDocument(m.document);
 if(doc.id!==docId||!Array.isArray(doc.file_ids)||!Array.isArray(m.files)||
    doc.file_ids.length!==m.files.length)throw invalid();
 const expectedRevision=m.mode===IMPORT_MODE?0:m.expectedRevision;
 if(m.mode===IMPORT_MODE&&m.expectedRevision!==undefined&&m.expectedRevision!==0)throw invalid();
 if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||
    (m.mode!==IMPORT_MODE&&expectedRevision<1))throw invalid();
 const files=m.files.map((f,i)=>{
  const ext=typeof f?.name==='string'?f.name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase():null;
  if(!ext||!Object.hasOwn(FILE_TYPES,ext)||f.id!==doc.file_ids[i]||
     !isHash(f.sha256)||!Number.isSafeInteger(f.size)||f.size<1||f.size>MAX_BYTES||
     /[\\/\x00-\x1f\x7f]/.test(f.name)||f.name.length>200||
     f.name.replace(/\.[^.]+$/,'').slice(0,199-ext.length)+'.'+ext!==f.name)
   throw invalid();
  return {id:uuid(f.id),name:f.name,size:f.size,sha256:f.sha256};
 });
 return {doc,files,mutationId:uuid(m.mutationId),expectedRevision};
}
export async function importGrant(id,token,findGrant,now=Date.now()){
 const docId=uuid(id);
 if(!isHash(token))throw denied();
 const row=await findGrant(docId);
 if(!validRow(row,docId,now)||![IMPORT_MODE,REPLACE_MODE].includes(row.metadata?.mode)||
    await digest(token)!==row.token_hash)throw denied();
 return parseGrant(row,docId);
}
function sameFile(f,g,docId){
 return f&&f.id===g.id&&f.document_id===docId&&f.uploaded_by===IMPORT_ACTOR.code&&
   f.name===g.name&&Number(f.size)===g.size&&f.sha256===g.sha256;
}
async function uploadGranted(grant,form,uploadWithLease){
 const fileId=uuid(form.get('fileId')),expected=grant.files.find(x=>x.id===fileId),file=form.get('file');
 if(form.get('documentId')!==grant.doc.id||!expected||!(file instanceof File)||file.size!==expected.size||file.name!==expected.name||
    await digest(new Uint8Array(await file.arrayBuffer()))!==expected.sha256)throw mismatch();
 const result=await uploadWithLease(form,IMPORT_ACTOR,true);
 if(!sameFile(result?.file,expected,grant.doc.id))throw new AppError(409,'保存内容が許可されたファイルと一致しません。');
 return {success:true,file:{id:expected.id,name:expected.name,size:expected.size,sha256:expected.sha256}};
}
export async function chatgptUpload(form,findGrant,uploadWithLease){
 const grant=await importGrant(form.get('documentId'),form.get('apiImportToken'),findGrant);
 return uploadGranted(grant,form,uploadWithLease);
}
async function finalizeGranted(g,deps){
 for(const expected of g.files){
  if(!sameFile(await deps.file(expected.id),expected,g.doc.id))throw new AppError(409,'まだ全ての添付ファイルが保存されていません。');
 }
 // This existing RPC locks the original document, compares the revision,
 // preserves its history and atomically commits the new attachment list.
 const result=await documentAction({action:'save',document:g.doc,revision:g.expectedRevision,mutationId:g.mutationId},IMPORT_ACTOR,deps);
 if(!result?.success||result.id!==g.doc.id||result.revision!==g.expectedRevision+1)throw new Error('Unexpected save result');
 return {success:true,id:result.id,revision:result.revision,replayed:!!result.replayed,fileCount:g.files.length};
}
export async function chatgptFinalize(p,findGrant,deps){
 return finalizeGranted(await importGrant(p.documentId,p.apiImportToken,findGrant),deps);
}
// Connector-only fallback: an administrator places the exact bytes in the
// restricted imports table and explicitly arms the job before sending a
// worker notification. The notification contains no token or attachment bytes.
// It cannot authorize new data, change metadata, inspect files, or choose a
// different target; replay can only commit the already approved mutation.
export async function chatgptStagedReplace(p,findGrant,deps,uploadWithLease,now=Date.now()){
 const id=uuid(p.documentId),mutation=uuid(p.mutationId),row=await findGrant(id);
 if(!validRow(row,id,now)||row.metadata?.mode!==STAGED_REPLACE_MODE||
    row.metadata?.ready!==true||row.metadata?.mutationId!==mutation)throw denied();
 const g=parseGrant(row,id),payloads=row.metadata.payloads;
 // Keep connector fallback to a bounded total. Ordinary multipart supports
 // up to 20 MB per file and up to 20 attachments, as before.
 if(g.files.reduce((n,f)=>n+f.size,0)>MAX_BYTES||!payloads||typeof payloads!=='object'||
    Array.isArray(payloads)||Object.keys(payloads).length!==g.files.length)throw invalid();
 const forms=[];
 // Verify the entire manifest and the staged bytes before any upload.
 for(const expected of g.files){
  const parts=payloads[expected.id];
  if(!Array.isArray(parts)||!parts.length||parts.length>128)throw invalid();
  const bytes=new Uint8Array(expected.size);let offset=0;
  for(const part of parts){
   if(typeof part!=='string'||part.length>1000000||part.length%4||!(/^[A-Za-z0-9+/]+={0,2}$/).test(part))throw invalid();
   let bin;try{bin=atob(part);}catch{throw invalid();}
   if(offset+bin.length>bytes.length)throw mismatch();
   for(let i=0;i<bin.length;i++)bytes[offset+i]=bin.charCodeAt(i);
   offset+=bin.length;
  }
  if(offset!==expected.size||await digest(bytes)!==expected.sha256)throw mismatch();
  const form=new FormData();form.set('documentId',id);form.set('fileId',expected.id);form.set('file',new File([bytes],expected.name));forms.push(form);
 }
 // If a concurrent editor won, do not write new files. All uploaded files
 // permit an idempotent finalize replay (RPC checks the same mutation/hash).
 const current=await deps.currentRevision(id);
 if(current!==g.expectedRevision){
  if(!(await Promise.all(g.files.map(async f=>sameFile(await deps.file(f.id),f,id)))).every(Boolean))throw new AppError(409,'別の変更が保存されています。');
 }else{
  for(const form of forms)await uploadGranted(g,form,uploadWithLease);
 }
 const result=await finalizeGranted(g,deps);
 // No raw bytes, names or capability tokens in the public worker response.
 return {success:true,id:result.id,revision:result.revision,replayed:result.replayed,fileCount:result.fileCount};
}
