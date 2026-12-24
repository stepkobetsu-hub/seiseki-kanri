/* Per-account staff home layout synchronization. Local storage is only a cache
   and durable pending-edit journal; the server revision is authoritative. */
(function(root){
  'use strict';
  const copy=x=>x==null?x:JSON.parse(JSON.stringify(x));
  const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  function create(opts) {
    let ctx=null;
    const active=c=>ctx===c;
    function persist(c) {
      if(!active(c))return;
      try{opts.write(c.code,{revision:c.revision,pending:c.pending,backup:c.backup});}catch{}
    }
    function show(c,state,row=null) {
      if(!active(c))return;
      c.state=state;
      opts.status({state,updatedAt:row?.updatedAt||c.updatedAt||null,hasBackup:!!c.backup,conflict:state==='conflict'});
    }
    function pending(c,layout,base=c.revision) {
      c.pending={layout:copy(layout),mutationId:opts.uuid(),baseRevision:base};
      persist(c);
    }
    function applyRemote(c,row) {
      c.revision=row?.revision||0;c.updatedAt=row?.updatedAt||null;c.conflict=null;
      if(row?.layout)opts.apply(copy(row.layout));
      persist(c);
    }
    function handleGet(c,row) {
      const first=!c.loaded, hadRevision=c.revision!==null;
      c.loaded=true;const rev=row?.revision||0;
      if(c.pending){
        if(row?.mutationId===c.pending.mutationId){
          c.pending=null;applyRemote(c,row);return;
        }
        if(c.pending.baseRevision===null&&rev===0)c.pending.baseRevision=0;
        if(c.pending.baseRevision!==rev){c.conflict={current:row};c.updatedAt=row?.updatedAt||null;persist(c);return;}
        c.revision=rev;c.conflict=null;c.updatedAt=row?.updatedAt||null;persist(c);return;
      }
      if(row){
        // Preserve the existing browser's legacy layout before adopting the
        // server for the first time. Never silently overwrite another device.
        if(first&&!hadRevision&&c.hasLegacy&&!equal(c.legacy,row.layout)&&!c.backup)c.backup=copy(c.legacy);
        if(first||rev!==c.revision)applyRemote(c,row);
        else {c.updatedAt=row.updatedAt||c.updatedAt;persist(c);}
      }else{
        c.revision=0;c.updatedAt=null;c.conflict=null;
        // A clean browser is not allowed to initialize the shared record.
        // Only a meaningful, existing local layout is imported automatically.
        if(first&&c.hasLegacy)pending(c,c.legacy,0);
        else persist(c);
      }
    }
    async function run(c,forcePull=false) {
      if(!active(c)||!c.token)return;
      if(c.busy){c.again=c.again||forcePull;return c.busy;}
      const work=async()=>{
        try{
          if(!c.loaded||forcePull||c.conflict||!c.pending){
            show(c,'loading');
            const result=await opts.request(c.token,{action:'get'});
            if(!active(c))return;
            handleGet(c,result.current??null);
          }
          if(c.conflict){show(c,'conflict',c.conflict.current);return;}
          while(active(c)&&c.pending) {
            const sent=c.pending;
            // If the first load was unsuccessful, no blind writes are possible.
            if(sent.baseRevision===null||sent.baseRevision!==c.revision){c.conflict={current:null};show(c,'conflict');return;}
            show(c,'saving');
            const result=await opts.request(c.token,{action:'save',expectedRevision:sent.baseRevision,layout:sent.layout,mutationId:sent.mutationId});
            if(!active(c))return;
            if(result.conflict){c.conflict={current:result.current??null};c.updatedAt=result.current?.updatedAt||null;persist(c);show(c,'conflict',result.current);return;}
            const row=result.current;
            if(!row||!Number.isInteger(row.revision)||row.mutationId!==sent.mutationId)throw Error('Invalid sync response');
            c.revision=row.revision;c.updatedAt=row.updatedAt||null;c.conflict=null;
            if(c.pending===sent)c.pending=null;
            else if(c.pending)c.pending.baseRevision=row.revision;
            persist(c);
          }
          show(c,c.revision?'synced':'empty');
        }catch(e){
          if(active(c))show(c,e?.authRequired?'auth':'offline');
        }
      };
      c.busy=work();
      try{await c.busy;}finally{
        if(!active(c))return;
        c.busy=null;
        const again=c.again;c.again=false;
        if(again&&c.state!=='offline'&&c.state!=='auth'&&c.state!=='conflict')void run(c,again);
      }
    }
    function start({code,token,legacy,hasLegacy}) {
      if(!code||!token)return;
      if(ctx?.code===code){const changed=ctx.token!==token;ctx.token=token;if(changed)void run(ctx,true);return;}
      let m={};
      try{m=opts.read(code)||{};}catch{}
      ctx={code,token,revision:Number.isInteger(m.revision)&&m.revision>=0?m.revision:null,pending:m.pending?.layout&&typeof m.pending.mutationId==='string'?copy(m.pending):null,
        backup:m.backup?copy(m.backup):null,legacy:copy(legacy),hasLegacy:!!hasLegacy,loaded:false,conflict:null,updatedAt:null,busy:null,again:false,state:'loading'};
      if(ctx.pending)opts.apply(copy(ctx.pending.layout));
      void run(ctx,true);
    }
    function stop(){ctx=null;opts.status({state:'idle',hasBackup:false,conflict:false});}
    function changed() {
      const c=ctx;if(!c)return;
      pending(c,opts.capture(),c.pending?.baseRevision??c.revision);
      if(c.conflict){show(c,'conflict',c.conflict.current);return;}
      // Journal synchronously; save starts immediately. Changes made during
      // an in-flight request are picked up by its serial save loop.
      void run(c,false);
    }
    function sync(){if(ctx)void run(ctx,true);}
    function useRemote(){
      const c=ctx;if(!c?.conflict)return;
      if(c.pending&&!c.backup)c.backup=copy(c.pending.layout);
      c.pending=null;applyRemote(c,c.conflict.current);
      show(c,c.revision?'synced':'empty');
    }
    function useLocal() {
      const c=ctx;if(!c?.conflict)return;
      c.revision=c.conflict.current?.revision||0;c.updatedAt=c.conflict.current?.updatedAt||null;c.conflict=null;c.loaded=true;
      pending(c,opts.capture(),c.revision);void run(c,false);
    }
    function useBackup() {
      const c=ctx;if(!c?.backup)return;
      const backup=copy(c.backup);c.backup=null;
      opts.apply(backup);pending(c,opts.capture(),c.revision);
      if(c.conflict){show(c,'conflict',c.conflict.current);return;}void run(c,false);
    }
    return {start,stop,changed,sync,useRemote,useLocal,useBackup};
  }
  const api={create};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else root.StepStaffHomeLayoutSync=api;
})(typeof window==='object'?window:globalThis);
