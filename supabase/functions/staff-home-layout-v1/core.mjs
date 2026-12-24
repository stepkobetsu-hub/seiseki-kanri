const themes = new Set(['cute','dark','modern','natural']);
const colors = new Set(['','blue','green','yellow','orange','pink','purple','gray','white']);
const icons = new Set(['','📂','📋','📚','🗓️','🔎','👥','📝','📊','💴','🏦','🧾','💳','📣','✉️','📷','🖨️','💻','⭐','✅','⚙️']);
export class LayoutError extends Error {
  constructor(status, code, message) { super(message); this.status=status; this.code=code; }
}
const invalid = () => new LayoutError(400,'INVALID_LAYOUT','設定の内容を確認してください。');
const keyValid = x => typeof x==='string'&&x.length>0&&x.length<=1024&&!/[\x00-\x1f\x7f]/.test(x);
const uuidValid = x => typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x);
const unique = arr => [...new Set(arr)];
function keyArray(x) {
  if(!Array.isArray(x)||x.length>300||x.some(k=>!keyValid(k)))throw invalid();
  return unique(x);
}
export function cleanLayout(x) {
  if(!x||typeof x!=='object'||Array.isArray(x)||!themes.has(x.theme)||!Array.isArray(x.appearance)||x.appearance.length>300)throw invalid();
  const order=keyArray(x.order),stashed=keyArray(x.stashed);
  const seen=new Set(),appearance=[];
  for(const pair of x.appearance){
    if(!Array.isArray(pair)||pair.length!==2||!keyValid(pair[0])||seen.has(pair[0]))throw invalid();
    const [k,a]=pair;
    if(!a||typeof a!=='object'||!colors.has(a.color)||!icons.has(a.icon)||typeof a.name!=='string'||a.name.length>48||/[\x00-\x1f\x7f]/.test(a.name))throw invalid();
    seen.add(k);
    if(a.color||a.icon||a.name)appearance.push([k,{color:a.color,icon:a.icon,name:a.name}]);
  }
  const layout={order,stashed,appearance,theme:x.theme};
  if(new TextEncoder().encode(JSON.stringify(layout)).length>48000)throw invalid();
  return layout;
}
const asPublic = row => row?{revision:Number(row.revision),layout:row.layout,updatedAt:row.updated_at,mutationId:row.mutation_id}:null;
const same = (a,b) => JSON.stringify(cleanLayout(a))===JSON.stringify(cleanLayout(b));
const conflict = row => ({status:409,body:{success:false,code:'CONFLICT',error:'別のブラウザで設定が更新されています。',current:asPublic(row)}});
export async function layoutAction(p,deps) {
  if(!p||typeof p!=='object'||Array.isArray(p)||typeof p.token!=='string'||!p.token||p.token.length>2000)throw new LayoutError(401,'AUTH_REQUIRED','スタッフ用アプリにログインしてください。');
  if(!['get','save'].includes(p.action))throw invalid();
  const code=await deps.verify(p.token);
  // The staff identifier is always derived by the existing server-side session
  // verifier. A client-supplied staff_code is never used.
  if(typeof code!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(code))throw new LayoutError(403,'FORBIDDEN','スタッフ権限を確認してください。');
  const current=await deps.read(code);
  if(p.action==='get')return {status:200,body:{success:true,current:asPublic(current)}};
  if(!Number.isInteger(p.expectedRevision)||p.expectedRevision<0||p.expectedRevision>2147483645||!uuidValid(p.mutationId))throw invalid();
  const layout=cleanLayout(p.layout);
  if(current?.mutation_id===p.mutationId){
    return same(current.layout,layout)?{status:200,body:{success:true,current:asPublic(current)}}:conflict(current);
  }
  if((current?.revision||0)!==p.expectedRevision)return conflict(current);
  const row={staff_code:code,revision:p.expectedRevision+1,layout,mutation_id:p.mutationId,updated_at:new Date().toISOString()};
  const saved=p.expectedRevision===0?await deps.insert(row):await deps.update(code,p.expectedRevision,row);
  if(saved)return {status:200,body:{success:true,current:asPublic(saved)}};
  const latest=await deps.read(code);
  if(latest?.mutation_id===p.mutationId&&same(latest.layout,layout))return {status:200,body:{success:true,current:asPublic(latest)}};
  return conflict(latest);
}
