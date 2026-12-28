begin;

-- The color a board's case was printed in, so that the app draws the board
-- that stands on the shelf (the maintainer, 2026-12-27). null is the speckled white of
-- the first boards.
--
-- It belongs to the hardware, so it stays with the board when a habit moves,
-- and nothing is sent to the board. Its owner sets it. Whoever may see the
-- board's colors sees this one too: it travels with them, as "caseColor" in
-- palette_custom of the community's board rows. Older apps skip that key.
--
-- Way back: run the passage below the other way round, then
--           drop function public.set_case_color(uuid, text);
--           alter table public.devices drop column case_color;

alter table public.devices add column case_color text
  constraint devices_case_color_is_a_color check (case_color ~ '^#[0-9A-F]{6}$');

comment on column public.devices.case_color is
  'The color the case was printed in, #RRGGBB in capitals; null is speckled white. Only the app shows it. Changed only by set_case_color.';

create function public.set_case_color(p_device_id uuid, p_color text)
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can set the case color of this board.';
  end if;

  if p_color is not null and p_color !~ '^#[0-9A-Fa-f]{6}$' then
    raise exception 'This is not a color.';
  end if;

  update public.devices devices
  set case_color = upper(p_color)
  where devices.id = p_device_id
    and devices.case_color is distinct from upper(p_color);

  return upper(p_color);
end;
$$;

revoke all on function public.set_case_color(uuid, text) from public, anon;
grant execute on function public.set_case_color(uuid, text) to authenticated;

-- Changes one passage of a function and keeps the rest, its signature and its
-- grants. Fails when the passage is not there exactly once.
create or replace function pg_temp.change_card_rows(p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  body text := pg_get_functiondef('public.community_board_card_rows(uuid[])'::regprocedure);
begin
  if (length(body) - length(replace(body, p_old, ''))) / length(p_old) <> 1 then
    raise exception 'community_board_card_rows is not the version this migration changes.';
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

select pg_temp.change_card_rows(
  $old$coalesce(carrier.palette_custom, '{}'::jsonb),$old$,
  $new$coalesce(carrier.palette_custom, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object('caseColor', carrier.case_color)),$new$
);

commit;
