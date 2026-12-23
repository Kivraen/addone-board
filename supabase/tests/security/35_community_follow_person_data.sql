-- C1, security review findings 1 and 2. A community follow gives people
-- data only through the community RPCs (handle, display name, filtered
-- avatar); the full profile row stays between the person, and the owner and
-- viewer of a share-code relationship. The community RPCs return no device
-- id, hardware id or time zone. An avatar is shown to others only when the
-- whole stored URL is this project's URL of that person's own photo.
--
-- Fails if: a public follower and the owner read each other's profile row
-- (first and last name, community status) in either direction; the legacy
-- RPCs list_shared_board_owners or list_device_viewers hand a community
-- pair a raw avatar URL; a community RPC answer carries a device id, the
-- hardware id or the board's time zone; an avatar URL that only contains
-- the storage path (another host, a longer path, extra query) is passed
-- through; avatars show while avatar_public_url_prefix is unset.
-- Also checks the legitimate paths: the share-code pair still reads each
-- other's row and raw avatar; the community follower sees the board
-- through list_following_boards only (second review, N2); a real avatar URL
-- with the app's cache key is shown.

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

create function pg_temp.board_days()
returns jsonb language sql as $$
  select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21);
$$;

update public.community_settings
set avatar_public_url_prefix = 'https://abcdefghij0123456789.supabase.co/storage/v1/object/public/profile-avatars/';

-- o: owner of a public board; f: community follower; l: share-code viewer
insert into auth.users (id, email, aud, role) values
  ('35000000-0000-4000-8000-00000000000a', 't35-owner@example.test', 'authenticated', 'authenticated'),
  ('35000000-0000-4000-8000-00000000000b', 't35-follower@example.test', 'authenticated', 'authenticated'),
  ('35000000-0000-4000-8000-00000000000c', 't35-legacy@example.test', 'authenticated', 'authenticated');

select id as owner_device from public.register_factory_device('AO_T35_0001', 't35-owner-token', 'Owner habit') \gset
select public.claim_device_for_user('35000000-0000-4000-8000-00000000000a', 'AO_T35_0001') is not null as c1 \gset
select board_id as owner_board from public.devices where id = :'owner_device' \gset
update public.devices set timezone = 'Pacific/Chatham' where id = :'owner_device';

-- Names, and avatars: the owner a tracking URL, the follower a real one.
update public.profiles set first_name = 'Olga', last_name = 'Secretname',
  avatar_url = 'https://tracker.example/pixel.gif?u=35'
where user_id = '35000000-0000-4000-8000-00000000000a';
update public.profiles set first_name = 'Fred', last_name = 'Hiddenname',
  avatar_url = 'https://abcdefghij0123456789.supabase.co/storage/v1/object/public/profile-avatars/35000000-0000-4000-8000-00000000000b/avatar?v=1734000000000'
where user_id = '35000000-0000-4000-8000-00000000000b';
update public.profiles set first_name = 'Lena', last_name = 'Legacy',
  avatar_url = 'https://tracker.example/legacy.gif'
where user_id = '35000000-0000-4000-8000-00000000000c';

select pg_temp.sign_in('35000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.join_community('t35owner', 'Owner', true) ->> 'status' as j1 \gset
select public.set_board_visibility(:'owner_device', 'public') ->> 'visibility' as vis \gset
reset role;
select pg_temp.sign_in('35000000-0000-4000-8000-00000000000b');
set local role authenticated;
select public.join_community('t35follower', 'Follower', true) ->> 'status' as j2 \gset
select public.follow_person('35000000-0000-4000-8000-00000000000a') ->> 'status' as followed \gset
reset role;
select pg_temp.assert(:'j1' = 'ok' and :'j2' = 'ok' and :'vis' = 'public' and :'followed' = 'following', 'setup: join or follow failed');

-- The share-code viewer, through the legacy RPCs.
insert into public.device_share_codes (device_id, code) values (:'owner_device', 'TTFIVEAA')
on conflict (device_id) do update set code = excluded.code, is_active = true, expires_at = null;
select pg_temp.sign_in('35000000-0000-4000-8000-00000000000c');
set local role authenticated;
select id as share_request from public.request_device_view_access('TTFIVEAA') \gset
reset role;
select pg_temp.sign_in('35000000-0000-4000-8000-00000000000a');
set local role authenticated;
select status as share_status from public.approve_device_view_request(:'share_request') \gset
reset role;
select pg_temp.assert(:'share_status' = 'approved'
  and (select count(*) from public.device_memberships where device_id = :'owner_device' and role = 'viewer' and status = 'approved') = 2,
  'setup: the two viewer rows are not there');

-- A snapshot, so the board has something to read.
select pg_temp.sign_in(null);
set local role anon;
select revision as rev from public.upload_device_runtime_snapshot('AO_T35_0001', 't35-owner-token', 1,
  date_trunc('week', current_date)::date, 0, pg_temp.board_days()) \gset
reset role;

-- ---------------------------------------------------------------------------
-- Profile rows
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('35000000-0000-4000-8000-00000000000b');
set local role authenticated;
select
  (select count(*) from public.profiles where user_id = '35000000-0000-4000-8000-00000000000a') as f_reads_owner,
  (select count(*) from public.device_runtime_snapshots where device_id = :'owner_device') as f_snapshots,
  coalesce((select owner_avatar_url from public.list_shared_board_owners(array[:'owner_device'::uuid])), '') as f_owner_avatar,
  (select count(*) from public.list_shared_board_owners(array[:'owner_device'::uuid])) as f_owner_rows \gset
reset role;
select pg_temp.sign_in('35000000-0000-4000-8000-00000000000a');
set local role authenticated;
select
  (select count(*) from public.profiles where user_id = '35000000-0000-4000-8000-00000000000b') as o_reads_follower,
  (select count(*) from public.profiles where user_id = '35000000-0000-4000-8000-00000000000c') as o_reads_legacy,
  coalesce((select avatar_url from public.list_device_viewers(:'owner_device') where user_id = '35000000-0000-4000-8000-00000000000b'), '') as o_follower_avatar,
  coalesce((select avatar_url from public.list_device_viewers(:'owner_device') where user_id = '35000000-0000-4000-8000-00000000000c'), '') as o_legacy_avatar \gset
reset role;
select pg_temp.sign_in('35000000-0000-4000-8000-00000000000c');
set local role authenticated;
select
  (select count(*) from public.profiles where user_id = '35000000-0000-4000-8000-00000000000a') as l_reads_owner,
  (select count(*) from public.profiles where user_id = '35000000-0000-4000-8000-00000000000b') as l_reads_follower,
  coalesce((select owner_avatar_url from public.list_shared_board_owners(array[:'owner_device'::uuid])), '') as l_owner_avatar \gset
reset role;

select pg_temp.assert(:f_reads_owner = 0, 'a community follower reads the owner''s whole profile row');
select pg_temp.assert(:o_reads_follower = 0, 'the owner reads a community follower''s whole profile row');
select pg_temp.assert(:l_reads_follower = 0, 'a share-code viewer reads a community co-follower''s profile row');
-- Second review, N2: list_shared_board_owners answers a community follower
-- nothing at all (the owner comes with list_following_boards, filtered).
select pg_temp.assert(:'f_owner_avatar' = '' and :f_owner_rows = 0,
  'list_shared_board_owners gives a community follower the owner''s row or raw avatar URL: ' || :'f_owner_avatar');
select pg_temp.assert(:'o_follower_avatar' = 'https://abcdefghij0123456789.supabase.co/storage/v1/object/public/profile-avatars/35000000-0000-4000-8000-00000000000b/avatar?v=1734000000000',
  'legitimate path broken: a real avatar URL with the cache key is not shown: ' || :'o_follower_avatar');
select pg_temp.assert(:o_reads_legacy = 1 and :l_reads_owner = 1, 'legitimate path broken: the share-code pair cannot read each other''s profile');
select pg_temp.assert(:'o_legacy_avatar' = 'https://tracker.example/legacy.gif' and :'l_owner_avatar' = 'https://tracker.example/pixel.gif?u=35',
  'legitimate path broken: the share-code pair lost the avatar app v1.0.2 shows');
-- Second review, N2: the board comes through list_following_boards, not the
-- snapshot rows.
select pg_temp.assert(:f_snapshots = 0, 'a public follower reads the snapshot rows directly');
select pg_temp.sign_in('35000000-0000-4000-8000-00000000000b');
set local role authenticated;
select coalesce((select avatar_url from public.list_following_boards() limit 1), '') as f_card_avatar,
  (select count(*) from public.list_following_boards()) as f_cards \gset
reset role;
select pg_temp.assert(:f_cards = 1 and :'f_card_avatar' = '',
  'legitimate path broken: list_following_boards does not show the followed board, or shows a raw avatar: ' || :'f_card_avatar');

-- A tracking URL written into the follower's own avatar now is dropped too.
update public.profiles set avatar_url = 'https://tracker.example/f.gif' where user_id = '35000000-0000-4000-8000-00000000000b';
select pg_temp.sign_in('35000000-0000-4000-8000-00000000000a');
set local role authenticated;
select coalesce((select avatar_url from public.list_my_followers() where follower_user_id = '35000000-0000-4000-8000-00000000000b'), '') as rpc_avatar \gset
select coalesce((select avatar_url from public.list_device_viewers(:'owner_device') where user_id = '35000000-0000-4000-8000-00000000000b'), '') as viewers_avatar \gset
reset role;
select pg_temp.assert(:'rpc_avatar' = '' and :'viewers_avatar' = '', 'a follower''s tracking avatar URL reached the owner: ' || :'rpc_avatar' || ' / ' || :'viewers_avatar');

-- ---------------------------------------------------------------------------
-- Community RPC answers carry no device id, hardware id or time zone
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('35000000-0000-4000-8000-00000000000b');
set local role authenticated;
select concat_ws(' ',
  (select jsonb_agg(to_jsonb(f))::text from public.list_following() f),
  (select jsonb_agg(to_jsonb(b))::text from public.list_community_boards() b),
  (select jsonb_agg(to_jsonb(s))::text from public.search_community('t35own') s),
  public.get_community_person('t35owner')::text
) as follower_answers \gset
reset role;
select pg_temp.sign_in('35000000-0000-4000-8000-00000000000a');
set local role authenticated;
select concat_ws(' ',
  (select jsonb_agg(to_jsonb(f))::text from public.list_my_followers() f),
  (select jsonb_agg(to_jsonb(r))::text from public.list_incoming_follow_requests() r)
) as owner_answers \gset
reset role;

select pg_temp.assert(:'follower_answers' like '%t35owner%' and :'follower_answers' like '%Owner habit%',
  'positive control: the follower''s community answers are empty: ' || :'follower_answers');
select pg_temp.assert(
  :'follower_answers' not like '%' || :'owner_device' || '%'
  and :'follower_answers' not like '%AO_T35_0001%'
  and :'follower_answers' not like '%Chatham%'
  and :'follower_answers' not like '%Secretname%'
  and :'follower_answers' not like '%tracker.example%',
  'a community RPC answer carries a device id, hardware id, time zone, last name or raw avatar: ' || :'follower_answers');
select pg_temp.assert(
  :'owner_answers' like '%t35follower%'
  and :'owner_answers' not like '%Hiddenname%'
  and :'owner_answers' not like '%tracker.example%',
  'the owner''s community answers carry a last name or raw avatar: ' || :'owner_answers');

-- ---------------------------------------------------------------------------
-- The avatar filter itself (finding 2)
-- ---------------------------------------------------------------------------

select
  coalesce(public.community_avatar_url('35000000-0000-4000-8000-00000000000b',
    'https://abcdefghij0123456789.supabase.co/storage/v1/object/public/profile-avatars/35000000-0000-4000-8000-00000000000b/avatar'), '') as plain,
  coalesce(public.community_avatar_url('35000000-0000-4000-8000-00000000000b',
    'https://tracker.example/storage/v1/object/public/profile-avatars/35000000-0000-4000-8000-00000000000b/avatar'), '') as other_host,
  coalesce(public.community_avatar_url('35000000-0000-4000-8000-00000000000b',
    'https://tracker.example/x?r=https://abcdefghij0123456789.supabase.co/storage/v1/object/public/profile-avatars/35000000-0000-4000-8000-00000000000b/avatar'), '') as embedded,
  coalesce(public.community_avatar_url('35000000-0000-4000-8000-00000000000b',
    'https://abcdefghij0123456789.supabase.co/storage/v1/object/public/profile-avatars/35000000-0000-4000-8000-00000000000b/avatar/../../x'), '') as longer_path,
  coalesce(public.community_avatar_url('35000000-0000-4000-8000-00000000000b',
    'https://abcdefghij0123456789.supabase.co/storage/v1/object/public/profile-avatars/35000000-0000-4000-8000-00000000000b/avatar?v=1&u=https://tracker.example'), '') as extra_query,
  coalesce(public.community_avatar_url('35000000-0000-4000-8000-00000000000b',
    'https://abcdefghij0123456789.supabase.co/storage/v1/object/public/profile-avatars/35000000-0000-4000-8000-00000000000a/avatar'), '') as someone_elses,
  coalesce(public.community_avatar_url('35000000-0000-4000-8000-00000000000b',
    'https://abcdefghij0123456789.supabase.co.tracker.example/storage/v1/object/public/profile-avatars/35000000-0000-4000-8000-00000000000b/avatar'), '') as lookalike_host \gset
select pg_temp.assert(:'plain' like 'https://abcdefghij0123456789.supabase.co/%', 'legitimate path broken: this project''s avatar URL is dropped');
select pg_temp.assert(:'other_host' = '' and :'embedded' = '' and :'longer_path' = '' and :'extra_query' = ''
  and :'someone_elses' = '' and :'lookalike_host' = '',
  format('an avatar URL that is not exactly this project''s photo passed: other_host=%s embedded=%s longer=%s query=%s someone=%s lookalike=%s',
    :'other_host', :'embedded', :'longer_path', :'extra_query', :'someone_elses', :'lookalike_host'));

update public.community_settings set avatar_public_url_prefix = null;
select public.community_avatar_url('35000000-0000-4000-8000-00000000000b',
  'https://abcdefghij0123456789.supabase.co/storage/v1/object/public/profile-avatars/35000000-0000-4000-8000-00000000000b/avatar') is null as unset_hidden \gset
select pg_temp.assert(:'unset_hidden' = 't', 'an avatar is shown while avatar_public_url_prefix is not set');

rollback;
