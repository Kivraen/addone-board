-- Boards that update by themselves (20261227110000, 20261227120000).
--
-- Fails if: a board installs an auto_apply release although its owner turned
-- that off, or doesn't although nobody did; a board that can't check our
-- signature, runs an own build or an unreadable version, or a release that
-- waits for a tap, installs by itself; a release that fails is fetched again
-- without end; a new owner inherits the old one's choice; or somebody else can
-- read or change it.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.u(p_letter text)
returns uuid language sql immutable as $$ select ('a0000000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

create function pg_temp.sign_in(p_user_id uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', p_user_id::text, true),
    set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claims', json_build_object('sub', p_user_id, 'role', 'authenticated')::text, true);
$$;

create function pg_temp.fails(p_sql text)
returns boolean language plpgsql as $$
begin
  execute p_sql;
  return false;
exception when others then
  return true;
end;
$$;

create function pg_temp.board()
returns uuid language sql as $$ select id from public.devices where hardware_uid = 'AO_T100_0001'; $$;

create function pg_temp.check(p_version text default '2.2.1')
returns text language sql as $$
  select c.decision || '/' || c.reason || '/' || c.install_authorized
  from public.check_device_firmware_release('AO_T100_0001', 't100-token', p_version, null, 'addone-dual-ota-v2') c;
$$;

create function pg_temp.report(p_state public.device_firmware_ota_state)
returns void language sql as $$
  select public.report_device_ota_progress('AO_T100_0001', 't100-token', 't100-new', p_state, null, null, '2.2.1');
$$;

-- As if everything so far had happened two days earlier.
create function pg_temp.two_days_later()
returns void language sql as $$
  update public.device_firmware_update_requests set requested_at = requested_at - interval '2 days' where device_id = pg_temp.board();
  update public.device_firmware_ota_events set reported_at = reported_at - interval '2 days' where device_id = pg_temp.board();
$$;

insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't100-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b']) letter;
select id as device_id from public.register_factory_device('AO_T100_0001', 't100-token') \gset
select public.claim_device_for_user(pg_temp.u('a'), 'AO_T100_0001') is not null as claimed \gset
update public.devices set hardware_profile = 't100-profile', firmware_channel = 'beta' where id = :'device_id';

insert into public.firmware_releases (
  release_id, firmware_version, hardware_profile, partition_layout, channel, status, install_policy,
  artifact_url, artifact_sha256, artifact_size_bytes, minimum_partition_layout,
  previous_stable_release_id, allow_downgrade_to_previous_stable
) values
  ('t100-old', '2.2.1', 't100-profile', 'addone-dual-ota-v2', 'beta', 'archived', 'user_triggered',
   'https://example.test/old.bin', repeat('a', 64), 1000, 'addone-dual-ota-v2', null, true),
  ('t100-new', '2.2.2', 't100-profile', 'addone-dual-ota-v2', 'beta', 'active', 'auto_apply',
   'https://example.test/new.bin', repeat('b', 64), 1000, 'addone-dual-ota-v2', 't100-old', true);

select pg_temp.sign_in(pg_temp.u('a'));
savepoint fresh;

-- On without anybody choosing it, and asked again before it began: one request.
select pg_temp.assert(public.get_automatic_updates(pg_temp.board()), 'automatic updates are off for an owner who chose nothing');
select pg_temp.assert(pg_temp.check() = 'install_ready/auto_apply/true', 'first question: ' || pg_temp.check());
select pg_temp.assert(pg_temp.check() = 'install_ready/auto_apply/true', 'the answer got lost and the board asked again: ' || pg_temp.check());
select pg_temp.assert((select count(*) = 1 from public.device_firmware_update_requests where device_id = pg_temp.board()), 'asking twice made two requests');
select pg_temp.report('requested');
select pg_temp.report('downloading');
select pg_temp.assert(pg_temp.check() = 'install_ready/auto_apply/true', 'a restart in the middle: ' || pg_temp.check());
select pg_temp.report('succeeded');
select pg_temp.assert((select status = 'completed' and last_error is null from public.device_firmware_update_requests where device_id = pg_temp.board()), 'the finished update stays open');
select pg_temp.assert(pg_temp.check('2.2.2') = 'none/up_to_date/false', 'after the update: ' || pg_temp.check('2.2.2'));

-- Three tries, a day apart; then only the owner's tap.
rollback to savepoint fresh;
do $$
begin
  for attempt in 1..3 loop
    perform pg_temp.assert(pg_temp.check() = 'install_ready/auto_apply/true', 'try ' || attempt);
    perform pg_temp.report('downloading');
    perform pg_temp.report('failed_download');
    perform pg_temp.assert(pg_temp.check() = 'available/user_confirmation_required/false', 'tried again on the same day: ' || pg_temp.check());
    perform pg_temp.two_days_later();
  end loop;
end;
$$;
select pg_temp.assert(pg_temp.check() = 'available/user_confirmation_required/false', 'a fourth try: ' || pg_temp.check());
select pg_temp.assert(release_id = 't100-new', 'the owner cannot tap Install after the tries') from public.begin_firmware_update(pg_temp.board(), 't100-new');
select pg_temp.assert(pg_temp.check() = 'install_ready/user_request/true', 'the owner''s tap: ' || pg_temp.check());

-- It failed its own check on this board: never again by itself.
rollback to savepoint fresh;
select pg_temp.check();
select pg_temp.report('pending_confirm');
select pg_temp.report('failed_boot');
select pg_temp.report('rolled_back');
select pg_temp.two_days_later();
select pg_temp.assert(pg_temp.check() = 'available/user_confirmation_required/false', 'a release that failed to start is fetched again: ' || pg_temp.check());

-- It only went back, perhaps because somebody unplugged it: that is one try of three.
rollback to savepoint fresh;
do $$
begin
  for attempt in 1..3 loop
    perform pg_temp.assert(pg_temp.check() = 'install_ready/auto_apply/true', 'after going back, try ' || attempt);
    perform pg_temp.report('pending_confirm');
    perform pg_temp.report('rolled_back');
    perform pg_temp.assert(pg_temp.check() = 'available/user_confirmation_required/false', 'after going back, again on the same day');
    perform pg_temp.two_days_later();
  end loop;
end;
$$;
select pg_temp.assert(pg_temp.check() = 'available/user_confirmation_required/false', 'a release that goes back is fetched without end: ' || pg_temp.check());

-- Turned off, and on again.
rollback to savepoint fresh;
set local role authenticated;
select public.set_automatic_updates(:'device_id', false);
select public.set_automatic_updates(:'device_id', false);
reset role;
select pg_temp.assert(not public.get_automatic_updates(pg_temp.board()), 'the choice is not kept');
select pg_temp.assert(pg_temp.check() = 'available/user_confirmation_required/false', 'turned off: ' || pg_temp.check());
select pg_temp.assert(release_id = 't100-new', 'turned off, the owner cannot tap Install') from public.begin_firmware_update(pg_temp.board(), 't100-new');
select public.set_automatic_updates(pg_temp.board(), false);
select pg_temp.assert(pg_temp.check() = 'install_ready/user_request/true', 'turning it off took back the owner''s own tap: ' || pg_temp.check());
rollback to savepoint fresh;
select public.set_automatic_updates(pg_temp.board(), false);
select public.set_automatic_updates(pg_temp.board(), true);
select pg_temp.assert(pg_temp.check() = 'install_ready/auto_apply/true', 'turned on again: ' || pg_temp.check());
-- Allowed, not begun, turned off: taken back. Begun: left to finish.
select public.set_automatic_updates(pg_temp.board(), false);
select pg_temp.assert(pg_temp.check() = 'available/user_confirmation_required/false', 'turned off before it began: ' || pg_temp.check());
select public.set_automatic_updates(pg_temp.board(), true);
select pg_temp.assert(pg_temp.check() = 'install_ready/auto_apply/true', 'a request taken back counts as a try: ' || pg_temp.check());
select pg_temp.report('downloading');
select public.set_automatic_updates(pg_temp.board(), false);
select pg_temp.assert(pg_temp.check() = 'install_ready/auto_apply/true', 'turning it off broke a running update: ' || pg_temp.check());

-- Only for boards that check the signature and have a version we can read, and
-- only for releases meant for it.
rollback to savepoint fresh;
select pg_temp.assert(pg_temp.check('2.2.0') = 'available/user_confirmation_required/false', 'a board without the signature check: ' || pg_temp.check('2.2.0'));
select pg_temp.assert(pg_temp.check('mine') = 'available/user_confirmation_required/false', 'a version nobody can read: ' || pg_temp.check('mine'));
select pg_temp.assert(pg_temp.check('2.2.1-mine.1') = 'none/up_to_date/false', 'an own build: ' || pg_temp.check('2.2.1-mine.1'));
update public.firmware_releases set minimum_app_version = '2.4.0' where release_id = 't100-new';
select pg_temp.assert(pg_temp.check() = 'available/user_confirmation_required/false', 'a release that needs a newer app: ' || pg_temp.check());
update public.firmware_releases set minimum_app_version = null, install_policy = 'user_triggered' where release_id = 't100-new';
select pg_temp.assert(pg_temp.check() = 'available/user_confirmation_required/false', 'a release that waits for a tap: ' || pg_temp.check());
update public.firmware_releases set install_policy = 'auto_apply', rollout_mode = 'allowlist' where release_id = 't100-new';
select pg_temp.assert(pg_temp.check() = 'none/not_in_rollout/false', 'a board outside the rollout: ' || pg_temp.check());

-- Stopped after the board was allowed, before it began.
rollback to savepoint fresh;
select pg_temp.check();
update public.firmware_releases set rollout_mode = 'allowlist' where release_id = 't100-new';
select pg_temp.assert(pg_temp.check() = 'blocked/not_in_rollout/false', 'a stopped release: ' || pg_temp.check());

-- A board that never reports an end, silent or stuck in the middle: three tries, too.
do $$
declare
  is_stuck boolean;
begin
  foreach is_stuck in array array[false, true] loop
    delete from public.device_firmware_update_requests where device_id = pg_temp.board();
    delete from public.device_firmware_ota_statuses where device_id = pg_temp.board();
    update public.firmware_releases set rollout_mode = 'all' where release_id = 't100-new';
    for attempt in 1..3 loop
      perform pg_temp.assert(pg_temp.check() = 'install_ready/auto_apply/true', 'no end, try ' || attempt || ': ' || pg_temp.check());
      if is_stuck then
        perform pg_temp.report('downloading');
      end if;
      perform pg_temp.assert(pg_temp.check() = 'install_ready/auto_apply/true', 'no end, the same day');
      perform pg_temp.assert((select count(*) = attempt from public.device_firmware_update_requests where device_id = pg_temp.board()), 'no end, tries counted wrong at ' || attempt);
      perform pg_temp.two_days_later();
    end loop;
    perform pg_temp.assert(pg_temp.check() = 'available/user_confirmation_required/false', 'without an end it installs for ever: ' || pg_temp.check());
    perform pg_temp.assert(not exists (select 1 from public.device_firmware_update_requests where device_id = pg_temp.board() and status = 'requested'), 'a try without an end stays open');
  end loop;
end;
$$;
rollback to savepoint fresh;

-- Changed to wait for a tap, or for an app, after the board was allowed: taken
-- back if it hasn't begun, left to finish if it has. An owner's tap stays.
do $$
declare
  change text;
begin
  foreach change in array array['install_policy = ''user_triggered''', 'minimum_app_version = ''2.4.0'''] loop
    delete from public.device_firmware_update_requests where device_id = pg_temp.board();
    delete from public.device_firmware_ota_statuses where device_id = pg_temp.board();
    update public.firmware_releases set rollout_mode = 'all', install_policy = 'auto_apply', minimum_app_version = null where release_id = 't100-new';
    perform pg_temp.assert(pg_temp.check() = 'install_ready/auto_apply/true', change || ', before');
    execute 'update public.firmware_releases set ' || change || ' where release_id = ''t100-new''';
    perform pg_temp.assert(pg_temp.check() = 'available/user_confirmation_required/false', change || ', not begun: ' || pg_temp.check());
    perform pg_temp.assert((select status = 'cancelled' from public.device_firmware_update_requests where device_id = pg_temp.board()), change || ', the request stays open');

    update public.firmware_releases set install_policy = 'auto_apply', minimum_app_version = null where release_id = 't100-new';
    perform pg_temp.assert(pg_temp.check() = 'install_ready/auto_apply/true', change || ', allowed again');
    perform pg_temp.report('downloading');
    execute 'update public.firmware_releases set ' || change || ' where release_id = ''t100-new''';
    perform pg_temp.assert(pg_temp.check() = 'install_ready/auto_apply/true', change || ', begun: ' || pg_temp.check());
  end loop;
end;
$$;
rollback to savepoint fresh;
update public.firmware_releases set install_policy = 'user_triggered' where release_id = 't100-new';
select pg_temp.assert(release_id = 't100-new', 'the owner cannot tap Install') from public.begin_firmware_update(pg_temp.board(), 't100-new');
select pg_temp.assert(pg_temp.check() = 'install_ready/user_request/true', 'the owner''s tap on a release that waits for it: ' || pg_temp.check());

-- The small file, for a board with large slots: only with a tap.
rollback to savepoint fresh;
update public.firmware_releases set partition_layout = 'addone-dual-ota-v1', minimum_partition_layout = 'addone-dual-ota-v1' where release_id = 't100-new';
select pg_temp.assert(pg_temp.check() = 'available/user_confirmation_required/false', 'a board with large slots takes the small file by itself: ' || pg_temp.check());

-- The next owner starts with it on.
rollback to savepoint fresh;
select public.set_automatic_updates(pg_temp.board(), false);
update public.device_memberships set status = 'revoked' where device_id = pg_temp.board() and user_id = pg_temp.u('a');
insert into public.device_memberships (device_id, user_id, role, status) values (pg_temp.board(), pg_temp.u('b'), 'owner', 'approved');
select pg_temp.assert(pg_temp.check() = 'install_ready/auto_apply/true', 'a new owner inherits the choice: ' || pg_temp.check());

-- Nobody else reads or changes it.
rollback to savepoint fresh;
select pg_temp.sign_in(pg_temp.u('b'));
set local role authenticated;
select pg_temp.assert(pg_temp.fails(format('select public.get_automatic_updates(%L)', :'device_id')), 'a stranger can read the choice');
select pg_temp.assert(pg_temp.fails(format('select public.set_automatic_updates(%L, false)', :'device_id')), 'a stranger can change the choice');
select pg_temp.assert(pg_temp.fails('select * from public.automatic_update_opt_outs'), 'the table is open');
select pg_temp.assert(pg_temp.fails(format('select public.start_automatic_firmware_update(%L, %L, %L)', :'device_id', 't100-new', '2.2.1')), 'an app can start an automatic update');
reset role;
set local role anon;
select pg_temp.assert(pg_temp.fails(format('select public.set_automatic_updates(%L, false)', :'device_id')), 'somebody without an account can change the choice');
reset role;

rollback;
