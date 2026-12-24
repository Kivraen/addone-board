-- A board's color name and colors go to everyone who sees that board, and a board can upload any text
-- as either. The apps look the name up in a plain JavaScript object, where "constructor" and "__proto__"
-- are found without being colors, and drawing such a board stops the app. A color that is no text does
-- the same on a friend's board. App 2.0.1 can only be protected here.
--
-- What isn't a color is left out, and the upload still counts: refusing it would lose the board's days.
-- Names this server doesn't know are kept, because a later app or firmware may bring new ones.
--
-- Way back: drop trigger devices_keep_only_real_colors on public.devices;
--           drop function public.keep_only_real_colors();

begin;

create function public.keep_only_real_colors()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.palette_preset !~ '^[a-z0-9][a-z0-9_-]{0,39}$' or new.palette_preset = 'constructor' then
    new.palette_preset := 'classic';
  end if;

  if jsonb_typeof(new.palette_custom) is distinct from 'object' then
    new.palette_custom := '{}'::jsonb;
  elsif new.palette_custom <> '{}'::jsonb then
    new.palette_custom := (
      select coalesce(jsonb_object_agg(color.key, color.value), '{}'::jsonb)
      from jsonb_each(new.palette_custom) color
      where jsonb_typeof(color.value) = 'string' and color.value #>> '{}' ~ '^#[0-9a-fA-F]{3,8}$'
    );
  end if;

  return new;
end;
$$;

revoke all on function public.keep_only_real_colors() from public, anon, authenticated;

create trigger devices_keep_only_real_colors
before insert or update of palette_preset, palette_custom on public.devices
for each row execute function public.keep_only_real_colors();

-- Boards that already have such a value. Every other row stays untouched.
update public.devices
set palette_preset = palette_preset
where palette_preset !~ '^[a-z0-9][a-z0-9_-]{0,39}$'
  or palette_preset = 'constructor'
  or jsonb_typeof(palette_custom) is distinct from 'object'
  or jsonb_path_exists(palette_custom, 'strict $.* ? (@.type() != "string" || !(@ like_regex "^#[0-9a-fA-F]{3,8}$"))', '{}', true);

commit;
