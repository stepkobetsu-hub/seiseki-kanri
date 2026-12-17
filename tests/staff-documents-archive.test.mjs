import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {matchesSearch} from '../assets/js/staff-documents-search.mjs';
const code=fs.readFileSync(new URL('../assets/js/staff-documents.js',import.meta.url),'utf8');
const source=code.slice(code.indexOf('function searchDocument('),code.indexOf('function clean('));
const html=fs.readFileSync(new URL('../staff_documents.html',import.meta.url),'utf8');
class Element{
 constructor(tag='',text='',cls=''){this.tag=tag;this.textContent=text;this.className=cls;this.children=[];this.value='';this.checked=false;this.hidden=false;}
 append(...children){this.children.push(...children);}
 replaceChildren(...children){this.children=children;}
 showModal(){this.open=true;}
}
const find=(el,text)=>[el,...el.children.flatMap(c=>find(c,text))].filter(e=>e.tag==='button'&&e.textContent===text);
function fixture(level,docs){
 const elements=new Map(),$=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};
 const events=[],button=(text,fn,cls)=>Object.assign(new Element('button',text,cls),{click:fn}),filesOf=d=>d.files;
 const context=vm.createContext({$,node:(...args)=>new Element(...args),button,filesOf,actor:{level},orderedDocuments:()=>docs,displayTitle:d=>d.title,matchesSearch,customOrder:[],folded:new Set(['folded','archived']),applyAppearance:()=>{},details:d=>events.push(['open',d.id]),archive:d=>events.push(['restore',d.id]),copyButton:d=>button('リンクコピー',()=>events.push(['copy',d.id])),deleteButton:d=>button(d.deleting?'削除を再試行':'完全削除',()=>events.push(['delete-dialog',d.id])),card:d=>new Element('article',d.title),tinyCard:d=>new Element('article',d.title)});
 vm.runInContext(source,context);return {context,$,events};
}
const doc=(id,title,archived=false,deleting=false)=>({id,title,archived,deleting,category:'学習資料',campus:'共通',academic_year:'通年',grades:[],files:[{name:'教材.pdf'}],revision:1});
test('archive button appears next to folded heading even with no folded documents',()=>{
 assert.match(html,/<section id="foldedSection"><div[^>]+><h2 id="foldedCount">[^<]+<\/h2><button id="openArchive"/);
 const {$,context}=fixture(4,[doc('normal','通常資料')]);context.render();assert.equal($('foldedList').hidden,true);assert.match($('openArchive').textContent,/0件/);context.openArchive();assert.equal($('archiveDialog').open,true);assert.match($('archiveList').children[0].textContent,/ありません/);
});
test('archive list ignores main filters and folded settings; opens archived documents from their titles and search',()=>{
 const {$,context,events}=fixture(4,[doc('normal','通常資料'),doc('archived','冬休み教材',true),doc('folded','しまった資料')]);
 $('search').value='該当なし';context.render();assert.match($('resultCount').textContent,/0件/);context.openArchive();assert.match($('openArchive').textContent,/1件/);assert.equal($('archiveList').children.length,1);
 find($('archiveList'),'冬休み教材')[0].click();find($('archiveList'),'資料を見る')[0].click();assert.deepEqual(events,[['open','archived'],['open','archived']]);
 $('archiveSearch').value='fuyuyasumi';context.renderArchive();assert.equal(find($('archiveList'),'資料を見る').length,1);$('archiveSearch').value='通常資料';context.renderArchive();assert.equal(find($('archiveList'),'資料を見る').length,0);
});
test('archive action permissions and pending-delete retries',()=>{
 for(const level of [1,2,3,4]){
  const {$,context,events}=fixture(level,[doc('archived','保存済み',true),doc('pending','処理中',true,true),doc('normal','通常')]);context.openArchive();
  assert.equal(find($('archiveList'),'資料を見る').length,1);
  assert.equal(find($('archiveList'),'復元').length,level>=3?1:0);
  assert.equal(find($('archiveList'),'完全削除').length,level===4?1:0);
  assert.equal(find($('archiveList'),'削除を再試行').length,level===4?1:0);
  if(level===4){find($('archiveList'),'完全削除')[0].click();assert.deepEqual(events,[['delete-dialog','archived']]);}
 }
});
