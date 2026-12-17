(function(){
'use strict';
const endpoint='https://wisedgcgwaebtkprdhth.supabase.co/functions/v1/staff-documents-v1';
const categories=['季節講習','模試','進路資料','教室案内','申込書・届出','講師','その他'],grades=['小学生','中1','中2','中3','高校生','保護者','講師'];
const $=id=>document.getElementById(id),node=(tag,text,cls)=>{const n=document.createElement(tag);if(text)n.textContent=text;if(cls)n.className=cls;return n;};
let actor=null,documents=[],editing=null,draft=null,saving=false,uploaded=null,mutation=null,session='';
const year=new Date(new Date().toLocaleString('en-US',{timeZone:'Asia/Tokyo'}));const academic=year.getFullYear()-(year.getMonth()<3?1:0);
function options(id,values){const el=$(id);for(const value of values){const o=node('option',value);o.value=value;el.append(o);}}
options('filterCategory',categories);options('docCategory',categories);options('filterGrade',grades);
const years=['通年',...Array.from({length:17},(_,i)=>(academic+3-i)+'年度')];options('docYear',years);
for(const g of grades){const label=node('label','','check'),input=document.createElement('input');input.type='checkbox';input.value=g;label.append(input,document.createTextNode(g));$('docGrades').append(label);}
function savedToken(){
 try{const saved=JSON.parse(localStorage.getItem('stepStaffAppAuth')||'null');return saved?.gradeSessionToken||saved?.systemPortalSessionToken||sessionStorage.getItem('adminSystemPortalSessionToken')||localStorage.getItem('adminSystemPortalSessionToken')||'';}catch{return '';}
}
function gate(message=''){$('app').hidden=true;$('gate').hidden=false;$('status').textContent='';$('loginError').textContent=message;}
async function call(payload,form){
 const c=new AbortController(),timer=setTimeout(()=>c.abort(),form?120000:60000);
 try{if(form)form.set('token',session);const r=await fetch(endpoint,{method:'POST',...(form?{body:form}:{headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({...payload,token:session})}),signal:c.signal,cache:'no-store'}),v=await r.json();if(!r.ok||!v.success){const e=new Error(v.error||'資料に接続できませんでした。');e.status=r.status;throw e;}return v;}
 catch(e){if(e.name==='AbortError')throw new Error('通信に時間がかかっています。入力を残していますので、もう一度お試しください。');throw e;}finally{clearTimeout(timer);}
}
async function load(){
 $('refreshButton').disabled=true;$('status').className='';$('status').textContent='資料を読み込んでいます…';
 try{const v=await call({action:'list'});actor=v.actor;documents=v.documents;$('gate').hidden=true;$('app').hidden=false;$('addButton').hidden=actor.level<3;$('actorLabel').textContent='講師番号 '+actor.code+' ／ '+(actor.level>=3?'登録・編集できます':'閲覧・印刷できます');updateYearFilter();render();$('status').textContent='';}
 catch(e){if(e.status===401)gate(e.message);else{$('status').textContent=e.message;$('status').className='error';}}
 finally{$('refreshButton').disabled=false;}
}
function updateYearFilter(){const selected=$('filterYear').value;$('filterYear').replaceChildren(node('option','すべての年度'));$('filterYear').firstChild.value='';options('filterYear',[...new Set(documents.map(d=>d.academic_year))].sort().reverse());$('filterYear').value=selected;}
function norm(s){return String(s||'').normalize('NFKC').toLocaleLowerCase('ja').replace(/\s+/g,' ').trim();}
function date(s){return new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',year:'numeric',month:'numeric',day:'numeric'}).format(new Date(s));}
const fileTypes={pdf:'PDF',xlsx:'Excel',xls:'Excel',docx:'Word',doc:'Word',pptx:'PowerPoint',ppt:'PowerPoint',csv:'CSV'};
function fileExt(name){return String(name||'').match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase()||'';}
function fileLabel(file){return fileTypes[fileExt(file?.name)]||'ファイル';}
function isPdf(file){return fileExt(file?.name)==='pdf';}
function size(n){return (n/1024/1024).toFixed(1)+'MB';}
function button(text,fn,cls='button'){const b=node('button',text,cls);b.type='button';b.addEventListener('click',fn);return b;}
function guideOrder(d){
 if(d.pinned&&d.category==='季節講習'&&d.title.includes('冬休み講習案内'))return d.campus==='大手町校'?0:d.campus==='神領校'?1:2;
 return 2;
}
function render(){
 const terms=norm($('search').value).split(' ').filter(Boolean),category=$('filterCategory').value,campus=$('filterCampus').value,y=$('filterYear').value,g=$('filterGrade').value;
 const filtered=documents.filter(d=>(!d.archived||$('showPast').checked)&&(!category||category===d.category)&&(!campus||d.campus==='共通'||campus===d.campus)&&(!y||y===d.academic_year)&&(!g||!d.grades.length||d.grades.includes(g))&&terms.every(t=>norm([d.title,d.description,d.category,d.campus,d.academic_year,...d.grades,d.file?.name].join(' ')).includes(t))).sort((a,b)=>Number(b.pinned)-Number(a.pinned)||guideOrder(a)-guideOrder(b)||b.updated_at.localeCompare(a.updated_at)||a.id.localeCompare(b.id));
 $('resultCount').textContent='資料一覧（'+filtered.length+'件）';$('documentList').replaceChildren();
 if(!filtered.length){$('documentList').append(node('div','該当する資料がありません。検索条件を変えるか、「過去の資料も表示」をお試しください。','empty'));return;}
 for(const d of filtered){
  const a=node('article','','document'+(d.pinned?' pinned':'')+(d.archived?' archived':'')),tags=node('div','','tags');
  if(d.campus!=='共通')a.append(node('div',d.campus,'campusbanner '+(d.campus==='大手町校'?'otemachi':'jinryo')));
  if(d.pinned)tags.append(node('span','★ お気に入り','tag gold'));if(d.archived)tags.append(node('span','過去の資料','tag past'));
  for(const t of [d.category,d.campus,d.academic_year])tags.append(node('span',t,'tag'));a.append(tags,node('h3',d.title));
  if(d.grades.length)a.append(node('p',d.grades.join('・'),'muted'));if(d.description)a.append(node('p',d.description,'description'));
  a.append(node('div','更新 '+date(d.updated_at)+' ／ 第'+d.revision+'版 ／ '+fileLabel(d.file)+' '+size(d.file?.size||0),'metadata'));
  const actions=node('div','','actions');if(isPdf(d.file)){actions.append(button('PDFを開く',()=>openFile(d,d.current_file_id,'open'),'button primary'),button('ダウンロード',()=>openFile(d,d.current_file_id,'download')),button('印刷',()=>openFile(d,d.current_file_id,'print')));}else{actions.append(button(fileLabel(d.file)+'をダウンロード',()=>openFile(d,d.current_file_id,'download'),'button primary'));}a.append(actions);
  const edits=node('div','','editactions');edits.append(button('変更履歴',()=>history(d),'textbutton'));
  if(actor.level>=3)edits.append(button('編集・差し替え',()=>edit(d),'textbutton'),button(d.archived?'現在の資料に戻す':'過去の資料へ',()=>archive(d),'textbutton'));
  a.append(edits);$('documentList').append(a);
 }
}
function clean(d){return {id:d.id,title:d.title,category:d.category,campus:d.campus,academic_year:d.academic_year,grades:d.grades,description:d.description,archived:d.archived,pinned:d.pinned,current_file_id:d.current_file_id};}
function setBusy(value){saving=value;for(const el of $('documentForm').elements)el.disabled=value;$('closeEdit').disabled=value;}
function edit(d){
 if(saving)return;editing=d;draft=d?.id||crypto.randomUUID();uploaded=null;mutation=null;$('documentForm').reset();$('saveStatus').textContent='';$('editHeading').textContent=d?'資料を編集・差し替え':'資料を登録';$('docTitle').value=d?.title||'';$('docCategory').value=d?.category||categories[0];$('docCampus').value=d?.campus||'共通';
 if(d&&!years.includes(d.academic_year))options('docYear',[d.academic_year]);$('docYear').value=d?.academic_year||academic+'年度';$('docDescription').value=d?.description||'';$('docPinned').checked=d?.pinned||false;$('docArchived').checked=d?.archived||false;
 for(const box of $('docGrades').querySelectorAll('input'))box.checked=(d?.grades||[]).includes(box.value);
 $('currentFile').textContent=d?'現在のファイル：'+d.file.name+'（変更しない場合は選択不要）':'';$('fileRequired').hidden=!!d;$('docFile').required=!d;$('editDialog').showModal();$('docTitle').focus();
}
function closeEdit(){if(!saving)$('editDialog').close();}
async function save(e){
 e.preventDefault();if(saving)return;const selected=$('docFile').files[0];
 if(selected&&(!Object.hasOwn(fileTypes,fileExt(selected.name))||selected.size>20*1024*1024||!selected.size)){$('saveStatus').textContent='PDF・Excel・Word・PowerPoint・CSVファイルを選択してください（1点20MBまで）。';return;}
 if(!editing&&!selected){$('saveStatus').textContent='添付ファイルを選択してください。';return;}
 setBusy(true);$('saveStatus').textContent='保存しています…';
 try{
  let fileId=editing?.current_file_id;
  if(selected){
   if(!uploaded||uploaded.file!==selected)uploaded={file:selected,id:crypto.randomUUID(),done:false};
   if(!uploaded.done){$('saveStatus').textContent='ファイルを保存しています…';const f=new FormData();f.set('documentId',draft);f.set('fileId',uploaded.id);f.set('file',selected);await call(null,f);uploaded.done=true;}
   fileId=uploaded.id;
  }
  const d={id:draft,title:$('docTitle').value.trim(),category:$('docCategory').value,campus:$('docCampus').value,academic_year:$('docYear').value,grades:[...$('docGrades').querySelectorAll('input:checked')].map(x=>x.value),description:$('docDescription').value.trim(),archived:$('docArchived').checked,pinned:$('docPinned').checked,current_file_id:fileId};
  const fingerprint=JSON.stringify(d);if(!mutation||mutation.fingerprint!==fingerprint)mutation={fingerprint,id:crypto.randomUUID()};
  await call({action:'save',document:d,revision:editing?.revision||0,mutationId:mutation.id});$('editDialog').close();await load();$('status').className='success';$('status').textContent='資料を保存しました。';
 }catch(e){$('saveStatus').textContent=e.message;}
 finally{setBusy(false);}
}
async function archive(d){
 if(saving||!confirm('「'+d.title+'」を'+(d.archived?'現在の資料に戻しますか？':'過去の資料へ移しますか？\nファイルと変更履歴は残ります。')))return;
 saving=true;try{await call({action:'save',document:{...clean(d),archived:!d.archived},revision:d.revision,mutationId:crypto.randomUUID()});await load();}
 catch(e){$('status').className='error';$('status').textContent=e.message;}finally{saving=false;}
}
function filename(d,name){const ext=fileExt(name);const original=ext==='pdf'?(d.title||name||'資料').replace(/\.pdf$/i,'')+'.pdf':name||d.title||'資料';return original.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_');}
async function openFile(d,fileId,mode){
 const popup=mode==='download'?null:window.open('about:blank','_blank');if(popup){popup.opener=null;popup.document.title=d.title;popup.document.body.textContent='PDFを準備しています…';}
 try{
  const v=await call({action:'open',id:d.id,fileId});
  if(mode==='download'){
   const r=await fetch(v.url,{cache:'no-store'});if(!r.ok)throw new Error('ファイルを取得できませんでした。再度お試しください。');const blob=await r.blob(),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=filename(d,v.name);a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
  }else if(popup){
   if(mode==='print'){
    const doc=popup.document;doc.body.replaceChildren();const note=doc.createElement('p');note.textContent='PDF上部のプリンターから印刷できます。';note.style.cssText='font:14px sans-serif;margin:10px';
    const frame=doc.createElement('iframe');frame.title=d.title;frame.src=v.url;frame.style.cssText='border:0;width:100%;height:calc(100vh - 55px)';doc.body.style.margin='0';doc.body.append(note,frame);
    frame.addEventListener('load',()=>{try{frame.contentWindow.focus();frame.contentWindow.print();}catch{/* Cross-origin PDF toolbar provides printing. */}});
   }else popup.location.replace(v.url);
  }else{const a=document.createElement('a');a.href=v.url;a.target='_blank';a.rel='noopener noreferrer';a.click();}
 }catch(e){if(popup)popup.close();$('status').className='error';$('status').textContent=e.message;}
}
async function history(d){
 $('historyHeading').textContent=d.title+' の変更履歴';$('historyList').textContent='読み込んでいます…';$('historyDialog').showModal();
 try{const v=await call({action:'history',id:d.id});$('historyList').replaceChildren();for(const row of v.versions){const box=node('article','','version');box.append(node('strong','第'+row.revision+'版'+(row.revision===d.revision?'（現在）':'')),node('p',date(row.created_at)+' ／ '+row.metadata.title,'muted'),node('p',(row.file?.name||'ファイル')+' ／ '+size(row.file?.size||0),'muted'));const actions=node('div','','actions');if(isPdf(row.file))actions.append(button('この版のPDFを開く',()=>openFile(d,row.file_id,'open')));actions.append(button('ダウンロード',()=>openFile({...d,title:row.metadata.title},row.file_id,'download')));box.append(actions);$('historyList').append(box);}}
 catch(e){$('historyList').textContent=e.message;}
}
$('loginForm').addEventListener('submit',async e=>{e.preventDefault();$('loginButton').disabled=true;$('loginError').textContent='';try{const v=await StepStaffAuth.login($('code').value.trim(),$('password').value);session=v.gradeSessionToken||v.systemPortalSessionToken;if(!session)throw new Error('ログイン情報を確認してください。');if(v.gradeSessionToken)await StepStaffAuth.persist(v.gradeSessionToken);localStorage.setItem('stepStaffAppAuth',JSON.stringify({code:v.code||$('code').value.trim(),name:v.name||'',permissionLevel:v.permissionLevel,gradeSessionToken:v.gradeSessionToken||'',systemPortalSessionToken:v.systemPortalSessionToken||''}));$('password').value='';await load();}catch(e){$('loginError').textContent=e.message;}finally{$('loginButton').disabled=false;}});
for(const id of ['search','filterCategory','filterCampus','filterYear','filterGrade','showPast'])$(id).addEventListener(id==='search'?'input':'change',render);
$('clearFilters').addEventListener('click',()=>{for(const id of ['search','filterCategory','filterCampus','filterYear','filterGrade'])$(id).value='';$('showPast').checked=false;render();});
$('addButton').addEventListener('click',()=>edit(null));$('refreshButton').addEventListener('click',load);$('documentForm').addEventListener('submit',save);$('cancelEdit').addEventListener('click',closeEdit);$('closeEdit').addEventListener('click',closeEdit);$('closeHistory').addEventListener('click',()=>$('historyDialog').close());$('editDialog').addEventListener('cancel',e=>{if(saving)e.preventDefault();});
session=savedToken();if(session)load();else gate();
})();
