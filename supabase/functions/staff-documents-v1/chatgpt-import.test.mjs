import test from 'node:test';
import assert from 'node:assert/strict';
import {digest,uploadDocument} from './core.mjs';
import {IMPORT_MODE,REPLACE_MODE,STAGED_REPLACE_MODE,isModernImportMode,importGrant,chatgptUpload,chatgptFinalize,chatgptStagedReplace} from './chatgpt-import.mjs';

async function fixture(){
 const documentId=crypto.randomUUID(),mutationId=crypto.randomUUID(),token='a'.repeat(64);
 const file1=new File(['%PDF-1.4\n'], '確認用.pdf'),file2=new File(['a,b\n1,2\n'],'確認用.csv');
 const files=await Promise.all([file1,file2].map(async f=>({id:crypto.randomUUID(),name:f.name,size:f.size,sha256:await digest(new Uint8Array(await f.arrayBuffer()))})));
 const doc={id:documentId,title:'API test',category:'その他',campus:'共通',academic_year:'2027年度',grades:[],description:'test',archived:true,pinned:false,current_file_id:files[0].id,file_ids:files.map(f=>f.id),search_reading:''};
 const row={document_id:documentId,token_hash:await digest(token),expires_at:new Date(Date.now()+30*60000).toISOString(),metadata:{mode:IMPORT_MODE,document:doc,mutationId,files}};
 const find=async id=>id===documentId?row:null;
 const stored=new Map(),objects=new Map(),saved=[];let current=0;
 const deps={currentRevision:async()=>current,file:async id=>stored.get(id),put:async(path,bytes)=>objects.set(path,bytes),insertFile:async f=>stored.set(f.id,f),save:async (d,rev,actor,mut,hash)=>{
  assert.equal(rev,row.metadata.expectedRevision||0); assert.equal(actor,'chatgpt-import'); assert.equal(mut,mutationId); assert.equal(d.id,documentId);
  if(saved.length){assert.equal(saved[0].hash,hash);return {success:true,id:d.id,revision:rev+1,replayed:true};}
  if(current!==rev)throw Object.assign(new Error('revision conflict'),{status:409});current=rev+1; saved.push({d,hash});return {success:true,id:d.id,revision:rev+1};
 }};
 const form=(f,index,t=token)=>{const d=new FormData();d.set('documentId',documentId);d.set('fileId',files[index].id);d.set('apiImportToken',t);d.set('file',f);return d;};
 const upload=(f,a,allowZip)=>uploadDocument(f,a,deps,{allowZip});
 const finalize=()=>chatgptFinalize({documentId,apiImportToken:token},find,deps);
 return {documentId,token,file1,file2,files,doc,row,find,stored,objects,saved,form,upload,finalize,deps,setRevision:r=>current=r};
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

test('ZIP requires a hash-bound import grant; malformed archive rejected',async()=>{
 const f=await fixture();
 const zip=Uint8Array.from(Buffer.from('UEsDBBQAAAAIAORzmF3zIsJxDwAAAA0AAAAKAAAAUkVBRE1FLnR4dCtJLS5RSCxKzsgsS+UCAFBLAQIUAxQAAAAIAORzmF3zIsJxDwAAAA0AAAAKAAAAAAAAAAAAAACAAQAAAABSRUFETUUudHh0UEsFBgAAAAABAAEAOAAAADcAAAAAAA==','base64'));
 const archive=new File([zip],'配布用.zip',{type:'application/zip'});
 const meta=f.files[0];meta.name=archive.name;meta.size=archive.size;meta.sha256=await digest(zip);
 // Even a normal privileged staff actor cannot use a ZIP upload.
 await assert.rejects(f.upload(f.form(archive,0),{code:'1234',level:4},true),e=>e.status===400);
 await assert.rejects(f.upload(f.form(archive,0),{code:'chatgpt-import',level:3},false),e=>e.status===400);
 const r=await chatgptUpload(f.form(archive,0),f.find,f.upload);assert.equal(r.file.sha256,meta.sha256);
 const f2=await fixture(), bad=new File([new Uint8Array([0x50,0x4b,3,4,0,0])],'不正.zip'),badMeta=f2.files[0];
 badMeta.name=bad.name;badMeta.size=bad.size;badMeta.sha256=await digest(new Uint8Array(await bad.arrayBuffer()));
 await assert.rejects(chatgptUpload(f2.form(bad,0),f2.find,f2.upload),e=>e.status===400);
});

test('ZIP path traversal is rejected even with a valid grant',async()=>{
 const f=await fixture();
 const bytes=Uint8Array.from(Buffer.from('UEsDBBQAAAAIAORzmF3zIsJxDwAAAA0AAAAOAAAALi4vb3V0c2lkZS50eHQrSS0uUUgsSs7ILEvlAgBQSwECFAMUAAAACADkc5hd8yLCcQ8AAAANAAAADgAAAAAAAAAAAAAAgAEAAAAALi4vb3V0c2lkZS50eHRQSwUGAAAAAAEAAQA8AAAAOwAAAAAA','base64'));
 const file=new File([bytes],'不正パス.zip');const meta=f.files[0];
 meta.name=file.name;meta.size=file.size;meta.sha256=await digest(bytes);
 await assert.rejects(chatgptUpload(f.form(file,0),f.find,f.upload),e=>e.status===400);
 assert.equal(f.stored.size,0);
});


test('existing document replacement preserves ID and increments the approved revision',async()=>{
 const f=await fixture();f.row.metadata.mode=REPLACE_MODE;f.row.metadata.expectedRevision=7;f.setRevision(7);
 await chatgptUpload(f.form(f.file1,0),f.find,f.upload);
 await chatgptUpload(f.form(f.file2,1),f.find,f.upload);
 const result=await f.finalize();assert.equal(result.id,f.documentId);assert.equal(result.revision,8);
 assert.equal((await f.finalize()).replayed,true);assert.equal(f.saved.length,1);
});
test('replacement requires positive expected revision and refuses stale edits',async()=>{
 const f=await fixture();f.row.metadata.mode=REPLACE_MODE;f.row.metadata.expectedRevision=0;
 await assert.rejects(importGrant(f.documentId,f.token,f.find),e=>e.status===400);
 f.row.metadata.expectedRevision=3;f.setRevision(4);
 await chatgptUpload(f.form(f.file1,0),f.find,f.upload);
 await chatgptUpload(f.form(f.file2,1),f.find,f.upload);
 await assert.rejects(f.finalize(),e=>e.status===409);assert.equal(f.saved.length,0);
});
async function stage(f){
 const m=f.row.metadata;m.mode=STAGED_REPLACE_MODE;m.expectedRevision=2;m.ready=true;
 m.payloads={};for(let i=0;i<f.files.length;i++){const bytes=new Uint8Array(await [f.file1,f.file2][i].arrayBuffer());m.payloads[f.files[i].id]=[Buffer.from(bytes).toString('base64')];}
 f.setRevision(2);
 return {documentId:f.documentId,mutationId:m.mutationId};
}
test('private staged job only executes the exact administrator-approved replacement, without passing a token',async()=>{
 const f=await fixture(),p=await stage(f);
 assert.equal(isModernImportMode(REPLACE_MODE),true);assert.equal(isModernImportMode(STAGED_REPLACE_MODE),true);
 await assert.rejects(importGrant(f.documentId,f.token,f.find),e=>e.status===401);
 await assert.rejects(chatgptStagedReplace({...p,mutationId:crypto.randomUUID()},f.find,f.deps,f.upload),e=>e.status===401);
 f.row.metadata.ready=false;await assert.rejects(chatgptStagedReplace(p,f.find,f.deps,f.upload),e=>e.status===401);f.row.metadata.ready=true;
 assert.equal(f.stored.size,0);
 const result=await chatgptStagedReplace(p,f.find,f.deps,f.upload);assert.equal(result.id,f.documentId);assert.equal(result.revision,3);assert.equal(f.stored.size,2);
 assert.equal((await chatgptStagedReplace(p,f.find,f.deps,f.upload)).replayed,true);assert.equal(f.saved.length,1);
});
test('staged tampered payload and stale revisions leave old document unchanged',async()=>{
 const f=await fixture(),p=await stage(f);const key=f.files[1].id,original=f.row.metadata.payloads[key];
 f.row.metadata.payloads[key]=[Buffer.from('wrong').toString('base64')];
 await assert.rejects(chatgptStagedReplace(p,f.find,f.deps,f.upload),e=>e.status===403);assert.equal(f.objects.size,0);
 f.row.metadata.payloads[key]=original;f.setRevision(3);
 await assert.rejects(chatgptStagedReplace(p,f.find,f.deps,f.upload),e=>e.status===409);assert.equal(f.objects.size,0);assert.equal(f.saved.length,0);
});
