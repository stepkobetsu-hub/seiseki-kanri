begin;
do $$
declare doc_id uuid:=gen_random_uuid(); f1 uuid:=gen_random_uuid(); f2 uuid:=gen_random_uuid(); m1 uuid:=gen_random_uuid(); m2 uuid:=gen_random_uuid(); d jsonb; r jsonb;
begin
 insert into staff_document_files(id,document_id,name,size,sha256,path,uploaded_by) values
 (f1,doc_id,'original.pdf',100,repeat('0',64),doc_id||'/'||f1||'.pdf','test'),(f2,doc_id,'replacement.pdf',100,repeat('1',64),doc_id||'/'||f2||'.pdf','test');
 d:=jsonb_build_object('id',doc_id,'title','transaction test','category','その他','campus','共通','academic_year','通年','grades','[]'::jsonb,'description','','archived',false,'pinned',false,'current_file_id',f1);
 r:=staff_documents_save(d,0,'test',m1,'hash1');
 if (r->>'revision')::int<>1 then raise exception 'initial save failed'; end if;
 r:=staff_documents_save(d,0,'test',m1,'hash1');
 if r->>'replayed'<>'true' or (select count(*) from staff_document_versions where document_id=doc_id)<>1 then raise exception 'replay failed'; end if;
 d:=jsonb_set(d,'{current_file_id}',to_jsonb(f2));r:=staff_documents_save(d,1,'test',m2,'hash2');
 if (r->>'revision')::int<>2 or (select count(*) from staff_document_versions where document_id=doc_id)<>2 or not exists(select 1 from staff_document_versions where document_id=doc_id and file_id=f1) then raise exception 'replacement history failed'; end if;
 begin
  perform staff_documents_save(d,1,'test',gen_random_uuid(),'hash3');raise exception 'stale edit accepted';
 exception when others then if sqlerrm<>'REVISION_CONFLICT' then raise; end if; end;
 begin
  perform staff_documents_save(d,2,'test',m2,'changed');raise exception 'mutation collision accepted';
 exception when others then if sqlerrm<>'MUTATION_CONFLICT' then raise; end if; end;
 d:=jsonb_set(d,'{archived}','true');r:=staff_documents_save(d,2,'test',gen_random_uuid(),'hash4');
 if not (select archived from staff_documents where id=doc_id) then raise exception 'archive failed'; end if;
 d:=jsonb_set(d,'{archived}','false');r:=staff_documents_save(d,3,'test',gen_random_uuid(),'hash5');
 if (select archived from staff_documents where id=doc_id) then raise exception 'restore failed'; end if;
 d:=jsonb_set(d,'{id}',to_jsonb(gen_random_uuid()));
 begin
  perform staff_documents_save(d,0,'test',gen_random_uuid(),'hash6');raise exception 'cross document file accepted';
 exception when others then if sqlerrm<>'FILE_REQUIRED' then raise; end if; end;
end; $$;
rollback;
select 'initial save, replay, replacement history, stale edit, mutation conflict, archive, restore, file isolation: passed; all test records rolled back' as checks;
