export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      account_deletion_requests: {
        Row: {
          created_at: string
          id: string
          last_requested_at: string
          metadata: NonNullable<Json>
          note: string | null
          requested_email: string | null
          resolved_at: string | null
          source: string
          status: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          last_requested_at?: string
          metadata?: NonNullable<Json>
          note?: string | null
          requested_email?: string | null
          resolved_at?: string | null
          source?: string
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          last_requested_at?: string
          metadata?: NonNullable<Json>
          note?: string | null
          requested_email?: string | null
          resolved_at?: string | null
          source?: string
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      app_release_gates: {
        Row: {
          app_store_url: string | null
          force_update_message: string | null
          min_version: string
          platform: string
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          app_store_url?: string | null
          force_update_message?: string | null
          min_version: string
          platform: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          app_store_url?: string | null
          force_update_message?: string | null
          min_version?: string
          platform?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      board_backups: {
        Row: {
          backed_up_at: string
          backup_day: string
          board_days: NonNullable<Json>
          board_id: string
          created_at: string
          current_week_start: string
          day_log: Json | null
          history_era: number
          id: string
          settings: NonNullable<Json>
          source_device_id: string | null
          source_snapshot_hash: string | null
          source_snapshot_revision: number
          today_row: number
          updated_at: string
          week_targets: Json | null
        }
        ComputedFields: never
        Insert: {
          backed_up_at?: string
          backup_day: string
          board_days: NonNullable<Json>
          board_id: string
          created_at?: string
          current_week_start: string
          day_log?: Json | null
          history_era: number
          id?: string
          settings?: NonNullable<Json>
          source_device_id?: string | null
          source_snapshot_hash?: string | null
          source_snapshot_revision?: number
          today_row: number
          updated_at?: string
          week_targets?: Json | null
        }
        Update: {
          backed_up_at?: string
          backup_day?: string
          board_days?: NonNullable<Json>
          board_id?: string
          created_at?: string
          current_week_start?: string
          day_log?: Json | null
          history_era?: number
          id?: string
          settings?: NonNullable<Json>
          source_device_id?: string | null
          source_snapshot_hash?: string | null
          source_snapshot_revision?: number
          today_row?: number
          updated_at?: string
          week_targets?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "board_backups_board_id_fkey"
            columns: ["board_id"]
            isOneToOne: false
            referencedRelation: "boards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "board_backups_source_device_id_fkey"
            columns: ["source_device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
        ]
      }
      board_follows: {
        Row: {
          board_id: string
          created_at: string
          flash_dwell_seconds: number
          flash_enabled: boolean
          flash_transition: string
          flash_transition_speed: string
          follower_user_id: string
          source: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          board_id: string
          created_at?: string
          flash_dwell_seconds?: number
          flash_enabled?: boolean
          flash_transition?: string
          flash_transition_speed?: string
          follower_user_id: string
          source?: string
          updated_at?: string
        }
        Update: {
          board_id?: string
          created_at?: string
          flash_dwell_seconds?: number
          flash_enabled?: boolean
          flash_transition?: string
          flash_transition_speed?: string
          follower_user_id?: string
          source?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "board_follows_board_id_fkey"
            columns: ["board_id"]
            isOneToOne: false
            referencedRelation: "boards"
            referencedColumns: ["id"]
          },
        ]
      }
      board_habit_eras: {
        Row: {
          board_id: string
          created_at: string
          daily_minimum: string | null
          ended_at: string | null
          habit_name: string
          habit_started_on_local: string | null
          history_era: number
          recipe: NonNullable<Json>
          recipe_requested_at: string | null
          started_at: string
          updated_at: string
          weekly_target: number
        }
        ComputedFields: never
        Insert: {
          board_id: string
          created_at?: string
          daily_minimum?: string | null
          ended_at?: string | null
          habit_name: string
          habit_started_on_local?: string | null
          history_era: number
          recipe?: NonNullable<Json>
          recipe_requested_at?: string | null
          started_at?: string
          updated_at?: string
          weekly_target: number
        }
        Update: {
          board_id?: string
          created_at?: string
          daily_minimum?: string | null
          ended_at?: string | null
          habit_name?: string
          habit_started_on_local?: string | null
          history_era?: number
          recipe?: NonNullable<Json>
          recipe_requested_at?: string | null
          started_at?: string
          updated_at?: string
          weekly_target?: number
        }
        Relationships: [
          {
            foreignKeyName: "board_habit_eras_board_id_fkey"
            columns: ["board_id"]
            isOneToOne: false
            referencedRelation: "boards"
            referencedColumns: ["id"]
          },
        ]
      }
      board_weekly_target_changes: {
        Row: {
          board_id: string
          created_at: string
          effective_week_start: string
          history_era: number
          updated_at: string
          weekly_target: number | null
        }
        ComputedFields: never
        Insert: {
          board_id: string
          created_at?: string
          effective_week_start: string
          history_era: number
          updated_at?: string
          weekly_target?: number | null
        }
        Update: {
          board_id?: string
          created_at?: string
          effective_week_start?: string
          history_era?: number
          updated_at?: string
          weekly_target?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "board_weekly_target_changes_board_id_fkey"
            columns: ["board_id"]
            isOneToOne: false
            referencedRelation: "boards"
            referencedColumns: ["id"]
          },
        ]
      }
      boards: {
        Row: {
          active_history_era: number
          archived_at: string | null
          created_at: string
          history_era_started_at: string
          id: string
          last_activity_at: string
          last_check_in_at: string
          last_check_in_on: string | null
          owner_user_id: string
          updated_at: string
          visibility: Database["public"]["Enums"]["board_visibility"]
        }
        ComputedFields: never
        Insert: {
          active_history_era?: number
          archived_at?: string | null
          created_at?: string
          history_era_started_at?: string
          id?: string
          last_activity_at?: string
          last_check_in_at?: string
          last_check_in_on?: string | null
          owner_user_id: string
          updated_at?: string
          visibility?: Database["public"]["Enums"]["board_visibility"]
        }
        Update: {
          active_history_era?: number
          archived_at?: string | null
          created_at?: string
          history_era_started_at?: string
          id?: string
          last_activity_at?: string
          last_check_in_at?: string
          last_check_in_on?: string | null
          owner_user_id?: string
          updated_at?: string
          visibility?: Database["public"]["Enums"]["board_visibility"]
        }
        Relationships: []
      }
      brevo_webhook_events: {
        Row: {
          created_at: string
          email: string | null
          event_type: string | null
          id: string
          payload: NonNullable<Json>
          payload_hash: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          email?: string | null
          event_type?: string | null
          id?: string
          payload?: NonNullable<Json>
          payload_hash: string
          user_id?: string | null
        }
        Update: {
          created_at?: string
          email?: string | null
          event_type?: string | null
          id?: string
          payload?: NonNullable<Json>
          payload_hash?: string
          user_id?: string | null
        }
        Relationships: []
      }
      community_actions: {
        Row: {
          action: string
          created_at: string
          id: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          created_at?: string
          id?: number
          user_id: string
        }
        Update: {
          action?: string
          created_at?: string
          id?: number
          user_id?: string
        }
        Relationships: []
      }
      community_hide_reporters: {
        Row: {
          hidden_at: string
          lifted_unconfirmed_at: string | null
          reporter_user_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          hidden_at: string
          lifted_unconfirmed_at?: string | null
          reporter_user_id: string
          user_id: string
        }
        Update: {
          hidden_at?: string
          lifted_unconfirmed_at?: string | null
          reporter_user_id?: string
          user_id?: string
        }
        Relationships: []
      }
      community_hides: {
        Row: {
          expires_at: string | null
          hidden_at: string
          lifted_at: string | null
          source: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          expires_at?: string | null
          hidden_at?: string
          lifted_at?: string | null
          source: string
          user_id: string
        }
        Update: {
          expires_at?: string | null
          hidden_at?: string
          lifted_at?: string | null
          source?: string
          user_id?: string
        }
        Relationships: []
      }
      community_moderation_log: {
        Row: {
          action: string
          actor: string
          created_at: string
          id: number
          note: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor: string
          created_at?: string
          id?: number
          note?: string | null
          user_id?: string | null
        }
        Update: {
          action?: string
          actor?: string
          created_at?: string
          id?: number
          note?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      community_name_terms: {
        Row: {
          term: string
        }
        ComputedFields: never
        Insert: {
          term: string
        }
        Update: {
          term?: string
        }
        Relationships: []
      }
      community_settings: {
        Row: {
          avatar_custom_domain: string | null
          avatar_public_url_prefix: string | null
          community_actions_retention: string
          decline_cooldown: string
          everyone_page_size: number
          everyone_pages_per_hour: number
          flash_max_per_recipient_per_day: number
          flash_max_recipients_per_completion: number
          flash_quiet_end: string
          flash_quiet_hours_enforced: boolean
          flash_quiet_start: string
          flash_setting_changes_per_hour: number
          follow_actions_per_day: number
          following_board_reads_per_hour: number
          handle_attempts_per_hour: number
          handle_change_interval: string
          handle_hold_after_deletion: string
          id: boolean
          join_requires_age_confirmation: boolean
          legacy_bridge_completed_at: string | null
          max_following_boards: number
          max_pending_outgoing_requests: number
          private_keeps_followers: boolean
          report_auto_hide_duration: string
          report_auto_hide_reporters: number
          report_auto_hide_window: string
          report_email_per_report: boolean
          report_min_reporter_account_age: string
          report_reporter_cooldown: string
          reports_per_day: number
          require_joined_follower: boolean
          search_page_size: number
          search_per_hour: number
          share_codes_enabled: boolean
          show_avatars_in_listings: boolean
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          avatar_custom_domain?: string | null
          avatar_public_url_prefix?: string | null
          community_actions_retention?: string
          decline_cooldown?: string
          everyone_page_size?: number
          everyone_pages_per_hour?: number
          flash_max_per_recipient_per_day?: number
          flash_max_recipients_per_completion?: number
          flash_quiet_end?: string
          flash_quiet_hours_enforced?: boolean
          flash_quiet_start?: string
          flash_setting_changes_per_hour?: number
          follow_actions_per_day?: number
          following_board_reads_per_hour?: number
          handle_attempts_per_hour?: number
          handle_change_interval?: string
          handle_hold_after_deletion?: string
          id?: boolean
          join_requires_age_confirmation?: boolean
          legacy_bridge_completed_at?: string | null
          max_following_boards?: number
          max_pending_outgoing_requests?: number
          private_keeps_followers?: boolean
          report_auto_hide_duration?: string
          report_auto_hide_reporters?: number
          report_auto_hide_window?: string
          report_email_per_report?: boolean
          report_min_reporter_account_age?: string
          report_reporter_cooldown?: string
          reports_per_day?: number
          require_joined_follower?: boolean
          search_page_size?: number
          search_per_hour?: number
          share_codes_enabled?: boolean
          show_avatars_in_listings?: boolean
          updated_at?: string
        }
        Update: {
          avatar_custom_domain?: string | null
          avatar_public_url_prefix?: string | null
          community_actions_retention?: string
          decline_cooldown?: string
          everyone_page_size?: number
          everyone_pages_per_hour?: number
          flash_max_per_recipient_per_day?: number
          flash_max_recipients_per_completion?: number
          flash_quiet_end?: string
          flash_quiet_hours_enforced?: boolean
          flash_quiet_start?: string
          flash_setting_changes_per_hour?: number
          follow_actions_per_day?: number
          following_board_reads_per_hour?: number
          handle_attempts_per_hour?: number
          handle_change_interval?: string
          handle_hold_after_deletion?: string
          id?: boolean
          join_requires_age_confirmation?: boolean
          legacy_bridge_completed_at?: string | null
          max_following_boards?: number
          max_pending_outgoing_requests?: number
          private_keeps_followers?: boolean
          report_auto_hide_duration?: string
          report_auto_hide_reporters?: number
          report_auto_hide_window?: string
          report_email_per_report?: boolean
          report_min_reporter_account_age?: string
          report_reporter_cooldown?: string
          reports_per_day?: number
          require_joined_follower?: boolean
          search_page_size?: number
          search_per_hour?: number
          share_codes_enabled?: boolean
          show_avatars_in_listings?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      community_support_alerts: {
        Row: {
          created_at: string
          details: string | null
          id: number
          kind: string
          notify_state: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          details?: string | null
          id?: number
          kind: string
          notify_state?: string
          user_id?: string | null
        }
        Update: {
          created_at?: string
          details?: string | null
          id?: number
          kind?: string
          notify_state?: string
          user_id?: string | null
        }
        Relationships: []
      }
      device_auth_tokens: {
        Row: {
          created_at: string
          device_id: string
          token_hash: string
          token_installed_at: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          device_id: string
          token_hash: string
          token_installed_at?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          device_id?: string
          token_hash?: string
          token_installed_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "device_auth_tokens_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: true
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
        ]
      }
      device_commands: {
        Row: {
          applied_at: string | null
          delivered_at: string | null
          device_id: string
          failed_at: string | null
          id: string
          kind: Database["public"]["Enums"]["device_command_kind"]
          last_error: string | null
          payload: NonNullable<Json>
          request_key: string | null
          requested_at: string
          requested_by_user_id: string | null
          status: Database["public"]["Enums"]["device_command_status"]
        }
        ComputedFields: never
        Insert: {
          applied_at?: string | null
          delivered_at?: string | null
          device_id: string
          failed_at?: string | null
          id?: string
          kind: Database["public"]["Enums"]["device_command_kind"]
          last_error?: string | null
          payload?: NonNullable<Json>
          request_key?: string | null
          requested_at?: string
          requested_by_user_id?: string | null
          status?: Database["public"]["Enums"]["device_command_status"]
        }
        Update: {
          applied_at?: string | null
          delivered_at?: string | null
          device_id?: string
          failed_at?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["device_command_kind"]
          last_error?: string | null
          payload?: NonNullable<Json>
          request_key?: string | null
          requested_at?: string
          requested_by_user_id?: string | null
          status?: Database["public"]["Enums"]["device_command_status"]
        }
        Relationships: [
          {
            foreignKeyName: "device_commands_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
        ]
      }
      device_day_events: {
        Row: {
          actor_user_id: string | null
          client_event_id: string | null
          created_at: string
          desired_state: boolean
          device_event_id: string | null
          device_id: string
          effective_at: string
          history_era: number
          id: string
          local_date: string
          source: Database["public"]["Enums"]["device_event_source"]
        }
        ComputedFields: never
        Insert: {
          actor_user_id?: string | null
          client_event_id?: string | null
          created_at?: string
          desired_state: boolean
          device_event_id?: string | null
          device_id: string
          effective_at?: string
          history_era: number
          id?: string
          local_date: string
          source: Database["public"]["Enums"]["device_event_source"]
        }
        Update: {
          actor_user_id?: string | null
          client_event_id?: string | null
          created_at?: string
          desired_state?: boolean
          device_event_id?: string | null
          device_id?: string
          effective_at?: string
          history_era?: number
          id?: string
          local_date?: string
          source?: Database["public"]["Enums"]["device_event_source"]
        }
        Relationships: [
          {
            foreignKeyName: "device_day_events_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
        ]
      }
      device_day_states: {
        Row: {
          created_at: string
          device_id: string
          effective_at: string
          history_era: number
          is_done: boolean
          local_date: string
          updated_at: string
          updated_by_user_id: string | null
          updated_from: Database["public"]["Enums"]["device_event_source"]
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          device_id: string
          effective_at: string
          history_era: number
          is_done: boolean
          local_date: string
          updated_at?: string
          updated_by_user_id?: string | null
          updated_from: Database["public"]["Enums"]["device_event_source"]
        }
        Update: {
          created_at?: string
          device_id?: string
          effective_at?: string
          history_era?: number
          is_done?: boolean
          local_date?: string
          updated_at?: string
          updated_by_user_id?: string | null
          updated_from?: Database["public"]["Enums"]["device_event_source"]
        }
        Relationships: [
          {
            foreignKeyName: "device_day_states_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
        ]
      }
      device_firmware_ota_events: {
        Row: {
          created_at: string
          device_id: string
          failure_code: string | null
          failure_detail: string | null
          firmware_version: string
          id: string
          release_id: string
          reported_at: string
          state: Database["public"]["Enums"]["device_firmware_ota_state"]
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          device_id: string
          failure_code?: string | null
          failure_detail?: string | null
          firmware_version: string
          id?: string
          release_id: string
          reported_at?: string
          state: Database["public"]["Enums"]["device_firmware_ota_state"]
        }
        Update: {
          created_at?: string
          device_id?: string
          failure_code?: string | null
          failure_detail?: string | null
          firmware_version?: string
          id?: string
          release_id?: string
          reported_at?: string
          state?: Database["public"]["Enums"]["device_firmware_ota_state"]
        }
        Relationships: [
          {
            foreignKeyName: "device_firmware_ota_events_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "device_firmware_ota_events_release_id_fkey"
            columns: ["release_id"]
            isOneToOne: false
            referencedRelation: "firmware_releases"
            referencedColumns: ["release_id"]
          },
        ]
      }
      device_firmware_ota_statuses: {
        Row: {
          command_id: string | null
          confirmed_release_id: string | null
          created_at: string
          current_state:
            | Database["public"]["Enums"]["device_firmware_ota_state"]
            | null
          device_id: string
          install_request_id: string | null
          last_event_id: string | null
          last_failure_code: string | null
          last_failure_detail: string | null
          last_reported_at: string | null
          last_requested_at: string | null
          ota_completed_at: string | null
          ota_started_at: string | null
          reported_firmware_version: string | null
          target_release_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          command_id?: string | null
          confirmed_release_id?: string | null
          created_at?: string
          current_state?:
            | Database["public"]["Enums"]["device_firmware_ota_state"]
            | null
          device_id: string
          install_request_id?: string | null
          last_event_id?: string | null
          last_failure_code?: string | null
          last_failure_detail?: string | null
          last_reported_at?: string | null
          last_requested_at?: string | null
          ota_completed_at?: string | null
          ota_started_at?: string | null
          reported_firmware_version?: string | null
          target_release_id?: string | null
          updated_at?: string
        }
        Update: {
          command_id?: string | null
          confirmed_release_id?: string | null
          created_at?: string
          current_state?:
            | Database["public"]["Enums"]["device_firmware_ota_state"]
            | null
          device_id?: string
          install_request_id?: string | null
          last_event_id?: string | null
          last_failure_code?: string | null
          last_failure_detail?: string | null
          last_reported_at?: string | null
          last_requested_at?: string | null
          ota_completed_at?: string | null
          ota_started_at?: string | null
          reported_firmware_version?: string | null
          target_release_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "device_firmware_ota_statuses_command_id_fkey"
            columns: ["command_id"]
            isOneToOne: false
            referencedRelation: "device_commands"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "device_firmware_ota_statuses_confirmed_release_id_fkey"
            columns: ["confirmed_release_id"]
            isOneToOne: false
            referencedRelation: "firmware_releases"
            referencedColumns: ["release_id"]
          },
          {
            foreignKeyName: "device_firmware_ota_statuses_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: true
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "device_firmware_ota_statuses_install_request_id_fkey"
            columns: ["install_request_id"]
            isOneToOne: false
            referencedRelation: "device_firmware_update_requests"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "device_firmware_ota_statuses_last_event_id_fkey"
            columns: ["last_event_id"]
            isOneToOne: false
            referencedRelation: "device_firmware_ota_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "device_firmware_ota_statuses_target_release_id_fkey"
            columns: ["target_release_id"]
            isOneToOne: false
            referencedRelation: "firmware_releases"
            referencedColumns: ["release_id"]
          },
        ]
      }
      device_firmware_update_requests: {
        Row: {
          command_id: string | null
          completed_at: string | null
          created_at: string
          device_id: string
          id: string
          last_error: string | null
          release_id: string
          request_key: string
          request_source: Database["public"]["Enums"]["device_firmware_update_request_source"]
          requested_at: string
          requested_by_user_id: string | null
          status: Database["public"]["Enums"]["device_firmware_update_request_status"]
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          command_id?: string | null
          completed_at?: string | null
          created_at?: string
          device_id: string
          id?: string
          last_error?: string | null
          release_id: string
          request_key: string
          request_source?: Database["public"]["Enums"]["device_firmware_update_request_source"]
          requested_at?: string
          requested_by_user_id?: string | null
          status?: Database["public"]["Enums"]["device_firmware_update_request_status"]
          updated_at?: string
        }
        Update: {
          command_id?: string | null
          completed_at?: string | null
          created_at?: string
          device_id?: string
          id?: string
          last_error?: string | null
          release_id?: string
          request_key?: string
          request_source?: Database["public"]["Enums"]["device_firmware_update_request_source"]
          requested_at?: string
          requested_by_user_id?: string | null
          status?: Database["public"]["Enums"]["device_firmware_update_request_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "device_firmware_update_requests_command_id_fkey"
            columns: ["command_id"]
            isOneToOne: false
            referencedRelation: "device_commands"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "device_firmware_update_requests_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "device_firmware_update_requests_release_id_fkey"
            columns: ["release_id"]
            isOneToOne: false
            referencedRelation: "firmware_releases"
            referencedColumns: ["release_id"]
          },
        ]
      }
      device_health: {
        Row: {
          device_id: string
          nvs_free_entries: number | null
          nvs_used_entries: number | null
          reported_at: string
        }
        ComputedFields: never
        Insert: {
          device_id: string
          nvs_free_entries?: number | null
          nvs_used_entries?: number | null
          reported_at?: string
        }
        Update: {
          device_id?: string
          nvs_free_entries?: number | null
          nvs_used_entries?: number | null
          reported_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "device_health_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: true
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
        ]
      }
      device_identities: {
        Row: {
          created_at: string
          device_id: string
          origin: string
          proof_alg: string
          proof_key: string
          revoked_at: string | null
          revoked_reason: string | null
          uid_kind: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          device_id: string
          origin: string
          proof_alg: string
          proof_key: string
          revoked_at?: string | null
          revoked_reason?: string | null
          uid_kind: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          device_id?: string
          origin?: string
          proof_alg?: string
          proof_key?: string
          revoked_at?: string | null
          revoked_reason?: string | null
          uid_kind?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "device_identities_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: true
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
        ]
      }
      device_identity_events: {
        Row: {
          created_at: string
          device_id: string | null
          hardware_uid: string | null
          holder_changed: boolean | null
          id: number
          kind: string
          mqtt_username: string | null
          note: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          device_id?: string | null
          hardware_uid?: string | null
          holder_changed?: boolean | null
          id?: never
          kind: string
          mqtt_username?: string | null
          note?: string | null
          user_id?: string | null
        }
        Update: {
          created_at?: string
          device_id?: string | null
          hardware_uid?: string | null
          holder_changed?: boolean | null
          id?: never
          kind?: string
          mqtt_username?: string | null
          note?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      device_identity_settings: {
        Row: {
          broker_login_for_self_registered_enabled: boolean
          debug_proof_echo: boolean
          default_recipe_for_new_boards: string
          enrolment_min_token_age_hours: number
          global_cap_exempt_account_age_days: number
          global_registration_alert_24h: number
          global_registration_cap_24h: number
          id: boolean
          identity_min_firmware_version: string | null
          legacy_ownerless_claim_enabled: boolean
          max_broker_issues_per_account_24h: number
          max_broker_issues_per_device_24h: number
          max_broker_issues_per_owned_board_24h: number
          max_claims_per_account_24h: number
          max_owned_devices_per_account: number
          max_registrations_per_account_30d: number
          self_registration_enabled: boolean
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          broker_login_for_self_registered_enabled?: boolean
          debug_proof_echo?: boolean
          default_recipe_for_new_boards?: string
          enrolment_min_token_age_hours?: number
          global_cap_exempt_account_age_days?: number
          global_registration_alert_24h?: number
          global_registration_cap_24h?: number
          id?: boolean
          identity_min_firmware_version?: string | null
          legacy_ownerless_claim_enabled?: boolean
          max_broker_issues_per_account_24h?: number
          max_broker_issues_per_device_24h?: number
          max_broker_issues_per_owned_board_24h?: number
          max_claims_per_account_24h?: number
          max_owned_devices_per_account?: number
          max_registrations_per_account_30d?: number
          self_registration_enabled?: boolean
          updated_at?: string
        }
        Update: {
          broker_login_for_self_registered_enabled?: boolean
          debug_proof_echo?: boolean
          default_recipe_for_new_boards?: string
          enrolment_min_token_age_hours?: number
          global_cap_exempt_account_age_days?: number
          global_registration_alert_24h?: number
          global_registration_cap_24h?: number
          id?: boolean
          identity_min_firmware_version?: string | null
          legacy_ownerless_claim_enabled?: boolean
          max_broker_issues_per_account_24h?: number
          max_broker_issues_per_device_24h?: number
          max_broker_issues_per_owned_board_24h?: number
          max_claims_per_account_24h?: number
          max_owned_devices_per_account?: number
          max_registrations_per_account_30d?: number
          self_registration_enabled?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      device_memberships: {
        Row: {
          approved_at: string | null
          approved_by_user_id: string | null
          celebration_audio_cue: string
          celebration_dwell_seconds: number
          celebration_enabled: boolean
          celebration_transition: string
          celebration_transition_speed: string
          created_at: string
          device_id: string
          id: string
          reminder_enabled: boolean
          reminder_time: string | null
          role: Database["public"]["Enums"]["device_membership_role"]
          status: Database["public"]["Enums"]["device_membership_status"]
          updated_at: string
          user_id: string
          via_community: boolean
          devices: {
            account_removal_completed_at: string | null
            account_removal_completion:
              | Database["public"]["Enums"]["device_account_removal_completion"]
              | null
            account_removal_deadline_at: string | null
            account_removal_mode:
              | Database["public"]["Enums"]["device_account_removal_mode"]
              | null
            account_removal_requested_at: string | null
            account_removal_state: Database["public"]["Enums"]["device_account_removal_state"]
            ambient_auto: boolean
            audio_default_cue: string
            audio_volume_percent: number
            board_id: string | null
            brightness: number
            case_color: string | null
            created_at: string
            day_reset_time: string
            device_auth_token_hash: string | null
            firmware_channel: string
            firmware_version: string
            flash_for_following: boolean
            flash_quiet_hours: boolean
            hardware_profile: string
            hardware_uid: string
            id: string
            last_factory_reset_at: string | null
            last_runtime_revision: number
            last_seen_at: string | null
            last_snapshot_at: string | null
            last_snapshot_hash: string | null
            last_sync_at: string | null
            name: string
            palette_custom: NonNullable<Json>
            palette_preset: string
            recipe_engine: number
            recipe_engine_firmware_version: string | null
            recipe_id: string
            reclaim_user_id: string | null
            recovery_state: Database["public"]["Enums"]["device_recovery_state"]
            reset_epoch: number
            reward_artwork_id: string | null
            reward_enabled: boolean
            reward_trigger: Database["public"]["Enums"]["device_reward_trigger"]
            reward_type: Database["public"]["Enums"]["device_reward_type"]
            timezone: string
            updated_at: string
            week_start: Database["public"]["Enums"]["device_week_start"]
            weekly_target: number
          } | null
        }
        ComputedFields: "devices"
        Insert: {
          approved_at?: string | null
          approved_by_user_id?: string | null
          celebration_audio_cue?: string
          celebration_dwell_seconds?: number
          celebration_enabled?: boolean
          celebration_transition?: string
          celebration_transition_speed?: string
          created_at?: string
          device_id: string
          id?: string
          reminder_enabled?: boolean
          reminder_time?: string | null
          role: Database["public"]["Enums"]["device_membership_role"]
          status: Database["public"]["Enums"]["device_membership_status"]
          updated_at?: string
          user_id: string
          via_community?: boolean
        }
        Update: {
          approved_at?: string | null
          approved_by_user_id?: string | null
          celebration_audio_cue?: string
          celebration_dwell_seconds?: number
          celebration_enabled?: boolean
          celebration_transition?: string
          celebration_transition_speed?: string
          created_at?: string
          device_id?: string
          id?: string
          reminder_enabled?: boolean
          reminder_time?: string | null
          role?: Database["public"]["Enums"]["device_membership_role"]
          status?: Database["public"]["Enums"]["device_membership_status"]
          updated_at?: string
          user_id?: string
          via_community?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "device_memberships_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
        ]
      }
      device_mqtt_credentials: {
        Row: {
          created_at: string
          device_id: string
          mqtt_password: string
          mqtt_username: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          device_id: string
          mqtt_password: string
          mqtt_username: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          device_id?: string
          mqtt_password?: string
          mqtt_username?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "device_mqtt_credentials_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: true
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
        ]
      }
      device_onboarding_sessions: {
        Row: {
          bootstrap_day_reset_time: string | null
          bootstrap_timezone: string | null
          bound_at: string | null
          bound_hardware_uid: string | null
          cancelled_at: string | null
          claim_token_hash: string
          claim_token_prefix: string
          claimed_at: string | null
          created_at: string
          device_id: string | null
          expected_device_id: string | null
          expires_at: string
          finalized_at: string | null
          flow_kind: string
          hardware_profile_hint: string | null
          id: string
          last_error: string | null
          status: Database["public"]["Enums"]["device_onboarding_status"]
          updated_at: string
          user_id: string
          waiting_for_device_at: string | null
        }
        ComputedFields: never
        Insert: {
          bootstrap_day_reset_time?: string | null
          bootstrap_timezone?: string | null
          bound_at?: string | null
          bound_hardware_uid?: string | null
          cancelled_at?: string | null
          claim_token_hash: string
          claim_token_prefix: string
          claimed_at?: string | null
          created_at?: string
          device_id?: string | null
          expected_device_id?: string | null
          expires_at?: string
          finalized_at?: string | null
          flow_kind?: string
          hardware_profile_hint?: string | null
          id?: string
          last_error?: string | null
          status?: Database["public"]["Enums"]["device_onboarding_status"]
          updated_at?: string
          user_id: string
          waiting_for_device_at?: string | null
        }
        Update: {
          bootstrap_day_reset_time?: string | null
          bootstrap_timezone?: string | null
          bound_at?: string | null
          bound_hardware_uid?: string | null
          cancelled_at?: string | null
          claim_token_hash?: string
          claim_token_prefix?: string
          claimed_at?: string | null
          created_at?: string
          device_id?: string | null
          expected_device_id?: string | null
          expires_at?: string
          finalized_at?: string | null
          flow_kind?: string
          hardware_profile_hint?: string | null
          id?: string
          last_error?: string | null
          status?: Database["public"]["Enums"]["device_onboarding_status"]
          updated_at?: string
          user_id?: string
          waiting_for_device_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "device_onboarding_sessions_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "device_onboarding_sessions_expected_device_id_fkey"
            columns: ["expected_device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
        ]
      }
      device_runtime_snapshots: {
        Row: {
          board_days: NonNullable<Json>
          board_hash: string
          created_at: string
          current_week_start: string
          day_log: Json | null
          device_id: string
          generated_at: string
          history_era: number
          id: string
          revision: number
          settings: NonNullable<Json>
          today_row: number
          week_targets: Json | null
        }
        ComputedFields: never
        Insert: {
          board_days: NonNullable<Json>
          board_hash: string
          created_at?: string
          current_week_start: string
          day_log?: Json | null
          device_id: string
          generated_at?: string
          history_era: number
          id?: string
          revision: number
          settings?: NonNullable<Json>
          today_row: number
          week_targets?: Json | null
        }
        Update: {
          board_days?: NonNullable<Json>
          board_hash?: string
          created_at?: string
          current_week_start?: string
          day_log?: Json | null
          device_id?: string
          generated_at?: string
          history_era?: number
          id?: string
          revision?: number
          settings?: NonNullable<Json>
          today_row?: number
          week_targets?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "device_runtime_snapshots_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
        ]
      }
      device_share_codes: {
        Row: {
          code: string
          created_at: string
          created_by_user_id: string | null
          device_id: string
          expires_at: string | null
          id: string
          is_active: boolean
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          code: string
          created_at?: string
          created_by_user_id?: string | null
          device_id: string
          expires_at?: string | null
          id?: string
          is_active?: boolean
          updated_at?: string
        }
        Update: {
          code?: string
          created_at?: string
          created_by_user_id?: string | null
          device_id?: string
          expires_at?: string | null
          id?: string
          is_active?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "device_share_codes_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: true
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
        ]
      }
      device_share_requests: {
        Row: {
          approved_by_user_id: string | null
          created_at: string
          device_id: string
          id: string
          requester_user_id: string
          responded_at: string | null
          share_code_id: string | null
          status: Database["public"]["Enums"]["device_share_request_status"]
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          approved_by_user_id?: string | null
          created_at?: string
          device_id: string
          id?: string
          requester_user_id: string
          responded_at?: string | null
          share_code_id?: string | null
          status?: Database["public"]["Enums"]["device_share_request_status"]
          updated_at?: string
        }
        Update: {
          approved_by_user_id?: string | null
          created_at?: string
          device_id?: string
          id?: string
          requester_user_id?: string
          responded_at?: string | null
          share_code_id?: string | null
          status?: Database["public"]["Enums"]["device_share_request_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "device_share_requests_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "device_share_requests_share_code_id_fkey"
            columns: ["share_code_id"]
            isOneToOne: false
            referencedRelation: "device_share_codes"
            referencedColumns: ["id"]
          },
        ]
      }
      devices: {
        Row: {
          account_removal_completed_at: string | null
          account_removal_completion:
            | Database["public"]["Enums"]["device_account_removal_completion"]
            | null
          account_removal_deadline_at: string | null
          account_removal_mode:
            | Database["public"]["Enums"]["device_account_removal_mode"]
            | null
          account_removal_requested_at: string | null
          account_removal_state: Database["public"]["Enums"]["device_account_removal_state"]
          ambient_auto: boolean
          audio_default_cue: string
          audio_volume_percent: number
          board_id: string | null
          brightness: number
          case_color: string | null
          created_at: string
          day_reset_time: string
          device_auth_token_hash: string | null
          firmware_channel: string
          firmware_version: string
          flash_for_following: boolean
          flash_quiet_hours: boolean
          hardware_profile: string
          hardware_uid: string
          id: string
          in_app: boolean
          last_factory_reset_at: string | null
          last_runtime_revision: number
          last_seen_at: string | null
          last_snapshot_at: string | null
          last_snapshot_hash: string | null
          last_sync_at: string | null
          name: string
          palette_custom: NonNullable<Json>
          palette_preset: string
          recipe_engine: number
          recipe_engine_firmware_version: string | null
          recipe_id: string
          reclaim_user_id: string | null
          recovery_state: Database["public"]["Enums"]["device_recovery_state"]
          reset_epoch: number
          reward_artwork_id: string | null
          reward_enabled: boolean
          reward_trigger: Database["public"]["Enums"]["device_reward_trigger"]
          reward_type: Database["public"]["Enums"]["device_reward_type"]
          timezone: string
          updated_at: string
          week_start: Database["public"]["Enums"]["device_week_start"]
          weekly_target: number
        }
        ComputedFields: never
        Insert: {
          account_removal_completed_at?: string | null
          account_removal_completion?:
            | Database["public"]["Enums"]["device_account_removal_completion"]
            | null
          account_removal_deadline_at?: string | null
          account_removal_mode?:
            | Database["public"]["Enums"]["device_account_removal_mode"]
            | null
          account_removal_requested_at?: string | null
          account_removal_state?: Database["public"]["Enums"]["device_account_removal_state"]
          ambient_auto?: boolean
          audio_default_cue?: string
          audio_volume_percent?: number
          board_id?: string | null
          brightness?: number
          case_color?: string | null
          created_at?: string
          day_reset_time?: string
          device_auth_token_hash?: string | null
          firmware_channel?: string
          firmware_version?: string
          flash_for_following?: boolean
          flash_quiet_hours?: boolean
          hardware_profile?: string
          hardware_uid: string
          id?: string
          in_app?: boolean
          last_factory_reset_at?: string | null
          last_runtime_revision?: number
          last_seen_at?: string | null
          last_snapshot_at?: string | null
          last_snapshot_hash?: string | null
          last_sync_at?: string | null
          name?: string
          palette_custom?: NonNullable<Json>
          palette_preset?: string
          recipe_engine?: number
          recipe_engine_firmware_version?: string | null
          recipe_id?: string
          reclaim_user_id?: string | null
          recovery_state?: Database["public"]["Enums"]["device_recovery_state"]
          reset_epoch?: number
          reward_artwork_id?: string | null
          reward_enabled?: boolean
          reward_trigger?: Database["public"]["Enums"]["device_reward_trigger"]
          reward_type?: Database["public"]["Enums"]["device_reward_type"]
          timezone?: string
          updated_at?: string
          week_start?: Database["public"]["Enums"]["device_week_start"]
          weekly_target?: number
        }
        Update: {
          account_removal_completed_at?: string | null
          account_removal_completion?:
            | Database["public"]["Enums"]["device_account_removal_completion"]
            | null
          account_removal_deadline_at?: string | null
          account_removal_mode?:
            | Database["public"]["Enums"]["device_account_removal_mode"]
            | null
          account_removal_requested_at?: string | null
          account_removal_state?: Database["public"]["Enums"]["device_account_removal_state"]
          ambient_auto?: boolean
          audio_default_cue?: string
          audio_volume_percent?: number
          board_id?: string | null
          brightness?: number
          case_color?: string | null
          created_at?: string
          day_reset_time?: string
          device_auth_token_hash?: string | null
          firmware_channel?: string
          firmware_version?: string
          flash_for_following?: boolean
          flash_quiet_hours?: boolean
          hardware_profile?: string
          hardware_uid?: string
          id?: string
          in_app?: boolean
          last_factory_reset_at?: string | null
          last_runtime_revision?: number
          last_seen_at?: string | null
          last_snapshot_at?: string | null
          last_snapshot_hash?: string | null
          last_sync_at?: string | null
          name?: string
          palette_custom?: NonNullable<Json>
          palette_preset?: string
          recipe_engine?: number
          recipe_engine_firmware_version?: string | null
          recipe_id?: string
          reclaim_user_id?: string | null
          recovery_state?: Database["public"]["Enums"]["device_recovery_state"]
          reset_epoch?: number
          reward_artwork_id?: string | null
          reward_enabled?: boolean
          reward_trigger?: Database["public"]["Enums"]["device_reward_trigger"]
          reward_type?: Database["public"]["Enums"]["device_reward_type"]
          timezone?: string
          updated_at?: string
          week_start?: Database["public"]["Enums"]["device_week_start"]
          weekly_target?: number
        }
        Relationships: [
          {
            foreignKeyName: "devices_board_id_fkey"
            columns: ["board_id"]
            isOneToOne: false
            referencedRelation: "boards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "devices_reward_artwork_id_fkey"
            columns: ["reward_artwork_id"]
            isOneToOne: false
            referencedRelation: "reward_artworks"
            referencedColumns: ["id"]
          },
        ]
      }
      email_lifecycle_state: {
        Row: {
          brevo_contact_synced_at: string | null
          created_at: string
          deletion_requested_at: string | null
          first_habit_board_id: string | null
          first_habit_created_at: string | null
          first_habit_device_id: string | null
          first_habit_history_era: number | null
          founder_welcome_queued_at: string | null
          founder_welcome_sent_at: string | null
          metadata: NonNullable<Json>
          suppressed_at: string | null
          suppression_reason: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          brevo_contact_synced_at?: string | null
          created_at?: string
          deletion_requested_at?: string | null
          first_habit_board_id?: string | null
          first_habit_created_at?: string | null
          first_habit_device_id?: string | null
          first_habit_history_era?: number | null
          founder_welcome_queued_at?: string | null
          founder_welcome_sent_at?: string | null
          metadata?: NonNullable<Json>
          suppressed_at?: string | null
          suppression_reason?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          brevo_contact_synced_at?: string | null
          created_at?: string
          deletion_requested_at?: string | null
          first_habit_board_id?: string | null
          first_habit_created_at?: string | null
          first_habit_device_id?: string | null
          first_habit_history_era?: number | null
          founder_welcome_queued_at?: string | null
          founder_welcome_sent_at?: string | null
          metadata?: NonNullable<Json>
          suppressed_at?: string | null
          suppression_reason?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "email_lifecycle_state_first_habit_board_id_fkey"
            columns: ["first_habit_board_id"]
            isOneToOne: false
            referencedRelation: "boards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "email_lifecycle_state_first_habit_device_id_fkey"
            columns: ["first_habit_device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
        ]
      }
      email_outbox: {
        Row: {
          attempts: number
          available_at: string
          brevo_message_id: string | null
          brevo_template_id: number | null
          created_at: string
          dedupe_key: string
          email_kind: string
          id: string
          last_error: string | null
          payload: NonNullable<Json>
          processed_at: string | null
          recipient_email: string | null
          status: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          available_at?: string
          brevo_message_id?: string | null
          brevo_template_id?: number | null
          created_at?: string
          dedupe_key: string
          email_kind: string
          id?: string
          last_error?: string | null
          payload?: NonNullable<Json>
          processed_at?: string | null
          recipient_email?: string | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          attempts?: number
          available_at?: string
          brevo_message_id?: string | null
          brevo_template_id?: number | null
          created_at?: string
          dedupe_key?: string
          email_kind?: string
          id?: string
          last_error?: string | null
          payload?: NonNullable<Json>
          processed_at?: string | null
          recipient_email?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      email_preference_tokens: {
        Row: {
          created_at: string
          expires_at: string | null
          id: string
          last_used_at: string | null
          scope: string
          token_hash: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          expires_at?: string | null
          id?: string
          last_used_at?: string | null
          scope?: string
          token_hash: string
          user_id: string
        }
        Update: {
          created_at?: string
          expires_at?: string | null
          id?: string
          last_used_at?: string | null
          scope?: string
          token_hash?: string
          user_id?: string
        }
        Relationships: []
      }
      email_preferences: {
        Row: {
          all_non_service_email_enabled: boolean
          board_progress_enabled: boolean
          created_at: string
          habit_coaching_enabled: boolean
          product_news_enabled: boolean
          source: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          all_non_service_email_enabled?: boolean
          board_progress_enabled?: boolean
          created_at?: string
          habit_coaching_enabled?: boolean
          product_news_enabled?: boolean
          source?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          all_non_service_email_enabled?: boolean
          board_progress_enabled?: boolean
          created_at?: string
          habit_coaching_enabled?: boolean
          product_news_enabled?: boolean
          source?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      email_sequence_definitions: {
        Row: {
          brevo_template_id: number | null
          content_theme: string
          created_at: string
          day_offset: number
          email_kind: string
          metadata: NonNullable<Json>
          owner_approved_at: string | null
          priority: number
          queue_enabled: boolean
          send_enabled: boolean
          sequence_order: number
          stage_key: string
          stream: string
          subject_theme: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          brevo_template_id?: number | null
          content_theme: string
          created_at?: string
          day_offset: number
          email_kind: string
          metadata?: NonNullable<Json>
          owner_approved_at?: string | null
          priority?: number
          queue_enabled?: boolean
          send_enabled?: boolean
          sequence_order: number
          stage_key: string
          stream: string
          subject_theme: string
          updated_at?: string
        }
        Update: {
          brevo_template_id?: number | null
          content_theme?: string
          created_at?: string
          day_offset?: number
          email_kind?: string
          metadata?: NonNullable<Json>
          owner_approved_at?: string | null
          priority?: number
          queue_enabled?: boolean
          send_enabled?: boolean
          sequence_order?: number
          stage_key?: string
          stream?: string
          subject_theme?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "email_sequence_definitions_stream_fkey"
            columns: ["stream"]
            isOneToOne: false
            referencedRelation: "email_stream_configs"
            referencedColumns: ["stream"]
          },
        ]
      }
      email_stream_configs: {
        Row: {
          cooldown_hours: number
          created_at: string
          description: string
          display_name: string
          metadata: NonNullable<Json>
          queue_enabled: boolean
          rollout_started_at: string | null
          stream: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          cooldown_hours?: number
          created_at?: string
          description: string
          display_name: string
          metadata?: NonNullable<Json>
          queue_enabled?: boolean
          rollout_started_at?: string | null
          stream: string
          updated_at?: string
        }
        Update: {
          cooldown_hours?: number
          created_at?: string
          description?: string
          display_name?: string
          metadata?: NonNullable<Json>
          queue_enabled?: boolean
          rollout_started_at?: string | null
          stream?: string
          updated_at?: string
        }
        Relationships: []
      }
      email_vendor_deletion_queue: {
        Row: {
          created_at: string
          email: string | null
          email_sha256: string
          id: string
          last_error: string | null
          metadata: NonNullable<Json>
          processed_at: string | null
          provider: string
          requested_at: string
          status: string
          updated_at: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          email?: string | null
          email_sha256: string
          id?: string
          last_error?: string | null
          metadata?: NonNullable<Json>
          processed_at?: string | null
          provider?: string
          requested_at?: string
          status?: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          created_at?: string
          email?: string | null
          email_sha256?: string
          id?: string
          last_error?: string | null
          metadata?: NonNullable<Json>
          processed_at?: string | null
          provider?: string
          requested_at?: string
          status?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: []
      }
      factory_device_runs: {
        Row: {
          build_notes: string | null
          completed_at: string | null
          created_at: string
          device_id: string | null
          firmware_release_id: string
          firmware_version: string | null
          hardware_profile: string | null
          hardware_uid: string | null
          id: string
          order_number: string | null
          preregistered_at: string | null
          qa_results: NonNullable<Json>
          ready_to_ship: boolean
          ready_to_ship_at: string | null
          recipient: string | null
          ship_block_reason: string | null
          started_at: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          build_notes?: string | null
          completed_at?: string | null
          created_at?: string
          device_id?: string | null
          firmware_release_id: string
          firmware_version?: string | null
          hardware_profile?: string | null
          hardware_uid?: string | null
          id?: string
          order_number?: string | null
          preregistered_at?: string | null
          qa_results?: NonNullable<Json>
          ready_to_ship?: boolean
          ready_to_ship_at?: string | null
          recipient?: string | null
          ship_block_reason?: string | null
          started_at?: string
          status?: string
          updated_at?: string
        }
        Update: {
          build_notes?: string | null
          completed_at?: string | null
          created_at?: string
          device_id?: string | null
          firmware_release_id?: string
          firmware_version?: string | null
          hardware_profile?: string | null
          hardware_uid?: string | null
          id?: string
          order_number?: string | null
          preregistered_at?: string | null
          qa_results?: NonNullable<Json>
          ready_to_ship?: boolean
          ready_to_ship_at?: string | null
          recipient?: string | null
          ship_block_reason?: string | null
          started_at?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "factory_device_runs_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
        ]
      }
      feedback_survey_responses: {
        Row: {
          answers: NonNullable<Json>
          created_at: string
          email_outbox_id: string | null
          follow_up_opt_in: boolean | null
          id: string
          owner_notes: string | null
          response_payload: NonNullable<Json>
          review_status: string
          source: string
          submitted_at: string | null
          survey_stage: string
          survey_token_id: string | null
          tags: string[]
          tally_form_id: string | null
          tally_response_id: string | null
          tally_submission_id: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          answers?: NonNullable<Json>
          created_at?: string
          email_outbox_id?: string | null
          follow_up_opt_in?: boolean | null
          id?: string
          owner_notes?: string | null
          response_payload?: NonNullable<Json>
          review_status?: string
          source?: string
          submitted_at?: string | null
          survey_stage: string
          survey_token_id?: string | null
          tags?: string[]
          tally_form_id?: string | null
          tally_response_id?: string | null
          tally_submission_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          answers?: NonNullable<Json>
          created_at?: string
          email_outbox_id?: string | null
          follow_up_opt_in?: boolean | null
          id?: string
          owner_notes?: string | null
          response_payload?: NonNullable<Json>
          review_status?: string
          source?: string
          submitted_at?: string | null
          survey_stage?: string
          survey_token_id?: string | null
          tags?: string[]
          tally_form_id?: string | null
          tally_response_id?: string | null
          tally_submission_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "feedback_survey_responses_email_outbox_id_fkey"
            columns: ["email_outbox_id"]
            isOneToOne: false
            referencedRelation: "email_outbox"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "feedback_survey_responses_survey_token_id_fkey"
            columns: ["survey_token_id"]
            isOneToOne: false
            referencedRelation: "feedback_survey_tokens"
            referencedColumns: ["id"]
          },
        ]
      }
      feedback_survey_tokens: {
        Row: {
          created_at: string
          email_outbox_id: string | null
          expires_at: string | null
          id: string
          last_used_at: string | null
          metadata: NonNullable<Json>
          source: string
          survey_stage: string
          token_hash: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          email_outbox_id?: string | null
          expires_at?: string | null
          id?: string
          last_used_at?: string | null
          metadata?: NonNullable<Json>
          source?: string
          survey_stage: string
          token_hash: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          email_outbox_id?: string | null
          expires_at?: string | null
          id?: string
          last_used_at?: string | null
          metadata?: NonNullable<Json>
          source?: string
          survey_stage?: string
          token_hash?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "feedback_survey_tokens_email_outbox_id_fkey"
            columns: ["email_outbox_id"]
            isOneToOne: false
            referencedRelation: "email_outbox"
            referencedColumns: ["id"]
          },
        ]
      }
      firmware_release_rollout_allowlist: {
        Row: {
          created_at: string
          hardware_uid: string
          release_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          hardware_uid: string
          release_id: string
        }
        Update: {
          created_at?: string
          hardware_uid?: string
          release_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "firmware_release_rollout_allowlist_release_id_fkey"
            columns: ["release_id"]
            isOneToOne: false
            referencedRelation: "firmware_releases"
            referencedColumns: ["release_id"]
          },
        ]
      }
      firmware_releases: {
        Row: {
          allow_downgrade_to_previous_stable: boolean
          artifact_kind: string
          artifact_sha256: string
          artifact_size_bytes: number
          artifact_url: string
          channel: string
          confirm_window_seconds: number
          created_at: string
          firmware_version: string
          hardware_profile: string
          install_policy: Database["public"]["Enums"]["firmware_release_install_policy"]
          minimum_app_version: string | null
          minimum_confirmed_firmware_version: string | null
          minimum_partition_layout: string
          notes: string | null
          partition_layout: string
          previous_stable_release_id: string | null
          release_id: string
          require_cloud_check_in: boolean
          require_normal_runtime_state: boolean
          rollout_mode: Database["public"]["Enums"]["firmware_release_rollout_mode"]
          rollout_value: number | null
          schema_version: number
          status: Database["public"]["Enums"]["firmware_release_status"]
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          allow_downgrade_to_previous_stable?: boolean
          artifact_kind?: string
          artifact_sha256: string
          artifact_size_bytes: number
          artifact_url: string
          channel: string
          confirm_window_seconds?: number
          created_at?: string
          firmware_version: string
          hardware_profile: string
          install_policy?: Database["public"]["Enums"]["firmware_release_install_policy"]
          minimum_app_version?: string | null
          minimum_confirmed_firmware_version?: string | null
          minimum_partition_layout: string
          notes?: string | null
          partition_layout: string
          previous_stable_release_id?: string | null
          release_id: string
          require_cloud_check_in?: boolean
          require_normal_runtime_state?: boolean
          rollout_mode?: Database["public"]["Enums"]["firmware_release_rollout_mode"]
          rollout_value?: number | null
          schema_version?: number
          status?: Database["public"]["Enums"]["firmware_release_status"]
          updated_at?: string
        }
        Update: {
          allow_downgrade_to_previous_stable?: boolean
          artifact_kind?: string
          artifact_sha256?: string
          artifact_size_bytes?: number
          artifact_url?: string
          channel?: string
          confirm_window_seconds?: number
          created_at?: string
          firmware_version?: string
          hardware_profile?: string
          install_policy?: Database["public"]["Enums"]["firmware_release_install_policy"]
          minimum_app_version?: string | null
          minimum_confirmed_firmware_version?: string | null
          minimum_partition_layout?: string
          notes?: string | null
          partition_layout?: string
          previous_stable_release_id?: string | null
          release_id?: string
          require_cloud_check_in?: boolean
          require_normal_runtime_state?: boolean
          rollout_mode?: Database["public"]["Enums"]["firmware_release_rollout_mode"]
          rollout_value?: number | null
          schema_version?: number
          status?: Database["public"]["Enums"]["firmware_release_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "firmware_releases_previous_stable_release_id_fkey"
            columns: ["previous_stable_release_id"]
            isOneToOne: false
            referencedRelation: "firmware_releases"
            referencedColumns: ["release_id"]
          },
        ]
      }
      follow_declines: {
        Row: {
          declined_at: string
          owner_user_id: string
          requester_user_id: string
        }
        ComputedFields: never
        Insert: {
          declined_at?: string
          owner_user_id: string
          requester_user_id: string
        }
        Update: {
          declined_at?: string
          owner_user_id?: string
          requester_user_id?: string
        }
        Relationships: []
      }
      follow_requests: {
        Row: {
          created_at: string
          legacy_board_id: string | null
          owner_user_id: string
          requester_user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          legacy_board_id?: string | null
          owner_user_id: string
          requester_user_id: string
        }
        Update: {
          created_at?: string
          legacy_board_id?: string | null
          owner_user_id?: string
          requester_user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "follow_requests_legacy_board_id_fkey"
            columns: ["legacy_board_id"]
            isOneToOne: false
            referencedRelation: "boards"
            referencedColumns: ["id"]
          },
        ]
      }
      held_handles: {
        Row: {
          created_at: string
          handle: string
          held_until: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          handle: string
          held_until: string
        }
        Update: {
          created_at?: string
          handle?: string
          held_until?: string
        }
        Relationships: []
      }
      profile_legal_acceptances: {
        Row: {
          created_at: string
          privacy_accepted_at: string
          privacy_version: string
          source: string
          terms_accepted_at: string
          terms_version: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          privacy_accepted_at?: string
          privacy_version: string
          source?: string
          terms_accepted_at?: string
          terms_version: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          privacy_accepted_at?: string
          privacy_version?: string
          source?: string
          terms_accepted_at?: string
          terms_version?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      profiles: {
        Row: {
          avatar_url: string | null
          community_age_confirmed_at: string | null
          community_joined_at: string | null
          community_status: Database["public"]["Enums"]["community_member_status"]
          created_at: string
          display_name: string
          first_name: string | null
          handle_changed_at: string | null
          last_name: string | null
          updated_at: string
          user_id: string
          username: string | null
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          community_age_confirmed_at?: string | null
          community_joined_at?: string | null
          community_status?: Database["public"]["Enums"]["community_member_status"]
          created_at?: string
          display_name: string
          first_name?: string | null
          handle_changed_at?: string | null
          last_name?: string | null
          updated_at?: string
          user_id: string
          username?: string | null
        }
        Update: {
          avatar_url?: string | null
          community_age_confirmed_at?: string | null
          community_joined_at?: string | null
          community_status?: Database["public"]["Enums"]["community_member_status"]
          created_at?: string
          display_name?: string
          first_name?: string | null
          handle_changed_at?: string | null
          last_name?: string | null
          updated_at?: string
          user_id?: string
          username?: string | null
        }
        Relationships: []
      }
      reserved_handles: {
        Row: {
          handle: string
        }
        ComputedFields: never
        Insert: {
          handle: string
        }
        Update: {
          handle?: string
        }
        Relationships: []
      }
      reward_artworks: {
        Row: {
          created_at: string
          device_id: string | null
          id: string
          is_archived: boolean
          name: string
          owner_user_id: string
          pixel_data: NonNullable<Json>
          prompt: string | null
          source: Database["public"]["Enums"]["reward_art_source"]
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          device_id?: string | null
          id?: string
          is_archived?: boolean
          name: string
          owner_user_id: string
          pixel_data?: NonNullable<Json>
          prompt?: string | null
          source: Database["public"]["Enums"]["reward_art_source"]
          updated_at?: string
        }
        Update: {
          created_at?: string
          device_id?: string | null
          id?: string
          is_archived?: boolean
          name?: string
          owner_user_id?: string
          pixel_data?: NonNullable<Json>
          prompt?: string | null
          source?: Database["public"]["Enums"]["reward_art_source"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "reward_artworks_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
        ]
      }
      user_blocks: {
        Row: {
          blocked_user_id: string
          blocker_user_id: string
          created_at: string
        }
        ComputedFields: never
        Insert: {
          blocked_user_id: string
          blocker_user_id: string
          created_at?: string
        }
        Update: {
          blocked_user_id?: string
          blocker_user_id?: string
          created_at?: string
        }
        Relationships: []
      }
      user_reports: {
        Row: {
          created_at: string
          details: string | null
          id: string
          notify_state: string
          reason: string
          reported_user_id: string
          reporter_user_id: string | null
          resolution: string | null
          resolved_at: string | null
          status: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          details?: string | null
          id?: string
          notify_state?: string
          reason: string
          reported_user_id: string
          reporter_user_id?: string | null
          resolution?: string | null
          resolved_at?: string | null
          status?: string
        }
        Update: {
          created_at?: string
          details?: string | null
          id?: string
          notify_state?: string
          reason?: string
          reported_user_id?: string
          reporter_user_id?: string | null
          resolution?: string | null
          resolved_at?: string | null
          status?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      account_deletion_device_ids: {
        Args: { p_user_id: string }
        Returns: string[]
      }
      ack_device_command: {
        Args: {
          p_command_id: string
          p_device_auth_token: string
          p_hardware_uid: string
          p_last_error?: string
          p_status: Database["public"]["Enums"]["device_command_status"]
        }
        Returns: {
          applied_at: string | null
          delivered_at: string | null
          device_id: string
          failed_at: string | null
          id: string
          kind: Database["public"]["Enums"]["device_command_kind"]
          last_error: string | null
          payload: NonNullable<Json>
          request_key: string | null
          requested_at: string
          requested_by_user_id: string | null
          status: Database["public"]["Enums"]["device_command_status"]
        }
        SetofOptions: {
          from: "*"
          to: "device_commands"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      addone_supported_audio_cue_ids: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      apply_device_settings_from_app: {
        Args: { p_device_id: string; p_patch: Json; p_request_id?: string }
        Returns: Json
      }
      apply_history_draft_from_app: {
        Args: {
          p_base_revision: number
          p_current_week_start?: string
          p_device_id: string
          p_draft_id?: string
          p_updates: Json
          p_week_targets?: Json
        }
        Returns: Json
      }
      approve_device_view_request: {
        Args: { p_request_id: string }
        Returns: {
          approved_by_user_id: string | null
          created_at: string
          device_id: string
          id: string
          requester_user_id: string
          responded_at: string | null
          share_code_id: string | null
          status: Database["public"]["Enums"]["device_share_request_status"]
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "device_share_requests"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      approve_follow_request: {
        Args: { p_requester_user_id: string }
        Returns: Json
      }
      archive_board_if_orphaned: {
        Args: { p_board_id: string }
        Returns: undefined
      }
      authenticate_device: {
        Args: { p_device_auth_token: string; p_hardware_uid: string }
        Returns: {
          account_removal_completed_at: string | null
          account_removal_completion:
            | Database["public"]["Enums"]["device_account_removal_completion"]
            | null
          account_removal_deadline_at: string | null
          account_removal_mode:
            | Database["public"]["Enums"]["device_account_removal_mode"]
            | null
          account_removal_requested_at: string | null
          account_removal_state: Database["public"]["Enums"]["device_account_removal_state"]
          ambient_auto: boolean
          audio_default_cue: string
          audio_volume_percent: number
          board_id: string | null
          brightness: number
          case_color: string | null
          created_at: string
          day_reset_time: string
          device_auth_token_hash: string | null
          firmware_channel: string
          firmware_version: string
          flash_for_following: boolean
          flash_quiet_hours: boolean
          hardware_profile: string
          hardware_uid: string
          id: string
          last_factory_reset_at: string | null
          last_runtime_revision: number
          last_seen_at: string | null
          last_snapshot_at: string | null
          last_snapshot_hash: string | null
          last_sync_at: string | null
          name: string
          palette_custom: NonNullable<Json>
          palette_preset: string
          recipe_engine: number
          recipe_engine_firmware_version: string | null
          recipe_id: string
          reclaim_user_id: string | null
          recovery_state: Database["public"]["Enums"]["device_recovery_state"]
          reset_epoch: number
          reward_artwork_id: string | null
          reward_enabled: boolean
          reward_trigger: Database["public"]["Enums"]["device_reward_trigger"]
          reward_type: Database["public"]["Enums"]["device_reward_type"]
          timezone: string
          updated_at: string
          week_start: Database["public"]["Enums"]["device_week_start"]
          weekly_target: number
        }
        SetofOptions: {
          from: "*"
          to: "devices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      backfill_device_reclaim_user_ids: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      begin_firmware_update: {
        Args: {
          p_device_id: string
          p_release_id: string
          p_request_id?: string
          p_request_source?: Database["public"]["Enums"]["device_firmware_update_request_source"]
        }
        Returns: {
          command_id: string
          command_status: Database["public"]["Enums"]["device_command_status"]
          release_id: string
          request_id: string
          request_status: Database["public"]["Enums"]["device_firmware_update_request_status"]
          requested_at: string
        }[]
      }
      bind_device_onboarding_session: {
        Args: { p_hardware_uid: string; p_session_id: string }
        Returns: {
          bootstrap_day_reset_time: string | null
          bootstrap_timezone: string | null
          bound_at: string | null
          bound_hardware_uid: string | null
          cancelled_at: string | null
          claim_token_hash: string
          claim_token_prefix: string
          claimed_at: string | null
          created_at: string
          device_id: string | null
          expected_device_id: string | null
          expires_at: string
          finalized_at: string | null
          flow_kind: string
          hardware_profile_hint: string | null
          id: string
          last_error: string | null
          status: Database["public"]["Enums"]["device_onboarding_status"]
          updated_at: string
          user_id: string
          waiting_for_device_at: string | null
        }
        SetofOptions: {
          from: "*"
          to: "device_onboarding_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      block_user: { Args: { p_user_id: string }; Returns: Json }
      board_backup_is_valid:
        | {
            Args: { p_board_days: Json; p_settings?: Json; p_today_row: number }
            Returns: boolean
          }
        | {
            Args: {
              p_board_days: Json
              p_settings?: Json
              p_today_row: number
              p_week_targets?: Json
            }
            Returns: boolean
          }
      board_backup_modes_are_valid: {
        Args: { p_day_log: Json; p_settings: Json }
        Returns: boolean
      }
      board_day_log_from_states: {
        Args: { p_device_id: string; p_end: string; p_history_era: number }
        Returns: Json
      }
      board_days_json_is_valid: {
        Args: { p_board_days: Json }
        Returns: boolean
      }
      board_grant_set: {
        Args: { p_board_id: string; p_owner_user_id: string }
        Returns: {
          board_id: string
          created_at: string
          flash_dwell_seconds: number
          flash_enabled: boolean
          flash_transition: string
          flash_transition_speed: string
          follower_user_id: string
          source: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "board_follows"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      board_habit_era_anchor_date: {
        Args: { p_board_id: string; p_device_id: string; p_history_era: number }
        Returns: string
      }
      board_habit_era_start_date: {
        Args: { p_board_id: string; p_device_id: string; p_history_era: number }
        Returns: string
      }
      board_has_valid_backup: {
        Args: { p_board_id: string; p_history_era: number }
        Returns: boolean
      }
      board_recipe_for_id: { Args: { p_recipe_id: string }; Returns: Json }
      board_recipe_is_valid: { Args: { p_recipe: Json }; Returns: boolean }
      board_recipe_request_key: {
        Args: {
          p_anchor_clamped?: boolean
          p_anchor_date: string
          p_device_id: string
          p_history_era: number
          p_recipe_id: string
          p_requested_at: string
        }
        Returns: string
      }
      board_restore_payload_for_device: {
        Args: {
          p_anchor_date: string
          p_day_log: Json
          p_payload: Json
          p_recipe: Json
          p_recipe_engine: number
          p_remembered_weekly_target: number
        }
        Returns: Json
      }
      board_restore_set_era_recipe: {
        Args: { p_board_id: string; p_history_era: number; p_recipe: Json }
        Returns: undefined
      }
      board_settings_anchor_date: {
        Args: { p_settings: Json }
        Returns: string
      }
      board_week_targets_for_engine: {
        Args: {
          p_recipe_engine: number
          p_remembered_weekly_target: number
          p_week_targets: Json
        }
        Returns: Json
      }
      build_firmware_release_envelope: {
        Args: { p_release_id: string }
        Returns: Json
      }
      can_access_profile: { Args: { p_user_id: string }; Returns: boolean }
      cancel_device_onboarding_session: {
        Args: { p_reason?: string; p_session_id: string }
        Returns: {
          bootstrap_day_reset_time: string | null
          bootstrap_timezone: string | null
          bound_at: string | null
          bound_hardware_uid: string | null
          cancelled_at: string | null
          claim_token_hash: string
          claim_token_prefix: string
          claimed_at: string | null
          created_at: string
          device_id: string | null
          expected_device_id: string | null
          expires_at: string
          finalized_at: string | null
          flow_kind: string
          hardware_profile_hint: string | null
          id: string
          last_error: string | null
          status: Database["public"]["Enums"]["device_onboarding_status"]
          updated_at: string
          user_id: string
          waiting_for_device_at: string | null
        }
        SetofOptions: {
          from: "*"
          to: "device_onboarding_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      cancel_expired_runtime_snapshot_commands: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      cancel_follow_request: {
        Args: { p_owner_user_id: string }
        Returns: Json
      }
      check_device_firmware_release: {
        Args: {
          p_current_confirmed_release_id?: string
          p_current_firmware_version: string
          p_current_partition_layout?: string
          p_device_auth_token: string
          p_hardware_uid: string
        }
        Returns: {
          command_id: string
          decision: Database["public"]["Enums"]["device_firmware_release_check_decision"]
          install_authorized: boolean
          reason: string
          release: Json
          request_id: string
          requested_at: string
          target_release_id: string
        }[]
      }
      claim_device: {
        Args: {
          p_hardware_profile?: string
          p_hardware_uid: string
          p_name?: string
          p_reset_epoch?: number
        }
        Returns: {
          account_removal_completed_at: string | null
          account_removal_completion:
            | Database["public"]["Enums"]["device_account_removal_completion"]
            | null
          account_removal_deadline_at: string | null
          account_removal_mode:
            | Database["public"]["Enums"]["device_account_removal_mode"]
            | null
          account_removal_requested_at: string | null
          account_removal_state: Database["public"]["Enums"]["device_account_removal_state"]
          ambient_auto: boolean
          audio_default_cue: string
          audio_volume_percent: number
          board_id: string | null
          brightness: number
          case_color: string | null
          created_at: string
          day_reset_time: string
          device_auth_token_hash: string | null
          firmware_channel: string
          firmware_version: string
          flash_for_following: boolean
          flash_quiet_hours: boolean
          hardware_profile: string
          hardware_uid: string
          id: string
          last_factory_reset_at: string | null
          last_runtime_revision: number
          last_seen_at: string | null
          last_snapshot_at: string | null
          last_snapshot_hash: string | null
          last_sync_at: string | null
          name: string
          palette_custom: NonNullable<Json>
          palette_preset: string
          recipe_engine: number
          recipe_engine_firmware_version: string | null
          recipe_id: string
          reclaim_user_id: string | null
          recovery_state: Database["public"]["Enums"]["device_recovery_state"]
          reset_epoch: number
          reward_artwork_id: string | null
          reward_enabled: boolean
          reward_trigger: Database["public"]["Enums"]["device_reward_trigger"]
          reward_type: Database["public"]["Enums"]["device_reward_type"]
          timezone: string
          updated_at: string
          week_start: Database["public"]["Enums"]["device_week_start"]
          weekly_target: number
        }
        SetofOptions: {
          from: "*"
          to: "devices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      claim_device_for_user: {
        Args: {
          p_firmware_version?: string
          p_hardware_profile?: string
          p_hardware_uid: string
          p_name?: string
          p_owner_user_id: string
          p_reset_epoch?: number
        }
        Returns: {
          account_removal_completed_at: string | null
          account_removal_completion:
            | Database["public"]["Enums"]["device_account_removal_completion"]
            | null
          account_removal_deadline_at: string | null
          account_removal_mode:
            | Database["public"]["Enums"]["device_account_removal_mode"]
            | null
          account_removal_requested_at: string | null
          account_removal_state: Database["public"]["Enums"]["device_account_removal_state"]
          ambient_auto: boolean
          audio_default_cue: string
          audio_volume_percent: number
          board_id: string | null
          brightness: number
          case_color: string | null
          created_at: string
          day_reset_time: string
          device_auth_token_hash: string | null
          firmware_channel: string
          firmware_version: string
          flash_for_following: boolean
          flash_quiet_hours: boolean
          hardware_profile: string
          hardware_uid: string
          id: string
          last_factory_reset_at: string | null
          last_runtime_revision: number
          last_seen_at: string | null
          last_snapshot_at: string | null
          last_snapshot_hash: string | null
          last_sync_at: string | null
          name: string
          palette_custom: NonNullable<Json>
          palette_preset: string
          recipe_engine: number
          recipe_engine_firmware_version: string | null
          recipe_id: string
          reclaim_user_id: string | null
          recovery_state: Database["public"]["Enums"]["device_recovery_state"]
          reset_epoch: number
          reward_artwork_id: string | null
          reward_enabled: boolean
          reward_trigger: Database["public"]["Enums"]["device_reward_trigger"]
          reward_type: Database["public"]["Enums"]["device_reward_type"]
          timezone: string
          updated_at: string
          week_start: Database["public"]["Enums"]["device_week_start"]
          weekly_target: number
        }
        SetofOptions: {
          from: "*"
          to: "devices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      community_add_follows: {
        Args: {
          p_board_ids: string[]
          p_follower_user_id: string
          p_source?: string
        }
        Returns: number
      }
      community_apply_profile: {
        Args: {
          p_display_name: string
          p_handle: string
          p_joining: boolean
          p_user_id: string
        }
        Returns: Json
      }
      community_avatar_url: {
        Args: { p_avatar_url: string; p_listing?: boolean; p_user_id: string }
        Returns: string
      }
      community_blocked_between: {
        Args: { p_a: string; p_b: string }
        Returns: boolean
      }
      community_board_card_rows: {
        Args: { p_board_ids: string[] }
        Returns: {
          anchor_date: string
          board_days: Json
          board_id: string
          current_week_start: string
          day_log: Json
          habit_name: string
          last_activity_at: string
          owner_user_id: string
          palette_custom: Json
          palette_preset: string
          recipe_id: string
          today_row: number
          weekly_target: number
        }[]
      }
      community_bridge_done: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      community_bridge_legacy_relationships: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      community_clean_display_name: {
        Args: { p_display_name: string }
        Returns: string
      }
      community_current_settings: {
        Args: Record<PropertyKey, never>
        Returns: {
          avatar_custom_domain: string | null
          avatar_public_url_prefix: string | null
          community_actions_retention: string
          decline_cooldown: string
          everyone_page_size: number
          everyone_pages_per_hour: number
          flash_max_per_recipient_per_day: number
          flash_max_recipients_per_completion: number
          flash_quiet_end: string
          flash_quiet_hours_enforced: boolean
          flash_quiet_start: string
          flash_setting_changes_per_hour: number
          follow_actions_per_day: number
          following_board_reads_per_hour: number
          handle_attempts_per_hour: number
          handle_change_interval: string
          handle_hold_after_deletion: string
          id: boolean
          join_requires_age_confirmation: boolean
          legacy_bridge_completed_at: string | null
          max_following_boards: number
          max_pending_outgoing_requests: number
          private_keeps_followers: boolean
          report_auto_hide_duration: string
          report_auto_hide_reporters: number
          report_auto_hide_window: string
          report_email_per_report: boolean
          report_min_reporter_account_age: string
          report_reporter_cooldown: string
          reports_per_day: number
          require_joined_follower: boolean
          search_page_size: number
          search_per_hour: number
          share_codes_enabled: boolean
          show_avatars_in_listings: boolean
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "community_settings"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      community_devices_of_owners: {
        Args: { p_user_ids: string[] }
        Returns: string[]
      }
      community_direct_handle_change: {
        Args: { p_new_handle: string; p_old_handle: string; p_user_id: string }
        Returns: boolean
      }
      community_direct_name_allowed: {
        Args: { p_display_name: string; p_user_id: string }
        Returns: boolean
      }
      community_flash_speed_is_valid: {
        Args: { p_speed: string }
        Returns: boolean
      }
      community_flash_transition_is_valid: {
        Args: { p_transition: string }
        Returns: boolean
      }
      community_grant_board_to_pending_requesters: {
        Args: { p_board_id: string; p_owner_user_id: string }
        Returns: number
      }
      community_handle_problem: {
        Args: { p_handle: string; p_user_id: string }
        Returns: string
      }
      community_lock_devices: {
        Args: { p_device_ids: string[] }
        Returns: undefined
      }
      community_name_allowed: { Args: { p_text: string }; Returns: boolean }
      community_name_fold: { Args: { p_text: string }; Returns: string }
      community_name_mixed_script: {
        Args: { p_text: string }
        Returns: boolean
      }
      community_name_skeleton: { Args: { p_text: string }; Returns: string }
      community_normalize_handle: {
        Args: { p_handle: string }
        Returns: string
      }
      community_owner_boards: {
        Args: {
          p_owner_user_id: string
          p_visibilities: Database["public"]["Enums"]["board_visibility"][]
        }
        Returns: string[]
      }
      community_person_listable: {
        Args: { p_allow_hidden: boolean; p_person: string; p_viewer: string }
        Returns: boolean
      }
      community_public_board_rows: {
        Args: { p_board_ids: string[] }
        Returns: {
          anchor_date: string
          board_days: Json
          board_id: string
          current_week_start: string
          day_log: Json
          habit_name: string
          last_activity_at: string
          owner_user_id: string
          palette_custom: Json
          palette_preset: string
          recipe_id: string
          today_row: number
          weekly_target: number
        }[]
      }
      community_scrub_user: { Args: { p_user_id: string }; Returns: undefined }
      community_take_action: {
        Args: {
          p_action: string
          p_limit: number
          p_user_id: string
          p_window: string
        }
        Returns: boolean
      }
      community_viewer_is_legacy: {
        Args: { p_device_id: string; p_viewer_user_id: string }
        Returns: boolean
      }
      compare_firmware_versions: {
        Args: { p_left: string; p_right: string }
        Returns: number
      }
      complete_device_onboarding_session: {
        Args: { p_session_id: string }
        Returns: {
          bootstrap_day_reset_time: string | null
          bootstrap_timezone: string | null
          bound_at: string | null
          bound_hardware_uid: string | null
          cancelled_at: string | null
          claim_token_hash: string
          claim_token_prefix: string
          claimed_at: string | null
          created_at: string
          device_id: string | null
          expected_device_id: string | null
          expires_at: string
          finalized_at: string | null
          flow_kind: string
          hardware_profile_hint: string | null
          id: string
          last_error: string | null
          status: Database["public"]["Enums"]["device_onboarding_status"]
          updated_at: string
          user_id: string
          waiting_for_device_at: string | null
        }
        SetofOptions: {
          from: "*"
          to: "device_onboarding_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_board_for_owner: {
        Args: { p_owner_user_id: string }
        Returns: string
      }
      create_device_onboarding_session: {
        Args: {
          p_bootstrap_day_reset_time?: string
          p_bootstrap_timezone?: string
          p_expected_device_id?: string
          p_flow_kind?: string
          p_hardware_profile_hint?: string
        }
        Returns: {
          claim_token: string
          created_at: string
          expires_at: string
          flow_kind: string
          hardware_profile_hint: string
          id: string
          status: Database["public"]["Enums"]["device_onboarding_status"]
        }[]
      }
      day_log_json_is_valid: { Args: { p_day_log: Json }; Returns: boolean }
      decline_follow_request: {
        Args: { p_requester_user_id: string }
        Returns: Json
      }
      default_board_recipe: { Args: Record<PropertyKey, never>; Returns: Json }
      device_active_history_era: {
        Args: { p_device_id: string }
        Returns: number
      }
      device_auth_token_hash_for: {
        Args: { p_device_id: string }
        Returns: string
      }
      device_auth_token_is_aged_for_enrolment: {
        Args: { p_device_id: string }
        Returns: boolean
      }
      device_board_today: { Args: { p_device_id: string }; Returns: string }
      device_claim_answer_message: {
        Args: { p_reason: string }
        Returns: string
      }
      device_claim_message: {
        Args: {
          p_claim_token: string
          p_device_auth_token: string
          p_hardware_uid: string
          p_reset_epoch: number
        }
        Returns: string
      }
      device_claim_message_sha256: {
        Args: {
          p_claim_token: string
          p_device_auth_token: string
          p_hardware_uid: string
          p_reset_epoch: number
        }
        Returns: string
      }
      device_claim_proof_is_valid: {
        Args: {
          p_claim_token: string
          p_device_auth_token: string
          p_hardware_uid: string
          p_proof: string
          p_proof_key: string
          p_reset_epoch: number
        }
        Returns: boolean
      }
      device_claim_refusal: {
        Args: {
          p_consume: boolean
          p_extra?: Json
          p_message?: string
          p_reason: string
          p_session_id: string
          p_status: string
        }
        Returns: Json
      }
      device_current_truth_boundary: {
        Args: { p_device_id: string }
        Returns: string
      }
      device_heartbeat: {
        Args: {
          p_device_auth_token: string
          p_firmware_version?: string
          p_hardware_profile?: string
          p_hardware_uid: string
          p_last_sync_at?: string
          p_nvs_free_entries?: number
          p_nvs_used_entries?: number
        }
        Returns: {
          account_removal_completed_at: string | null
          account_removal_completion:
            | Database["public"]["Enums"]["device_account_removal_completion"]
            | null
          account_removal_deadline_at: string | null
          account_removal_mode:
            | Database["public"]["Enums"]["device_account_removal_mode"]
            | null
          account_removal_requested_at: string | null
          account_removal_state: Database["public"]["Enums"]["device_account_removal_state"]
          ambient_auto: boolean
          audio_default_cue: string
          audio_volume_percent: number
          board_id: string | null
          brightness: number
          case_color: string | null
          created_at: string
          day_reset_time: string
          device_auth_token_hash: string | null
          firmware_channel: string
          firmware_version: string
          flash_for_following: boolean
          flash_quiet_hours: boolean
          hardware_profile: string
          hardware_uid: string
          id: string
          last_factory_reset_at: string | null
          last_runtime_revision: number
          last_seen_at: string | null
          last_snapshot_at: string | null
          last_snapshot_hash: string | null
          last_sync_at: string | null
          name: string
          palette_custom: NonNullable<Json>
          palette_preset: string
          recipe_engine: number
          recipe_engine_firmware_version: string | null
          recipe_id: string
          reclaim_user_id: string | null
          recovery_state: Database["public"]["Enums"]["device_recovery_state"]
          reset_epoch: number
          reward_artwork_id: string | null
          reward_enabled: boolean
          reward_trigger: Database["public"]["Enums"]["device_reward_trigger"]
          reward_type: Database["public"]["Enums"]["device_reward_type"]
          timezone: string
          updated_at: string
          week_start: Database["public"]["Enums"]["device_week_start"]
          weekly_target: number
        }
        SetofOptions: {
          from: "*"
          to: "devices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      device_identity_clean_token: {
        Args: { p_value: string }
        Returns: boolean
      }
      device_identity_current_settings: {
        Args: Record<PropertyKey, never>
        Returns: {
          broker_login_for_self_registered_enabled: boolean
          debug_proof_echo: boolean
          default_recipe_for_new_boards: string
          enrolment_min_token_age_hours: number
          global_cap_exempt_account_age_days: number
          global_registration_alert_24h: number
          global_registration_cap_24h: number
          id: boolean
          identity_min_firmware_version: string | null
          legacy_ownerless_claim_enabled: boolean
          max_broker_issues_per_account_24h: number
          max_broker_issues_per_device_24h: number
          max_broker_issues_per_owned_board_24h: number
          max_claims_per_account_24h: number
          max_owned_devices_per_account: number
          max_registrations_per_account_30d: number
          self_registration_enabled: boolean
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "device_identity_settings"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      device_identity_key_from_hex: { Args: { p_hex: string }; Returns: string }
      device_identity_uid_for_key: {
        Args: { p_proof_key: string }
        Returns: string
      }
      device_identity_uid_is_fingerprint_form: {
        Args: { p_hardware_uid: string }
        Returns: boolean
      }
      device_identity_uid_is_wellformed: {
        Args: { p_hardware_uid: string }
        Returns: boolean
      }
      device_rollout_bucket: {
        Args: { p_hardware_uid: string; p_release_id: string }
        Returns: number
      }
      devices: {
        Args: {
          membership: Omit<
            Database["public"]["Tables"]["device_memberships"]["Row"],
            Database["public"]["Tables"]["device_memberships"]["ComputedFields"]
          >
        }
        Returns: {
          account_removal_completed_at: string | null
          account_removal_completion:
            | Database["public"]["Enums"]["device_account_removal_completion"]
            | null
          account_removal_deadline_at: string | null
          account_removal_mode:
            | Database["public"]["Enums"]["device_account_removal_mode"]
            | null
          account_removal_requested_at: string | null
          account_removal_state: Database["public"]["Enums"]["device_account_removal_state"]
          ambient_auto: boolean
          audio_default_cue: string
          audio_volume_percent: number
          board_id: string | null
          brightness: number
          case_color: string | null
          created_at: string
          day_reset_time: string
          device_auth_token_hash: string | null
          firmware_channel: string
          firmware_version: string
          flash_for_following: boolean
          flash_quiet_hours: boolean
          hardware_profile: string
          hardware_uid: string
          id: string
          last_factory_reset_at: string | null
          last_runtime_revision: number
          last_seen_at: string | null
          last_snapshot_at: string | null
          last_snapshot_hash: string | null
          last_sync_at: string | null
          name: string
          palette_custom: NonNullable<Json>
          palette_preset: string
          recipe_engine: number
          recipe_engine_firmware_version: string | null
          recipe_id: string
          reclaim_user_id: string | null
          recovery_state: Database["public"]["Enums"]["device_recovery_state"]
          reset_epoch: number
          reward_artwork_id: string | null
          reward_enabled: boolean
          reward_trigger: Database["public"]["Enums"]["device_reward_trigger"]
          reward_type: Database["public"]["Enums"]["device_reward_type"]
          timezone: string
          updated_at: string
          week_start: Database["public"]["Enums"]["device_week_start"]
          weekly_target: number
        }
        SetofOptions: {
          from: "device_memberships"
          to: "devices"
          isOneToOne: true
          isSetofReturn: true
        }
      }
      email_lifecycle_activity_snapshot: {
        Args: { p_checkpoint_week: number; p_now?: string; p_user_id: string }
        Returns: Json
      }
      enqueue_due_lifecycle_emails: {
        Args: { p_limit?: number; p_now?: string }
        Returns: Json
      }
      enroll_device_identity: {
        Args: {
          p_device_auth_token: string
          p_hardware_uid: string
          p_identity_alg: string
          p_identity_key: string
        }
        Returns: Json
      }
      enter_wifi_recovery_from_app: {
        Args: { p_device_id: string; p_request_id?: string }
        Returns: Json
      }
      factory_reset_and_remove_device_from_app: {
        Args: { p_device_id: string; p_request_id?: string }
        Returns: Json
      }
      fail_unsendable_device_command: {
        Args: { p_command_id: string; p_reason: string }
        Returns: boolean
      }
      finalize_device_account_removal: {
        Args: {
          p_actor_user_id?: string
          p_completion?: Database["public"]["Enums"]["device_account_removal_completion"]
          p_device_id: string
        }
        Returns: {
          account_removal_completed_at: string | null
          account_removal_completion:
            | Database["public"]["Enums"]["device_account_removal_completion"]
            | null
          account_removal_deadline_at: string | null
          account_removal_mode:
            | Database["public"]["Enums"]["device_account_removal_mode"]
            | null
          account_removal_requested_at: string | null
          account_removal_state: Database["public"]["Enums"]["device_account_removal_state"]
          ambient_auto: boolean
          audio_default_cue: string
          audio_volume_percent: number
          board_id: string | null
          brightness: number
          case_color: string | null
          created_at: string
          day_reset_time: string
          device_auth_token_hash: string | null
          firmware_channel: string
          firmware_version: string
          flash_for_following: boolean
          flash_quiet_hours: boolean
          hardware_profile: string
          hardware_uid: string
          id: string
          last_factory_reset_at: string | null
          last_runtime_revision: number
          last_seen_at: string | null
          last_snapshot_at: string | null
          last_snapshot_hash: string | null
          last_sync_at: string | null
          name: string
          palette_custom: NonNullable<Json>
          palette_preset: string
          recipe_engine: number
          recipe_engine_firmware_version: string | null
          recipe_id: string
          reclaim_user_id: string | null
          recovery_state: Database["public"]["Enums"]["device_recovery_state"]
          reset_epoch: number
          reward_artwork_id: string | null
          reward_enabled: boolean
          reward_trigger: Database["public"]["Enums"]["device_reward_trigger"]
          reward_type: Database["public"]["Enums"]["device_reward_type"]
          timezone: string
          updated_at: string
          week_start: Database["public"]["Enums"]["device_week_start"]
          weekly_target: number
        }
        SetofOptions: {
          from: "*"
          to: "devices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      finalize_devices_for_account_deletion: {
        Args: { p_user_id: string }
        Returns: number
      }
      finalize_stale_device_account_removals_for_user: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      firmware_version_below_identity_floor: {
        Args: { p_firmware_version: string }
        Returns: boolean
      }
      follow_boards: { Args: { p_board_ids: string[]; p_user_id: string }; Returns: Json }
      follow_person: { Args: { p_user_id: string }; Returns: Json }
      forget_notification_phone: {
        Args: { p_token: string }
        Returns: undefined
      }
      forget_device_identity_from_app: {
        Args: { p_device_id: string }
        Returns: Json
      }
      generate_share_code: { Args: { p_length?: number }; Returns: string }
      get_automatic_updates: { Args: { p_device_id: string }; Returns: boolean }
      set_automatic_updates: { Args: { p_device_id: string; p_enabled: boolean }; Returns: boolean }
      get_community_person: { Args: { p_handle: string }; Returns: Json }
      get_device_firmware_update_summary: {
        Args: { p_app_version?: string; p_device_id: string }
        Returns: {
          availability_reason: string
          available_firmware_version: string
          available_install_policy: Database["public"]["Enums"]["firmware_release_install_policy"]
          available_release_id: string
          can_request_update: boolean
          confirmed_release_id: string
          current_firmware_channel: string
          current_firmware_version: string
          current_state: Database["public"]["Enums"]["device_firmware_ota_state"]
          device_id: string
          last_failure_code: string
          last_failure_detail: string
          last_reported_at: string
          last_requested_at: string
          minimum_app_version: string
          minimum_confirmed_firmware_version: string
          ota_completed_at: string
          ota_started_at: string
          reported_firmware_version: string
          target_release_id: string
          update_available: boolean
        }[]
      }
      get_email_lifecycle_recipient_email: {
        Args: { p_user_id: string }
        Returns: string
      }
      hash_claim_token: { Args: { p_claim_token: string }; Returns: string }
      history_week_start: {
        Args: {
          p_local_date: string
          p_week_start: Database["public"]["Enums"]["device_week_start"]
        }
        Returns: string
      }
      hold_devices_for_account_deletion: {
        Args: { p_deadline_at?: string; p_user_id: string }
        Returns: string[]
      }
      is_device_member: {
        Args: {
          p_device_id: string
          p_roles?: Database["public"]["Enums"]["device_membership_role"][]
          p_statuses?: Database["public"]["Enums"]["device_membership_status"][]
        }
        Returns: boolean
      }
      is_device_owner: { Args: { p_device_id: string }; Returns: boolean }
      is_email_pending_deletion: { Args: { p_email: string }; Returns: Json }
      is_valid_device_timezone: {
        Args: { p_timezone: string }
        Returns: boolean
      }
      issue_device_mqtt_credentials: {
        Args: { p_device_auth_token: string; p_hardware_uid: string }
        Returns: {
          mqtt_password: string
          mqtt_username: string
        }[]
      }
      join_community: {
        Args: {
          p_age_confirmed?: boolean
          p_display_name: string
          p_handle: string
        }
        Returns: Json
      }
      keep_board_days_from_app: { Args: { p_device_id: string }; Returns: Json }
      keep_habit_in_app: { Args: { p_device_id: string }; Returns: Json }
      leave_community: { Args: Record<PropertyKey, never>; Returns: Json }
      leave_shared_board: {
        Args: { p_device_id: string; p_membership_id: string }
        Returns: {
          approved_at: string | null
          approved_by_user_id: string | null
          celebration_audio_cue: string
          celebration_dwell_seconds: number
          celebration_enabled: boolean
          celebration_transition: string
          celebration_transition_speed: string
          created_at: string
          device_id: string
          id: string
          reminder_enabled: boolean
          reminder_time: string | null
          role: Database["public"]["Enums"]["device_membership_role"]
          status: Database["public"]["Enums"]["device_membership_status"]
          updated_at: string
          user_id: string
          via_community: boolean
        }
        SetofOptions: {
          from: "*"
          to: "device_memberships"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      lift_expired_community_hides: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      list_active_device_mqtt_credentials: {
        Args: Record<PropertyKey, never>
        Returns: {
          device_id: string
          hardware_uid: string
          mqtt_password: string
          mqtt_username: string
        }[]
      }
      list_blocked_users: {
        Args: Record<PropertyKey, never>
        Returns: {
          blocked_at: string
          display_name: string
          handle: string
          user_id: string
        }[]
      }
      list_broker_revocations_since: {
        Args: { p_after: string }
        Returns: {
          created_at: string
          holder_changed: boolean
          mqtt_username: string
        }[]
      }
      list_community_boards: {
        Args: { p_before_activity?: string; p_before_board_id?: string }
        Returns: {
          anchor_date: string
          avatar_url: string
          board_days: Json
          board_id: string
          current_week_start: string
          day_log: Json
          display_name: string
          habit_name: string
          handle: string
          is_following: boolean
          is_new: boolean
          last_activity_at: string
          owner_user_id: string
          palette_custom: Json
          palette_preset: string
          recipe_id: string
          today_row: number
          weekly_target: number
        }[]
      }
      list_device_history_metrics_for_user: {
        Args: Record<PropertyKey, never>
        Returns: {
          current_daily_minimum: string
          current_habit_name: string
          current_habit_started_on_local: string
          current_recipe_id: string
          current_streak_days: number
          current_weekly_target: number
          days_logged_total: number
          device_id: string
          goal_weeks_total: number
          history_era_started_at: string
          recorded_days_total: number
          successful_weeks_total: number
          visible_week_targets: Json
        }[]
      }
      list_device_share_requests: {
        Args: { p_device_id: string }
        Returns: {
          created_at: string
          id: string
          requester_avatar_url: string
          requester_display_name: string
          requester_user_id: string
          status: Database["public"]["Enums"]["device_share_request_status"]
        }[]
      }
      list_device_viewers: {
        Args: { p_device_id: string }
        Returns: {
          approved_at: string
          avatar_url: string
          display_name: string
          membership_id: string
          user_id: string
        }[]
      }
      list_following: {
        Args: Record<PropertyKey, never>
        Returns: {
          avatar_url: string
          board_id: string
          display_name: string
          flash_dwell_seconds: number
          flash_enabled: boolean
          flash_transition: string
          flash_transition_speed: string
          handle: string
          only_these: boolean
          owner_user_id: string
          since: string
          source: string
          status: string
        }[]
      }
      list_following_boards: {
        Args: Record<PropertyKey, never>
        Returns: {
          anchor_date: string
          avatar_url: string
          board_days: Json
          board_id: string
          current_week_start: string
          day_log: Json
          display_name: string
          flash_dwell_seconds: number
          flash_enabled: boolean
          flash_transition: string
          flash_transition_speed: string
          habit_name: string
          handle: string
          last_activity_at: string
          last_check_in_at: string
          owner_user_id: string
          palette_custom: Json
          palette_preset: string
          recipe_id: string
          since: string
          today_row: number
          weekly_target: number
        }[]
      }
      list_incoming_follow_requests: {
        Args: Record<PropertyKey, never>
        Returns: {
          avatar_url: string
          created_at: string
          display_name: string
          handle: string
          legacy_board_id: string
          requester_user_id: string
        }[]
      }
      list_my_followers: {
        Args: Record<PropertyKey, never>
        Returns: {
          avatar_url: string
          board_id: string
          display_name: string
          follower_user_id: string
          handle: string
          only_these: boolean
          since: string
          source: string
        }[]
      }
      list_restorable_board_backups_for_user: {
        Args: { p_device_id?: string }
        Returns: {
          backed_up_at: string
          backup_id: string
          board_id: string
          board_name: string
          source_device_id: string
          source_device_name: string
        }[]
      }
      list_shared_board_history_metrics_for_user: {
        Args: { p_device_ids: string[] }
        Returns: {
          current_daily_minimum: string
          current_habit_name: string
          current_habit_started_on_local: string
          current_recipe_id: string
          current_streak_days: number
          current_weekly_target: number
          days_logged_total: number
          device_id: string
          goal_weeks_total: number
          history_era_started_at: string
          recorded_days_total: number
          successful_weeks_total: number
          visible_week_targets: Json
        }[]
      }
      list_shared_board_owners: {
        Args: { p_device_ids: string[] }
        Returns: {
          device_id: string
          owner_avatar_url: string
          owner_display_name: string
          owner_user_id: string
        }[]
      }
      logical_local_date_for_timestamp: {
        Args: {
          p_day_reset_time?: string
          p_timestamp: string
          p_timezone?: string
        }
        Returns: string
      }
      mark_device_onboarding_waiting: {
        Args: { p_session_id: string }
        Returns: {
          bootstrap_day_reset_time: string | null
          bootstrap_timezone: string | null
          bound_at: string | null
          bound_hardware_uid: string | null
          cancelled_at: string | null
          claim_token_hash: string
          claim_token_prefix: string
          claimed_at: string | null
          created_at: string
          device_id: string | null
          expected_device_id: string | null
          expires_at: string
          finalized_at: string | null
          flow_kind: string
          hardware_profile_hint: string | null
          id: string
          last_error: string | null
          status: Database["public"]["Enums"]["device_onboarding_status"]
          updated_at: string
          user_id: string
          waiting_for_device_at: string | null
        }
        SetofOptions: {
          from: "*"
          to: "device_onboarding_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      mark_first_habit_created_for_email_lifecycle: {
        Args: {
          p_device_id: string
          p_habit_started_on_local?: string
          p_history_era?: number
        }
        Returns: Json
      }
      moderate_community_user: {
        Args: { p_action: string; p_note?: string; p_user_id: string }
        Returns: Json
      }
      next_device_history_era: {
        Args: { p_device_id: string }
        Returns: number
      }
      operator_activate_firmware_release: {
        Args: { p_release_id: string }
        Returns: {
          allowlist_count: number
          archived_release_id: string
          archived_release_status: Database["public"]["Enums"]["firmware_release_status"]
          firmware_version: string
          previous_stable_release_id: string
          release_id: string
          rollout_mode: Database["public"]["Enums"]["firmware_release_rollout_mode"]
          rollout_value: number
          status: Database["public"]["Enums"]["firmware_release_status"]
          updated_at: string
        }[]
      }
      operator_release_device: {
        Args: {
          p_device_id: string
          p_reason: string
          p_reclaim_user_id?: string
        }
        Returns: {
          account_removal_completed_at: string | null
          account_removal_completion:
            | Database["public"]["Enums"]["device_account_removal_completion"]
            | null
          account_removal_deadline_at: string | null
          account_removal_mode:
            | Database["public"]["Enums"]["device_account_removal_mode"]
            | null
          account_removal_requested_at: string | null
          account_removal_state: Database["public"]["Enums"]["device_account_removal_state"]
          ambient_auto: boolean
          audio_default_cue: string
          audio_volume_percent: number
          board_id: string | null
          brightness: number
          case_color: string | null
          created_at: string
          day_reset_time: string
          device_auth_token_hash: string | null
          firmware_channel: string
          firmware_version: string
          flash_for_following: boolean
          flash_quiet_hours: boolean
          hardware_profile: string
          hardware_uid: string
          id: string
          last_factory_reset_at: string | null
          last_runtime_revision: number
          last_seen_at: string | null
          last_snapshot_at: string | null
          last_snapshot_hash: string | null
          last_sync_at: string | null
          name: string
          palette_custom: NonNullable<Json>
          palette_preset: string
          recipe_engine: number
          recipe_engine_firmware_version: string | null
          recipe_id: string
          reclaim_user_id: string | null
          recovery_state: Database["public"]["Enums"]["device_recovery_state"]
          reset_epoch: number
          reward_artwork_id: string | null
          reward_enabled: boolean
          reward_trigger: Database["public"]["Enums"]["device_reward_trigger"]
          reward_type: Database["public"]["Enums"]["device_reward_type"]
          timezone: string
          updated_at: string
          week_start: Database["public"]["Enums"]["device_week_start"]
          weekly_target: number
        }
        SetofOptions: {
          from: "*"
          to: "devices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      operator_revoke_device_identity: {
        Args: { p_device_id: string; p_reason: string }
        Returns: Json
      }
      operator_rollback_firmware_release: {
        Args: { p_release_id: string }
        Returns: {
          rollback_target_release_id: string
          rollback_target_status: Database["public"]["Enums"]["firmware_release_status"]
          rolled_back_release_id: string
          rolled_back_status: Database["public"]["Enums"]["firmware_release_status"]
          updated_at: string
        }[]
      }
      operator_set_firmware_release_rollout: {
        Args: {
          p_hardware_uids?: string[]
          p_release_id: string
          p_rollout_mode?: Database["public"]["Enums"]["firmware_release_rollout_mode"]
          p_rollout_value?: number
        }
        Returns: {
          allowlist_count: number
          release_id: string
          rollout_mode: Database["public"]["Enums"]["firmware_release_rollout_mode"]
          rollout_value: number
          status: Database["public"]["Enums"]["firmware_release_status"]
          updated_at: string
        }[]
      }
      persist_visible_week_targets_for_history_era: {
        Args: {
          p_board_id: string
          p_current_week_start: string
          p_fallback_weekly_target: number
          p_history_era: number
          p_week_targets: Json
        }
        Returns: undefined
      }
      preregister_factory_device_identity: {
        Args: {
          p_firmware_version?: string
          p_hardware_profile?: string
          p_hardware_uid: string
          p_name?: string
        }
        Returns: {
          account_removal_completed_at: string | null
          account_removal_completion:
            | Database["public"]["Enums"]["device_account_removal_completion"]
            | null
          account_removal_deadline_at: string | null
          account_removal_mode:
            | Database["public"]["Enums"]["device_account_removal_mode"]
            | null
          account_removal_requested_at: string | null
          account_removal_state: Database["public"]["Enums"]["device_account_removal_state"]
          ambient_auto: boolean
          audio_default_cue: string
          audio_volume_percent: number
          board_id: string | null
          brightness: number
          case_color: string | null
          created_at: string
          day_reset_time: string
          device_auth_token_hash: string | null
          firmware_channel: string
          firmware_version: string
          flash_for_following: boolean
          flash_quiet_hours: boolean
          hardware_profile: string
          hardware_uid: string
          id: string
          last_factory_reset_at: string | null
          last_runtime_revision: number
          last_seen_at: string | null
          last_snapshot_at: string | null
          last_snapshot_hash: string | null
          last_sync_at: string | null
          name: string
          palette_custom: NonNullable<Json>
          palette_preset: string
          recipe_engine: number
          recipe_engine_firmware_version: string | null
          recipe_id: string
          reclaim_user_id: string | null
          recovery_state: Database["public"]["Enums"]["device_recovery_state"]
          reset_epoch: number
          reward_artwork_id: string | null
          reward_enabled: boolean
          reward_trigger: Database["public"]["Enums"]["device_reward_trigger"]
          reward_type: Database["public"]["Enums"]["device_reward_type"]
          timezone: string
          updated_at: string
          week_start: Database["public"]["Enums"]["device_week_start"]
          weekly_target: number
        }
        SetofOptions: {
          from: "*"
          to: "devices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      process_pending_account_deletions: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      pull_device_commands: {
        Args: {
          p_device_auth_token: string
          p_hardware_uid: string
          p_limit?: number
        }
        Returns: {
          applied_at: string | null
          delivered_at: string | null
          device_id: string
          failed_at: string | null
          id: string
          kind: Database["public"]["Enums"]["device_command_kind"]
          last_error: string | null
          payload: NonNullable<Json>
          request_key: string | null
          requested_at: string
          requested_by_user_id: string | null
          status: Database["public"]["Enums"]["device_command_status"]
        }[]
        SetofOptions: {
          from: "*"
          to: "device_commands"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      purge_aged_community_actions: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      purge_aged_device_commands: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      purge_aged_device_identity_events: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      purge_aged_runtime_snapshots: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      queue_board_recipe_for_device: {
        Args: { p_device_id: string; p_new_request?: boolean }
        Returns: string
      }
      queue_device_command: {
        Args: {
          p_device_id: string
          p_kind: Database["public"]["Enums"]["device_command_kind"]
          p_payload?: Json
          p_request_key?: string
        }
        Returns: {
          applied_at: string | null
          delivered_at: string | null
          device_id: string
          failed_at: string | null
          id: string
          kind: Database["public"]["Enums"]["device_command_kind"]
          last_error: string | null
          payload: NonNullable<Json>
          request_key: string | null
          requested_at: string
          requested_by_user_id: string | null
          status: Database["public"]["Enums"]["device_command_status"]
        }
        SetofOptions: {
          from: "*"
          to: "device_commands"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      queue_email_vendor_deletion_for_user: {
        Args: { p_metadata?: Json; p_provider?: string; p_user_id: string }
        Returns: undefined
      }
      queue_factory_reset_for_user_devices: {
        Args: { p_user_id: string }
        Returns: number
      }
      queue_friend_celebration_from_device: {
        Args: {
          p_board_days: Json
          p_current_week_start: string
          p_day_log?: Json
          p_device_auth_token: string
          p_emitted_at?: string
          p_hardware_uid: string
          p_palette_custom?: Json
          p_palette_preset: string
          p_recipe?: Json
          p_source_local_date: string
          p_today_row: number
          p_week_targets?: Json
          p_weekly_target: number
        }
        Returns: Json
      }
      reconcile_device_firmware_ota_status_from_device_state: {
        Args: { p_device_id: string }
        Returns: {
          command_id: string | null
          confirmed_release_id: string | null
          created_at: string
          current_state:
            | Database["public"]["Enums"]["device_firmware_ota_state"]
            | null
          device_id: string
          install_request_id: string | null
          last_event_id: string | null
          last_failure_code: string | null
          last_failure_detail: string | null
          last_reported_at: string | null
          last_requested_at: string | null
          ota_completed_at: string | null
          ota_started_at: string | null
          reported_firmware_version: string | null
          target_release_id: string | null
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "device_firmware_ota_statuses"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      record_broker_credential_event: {
        Args: {
          p_device_id: string
          p_hardware_uid: string
          p_holder_changed: boolean
          p_kind: string
          p_mqtt_username: string
          p_user_id: string
        }
        Returns: undefined
      }
      record_day_state_event: {
        Args: {
          p_client_event_id?: string
          p_device_event_id?: string
          p_device_id: string
          p_effective_at?: string
          p_is_done: boolean
          p_local_date: string
          p_source?: Database["public"]["Enums"]["device_event_source"]
        }
        Returns: {
          actor_user_id: string | null
          client_event_id: string | null
          created_at: string
          desired_state: boolean
          device_event_id: string | null
          device_id: string
          effective_at: string
          history_era: number
          id: string
          local_date: string
          source: Database["public"]["Enums"]["device_event_source"]
        }
        SetofOptions: {
          from: "*"
          to: "device_day_events"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      record_day_state_from_device: {
        Args: {
          p_device_auth_token: string
          p_device_event_id: string
          p_effective_at?: string
          p_hardware_uid: string
          p_is_done: boolean
          p_local_date: string
        }
        Returns: {
          actor_user_id: string | null
          client_event_id: string | null
          created_at: string
          desired_state: boolean
          device_event_id: string | null
          device_id: string
          effective_at: string
          history_era: number
          id: string
          local_date: string
          source: Database["public"]["Enums"]["device_event_source"]
        }
        SetofOptions: {
          from: "*"
          to: "device_day_events"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      record_device_identity_event: {
        Args: {
          p_device_id: string
          p_hardware_uid: string
          p_kind: string
          p_note?: string
          p_user_id: string
        }
        Returns: undefined
      }
      redeem_device_claim_internal: {
        Args: {
          p_claim_token: string
          p_device_auth_token: string
          p_firmware_version: string
          p_hardware_profile: string
          p_hardware_uid: string
          p_identity_alg: string
          p_identity_key: string
          p_identity_proof: string
          p_name: string
          p_reset_epoch: number
          p_via_identity: boolean
        }
        Returns: Json
      }
      redeem_device_claim_with_identity: {
        Args: {
          p_claim_token: string
          p_device_auth_token: string
          p_firmware_version?: string
          p_hardware_profile?: string
          p_hardware_uid: string
          p_identity_alg?: string
          p_identity_key?: string
          p_identity_proof?: string
          p_name?: string
          p_reset_epoch?: number
        }
        Returns: Json
      }
      redeem_device_onboarding_claim: {
        Args: {
          p_claim_token: string
          p_device_auth_token?: string
          p_firmware_version?: string
          p_hardware_profile?: string
          p_hardware_uid: string
          p_name?: string
          p_reset_epoch?: number
        }
        Returns: {
          bootstrap_day_reset_time: string | null
          bootstrap_timezone: string | null
          bound_at: string | null
          bound_hardware_uid: string | null
          cancelled_at: string | null
          claim_token_hash: string
          claim_token_prefix: string
          claimed_at: string | null
          created_at: string
          device_id: string | null
          expected_device_id: string | null
          expires_at: string
          finalized_at: string | null
          flow_kind: string
          hardware_profile_hint: string | null
          id: string
          last_error: string | null
          status: Database["public"]["Enums"]["device_onboarding_status"]
          updated_at: string
          user_id: string
          waiting_for_device_at: string | null
        }
        SetofOptions: {
          from: "*"
          to: "device_onboarding_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      get_notification_choices: {
        Args: never
        Returns: Json
      }
      keep_widget_phone: {
        Args: { p_app: string; p_key: string; p_sandbox: boolean; p_timezone: string }
        Returns: boolean
      }
      register_notification_phone: {
        Args: { p_app: string; p_sandbox: boolean; p_timezone: string; p_token: string }
        Returns: undefined
      }
      cheer_people: {
        Args: { p_boards?: string[]; p_days?: string[]; p_times?: number; p_user_ids: string[] }
        Returns: Json
      }
      allow_nudges: { Args: { p_allowed: boolean }; Returns: undefined };
      get_nudge_history: { Args: never; Returns: Json };
      get_nudges: { Args: never; Returns: Json };
      hide_nudge_words: { Args: { p_hidden: boolean }; Returns: undefined };
      get_my_color: { Args: never; Returns: Json };
      set_my_color: { Args: { p_color: string | null }; Returns: undefined };
      report_nudge: { Args: { p_id: string; p_reason: string }; Returns: Json };
      send_nudge: { Args: { p_board_id: string; p_day: string; p_message: string }; Returns: Json };
      get_cheers: {
        Args: never
        Returns: Json
      }
      see_cheers: {
        Args: { p_ids: string[] }
        Returns: undefined
      }
      set_notification_choices: {
        Args: { p_checkins: boolean; p_cheer: boolean; p_followers: boolean; p_nudge?: boolean; p_people: boolean; p_restart: boolean; p_week: boolean }
        Returns: undefined
      }
      register_factory_device: {
        Args: {
          p_device_auth_token: string
          p_firmware_version?: string
          p_hardware_profile?: string
          p_hardware_uid: string
          p_name?: string
        }
        Returns: {
          account_removal_completed_at: string | null
          account_removal_completion:
            | Database["public"]["Enums"]["device_account_removal_completion"]
            | null
          account_removal_deadline_at: string | null
          account_removal_mode:
            | Database["public"]["Enums"]["device_account_removal_mode"]
            | null
          account_removal_requested_at: string | null
          account_removal_state: Database["public"]["Enums"]["device_account_removal_state"]
          ambient_auto: boolean
          audio_default_cue: string
          audio_volume_percent: number
          board_id: string | null
          brightness: number
          case_color: string | null
          created_at: string
          day_reset_time: string
          device_auth_token_hash: string | null
          firmware_channel: string
          firmware_version: string
          flash_for_following: boolean
          flash_quiet_hours: boolean
          hardware_profile: string
          hardware_uid: string
          id: string
          last_factory_reset_at: string | null
          last_runtime_revision: number
          last_seen_at: string | null
          last_snapshot_at: string | null
          last_snapshot_hash: string | null
          last_sync_at: string | null
          name: string
          palette_custom: NonNullable<Json>
          palette_preset: string
          recipe_engine: number
          recipe_engine_firmware_version: string | null
          recipe_id: string
          reclaim_user_id: string | null
          recovery_state: Database["public"]["Enums"]["device_recovery_state"]
          reset_epoch: number
          reward_artwork_id: string | null
          reward_enabled: boolean
          reward_trigger: Database["public"]["Enums"]["device_reward_trigger"]
          reward_type: Database["public"]["Enums"]["device_reward_type"]
          timezone: string
          updated_at: string
          week_start: Database["public"]["Enums"]["device_week_start"]
          weekly_target: number
        }
        SetofOptions: {
          from: "*"
          to: "devices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      reject_device_view_request: {
        Args: { p_request_id: string }
        Returns: {
          approved_by_user_id: string | null
          created_at: string
          device_id: string
          id: string
          requester_user_id: string
          responded_at: string | null
          share_code_id: string | null
          status: Database["public"]["Enums"]["device_share_request_status"]
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "device_share_requests"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      remove_all_board_followers: {
        Args: { p_device_id: string }
        Returns: number
      }
      remove_device_from_account_from_app: {
        Args: {
          p_device_id: string
          p_remote_reset?: boolean
          p_request_id?: string
        }
        Returns: Json
      }
      remove_follower: { Args: { p_follower_user_id: string }; Returns: Json }
      remove_profile_avatar_objects: {
        Args: { p_user_id: string }
        Returns: number
      }
      report_device_factory_reset: {
        Args: {
          p_device_auth_token: string
          p_hardware_uid: string
          p_reset_epoch?: number
        }
        Returns: {
          account_removal_completed_at: string | null
          account_removal_completion:
            | Database["public"]["Enums"]["device_account_removal_completion"]
            | null
          account_removal_deadline_at: string | null
          account_removal_mode:
            | Database["public"]["Enums"]["device_account_removal_mode"]
            | null
          account_removal_requested_at: string | null
          account_removal_state: Database["public"]["Enums"]["device_account_removal_state"]
          ambient_auto: boolean
          audio_default_cue: string
          audio_volume_percent: number
          board_id: string | null
          brightness: number
          case_color: string | null
          created_at: string
          day_reset_time: string
          device_auth_token_hash: string | null
          firmware_channel: string
          firmware_version: string
          flash_for_following: boolean
          flash_quiet_hours: boolean
          hardware_profile: string
          hardware_uid: string
          id: string
          last_factory_reset_at: string | null
          last_runtime_revision: number
          last_seen_at: string | null
          last_snapshot_at: string | null
          last_snapshot_hash: string | null
          last_sync_at: string | null
          name: string
          palette_custom: NonNullable<Json>
          palette_preset: string
          recipe_engine: number
          recipe_engine_firmware_version: string | null
          recipe_id: string
          reclaim_user_id: string | null
          recovery_state: Database["public"]["Enums"]["device_recovery_state"]
          reset_epoch: number
          reward_artwork_id: string | null
          reward_enabled: boolean
          reward_trigger: Database["public"]["Enums"]["device_reward_trigger"]
          reward_type: Database["public"]["Enums"]["device_reward_type"]
          timezone: string
          updated_at: string
          week_start: Database["public"]["Enums"]["device_week_start"]
          weekly_target: number
        }
        SetofOptions: {
          from: "*"
          to: "devices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      report_device_ota_progress: {
        Args: {
          p_device_auth_token: string
          p_failure_code?: string
          p_failure_detail?: string
          p_firmware_version?: string
          p_hardware_uid: string
          p_release_id: string
          p_state: Database["public"]["Enums"]["device_firmware_ota_state"]
        }
        Returns: {
          command_id: string | null
          confirmed_release_id: string | null
          created_at: string
          current_state:
            | Database["public"]["Enums"]["device_firmware_ota_state"]
            | null
          device_id: string
          install_request_id: string | null
          last_event_id: string | null
          last_failure_code: string | null
          last_failure_detail: string | null
          last_reported_at: string | null
          last_requested_at: string | null
          ota_completed_at: string | null
          ota_started_at: string | null
          reported_firmware_version: string | null
          target_release_id: string | null
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "device_firmware_ota_statuses"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      report_user: {
        Args: { p_details?: string; p_reason: string; p_user_id: string }
        Returns: Json
      }
      request_account_deletion: {
        Args: { p_note?: string; p_source?: string }
        Returns: Json
      }
      request_day_state_from_app: {
        Args: {
          p_base_revision?: number
          p_client_event_id?: string
          p_device_id: string
          p_effective_at?: string
          p_is_done: boolean
          p_local_date: string
        }
        Returns: Json
      }
      request_device_factory_reset_from_app: {
        Args: { p_device_id: string; p_request_id?: string }
        Returns: Json
      }
      request_device_view_access: {
        Args: { p_code: string }
        Returns: {
          approved_by_user_id: string | null
          created_at: string
          device_id: string
          id: string
          requester_user_id: string
          responded_at: string | null
          share_code_id: string | null
          status: Database["public"]["Enums"]["device_share_request_status"]
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "device_share_requests"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      request_runtime_snapshot_from_app: {
        Args: { p_device_id: string; p_request_id?: string }
        Returns: Json
      }
      reset_device_history_from_app: {
        Args: {
          p_daily_minimum: string
          p_device_id: string
          p_habit_name: string
          p_request_id?: string
          p_weekly_target: number
        }
        Returns: Json
      }
      resolve_board_goal_for_week: {
        Args: {
          p_board_id: string
          p_fallback_weekly_target: number
          p_history_era: number
          p_week_start: string
        }
        Returns: number
      }
      resolve_board_weekly_target_for_week: {
        Args: {
          p_board_id: string
          p_fallback_weekly_target: number
          p_history_era: number
          p_week_start: string
        }
        Returns: number
      }
      restore_board_backup_to_device: {
        Args: {
          p_backup_id: string
          p_device_id: string
          p_request_id?: string
        }
        Returns: Json
      }
      restore_board_snapshot_to_device_from_app: {
        Args: {
          p_board_days: Json
          p_board_id: string
          p_current_week_start: string
          p_day_log?: Json
          p_device_id: string
          p_habit_started_on_local?: string
          p_request_id?: string
          p_settings: Json
          p_source_snapshot_revision?: number
          p_today_row: number
          p_week_targets?: Json
        }
        Returns: Json
      }
      restore_current_board_to_device_from_app: {
        Args: { p_device_id: string; p_request_id?: string }
        Returns: Json
      }
      move_app_habit_to_board: {
        Args: {
          p_replaces_days?: boolean
          p_request_id?: string
          p_source_board_id: string
          p_target_device_id: string
        }
        Returns: Json
      }
      show_app_habit: {
        Args: { p_device_id: string; p_display_name?: string }
        Returns: Json
      }
      restore_owned_board_to_device_from_app: {
        Args: {
          p_request_id?: string
          p_source_board_id?: string
          p_target_device_id: string
        }
        Returns: Json
      }
      revoke_device_mqtt_credentials: {
        Args: { p_device_id: string; p_holder_changed: boolean }
        Returns: undefined
      }
      revoke_device_viewer_membership: {
        Args: { p_device_id: string; p_membership_id: string }
        Returns: {
          approved_at: string | null
          approved_by_user_id: string | null
          celebration_audio_cue: string
          celebration_dwell_seconds: number
          celebration_enabled: boolean
          celebration_transition: string
          celebration_transition_speed: string
          created_at: string
          device_id: string
          id: string
          reminder_enabled: boolean
          reminder_time: string | null
          role: Database["public"]["Enums"]["device_membership_role"]
          status: Database["public"]["Enums"]["device_membership_status"]
          updated_at: string
          user_id: string
          via_community: boolean
        }
        SetofOptions: {
          from: "*"
          to: "device_memberships"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      rotate_device_share_code: {
        Args: { p_device_id: string }
        Returns: {
          code: string
          created_at: string
          created_by_user_id: string | null
          device_id: string
          expires_at: string | null
          id: string
          is_active: boolean
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "device_share_codes"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      runtime_week_targets_json_is_valid: {
        Args: { p_week_targets: Json }
        Returns: boolean
      }
      save_email_preferences_from_app: {
        Args: {
          p_all_non_service_email_enabled: boolean
          p_board_progress_enabled: boolean
          p_habit_coaching_enabled: boolean
          p_product_news_enabled: boolean
        }
        Returns: {
          all_non_service_email_enabled: boolean
          board_progress_enabled: boolean
          created_at: string
          habit_coaching_enabled: boolean
          product_news_enabled: boolean
          source: string
          updated_at: string
          user_id: string
        }
        SetofOptions: {
          from: "*"
          to: "email_preferences"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      scrub_user_for_pending_deletion: {
        Args: { p_user_id: string }
        Returns: undefined
      }
      search_community: {
        Args: { p_query: string }
        Returns: {
          avatar_url: string
          display_name: string
          handle: string
          has_public_boards: boolean
          has_request_boards: boolean
          relation: string
          user_id: string
        }[]
      }
      send_problem_report: {
        Args: { p_details?: Json; p_message: string }
        Returns: Json
      }
      send_board_art_from_app: {
        Args: { p_choice: Json; p_device_id: string }
        Returns: Json
      }
      set_active_habit_start_date_from_app: {
        Args: { p_device_id: string; p_habit_started_on_local: string }
        Returns: Json
      }
      set_board_flash_for_followers: {
        Args: { p_board_id: string; p_enabled: boolean }
        Returns: Json
      }
      set_case_color: { Args: { p_color: string; p_device_id: string }; Returns: string }
      set_board_visibility: {
        Args: {
          p_device_id: string
          p_visibility: Database["public"]["Enums"]["board_visibility"]
        }
        Returns: Json
      }
      set_follow_flash: {
        Args: {
          p_board_id: string
          p_dwell_seconds?: number
          p_enabled?: boolean
          p_transition?: string
          p_transition_speed?: string
        }
        Returns: Json
      }
      set_shared_board_celebration_enabled: {
        Args: {
          p_device_id: string
          p_enabled: boolean
          p_membership_id: string
        }
        Returns: {
          approved_at: string | null
          approved_by_user_id: string | null
          celebration_audio_cue: string
          celebration_dwell_seconds: number
          celebration_enabled: boolean
          celebration_transition: string
          celebration_transition_speed: string
          created_at: string
          device_id: string
          id: string
          reminder_enabled: boolean
          reminder_time: string | null
          role: Database["public"]["Enums"]["device_membership_role"]
          status: Database["public"]["Enums"]["device_membership_status"]
          updated_at: string
          user_id: string
          via_community: boolean
        }
        SetofOptions: {
          from: "*"
          to: "device_memberships"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      set_shared_board_celebration_preferences:
        | {
            Args: {
              p_device_id: string
              p_dwell_seconds?: number
              p_enabled?: boolean
              p_membership_id: string
              p_transition?: string
              p_transition_speed?: string
            }
            Returns: {
              approved_at: string | null
              approved_by_user_id: string | null
              celebration_audio_cue: string
              celebration_dwell_seconds: number
              celebration_enabled: boolean
              celebration_transition: string
              celebration_transition_speed: string
              created_at: string
              device_id: string
              id: string
              reminder_enabled: boolean
              reminder_time: string | null
              role: Database["public"]["Enums"]["device_membership_role"]
              status: Database["public"]["Enums"]["device_membership_status"]
              updated_at: string
              user_id: string
              via_community: boolean
            }
            SetofOptions: {
              from: "*"
              to: "device_memberships"
              isOneToOne: true
              isSetofReturn: false
            }
          }
        | {
            Args: {
              p_audio_cue?: string
              p_device_id: string
              p_dwell_seconds?: number
              p_enabled?: boolean
              p_membership_id: string
              p_transition?: string
              p_transition_speed?: string
            }
            Returns: {
              approved_at: string | null
              approved_by_user_id: string | null
              celebration_audio_cue: string
              celebration_dwell_seconds: number
              celebration_enabled: boolean
              celebration_transition: string
              celebration_transition_speed: string
              created_at: string
              device_id: string
              id: string
              reminder_enabled: boolean
              reminder_time: string | null
              role: Database["public"]["Enums"]["device_membership_role"]
              status: Database["public"]["Enums"]["device_membership_status"]
              updated_at: string
              user_id: string
              via_community: boolean
            }
            SetofOptions: {
              from: "*"
              to: "device_memberships"
              isOneToOne: true
              isSetofReturn: false
            }
          }
      start_app_habit: {
        Args: {
          p_daily_minimum?: string
          p_name: string
          p_palette_preset?: string
          p_timezone: string
          p_weekly_target?: number
        }
        Returns: Json
      }
      store_device_auth_token_hash: {
        Args: { p_device_id: string; p_token_hash: string }
        Returns: undefined
      }
      suppress_email_lifecycle_by_email: {
        Args: { p_email: string; p_metadata?: Json; p_reason: string }
        Returns: string
      }
      suppress_email_lifecycle_for_user: {
        Args: { p_metadata?: Json; p_reason: string; p_user_id: string }
        Returns: undefined
      }
      sync_board_grants: { Args: { p_device_id: string }; Returns: number }
      sync_board_grants_for_boards: {
        Args: { p_board_ids: string[] }
        Returns: number
      }
      unblock_user: { Args: { p_user_id: string }; Returns: Json }
      unfollow_person: { Args: { p_owner_user_id: string }; Returns: Json }
      update_active_habit_metadata_from_app: {
        Args: {
          p_daily_minimum: string
          p_device_id: string
          p_habit_name: string
          p_settings_patch?: Json
          p_weekly_target: number
        }
        Returns: Json
      }
      update_community_profile: {
        Args: { p_display_name?: string; p_handle?: string }
        Returns: Json
      }
      upload_device_runtime_snapshot: {
        Args: {
          p_board_days: Json
          p_board_hash?: string
          p_current_week_start: string
          p_day_log?: Json
          p_device_auth_token: string
          p_generated_at?: string
          p_hardware_uid: string
          p_revision: number
          p_settings?: Json
          p_today_row: number
          p_week_targets?: Json
        }
        Returns: {
          board_days: NonNullable<Json>
          board_hash: string
          created_at: string
          current_week_start: string
          day_log: Json | null
          device_id: string
          generated_at: string
          history_era: number
          id: string
          revision: number
          settings: NonNullable<Json>
          today_row: number
          week_targets: Json | null
        }
        SetofOptions: {
          from: "*"
          to: "device_runtime_snapshots"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      week_targets_json_is_valid: {
        Args: { p_week_targets: Json }
        Returns: boolean
      }
    }
    Enums: {
      board_visibility: "private" | "by_request" | "public"
      community_member_status: "active" | "hidden" | "suspended"
      device_account_removal_completion:
        | "device_confirmed"
        | "timeout"
        | "account_only"
      device_account_removal_mode: "remote_reset_remove" | "account_only_remove"
      device_account_removal_state:
        | "active"
        | "pending_device_reset"
        | "removed"
      device_command_kind:
        | "set_day_state"
        | "sync_settings"
        | "sync_day_states_batch"
        | "request_runtime_snapshot"
        | "apply_history_draft"
        | "apply_device_settings"
        | "enter_wifi_recovery"
        | "factory_reset"
        | "restore_board_backup"
        | "reset_history"
        | "play_friend_celebration"
        | "apply_board_art"
        | "begin_firmware_update"
        | "apply_board_recipe"
      device_command_status:
        | "queued"
        | "delivered"
        | "applied"
        | "failed"
        | "cancelled"
      device_event_source: "device" | "cloud" | "recovery" | "migration"
      device_firmware_ota_state:
        | "available"
        | "blocked"
        | "requested"
        | "downloading"
        | "downloaded"
        | "verifying"
        | "staged"
        | "rebooting"
        | "pending_confirm"
        | "succeeded"
        | "failed_download"
        | "failed_verify"
        | "failed_stage"
        | "failed_boot"
        | "rolled_back"
        | "recovery_needed"
      device_firmware_release_check_decision:
        | "none"
        | "available"
        | "install_ready"
        | "blocked"
      device_firmware_update_request_source:
        | "user"
        | "operator"
        | "auto_rollout"
      device_firmware_update_request_status:
        | "requested"
        | "cancelled"
        | "completed"
      device_membership_role: "owner" | "viewer"
      device_membership_status: "pending" | "approved" | "revoked" | "rejected"
      device_onboarding_status:
        | "awaiting_ap"
        | "awaiting_cloud"
        | "claimed"
        | "expired"
        | "cancelled"
        | "failed"
      device_recovery_state: "ready" | "needs_recovery" | "recovering"
      device_reward_trigger: "daily" | "weekly"
      device_reward_type: "clock" | "paint"
      device_share_request_status:
        | "pending"
        | "approved"
        | "rejected"
        | "cancelled"
      device_week_start: "locale" | "monday" | "sunday"
      firmware_release_install_policy: "user_triggered" | "auto_apply"
      firmware_release_rollout_mode: "all" | "allowlist" | "percentage"
      firmware_release_status:
        | "draft"
        | "active"
        | "paused"
        | "rolled_back"
        | "archived"
      reward_art_source: "preset" | "custom" | "ai"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      board_visibility: ["private", "by_request", "public"],
      community_member_status: ["active", "hidden", "suspended"],
      device_account_removal_completion: [
        "device_confirmed",
        "timeout",
        "account_only",
      ],
      device_account_removal_mode: [
        "remote_reset_remove",
        "account_only_remove",
      ],
      device_account_removal_state: [
        "active",
        "pending_device_reset",
        "removed",
      ],
      device_command_kind: [
        "set_day_state",
        "sync_settings",
        "sync_day_states_batch",
        "request_runtime_snapshot",
        "apply_history_draft",
        "apply_device_settings",
        "enter_wifi_recovery",
        "factory_reset",
        "restore_board_backup",
        "reset_history",
        "play_friend_celebration",
        "apply_board_art",
        "begin_firmware_update",
        "apply_board_recipe",
      ],
      device_command_status: [
        "queued",
        "delivered",
        "applied",
        "failed",
        "cancelled",
      ],
      device_event_source: ["device", "cloud", "recovery", "migration"],
      device_firmware_ota_state: [
        "available",
        "blocked",
        "requested",
        "downloading",
        "downloaded",
        "verifying",
        "staged",
        "rebooting",
        "pending_confirm",
        "succeeded",
        "failed_download",
        "failed_verify",
        "failed_stage",
        "failed_boot",
        "rolled_back",
        "recovery_needed",
      ],
      device_firmware_release_check_decision: [
        "none",
        "available",
        "install_ready",
        "blocked",
      ],
      device_firmware_update_request_source: [
        "user",
        "operator",
        "auto_rollout",
      ],
      device_firmware_update_request_status: [
        "requested",
        "cancelled",
        "completed",
      ],
      device_membership_role: ["owner", "viewer"],
      device_membership_status: ["pending", "approved", "revoked", "rejected"],
      device_onboarding_status: [
        "awaiting_ap",
        "awaiting_cloud",
        "claimed",
        "expired",
        "cancelled",
        "failed",
      ],
      device_recovery_state: ["ready", "needs_recovery", "recovering"],
      device_reward_trigger: ["daily", "weekly"],
      device_reward_type: ["clock", "paint"],
      device_share_request_status: [
        "pending",
        "approved",
        "rejected",
        "cancelled",
      ],
      device_week_start: ["locale", "monday", "sunday"],
      firmware_release_install_policy: ["user_triggered", "auto_apply"],
      firmware_release_rollout_mode: ["all", "allowlist", "percentage"],
      firmware_release_status: [
        "draft",
        "active",
        "paused",
        "rolled_back",
        "archived",
      ],
      reward_art_source: ["preset", "custom", "ai"],
    },
  },
} as const
