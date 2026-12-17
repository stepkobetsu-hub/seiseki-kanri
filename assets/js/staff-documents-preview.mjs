// Read-only, local previews. Never inject document XML or execute document content.
const MAX_PART=12*1024*1024,MAX_TOTAL=32*1024*1024,MAX_ROWS=150,MAX_COLS=30,MAX_SECTIONS=15;
const utf8=new TextDecoder();
const extOf=name=>String(name||'').match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase()||'';
export function officeApp(name){return ({doc:'Word',docx:'Word',xls:'Excel',xlsx:'Excel',ppt:'PowerPoint',pptx:'PowerPoint',csv:'Excel'})[extOf(name)]||'';}
export function officeLaunchURL(name,signed){
 const scheme=({Word:'ms-word',Excel:'ms-excel',PowerPoint:'ms-powerpoint'})[officeApp(name)];
 if(!scheme)return '';
 const url=new URL(signed);
 if(url.protocol!=='https:'||url.username||url.password||url.href.includes('|'))throw new Error('資料リンクを確認できませんでした。');
 return scheme+':ofv|u|'+url.href;
}
export function supportsPreview(name){return ['docx','xlsx','pptx','csv'].includes(extOf(name));}
export function parseCSV(text){
 const rows=[];let row=[],field='',quoted=false,truncated=false;
 const add=()=>{if(row.length<MAX_COLS)row.push(field);else truncated=true;field='';};
 const next=()=>{add();rows.push(row);row=[];};
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(c==='"'){if(quoted&&text[i+1]==='"'){field+='"';i++;}else if(quoted||!field)quoted=!quoted;else field+=c;}
  else if(!quoted&&c===',')add();
  else if(!quoted&&(c==='\r'||c==='\n')){if(c==='\r'&&text[i+1]==='\n')i++;next();if(rows.length>=MAX_ROWS){truncated ||= i<text.length-1;break;}}
  else if(field.length<20000)field+=c;else truncated=true;
 }
 if(rows.length<MAX_ROWS&&(row.length||field||!rows.length||text.endsWith(',')))next();
 return {rows,truncated};
}
function decodeCSV(bytes){
 if(bytes[0]===0xff&&bytes[1]===0xfe)return new TextDecoder('utf-16le').decode(bytes);
 if(bytes[0]===0xfe&&bytes[1]===0xff)return new TextDecoder('utf-16be').decode(bytes);
 try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{return new TextDecoder('shift_jis').decode(bytes);}
}
export function zipReader(buffer){
 const data=new Uint8Array(buffer),v=new DataView(data.buffer,data.byteOffset,data.byteLength),len=data.length,entries=new Map();let total=0;
 const fail=()=>{throw new Error('ファイル形式を確認できませんでした。');};
 if(len<22)fail();
 let end=-1;for(let i=len-22;i>=Math.max(0,len-65557);i--){if(v.getUint32(i,true)===0x06054b50&&i+22+v.getUint16(i+20,true)===len){end=i;break;}}if(end<0)fail();
 const count=v.getUint16(end+10,true),dirSize=v.getUint32(end+12,true),dirOffset=v.getUint32(end+16,true);if(count>10000||dirOffset+dirSize>end)fail();
 let pos=dirOffset;
 for(let i=0;i<count;i++){
  if(pos+46>end||v.getUint32(pos,true)!==0x02014b50)fail();
  const flags=v.getUint16(pos+8,true),method=v.getUint16(pos+10,true),compressed=v.getUint32(pos+20,true),uncompressed=v.getUint32(pos+24,true),n=v.getUint16(pos+28,true),extra=v.getUint16(pos+30,true),comment=v.getUint16(pos+32,true),offset=v.getUint32(pos+42,true);
  if(pos+46+n+extra+comment>end)fail();
  const name=utf8.decode(data.subarray(pos+46,pos+46+n));
  entries.set(name,{flags,method,compressed,uncompressed,offset});pos+=46+n+extra+comment;
 }
 return {names:[...entries.keys()],async text(name){
  const e=entries.get(name);if(!e)return null;
  if(e.flags&1||e.uncompressed>MAX_PART||total+e.uncompressed>MAX_TOTAL)throw new Error('プレビューできる容量を超えています。');
  if(e.offset+30>len||v.getUint32(e.offset,true)!==0x04034b50)fail();
  const start=e.offset+30+v.getUint16(e.offset+26,true)+v.getUint16(e.offset+28,true);
  if(start+e.compressed>len)fail();
  const chunk=data.subarray(start,start+e.compressed);
  let out;
  if(e.method===0)out=chunk;
  else if(e.method===8){
   const reader=new Blob([chunk]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
   const parts=[];let size=0;
   try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>e.uncompressed||size>MAX_PART)throw new Error('プレビューできる容量を超えています。');parts.push(value);}}finally{await reader.cancel().catch(()=>{});}
   out=new Uint8Array(size);let at=0;for(const p of parts){out.set(p,at);at+=p.length;}
  }else fail();
  if(out.length!==e.uncompressed)fail();total+=out.length;return utf8.decode(out);
 }};
}
const descendants=(el,name)=>Array.from(el?.getElementsByTagNameNS('*',name)||[]);
const direct=(el,name)=>Array.from(el?.children||[]).filter(x=>x.localName===name);
const first=(el,name)=>descendants(el,name)[0];
const joined=(el,name)=>descendants(el,name).map(x=>x.textContent||'').join('');
function attr(el,name){return Array.from(el?.attributes||[]).find(x=>x.localName===name)?.value||'';}
function relationId(el){return Array.from(el?.attributes||[]).find(x=>x.localName==='id'&&x.namespaceURI?.endsWith('/relationships'))?.value||'';}
async function readXML(zip,name,required=true){
 const source=await zip.text(name);if(source===null){if(required)throw new Error('資料の内容を読み込めませんでした。');return null;}
 if(/<!DOCTYPE|<!ENTITY/i.test(source))throw new Error('このXML形式には対応していません。');
 const doc=new DOMParser().parseFromString(source,'application/xml');
 if(doc.getElementsByTagName('parsererror').length)throw new Error('資料の内容を読み込めませんでした。');
 return doc;
}
function wordParagraph(p){
 let out='';for(const e of descendants(p,'t').concat(descendants(p,'tab'),descendants(p,'br')).sort((a,b)=>a.compareDocumentPosition(b)&4?-1:1)){out+=e.localName==='tab'?'\t':e.localName==='br'?'\n':e.textContent||'';}
 return out;
}
function tableFromWord(t){
 const rows=direct(t,'tr');return rows.slice(0,MAX_ROWS).map(r=>direct(r,'tc').slice(0,MAX_COLS).map(c=>direct(c,'p').map(wordParagraph).join('\n')));
}
async function wordPreview(zip){
 const doc=await readXML(zip,'word/document.xml'),body=first(doc,'body'),blocks=[];let truncated=false;
 for(const p of Array.from(body?.children||[])){
  if(blocks.length>=300){truncated=true;break;}
  if(p.localName==='p'){const text=wordParagraph(p);if(text)blocks.push({type:'text',text:text.slice(0,20000)});}
  if(p.localName==='tbl'){blocks.push({type:'table',rows:tableFromWord(p)});if(direct(p,'tr').length>MAX_ROWS||direct(p,'tr').some(r=>direct(r,'tc').length>MAX_COLS))truncated=true;}
 }
 return {sections:[{title:'本文',blocks}],truncated};
}
function partPath(base,target){
 if(!target||target.includes('\\')||target.includes(':'))return '';
 const parts=target.startsWith('/')?[]:base.split('/').slice(0,-1);
 for(const p of target.split('/')){if(!p||p==='.')continue;if(p==='..'){if(!parts.length)return '';parts.pop();}else parts.push(p);}
 return parts.join('/');
}
async function relations(zip,name){
 const rel=await readXML(zip,name,false),map=new Map();for(const r of descendants(rel,'Relationship'))if(attr(r,'TargetMode')!=='External')map.set(attr(r,'Id'),attr(r,'Target'));return map;
}
function colNumber(ref){const m=String(ref||'').match(/^([A-Z]+)\d+$/i);if(!m)return -1;let n=0;for(const c of m[1].toUpperCase())n=n*26+c.charCodeAt(0)-64;return n-1;}
function cellValue(c,shared){
 const type=attr(c,'t'),v=first(c,'v')?.textContent||'';
 if(type==='inlineStr')return joined(c,'t');if(type==='s')return shared[Number(v)]||'';if(type==='b')return v==='1'?'TRUE':'FALSE';
 return v||((first(c,'f')?.textContent)?'='+first(c,'f').textContent:'');
}
async function excelPreview(zip){
 const wb=await readXML(zip,'xl/workbook.xml'),rel=await relations(zip,'xl/_rels/workbook.xml.rels'),ss=await readXML(zip,'xl/sharedStrings.xml',false),shared=descendants(ss,'si').map(s=>joined(s,'t')),sheets=descendants(wb,'sheet'),sections=[];let truncated=sheets.length>MAX_SECTIONS;
 for(const sh of sheets.slice(0,MAX_SECTIONS)){
  const path=partPath('xl/workbook.xml',rel.get(relationId(sh))),doc=path?await readXML(zip,path,false):null,rows=[],source=descendants(doc,'row');
  if(!doc)continue;
  if(source.length>MAX_ROWS)truncated=true;
  for(const r of source.slice(0,MAX_ROWS)){
   const row=[];for(const c of direct(r,'c')){let col=colNumber(attr(c,'r'));if(col<0)col=row.length;if(col>=MAX_COLS){truncated=true;continue;}row[col]=cellValue(c,shared).slice(0,20000);}
   rows.push(Array.from(row,x=>x||''));
  }
  sections.push({title:attr(sh,'name')||'シート',blocks:[{type:'table',rows}]});
 }
 return {sections,truncated};
}
async function pptPreview(zip){
 const ppt=await readXML(zip,'ppt/presentation.xml'),rel=await relations(zip,'ppt/_rels/presentation.xml.rels'),ids=descendants(ppt,'sldId'),sections=[];let truncated=ids.length>MAX_SECTIONS;
 for(const id of ids.slice(0,MAX_SECTIONS)){
  const path=partPath('ppt/presentation.xml',rel.get(relationId(id))),doc=path?await readXML(zip,path,false):null;if(!doc)continue;
  const blocks=descendants(doc,'p').map(p=>joined(p,'t')).filter(Boolean).slice(0,200).map(text=>({type:'text',text:text.slice(0,20000)}));
  sections.push({title:'スライド '+(sections.length+1),blocks});
 }
 return {sections,truncated};
}
export async function previewFile(name,buffer){
 const ext=extOf(name);
 if(ext==='csv'){const {rows,truncated}=parseCSV(decodeCSV(new Uint8Array(buffer)));return {sections:[{title:'CSV',blocks:[{type:'table',rows}]}],truncated};}
 const zip=zipReader(buffer);
 if(ext==='docx')return wordPreview(zip);if(ext==='xlsx')return excelPreview(zip);if(ext==='pptx')return pptPreview(zip);
 throw new Error('この形式は簡易プレビューに対応していません。');
}
