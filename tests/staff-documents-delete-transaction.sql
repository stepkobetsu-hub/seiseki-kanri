-- Run only in an isolated database after applying staff_documents_delete.sql. Test rows are rolled back.
begin;
set local role service_role;

-- Test-only rows, never touch existing documents or object content.
do $test$
declare d uuid:=gen_random_uuid(); other uuid:=gen_random_uuid(); f1 uuid:=gen_random_uuid(); f2 uuid:=gen_random_uuid(); f3 uuid:=gen_random_uuid(); lease uuid:=gen_random_uuid(); doc jsonb; result jsonb;
begin
 insert into public.staff_document_files(id,document_id,name,size,sha256,path,uploaded_by) values
 (f1,d,'test.pdf',1,'test',d||'/'||f1||'.pdf','test-author'),(f2,d,'test.xlsx',1,'test',d||'/'||f2||'.xlsx','test-author'),(f3,other,'other.pdf',1,'test',other||'/'||f3||'.pdf','test-author');
 doc=jsonb_build_object('id',d,'title','test','category','その他','campus','共通','academic_year','通年','grades','[]'::jsonb,'description','','archived',false,'pinned',false,'current_file_id',f1,'file_ids',jsonb_build_array(f1,f2),'search_reading','');
 perform public.staff_documents_save(doc,0,'test-author',gen_random_uuid(),'test1');
 perform public.staff_documents_save(doc||jsonb_build_object('current_file_id',f2,'file_ids',jsonb_build_array(f2)),1,'test-author',gen_random_uuid(),'test2');
 begin perform public.staff_documents_delete_begin(d,1);raise exception 'TEST_STALE_DELETE'; exception when others then if sqlerrm not like '%REVISION_CONFLICT%' then raise; end if; end;
 begin perform public.staff_documents_delete_begin(d,2);raise exception 'TEST_UNARCHIVED_DELETE'; exception when others then if sqlerrm not like '%ARCHIVE_REQUIRED%' then raise; end if; end;
 perform public.staff_documents_save(doc||jsonb_build_object('current_file_id',f2,'file_ids',jsonb_build_array(f2),'archived',true),2,'test-author',gen_random_uuid(),'test-archive');
 perform public.staff_documents_upload_begin(d,lease);
 begin perform public.staff_documents_delete_begin(d,3);raise exception 'TEST_ACTIVE_UPLOAD'; exception when others then if sqlerrm not like '%UPLOAD_IN_PROGRESS%' then raise; end if; end;
 delete from public.staff_document_upload_leases where lease_id=lease;
 result=public.staff_documents_delete_begin(d,3);
 if (result->>'finished')::boolean then raise exception 'TEST_PREMATURE_FINISH'; end if;
 begin perform public.staff_documents_upload_begin(d,gen_random_uuid());raise exception 'TEST_LATE_UPLOAD'; exception when others then if sqlerrm not like '%DELETE_PENDING%' then raise; end if; end;
 begin perform public.staff_documents_save(doc,3,'test-author',gen_random_uuid(),'test3');raise exception 'TEST_LATE_SAVE'; exception when others then if sqlerrm not like '%DELETE_PENDING%' then raise; end if; end;
 perform public.staff_documents_delete_finish(d);
 if exists(select 1 from public.staff_documents where id=d) or exists(select 1 from public.staff_document_files where document_id=d) or exists(select 1 from public.staff_document_versions where document_id=d) then raise exception 'TEST_DELETE_FAILED'; end if;
 if not exists(select 1 from public.staff_document_files where id=f3) then raise exception 'TEST_FOREIGN_DELETED'; end if;
 result=public.staff_documents_delete_begin(d,3);
 if not (result->>'finished')::boolean then raise exception 'TEST_IDEMPOTENCY'; end if;
 perform public.staff_documents_delete_finish(d);
end $test$;

rollback;
