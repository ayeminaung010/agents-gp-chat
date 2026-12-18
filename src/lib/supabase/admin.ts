import { createClient } from "@supabase/supabase-js";
import { SUPABASE_URL } from "./config";

/**
 * Service-role client. Bypasses row level security, so it must only ever be
 * used after a route handler has verified the caller with `requireUser()`, and
 * only with that verified user's id.
 *
 * The key never reaches the browser: this module is imported by route handlers
 * only, and the env var has no NEXT_PUBLIC_ prefix.
 */
export function supabaseAdmin() {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!SUPABASE_URL || !serviceKey) {
    throw new Error(
      "Server-side Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY."
    );
  }
  return createClient(SUPABASE_URL, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
