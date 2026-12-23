begin;

create or replace function public.device_current_truth_boundary(
  p_device_id uuid
)
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  select case
    when devices.id is null then null
    when auth.uid() is not null and not public.is_device_member(devices.id) then null
    when devices.last_factory_reset_at is null and boards.history_era_started_at is null then null
    else greatest(
      coalesce(devices.last_factory_reset_at, '-infinity'::timestamptz),
      coalesce(boards.history_era_started_at, '-infinity'::timestamptz)
    )
  end
  from public.devices devices
  left join public.boards boards
    on boards.id = devices.board_id
  where devices.id = p_device_id
$$;

revoke all on function public.device_current_truth_boundary(uuid) from public;
grant execute on function public.device_current_truth_boundary(uuid) to authenticated;

commit;
