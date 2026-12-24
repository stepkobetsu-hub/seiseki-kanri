export const MAX_BYTES=20*1024*1024;
export const FILE_TYPES=Object.freeze({"pdf":"application/pdf","xlsx":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","xls":"application/vnd.ms-excel","docx":"application/vnd.openxmlformats-officedocument.wordprocessingml.document","doc":"application/msword","pptx":"application/vnd.openxmlformats-officedocument.presentationml.presentation","ppt":"application/vnd.ms-powerpoint","csv":"text/csv","zip":"application/zip"});
const OFFICE_PARTS={xlsx:'xl/workbook.xml',docx:'word/document.xml',pptx:'ppt/presentation.xml'};
const FILE_LIMIT_MESSAGE='ファイルは1点20MBまでです。';
function fileExt(name){return String(name||'').match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase()||'';}
function hasPrefix(bytes,prefix){return prefix.every((byte,i)=>bytes[i]===byte);}
// Inspect the ZIP central directory without decompressing user files.
function officeZip(bytes,ext){
 if(bytes.length<22||!hasPrefix(bytes,[0x50,0x4b,3,4]))return false;
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),dec=new TextDecoder();
 let end=-1;for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--){
  if(v.getUint32(i,true)===0x06054b50&&i+22+v.getUint16(i+20,true)===bytes.length){end=i;break;}
 }
 if(end<0||v.getUint16(end+4,true)||v.getUint16(end+6,true)||v.getUint16(end+8,true)!==v.getUint16(end+10,true))return false;
 const count=v.getUint16(end+10,true),offset=v.getUint32(end+16,true),limit=offset+v.getUint32(end+12,true);
 if(!count||limit!==end)return false;
 const names=new Set();let i=offset;
 for(let j=0;j<count;j++){
  if(i+46>limit||v.getUint32(i,true)!==0x02014b50||(v.getUint16(i+8,true)&1))return false;
  const len=v.getUint16(i+28,true),next=i+46+len+v.getUint16(i+30,true)+v.getUint16(i+32,true),local=v.getUint32(i+42,true);
  if(next>limit||local+30>offset||v.getUint32(local,true)!==0x04034b50)return false;
  names.add(dec.decode(bytes.subarray(i+46,i+46+len)));i=next;
 }
 return i===limit&&names.has('[Content_Types].xml')&&names.has(OFFICE_PARTS[ext]);
}
// Generic ZIP archives are accepted only via a hash-bound administrator import.
// Validate archive structure, reject encrypted entries, path traversal, symlinks,
// unsupported compression and excessive expanded size. Never extract on server.
function distributionZip(bytes){
 if(bytes.length<22||!hasPrefix(bytes,[0x50,0x4b,3,4]))return false;
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),dec=new TextDecoder('utf-8',{fatal:true});
 let end=-1;for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--){
  if(v.getUint32(i,true)===0x06054b50&&i+22+v.getUint16(i+20,true)===bytes.length){end=i;break;}
 }
 if(end<0||v.getUint16(end+4,true)||v.getUint16(end+6,true)||v.getUint16(end+8,true)!==v.getUint16(end+10,true))return false;
 const count=v.getUint16(end+10,true),offset=v.getUint32(end+16,true),limit=offset+v.getUint32(end+12,true);
 if(!count||count>2000||limit!==end)return false;
 const names=new Set();let i=offset,total=0;
 for(let j=0;j<count;j++){
  if(i+46>limit||v.getUint32(i,true)!==0x02014b50)return false;
  const flags=v.getUint16(i+8,true),method=v.getUint16(i+10,true),packed=v.getUint32(i+20,true),expanded=v.getUint32(i+24,true);
  const len=v.getUint16(i+28,true),next=i+46+len+v.getUint16(i+30,true)+v.getUint16(i+32,true),local=v.getUint32(i+42,true);
  if((flags&0x41)||![0,8].includes(method)||v.getUint16(i+34,true)||!len||next>limit||local+30>offset||v.getUint32(local,true)!==0x04034b50)return false;
  if(v.getUint16(local+6,true)!==flags||v.getUint16(local+8,true)!==method)return false;
  const localLen=v.getUint16(local+26,true),data=local+30+localLen+v.getUint16(local+28,true);
  if(localLen!==len||data>offset||packed>offset-data||((v.getUint32(i+38,true)>>>16)&0xf000)===0xa000)return false;
  let name;try{name=dec.decode(bytes.subarray(i+46,i+46+len));if(dec.decode(bytes.subarray(local+30,local+30+localLen))!==name)return false;}catch{return false;}
  if(!name||name.startsWith('/')||/^[a-z]:/i.test(name)||name.includes('\\')||/[\u0000-\u001f\u007f]/.test(name)||name.split('/').some(p=>p==='..'||p==='.')||names.has(name))return false;
  names.add(name);total+=expanded;if(total>100*1024*1024)return false;i=next;
 }
 return i===limit;
}
function validFile(bytes,ext){
 if(ext==='zip')return distributionZip(bytes);
 if(ext==='pdf')return hasPrefix(bytes,[37,80,68,70,45]);
 if(Object.hasOwn(OFFICE_PARTS,ext))return officeZip(bytes,ext);
 if(['xls','doc','ppt'].includes(ext))return bytes.length>=512&&hasPrefix(bytes,[0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]);
 if(ext==='csv'){
  if(hasPrefix(bytes,[0xff,0xfe])||hasPrefix(bytes,[0xfe,0xff]))return bytes.length%2===0&&bytes.length>2;
  return !bytes.some(b=>b===0||b<9||(b>13&&b<32));
 }
 return false;
}
export const CATEGORIES=['季節講習','模試','学習資料','進路資料','教室案内','申込書・届出','講師','その他'];
export const GRADES=['小学生','中1','中2','中3','高校生','保護者','講師'];
export class AppError extends Error{constructor(status,message){super(message);this.status=status;}}
export function uuid(x){if(typeof x!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x))throw new AppError(400,'資料IDを確認してください。');return x;}
export async function digest(value){const bytes=typeof value==='string'?new TextEncoder().encode(value):value;return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');}
export function requireActor(a,write=false){if(!a||![1,2,3,4].includes(a.level)||!a.code)throw new AppError(401,'スタッフ用アプリからログインしてください。');if(write&&a.level<3)throw new AppError(403,'資料の登録・変更には権限3以上が必要です。');}
export function cleanDocument(p){
 uuid(p.id);uuid(p.current_file_id);
 const text=(v,n)=>{if(typeof v!=='string'||v.trim().length>n)throw new AppError(400,'入力内容の長さを確認してください。');return v.trim();};
 const title=text(p.title,150),description=text(p.description,2000);
 let fileFields={};
 if(Object.hasOwn(p,'file_ids')){
  if(!Array.isArray(p.file_ids)||p.file_ids.length<1||p.file_ids.length>20||p.file_ids[0]!==p.current_file_id||new Set(p.file_ids).size!==p.file_ids.length)throw new AppError(400,'添付ファイルは1〜20点までです。');
  fileFields.file_ids=p.file_ids.map(uuid);
 }
 if(Object.hasOwn(p,'search_reading'))fileFields.search_reading=text(p.search_reading,500);
 if(!title||!CATEGORIES.includes(p.category)||!['共通','神領校','大手町校'].includes(p.campus)||!(/^(20\d{2}年度|通年)$/.test(p.academic_year)))throw new AppError(400,'資料名・分類・校舎・年度を確認してください。');
 if(!Array.isArray(p.grades)||p.grades.length>GRADES.length||p.grades.some(g=>!GRADES.includes(g))||typeof p.archived!=='boolean'||typeof p.pinned!=='boolean')throw new AppError(400,'対象学年と表示設定を確認してください。');
 return {id:p.id,title,category:p.category,campus:p.campus,academic_year:p.academic_year,grades:[...new Set(p.grades)].sort(),description,archived:p.archived,pinned:p.pinned,current_file_id:p.current_file_id,...fileFields};
}
export async function uploadDocument(form,actor,deps,{allowZip=false}={}){
 requireActor(actor,true);const documentId=uuid(form.get('documentId')),fileId=uuid(form.get('fileId')),file=form.get('file');
 if(!file||typeof file.arrayBuffer!=='function'||!file.size||file.size>MAX_BYTES)throw new AppError(413,FILE_LIMIT_MESSAGE);
 const ext=fileExt(file.name),mime=Object.hasOwn(FILE_TYPES,ext)?FILE_TYPES[ext]:null;
 if(!mime||(ext==='zip'&&(!allowZip||actor.code!=='chatgpt-import')))throw new AppError(400,'PDF・Excel・Word・PowerPoint・CSVファイルを選択してください。');
 const bytes=new Uint8Array(await file.arrayBuffer());
 if(!bytes.length||bytes.length>MAX_BYTES)throw new AppError(413,FILE_LIMIT_MESSAGE);
 if(!validFile(bytes,ext))throw new AppError(400,'ファイルの内容と拡張子が一致しているか確認してください。');
 const hash=await digest(bytes),old=await deps.file(fileId);
 if(old){if(old.document_id!==documentId||old.sha256!==hash||old.uploaded_by!==actor.code||!old.path.endsWith('.'+ext))throw new AppError(409,'別のファイルが登録されています。もう一度選択してください。');return {success:true,file:old};}
 const row={id:fileId,document_id:documentId,name:file.name.replace(/[\x00-\x1f\x7f]/g,'').replace(/\.[^.]+$/,'').slice(0,199-ext.length)+'.'+ext,size:bytes.length,sha256:hash,path:documentId+'/'+fileId+'.'+ext,uploaded_by:actor.code};
 await deps.put(row.path,bytes,hash,mime);await deps.insertFile(row);
 const saved=await deps.file(fileId);
 if(!saved||saved.document_id!==documentId||saved.sha256!==hash||saved.uploaded_by!==actor.code||saved.path!==row.path)throw new AppError(409,'ファイルの保存内容が競合しました。');
 return {success:true,file:saved};
}
// The protected database marker persists across retries until all storage objects are gone.
export async function permanentDelete(id,revision,deps){
 const result=await deps.begin(id,revision);
 if(result.finished)return {success:true};
 if(!Array.isArray(result.paths)||result.paths.some(p=>typeof p!=='string'||!p.startsWith(id+'/')))throw new Error('Unexpected deletion path');
 for(let i=0;i<result.paths.length;i+=100)await deps.remove(result.paths.slice(i,i+100));
 return deps.finish(id);
}
export async function documentAction(p,actor,deps){
 requireActor(actor);
 if(p.action==='list')return {success:true,actor,documents:await deps.list()};
 if(p.action==='history')return {success:true,versions:await deps.history(uuid(p.id))};
 if(p.action==='open'){
  const id=uuid(p.id);const fileId=uuid(p.fileId);
  if(!await deps.isLinked(id,fileId))throw new AppError(404,'資料が見つかりません。');
  const f=await deps.file(fileId);if(!f||f.document_id!==id)throw new AppError(404,'資料が見つかりません。');
  return {success:true,url:await deps.sign(f.path),name:f.name};
 }
 if(p.action==='delete'){
  if(actor.level!==4)throw new AppError(403,'完全削除は権限4の管理者のみ実行できます。');
  const id=uuid(p.id);
  if(p.confirm!==true||!Number.isInteger(p.revision)||p.revision<1)throw new AppError(400,'完全削除の確認と版番号が必要です。');
  return deps.deleteDocument(id,p.revision);
 }
 if(p.action==='save'){
  requireActor(actor,true);const doc=cleanDocument(p.document);uuid(p.mutationId);
  if(!Number.isInteger(p.revision)||p.revision<0)throw new AppError(400,'版番号を確認してください。');
  return deps.save(doc,p.revision,actor.code,p.mutationId,await digest(JSON.stringify(doc)));
 }
 throw new AppError(400,'操作を確認してください。');
}
