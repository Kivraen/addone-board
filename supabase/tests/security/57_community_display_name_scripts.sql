-- Community second review, original finding 6. Display names: the second
-- review's wrongly refused names pass, and its bypasses fail.
--
-- Passes now (were refused or must stay allowed): names in one script per
-- word, Persian with ZWNJ inside the word, Malayalam with ZWJ, an emoji
-- with U+FE0F, bilingual names (Latin and Greek or Cyrillic words), the
-- micro sign, Serbian in both alphabets, a Cyrillic stress mark.
-- Fails now (were allowed): the denylist is checked after folding accents,
-- dotless i, long s, stroked letters and small capitals.
-- Still refused: a word mixing alphabets, letter spacing around the
-- denylist, a joiner or U+FE0F anywhere but where those scripts use them.
--
-- Fails if: any name in the first list is refused or any name in the second
-- is allowed.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.verdict(p_name text)
returns text language plpgsql as $$
begin
  perform public.community_clean_display_name(p_name);
  return 'allowed';
exception when sqlstate '22023' then
  return 'refused';
end;
$$;

create temp table names (label text, name text, expected text);
insert into names values
  -- One script, or one script per word.
  ('cyrillic', 'Анна Ковальчук', 'allowed'),
  ('greek', 'Γιώργος Παπαδόπουλος', 'allowed'),
  ('armenian', 'Արամ Խաչատրյան', 'allowed'),
  ('arabic', 'محمد علي', 'allowed'),
  ('persian_zwnj', 'زین' || chr(8204) || 'العابدین', 'allowed'),
  ('cjk', '王小明', 'allowed'),
  ('japanese', '山田 太郎', 'allowed'),
  ('hindi', 'अनिल कुमार', 'allowed'),
  ('hindi_zwj', 'क्' || chr(8205) || 'ष', 'allowed'),
  ('malayalam_zwj', 'ഷാന്' || chr(8205), 'allowed'),
  ('vietnamese', 'Nguyễn Văn An', 'allowed'),
  ('accented', 'Zoë Ågren-Łukasz', 'allowed'),
  ('georgian', 'ნინო', 'allowed'),
  ('emoji_vs16', 'Anna ' || chr(10084) || chr(65039), 'allowed'),
  ('emoji_plain', 'Anna ' || chr(128512), 'allowed'),
  ('bilingual_latin_greek', 'Maria Παπαδοπούλου', 'allowed'),
  ('bilingual_latin_cyr', 'Ivan Иванов', 'allowed'),
  ('micro_sign', 'Dr. µ Müller', 'allowed'),
  ('serbian_latin_cyr', 'Đorđe Ђорђе', 'allowed'),
  ('combining_cyr_stress', 'Ива' || chr(769) || 'н', 'allowed'),
  ('kazakh', 'Әлия', 'allowed'),
  ('plain', 'Olena K.', 'allowed'),
  -- Bypasses of the denylist (addoneofficial, addonesupport, ...).
  ('bypass_dotless_i', 'AddOne Offıcial', 'refused'),
  ('bypass_accent', 'AddÓne Support', 'refused'),
  ('bypass_accents_combining', 'Ad' || chr(769) || 'dOne Support', 'refused'),
  ('bypass_smallcap', 'ᴀddone official', 'refused'),
  ('bypass_smallcaps_all', 'ᴀᴅᴅᴏɴᴇ ꜱᴜᴘᴘᴏʀᴛ', 'refused'),
  ('bypass_long_s', 'AddOne ſupport', 'refused'),
  ('bypass_cyr_letter', 'AddOne Ѕtaff', 'refused'),
  ('bypass_dstroke_admin', 'AddOne Ađmin', 'refused'),
  ('bypass_ostroke', 'AddØne Team', 'refused'),
  ('bypass_cherokee_only', 'ᎪᎠᎠᎾNE', 'refused'),
  ('bypass_space', 'A d d O n e S u p p o r t', 'refused'),
  ('bypass_fullwidth', 'ＡｄｄＯｎｅ Ｏｆｆｉｃｉａｌ', 'refused'),
  ('control_ref', 'AddOne Official', 'refused'),
  -- Mixed alphabets inside one word.
  ('mixed_word_cyr', 'Аnna', 'refused'),
  ('mixed_word_greek', 'Μaria', 'refused'),
  -- Joiners and variation selectors out of place.
  ('zwnj_latin', 'An' || chr(8204) || 'na', 'refused'),
  ('zwj_start', chr(8205) || 'Anna', 'refused'),
  ('zwj_after_space', 'Anna ' || chr(8205) || 'ഷ', 'refused'),
  ('zwnj_twice', 'زین' || chr(8204) || chr(8204) || 'العابدین', 'refused'),
  ('zwj_before_latin', 'ഷ' || chr(8205) || 'A', 'refused'),
  ('vs16_after_letter', 'Anna' || chr(65039), 'refused'),
  ('vs15', 'Anna ' || chr(10084) || chr(65038), 'refused'),
  ('zero_width_space', 'An' || chr(8203) || 'na', 'refused'),
  ('bidi_override', chr(8238) || 'Anna', 'refused');

select coalesce(string_agg(label || '=' || pg_temp.verdict(name), ', ' order by label) filter (where pg_temp.verdict(name) <> expected), '') as wrong
from names \gset
select pg_temp.assert(:'wrong' = '', 'display names judged wrongly: ' || :'wrong');

-- The fold itself.
select pg_temp.assert(
  public.community_name_skeleton('AddOne Offıcial') = public.community_name_skeleton('addoneofficial')
  and public.community_name_skeleton('ᴀᴅᴅᴏɴᴇ') = public.community_name_skeleton('addone')
  and public.community_name_skeleton('AddÓne') = public.community_name_skeleton('addone')
  and public.community_name_fold('Łukasz ſ Ђ') = 'lukasz s ђ',
  'the fold before the denylist is wrong');

-- The same rules through join_community, and a stored name is the cleaned
-- one.
insert into auth.users (id, email, aud, role) values
  ('57000000-0000-4000-8000-00000000000a', 't57-a@example.test', 'authenticated', 'authenticated');
select set_config('request.jwt.claim.sub', '57000000-0000-4000-8000-00000000000a', true) is not null as s1,
       set_config('request.jwt.claims', '{"sub":"57000000-0000-4000-8000-00000000000a","role":"authenticated"}', true) is not null as s2 \gset
set local role authenticated;
select public.join_community('t57_a', 'AddOne Offıcial', true) ->> 'status' as j_bypass \gset
select public.join_community('t57_a', 'زین' || chr(8204) || 'العابدین', true) ->> 'display_name' as j_persian \gset
reset role;
select pg_temp.assert(:'j_bypass' = 'display_name_unavailable', 'join_community accepted a folded impersonation name: ' || :'j_bypass');
select pg_temp.assert(:'j_persian' = 'زین' || chr(8204) || 'العابدین', 'join_community did not keep a Persian name with ZWNJ: ' || :'j_persian');

rollback;
