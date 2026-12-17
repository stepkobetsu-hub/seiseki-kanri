export const CARD_COLORS=Object.freeze({'':['元の色'],blue:['水色','#dff3ff','#85c9f1'],green:['緑','#dcfce7','#7ad8a5'],yellow:['黄色','#fff3bf','#edc052'],orange:['オレンジ','#ffe3d2','#f4ad84'],pink:['ピンク','#ffe3ed','#f0a4c0'],purple:['紫','#eee5ff','#bba0f4'],gray:['グレー','#e9edf2','#afbccc'],white:['白','#ffffff','#b8cadd']});
export function sanitizeAppearance(value){
 const name=typeof value?.name==='string'?value.name.trim().slice(0,150):'';
 const color=typeof value?.color==='string'&&Object.hasOwn(CARD_COLORS,value.color)?value.color:'';
 return {name,color};
}
export function mergeOrder(saved,defaultIds){
 const existing=new Set(defaultIds),seen=new Set(),ordered=[];
 for(const id of [...(Array.isArray(saved)?saved:[]),...defaultIds]){
  if(typeof id==='string'&&existing.has(id)&&!seen.has(id)){seen.add(id);ordered.push(id);}
 }
 return ordered;
}
export function moveTo(order,id,target){
 const from=order.indexOf(id),to=order.indexOf(target);
 if(from<0||to<0||from===to)return order.slice();
 const result=order.slice();result.splice(from,1);result.splice(to,0,id);return result;
}
export function moveBy(order,id,delta){
 const from=order.indexOf(id);if(from<0)return order.slice();
 const to=Math.max(0,Math.min(order.length-1,from+delta));return moveTo(order,id,order[to]);
}
