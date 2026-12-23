begin;

-- T-069 follow-up for helper functions whose source migrations already
-- classified them as non-client functions with REVOKE FROM public, but whose
-- hosted grants still included anon/authenticated EXECUTE.
do $$
declare
  target_signature text;
begin
  foreach target_signature in array array[
    'public.build_firmware_release_envelope(text)',
    'public.compare_firmware_versions(text, text)',
    'public.device_rollout_bucket(text, text)',
    'public.generate_share_code(integer)',
    'public.hash_claim_token(text)',
    'public.register_factory_device(text, text, text, text, text)'
  ] loop
    if to_regprocedure(target_signature) is not null then
      execute 'revoke all on function ' || target_signature || ' from public';
      execute 'revoke execute on function ' || target_signature || ' from anon, authenticated';
      execute 'grant execute on function ' || target_signature || ' to service_role';
    end if;
  end loop;
end $$;

comment on function public.register_factory_device(text, text, text, text, text) is
  'Service-role factory/bootstrap helper. Normal devices use device-authenticated RPCs after provisioning; normal app clients must not register arbitrary hardware identities.';

commit;
