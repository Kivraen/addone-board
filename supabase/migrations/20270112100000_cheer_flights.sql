begin;
set local lock_timeout = '5s';

-- Every cheer flies another way, like a firework: a comet
-- starts at a random light on the far side of the board, never in the first or
-- last row, sweeps into its day without a corner and bursts there. The board is
-- dimmed only while they fly. lib/cheer-picture.ts explains it and draws the
-- same.
--
-- "once" asks the board to play the pictures one time, at once and without
-- turning back to the days through the dark. Firmware before 2.3.0 ignores it.
--
-- Way back: the texts of the three functions before this.

do $$
declare
  change text[];
  body text;
begin
  -- The seed is 0 to 999 and says where they start and how they curve.
  body := pg_get_functiondef('public.cheer_picture(text,text,integer[],integer[],integer)'::regprocedure);
  foreach change slice 1 in array array[
    ['p_picture integer)', 'p_picture integer, p_seed integer default 0)'],
    ['  from_col double precision;', '  from_col double precision;
  one_row double precision;
  one_col double precision;
  two_row double precision;
  two_col double precision;
  middle double precision;
  pull integer;
  first double precision;
  second double precision;
  flown double precision;
  far double precision;
  -- "Chances", from 0 to 1, by their number.
  rolls double precision[];
  sparks_fly constant double precision[] := array[[-1, 0], [-0.6, 0.8], [0.2, 1], [0.9, 0.4], [0.9, -0.4], [0.2, -1], [-0.6, -0.8]];'],
    ['when friend_count = 1 then 11 else 9 end;', 'when friend_count = 1 then 13 else 9 end;
    -- Once the last one has burst, the days are back at once, and only its light keeps the color a little longer.
    if p_picture > friend_count * 4 + fly + 1 then
      drawn := array(select substr(p_board, light, 1)::integer from generate_series(1, 168) light order by light);
    end if;'],
    ['      from_row := case when number % 2 = 0 then 0 else 7 end;
      from_col := case when number >= 2 then hit_col + side * 14 when side > 0 then 21 else -1 end;
', '      rolls := array(
        select (((p_seed * 4 + number)::bigint * 73 + salt * 151 + 17) * ((p_seed * 4 + number)::bigint * 31 + salt * 97 + 41) % 1009) / 1009::double precision
        from generate_series(1, 26) salt order by salt);
      from_row := 1 + (floor(rolls[4] * 6)::integer + number) % 6;
      from_col := case when side > 0 then 20 else 0 end;
      from_col := from_col - side * floor(rolls[5] * least(6, abs(from_col - hit_col) - 9));
      middle := (from_row + hit_row) / 2;
      pull := case when middle < 3 then 1 when middle > 4 then -1 when rolls[6] < 0.5 then 1 else -1 end;
      first := 0.2::double precision + rolls[10] * 0.25;
      second := 0.6::double precision + rolls[11] * 0.25;
      one_col := from_col + (hit_col - from_col) * first;
      one_row := least(8, greatest(-1, from_row + (hit_row - from_row) * first + pull * case when rolls[7] < 0.25 then -1.5 else 2 + rolls[8] * 3 end));
      two_col := from_col + (hit_col - from_col) * second;
      two_row := least(8, greatest(-1, from_row + (hit_row - from_row) * second + pull * (3 + rolls[9] * 2.5)));
'],
    ['        points := points || array[hit_row - since, hit_col, 11 + friend, hit_row + since, hit_col, 11 + friend]::double precision[];
', '        flown := since / 5::double precision;
        for spark in 1..7 loop
          far := (1.5 + rolls[19 + spark] * 2.5) * (flown * (2 - flown));
          points := points || array[hit_row + sparks_fly[spark][1] * far + flown * flown, hit_col + sparks_fly[spark][2] * far,
            case when since < 3 then 7 else 11 end + friend]::double precision[];
        end loop;
'],
    ['near := way * (0.65::double precision + 0.35::double precision * way);', 'near := way * (0.85::double precision + 0.15::double precision * way);'],
    ['array[from_row + (hit_row - from_row) * near ^ 1.7::double precision, from_col + (hit_col - from_col) * near,', 'array[
          least(7, greatest(0, (1 - near) * (1 - near) * (1 - near) * from_row + 3 * (1 - near) * (1 - near) * near * one_row + 3 * (1 - near) * near * near * two_row + near * near * near * hit_row)),
          (1 - near) * (1 - near) * (1 - near) * from_col + 3 * (1 - near) * (1 - near) * near * one_col + 3 * (1 - near) * near * near * two_col + near * near * near * hit_col,']
  ] loop
    if length(body) - length(replace(body, change[1], '')) <> length(change[1]) then
      raise exception 'cheer_picture is not the version this migration changes: %', change[1];
    end if;
    body := replace(body, change[1], change[2]);
  end loop;
  drop function public.cheer_picture(text, text, integer[], integer[], integer);
  execute body;

  body := pg_get_functiondef('public.cheer_piece(text,text,text[],integer[],integer[],text[])'::regprocedure);
  drop function public.cheer_piece(text, text, text[], integer[], integer[], text[]);
  foreach change slice 1 in array array[
    ['''32ffc8''::text])', '''32ffc8''::text], p_seed integer DEFAULT 0)'],
    ['p_lights, p_friends, picture)', 'p_lights, p_friends, picture, p_seed)']
  ] loop
    if length(body) - length(replace(body, change[1], '')) <> length(change[1]) then
      raise exception 'cheer_piece is not the version this migration changes: %', change[1];
    end if;
    body := replace(body, change[1], change[2]);
  end loop;
  execute body;

  body := pg_get_functiondef('public.play_cheers(uuid)'::regprocedure);
  foreach change slice 1 in array array[
    ['friends[1:4], tints)', 'friends[1:4], tints, seed)'],
    ['  sent uuid;', '  sent uuid;
  seed integer := floor(random() * 1000)::integer;'],
    ['        ''try'', true,', '        ''try'', true,
        ''once'', true,
        -- For who looks into it later: which way it flew.
        ''seed'', seed,']
  ] loop
    if length(body) - length(replace(body, change[1], '')) <> length(change[1]) then
      raise exception 'play_cheers is not the version this migration changes: %', change[1];
    end if;
    body := replace(body, change[1], change[2]);
  end loop;
  execute body;
end;
$$;

revoke all on function
  public.cheer_picture(text, text, integer[], integer[], integer, integer),
  public.cheer_piece(text, text, text[], integer[], integer[], text[], integer)
from public, anon, authenticated;

commit;
