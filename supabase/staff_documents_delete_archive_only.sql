-- Require an archived document before starting or resuming permanent deletion.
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

