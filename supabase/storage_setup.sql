-- Private Storage setup. Run separately from the public-schema migration.

insert into storage.buckets (id, name, public)
values
  ('challans', 'challans', false),
  ('card-templates', 'card-templates', false),
  ('generated-files', 'generated-files', false)
on conflict (id) do update set public = false;

drop policy if exists challan_objects_select_own on storage.objects;
create policy challan_objects_select_own on storage.objects
  for select to authenticated
  using (bucket_id = 'challans' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists challan_objects_insert_own on storage.objects;
create policy challan_objects_insert_own on storage.objects
  for insert to authenticated
  with check (bucket_id = 'challans' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists challan_objects_update_own on storage.objects;
create policy challan_objects_update_own on storage.objects
  for update to authenticated
  using (bucket_id = 'challans' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'challans' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists challan_objects_delete_own on storage.objects;
create policy challan_objects_delete_own on storage.objects
  for delete to authenticated
  using (bucket_id = 'challans' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists card_template_objects_select_own on storage.objects;
create policy card_template_objects_select_own on storage.objects
  for select to authenticated
  using (bucket_id = 'card-templates' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists card_template_objects_insert_own on storage.objects;
create policy card_template_objects_insert_own on storage.objects
  for insert to authenticated
  with check (bucket_id = 'card-templates' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists card_template_objects_update_own on storage.objects;
create policy card_template_objects_update_own on storage.objects
  for update to authenticated
  using (bucket_id = 'card-templates' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'card-templates' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists card_template_objects_delete_own on storage.objects;
create policy card_template_objects_delete_own on storage.objects
  for delete to authenticated
  using (bucket_id = 'card-templates' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists generated_file_objects_select_own on storage.objects;
create policy generated_file_objects_select_own on storage.objects
  for select to authenticated
  using (bucket_id = 'generated-files' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists generated_file_objects_insert_own on storage.objects;
create policy generated_file_objects_insert_own on storage.objects
  for insert to authenticated
  with check (bucket_id = 'generated-files' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists generated_file_objects_update_own on storage.objects;
create policy generated_file_objects_update_own on storage.objects
  for update to authenticated
  using (bucket_id = 'generated-files' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'generated-files' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists generated_file_objects_delete_own on storage.objects;
create policy generated_file_objects_delete_own on storage.objects
  for delete to authenticated
  using (bucket_id = 'generated-files' and (storage.foldername(name))[1] = (select auth.uid())::text);
