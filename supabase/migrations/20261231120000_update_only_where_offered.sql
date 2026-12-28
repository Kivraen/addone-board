begin;

-- A tap on "Update" starts only a release that is offered to this board.
--
-- While a release goes to some boards first, begin_firmware_update accepted it
-- for every board. The board itself still refused it, but its page said
-- "requested" until then and "failed" after it. Operators are not affected.
--
-- Way back: the same change the other way round.

do $do$
declare
  body text := pg_get_functiondef('public.begin_firmware_update(uuid, text, uuid, public.device_firmware_update_request_source)'::regprocedure);
  entry constant text := $text$    raise exception 'User-triggered firmware updates require an active release.';
  end if;
$text$;
  addition constant text := $text$
  if p_request_source = 'user' and not (case target_release.rollout_mode
    when 'all' then true
    when 'allowlist' then exists (
      select 1
      from public.firmware_release_rollout_allowlist allowlist
      where allowlist.release_id = target_release.release_id
        and allowlist.hardware_uid = target_device.hardware_uid
    )
    when 'percentage' then public.device_rollout_bucket(target_device.hardware_uid, target_release.release_id) < target_release.rollout_value
    else false
  end) then
    raise exception 'This update isn''t offered to this board yet.';
  end if;
$text$;
begin
  if position(addition in body) > 0 then
    return;
  end if;
  if (length(body) - length(replace(body, entry, ''))) / length(entry) <> 1 then
    raise exception 'begin_firmware_update is not the version this migration changes.';
  end if;
  execute replace(body, entry, entry || addition);
end;
$do$;

commit;
