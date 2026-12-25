#!/usr/bin/env python3
"""STEP staff document registration: prepare a capability, then transfer local files.
Use the authenticated Supabase project connection to execute grant.sql between phases.
No service-role key or staff-session token is required on the client.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sys
import urllib.request
import urllib.error
import uuid

ENDPOINT = "https://wisedgcgwaebtkprdhth.supabase.co/functions/v1/staff-documents-v1"
CATEGORIES = ["季節講習","模試","学習資料","進路資料","教室案内","申込書・届出","講師","その他"]
GRADES = ["小学生","中1","中2","中3","高校生","保護者","講師"]
EXTS = {"pdf","xlsx","xls","docx","doc","pptx","ppt","csv","zip"}
MAX_BYTES = 20*1024*1024

def hash_bytes(b): return hashlib.sha256(b).hexdigest()
def sha(path):
    h=hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda:f.read(1024*1024),b""): h.update(chunk)
    return h.hexdigest()
def j(x): return json.dumps(x,ensure_ascii=False,separators=(",",":"))
def sql_text(x): return "'" + x.replace("'","''") + "'"
def private_write(path, b):
    with os.fdopen(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),"w",encoding="utf-8") as f:
        f.write(b)
def prepare(a):
    if not 1<=len(a.files)<=20: raise ValueError("添付は1〜20点")
    if not a.title.strip() or len(a.title.strip())>150 or len(a.description.strip())>2000 or len(a.reading.strip())>500: raise ValueError("資料名・説明・よみの長さを確認")
    if not re.fullmatch(r"20\d{2}年度|通年",a.year): raise ValueError("年度は2027年度など、または通年")
    fs=[]; local={}
    for original in a.files:
        p=Path(original).resolve(strict=True); size=p.stat().st_size; ext=p.suffix[1:].lower()
        name=p.stem[:199-len(ext)]+'.'+ext
        if not p.is_file() or not 1<=size<=MAX_BYTES or ext not in EXTS or re.search(r'[\\/\x00-\x1f\x7f"]',name): raise ValueError("添付不可: "+p.name)
        # The API uses JS UTF-16 length for file names. Reject unusually long supplementary characters.
        if len(name.encode("utf-16-le"))//2>200: raise ValueError("ファイル名が長すぎます: "+p.name)
        id=str(uuid.uuid4()); fs.append(dict(id=id,name=name,size=size,sha256=sha(p))); local[id]=str(p)
    replacing=a.replace_id is not None
    if replacing != (a.expected_revision is not None) or (replacing and a.expected_revision<1):
        raise ValueError("--replace-id と --expected-revision（1以上）を両方指定")
    if a.connector_stage and not replacing: raise ValueError("--connector-stage は既存資料の差し替え専用")
    if a.connector_stage and sum(f["size"] for f in fs)>MAX_BYTES: raise ValueError("コネクタ経由は合計20MBまで")
    doc_id=str(uuid.UUID(a.replace_id)) if replacing else str(uuid.uuid4()); token=secrets.token_hex(32); mutation=str(uuid.uuid4())
    doc=dict(id=doc_id,title=a.title.strip(),category=a.category,campus=a.campus,academic_year=a.year,grades=a.grade,description=a.description.strip(),archived=a.archive,pinned=a.pin,current_file_id=fs[0]["id"],file_ids=[f["id"] for f in fs],search_reading=a.reading.strip())
    metadata=dict(mode="chatgpt-replace-v1" if replacing else "chatgpt-batch-v1",document=doc,files=fs,mutationId=mutation)
    if replacing: metadata["expectedRevision"]=a.expected_revision
    if a.connector_stage:
        metadata.update(mode="chatgpt-staged-replace-v1",ready=False,payloads={})
    values=",".join([sql_text(doc_id)+"::uuid",sql_text(hash_bytes(token.encode())),sql_text(fs[0]["sha256"]),sql_text(j(metadata))+"::jsonb","now()+interval '30 minutes'"])
    if replacing:
        sql=("insert into public.staff_document_imports (document_id,token_hash,file_hash,metadata,expires_at) select "+values
             +" where exists(select 1 from public.staff_documents where id="+sql_text(doc_id)+"::uuid and revision="+str(a.expected_revision)+")"
             +" on conflict(document_id) do update set token_hash=excluded.token_hash,file_hash=excluded.file_hash,metadata=excluded.metadata,expires_at=excluded.expires_at"
             +" where staff_document_imports.expires_at<=now() returning document_id,expires_at;\n")
    else:
        sql=("insert into public.staff_document_imports (document_id,token_hash,file_hash,metadata,expires_at) values ("+values+") returning document_id,expires_at;\n")
    a.state_dir.mkdir(mode=0o700,parents=False,exist_ok=False)
    private_write(a.state_dir/"state.json",j(dict(apiImportToken=None if a.connector_stage else token,metadata=metadata,local=local)))
    private_write(a.state_dir/"grant.sql",sql)
    if a.connector_stage: stage_sql(a.state_dir, metadata, local)
    print(j(dict(documentId=doc_id,fileCount=len(fs),expectedRevision=a.expected_revision,sqlPath=str(a.state_dir/"grant.sql"))))

def stage_sql(directory, m, local):
    """Private SQL files for the project-management connector when direct HTTP is unavailable."""
    doc=m["document"]; doc_id=doc["id"]; mutation=m["mutationId"]
    where="document_id="+sql_text(doc_id)+"::uuid and metadata->>'mutationId'="+sql_text(mutation)+" and metadata->>'mode'='chatgpt-staged-replace-v1'"
    active=where+" and expires_at>now()"
    ready=active+" and metadata->>'ready'='true'"
    checks=[]; order=0
    for f in m["files"]:
        path=Path(local[f["id"]]); assert sha(path)==f["sha256"] and path.stat().st_size==f["size"]
        fid=f["id"]; field="coalesce(metadata->'payloads'->"+sql_text(fid)+",'[]'::jsonb)"
        n=0
        with path.open("rb") as stream:
            for blob in iter(lambda:stream.read(300000),b""):
                order+=1
                chunk=base64.b64encode(blob).decode("ascii")
                q=("update public.staff_document_imports set metadata=jsonb_set(metadata,array['payloads',"+sql_text(fid)+"],"+field
                   +"||jsonb_build_array("+sql_text(chunk)+"),true) where "+active+" and metadata->>'ready'='false' and jsonb_array_length("+field+")="+str(n)+" returning document_id;\n")
                private_write(directory/f"stage-{order:03d}.sql",q)
                n+=1
        checks.append("jsonb_array_length("+field+")="+str(n))
    target="exists(select 1 from public.staff_documents d where d.id=document_id and d.revision="+str(m["expectedRevision"])+")"
    notify="net.http_post(url:="+sql_text(ENDPOINT)+",body:=jsonb_build_object('action','apiImportProcessStaged','documentId',document_id,'mutationId',metadata->>'mutationId'),headers:=jsonb_build_object('Content-Type','application/json'),timeout_milliseconds:=120000) as request_id"
    arm=("with armed as (update public.staff_document_imports set metadata=jsonb_set(metadata,'{ready}','true'::jsonb) where "
         +active+" and metadata->>'ready'='false' and "+target+" and "+" and ".join(checks)+" returning document_id,metadata) select document_id,"+notify+" from armed;\n")
    private_write(directory/"run.sql",arm)
    private_write(directory/"retry.sql","select document_id,"+notify+" from public.staff_document_imports where "+ready+";\n")
    private_write(directory/"cleanup.sql","delete from public.staff_document_imports g where "+where+" and exists(select 1 from public.staff_document_versions v where v.document_id=g.document_id and v.mutation_id="+sql_text(mutation)+"::uuid and v.revision="+str(m["expectedRevision"]+1)+") returning document_id;\n")

def call(body,ctype):
    request=urllib.request.Request(ENDPOINT,data=body,headers={"Content-Type":ctype},method="POST")
    try:
        with urllib.request.urlopen(request,timeout=120) as r: result=json.load(r)
    except urllib.error.HTTPError as e:
        try: err=json.load(e).get("error","HTTP error")
        except Exception: err="HTTP error"
        raise RuntimeError(f"HTTP {e.code}: {err}") from None
    if result.get("success") is not True: raise RuntimeError("API returned failure")
    return result

def upload(a):
    state=json.loads((a.state_dir/"state.json").read_text(encoding="utf8")); m=state["metadata"]; token=state["apiImportToken"]; doc_id=m["document"]["id"]
    if m["mode"]=="chatgpt-staged-replace-v1": raise ValueError("grant.sql、stage-*.sql、run.sqlを認証済みDBコネクタで順番に実行してください")
    for f in m["files"]:
        p=Path(state["local"][f["id"]])
        if p.stat().st_size!=f["size"] or sha(p)!=f["sha256"]: raise ValueError("許可発行後にファイルが変わりました: "+f["name"])
    for f in m["files"]:
        p=Path(state["local"][f["id"]]); boundary="step-"+secrets.token_hex(24)
        chunks=[]
        for name,value in [("documentId",doc_id),("fileId",f["id"]),("apiImportToken",token)]:
            chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
        chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{f["name"]}"\r\nContent-Type: application/octet-stream\r\n\r\n'.encode("utf-8"))
        chunks.append(p.read_bytes());chunks.append(f"\r\n--{boundary}--\r\n".encode())
        r=call(b"".join(chunks),"multipart/form-data; boundary="+boundary)
        got=r["file"]
        if any(got[key]!=f[key] for key in ("id","name","size","sha256")): raise RuntimeError("API readback mismatch")
        print(j(dict(uploaded=f["name"],size=f["size"])),flush=True)
    result=call(j(dict(action="apiImportFinalize",documentId=doc_id,apiImportToken=token)).encode(),"application/json")
    if result["id"]!=doc_id or result["fileCount"]!=len(m["files"]) or result["revision"]!=m.get("expectedRevision",0)+1: raise RuntimeError("API final readback mismatch")
    print(j(result),flush=True)

def main():
    p=argparse.ArgumentParser(description=__doc__);sub=p.add_subparsers(dest="cmd",required=True)
    pr=sub.add_parser("prepare");pr.add_argument("--state-dir",type=Path,required=True);pr.add_argument("--title",required=True);pr.add_argument("--category",choices=CATEGORIES,required=True);pr.add_argument("--campus",choices=["共通","神領校","大手町校"],default="共通");pr.add_argument("--year",required=True);pr.add_argument("--grade",choices=GRADES,action="append",default=[]);pr.add_argument("--description",default="");pr.add_argument("--reading",default="");pr.add_argument("--pin",action="store_true");pr.add_argument("--archive",action="store_true");pr.add_argument("--replace-id");pr.add_argument("--expected-revision",type=int);pr.add_argument("--connector-stage",action="store_true");pr.add_argument("files",nargs="+");pr.set_defaults(func=prepare)
    up=sub.add_parser("upload");up.add_argument("--state-dir",type=Path,required=True);up.set_defaults(func=upload)
    args=p.parse_args()
    try: args.func(args)
    except Exception as e: print("Registration failed: "+str(e),file=sys.stderr);sys.exit(1)

if __name__=="__main__": main()

