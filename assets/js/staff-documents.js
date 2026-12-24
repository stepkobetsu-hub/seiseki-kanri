import {officeApp,officeLaunchURL,supportsPreview,previewFile} from './staff-documents-preview.mjs?v=20261217-officeopen';
import {CARD_COLORS,sanitizeAppearance,mergeOrder,moveTo,moveBy} from './staff-documents-layout.mjs?v=20261217-layout';
import {matchesSearch} from './staff-documents-search.mjs?v=20261217-custom';
(function(){
'use strict';
const endpoint='https://wisedgcgwaebtkprdhth.supabase.co/functions/v1/staff-documents-v1';
const categories=['季節講習','模試','学習資料','進路資料','教室案内','申込書・届出','講師','その他'],grades=['小学生','中1','中2','中3','高校生','保護者','講師'];
const $=id=>document.getElementById(id),node=(tag,text,cls)=>{const n=document.createElement(tag);if(text)n.textContent=text;if(cls)n.className=cls;return n;};
let actor=null,documents=[],editing=null,draft=null,saving=false,uploaded=[],retained=[],mutation=null,session='',folded=new Set(),foldedActor='',linkHandled=false,pendingDelete=null,cardAppearance=new Map(),customOrder=[],appearanceDoc=null,draggedId=null,favoriteOverrides=new Map(),viewedDocuments=new Set();
const year=new Date(new Date().toLocaleString('en-US',{timeZone:'Asia/Tokyo'}));const academic=year.getFullYear()-(year.getMonth()<3?1:0);
function options(id,values){const el=$(id);for(const value of values){const o=node('option',value);o.value=value;el.append(o);}}
options('filterCategory',categories);options('docCategory',categories);options('filterGrade',grades);
const years=['通年',...Array.from({length:17},(_,i)=>(academic+3-i)+'年度')];options('docYear',years);
for(const g of grades){const label=node('label','','check'),input=document.createElement('input');input.type='checkbox';input.value=g;label.append(input,document.createTextNode(g));$('docGrades').append(label);}
function savedToken(){
 try{const saved=JSON.parse(localStorage.getItem('stepStaffAppAuth')||'null');return saved?.gradeSessionToken||saved?.systemPortalSessionToken||sessionStorage.getItem('adminSystemPortalSessionToken')||localStorage.getItem('adminSystemPortalSessionToken')||'';}catch{return '';}
}
function gate(message=''){if($('archiveDialog').open)$('archiveDialog').close();$('app').hidden=true;$('gate').hidden=false;$('status').textContent='';$('loginError').textContent=message;}
async function call(payload,form){
 const c=new AbortController(),timer=setTimeout(()=>c.abort(),form?120000:60000);
 try{if(form)form.set('token',session);const r=await fetch(endpoint,{method:'POST',...(form?{body:form}:{headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({...payload,token:session})}),signal:c.signal,cache:'no-store'}),v=await r.json();if(!r.ok||!v.success){const e=new Error(v.error||'資料に接続できませんでした。');e.status=r.status;throw e;}return v;}
 catch(e){if(e.name==='AbortError')throw new Error('通信に時間がかかっています。入力を残していますので、もう一度お試しください。');throw e;}finally{clearTimeout(timer);}
}
async function load(){
 $('refreshButton').disabled=true;$('status').className='';$('status').textContent='資料を読み込んでいます…';
 try{const v=await call({action:'list'});actor=v.actor;documents=v.documents;$('gate').hidden=true;$('app').hidden=false;$('addButton').hidden=actor.level<3;$('actorLabel').textContent='講師番号 '+actor.code+' ／ '+(actor.level>=3?'登録・編集できます':'閲覧・印刷できます');loadFolded();updateYearFilter();render();$('status').textContent='';await followLink();}
 catch(e){if(e.status===401)gate(e.message);else{$('status').textContent=e.message;$('status').className='error';}}
 finally{$('refreshButton').disabled=false;}
}
function updateYearFilter(){const selected=$('filterYear').value;$('filterYear').replaceChildren(node('option','すべての年度'));$('filterYear').firstChild.value='';options('filterYear',[...new Set(documents.map(d=>d.academic_year))].sort().reverse());$('filterYear').value=selected;}

function date(s){return new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',year:'numeric',month:'numeric',day:'numeric'}).format(new Date(s));}
const fileTypes={pdf:'PDF',xlsx:'Excel',xls:'Excel',docx:'Word',doc:'Word',pptx:'PowerPoint',ppt:'PowerPoint',csv:'CSV'};
function fileExt(name){return String(name||'').match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase()||'';}
function fileLabel(file){const ext=fileExt(file?.name);return ext==='zip'?'ZIP':fileTypes[ext]||'ファイル';}
function isPdf(file){return fileExt(file?.name)==='pdf';}
function size(n){return (n/1024/1024).toFixed(1)+'MB';}
function button(text,fn,cls='button'){const b=node('button',text,cls);b.type='button';b.addEventListener('click',fn);return b;}
function isFavorite(d){return favoriteOverrides.get(d.id)??Boolean(d.pinned);}
// 登録済みの旧資料は一律 NEW にせず、この機能の開始日以降の新規登録を対象にする。
const NEW_SINCE=Date.parse('2026-12-23T00:00:00+09:00');
function registeredAt(d){return Date.parse(d.created_at||d.updated_at)||0;}
function isNew(d){return registeredAt(d)>=NEW_SINCE&&!viewedDocuments.has(d.id);}
function newBadge(){return node('span','NEW','tag newtag');}
function markViewed(d){if(viewedDocuments.has(d.id))return;viewedDocuments.add(d.id);saveLayout();render();}
function toggleFavorite(d){const on=!isFavorite(d);favoriteOverrides.set(d.id,on);saveLayout();if(on&&folded.has(d.id))setFolded(d,false);else render();if($('orderDialog').open)renderOrder();}
function favoriteButton(d){const on=isFavorite(d),b=button(on?'♥':'♡',()=>toggleFavorite(d),'layouticon favoritebutton'+(on?' active':''));b.title=on?'お気に入りを解除':'お気に入りに登録';b.setAttribute('aria-label',displayTitle(d)+'：'+b.title);b.setAttribute('aria-pressed',String(on));return b;}
function guideOrder(d){
 if(isFavorite(d)&&d.category==='季節講習'&&d.title.includes('冬休み講習案内'))return d.campus==='大手町校'?0:d.campus==='神領校'?1:2;
 return 2;
}
function filesOf(d){return Array.isArray(d.files)?d.files:(d.file?[{...d.file,id:d.current_file_id||d.file_id}]:[]);}
function defaultDocuments(){
 return documents.slice().sort((a,b)=>Number(isFavorite(b))-Number(isFavorite(a))||(isFavorite(a)&&isFavorite(b)?guideOrder(a)-guideOrder(b):0)||registeredAt(b)-registeredAt(a)||a.id.localeCompare(b.id));
}
function orderedDocuments(){
 const defaults=defaultDocuments(),favorites=defaults.filter(isFavorite),others=defaults.filter(d=>!isFavorite(d));
 const byId=new Map(favorites.map(d=>[d.id,d]));return [...mergeOrder(customOrder,favorites.map(d=>d.id)).map(id=>byId.get(id)),...others];
}
function displayTitle(d){return cardAppearance.get(d.id)?.name||d.title;}
function layoutKey(){return 'stepStaffDocumentsLayout:v1:'+actor.code;}
function loadLayout(){
 cardAppearance=new Map();customOrder=[];favoriteOverrides=new Map();viewedDocuments=new Set();
 try{const raw=JSON.parse(localStorage.getItem(layoutKey())||'{}');
  customOrder=Array.isArray(raw.order)?raw.order.filter(id=>typeof id==='string'):[];
  if(Array.isArray(raw.favorites))for(const pair of raw.favorites){if(Array.isArray(pair)&&typeof pair[0]==='string'&&typeof pair[1]==='boolean')favoriteOverrides.set(pair[0],pair[1]);}
  if(Array.isArray(raw.viewed))viewedDocuments=new Set(raw.viewed.filter(id=>typeof id==='string'));
  if(Array.isArray(raw.appearance))for(const pair of raw.appearance){if(Array.isArray(pair)&&typeof pair[0]==='string'){const a=sanitizeAppearance(pair[1]);if(a.name||a.color)cardAppearance.set(pair[0],a);}}
 }catch{}
}
function saveLayout(){
 try{localStorage.setItem(layoutKey(),JSON.stringify({order:customOrder,appearance:[...cardAppearance],favorites:[...favoriteOverrides],viewed:[...viewedDocuments]}));return true;}
 catch{$('status').className='error';$('status').textContent='端末にカード設定を保存できませんでした。';return false;}
}
function applyAppearance(el,d){
 const a=cardAppearance.get(d.id),palette=CARD_COLORS[a?.color||''];
 if(palette?.[1]){el.classList.add('customcard');el.style.setProperty('--custom-card-bg',palette[1]);el.style.setProperty('--custom-card-border',palette[2]);}
}
function appearance(d){
 appearanceDoc=d;const a=cardAppearance.get(d.id)||{};
 $('appearanceHeading').textContent='カードの外観';$('originalTitle').textContent='元の資料名：'+d.title;
 $('cardNameInput').value=a.name||'';$('cardColorSelect').value=a.color||'';updatePreview();$('appearanceDialog').showModal();
}
function updatePreview(){
 if(!appearanceDoc)return;const a=sanitizeAppearance({name:$('cardNameInput').value,color:$('cardColorSelect').value});
 const p=$('appearancePreview');p.textContent=a.name||appearanceDoc.title;const col=CARD_COLORS[a.color];
 p.style.backgroundColor=col?.[1]||'#fff';p.style.borderColor=col?.[2]||'var(--line)';
}
function saveAppearance(e){
 e.preventDefault();if(!appearanceDoc)return;
 const a=sanitizeAppearance({name:$('cardNameInput').value,color:$('cardColorSelect').value});
 if(a.color||a.name)cardAppearance.set(appearanceDoc.id,a);else cardAppearance.delete(appearanceDoc.id);
 saveLayout();$('appearanceDialog').close();render();if($('orderDialog').open)renderOrder();
}
function resetAppearance(){if(!appearanceDoc)return;$('cardNameInput').value='';$('cardColorSelect').value='';updatePreview();}
function orderIds(){return orderedDocuments().filter(isFavorite).map(d=>d.id);}
function setOrder(ids){customOrder=ids;saveLayout();render();if($('orderDialog').open)renderOrder();}
function orderMove(id,delta){setOrder(moveBy(orderIds(),id,delta));}
function dropOn(id){if(draggedId&&draggedId!==id)setOrder(moveTo(orderIds(),draggedId,id));draggedId=null;document.querySelectorAll('.drop-target').forEach(el=>el.classList.remove('drop-target'));}
function bindDragTarget(el,d){
 if(!isFavorite(d))return;
 el.addEventListener('dragover',e=>{if(!draggedId||draggedId===d.id)return;e.preventDefault();e.dataTransfer.dropEffect='move';el.classList.add('drop-target');});
 el.addEventListener('dragleave',e=>{if(!el.contains(e.relatedTarget))el.classList.remove('drop-target');});
 el.addEventListener('drop',e=>{if(!draggedId)return;e.preventDefault();dropOn(d.id);});
}
function dragHandle(d){
 const h=button('⠿',()=>openOrder(),'layouticon draghandle');h.title='ドラッグして順番変更';h.setAttribute('aria-label',displayTitle(d)+'の並べ替え');h.draggable=true;
 h.addEventListener('dragstart',e=>{draggedId=d.id;e.dataTransfer.setData('text/plain',d.id);e.dataTransfer.effectAllowed='move';});
 h.addEventListener('dragend',()=>{draggedId=null;document.querySelectorAll('.drop-target').forEach(el=>el.classList.remove('drop-target'));});return h;
}
function appearanceButton(d){
 const b=button('⚙',()=>appearance(d),'layouticon appearancebutton');b.title='色・タイトル変更';b.setAttribute('aria-label',displayTitle(d)+'の色・タイトル変更');return b;
}
function openOrder(){renderOrder();if(!$('orderDialog').open)$('orderDialog').showModal();}
function renderOrder(){
 const list=$('orderList'),ordered=orderedDocuments().filter(isFavorite);list.replaceChildren();
 if(!ordered.length)list.append(node('li','♡ を押してお気に入りに登録すると、ここで並べ替えできます。','muted'));
 for(let i=0;i<ordered.length;i++){
  const d=ordered[i],row=node('li','','orderrow'),info=node('div','','ordername');info.append(node('strong',displayTitle(d)));
  if(d.archived||folded.has(d.id))info.append(node('span',d.archived?'アーカイブ':'しまった資料','muted'));
  const actions=node('div','','orderactions'),up=button('↑',()=>orderMove(d.id,-1),'button small'),down=button('↓',()=>orderMove(d.id,1),'button small'),top=button('最上段',()=>orderMove(d.id,-ordered.length),'button small');
  up.setAttribute('aria-label',displayTitle(d)+'を上へ');down.setAttribute('aria-label',displayTitle(d)+'を下へ');top.setAttribute('aria-label',displayTitle(d)+'を最上段へ');
  up.disabled=top.disabled=i===0;down.disabled=i===ordered.length-1;
  actions.append(up,down,top,favoriteButton(d),appearanceButton(d));row.append(dragHandle(d),info,actions);applyAppearance(row,d);bindDragTarget(row,d);list.append(row);
 }
 $('orderMode').textContent='お気に入り（'+ordered.length+'件）の並べ替え';
}
function loadFolded(){if(foldedActor===actor.code)return;foldedActor=actor.code;loadLayout();try{folded=new Set(JSON.parse(localStorage.getItem('stepStaffDocumentsFolded:'+actor.code)||'[]'));}catch{folded=new Set();}}
function setFolded(d,on){if(on)folded.add(d.id);else folded.delete(d.id);try{localStorage.setItem('stepStaffDocumentsFolded:'+actor.code,JSON.stringify([...folded]));}catch{}render();}
function linkFor(d,file){const u=new URL('staff_documents.html',location.href);u.searchParams.set('document',d.id);if(file)u.searchParams.set('file',file.id);return u.href;}
async function copyLink(d,file,b){const url=linkFor(d,file);try{await navigator.clipboard.writeText(url);const before=b.textContent;b.textContent='コピー済み';setTimeout(()=>b.textContent=before,1600);}catch{window.prompt('リンクをコピーしてください。',url);}}
function copyButton(d,file,text='リンクコピー'){let b;b=button(text,()=>copyLink(d,file,b),'button small');return b;}
function attachmentRow(d,f,highlight=false){
 const item=node('div','','attachment'+(highlight?' highlighted':'')),name=node('div','','attachmentname');
 name.append(node('span',fileLabel(f),'filetype'),node('strong',f.name),node('span',size(f.size||0),'muted'));item.append(name);
 const actions=node('div','','actions');
 if(isPdf(f))actions.append(button('PDFを開く',()=>openFile(d,f.id,'open'),'button primary small'),button('印刷',()=>openFile(d,f.id,'print'),'button small'));
 else if(fileExt(f.name)!=='zip')actions.append(button('開く',()=>openPreview(d,f),'button primary small'));
 actions.append(button('ダウンロード',()=>openFile(d,f.id,'download'),fileExt(f.name)==='zip'?'button primary small':'button small'),copyButton(d,f,'リンクコピー'));
 item.append(actions);return item;
}
function deleteButton(d){return button(d.deleting?'削除を再試行':'完全削除',()=>askDelete(d),'textbutton dangertext');}
function card(d){
 const f=filesOf(d),a=node('article','','document'+(isFavorite(d)?' pinned':'')+(d.archived?' archived':'')),tags=node('div','','tags');
 if(isNew(d))tags.append(newBadge());if(d.archived)tags.append(node('span','アーカイブ','tag past'));
 for(const t of [d.category,d.campus,d.academic_year])tags.append(node('span',t,'tag '+(t==='大手町校'?'otemachi':t==='神領校'?'jinryo':'')));
 const controls=node('span','','cardcontrols');controls.append(favoriteButton(d));if(isFavorite(d))controls.append(dragHandle(d));controls.append(appearanceButton(d));tags.append(controls);a.append(tags,node('h3',displayTitle(d)));a.title=d.title;applyAppearance(a,d);bindDragTarget(a,d);
 if(d.deleting){a.append(node('p','完全削除の処理中です。','deletepending'));if(actor.level===4&&d.archived)a.append(deleteButton(d));return a;}
 if(d.description)a.append(node('p',d.description,'description clamp2'));
 a.append(node('div',f.length+'件の添付 ／ '+[...new Set(f.map(fileLabel))].join('・')+' ／ 第'+d.revision+'版','metadata'));
 const actions=node('div','','actions'),fold=button('しまう',()=>setFolded(d,true),'button small');if(isFavorite(d)){fold.disabled=true;fold.title='お気に入りを解除するとしまえます';}actions.append(button('資料を見る',()=>details(d),'button primary small'),copyButton(d,null),fold);a.append(actions);
 const edits=node('div','','editactions');edits.append(button('変更履歴',()=>history(d),'textbutton'));
 if(actor.level>=3)edits.append(button('編集',()=>edit(d),'textbutton'),button(d.archived?'復元':'アーカイブ保存',()=>archive(d),'textbutton'));
 if(actor.level===4&&d.archived)edits.append(deleteButton(d));a.append(edits);return a;
}
function tinyCard(d){
 const a=node('article','','tinycard'+(d.archived?' archived':''));
 const launch=button('',()=>details(d),'tinylaunch');launch.append(node('span','📁','tinyicon'),node('span',displayTitle(d),'tinytitle'));launch.title=d.title;applyAppearance(a,d);bindDragTarget(a,d);
 if(isNew(d))launch.append(newBadge());a.append(launch,favoriteButton(d),button('戻す',()=>setFolded(d,false),'textbutton'));return a;
}
function searchDocument(d,query){return matchesSearch(query,[d.title,displayTitle(d),d.description,d.search_reading,d.category,d.campus,d.academic_year,...d.grades,...filesOf(d).map(f=>f.name)]);}
function archiveDocuments(){return orderedDocuments().filter(d=>d.archived);}
function renderArchive(){
 const all=archiveDocuments(),query=$('archiveSearch').value,visible=all.filter(d=>searchDocument(d,query));
 $('openArchive').textContent='🗄 アーカイブ一覧（'+all.length+'件）';
 $('archiveCount').textContent=visible.length===all.length?'アーカイブ済み '+all.length+'件':visible.length+'件 / 全'+all.length+'件';
 const list=$('archiveList');list.replaceChildren();
 if(!visible.length){list.append(node('p',all.length?'該当する資料がありません。':'アーカイブ済みの資料はありません。','archiveempty'));return;}
 for(const d of visible){
  const row=node('article','','archiverow'),info=node('div','','archiveinfo'),actions=node('div','','archiveactions');
  applyAppearance(row,d);
  if(d.deleting){info.append(node('strong',displayTitle(d),'archivetitle'),node('p','完全削除の処理中です。','deletepending'));}
  else{const title=button(displayTitle(d),()=>details(d),'archivetitle archiveopen');title.title=d.title;info.append(title);if(isNew(d))info.append(newBadge());info.append(node('div',[d.category,d.campus,d.academic_year,filesOf(d).length+'件の添付','第'+d.revision+'版'].join(' ／ '),'muted'));actions.append(favoriteButton(d),button('資料を見る',()=>details(d),'button primary small'),copyButton(d,null));if(actor.level>=3)actions.append(button('復元',()=>archive(d),'button small'));}
  if(actor.level===4)actions.append(deleteButton(d));
  row.append(info,actions);list.append(row);
 }
}
function openArchive(){
 $('archiveSearch').value='';$('archiveStatus').textContent='';renderArchive();if(!$('archiveDialog').open)$('archiveDialog').showModal();
}
function render(){
 const query=$('search').value,category=$('filterCategory').value,campus=$('filterCampus').value,y=$('filterYear').value,g=$('filterGrade').value;
 const searching=Boolean(query.trim()||category||campus||y||g);
 const includeArchived=searching&&$('showPast').checked;
 const filtered=orderedDocuments().filter(d=>(!d.archived||includeArchived||(!searching&&d.deleting))&&(!category||category===d.category)&&(!campus||d.campus==='共通'||campus===d.campus)&&(!y||y===d.academic_year)&&(!g||!d.grades.length||d.grades.includes(g))&&searchDocument(d,query));
 $('resultCount').textContent='資料一覧（'+filtered.length+'件）';$('listOrderLabel').textContent='♥ お気に入り → 新規登録が新しい順';$('documentList').replaceChildren();$('foldedList').replaceChildren();
 const main=filtered.filter(d=>d.deleting||isFavorite(d)||!folded.has(d.id)),small=filtered.filter(d=>!d.deleting&&!isFavorite(d)&&folded.has(d.id));
 $('foldedList').hidden=!small.length;$('foldedCount').textContent='しまった資料（'+small.length+'件）';
 for(const d of main)$('documentList').append(card(d));for(const d of small)$('foldedList').append(tinyCard(d));
 if(!filtered.length)$('documentList').append(node('div','該当する資料がありません。検索条件を変えるか、「アーカイブ一覧」をお試しください。','empty'));
 renderArchive();
}
function clean(d){const file_ids=filesOf(d).map(f=>f.id);return {id:d.id,title:d.title,category:d.category,campus:d.campus,academic_year:d.academic_year,grades:d.grades,description:d.description,search_reading:d.search_reading||'',archived:d.archived,pinned:d.pinned,current_file_id:file_ids[0],file_ids};}
async function details(d,fileId=null){
 if(d.deleting){$('status').className='error';$('status').textContent='この資料は完全削除の処理中です。';return;}
 $('detailHeading').textContent=d.title;$('detailMeta').textContent=[d.category,d.campus,d.academic_year,'第'+d.revision+'版',d.archived?'アーカイブ':''].filter(Boolean).join(' ／ ');
 $('detailDescription').textContent=d.description||'';$('detailFiles').replaceChildren();$('detailActions').replaceChildren(copyButton(d,null,'資料リンクをコピー'),button('変更履歴',()=>{$('detailDialog').close();history(d);},'button small'));if(actor.level>=3)$('detailActions').append(button('編集',()=>{$('detailDialog').close();edit(d);},'button small'),button(d.archived?'復元':'アーカイブ保存',()=>{$('detailDialog').close();archive(d);},'button small'));if(actor.level===4&&d.archived)$('detailActions').append(button('完全削除',()=>{$('detailDialog').close();askDelete(d);},'button danger small'));
 let files=filesOf(d); if(!$('detailDialog').open)$('detailDialog').showModal();
 if(fileId&&!files.some(f=>f.id===fileId)){
  $('detailFiles').textContent='指定された添付ファイルを読み込んでいます…';
  try{const v=await call({action:'history',id:d.id});const version=v.versions.find(row=>filesOf(row).some(f=>f.id===fileId));if(!version)throw new Error('この添付ファイルが見つかりません。');files=filesOf(version);$('detailMeta').textContent+=' ／ リンク先：第'+version.revision+'版';}
  catch(e){$('detailFiles').textContent=e.message;return;}
 }
 $('detailFiles').replaceChildren();for(const f of files)$('detailFiles').append(attachmentRow(d,f,f.id===fileId));
 const pdfs=files.filter(isPdf);
 if(pdfs.length>1){
  const status=node('span','','muted');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const bulk=button('PDF一括ダウンロード（'+pdfs.length+'件）',()=>downloadMergedPDF(d,pdfs,bulk,status),'button primary small');
  $('detailActions').prepend(bulk,status);
 }
 markViewed(d);
}
async function followLink(){if(linkHandled)return;const q=new URLSearchParams(location.search),id=q.get('document');if(!id)return;linkHandled=true;const d=documents.find(x=>x.id===id);if(!d){$('status').className='error';$('status').textContent='リンク先の資料が見つかりません。';return;}await details(d,q.get('file'));}
function setBusy(value){saving=value;for(const el of $('documentForm').elements)el.disabled=value;$('closeEdit').disabled=value;}
function edit(d){
 if(saving)return;editing=d;draft=d?.id||crypto.randomUUID();uploaded=[];retained=filesOf(d||{}).slice();mutation=null;$('documentForm').reset();$('saveStatus').textContent='';$('editHeading').textContent=d?'資料を編集・差し替え':'資料を登録';$('docTitle').value=d?.title||'';$('docCategory').value=d?.category||categories[0];$('docCampus').value=d?.campus||'共通';
 if(d&&!years.includes(d.academic_year))options('docYear',[d.academic_year]);$('docYear').value=d?.academic_year||academic+'年度';$('docDescription').value=d?.description||'';$('docReading').value=d?.search_reading||'';$('docPinned').checked=d?.pinned||false;$('docArchived').checked=d?.archived||false;
 for(const box of $('docGrades').querySelectorAll('input'))box.checked=(d?.grades||[]).includes(box.value);
 renderSelected();$('editDialog').showModal();$('docTitle').focus();
}
function closeEdit(){if(!saving)$('editDialog').close();}
function renderSelected(){
 const list=$('currentFile');list.replaceChildren();
 for(const f of retained){const r=node('div','','selectedfile');r.append(node('span',f.name),button('取り外す',()=>{retained=retained.filter(x=>x.id!==f.id);renderSelected();},'textbutton'));list.append(r);}
 for(const entry of uploaded){const r=node('div','','selectedfile');r.append(node('span',entry.file.name+'（追加）'),button('取り外す',()=>{uploaded=uploaded.filter(x=>x!==entry);renderSelected();},'textbutton'));list.append(r);}
 $('fileCount').textContent='添付 '+(retained.length+uploaded.length)+' / 20件';
}
function selectFiles(){
 const files=[...$('docFile').files];$('docFile').value='';
 if(files.some(f=>!Object.hasOwn(fileTypes,fileExt(f.name))||f.size>20*1024*1024||!f.size)){$('saveStatus').textContent='対応するファイルを選択してください（1点20MBまで）。';return;}
 if(retained.length+uploaded.length+files.length>20){$('saveStatus').textContent='添付ファイルは20点までです。';return;}
 $('saveStatus').textContent='';for(const file of files)uploaded.push({file,id:crypto.randomUUID(),done:false});renderSelected();
}
async function save(e){
 e.preventDefault();if(saving)return;
 if(!retained.length&&!uploaded.length){$('saveStatus').textContent='添付ファイルを1点以上選択してください。';return;}
 setBusy(true);$('saveStatus').textContent='保存しています…';
 try{
  for(let i=0;i<uploaded.length;i++){
   const entry=uploaded[i];if(entry.done)continue;
   $('saveStatus').textContent='ファイルを保存しています…（'+(i+1)+'／'+uploaded.length+'）';const f=new FormData();f.set('documentId',draft);f.set('fileId',entry.id);f.set('file',entry.file);await call(null,f);entry.done=true;
  }
  const ids=[...retained.map(f=>f.id),...uploaded.map(f=>f.id)];
  const d={id:draft,title:$('docTitle').value.trim(),category:$('docCategory').value,campus:$('docCampus').value,academic_year:$('docYear').value,grades:[...$('docGrades').querySelectorAll('input:checked')].map(x=>x.value),description:$('docDescription').value.trim(),search_reading:$('docReading').value.trim(),archived:$('docArchived').checked,pinned:$('docPinned').checked,current_file_id:ids[0],file_ids:ids};
  const fingerprint=JSON.stringify(d);if(!mutation||mutation.fingerprint!==fingerprint)mutation={fingerprint,id:crypto.randomUUID()};
  await call({action:'save',document:d,revision:editing?.revision||0,mutationId:mutation.id});$('editDialog').close();await load();$('status').className='success';$('status').textContent='資料を保存しました。';
 }catch(e){$('saveStatus').textContent=e.message;}
 finally{setBusy(false);}
}
async function archive(d){
 if(saving||!confirm('「'+d.title+'」を'+(d.archived?'通常の資料一覧に戻しますか？':'アーカイブ保存しますか？\nファイルと変更履歴は残ります。')))return;
 saving=true;$('archiveStatus').textContent='';try{await call({action:'save',document:{...clean(d),archived:!d.archived},revision:d.revision,mutationId:crypto.randomUUID()});await load();if($('archiveDialog').open){$('archiveStatus').className='success';$('archiveStatus').textContent='通常の資料一覧へ復元しました。';}}
 catch(e){$('status').className='error';$('status').textContent=e.message;if($('archiveDialog').open){$('archiveStatus').className='error';$('archiveStatus').textContent=e.message;}}finally{saving=false;}
}
function askDelete(d){
 if(actor.level!==4||saving||!d.archived)return;pendingDelete=d;
 $('deleteTitle').textContent=d.title;$('deleteHeading').textContent=d.deleting?'完全削除を再試行':'資料を完全削除しますか？';
 $('deleteStatus').textContent='';$('deleteConfirm').textContent=d.deleting?'削除を再試行':'完全削除する';$('deleteDialog').showModal();
}
function closeDelete(){if(!saving){$('deleteDialog').close();pendingDelete=null;}}
async function confirmDelete(){
 const d=pendingDelete;if(saving||!d||actor.level!==4||!d.archived)return;
 saving=true;$('deleteConfirm').disabled=true;$('deleteCancel').disabled=true;$('deleteClose').disabled=true;$('deleteStatus').textContent='添付ファイルと変更履歴を削除しています…';
 try{
  await call({action:'delete',id:d.id,revision:d.revision,confirm:true});
  $('deleteDialog').close();pendingDelete=null;setFolded(d,false);await load();
  $('status').className='success';$('status').textContent='資料を完全削除しました。';if($('archiveDialog').open){$('archiveStatus').className='success';$('archiveStatus').textContent='資料を完全削除しました。';}
 }catch(e){$('deleteStatus').textContent=e.message;await load();}
 finally{saving=false;$('deleteConfirm').disabled=false;$('deleteCancel').disabled=false;$('deleteClose').disabled=false;}
}
let previewRequest=0;
function renderPreview(result){
 const container=$('previewContent');container.replaceChildren();
 let hasContent=false;
 for(const section of result.sections){
  if(!section.blocks.length)continue;
  hasContent=true;const box=node('section','','previewsection');box.append(node('h3',section.title));
  for(const block of section.blocks){
   if(block.type==='text')box.append(node('p',block.text,'previewtext'));
   else if(block.type==='table'){
    const scroll=node('div','','previewtablescroll'),table=node('table','','previewtable'),body=node('tbody');
    for(const values of block.rows){const tr=node('tr');for(const value of values)tr.append(node('td',value));body.append(tr);}
    table.append(body);scroll.append(table);box.append(scroll);
   }
  }
  container.append(box);
 }
 if(!hasContent)container.append(node('p','表示できる本文がありません。Officeアプリで開くか、ダウンロードしてください。','muted'));
 if(result.truncated)container.append(node('p','表示件数に上限があります。全内容はOfficeアプリまたはダウンロードで確認してください。','muted'));
}
async function openPreview(d,f){
 const request=++previewRequest,app=officeApp(f.name),dialog=$('previewDialog'),link=$('previewNative');
 $('previewHeading').textContent=f.name;$('previewContent').replaceChildren();$('previewStatus').className='muted';$('previewStatus').textContent='資料を準備しています…';
 link.hidden=true;link.removeAttribute('href');$('previewDownload').onclick=()=>openFile(d,f.id,'download');
 if(!dialog.open)dialog.showModal();
 try{
  const v=await call({action:'open',id:d.id,fileId:f.id});if(request!==previewRequest||!dialog.open)return;
  if(app){link.textContent=app+'で開く';link.href=officeLaunchURL(f.name,v.url);link.hidden=false;}
  if(!supportsPreview(f.name)){$('previewStatus').textContent='この旧形式のファイルはブラウザでプレビューできません。'+app+'で開くか、ダウンロードしてください。';return;}
  const response=await fetch(v.url,{cache:'no-store'});if(!response.ok)throw new Error('資料を取得できませんでした。');
  const result=await previewFile(f.name,await response.arrayBuffer());if(request!==previewRequest||!dialog.open)return;
  $('previewStatus').textContent='簡易プレビュー（読み取り専用）。画像・書式・数式などはOfficeアプリで確認してください。';renderPreview(result);
 }catch(e){if(request===previewRequest&&dialog.open){$('previewStatus').className='error';$('previewStatus').textContent='簡易プレビューを表示できませんでした。Officeアプリで開くか、ダウンロードしてください。';}}
}
function filename(d,name){return (name||d.title||'資料').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_');}
async function downloadMergedPDF(d,files,b,status){
 if(b.disabled)return;
 b.disabled=true;status.className='muted';status.textContent='PDFを準備しています…';
 try{
  const {mergePDFs}=await import('./staff-documents-merge.mjs?v=20261223');
  const merged=await mergePDFs(files,async(f)=>{
   const v=await call({action:'open',id:d.id,fileId:f.id});
   const response=await fetch(v.url,{cache:'no-store'});
   if(!response.ok)throw new Error('資料を取得できませんでした。');
   return await response.arrayBuffer();
  },(i,total)=>{status.textContent='PDFを結合しています…（'+i+'／'+total+'）';});
  const url=URL.createObjectURL(new Blob([merged],{type:'application/pdf'})),a=document.createElement('a');
  a.href=url;a.download=filename(d,(d.title||'資料')+'_一括.pdf');a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
  status.textContent='PDFのダウンロードを開始しました。';
 }catch(e){status.className='error';status.textContent=e.message||'PDFを結合できませんでした。個別ダウンロードをお試しください。';}
 finally{b.disabled=false;}
}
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
 try{const v=await call({action:'history',id:d.id});$('historyList').replaceChildren();for(const row of v.versions){const box=node('article','','version');box.append(node('strong','第'+row.revision+'版'+(row.revision===d.revision?'（現在）':'')),node('p',date(row.created_at)+' ／ '+row.metadata.title,'muted'));for(const f of filesOf(row))box.append(attachmentRow(d,f));$('historyList').append(box);}}
 catch(e){$('historyList').textContent=e.message;}
}
$('loginForm').addEventListener('submit',async e=>{e.preventDefault();$('loginButton').disabled=true;$('loginError').textContent='';try{const v=await StepStaffAuth.login($('code').value.trim(),$('password').value);session=v.gradeSessionToken||v.systemPortalSessionToken;if(!session)throw new Error('ログイン情報を確認してください。');if(v.gradeSessionToken)await StepStaffAuth.persist(v.gradeSessionToken);localStorage.setItem('stepStaffAppAuth',JSON.stringify({code:v.code||$('code').value.trim(),name:v.name||'',permissionLevel:v.permissionLevel,gradeSessionToken:v.gradeSessionToken||'',systemPortalSessionToken:v.systemPortalSessionToken||''}));$('password').value='';await load();}catch(e){$('loginError').textContent=e.message;}finally{$('loginButton').disabled=false;}});
for(const id of ['search','filterCategory','filterCampus','filterYear','filterGrade','showPast'])$(id).addEventListener(id==='search'?'input':'change',render);
$('previewClose').addEventListener('click',()=>$('previewDialog').close());$('previewDialog').addEventListener('close',()=>{previewRequest++;$('previewNative').removeAttribute('href');$('previewContent').replaceChildren();});
$('openArchive').addEventListener('click',openArchive);$('archiveClose').addEventListener('click',()=>$('archiveDialog').close());$('archiveSearch').addEventListener('input',renderArchive);
$('clearFilters').addEventListener('click',()=>{for(const id of ['search','filterCategory','filterCampus','filterYear','filterGrade'])$(id).value='';$('showPast').checked=true;render();});
for(const [value,[label]] of Object.entries(CARD_COLORS)){$('cardColorSelect').add(new Option(label,value));}
$('cardNameInput').addEventListener('input',updatePreview);$('cardColorSelect').addEventListener('change',updatePreview);
$('appearanceForm').addEventListener('submit',saveAppearance);$('appearanceReset').addEventListener('click',resetAppearance);$('appearanceClose').addEventListener('click',()=>$('appearanceDialog').close());$('appearanceCancel').addEventListener('click',()=>$('appearanceDialog').close());$('appearanceDialog').addEventListener('close',()=>appearanceDoc=null);
$('openOrder').addEventListener('click',openOrder);$('orderClose').addEventListener('click',()=>$('orderDialog').close());$('orderReset').addEventListener('click',()=>setOrder([]));
$('deleteConfirm').addEventListener('click',confirmDelete);$('deleteCancel').addEventListener('click',closeDelete);$('deleteClose').addEventListener('click',closeDelete);$('deleteDialog').addEventListener('cancel',e=>{if(saving)e.preventDefault();});$('docFile').addEventListener('change',selectFiles);$('closeDetail').addEventListener('click',()=>$('detailDialog').close());$('addButton').addEventListener('click',()=>edit(null));$('refreshButton').addEventListener('click',load);$('documentForm').addEventListener('submit',save);$('cancelEdit').addEventListener('click',closeEdit);$('closeEdit').addEventListener('click',closeEdit);$('closeHistory').addEventListener('click',()=>$('historyDialog').close());$('editDialog').addEventListener('cancel',e=>{if(saving)e.preventDefault();});
session=savedToken();if(session)load();else gate();
})();
