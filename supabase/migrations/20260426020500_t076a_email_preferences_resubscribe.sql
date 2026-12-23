begin;

create or replace function public.save_email_preferences_from_app(
  p_all_non_service_email_enabled boolean,
  p_board_progress_enabled boolean,
  p_habit_coaching_enabled boolean,
  p_product_news_enabled boolean
)
returns public.email_preferences
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  normalized_all boolean := coalesce(p_all_non_service_email_enabled, false);
  normalized_board boolean := false;
  normalized_coaching boolean := false;
  normalized_news boolean := false;
  saved_preferences public.email_preferences;
begin
  if current_user_id is null then
    raise exception 'Authentication required.';
  end if;

  normalized_board := normalized_all and coalesce(p_board_progress_enabled, false);
  normalized_coaching := normalized_all and coalesce(p_habit_coaching_enabled, false);
  normalized_news := normalized_all and coalesce(p_product_news_enabled, false);

  if normalized_all and not (normalized_board or normalized_coaching or normalized_news) then
    normalized_all := false;
  end if;

  insert into public.email_preferences (
    user_id,
    all_non_service_email_enabled,
    board_progress_enabled,
    habit_coaching_enabled,
    product_news_enabled,
    source
  )
  values (
    current_user_id,
    normalized_all,
    normalized_board,
    normalized_coaching,
    normalized_news,
    'in_app_preferences'
  )
  on conflict (user_id)
  do update
  set
    all_non_service_email_enabled = excluded.all_non_service_email_enabled,
    board_progress_enabled = excluded.board_progress_enabled,
    habit_coaching_enabled = excluded.habit_coaching_enabled,
    product_news_enabled = excluded.product_news_enabled,
    source = excluded.source,
    updated_at = now()
  returning * into saved_preferences;

  if normalized_all then
    update public.email_lifecycle_state
    set
      suppressed_at = null,
      suppression_reason = null,
      metadata = public.email_lifecycle_state.metadata || jsonb_build_object('resubscribe_source', 'in_app_preferences'),
      updated_at = now()
    where user_id = current_user_id
      and suppression_reason = 'user_unsubscribed';
  end if;

  return saved_preferences;
end;
$$;

comment on function public.save_email_preferences_from_app(boolean, boolean, boolean, boolean) is
  'Authenticated app RPC for updating optional AddOne email preferences. Only clears lifecycle suppression when the prior reason was user_unsubscribed.';

revoke all on function public.save_email_preferences_from_app(boolean, boolean, boolean, boolean) from public;
revoke execute on function public.save_email_preferences_from_app(boolean, boolean, boolean, boolean) from anon;
grant execute on function public.save_email_preferences_from_app(boolean, boolean, boolean, boolean) to authenticated;

commit;
