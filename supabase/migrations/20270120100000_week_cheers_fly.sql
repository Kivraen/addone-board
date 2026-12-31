-- A cheer for a completed week flies like every other: comets into the light of the day its goal was reached, each time
-- another way. Until now four lights built the plus there, always the same way (the maintainer, 2026-12-31).
--
-- cheer_piece can still draw the plus. Way back: the same with the two texts swapped.

begin;
set local lock_timeout = '5s';

do $$
declare
  body text := pg_get_functiondef('public.play_cheers(uuid)'::regprocedure);
  was constant text := $a$case when bool_or(comets.for_week) and max(comets.place) <= 4 then 'plus' else 'comet' end$a$;
begin
  if length(body) - length(replace(body, was, '')) <> length(was) then
    raise exception 'public.play_cheers(uuid) is not the version this migration changes.';
  end if;
  execute replace(body, was, $b$'comet'$b$);
end;
$$;

commit;
