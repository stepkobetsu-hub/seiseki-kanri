import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {documentAction,uploadDocument,cleanDocument,requireActor,MAX_BYTES,permanentDelete} from '../supabase/functions/staff-documents-v1/core.mjs';
if(!globalThis.crypto)globalThis.crypto=webcrypto;
const id='00000000-0000-4000-a000-000000000001',fileId='00000000-0000-4000-a000-000000000002',mutationId='00000000-0000-4000-a000-000000000003';
const doc={id,title:'冬休み講習案内',category:'季節講習',campus:'神領校',academic_year:'2026年度',grades:['中1'],description:'料金と申込',archived:false,pinned:true,current_file_id:fileId};
const actor={code:'test-staff',level:3};
test('all staff can read; levels 1 and 2 cannot save, regardless of body claims',async()=>{
 for(const level of [1,2,3,4])assert.equal((await documentAction({action:'list'},{code:'test',level},{list:async()=>[doc]})).documents.length,1);
 for(const level of [1,2])await assert.rejects(documentAction({action:'save',permissionLevel:4,document:doc,revision:0,mutationId},{code:'test',level},{}),e=>e.status===403);
 for(const a of [null,{code:'',level:4},{code:'test',level:0}])assert.throws(()=>requireActor(a),e=>e.status===401);
});
test('metadata accepts optional grades, rejects oversized or invalid input and query injection IDs',()=>{
 assert.equal(cleanDocument(doc).title,doc.title);assert.deepEqual(cleanDocument({...doc,grades:[]}).grades,[]);
 for(const change of [{id:id+'&select=*'},{title:''},{title:'a'.repeat(151)},{category:'任意'},{academic_year:'2026'},{campus:'外部校'},{grades:['不明']},{archived:'false'},{description:'a'.repeat(2001)}])assert.throws(()=>cleanDocument({...doc,...change}));
});
test('save passes a stable content hash for atomic replay and optimistic concurrency',async()=>{
 const calls=[];const deps={save:async(...args)=>{calls.push(args);return {success:true};}};
 await documentAction({action:'save',document:doc,revision:1,mutationId},actor,deps);
 await documentAction({action:'save',document:doc,revision:1,mutationId},actor,deps);
 assert.deepEqual(calls[0],calls[1]);assert.equal(calls[0][1],1);assert.equal(calls[0][2],actor.code);assert.match(calls[0][4],/^[0-9a-f]{64}$/);
});
test('only files linked to a saved document can be opened, including old versions',async()=>{
 let signed=false;const deps={isLinked:async()=>false,sign:async()=>{signed=true;}};
 await assert.rejects(documentAction({action:'open',id,fileId},actor,deps),e=>e.status===404);assert.equal(signed,false);
 const result=await documentAction({action:'open',id,fileId},actor,{isLinked:async()=>true,file:async()=>({document_id:id,path:'old.pdf',name:'旧版.pdf'}),sign:async path=>'signed:'+path});assert.equal(result.url,'signed:old.pdf');
 await assert.rejects(documentAction({action:'open',id,fileId},actor,{isLinked:async()=>true,file:async()=>({document_id:mutationId})}),e=>e.status===404);
});
function form(file=new File(['%PDF-1.7\nexample\n%%EOF'],'案内.pdf',{type:'application/pdf'})){
 const f=new FormData();f.set('documentId',id);f.set('fileId',fileId);f.set('file',file);return f;
}
test('upload validates bytes and size, retries idempotently, rejects changed content',async()=>{
 let row,puts=0;const deps={file:async()=>row,put:async()=>puts++,insertFile:async r=>{row=r;}};
 const first=await uploadDocument(form(),actor,deps);assert.equal(first.file.document_id,id);assert.equal(puts,1);
 await uploadDocument(form(),actor,deps);assert.equal(puts,1);
 await assert.rejects(uploadDocument(form(new File(['%PDF-1.7\ndifferent'],'案内.pdf')),actor,deps),e=>e.status===409);
 await assert.rejects(uploadDocument(form(new File(['<html>fake</html>'],'fake.pdf')),actor,deps),e=>e.status===400);
 const huge={get:k=>k==='documentId'?id:k==='fileId'?fileId:{size:MAX_BYTES+1,arrayBuffer:async()=>new ArrayBuffer(0)}};
 await assert.rejects(uploadDocument(huge,actor,deps),e=>e.status===413);
 await assert.rejects(uploadDocument(form(),{code:'reader',level:2},deps),e=>e.status===403);
 await assert.rejects(uploadDocument(form(),{code:'other',level:3},deps),e=>e.status===409);
});

function officeZip(part){
 const local=[],central=[];let offset=0;
 for(const name of ['[Content_Types].xml',part]){
  const n=Buffer.from(name),l=Buffer.alloc(30),c=Buffer.alloc(46);
  l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(n.length,26);
  c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);
  local.push(l,n);central.push(c,n);offset+=l.length+n.length;
 }
 const dir=Buffer.concat(central),end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(2,8);end.writeUInt16LE(2,10);end.writeUInt32LE(dir.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...local,dir,end]);
}
test('multi-format uploads preserve extension and correct storage content type',async()=>{
 const ole=Buffer.alloc(512);Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]).copy(ole);
 const cases=[
  ['一覧.XLSX',officeZip('xl/workbook.xml'),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['文書.docx',officeZip('word/document.xml'),'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['説明.pptx',officeZip('ppt/presentation.xml'),'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['一覧.xls',ole,'application/vnd.ms-excel'],['文書.doc',ole,'application/msword'],['説明.ppt',ole,'application/vnd.ms-powerpoint'],
  ['表.csv',Buffer.from('名前,点数\n生徒,100\n'),'text/csv']
 ];
 for(const [name,bytes,mime] of cases){
  let row,stored;const deps={file:async()=>row,put:async(...args)=>{stored=args;},insertFile:async r=>{row=r;}};
  const ext=name.split('.').at(-1).toLowerCase();
  const result=await uploadDocument(form(new File([bytes],name,{type:'application/octet-stream'})),actor,deps);
  assert.equal(result.file.name,name.slice(0,-ext.length)+ext);assert.equal(result.file.path,id+'/'+fileId+'.'+ext);assert.equal(stored[3],mime);assert.deepEqual(Buffer.from(stored[1]),bytes);
  await uploadDocument(form(new File([bytes],name)),actor,deps);
 }
});
test('rejects unsupported files, corrupted Office containers and renamed wrong Office type',async()=>{
 for(const file of [new File(['test'],'file.exe'),new File(['test'],'file.docx'),new File([officeZip('xl/workbook.xml')],'file.docx'),new File([officeZip('xl/workbook.xml').subarray(0,40)],'broken.xlsx'),new File(['not ole'],'file.xls'),new File([Uint8Array.of(0,1)],'file.csv')]){
  await assert.rejects(uploadDocument(form(file),actor,{}),e=>e.status===400);
 }
});
test('Office file history uses original path and filename',async()=>{
 const result=await documentAction({action:'open',id,fileId},actor,{isLinked:async()=>true,file:async()=>({document_id:id,path:id+'/'+fileId+'.xlsx',name:'旧版.xlsx'}),sign:async path=>'signed:'+path});
 assert.equal(result.name,'旧版.xlsx');assert.match(result.url,/\.xlsx$/);
});

test('multiple attachment IDs and reading validated, old save remains compatible',()=>{
 assert.deepEqual(cleanDocument(doc),doc);
 const next={...doc,file_ids:[fileId,mutationId],search_reading:'ふゆやすみ'};
 assert.deepEqual(cleanDocument(next).file_ids,[fileId,mutationId]);assert.equal(cleanDocument(next).search_reading,'ふゆやすみ');
 for(const change of [{file_ids:[]},{file_ids:[fileId,fileId]},{file_ids:[mutationId,fileId]},{file_ids:[fileId,'not-uuid']},{file_ids:Array(21).fill(fileId)},{search_reading:'a'.repeat(501)}])assert.throws(()=>cleanDocument({...doc,...change}));
});

test('permanent deletion requires level 4, explicit confirmed request and correct revision',async()=>{
 const req={action:'delete',id,revision:3,confirm:true},calls=[];
 const deps={deleteDocument:async(...args)=>{calls.push(args);return {success:true};}};
 for(const level of [1,2,3])await assert.rejects(documentAction(req,{code:'test',level},deps),e=>e.status===403);
 for(const p of [{...req,confirm:false},{...req,revision:0},{...req,id:'bad'}])await assert.rejects(documentAction(p,{code:'admin',level:4},deps),e=>e.status===400);
 assert.deepEqual(calls,[]);assert.equal((await documentAction(req,{code:'admin',level:4},deps)).success,true);
 assert.deepEqual(calls,[[id,3]]);
});
test('physical deletion only touches that document and finalizes only after all storage batches',async()=>{
 const paths=Array.from({length:201},(_,i)=>id+'/fixture-'+i+'.pdf'),calls=[];
 const deps={begin:async()=>({paths,finished:false}),remove:async batch=>calls.push(batch),finish:async d=>{calls.push(d);return {success:true};}};
 assert.equal((await permanentDelete(id,3,deps)).success,true);
 assert.deepEqual(calls.slice(0,-1).map(x=>x.length),[100,100,1]);assert.equal(calls.at(-1),id);
 calls.length=0;await assert.rejects(permanentDelete(id,3,{...deps,begin:async()=>({paths:[mutationId+'/other.pdf']})}));assert.deepEqual(calls,[]);
 calls.length=0;await assert.rejects(permanentDelete(id,3,{...deps,remove:async()=>{throw new Error('storage unavailable');}}));assert.deepEqual(calls,[]);
 assert.deepEqual(await permanentDelete(id,3,{...deps,begin:async()=>({finished:true})}),{success:true});assert.deepEqual(calls,[]);
});

test('学習資料 is a supported document category',()=>{assert.equal(cleanDocument({...doc,category:'学習資料'}).category,'学習資料');});
