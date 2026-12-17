-- Expand the category allowlist without altering existing document rows.
alter table public.staff_documents add constraint staff_documents_category_v2_check check (category in ('季節講習','模試','学習資料','進路資料','教室案内','申込書・届出','講師','その他'));
alter table public.staff_documents drop constraint staff_documents_category_check;
alter table public.staff_documents rename constraint staff_documents_category_v2_check to staff_documents_category_check;
