-- R2 design test 09 (file 10). The server's proof helpers reproduce the shared
-- vectors in firmware/test/vectors/identity_proof_v1.json (also checked by
-- tests/board-identity-vectors.test.mjs) and reject the malformed cases.
-- The values below are copied from that file; regenerate both together.
--
-- Fails if: the helpers do not exist (before 20261213101000), derive a
-- different ID, accept a malformed value, or trim instead of rejecting.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

-- Fingerprint IDs for prod and dev.
select pg_temp.assert(
  public.device_identity_uid_for_key(decode('e93fa665cadd361c951ee327b6daf3d52b65af02d21d86322c385c6650da5a8a', 'hex')) = 'AK_97D32912D195EDB9315B1824',
  'prod ID does not match the vector'
);
select pg_temp.assert(
  public.device_identity_uid_for_key(decode('269538693d29edb6fdd7b957a4a40443bdc905698b85c0ba6a9372586836246a', 'hex')) = 'AK_F72C5F6C3914EC0B70AF9B70',
  'dev ID does not match the vector'
);
select pg_temp.assert(public.device_identity_uid_for_key(decode('00', 'hex')) is null, 'a short key produced an ID');
select pg_temp.assert(public.device_identity_uid_for_key(null) is null, 'a null key produced an ID');

-- The token hash matches hash_claim_token.
select pg_temp.assert(public.hash_claim_token('9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b') = '784d8986fe490c3a80e40f8382811bed14eb6fcbc1f226cfcc96234c74675d2d', 'token hash differs from the vector');


-- Reset counter 0.
select pg_temp.assert(
  public.device_claim_message('AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 0)
    = 'addone-claim-v1' || chr(10) || 'AK_97D32912D195EDB9315B1824' || chr(10) || '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d' || chr(10) || '784d8986fe490c3a80e40f8382811bed14eb6fcbc1f226cfcc96234c74675d2d' || chr(10) || '0',
  'claim message differs from the vector for counter 0'
);
select pg_temp.assert(
  public.device_claim_message_sha256('AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 0)
    = '6f7f15066608d23c621274e20170287a65300f6f137a2ef594d5bb43deaadba6',
  'claim message hash differs from the vector for counter 0'
);
select pg_temp.assert(
  public.device_claim_proof_is_valid(decode('e93fa665cadd361c951ee327b6daf3d52b65af02d21d86322c385c6650da5a8a', 'hex'), 'AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 0, '80942ba0ac512753ab559b1ea787658fce7f41bd6815050b5e2ccafaac3fb048'),
  'the vector proof for counter 0 is not accepted'
);
select pg_temp.assert(
  not public.device_claim_proof_is_valid(decode('269538693d29edb6fdd7b957a4a40443bdc905698b85c0ba6a9372586836246a', 'hex'), 'AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 0, '80942ba0ac512753ab559b1ea787658fce7f41bd6815050b5e2ccafaac3fb048'),
  'the dev key proves a prod claim (counter 0)'
);

-- Reset counter 1.
select pg_temp.assert(
  public.device_claim_message('AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 1)
    = 'addone-claim-v1' || chr(10) || 'AK_97D32912D195EDB9315B1824' || chr(10) || '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d' || chr(10) || '784d8986fe490c3a80e40f8382811bed14eb6fcbc1f226cfcc96234c74675d2d' || chr(10) || '1',
  'claim message differs from the vector for counter 1'
);
select pg_temp.assert(
  public.device_claim_message_sha256('AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 1)
    = '883c11b647d7a0296422576df8536abde797d7c4746a970e8e8bec9d024ecdb5',
  'claim message hash differs from the vector for counter 1'
);
select pg_temp.assert(
  public.device_claim_proof_is_valid(decode('e93fa665cadd361c951ee327b6daf3d52b65af02d21d86322c385c6650da5a8a', 'hex'), 'AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 1, '31691841ac2ce2f4e872d15d47d76fdb5e5e73264e8ebd68559503fb47dfb252'),
  'the vector proof for counter 1 is not accepted'
);
select pg_temp.assert(
  not public.device_claim_proof_is_valid(decode('269538693d29edb6fdd7b957a4a40443bdc905698b85c0ba6a9372586836246a', 'hex'), 'AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 1, '31691841ac2ce2f4e872d15d47d76fdb5e5e73264e8ebd68559503fb47dfb252'),
  'the dev key proves a prod claim (counter 1)'
);

-- Reset counter 4294967295.
select pg_temp.assert(
  public.device_claim_message('AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 4294967295)
    = 'addone-claim-v1' || chr(10) || 'AK_97D32912D195EDB9315B1824' || chr(10) || '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d' || chr(10) || '784d8986fe490c3a80e40f8382811bed14eb6fcbc1f226cfcc96234c74675d2d' || chr(10) || '4294967295',
  'claim message differs from the vector for counter 4294967295'
);
select pg_temp.assert(
  public.device_claim_message_sha256('AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 4294967295)
    = '530f32928d2e0b2ab8e039c20291f1497f505766a0c5f6fbb4d75a45c0217b6a',
  'claim message hash differs from the vector for counter 4294967295'
);
select pg_temp.assert(
  public.device_claim_proof_is_valid(decode('e93fa665cadd361c951ee327b6daf3d52b65af02d21d86322c385c6650da5a8a', 'hex'), 'AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 4294967295, '2b7cf5f1c530367939f99509fc91aa92cc4107b715d43f016516ff773415bd99'),
  'the vector proof for counter 4294967295 is not accepted'
);
select pg_temp.assert(
  not public.device_claim_proof_is_valid(decode('269538693d29edb6fdd7b957a4a40443bdc905698b85c0ba6a9372586836246a', 'hex'), 'AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 4294967295, '2b7cf5f1c530367939f99509fc91aa92cc4107b715d43f016516ff773415bd99'),
  'the dev key proves a prod claim (counter 4294967295)'
);

-- Must-reject cases.
select pg_temp.assert(public.device_identity_key_from_hex('E93FA665CADD361C951EE327B6DAF3D52B65AF02D21D86322C385C6650DA5A8A') is null, 'upper_case_hex_key: an upper-case hex key was accepted');
select pg_temp.assert(public.device_identity_key_from_hex(lower('E93FA665CADD361C951EE327B6DAF3D52B65AF02D21D86322C385C6650DA5A8A')) = decode('e93fa665cadd361c951ee327b6daf3d52b65af02d21d86322c385c6650da5a8a', 'hex'), 'upper_case_hex_key: the lower-case key was not accepted');
select pg_temp.assert(
  public.device_claim_proof_is_valid(decode('e93fa665cadd361c951ee327b6daf3d52b65af02d21d86322c385c6650da5a8a', 'hex'), 'AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 0, '80942BA0AC512753AB559B1EA787658FCE7F41BD6815050B5E2CCAFAAC3FB048') is false,
  'upper_case_hex_proof: accepted'
);
select pg_temp.assert(
  public.device_claim_proof_is_valid(decode('e93fa665cadd361c951ee327b6daf3d52b65af02d21d86322c385c6650da5a8a', 'hex'), 'AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d ', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 0, 'e11ddcd77e44340d9f6a60825bfe811272ac677367c33968fd143c01f59bfa50') is false,
  'claim_token_trailing_space: accepted'
);
select pg_temp.assert(
  public.device_claim_proof_is_valid(decode('e93fa665cadd361c951ee327b6daf3d52b65af02d21d86322c385c6650da5a8a', 'hex'), 'AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', ' 9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 0, 'fa67cc7a37f4df84a80b8e7dfd75b2fd8c219840939ce2634c174db312c71c48') is false,
  'device_auth_token_leading_space: accepted'
);
select pg_temp.assert(
  public.device_claim_proof_is_valid(decode('e93fa665cadd361c951ee327b6daf3d52b65af02d21d86322c385c6650da5a8a', 'hex'), 'AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 1, 'cb40b9ed732da89eaa5ceb790eaa357239446f48f0c9418d06157fdad6613105') is false,
  'reset_epoch_leading_zero: accepted'
);
select pg_temp.assert(
  public.device_claim_proof_is_valid(decode('e93fa665cadd361c951ee327b6daf3d52b65af02d21d86322c385c6650da5a8a', 'hex'), 'AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 0, '80942ba0ac512753ab559b1ea787658fce7f41bd6815050b5e2ccafaac3fb04') is false,
  'proof_63_characters: accepted'
);

-- The whitespace cases are rejected outright, not trimmed and re-checked.
select pg_temp.assert(public.device_claim_message('AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d ', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 0) is null, 'a claim token with a trailing space was encoded');
select pg_temp.assert(public.device_claim_message('AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', ' 9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 0) is null, 'a device token with a leading space was encoded');
select pg_temp.assert(public.device_claim_message('AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b' || chr(9), 0) is null, 'a control character was encoded');
select pg_temp.assert(public.device_claim_message('ak_97d32912d195edb9315b1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 0) is null, 'a lower-case hardware ID was encoded');
select pg_temp.assert(public.device_claim_message('AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 4294967296) is null, 'a counter above 4294967295 was encoded');
select pg_temp.assert(public.device_claim_message('AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', -1) is null, 'a negative counter was encoded');
select pg_temp.assert(public.device_claim_message('AK_97D32912D195EDB9315B1824', '', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 0) is null, 'an empty claim token was encoded');

-- Garbage never raises.
select pg_temp.assert(public.device_claim_proof_is_valid(null, null, null, null, null, null) is false, 'null input not refused');
select pg_temp.assert(public.device_claim_proof_is_valid(decode('0011', 'hex'), 'AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 0, '80942ba0ac512753ab559b1ea787658fce7f41bd6815050b5e2ccafaac3fb048') is false, 'a short key not refused');
select pg_temp.assert(public.device_claim_proof_is_valid(decode('e93fa665cadd361c951ee327b6daf3d52b65af02d21d86322c385c6650da5a8a', 'hex'), 'AK_97D32912D195EDB9315B1824', '5f2c9a0e7b4d1386aa0c4e9d2b7f1a3c5e6d', '9b1e4f7a2c5d8e0f3a6b9c2d5e8f1a4b', 0, repeat('zz', 32)) is false, 'a non-hex proof not refused');

rollback;
