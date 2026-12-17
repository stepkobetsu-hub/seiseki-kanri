-- Durable deletion markers prevent a deleted document ID from being reused.
create table public.staff_document_deletions (
 document_id uuid primary key,
 finished boolean not null default false,
 started_at timestamptz not null default now(),
 finished_at timestamptz
);
create table public.staff_document_upload_leases (
 lease_id uuid primary key,
 document_id uuid not null,
 expires_at timestamptz not null default now()+interval '10 minutes'
);
create index staff_document_upload_leases_document_idx on public.staff_document_upload_leases(document_id,expires_at);
alter table public.staff_document_deletions enable row level security;
alter table public.staff_document_upload_leases enable row level security;
revoke all on public.staff_document_deletions,public.staff_document_upload_leases from public,anon,authenticated;
grant all on public.staff_document_deletions,public.staff_document_upload_leases to service_role;

-- Reject concurrent new saves or file metadata inserts after deletion has started.
create or replace function public.staff_documents_guard_deletion()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
declare doc_id uuid;
begin
 if tg_table_name='staff_documents' then doc_id:=new.id; else doc_id:=new.document_id; end if;
 perform pg_advisory_xact_lock(hashtextextended(doc_id::text,0));
 if exists(select 1 from public.staff_document_deletions where document_id=doc_id) then raise exception 'DELETE_PENDING'; end if;
 return new;
end; $$;
revoke all on function public.staff_documents_guard_deletion() from public,anon,authenticated;
grant execute on function public.staff_documents_guard_deletion() to service_role;
create trigger staff_documents_guard_deletion_trg before insert or update on public.staff_documents
 for each row execute function public.staff_documents_guard_deletion();
create trigger staff_document_files_guard_deletion_trg before insert or update on public.staff_document_files
 for each row execute function public.staff_documents_guard_deletion();

create or replace function public.staff_documents_upload_begin(p_id uuid,p_lease uuid)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
 if exists(select 1 from public.staff_document_deletions where document_id=p_id) then raise exception 'DELETE_PENDING'; end if;
 delete from public.staff_document_upload_leases where document_id=p_id and expires_at<=now();
 insert into public.staff_document_upload_leases(lease_id,document_id) values(p_lease,p_id);
 return jsonb_build_object('success',true);
end; $$;
revoke all on function public.staff_documents_upload_begin(uuid,uuid) from public,anon,authenticated;
grant execute on function public.staff_documents_upload_begin(uuid,uuid) to service_role;

create or replace function public.staff_documents_delete_begin(p_id uuid,p_expected int)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare d public.staff_documents; marker public.staff_document_deletions; paths jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
 select * into marker from public.staff_document_deletions where document_id=p_id;
 if found and marker.finished then return jsonb_build_object('success',true,'finished',true,'paths','[]'::jsonb); end if;
 select * into d from public.staff_documents where id=p_id for update;
 if not found then raise exception 'DOCUMENT_NOT_FOUND'; end if;
 if d.revision<>p_expected then raise exception 'REVISION_CONFLICT'; end if;
 if not d.archived then raise exception 'ARCHIVE_REQUIRED'; end if;
 delete from public.staff_document_upload_leases where document_id=p_id and expires_at<=now();
 if exists(select 1 from public.staff_document_upload_leases where document_id=p_id) then raise exception 'UPLOAD_IN_PROGRESS'; end if;
 insert into public.staff_document_deletions(document_id) values(p_id) on conflict do nothing;
 -- Read only the private bucket's object metadata; physical deletion happens through Storage API.
 select coalesce(jsonb_agg(name order by name),'[]'::jsonb) into paths
 from storage.objects where bucket_id='step-staff-documents' and name like p_id::text||'/%';
 return jsonb_build_object('success',true,'finished',false,'paths',paths);
end; $$;
revoke all on function public.staff_documents_delete_begin(uuid,int) from public,anon,authenticated;
grant execute on function public.staff_documents_delete_begin(uuid,int) to service_role;

create or replace function public.staff_documents_delete_finish(p_id uuid)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare marker public.staff_document_deletions;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
 select * into marker from public.staff_document_deletions where document_id=p_id for update;
 if not found then raise exception 'DOCUMENT_NOT_FOUND'; end if;
 if marker.finished then return jsonb_build_object('success',true); end if;
 if exists(select 1 from storage.objects where bucket_id='step-staff-documents' and name like p_id::text||'/%') then raise exception 'DELETE_STORAGE_REMAINS'; end if;
 delete from public.staff_document_versions where document_id=p_id;
 delete from public.staff_documents where id=p_id;
 delete from public.staff_document_files where document_id=p_id;
 delete from public.staff_document_imports where document_id=p_id;
 delete from public.staff_document_upload_leases where document_id=p_id;
 update public.staff_document_deletions set finished=true,finished_at=now() where document_id=p_id;
 return jsonb_build_object('success',true);
end; $$;
revoke all on function public.staff_documents_delete_finish(uuid) from public,anon,authenticated;
grant execute on function public.staff_documents_delete_finish(uuid) to service_role;
