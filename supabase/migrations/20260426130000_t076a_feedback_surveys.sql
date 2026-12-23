begin;

create extension if not exists pgcrypto;

create table if not exists public.feedback_survey_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  email_outbox_id uuid references public.email_outbox(id) on delete set null,
  token_hash text not null unique,
  survey_stage text not null,
  source text not null default 'email_lifecycle',
  expires_at timestamptz,
  last_used_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint feedback_survey_tokens_stage_check check (survey_stage in ('first_setup', 'week_11', 'week_17', 'week_21'))
);

create index if not exists feedback_survey_tokens_user_stage_idx
  on public.feedback_survey_tokens (user_id, survey_stage, created_at desc);

create table if not exists public.feedback_survey_responses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  survey_token_id uuid references public.feedback_survey_tokens(id) on delete set null,
  email_outbox_id uuid references public.email_outbox(id) on delete set null,
  survey_stage text not null,
  source text not null default 'email_lifecycle',
  tally_form_id text,
  tally_response_id text,
  tally_submission_id text,
  response_payload jsonb not null default '{}'::jsonb,
  answers jsonb not null default '[]'::jsonb,
  follow_up_opt_in boolean,
  review_status text not null default 'new',
  owner_notes text,
  tags text[] not null default '{}'::text[],
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint feedback_survey_responses_stage_check check (survey_stage in ('first_setup', 'week_11', 'week_17', 'week_21')),
  constraint feedback_survey_responses_review_status_check check (review_status in ('new', 'reviewed', 'archived'))
);

create unique index if not exists feedback_survey_responses_submission_uidx
  on public.feedback_survey_responses (tally_submission_id)
  where tally_submission_id is not null;

create index if not exists feedback_survey_responses_user_stage_idx
  on public.feedback_survey_responses (user_id, survey_stage, submitted_at desc nulls last, created_at desc);

drop trigger if exists feedback_survey_tokens_set_updated_at on public.feedback_survey_tokens;
create trigger feedback_survey_tokens_set_updated_at
before update on public.feedback_survey_tokens
for each row
execute function public.set_updated_at();

drop trigger if exists feedback_survey_responses_set_updated_at on public.feedback_survey_responses;
create trigger feedback_survey_responses_set_updated_at
before update on public.feedback_survey_responses
for each row
execute function public.set_updated_at();

alter table public.feedback_survey_tokens enable row level security;
alter table public.feedback_survey_responses enable row level security;

revoke all on public.feedback_survey_tokens from anon, authenticated;
revoke all on public.feedback_survey_responses from anon, authenticated;
grant all on public.feedback_survey_tokens to service_role;
grant all on public.feedback_survey_responses to service_role;

create or replace function public.scrub_user_for_pending_deletion(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if p_user_id is null then
    return;
  end if;

  perform public.suppress_email_lifecycle_for_user(
    p_user_id,
    'account_deletion_requested',
    jsonb_build_object('source', 'scrub_user_for_pending_deletion')
  );

  delete from public.feedback_survey_responses
  where user_id = p_user_id;

  delete from public.feedback_survey_tokens
  where user_id = p_user_id;

  update public.profiles
  set
    display_name = 'Former AddOne user',
    first_name = null,
    last_name = null,
    username = null,
    avatar_url = null,
    updated_at = now()
  where user_id = p_user_id;

  delete from public.device_memberships
  where user_id = p_user_id
     or device_id in (
       select dm.device_id
       from public.device_memberships dm
       where dm.user_id = p_user_id
         and dm.role = 'owner'
     );

  update auth.users
  set banned_until = now() + interval '7 days'
  where id = p_user_id;

  delete from auth.refresh_tokens where user_id = p_user_id::text;
  delete from auth.sessions where user_id = p_user_id;
end;
$$;

comment on function public.scrub_user_for_pending_deletion is
  'Called by account deletion flows. Also suppresses AddOne non-service email, removes survey feedback, blanks profile, removes memberships, and kills sessions.';

revoke all on function public.scrub_user_for_pending_deletion(uuid) from public;
revoke execute on function public.scrub_user_for_pending_deletion(uuid) from anon, authenticated;
grant execute on function public.scrub_user_for_pending_deletion(uuid) to service_role;

commit;
