-- Optional emails (20261224125000).
--
-- Fails if: a new account gets optional emails without asking, by any of the ways a
-- row is made (the insert of apps 1.1.0 to 2.1.0, the first habit, the page behind an
-- email link); a first habit queues an email; turning them on does not work; a row
-- from before changes.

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
returns uuid language sql immutable as $$ select ('99000000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

create function pg_temp.sign_in(p_user_id uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', p_user_id::text, true),
    set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claims', json_build_object('sub', p_user_id, 'role', 'authenticated')::text, true);
$$;

create function pg_temp.all_off(p_letter text)
returns boolean language sql as $$
  select not (all_non_service_email_enabled or board_progress_enabled or habit_coaching_enabled or product_news_enabled)
  from public.email_preferences where user_id = pg_temp.u(p_letter);
$$;

insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't99-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b', 'c', 'd']) letter;

-- The insert of the apps, word for word: user and source only.
select pg_temp.sign_in(pg_temp.u('a'));
set local role authenticated;
insert into public.email_preferences (source, user_id) values ('default_on_signup', pg_temp.u('a'));
reset role;
select pg_temp.assert(pg_temp.all_off('a'), 'opening the page in the app turns optional emails on');

-- The first habit.
select id as dev from public.register_factory_device('AO_T99_0001', 't99-token') \gset
select public.claim_device_for_user(pg_temp.u('b'), 'AO_T99_0001') is not null as claimed \gset
select pg_temp.sign_in(pg_temp.u('b'));
set local role authenticated;
select public.mark_first_habit_created_for_email_lifecycle(:'dev', current_date, 1) ->> 'reason' as reason \gset
reset role;
select pg_temp.assert(pg_temp.all_off('b') and :'reason' = 'preference_disabled', 'the first habit turns optional emails on: ' || :'reason');
select pg_temp.assert(not exists (select 1 from public.email_outbox where user_id = pg_temp.u('b')), 'an email waits for someone who asked for none');

-- The page behind an email link.
set local role service_role;
insert into public.email_preferences (source, user_id) values ('email_preferences_token', pg_temp.u('c'));
reset role;
select pg_temp.assert(pg_temp.all_off('c'), 'the page behind an email link turns optional emails on');

-- Turning them on, and a row from before.
select pg_temp.sign_in(pg_temp.u('b'));
set local role authenticated;
select (public.save_email_preferences_from_app(true, true, false, false)).board_progress_enabled as turned_on \gset
reset role;
select pg_temp.assert(:'turned_on', 'optional emails can''t be turned on');
insert into public.email_preferences (user_id, all_non_service_email_enabled, board_progress_enabled, habit_coaching_enabled, product_news_enabled)
values (pg_temp.u('d'), true, true, true, true);
select pg_temp.sign_in(pg_temp.u('d'));
set local role authenticated;
insert into public.email_preferences (source, user_id) values ('default_on_signup', pg_temp.u('d')) on conflict (user_id) do nothing;
reset role;
select pg_temp.assert(not pg_temp.all_off('d'), 'a choice from before was changed');

rollback;
