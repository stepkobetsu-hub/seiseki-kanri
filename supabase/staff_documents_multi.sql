-- Preserve existing files and each historical revision while allowing up to 20 attachments.
alter table public.staff_documents add column file_ids uuid[];
alter table public.staff_documents add column search_reading text not null default '' check (length(search_reading)<=500);
alter table public.staff_document_versions add column file_ids uuid[];
update public.staff_documents set file_ids=array[current_file_id] where file_ids is null;
update public.staff_document_versions set file_ids=array[file_id] where file_ids is null;
alter table public.staff_documents alter column file_ids set not null;
alter table public.staff_document_versions alter column file_ids set not null;
alter table public.staff_documents add constraint staff_documents_file_ids_check check(cardinality(file_ids) between 1 and 20 and file_ids[1]=current_file_id and array_position(file_ids,null) is null);
alter table public.staff_document_versions add constraint staff_document_versions_file_ids_check check(cardinality(file_ids) between 1 and 20 and file_ids[1]=file_id and array_position(file_ids,null) is null);
create or replace function public.staff_documents_save(p_doc jsonb,p_expected int,p_actor text,p_mutation uuid,p_hash text)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare d public.staff_documents; prior public.staff_document_versions; f public.staff_document_files; next_revision int; ids uuid[]; candidate uuid; reading text;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_doc->>'id',0));
 select * into prior from public.staff_document_versions where mutation_id=p_mutation;
 if found then
  if prior.document_id<>(p_doc->>'id')::uuid or prior.created_by<>p_actor or prior.request_hash<>p_hash then raise exception 'MUTATION_CONFLICT'; end if;
  return jsonb_build_object('success',true,'id',prior.document_id,'revision',prior.revision,'replayed',true);
 end if;
 select * into d from public.staff_documents where id=(p_doc->>'id')::uuid for update;
 if (found and d.revision<>p_expected) or (not found and p_expected<>0) then raise exception 'REVISION_CONFLICT'; end if;
 if p_doc ? 'file_ids' then
  if jsonb_typeof(p_doc->'file_ids') <> 'array' then raise exception 'FILE_REQUIRED'; end if;
  select array_agg(value::uuid order by ord) into ids from jsonb_array_elements_text(p_doc->'file_ids') with ordinality as x(value,ord);
 else
  -- Cached single-file clients retain all other attachments when editing.
  ids:=array[(p_doc->>'current_file_id')::uuid] || coalesce(array_remove(d.file_ids[2:cardinality(d.file_ids)],(p_doc->>'current_file_id')::uuid),'{}'::uuid[]);
 end if;
 if ids is null or cardinality(ids) not between 1 and 20 or ids[1] is distinct from (p_doc->>'current_file_id')::uuid or array_position(ids,null) is not null or (select count(distinct x) from unnest(ids) x)<>cardinality(ids) then raise exception 'FILE_REQUIRED'; end if;
 foreach candidate in array ids loop
  select * into f from public.staff_document_files where id=candidate and document_id=(p_doc->>'id')::uuid;
  if not found then raise exception 'FILE_REQUIRED'; end if;
  if f.uploaded_by<>p_actor and not exists(select 1 from public.staff_document_versions where document_id=f.document_id and file_ids @> array[f.id]) then raise exception 'FILE_FORBIDDEN'; end if;
 end loop;
 reading:=coalesce(p_doc->>'search_reading',d.search_reading,'');
 if length(reading)>500 then raise exception 'INVALID_READING'; end if;
 next_revision=coalesce(d.revision,0)+1;
 insert into public.staff_documents(id,title,category,campus,academic_year,grades,description,archived,pinned,current_file_id,file_ids,search_reading,revision,updated_by)
 values((p_doc->>'id')::uuid,p_doc->>'title',p_doc->>'category',p_doc->>'campus',p_doc->>'academic_year',array(select jsonb_array_elements_text(p_doc->'grades')),p_doc->>'description',(p_doc->>'archived')::boolean,(p_doc->>'pinned')::boolean,ids[1],ids,reading,next_revision,p_actor)
 on conflict(id) do update set title=excluded.title,category=excluded.category,campus=excluded.campus,academic_year=excluded.academic_year,grades=excluded.grades,description=excluded.description,archived=excluded.archived,pinned=excluded.pinned,current_file_id=excluded.current_file_id,file_ids=excluded.file_ids,search_reading=excluded.search_reading,revision=excluded.revision,updated_by=p_actor,updated_at=now()
 returning * into d;
 insert into public.staff_document_versions(document_id,revision,metadata,file_id,file_ids,mutation_id,request_hash,created_by)
 values(d.id,d.revision,to_jsonb(d),ids[1],ids,p_mutation,p_hash,p_actor);
 return jsonb_build_object('success',true,'id',d.id,'revision',d.revision);
end; $$;
revoke all on function public.staff_documents_save(jsonb,int,text,uuid,text) from public,anon,authenticated;
grant execute on function public.staff_documents_save(jsonb,int,text,uuid,text) to service_role;
