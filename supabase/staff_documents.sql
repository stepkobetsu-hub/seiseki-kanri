create table public.staff_document_files (
 id uuid primary key, document_id uuid not null, name text not null,
 size bigint not null check(size between 1 and 20971520), sha256 text not null,
 path text not null unique, uploaded_by text not null, created_at timestamptz not null default now()
);
create index staff_document_files_document_idx on public.staff_document_files(document_id);
create table public.staff_documents (
 id uuid primary key, title text not null check(length(title) between 1 and 150),
 category text not null check(category in ('季節講習','模試','進路資料','教室案内','申込書・届出','その他')),
 campus text not null check(campus in ('共通','神領校','大手町校')),
 academic_year text not null check(academic_year='通年' or academic_year ~ '^20[0-9]{2}年度$'),
 grades text[] not null default '{}', description text not null default '',
 archived boolean not null default false, pinned boolean not null default false,
 current_file_id uuid not null references public.staff_document_files(id),
 revision int not null default 1, updated_by text not null,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index staff_documents_browse_idx on public.staff_documents(archived,pinned desc,updated_at desc,id);
create table public.staff_document_versions (
 document_id uuid not null references public.staff_documents(id), revision int not null,
 metadata jsonb not null, file_id uuid not null references public.staff_document_files(id),
 mutation_id uuid not null unique, request_hash text not null,
 created_by text not null, created_at timestamptz not null default now(),
 primary key(document_id,revision)
);
-- Temporary, content-bound authorizations used only to import the attached originals.
create table public.staff_document_imports (
 document_id uuid primary key, token_hash text not null, file_hash text not null,
 metadata jsonb not null, expires_at timestamptz not null
);
alter table public.staff_document_files enable row level security;
alter table public.staff_documents enable row level security;
alter table public.staff_document_versions enable row level security;
alter table public.staff_document_imports enable row level security;
revoke all on public.staff_document_files,public.staff_documents,public.staff_document_versions,public.staff_document_imports from public,anon,authenticated;
grant all on public.staff_document_files,public.staff_documents,public.staff_document_versions,public.staff_document_imports to service_role;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 values('step-staff-documents','step-staff-documents',false,20971520,array['application/pdf','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/msword','application/vnd.openxmlformats-officedocument.presentationml.presentation','application/vnd.ms-powerpoint','text/csv']);
create policy staff_documents_private_only on storage.objects as restrictive for all to anon,authenticated
 using(bucket_id <> 'step-staff-documents') with check(bucket_id <> 'step-staff-documents');

create or replace function public.staff_documents_save(p_doc jsonb,p_expected int,p_actor text,p_mutation uuid,p_hash text)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare d public.staff_documents; prior public.staff_document_versions; f public.staff_document_files; next_revision int;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_doc->>'id',0));
 select * into prior from public.staff_document_versions where mutation_id=p_mutation;
 if found then
  if prior.document_id<>(p_doc->>'id')::uuid or prior.created_by<>p_actor or prior.request_hash<>p_hash then raise exception 'MUTATION_CONFLICT'; end if;
  return jsonb_build_object('success',true,'id',prior.document_id,'revision',prior.revision,'replayed',true);
 end if;
 select * into d from public.staff_documents where id=(p_doc->>'id')::uuid for update;
 if (found and d.revision<>p_expected) or (not found and p_expected<>0) then raise exception 'REVISION_CONFLICT'; end if;
 select * into f from public.staff_document_files where id=(p_doc->>'current_file_id')::uuid and document_id=(p_doc->>'id')::uuid;
 if not found then raise exception 'FILE_REQUIRED'; end if;
 if f.uploaded_by<>p_actor and not exists(select 1 from public.staff_document_versions where document_id=f.document_id and file_id=f.id) then raise exception 'FILE_FORBIDDEN'; end if;
 next_revision=coalesce(d.revision,0)+1;
 insert into public.staff_documents(id,title,category,campus,academic_year,grades,description,archived,pinned,current_file_id,revision,updated_by)
 values((p_doc->>'id')::uuid,p_doc->>'title',p_doc->>'category',p_doc->>'campus',p_doc->>'academic_year',array(select jsonb_array_elements_text(p_doc->'grades')),p_doc->>'description',(p_doc->>'archived')::boolean,(p_doc->>'pinned')::boolean,f.id,next_revision,p_actor)
 on conflict(id) do update set title=excluded.title,category=excluded.category,campus=excluded.campus,academic_year=excluded.academic_year,grades=excluded.grades,description=excluded.description,archived=excluded.archived,pinned=excluded.pinned,current_file_id=excluded.current_file_id,revision=excluded.revision,updated_by=p_actor,updated_at=now()
 returning * into d;
 insert into public.staff_document_versions(document_id,revision,metadata,file_id,mutation_id,request_hash,created_by)
 values(d.id,d.revision,to_jsonb(d),f.id,p_mutation,p_hash,p_actor);
 return jsonb_build_object('success',true,'id',d.id,'revision',d.revision);
end; $$;
revoke all on function public.staff_documents_save(jsonb,int,text,uuid,text) from public,anon,authenticated;
grant execute on function public.staff_documents_save(jsonb,int,text,uuid,text) to service_role;
