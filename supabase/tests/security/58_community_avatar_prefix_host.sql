-- Community second review (config). community_settings.avatar_public_url_prefix
-- accepts only this project's own storage host: a Supabase project host
-- (20 lower-case letters and digits, .supabase.co), or the custom domain
-- named on purpose in avatar_custom_domain. Checked when the setting is
-- saved.
--
-- Fails if: any other host, http, a port, a project ref of the wrong length,
-- a deeper host under supabase.co, upper case, another bucket or path, or a
-- custom-domain prefix without (or not matching) avatar_custom_domain is
-- saved; or the project host or the allowlisted custom domain is refused.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.try_prefix(p_domain text, p_prefix text)
returns text language plpgsql as $$
begin
  update public.community_settings set avatar_custom_domain = null, avatar_public_url_prefix = null;
  update public.community_settings set avatar_custom_domain = p_domain;
  update public.community_settings set avatar_public_url_prefix = p_prefix;
  return 'saved';
exception when check_violation then
  return 'refused';
end;
$$;

create temp table cases (label text, domain text, prefix text, expected text);
insert into cases values
  ('project_host', null, 'https://abcdefghij0123456789.supabase.co/storage/v1/object/public/profile-avatars/', 'saved'),
  ('custom_domain', 'img.addone.example', 'https://img.addone.example/storage/v1/object/public/profile-avatars/', 'saved'),
  ('any_host', null, 'https://evil.example/storage/v1/object/public/profile-avatars/', 'refused'),
  ('custom_without_setting', null, 'https://img.addone.example/storage/v1/object/public/profile-avatars/', 'refused'),
  ('custom_other_host', 'img.addone.example', 'https://evil.example/storage/v1/object/public/profile-avatars/', 'refused'),
  ('http', null, 'http://abcdefghij0123456789.supabase.co/storage/v1/object/public/profile-avatars/', 'refused'),
  ('port', null, 'https://abcdefghij0123456789.supabase.co:8443/storage/v1/object/public/profile-avatars/', 'refused'),
  ('short_ref', null, 'https://testref.supabase.co/storage/v1/object/public/profile-avatars/', 'refused'),
  ('deeper_host', null, 'https://evil.abcdefghij0123456789.supabase.co/storage/v1/object/public/profile-avatars/', 'refused'),
  ('lookalike_domain', null, 'https://abcdefghij0123456789.supabase.co.evil.example/storage/v1/object/public/profile-avatars/', 'refused'),
  ('upper_case', null, 'https://ABCDEFGHIJ0123456789.supabase.co/storage/v1/object/public/profile-avatars/', 'refused'),
  ('other_bucket', null, 'https://abcdefghij0123456789.supabase.co/storage/v1/object/public/other/', 'refused'),
  ('no_trailing_slash', null, 'https://abcdefghij0123456789.supabase.co/storage/v1/object/public/profile-avatars', 'refused'),
  ('custom_domain_bad', 'evil.example/x', 'https://evil.example/x/storage/v1/object/public/profile-avatars/', 'refused'),
  ('custom_domain_userinfo', 'user@evil.example', 'https://user@evil.example/storage/v1/object/public/profile-avatars/', 'refused');

select coalesce(string_agg(label || '=' || pg_temp.try_prefix(domain, prefix), ', ' order by label)
  filter (where pg_temp.try_prefix(domain, prefix) <> expected), '') as wrong
from cases \gset
select pg_temp.assert(:'wrong' = '', 'avatar prefix settings judged wrongly: ' || :'wrong');

-- With the project host set, the person's own URL is shown and nothing else.
update public.community_settings set avatar_custom_domain = null,
  avatar_public_url_prefix = 'https://abcdefghij0123456789.supabase.co/storage/v1/object/public/profile-avatars/';
select pg_temp.assert(
  public.community_avatar_url('58000000-0000-4000-8000-00000000000a',
    'https://abcdefghij0123456789.supabase.co/storage/v1/object/public/profile-avatars/58000000-0000-4000-8000-00000000000a/avatar?v=1')
    is not null
  and public.community_avatar_url('58000000-0000-4000-8000-00000000000a',
    'https://evil.example/storage/v1/object/public/profile-avatars/58000000-0000-4000-8000-00000000000a/avatar') is null,
  'community_avatar_url with the project host is wrong');

rollback;
