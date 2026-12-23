-- Fewer requests per board (20261222100200).
--
-- Fails if: a poll does not carry the idle wait or the setting does not
-- change it; a batched presence report skips a token check, or one bad report
-- stops the others; a broker login change leaves the version unchanged; or
-- anyone but the gateway can call the new functions.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.reports(variadic p_pairs text[])
returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object(
    'p_hardware_uid', p_pairs[i], 'p_device_auth_token', p_pairs[i + 1],
    'p_firmware_version', '2.0.0', 'p_hardware_profile', null, 'p_last_sync_at', null))
  from generate_series(1, array_length(p_pairs, 1), 2) i;
$$;

select id as dev_a from public.register_factory_device('AO_T74_000A', 't74-token-a') \gset
select id as dev_b from public.register_factory_device('AO_T74_000B', 't74-token-b') \gset

-- 1. The idle wait.
set local role anon;
select count(*) as pulled from public.pull_device_commands('AO_T74_000A', 't74-token-a') \gset
reset role;
select pg_temp.assert(
  current_setting('response.headers', true)::jsonb = '[{"Retry-After": "50"}]',
  'a poll does not carry the default wait: ' || coalesce(current_setting('response.headers', true), 'nothing'));

update public.device_identity_settings set idle_poll_seconds = 300;
set local role anon;
select count(*) as pulled from public.pull_device_commands('AO_T74_000A', 't74-token-a') \gset
reset role;
select pg_temp.assert(
  current_setting('response.headers', true)::jsonb = '[{"Retry-After": "300"}]',
  'the setting does not change the wait');

do $$
begin
  update public.device_identity_settings set idle_poll_seconds = 1;
  raise exception 'SECURITY TEST FAILED: a wait below 5 seconds was accepted';
exception when check_violation then null;
end;
$$;

-- 2. Presence in one call.
update public.devices set last_seen_at = now() - interval '1 day', firmware_version = '1.0.0'
where id in (:'dev_a', :'dev_b');
set local role service_role;
select public.device_presence_batch(pg_temp.reports(
  'AO_T74_000A', 'wrong-token', 'AO_T74_NONE', 'x', 'AO_T74_000B', 't74-token-b')) as refused \gset
reset role;
select pg_temp.assert(:'refused'::text[] @> array['AO_T74_000A', 'AO_T74_NONE'] and cardinality(:'refused'::text[]) = 2,
  'the refused list is wrong: ' || :'refused');
select pg_temp.assert(
  (select last_seen_at < now() - interval '1 hour' and firmware_version = '1.0.0' from public.devices where id = :'dev_a'),
  'a wrong token updated the board');
select pg_temp.assert(
  (select last_seen_at = now() and firmware_version = '2.0.0' from public.devices where id = :'dev_b'),
  'a good report after bad ones was lost');

do $$
begin
  perform public.device_presence_batch('{}');
  raise exception 'SECURITY TEST FAILED: a batch that is not an array was accepted';
exception when raise_exception then
  if sqlerrm like 'SECURITY TEST FAILED%' then raise; end if;
end;
$$;

-- 3. The broker login version.
select public.broker_credential_version() as v0 \gset
insert into public.device_mqtt_credentials (device_id, mqtt_username, mqtt_password) values (:'dev_a', 't74-user', 'test-one');
select public.broker_credential_version() as v1 \gset
update public.device_mqtt_credentials set mqtt_password = 'test-two' where device_id = :'dev_a';
select public.broker_credential_version() as v2 \gset
select pg_temp.assert(:'v0' <> :'v1' and :'v1' <> :'v2', 'a new login or password did not change the version');
select pg_temp.assert(:'v2' = public.broker_credential_version(), 'the version changes on its own');
delete from public.device_mqtt_credentials where device_id = :'dev_a';
select pg_temp.assert(:'v0' = public.broker_credential_version(), 'a revoked login did not change the version');

-- Service role only.
select pg_temp.assert(
  not has_function_privilege(roles.name, functions.signature, 'execute'),
  roles.name || ' can call ' || functions.signature)
from (values ('anon'), ('authenticated')) roles(name),
     (values ('public.device_presence_batch(jsonb)'), ('public.broker_credential_version()')) functions(signature);

rollback;
