begin;

with template_map(email_kind, brevo_template_id) as (
  values
    ('board_week_1_green_v1', 2),
    ('board_week_1_red_v1', 3),
    ('board_week_1_inactive_v1', 4),
    ('board_week_3_mostly_green_v1', 7),
    ('board_week_3_mixed_v1', 8),
    ('board_week_3_struggling_active_v1', 9),
    ('board_week_3_restart_after_gap_v1', 10),
    ('board_week_3_inactive_v1', 11),
    ('board_week_7_mostly_green_v1', 12),
    ('board_week_7_mixed_v1', 13),
    ('board_week_7_struggling_active_v1', 14),
    ('board_week_7_restart_after_gap_v1', 15),
    ('board_week_7_inactive_v1', 16),
    ('board_week_11_mostly_green_v1', 17),
    ('board_week_11_mixed_v1', 18),
    ('board_week_11_struggling_active_v1', 19),
    ('board_week_11_restart_after_gap_v1', 20),
    ('board_week_11_inactive_v1', 21),
    ('board_week_17_mostly_green_v1', 36),
    ('board_week_17_mixed_v1', 37),
    ('board_week_17_struggling_active_v1', 38),
    ('board_week_17_restart_after_gap_v1', 39),
    ('board_week_21_mostly_green_v1', 22),
    ('board_week_21_mixed_v1', 23),
    ('board_week_21_struggling_active_v1', 24),
    ('board_week_21_restart_after_gap_v1', 25),
    ('board_week_21_inactive_v1', 26),
    ('habit_tip_01_minimum_floor_v1', 5),
    ('habit_tip_02_cues_environment_v1', 27),
    ('habit_tip_03_restart_without_shame_v1', 28),
    ('habit_tip_04_avoid_overreach_v1', 29),
    ('habit_tip_05_red_week_recovery_v1', 30),
    ('habit_tip_06_visible_progress_v1', 31),
    ('habit_tip_07_protect_the_minimum_v1', 32),
    ('habit_tip_08_make_it_easy_v1', 33),
    ('habit_tip_09_review_your_pattern_v1', 34),
    ('habit_tip_10_next_21_weeks_v1', 35),
    ('product_news_latest_v1', 6)
)
update public.email_sequence_definitions definitions
set
  brevo_template_id = template_map.brevo_template_id,
  queue_enabled = false,
  send_enabled = false,
  owner_approved_at = null,
  metadata = definitions.metadata || jsonb_build_object(
    'brevo_template_shell_status', 'inactive_draft',
    'brevo_template_shell_mapped_at', '2026-04-26T10:15:00Z'
  ),
  updated_at = now()
from template_map
where definitions.email_kind = template_map.email_kind;

commit;
