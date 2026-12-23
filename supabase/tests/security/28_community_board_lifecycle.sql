-- C1. The grant projection through a board's life.
--
-- Fails if:
--   * a newly claimed board is anything but private, or a board that changes
--     owner keeps any follower of the previous owner;
--   * a replacement restore loses the follows (they belong to the board) or
--     leaves the old hardware readable by them;
--   * removing a board from its account leaves a follower with access, or a
--     follow that would come back if the board were restored later;
--   * an owner row going away leaves viewers in place;
--   * going public skips this owner's pending requests;
--   * going private drops followers while community_settings.
--     private_keeps_followers is on, or keeps them while it is off.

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

create function pg_temp.approved_viewers(p_device_id uuid)
returns text language sql as $$
  select coalesce(string_agg(right(user_id::text, 2), ',' order by user_id), '')
  from public.device_memberships
  where device_id = p_device_id and role = 'viewer' and status = 'approved';
$$;

-- o: owner, f: follower, g: second follower, n: next owner, q: requester
insert into auth.users (id, email, aud, role) values
  ('28000000-0000-4000-8000-00000000000a', 't28-owner@example.test', 'authenticated', 'authenticated'),
  ('28000000-0000-4000-8000-00000000000b', 't28-follower@example.test', 'authenticated', 'authenticated'),
  ('28000000-0000-4000-8000-00000000000c', 't28-follower-two@example.test', 'authenticated', 'authenticated'),
  ('28000000-0000-4000-8000-00000000000d', 't28-next-owner@example.test', 'authenticated', 'authenticated'),
  ('28000000-0000-4000-8000-00000000000e', 't28-requester@example.test', 'authenticated', 'authenticated');

select id as src_device from public.register_factory_device('AO_T28_0SRC', 't28-src') \gset
select id as tgt_device from public.register_factory_device('AO_T28_0TGT', 't28-tgt') \gset
select public.claim_device_for_user('28000000-0000-4000-8000-00000000000a', 'AO_T28_0SRC') is not null as c1 \gset
select public.claim_device_for_user('28000000-0000-4000-8000-00000000000a', 'AO_T28_0TGT') is not null as c2 \gset
select board_id as src_board from public.devices where id = :'src_device' \gset
select board_id as tgt_board_before from public.devices where id = :'tgt_device' \gset

select pg_temp.assert(
  (select bool_and(visibility = 'private') from public.boards where owner_user_id = '28000000-0000-4000-8000-00000000000a'),
  'a newly claimed board is not private'
);

do $$
declare
  person text;
begin
  foreach person in array array['a', 'b', 'c', 'e'] loop
    perform pg_temp.sign_in(('28000000-0000-4000-8000-00000000000' || person)::uuid);
    set local role authenticated;
    perform public.join_community('t28_' || person, 'Person ' || person, true);
    reset role;
  end loop;
end;
$$;

select pg_temp.sign_in('28000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.set_board_visibility(:'src_device', 'public') ->> 'visibility' as vis \gset
reset role;
select pg_temp.sign_in('28000000-0000-4000-8000-00000000000b');
set local role authenticated;
select public.follow_person('28000000-0000-4000-8000-00000000000a') ->> 'status' as f1 \gset
reset role;
select pg_temp.sign_in('28000000-0000-4000-8000-00000000000c');
set local role authenticated;
select public.follow_person('28000000-0000-4000-8000-00000000000a') ->> 'status' as f2 \gset
reset role;

select pg_temp.assert(:'f1' = 'following' and :'f2' = 'following', 'setup: follows of a public board failed');
select pg_temp.assert(pg_temp.approved_viewers(:'src_device') = '0b,0c', 'setup: projection on the source device is ' || pg_temp.approved_viewers(:'src_device'));
select pg_temp.assert(pg_temp.approved_viewers(:'tgt_device') = '', 'a follower of one board got another board of the same owner');

-- ---------------------------------------------------------------------------
-- Owner row going away and coming back
-- ---------------------------------------------------------------------------

update public.device_memberships set status = 'revoked'
where device_id = :'src_device' and role = 'owner';
select pg_temp.assert(pg_temp.approved_viewers(:'src_device') = '', 'viewers stayed on a board with no approved owner');
update public.device_memberships set status = 'approved'
where device_id = :'src_device' and role = 'owner';
select pg_temp.assert(pg_temp.approved_viewers(:'src_device') = '0b,0c', 'the projection did not come back with the owner');

-- ---------------------------------------------------------------------------
-- Replacement restore: the board moves to new hardware with its follows
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('28000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.restore_owned_board_to_device_from_app(:'tgt_device', :'src_board') is not null as restored \gset
reset role;

select pg_temp.assert(
  (select board_id from public.devices where id = :'tgt_device') = :'src_board'::uuid
  and (select board_id from public.devices where id = :'src_device') is null,
  'setup: the restore did not move the board'
);
select pg_temp.assert(
  (select count(*) from public.board_follows where board_id = :'src_board') = 2,
  'a replacement restore lost the follows of the board'
);
select pg_temp.assert(pg_temp.approved_viewers(:'tgt_device') = '0b,0c', 'followers do not see the board on its new hardware: ' || pg_temp.approved_viewers(:'tgt_device'));
select pg_temp.assert(pg_temp.approved_viewers(:'src_device') = '', 'followers still see the old hardware after a replacement');
select pg_temp.assert(
  (select visibility from public.boards where id = :'src_board') = 'public',
  'the board lost its visibility on new hardware'
);

-- ---------------------------------------------------------------------------
-- Visibility changes
-- ---------------------------------------------------------------------------

-- A pending request is approved for the board when it goes public.
select pg_temp.sign_in('28000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.set_board_visibility(:'tgt_device', 'by_request') ->> 'visibility' as to_request \gset
reset role;
select pg_temp.sign_in('28000000-0000-4000-8000-00000000000e');
set local role authenticated;
select public.follow_person('28000000-0000-4000-8000-00000000000a') ->> 'status' as q_request \gset
reset role;
select pg_temp.assert(:'q_request' = 'requested' and pg_temp.approved_viewers(:'tgt_device') = '0b,0c',
  'a request on a by-request board granted something: ' || :'q_request' || ' ' || pg_temp.approved_viewers(:'tgt_device'));
select pg_temp.sign_in('28000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.set_board_visibility(:'tgt_device', 'public') ->> 'approved_requests' as approved_by_public \gset
reset role;
select pg_temp.assert(:'approved_by_public' = '1' and pg_temp.approved_viewers(:'tgt_device') = '0b,0c,0e'
  and (select count(*) from public.follow_requests) = 0,
  'going public did not approve the pending request: ' || :'approved_by_public' || ' ' || pg_temp.approved_viewers(:'tgt_device'));

-- Private keeps the followers (provisional answer 2)...
select pg_temp.sign_in('28000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.set_board_visibility(:'tgt_device', 'private') ->> 'visibility' as to_private \gset
reset role;
select pg_temp.assert(pg_temp.approved_viewers(:'tgt_device') = '0b,0c,0e', 'going private dropped followers although private_keeps_followers is on');

-- ...and drops them when that answer is switched off.
update public.community_settings set private_keeps_followers = false;
select pg_temp.sign_in('28000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.set_board_visibility(:'tgt_device', 'private') ->> 'visibility' as to_private_again \gset
reset role;
select pg_temp.assert(pg_temp.approved_viewers(:'tgt_device') = '', 'going private kept followers although private_keeps_followers is off');
update public.community_settings set private_keeps_followers = true;

-- Put two followers back for the removal check.
insert into public.board_follows (follower_user_id, board_id) values
  ('28000000-0000-4000-8000-00000000000b', :'src_board'),
  ('28000000-0000-4000-8000-00000000000c', :'src_board');
select pg_temp.assert(pg_temp.approved_viewers(:'tgt_device') = '0b,0c', 'setup: follows did not come back');

-- A non-owner cannot change visibility.
select set_config('t28.tgt_device', :'tgt_device', true) is not null as stored \gset
select pg_temp.sign_in('28000000-0000-4000-8000-00000000000b');
set local role authenticated;
do $$
begin
  perform public.set_board_visibility(current_setting('t28.tgt_device')::uuid, 'public');
  perform set_config('t28.stranger_visibility', 'changed', true);
exception when others then
  perform set_config('t28.stranger_visibility', sqlerrm, true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t28.stranger_visibility') = 'Only the owner can change who sees this board.',
  'a follower changed the owner''s board visibility: ' || current_setting('t28.stranger_visibility'));

-- ---------------------------------------------------------------------------
-- Removal from the account: access ends, and stays ended on a later restore
-- ---------------------------------------------------------------------------

select public.finalize_device_account_removal(:'tgt_device', '28000000-0000-4000-8000-00000000000a', 'account_only') is not null as removed \gset
select pg_temp.assert(pg_temp.approved_viewers(:'tgt_device') = '', 'a follower kept access after the board was removed from its account');
select pg_temp.assert(
  (select count(*) from public.board_follows where board_id = :'src_board') = 0,
  'a removed board kept its follows (they would come back on a later restore)'
);

-- ---------------------------------------------------------------------------
-- A new owner gets a new, private board and none of the followers
-- ---------------------------------------------------------------------------

select public.claim_device_for_user('28000000-0000-4000-8000-00000000000d', 'AO_T28_0TGT') is not null as next_claim \gset
select pg_temp.assert(
  (select board_id from public.devices where id = :'tgt_device') is distinct from :'src_board'::uuid,
  'a new owner got the previous owner''s board'
);
select pg_temp.assert(
  (select boards.visibility from public.devices join public.boards on boards.id = devices.board_id where devices.id = :'tgt_device') = 'private',
  'a new owner''s board is not private'
);
select pg_temp.assert(pg_temp.approved_viewers(:'tgt_device') = '', 'a new owner''s board has the previous owner''s followers');

rollback;
