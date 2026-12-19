import test from 'node:test';
import assert from 'node:assert/strict';
import {digest,uploadDocument} from './core.mjs';
import {IMPORT_MODE,importGrant,chatgptUpload,chatgptFinalize} from './chatgpt-import.mjs';

async function fixture(){
 const documentId=crypto.randomUUID(),mutationId=crypto.randomUUID(),token='a'.repeat(64);
 const file1=new File(['%PDF-1.4\n'], '確認用.pdf'),file2=new File(['a,b\n1,2\n'],'確認用.csv');
 const files=await Promise.all([file1,file2].map(async f=>({id:crypto.randomUUID(),name:f.name,size:f.size,sha256:await digest(new Uint8Array(await f.arrayBuffer()))})));
 const doc={id:documentId,title:'API test',category:'その他',campus:'共通',academic_year:'2027年度',grades:[],description:'test',archived:true,pinned:false,current_file_id:files[0].id,file_ids:files.map(f=>f.id),search_reading:''};
 const row={document_id:documentId,token_hash:await digest(token),expires_at:new Date(Date.now()+30*60000).toISOString(),metadata:{mode:IMPORT_MODE,document:doc,mutationId,files}};
 const find=async id=>id===documentId?row:null;
 const stored=new Map(),objects=new Map(),saved=[];
 const deps={file:async id=>stored.get(id),put:async(path,bytes)=>objects.set(path,bytes),insertFile:async f=>stored.set(f.id,f),save:async (d,rev,actor,mut,hash)=>{
  assert.equal(rev,0); assert.equal(actor,'chatgpt-import'); assert.equal(mut,mutationId); assert.equal(d.id,documentId);
  if(saved.length){assert.equal(saved[0].hash,hash);return {success:true,id:d.id,revision:1,replayed:true};}
  saved.push({d,hash});return {success:true,id:d.id,revision:1};
 }};
 const form=(f,index,t=token)=>{const d=new FormData();d.set('documentId',documentId);d.set('fileId',files[index].id);d.set('apiImportToken',t);d.set('file',f);return d;};
 const upload=(f,a)=>uploadDocument(f,a,deps);
 const finalize=()=>chatgptFinalize({documentId,apiImportToken:token},find,deps);
 return {documentId,token,file1,file2,files,doc,row,find,stored,objects,saved,form,upload,finalize};
}
test('reject wrong, unknown and expired capability and legacy grants',async()=>{
 const f=await fixture(); const rejects=(id,token)=>assert.rejects(importGrant(id,token,f.find),e=>e.status===401);
 await rejects(f.documentId,'b'.repeat(64));
 await rejects(crypto.randomUUID(),f.token);
 f.row.expires_at=new Date(Date.now()-1000).toISOString();await rejects(f.documentId,f.token);
 f.row.expires_at=new Date(Date.now()+30*60000).toISOString();f.row.metadata.mode='legacy';await rejects(f.documentId,f.token);
});
test('wrong name, content and file ID cannot upload',async()=>{
 const f=await fixture();
 for(const form of [f.form(new File(['%PDF-1.4\n'],'wrong.pdf'),0),f.form(new File(['%PDF-1.5\n'],'確認用.pdf'),0),f.form(f.file1,1)]){
  await assert.rejects(chatgptUpload(form,f.find,f.upload),e=>e.status===403);
 }
 assert.equal(f.stored.size,0);
});
test('incomplete save rejected; 2-file save and replay use existing core',async()=>{
 const f=await fixture();
 await assert.rejects(f.finalize(),e=>e.status===409);
 const a=await chatgptUpload(f.form(f.file1,0),f.find,f.upload);assert.equal(a.file.sha256,f.files[0].sha256);
 await assert.rejects(f.finalize(),e=>e.status===409);
 await chatgptUpload(f.form(f.file2,1),f.find,f.upload);
 await chatgptUpload(f.form(f.file1,0),f.find,f.upload);
 assert.equal(f.stored.size,2);assert.equal(f.objects.size,2);
 const saved=await f.finalize();assert.equal(saved.fileCount,2);assert.equal(saved.revision,1);
 assert.deepEqual(f.saved[0].d.file_ids,f.doc.file_ids);
 assert.equal((await f.finalize()).replayed,true);assert.equal(f.saved.length,1);
});
test('grant cannot retarget file order or use unsafe filename',async()=>{
 const f=await fixture();f.row.metadata.files.reverse();await assert.rejects(importGrant(f.documentId,f.token,f.find),e=>e.status===400);
 f.row.metadata.files.reverse(); f.row.metadata.files[0].name='../確認用.pdf';await assert.rejects(importGrant(f.documentId,f.token,f.find),e=>e.status===400);
});
