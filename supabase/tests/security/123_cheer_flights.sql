-- Every cheer flies another way (20270112100000).
--
-- Fails if: a cheer goes out without "once" or its seed; all of them fly the
-- same way; one starts in the first or last row, or not on the far side; or
-- somebody from outside can draw one.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
$$;

-- Where the light in front stands in the first picture that moves.
create temporary table starts as
select seed, day, (select array_position(public.cheer_picture('comet', repeat('0', 168), array[day], array[0], 1, seed), 7)) - 1 as light
from generate_series(0, 199) seed cross join unnest(array[0, 63, 126, 83]) day;
select pg_temp.assert((select bool_and(case when day % 21 <= 10 then 20 - light % 21 else light % 21 end between 0 and case when light / 21 in (0, 7) then 8 else 0 end) from starts), 'a cheer starts somewhere else');
select pg_temp.assert((select bool_and(rows = 8) from (select count(distinct light / 21) as rows from starts group by day) each), 'cheers don''t start in every row');
select pg_temp.assert((select count(distinct public.cheer_picture('comet', repeat('0', 168), array[63], array[0], 7, seed)) > 20 from generate_series(0, 99) seed), 'cheers fly the same way');

select pg_temp.assert(pg_get_functiondef('public.play_cheers(uuid)'::regprocedure) ~ '''once'', true' and pg_get_functiondef('public.play_cheers(uuid)'::regprocedure) ~ 'seed integer := floor\(random\(\) \* 1000\)', 'a cheer isn''t sent with its way, or not once');
select pg_temp.assert(not has_function_privilege('authenticated', 'public.cheer_piece(text,text,text[],integer[],integer[],text[],integer)', 'execute')
  and not has_function_privilege('anon', 'public.cheer_picture(text,text,integer[],integer[],integer,integer)', 'execute'), 'a function is open to others');

rollback;
