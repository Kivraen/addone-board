begin;

create table if not exists public.profile_legal_acceptances (
  user_id uuid primary key references auth.users (id) on delete cascade,
  terms_version text not null check (nullif(btrim(terms_version), '') is not null),
  privacy_version text not null check (nullif(btrim(privacy_version), '') is not null),
  terms_accepted_at timestamptz not null default now(),
  privacy_accepted_at timestamptz not null default now(),
  source text not null default 'sign_in',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists profile_legal_acceptances_set_updated_at on public.profile_legal_acceptances;
create trigger profile_legal_acceptances_set_updated_at
before update on public.profile_legal_acceptances
for each row
execute function public.set_updated_at();

alter table public.profile_legal_acceptances enable row level security;

drop policy if exists "profile_legal_acceptances_select_own" on public.profile_legal_acceptances;
create policy "profile_legal_acceptances_select_own"
on public.profile_legal_acceptances
for select
to authenticated
using (user_id = auth.uid());

drop policy if exists "profile_legal_acceptances_insert_own" on public.profile_legal_acceptances;
create policy "profile_legal_acceptances_insert_own"
on public.profile_legal_acceptances
for insert
to authenticated
with check (user_id = auth.uid());

drop policy if exists "profile_legal_acceptances_update_own" on public.profile_legal_acceptances;
create policy "profile_legal_acceptances_update_own"
on public.profile_legal_acceptances
for update
to authenticated
using (user_id = auth.uid())
with check (user_id = auth.uid());

commit;
