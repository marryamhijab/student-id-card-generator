-- Phase 1: self-service ID card generator database foundation.
-- Requires the Supabase-managed auth and storage schemas.

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.student_datasets (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  original_filename text not null,
  file_type text not null,
  columns_metadata jsonb not null default '[]'::jsonb
    check (jsonb_typeof(columns_metadata) = 'array'),
  total_student_count integer not null default 0 check (total_student_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_user_id)
);

create table if not exists public.students (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  dataset_id uuid not null,
  original_row_number integer not null check (original_row_number > 0),
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (dataset_id, original_row_number),
  unique (id, owner_user_id),
  foreign key (dataset_id, owner_user_id)
    references public.student_datasets (id, owner_user_id) on delete cascade
);

create table if not exists public.challans (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  student_id uuid not null,
  storage_path text not null,
  original_filename text not null,
  verification_status text not null default 'pending'
    check (verification_status in ('pending', 'accepted', 'rejected')),
  review_notes text,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_user_id),
  foreign key (student_id, owner_user_id)
    references public.students (id, owner_user_id) on delete cascade
);

create table if not exists public.card_templates (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  front_background_path text,
  back_background_path text,
  card_width numeric(10, 2) not null check (card_width > 0),
  card_height numeric(10, 2) not null check (card_height > 0),
  dimension_unit text not null default 'mm'
    check (dimension_unit in ('mm', 'cm', 'in', 'px')),
  settings jsonb not null default '{}'::jsonb
    check (jsonb_typeof(settings) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_user_id)
);

create table if not exists public.card_designs (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  template_id uuid not null,
  name text not null,
  field_mappings jsonb not null default '{}'::jsonb
    check (jsonb_typeof(field_mappings) = 'object'),
  front_config jsonb not null default '{}'::jsonb
    check (jsonb_typeof(front_config) = 'object'),
  back_config jsonb not null default '{}'::jsonb
    check (jsonb_typeof(back_config) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_user_id),
  foreign key (template_id, owner_user_id)
    references public.card_templates (id, owner_user_id) on delete cascade
);

create table if not exists public.generated_batches (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  design_id uuid not null,
  dataset_id uuid not null,
  generation_status text not null default 'queued'
    check (generation_status in ('queued', 'processing', 'completed', 'failed')),
  student_count integer not null default 0 check (student_count >= 0),
  output_pdf_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_user_id),
  foreign key (design_id, owner_user_id)
    references public.card_designs (id, owner_user_id) on delete cascade,
  foreign key (dataset_id, owner_user_id)
    references public.student_datasets (id, owner_user_id) on delete cascade
);

create table if not exists public.generated_cards (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  batch_id uuid not null,
  student_id uuid not null,
  storage_path text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (batch_id, student_id),
  foreign key (batch_id, owner_user_id)
    references public.generated_batches (id, owner_user_id) on delete cascade,
  foreign key (student_id, owner_user_id)
    references public.students (id, owner_user_id) on delete cascade
);

create index if not exists student_datasets_owner_idx on public.student_datasets (owner_user_id);
create index if not exists students_owner_dataset_idx on public.students (owner_user_id, dataset_id);
create index if not exists challans_owner_student_idx on public.challans (owner_user_id, student_id);
create index if not exists card_templates_owner_idx on public.card_templates (owner_user_id);
create index if not exists card_designs_owner_template_idx on public.card_designs (owner_user_id, template_id);
create index if not exists generated_batches_owner_design_idx on public.generated_batches (owner_user_id, design_id);
create index if not exists generated_batches_owner_dataset_idx on public.generated_batches (owner_user_id, dataset_id);
create index if not exists generated_cards_owner_batch_idx on public.generated_cards (owner_user_id, batch_id);
create index if not exists generated_cards_owner_student_idx on public.generated_cards (owner_user_id, student_id);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();
drop trigger if exists student_datasets_set_updated_at on public.student_datasets;
create trigger student_datasets_set_updated_at
  before update on public.student_datasets
  for each row execute function public.set_updated_at();
drop trigger if exists students_set_updated_at on public.students;
create trigger students_set_updated_at
  before update on public.students
  for each row execute function public.set_updated_at();
drop trigger if exists challans_set_updated_at on public.challans;
create trigger challans_set_updated_at
  before update on public.challans
  for each row execute function public.set_updated_at();
drop trigger if exists card_templates_set_updated_at on public.card_templates;
create trigger card_templates_set_updated_at
  before update on public.card_templates
  for each row execute function public.set_updated_at();
drop trigger if exists card_designs_set_updated_at on public.card_designs;
create trigger card_designs_set_updated_at
  before update on public.card_designs
  for each row execute function public.set_updated_at();
drop trigger if exists generated_batches_set_updated_at on public.generated_batches;
create trigger generated_batches_set_updated_at
  before update on public.generated_batches
  for each row execute function public.set_updated_at();
drop trigger if exists generated_cards_set_updated_at on public.generated_cards;
create trigger generated_cards_set_updated_at
  before update on public.generated_cards
  for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name')
  );
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

alter table public.profiles enable row level security;
alter table public.student_datasets enable row level security;
alter table public.students enable row level security;
alter table public.challans enable row level security;
alter table public.card_templates enable row level security;
alter table public.card_designs enable row level security;
alter table public.generated_batches enable row level security;
alter table public.generated_cards enable row level security;

revoke all on public.profiles, public.student_datasets, public.students, public.challans,
  public.card_templates, public.card_designs, public.generated_batches, public.generated_cards
  from PUBLIC, anon;
grant select, insert, update, delete on public.profiles, public.student_datasets, public.students,
  public.challans, public.card_templates, public.card_designs, public.generated_batches,
  public.generated_cards to authenticated;

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated using ((select auth.uid()) = id);
drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own on public.profiles
  for insert to authenticated with check ((select auth.uid()) = id);
drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);
drop policy if exists profiles_delete_own on public.profiles;
create policy profiles_delete_own on public.profiles
  for delete to authenticated using ((select auth.uid()) = id);

drop policy if exists student_datasets_select_own on public.student_datasets;
create policy student_datasets_select_own on public.student_datasets
  for select to authenticated using ((select auth.uid()) = owner_user_id);
drop policy if exists student_datasets_insert_own on public.student_datasets;
create policy student_datasets_insert_own on public.student_datasets
  for insert to authenticated with check ((select auth.uid()) = owner_user_id);
drop policy if exists student_datasets_update_own on public.student_datasets;
create policy student_datasets_update_own on public.student_datasets
  for update to authenticated using ((select auth.uid()) = owner_user_id)
  with check ((select auth.uid()) = owner_user_id);
drop policy if exists student_datasets_delete_own on public.student_datasets;
create policy student_datasets_delete_own on public.student_datasets
  for delete to authenticated using ((select auth.uid()) = owner_user_id);

drop policy if exists students_select_own on public.students;
create policy students_select_own on public.students
  for select to authenticated using ((select auth.uid()) = owner_user_id);
drop policy if exists students_insert_own on public.students;
create policy students_insert_own on public.students
  for insert to authenticated with check ((select auth.uid()) = owner_user_id);
drop policy if exists students_update_own on public.students;
create policy students_update_own on public.students
  for update to authenticated using ((select auth.uid()) = owner_user_id)
  with check ((select auth.uid()) = owner_user_id);
drop policy if exists students_delete_own on public.students;
create policy students_delete_own on public.students
  for delete to authenticated using ((select auth.uid()) = owner_user_id);

drop policy if exists challans_select_own on public.challans;
create policy challans_select_own on public.challans
  for select to authenticated using ((select auth.uid()) = owner_user_id);
drop policy if exists challans_insert_own on public.challans;
create policy challans_insert_own on public.challans
  for insert to authenticated with check ((select auth.uid()) = owner_user_id);
drop policy if exists challans_update_own on public.challans;
create policy challans_update_own on public.challans
  for update to authenticated using ((select auth.uid()) = owner_user_id)
  with check ((select auth.uid()) = owner_user_id);
drop policy if exists challans_delete_own on public.challans;
create policy challans_delete_own on public.challans
  for delete to authenticated using ((select auth.uid()) = owner_user_id);

drop policy if exists card_templates_select_own on public.card_templates;
create policy card_templates_select_own on public.card_templates
  for select to authenticated using ((select auth.uid()) = owner_user_id);
drop policy if exists card_templates_insert_own on public.card_templates;
create policy card_templates_insert_own on public.card_templates
  for insert to authenticated with check ((select auth.uid()) = owner_user_id);
drop policy if exists card_templates_update_own on public.card_templates;
create policy card_templates_update_own on public.card_templates
  for update to authenticated using ((select auth.uid()) = owner_user_id)
  with check ((select auth.uid()) = owner_user_id);
drop policy if exists card_templates_delete_own on public.card_templates;
create policy card_templates_delete_own on public.card_templates
  for delete to authenticated using ((select auth.uid()) = owner_user_id);

drop policy if exists card_designs_select_own on public.card_designs;
create policy card_designs_select_own on public.card_designs
  for select to authenticated using ((select auth.uid()) = owner_user_id);
drop policy if exists card_designs_insert_own on public.card_designs;
create policy card_designs_insert_own on public.card_designs
  for insert to authenticated with check ((select auth.uid()) = owner_user_id);
drop policy if exists card_designs_update_own on public.card_designs;
create policy card_designs_update_own on public.card_designs
  for update to authenticated using ((select auth.uid()) = owner_user_id)
  with check ((select auth.uid()) = owner_user_id);
drop policy if exists card_designs_delete_own on public.card_designs;
create policy card_designs_delete_own on public.card_designs
  for delete to authenticated using ((select auth.uid()) = owner_user_id);

drop policy if exists generated_batches_select_own on public.generated_batches;
create policy generated_batches_select_own on public.generated_batches
  for select to authenticated using ((select auth.uid()) = owner_user_id);
drop policy if exists generated_batches_insert_own on public.generated_batches;
create policy generated_batches_insert_own on public.generated_batches
  for insert to authenticated with check ((select auth.uid()) = owner_user_id);
drop policy if exists generated_batches_update_own on public.generated_batches;
create policy generated_batches_update_own on public.generated_batches
  for update to authenticated using ((select auth.uid()) = owner_user_id)
  with check ((select auth.uid()) = owner_user_id);
drop policy if exists generated_batches_delete_own on public.generated_batches;
create policy generated_batches_delete_own on public.generated_batches
  for delete to authenticated using ((select auth.uid()) = owner_user_id);

drop policy if exists generated_cards_select_own on public.generated_cards;
create policy generated_cards_select_own on public.generated_cards
  for select to authenticated using ((select auth.uid()) = owner_user_id);
drop policy if exists generated_cards_insert_own on public.generated_cards;
create policy generated_cards_insert_own on public.generated_cards
  for insert to authenticated with check ((select auth.uid()) = owner_user_id);
drop policy if exists generated_cards_update_own on public.generated_cards;
create policy generated_cards_update_own on public.generated_cards
  for update to authenticated using ((select auth.uid()) = owner_user_id)
  with check ((select auth.uid()) = owner_user_id);
drop policy if exists generated_cards_delete_own on public.generated_cards;
create policy generated_cards_delete_own on public.generated_cards
  for delete to authenticated using ((select auth.uid()) = owner_user_id);

