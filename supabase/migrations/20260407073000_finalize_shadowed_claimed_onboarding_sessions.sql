begin;

update public.device_onboarding_sessions stale
set finalized_at = coalesce(
  stale.finalized_at,
  newer.finalized_at,
  newer.updated_at,
  newer.claimed_at,
  now()
)
from (
  select distinct on (sessions.user_id, sessions.device_id)
    sessions.id,
    sessions.user_id,
    sessions.device_id,
    sessions.claimed_at,
    sessions.created_at,
    sessions.updated_at,
    sessions.finalized_at
  from public.device_onboarding_sessions sessions
  where sessions.status = 'claimed'
    and sessions.device_id is not null
    and sessions.finalized_at is not null
  order by
    sessions.user_id,
    sessions.device_id,
    coalesce(sessions.claimed_at, sessions.created_at) desc,
    sessions.created_at desc,
    sessions.updated_at desc
) newer
where stale.status = 'claimed'
  and stale.finalized_at is null
  and stale.user_id = newer.user_id
  and stale.device_id = newer.device_id
  and stale.id <> newer.id
  and coalesce(stale.claimed_at, stale.created_at) <= coalesce(newer.claimed_at, newer.created_at);

create or replace function public.complete_device_onboarding_session(
  p_session_id uuid
)
returns public.device_onboarding_sessions
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  current_session public.device_onboarding_sessions;
begin
  if current_user_id is null then
    raise exception 'Authentication required.';
  end if;

  select *
  into current_session
  from public.device_onboarding_sessions sessions
  where sessions.id = p_session_id
    and sessions.user_id = current_user_id
  for update;

  if not found then
    raise exception 'Onboarding session not found.';
  end if;

  if current_session.status <> 'claimed' then
    raise exception 'Only claimed onboarding sessions can be finalized.';
  end if;

  update public.device_onboarding_sessions sessions
  set finalized_at = coalesce(sessions.finalized_at, now())
  where sessions.id = current_session.id
  returning * into current_session;

  if current_session.device_id is not null then
    update public.device_onboarding_sessions sessions
    set finalized_at = coalesce(sessions.finalized_at, current_session.finalized_at, now())
    where sessions.user_id = current_user_id
      and sessions.device_id = current_session.device_id
      and sessions.status = 'claimed'
      and sessions.finalized_at is null
      and sessions.id <> current_session.id
      and coalesce(sessions.claimed_at, sessions.created_at) <= coalesce(current_session.claimed_at, current_session.created_at);
  end if;

  return current_session;
end;
$$;

revoke all on function public.complete_device_onboarding_session(uuid) from public;
grant execute on function public.complete_device_onboarding_session(uuid) to authenticated;

commit;
