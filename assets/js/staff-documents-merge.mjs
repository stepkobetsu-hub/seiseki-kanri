// Merge PDF pages in the browser, in the same order as the authorized attachment list.
import {PDFDocument} from './vendor/pdf-lib-1.17.1.mjs';
export async function mergePDFs(files,getBytes,onProgress=()=>{}){
 if(!Array.isArray(files)||files.length<2)throw new Error('PDFが2件以上必要です。');
 const out=await PDFDocument.create();
 for(let i=0;i<files.length;i++){
  const f=files[i];onProgress(i+1,files.length);
  try{
   const source=await PDFDocument.load(await getBytes(f));
   const pages=await out.copyPages(source,source.getPageIndices());
   for(const page of pages)out.addPage(page);
  }catch(e){throw new Error('「'+f.name+'」のPDFを結合できませんでした。個別ダウンロードをお試しください。',{cause:e});}
 }
 return await out.save();
}
