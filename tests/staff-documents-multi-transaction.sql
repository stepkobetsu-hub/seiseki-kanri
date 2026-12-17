-- Run only after applying staff_documents_multi.sql. Test rows are rolled back.
begin;

do $test$
declare d uuid:=gen_random_uuid(); other uuid:=gen_random_uuid(); f1 uuid:=gen_random_uuid(); f2 uuid:=gen_random_uuid(); f3 uuid:=gen_random_uuid(); bad uuid:=gen_random_uuid(); doc jsonb; m uuid:=gen_random_uuid(); result jsonb;
begin
 insert into public.staff_document_files(id,document_id,name,size,sha256,path,uploaded_by) values
 (f1,d,'test.pdf',1,'test', d||'/'||f1||'.pdf','test-author'),(f2,d,'test.xlsx',1,'test',d||'/'||f2||'.xlsx','test-author'),(f3,d,'test.docx',1,'test',d||'/'||f3||'.docx','test-other'),(bad,other,'bad.pdf',1,'test',other||'/'||bad||'.pdf','test-author');
 doc=jsonb_build_object('id',d,'title','test','category','その他','campus','共通','academic_year','通年','grades','[]'::jsonb,'description','','archived',false,'pinned',false,'current_file_id',f1,'file_ids',jsonb_build_array(f1,f2),'search_reading','てすと');
 result=public.staff_documents_save(doc,0,'test-author',m,'test1');
 if (result->>'revision')::int<>1 or (select file_ids from public.staff_documents where id=d)<>array[f1,f2] then raise exception 'TEST_SAVE_FAILED'; end if;
 result=public.staff_documents_save(doc,0,'test-author',m,'test1');
 if not (result->>'replayed')::boolean then raise exception 'TEST_REPLAY_FAILED'; end if;
 begin
  perform public.staff_documents_save(doc||jsonb_build_object('file_ids',jsonb_build_array(f1,bad)),1,'test-author',gen_random_uuid(),'testbad');
  raise exception 'TEST_FOREIGN_FILE_ACCEPTED';
 exception when others then if sqlerrm not like '%FILE_REQUIRED%' then raise; end if; end;
 begin
  perform public.staff_documents_save(doc||jsonb_build_object('file_ids',jsonb_build_array(f1,f3)),1,'test-author',gen_random_uuid(),'testbad2');
  raise exception 'TEST_FOREIGN_UPLOAD_ACCEPTED';
 exception when others then if sqlerrm not like '%FILE_FORBIDDEN%' then raise; end if; end;
 result=public.staff_documents_save((doc-'file_ids'-'search_reading')||jsonb_build_object('title','old client edit'),1,'test-other',gen_random_uuid(),'test2');
 if (select file_ids from public.staff_documents where id=d)<>array[f1,f2] then raise exception 'TEST_LEGACY_LOSS'; end if;
 result=public.staff_documents_save(doc||jsonb_build_object('current_file_id',f2,'file_ids',jsonb_build_array(f2)),2,'test-other',gen_random_uuid(),'test3');
 if (select file_ids from public.staff_documents where id=d)<>array[f2] then raise exception 'TEST_REMOVE_FAILED'; end if;
 if (select file_ids from public.staff_document_versions where document_id=d and revision=1)<>array[f1,f2] then raise exception 'TEST_HISTORY_LOSS'; end if;
end $test$;

rollback;
