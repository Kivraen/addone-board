-- A board that gets a new owner brings no commands along (20261231110000).
--
-- Fails if: a new owner can read what the owner before, or their friends, sent
-- to the board, a claim that doesn't change the owner deletes commands, or
-- somebody who takes their own board back loses what they sent.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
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

create function pg_temp.sign_in(p_user uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user is null then 'service_role' else 'authenticated' end, true),
    set_config('request.jwt.claims', case when p_user is null then '{"role":"service_role"}'
      else jsonb_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
$$;

\set old '10900000-0000-4000-8000-000000000001'
\set new '10900000-0000-4000-8000-000000000002'
insert into auth.users (id, email) values (:'old', 't109-old@example.invalid'), (:'new', 't109-new@example.invalid');
select id as device from public.register_factory_device('AO_T109_0001', 't109-token') \gset
select public.claim_device_for_user(:'old', 'AO_T109_0001') is not null as claimed \gset

insert into public.device_commands (device_id, kind, payload, status, request_key, requested_by_user_id, requested_at) values
  (:'device', 'play_friend_celebration', '{"board_days": []}', 'applied', 't109-flash', null, now() - interval '1 hour'),
  (:'device', 'apply_board_art', '{"piece": "my-drawing", "data": "x"}', 'applied', 't109-art', :'old', now() - interval '1 hour');
create function pg_temp.keys(p_user uuid)
returns text language plpgsql as $$
declare
  seen text;
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  select coalesce(string_agg(request_key, ',' order by request_key), '') into seen from public.device_commands where request_key like 't109-%';
  reset role;
  return seen;
end;
$$;

-- The same owner again: nothing goes.
select public.claim_device_for_user(:'old', 'AO_T109_0001') is not null as claimed \gset
select pg_temp.assert(pg_temp.keys(:'old') = 't109-art,t109-flash', 'the owner cannot read their commands');

-- Removed and taken back: their own drawing stays.
select public.finalize_device_account_removal(:'device') is not null as removed \gset
select public.claim_device_for_user(:'old', 'AO_T109_0001') is not null as claimed \gset
select pg_temp.assert(pg_temp.keys(:'old') = 't109-art', 'after taking it back: ' || pg_temp.keys(:'old'));

select public.finalize_device_account_removal(:'device') is not null as removed \gset
insert into public.device_commands (device_id, kind, payload, status, request_key, requested_at) values (:'device', 'play_friend_celebration', '{}', 'queued', 't109-late', now() - interval '1 minute');
select public.claim_device_for_user(:'new', 'AO_T109_0001') is not null as claimed \gset
select pg_temp.assert(pg_temp.keys(:'new') = '', 'the new owner reads: ' || pg_temp.keys(:'new'));
select pg_temp.assert((select count(*) = 0 from public.device_commands where device_id = :'device' and requested_at < now()), 'old commands are still there');

rollback;
