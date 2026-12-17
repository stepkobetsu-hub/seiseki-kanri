import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateRawSync} from 'node:zlib';
import {officeApp,officeLaunchURL,supportsPreview,parseCSV,previewFile,zipReader} from '../assets/js/staff-documents-preview.mjs';
function zip(name,text,zipSize=null){
 const raw=Buffer.from(text),compressed=deflateRawSync(raw),n=Buffer.from(name),local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);
 local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(8,8);local.writeUInt32LE(compressed.length,18);local.writeUInt32LE(raw.length,22);local.writeUInt16LE(n.length,26);
 central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(8,10);central.writeUInt32LE(compressed.length,20);central.writeUInt32LE(zipSize??raw.length,24);central.writeUInt16LE(n.length,28);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+n.length,12);end.writeUInt32LE(local.length+n.length+compressed.length,16);
 const data=Buffer.concat([local,n,compressed,central,n,end]);return data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength);
}
test('all Office file extensions have native read-only open links, reject unsafe URLs',()=>{
 for(const [ext,label,scheme] of [['doc','Word','ms-word'],['docx','Word','ms-word'],['xls','Excel','ms-excel'],['xlsx','Excel','ms-excel'],['ppt','PowerPoint','ms-powerpoint'],['pptx','PowerPoint','ms-powerpoint'],['csv','Excel','ms-excel']]){
  assert.equal(officeApp('file.'+ext),label);assert.equal(officeLaunchURL('file.'+ext,'https://example.com/file?token=abc'),scheme+':ofv|u|https://example.com/file?token=abc');
 }
 assert.throws(()=>officeLaunchURL('file.docx','javascript:alert(1)'));assert.throws(()=>officeLaunchURL('file.docx','https://example.com/f|x'));
 for(const e of ['docx','xlsx','pptx','csv'])assert.equal(supportsPreview('a.'+e),true);
 for(const e of ['doc','xls','ppt','pdf'])assert.equal(supportsPreview('a.'+e),false);
});
test('CSV parsing handles Japanese, quoted commas/newlines and escaped quotes; preview reads UTF-8',async()=>{
 assert.deepEqual(parseCSV('氏名,点数\r\n"名,前","100\n点"\r\n"a""b",\r\n').rows,[['氏名','点数'],['名,前','100\n点'],['a"b','']]);
 assert.equal(parseCSV(Array(155).fill('a,b').join('\n')).truncated,true);
 const result=await previewFile('test.csv',new TextEncoder().encode('氏名,点数\n生徒,90').buffer);
 assert.deepEqual(result.sections[0].blocks[0].rows,[['氏名','点数'],['生徒','90']]);
});
test('ZIP reader validates stored sizes and bounds and decompresses actual OOXML XML without executing it',async()=>{
 const fixture=zip('word/document.xml','<document>日本語</document>'),reader=zipReader(fixture);
 assert.equal(await reader.text('word/document.xml'),'<document>日本語</document>');assert.equal(await reader.text('missing'),null);assert.throws(()=>zipReader(new ArrayBuffer(10)));
 await assert.rejects(zipReader(zip('large','abc',13*1024*1024)).text('large'),/容量/);
 await assert.rejects(zipReader(zip('bad','abcdef',1)).text('bad'),/容量/);
});
