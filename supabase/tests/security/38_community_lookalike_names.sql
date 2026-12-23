-- C1, security review finding 6. Look-alike letters do not get a name past
-- the denylist.
--
-- Fails if: a display name that mixes Latin with Cyrillic or Greek letters
-- is accepted ("AddОne Official" with a Cyrillic О); full-width letters,
-- digits or signs used as letters, or invisible characters get a denied
-- term past the check; a handle with digits for letters gets a denied term
-- past it.
-- Also checks the legitimate paths: names in one alphabet (Latin with
-- accents, Cyrillic, Greek) and Latin mixed with Han are accepted, and a
-- name is stored NFKC-normalised.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.sign_in(p_user_id uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user_id::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user_id is null then 'anon' else 'authenticated' end, true),
    set_config('request.jwt.claims', case when p_user_id is null then '{"role":"anon"}' else json_build_object('sub', p_user_id, 'role', 'authenticated')::text end, true);
$$;

-- Answers the status of joining with p_handle and p_name, then undoes the
-- join, so every case starts from the same state.
create function pg_temp.join_status(p_handle text, p_name text)
returns text language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in('38000000-0000-4000-8000-00000000000a');
  set local role authenticated;
  answer := public.join_community(p_handle, p_name, true);
  reset role;
  update public.profiles set community_joined_at = null, username = null
  where user_id = '38000000-0000-4000-8000-00000000000a';
  delete from public.community_actions where user_id = '38000000-0000-4000-8000-00000000000a';
  return answer ->> 'status';
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('38000000-0000-4000-8000-00000000000a', 't38@example.test', 'authenticated', 'authenticated');

-- Display names
select
  pg_temp.join_status('t38_a', 'Add' || chr(1054) || 'ne Official') as cyrillic_o,
  pg_temp.join_status('t38_a', 'Addone Offic' || chr(953) || 'al') as greek_iota,
  pg_temp.join_status('t38_a', chr(65313) || chr(65348) || chr(65348) || chr(65327) || chr(65358) || chr(65349) || ' Official') as fullwidth,
  pg_temp.join_status('t38_a', 'Add0ne 0ffic1al') as digits,
  pg_temp.join_status('t38_a', 'AddOne Offic!al') as signs,
  pg_temp.join_status('t38_a', 'AddOne OfficIal') as capital_i,
  pg_temp.join_status('t38_a', 'Add' || chr(8203) || 'One') as zero_width,
  pg_temp.join_status('t38_a', 'Bob' || chr(8238) || 'xyz') as bidi_override \gset

select pg_temp.assert(:'cyrillic_o' = 'display_name_invalid' and :'greek_iota' = 'display_name_invalid',
  'a display name mixing Latin with Cyrillic or Greek was accepted: ' || :'cyrillic_o' || ' / ' || :'greek_iota');
select pg_temp.assert(:'fullwidth' = 'display_name_unavailable' and :'digits' = 'display_name_unavailable'
  and :'signs' = 'display_name_unavailable' and :'capital_i' = 'display_name_unavailable',
  format('a look-alike spelling got past the denylist: fullwidth=%s digits=%s signs=%s capital_i=%s', :'fullwidth', :'digits', :'signs', :'capital_i'));
select pg_temp.assert(:'zero_width' = 'display_name_invalid' and :'bidi_override' = 'display_name_invalid',
  'an invisible or direction character was accepted in a name: ' || :'zero_width' || ' / ' || :'bidi_override');

-- Handles
select
  pg_temp.join_status('add0neofficial', 'Plain') as h_digits,
  pg_temp.join_status('addone_off1c1al', 'Plain') as h_digits_underscore,
  pg_temp.join_status('add0ne_t3am', 'Plain') as h_team \gset
select pg_temp.assert(:'h_digits' = 'handle_unavailable' and :'h_digits_underscore' = 'handle_unavailable' and :'h_team' = 'handle_unavailable',
  format('a handle with digits for letters got past the denylist: %s %s %s', :'h_digits', :'h_digits_underscore', :'h_team'));

-- Legitimate names
select
  pg_temp.join_status('t38_ok1', 'Zoë Brontë') as latin_accents,
  pg_temp.join_status('t38_ok2', chr(1048) || chr(1074) || chr(1072) || chr(1085)) as cyrillic_only,
  pg_temp.join_status('t38_ok3', chr(915) || chr(953) || chr(974) || chr(961) || chr(947) || chr(959) || chr(962)) as greek_only,
  pg_temp.join_status('t38_ok4', 'Yuki ' || chr(38634)) as latin_han,
  pg_temp.join_status('t38_ok5', 'Ada Lovelace') as plain_latin,
  pg_temp.join_status('t38_ok6', 'Team 101') as digits_ok \gset
select pg_temp.assert(:'latin_accents' = 'ok' and :'cyrillic_only' = 'ok' and :'greek_only' = 'ok'
  and :'latin_han' = 'ok' and :'plain_latin' = 'ok' and :'digits_ok' = 'ok',
  format('legitimate path broken: a name in one alphabet was refused: accents=%s cyrillic=%s greek=%s han=%s plain=%s digits=%s',
    :'latin_accents', :'cyrillic_only', :'greek_only', :'latin_han', :'plain_latin', :'digits_ok'));

-- Stored NFKC-normalised.
select pg_temp.sign_in('38000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.join_community('t38_final', chr(65322) || chr(65345) || chr(65358) || chr(65349), true) ->> 'display_name' as stored_name \gset
reset role;
select pg_temp.assert(:'stored_name' = 'Jane', 'a full-width name was not stored normalised: ' || :'stored_name');

rollback;
