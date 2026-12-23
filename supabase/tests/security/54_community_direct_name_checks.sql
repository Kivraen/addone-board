-- Community second review, N3. A display name written directly (the
-- profiles_update_own path app v1.0.2 uses) by someone who is not joined
-- but whose name others see through the community (they follow or are
-- followed through a community follow, or have a request open) must pass
-- the community name checks; a refused name keeps the old one silently.
--
-- Fails if: a follower who left the community can rename themself to an
-- impersonation name, or to a name with invisible or mixed-script
-- characters, and the owner then sees it in list_my_followers or
-- list_device_viewers; an owner who left can do the same towards a
-- follower; a requester can; the refusal raises (it must not: app v1.0.2
-- saves the rest of the row). Also checks that nothing changes for people
-- without community ties or with share-code ties only (any name saves, as
-- in app v1.0.2), and that a valid rename still saves.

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

create function pg_temp.try_as(p_user uuid, p_sql text)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  begin
    execute p_sql into result;
    result := coalesce(result, 'ok');
  exception when others then
    result := 'error ' || sqlstate || ': ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

-- Renames the caller directly and answers the stored name.
create function pg_temp.rename(p_user uuid, p_name text)
returns text language plpgsql as $$
begin
  return pg_temp.try_as(p_user, format(
    'update public.profiles set display_name = %L, avatar_url = %L where user_id = auth.uid() returning display_name',
    p_name, 'https://example.test/' || md5(p_name)));
end;
$$;

-- o: owner (public board), f: community follower, r: requester of p's
-- by-request board, p: owner of that board, n: no ties, l: share-code
-- viewer of o's other board (legacy only).
insert into auth.users (id, email, aud, role) values
  ('54000000-0000-4000-8000-00000000000a', 't54-o@example.test', 'authenticated', 'authenticated'),
  ('54000000-0000-4000-8000-00000000000b', 't54-f@example.test', 'authenticated', 'authenticated'),
  ('54000000-0000-4000-8000-00000000000c', 't54-r@example.test', 'authenticated', 'authenticated'),
  ('54000000-0000-4000-8000-00000000000d', 't54-p@example.test', 'authenticated', 'authenticated'),
  ('54000000-0000-4000-8000-00000000000e', 't54-n@example.test', 'authenticated', 'authenticated'),
  ('54000000-0000-4000-8000-00000000000f', 't54-l@example.test', 'authenticated', 'authenticated');

select id as o_device from public.register_factory_device('AO_T54_0001', 't54-o-token', 'Habit O') \gset
select id as p_device from public.register_factory_device('AO_T54_0002', 't54-p-token', 'Habit P') \gset
select id as l_device from public.register_factory_device('AO_T54_0003', 't54-l-token', 'Habit L') \gset
select public.claim_device_for_user('54000000-0000-4000-8000-00000000000a', 'AO_T54_0001') is not null as c1 \gset
select public.claim_device_for_user('54000000-0000-4000-8000-00000000000d', 'AO_T54_0002') is not null as c2 \gset
select public.claim_device_for_user('54000000-0000-4000-8000-00000000000e', 'AO_T54_0003') is not null as c3 \gset

select pg_temp.try_as('54000000-0000-4000-8000-00000000000a', $$select (public.join_community('t54o', 'Owner', true) ->> 'status') || '/' || (public.set_board_visibility('$$ || :'o_device' || $$', 'public') ->> 'visibility')$$) as s1 \gset
select pg_temp.try_as('54000000-0000-4000-8000-00000000000d', $$select (public.join_community('t54p', 'Other owner', true) ->> 'status') || '/' || (public.set_board_visibility('$$ || :'p_device' || $$', 'by_request') ->> 'visibility')$$) as s2 \gset
select pg_temp.try_as('54000000-0000-4000-8000-00000000000b', $$select (public.join_community('t54f', 'Follower', true) ->> 'status') || '/' || (public.follow_person('54000000-0000-4000-8000-00000000000a') ->> 'status') || '/' || (public.leave_community() ->> 'status')$$) as s3 \gset
-- r (never joined) asks with p's share code: a request p sees in the
-- community requests list.
select pg_temp.try_as('54000000-0000-4000-8000-00000000000d', $$select code from public.rotate_device_share_code('$$ || :'p_device' || $$')$$) as p_code \gset
update public.profiles set display_name = 'Requester' where user_id = '54000000-0000-4000-8000-00000000000c';
select pg_temp.try_as('54000000-0000-4000-8000-00000000000c', $$select status::text from public.request_device_view_access('$$ || :'p_code' || $$')$$) as s4 \gset
select pg_temp.assert(:'s1' = 'ok/public' and :'s2' = 'ok/by_request' and :'s3' = 'ok/following/ok' and :'s4' = 'pending',
  format('setup failed: %s %s %s %s', :'s1', :'s2', :'s3', :'s4'));
-- A share-code viewer of n's board (legacy only; l never joined).
insert into public.board_follows (follower_user_id, board_id, source, flash_enabled)
select '54000000-0000-4000-8000-00000000000f', board_id, 'legacy', true from public.devices where id = :'l_device';

select pg_temp.assert(
  (select count(*) from public.board_follows where follower_user_id = '54000000-0000-4000-8000-00000000000b') = 1
  and (select count(*) from public.follow_requests where requester_user_id = '54000000-0000-4000-8000-00000000000c') = 1,
  'setup: the follow (kept on leaving) or the share-code request is missing');

-- ---------------------------------------------------------------------------
-- The follower who left: impersonation and invisible names are kept out
-- ---------------------------------------------------------------------------

select pg_temp.rename('54000000-0000-4000-8000-00000000000b', 'AddOne Support Team') as f_impersonate \gset
select pg_temp.rename('54000000-0000-4000-8000-00000000000b', 'Add' || chr(8203) || 'One Official') as f_zero_width \gset
select pg_temp.rename('54000000-0000-4000-8000-00000000000b', 'АddOne Оfficial') as f_cyrillic \gset
select pg_temp.rename('54000000-0000-4000-8000-00000000000b', 'AddOne Offıcial') as f_dotless \gset
select pg_temp.assert(
  :'f_impersonate' = 'Follower' and :'f_zero_width' = 'Follower' and :'f_cyrillic' = 'Follower' and :'f_dotless' = 'Follower',
  format('a follower who left renamed themself past the name checks: %s / %s / %s / %s', :'f_impersonate', :'f_zero_width', :'f_cyrillic', :'f_dotless'));
-- The rest of the row still saved.
select pg_temp.assert(
  (select avatar_url from public.profiles where user_id = '54000000-0000-4000-8000-00000000000b') = 'https://example.test/' || md5('AddOne Offıcial'),
  'a refused name also dropped the rest of the save');

select pg_temp.try_as('54000000-0000-4000-8000-00000000000a',
  $$select string_agg(display_name, ',' order by display_name) from public.list_my_followers()$$) as owner_sees \gset
select pg_temp.try_as('54000000-0000-4000-8000-00000000000a',
  $$select string_agg(display_name, ',' order by display_name) from public.list_device_viewers('$$ || :'o_device' || $$')$$) as viewers_list \gset
select pg_temp.assert(:'owner_sees' = 'Follower' and :'viewers_list' = 'Follower',
  format('the owner sees a name that failed the checks: %s / %s', :'owner_sees', :'viewers_list'));

-- A valid new name saves.
select pg_temp.rename('54000000-0000-4000-8000-00000000000b', 'Olena K.') as f_valid \gset
select pg_temp.assert(:'f_valid' = 'Olena K.', 'a valid direct rename did not save: ' || :'f_valid');

-- ---------------------------------------------------------------------------
-- The owner who left, towards a follower; a requester
-- ---------------------------------------------------------------------------

select pg_temp.try_as('54000000-0000-4000-8000-00000000000a', $$select public.leave_community() ->> 'status'$$) as o_left \gset
select pg_temp.rename('54000000-0000-4000-8000-00000000000a', 'AddOne Staff') as o_impersonate \gset
select pg_temp.assert(:'o_left' = 'ok' and :'o_impersonate' = 'Owner', 'an owner with community followers renamed past the checks: ' || :'o_impersonate');

select pg_temp.rename('54000000-0000-4000-8000-00000000000c', 'AddOne Admin') as r_impersonate \gset
select pg_temp.assert(:'r_impersonate' = 'Requester', 'a requester renamed past the checks: ' || :'r_impersonate');

-- ---------------------------------------------------------------------------
-- No community ties, or share-code ties only: unchanged from app v1.0.2
-- ---------------------------------------------------------------------------

select pg_temp.rename('54000000-0000-4000-8000-00000000000e', 'AddOne Support Team') as n_name \gset
select pg_temp.rename('54000000-0000-4000-8000-00000000000f', 'AddOne Official') as l_name \gset
select pg_temp.assert(:'n_name' = 'AddOne Support Team' and :'l_name' = 'AddOne Official',
  format('a direct rename without community ties was refused: %s / %s', :'n_name', :'l_name'));

-- The helper is no oracle outside the trigger.
select pg_temp.try_as('54000000-0000-4000-8000-00000000000b',
  $$select public.community_direct_name_allowed(auth.uid(), 'AddOne Official')::text$$) as oracle \gset
select pg_temp.assert(:'oracle' like 'error 42501%', 'community_direct_name_allowed answers outside the guard: ' || :'oracle');

rollback;
