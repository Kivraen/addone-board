begin;
set local lock_timeout = '5s';

-- The nudges I got in the last 30 days, for the page that shows them together
-- with the cheers I got. get_nudges stays as it is: it tells only what waits
-- today. Reads only; no table changes.
--
-- Way back: take 'get_nudge_history' out of community_switch_functions, then
-- drop the function. The app then shows only the nudges that wait today.
create function public.get_nudge_history()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with mine as (
    select nudges.* from public.nudges nudges
    where nudges.to_user_id = auth.uid() and nudges.created_at > now() - interval '30 days'
      and public.nudges_on(auth.uid())
      and not nudges.reported
      and not public.community_blocked_between(nudges.from_user_id, nudges.to_user_id)
      -- Hidden after reports, as in may_nudge.
      and not exists (select 1 from public.profiles profiles where profiles.user_id = nudges.from_user_id and profiles.community_status in ('hidden', 'suspended'))
    order by nudges.created_at desc
    limit 100
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', mine.id, 'user_id', mine.from_user_id, 'board_id', mine.board_id, 'day', mine.for_day, 'at', mine.created_at,
    'message', mine.message, 'rude', not public.community_text_allowed(mine.message), 'color', mine.color, 'tint', mine.tint,
    'name', coalesce(nullif(btrim(profiles.display_name), ''), 'Someone'),
    'handle', profiles.username,
    'avatar_url', public.community_avatar_url(profiles.user_id, profiles.avatar_url, true)
  ) order by mine.created_at desc), '[]'::jsonb)
  from mine
  left join public.profiles profiles on profiles.user_id = mine.from_user_id;
$$;
revoke all on function public.get_nudge_history() from public, anon, authenticated;

-- Open while People is, as get_nudges: on the switch's list, and granted if it is on now.
do $$
declare
  body text := pg_get_functiondef('public.community_switch_functions()'::regprocedure);
begin
  if (length(body) - length(replace(body, $a$'get_nudges'$a$, ''))) <> length($a$'get_nudges'$a$) then
    raise exception 'community_switch_functions is not the version this migration changes';
  end if;
  execute replace(body, $a$'get_nudges'$a$, $b$'get_nudges', 'get_nudge_history'$b$);
  if public.community_enabled() then
    grant execute on function public.get_nudge_history() to authenticated;
  end if;
end;
$$;

commit;
