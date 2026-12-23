begin;

-- R2 (board identity), Phase A: proof helpers (scheme hmac-sha256-v1).
-- Design section 2, "Definitions" and "Encoding rules". Shared vectors:
-- firmware/test/vectors/identity_proof_v1.json.
--
--   K          = HMAC-SHA256(root, "addone/cloud-proof/v1/" + env)   (board only)
--   uid        = "AK_" + UPPERHEX(first 12 bytes of SHA-256("addone-uid-v1" LF || K))
--   claim_msg  = "addone-claim-v1" LF hardware_uid LF claim_token LF token_hash LF reset_epoch
--   token_hash = lowerhex(SHA-256(device_auth_token))
--   proof      = lowerhex(HMAC-SHA256(K, claim_msg))
--
-- Input is rejected, never trimmed or repaired. None of these functions
-- raises with an argument value, and none returns a key or an expected proof.

-- A value as sent by the board: printable ASCII, at most 256 characters, no
-- leading or trailing space, no control character.
create or replace function public.device_identity_clean_token(p_value text)
returns boolean
language sql
immutable
security definer
set search_path = public
as $$
  select p_value is not null
    and length(p_value) between 1 and 256
    and p_value ~ '^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$';
$$;

create or replace function public.device_identity_uid_is_wellformed(p_hardware_uid text)
returns boolean
language sql
immutable
security definer
set search_path = public
as $$
  select p_hardware_uid is not null and p_hardware_uid ~ '^[A-Z0-9_]{6,40}$';
$$;

-- The 27-character ID a self-built board derives from its key.
create or replace function public.device_identity_uid_is_fingerprint_form(p_hardware_uid text)
returns boolean
language sql
immutable
security definer
set search_path = public
as $$
  select p_hardware_uid is not null and p_hardware_uid ~ '^AK_[0-9A-F]{24}$';
$$;

-- 64 lower-case hex characters to 32 bytes; null for anything else.
create or replace function public.device_identity_key_from_hex(p_hex text)
returns bytea
language sql
immutable
security definer
set search_path = public
as $$
  select case
    when p_hex is not null and p_hex ~ '^[0-9a-f]{64}$' then decode(p_hex, 'hex')
    else null
  end;
$$;

create or replace function public.device_identity_uid_for_key(p_proof_key bytea)
returns text
language sql
immutable
security definer
set search_path = public
as $$
  select case
    when p_proof_key is null or octet_length(p_proof_key) <> 32 then null
    else 'AK_' || upper(encode(substr(
      extensions.digest(convert_to('addone-uid-v1', 'UTF8') || '\x0a'::bytea || p_proof_key, 'sha256'),
      1,
      12
    ), 'hex'))
  end;
$$;

-- The exact message the board signs, or null if any part breaks the rules.
create or replace function public.device_claim_message(
  p_hardware_uid text,
  p_claim_token text,
  p_device_auth_token text,
  p_reset_epoch bigint
)
returns text
language plpgsql
immutable
security definer
set search_path = public
as $$
begin
  if not public.device_identity_uid_is_wellformed(p_hardware_uid)
     or not public.device_identity_clean_token(p_claim_token)
     or not public.device_identity_clean_token(p_device_auth_token)
     or p_reset_epoch is null
     or p_reset_epoch < 0
     or p_reset_epoch > 4294967295 then
    return null;
  end if;

  return 'addone-claim-v1' || chr(10)
    || p_hardware_uid || chr(10)
    || p_claim_token || chr(10)
    || encode(extensions.digest(convert_to(p_device_auth_token, 'UTF8'), 'sha256'), 'hex') || chr(10)
    || p_reset_epoch::text;
exception
  when others then
    return null;
end;
$$;

create or replace function public.device_claim_proof_is_valid(
  p_proof_key bytea,
  p_hardware_uid text,
  p_claim_token text,
  p_device_auth_token text,
  p_reset_epoch bigint,
  p_proof text
)
returns boolean
language plpgsql
immutable
security definer
set search_path = public
as $$
declare
  claim_msg text;
  expected bytea;
  supplied bytea;
  difference integer := 0;
  byte_index integer;
begin
  if p_proof_key is null or octet_length(p_proof_key) <> 32 then
    return false;
  end if;

  if p_proof is null or p_proof !~ '^[0-9a-f]{64}$' then
    return false;
  end if;

  claim_msg := public.device_claim_message(p_hardware_uid, p_claim_token, p_device_auth_token, p_reset_epoch);
  if claim_msg is null then
    return false;
  end if;

  expected := extensions.hmac(convert_to(claim_msg, 'UTF8'), p_proof_key, 'sha256');
  supplied := decode(p_proof, 'hex');

  if octet_length(expected) <> 32 or octet_length(supplied) <> 32 then
    return false;
  end if;

  -- Every byte is compared; no early exit.
  for byte_index in 0..31 loop
    difference := difference | (get_byte(expected, byte_index) # get_byte(supplied, byte_index));
  end loop;

  return difference = 0;
exception
  when others then
    return false;
end;
$$;

-- For the dev-only debug field on identity_proof_invalid: a hash of the
-- message the server checked, so a firmware developer can compare encodings.
create or replace function public.device_claim_message_sha256(
  p_hardware_uid text,
  p_claim_token text,
  p_device_auth_token text,
  p_reset_epoch bigint
)
returns text
language plpgsql
immutable
security definer
set search_path = public
as $$
declare
  claim_msg text := public.device_claim_message(p_hardware_uid, p_claim_token, p_device_auth_token, p_reset_epoch);
begin
  if claim_msg is null then
    return null;
  end if;
  return encode(extensions.digest(convert_to(claim_msg, 'UTF8'), 'sha256'), 'hex');
exception
  when others then
    return null;
end;
$$;

revoke all on function public.device_identity_clean_token(text) from public, anon, authenticated, service_role;
revoke all on function public.device_identity_uid_is_wellformed(text) from public, anon, authenticated, service_role;
revoke all on function public.device_identity_uid_is_fingerprint_form(text) from public, anon, authenticated, service_role;
revoke all on function public.device_identity_key_from_hex(text) from public, anon, authenticated, service_role;
revoke all on function public.device_identity_uid_for_key(bytea) from public, anon, authenticated, service_role;
revoke all on function public.device_claim_message(text, text, text, bigint) from public, anon, authenticated, service_role;
revoke all on function public.device_claim_proof_is_valid(bytea, text, text, text, bigint, text) from public, anon, authenticated, service_role;
revoke all on function public.device_claim_message_sha256(text, text, text, bigint) from public, anon, authenticated, service_role;

commit;
