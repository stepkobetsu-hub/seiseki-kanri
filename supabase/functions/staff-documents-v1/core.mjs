export const MAX_BYTES=20*1024*1024;
export const CATEGORIES=['季節講習','模試','進路資料','教室案内','申込書・届出','その他'];
export const GRADES=['小学生','中1','中2','中3','高校生','保護者','講師'];
export class AppError extends Error{constructor(status,message){super(message);this.status=status;}}
export function uuid(x){if(typeof x!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x))throw new AppError(400,'資料IDを確認してください。');return x;}
export async function digest(value){const bytes=typeof value==='string'?new TextEncoder().encode(value):value;return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');}
export function requireActor(a,write=false){if(!a||![1,2,3,4].includes(a.level)||!a.code)throw new AppError(401,'スタッフ用アプリからログインしてください。');if(write&&a.level<3)throw new AppError(403,'資料の登録・変更には権限3以上が必要です。');}
export function cleanDocument(p){
 uuid(p.id);uuid(p.current_file_id);
 const text=(v,n)=>{if(typeof v!=='string'||v.trim().length>n)throw new AppError(400,'入力内容の長さを確認してください。');return v.trim();};
 const title=text(p.title,150),description=text(p.description,2000);
 if(!title||!CATEGORIES.includes(p.category)||!['共通','神領校','大手町校'].includes(p.campus)||!(/^(20\d{2}年度|通年)$/.test(p.academic_year)))throw new AppError(400,'資料名・分類・校舎・年度を確認してください。');
 if(!Array.isArray(p.grades)||p.grades.length>GRADES.length||p.grades.some(g=>!GRADES.includes(g))||typeof p.archived!=='boolean'||typeof p.pinned!=='boolean')throw new AppError(400,'対象学年と表示設定を確認してください。');
 return {id:p.id,title,category:p.category,campus:p.campus,academic_year:p.academic_year,grades:[...new Set(p.grades)].sort(),description,archived:p.archived,pinned:p.pinned,current_file_id:p.current_file_id};
}
export async function uploadDocument(form,actor,deps){
 requireActor(actor,true);const documentId=uuid(form.get('documentId')),fileId=uuid(form.get('fileId')),file=form.get('file');
 if(!file||typeof file.arrayBuffer!=='function'||!file.size||file.size>MAX_BYTES)throw new AppError(413,'PDFは1点20MBまでです。');
 if(!/\.pdf$/i.test(file.name))throw new AppError(400,'PDFファイルを選択してください。');
 const bytes=new Uint8Array(await file.arrayBuffer());
 if(new TextDecoder().decode(bytes.slice(0,5))!=='%PDF-')throw new AppError(400,'PDFの形式を確認してください。');
 const hash=await digest(bytes),old=await deps.file(fileId);
 if(old){if(old.document_id!==documentId||old.sha256!==hash||old.uploaded_by!==actor.code)throw new AppError(409,'別のファイルが登録されています。もう一度選択してください。');return {success:true,file:old};}
 const row={id:fileId,document_id:documentId,name:file.name.replace(/[\x00-\x1f\x7f]/g,'').slice(0,200),size:bytes.length,sha256:hash,path:documentId+'/'+fileId+'.pdf',uploaded_by:actor.code};
 await deps.put(row.path,bytes,hash);await deps.insertFile(row);
 const saved=await deps.file(fileId);
 if(!saved||saved.document_id!==documentId||saved.sha256!==hash||saved.uploaded_by!==actor.code)throw new AppError(409,'ファイルの保存内容が競合しました。');
 return {success:true,file:saved};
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
 if(p.action==='save'){
  requireActor(actor,true);const doc=cleanDocument(p.document);uuid(p.mutationId);
  if(!Number.isInteger(p.revision)||p.revision<0)throw new AppError(400,'版番号を確認してください。');
  return deps.save(doc,p.revision,actor.code,p.mutationId,await digest(JSON.stringify(doc)));
 }
 throw new AppError(400,'操作を確認してください。');
}
