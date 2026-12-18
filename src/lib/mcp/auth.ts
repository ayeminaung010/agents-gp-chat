import { createHash, randomBytes } from "crypto";
import { supabaseAdmin } from "@/lib/supabase/admin";

const TOKEN_PREFIX = "agc_";

export function hashMcpToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateMcpToken(): { token: string; hash: string; prefix: string } {
  const secret = randomBytes(32).toString("base64url");
  const token = `${TOKEN_PREFIX}${secret}`;
  return {
    token,
    hash: hashMcpToken(token),
    prefix: token.slice(0, 12),
  };
}

export interface McpAuthContext {
  userId: string;
  tokenId: string;
}

/**
 * Extracts and verifies a personal MCP bearer token.
 *
 * Tokens are stored as SHA-256 digests in `public.mcp_tokens`; we hash the
 * incoming header and match via `service_role` so RLS never exposes digests.
 */
export async function authenticateMcpRequest(request: Request): Promise<McpAuthContext | null> {
  const authHeader = request.headers.get("authorization");
  let rawToken: string | null = null;

  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    rawToken = authHeader.slice(7).trim();
  } else {
    const apiKeyHeader = request.headers.get("x-api-key")?.trim();
    if (apiKeyHeader) rawToken = apiKeyHeader;
  }

  if (!rawToken || !rawToken.startsWith(TOKEN_PREFIX)) return null;

  const hash = hashMcpToken(rawToken);
  const admin = supabaseAdmin();

  const { data, error } = await admin
    .from("mcp_tokens")
    .select("id, user_id")
    .eq("token_hash", hash)
    .maybeSingle();

  if (error || !data) return null;

  // Touch last_used_at in the background without delaying the MCP call.
  void admin
    .from("mcp_tokens")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", data.id);

  return {
    userId: data.user_id as string,
    tokenId: data.id as string,
  };
}
