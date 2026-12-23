-- Restoring a habit onto a board leaves that board's light sensor choice
-- alone. A board without a sensor cannot tell: its pin floats and can read
-- like a real one, so an old board's "automatic" would switch it on.
--
-- ambient_auto is never sent. brightness is sent only when the old board ran
-- without automatic brightness: with it, the number was the sensor's upper
-- limit, not a level the owner chose.
--
-- All three restore functions build their payload here. The rest of the
-- function is as in 20261216108000.

begin;

create or replace function public.board_restore_payload_for_device(
  p_payload jsonb,
  p_recipe_engine integer,
  p_recipe jsonb,
  p_anchor_date date,
  p_day_log jsonb,
  p_remembered_weekly_target integer
)
returns jsonb
language sql
immutable
set search_path = public
as $$
  with cleaned as (
    select
      p_payload || jsonb_build_object('settings', case
        when payload_settings.value ->> 'ambient_auto' = 'true' then payload_settings.value - 'ambient_auto' - 'brightness'
        else payload_settings.value - 'ambient_auto'
      end) as payload
    from (select coalesce(p_payload -> 'settings', '{}'::jsonb) as value) payload_settings
  )
  select case
    when coalesce(p_recipe_engine, 0) >= 1 then
      -- Not stripped as a whole: the recipe's own "goal": null stays.
      cleaned.payload
      || jsonb_strip_nulls(jsonb_build_object('anchor_date', p_anchor_date, 'day_log', p_day_log))
      || case when p_recipe is not null then jsonb_build_object('recipe', p_recipe) else '{}'::jsonb end
    else
      jsonb_strip_nulls(
        cleaned.payload
        || jsonb_build_object(
          'week_targets', public.board_week_targets_for_engine(cleaned.payload -> 'week_targets', 0, p_remembered_weekly_target),
          'settings', (cleaned.payload -> 'settings') - 'recipe' - 'recipe_caps' - 'anchor_date' - 'recipe_fallback'
        )
      )
  end
  from cleaned
$$;

commit;
