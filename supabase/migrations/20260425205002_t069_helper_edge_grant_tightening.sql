begin;

-- T-069 follow-up for the remaining reviewed helper edge cases.
--
-- These functions are internal helper/event-trigger infrastructure, not
-- app/mobile or device-authenticated RPC entrypoints. Keep service_role
-- available for operations while removing direct normal-client execute.
do $$
declare
  target_signature text;
begin
  foreach target_signature in array array[
    'public.board_has_valid_backup(uuid, integer)',
    'public.next_device_history_era(uuid)',
    'public.rls_auto_enable()'
  ] loop
    if to_regprocedure(target_signature) is not null then
      execute 'revoke all on function ' || target_signature || ' from public';
      execute 'revoke execute on function ' || target_signature || ' from anon, authenticated';
      execute 'grant execute on function ' || target_signature || ' to service_role';
    end if;
  end loop;
end $$;

do $$
begin
  if to_regprocedure('public.board_has_valid_backup(uuid, integer)') is not null then
    execute 'comment on function public.board_has_valid_backup(uuid, integer) is ''Internal recovery helper called by checked SECURITY DEFINER claim/recovery flows. Normal clients must not probe board backup existence directly.''';
  end if;

  if to_regprocedure('public.next_device_history_era(uuid)') is not null then
    execute 'comment on function public.next_device_history_era(uuid) is ''Internal recovery helper called by checked SECURITY DEFINER claim/recovery flows. Normal clients must not calculate device history eras directly.''';
  end if;

  if to_regprocedure('public.rls_auto_enable()') is not null then
    execute 'comment on function public.rls_auto_enable() is ''Event-trigger infrastructure helper for enforcing RLS on new public tables. Not an app/mobile or device-authenticated RPC entrypoint.''';
  end if;
end $$;

commit;
