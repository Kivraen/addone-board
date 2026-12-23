import { createClient } from "@supabase/supabase-js";

// createGatewayAdminPort lives in admin-port.mjs (no package imports, so the
// tests can load it without installing the gateway's dependencies).
export { createGatewayAdminPort } from "./admin-port.mjs";

export function createSupabaseAdmin(config) {
  return createClient(config.url, config.serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    realtime: {
      params: {
        eventsPerSecond: 10,
      },
    },
  });
}
