import { requireUser } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { generateMcpToken } from "@/lib/mcp/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface McpTokenRecord {
  id: string;
  label: string;
  token_prefix: string;
  last_used_at: string | null;
  created_at: string;
}

/** Lists the signed-in user's MCP access tokens (metadata only). */
export async function GET() {
  const user = await requireUser().catch(() => null);
  if (!user) return Response.json({ error: "Not signed in" }, { status: 401 });

  try {
    const admin = supabaseAdmin();
    const { data, error } = await admin
      .from("mcp_tokens")
      .select("id, label, token_prefix, last_used_at, created_at")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });

    if (error) return Response.json({ error: error.message }, { status: 500 });
    return Response.json({ tokens: (data ?? []) as McpTokenRecord[] });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not load MCP tokens";
    return Response.json({ error: message }, { status: 500 });
  }
}

/** Creates a new MCP bearer token. The plaintext token is returned only once. */
export async function POST(request: Request) {
  const user = await requireUser().catch(() => null);
  if (!user) return Response.json({ error: "Not signed in" }, { status: 401 });

  let body: { label?: string } = {};
  try {
    body = await request.json();
  } catch {
    // Allow empty body with a default label.
  }

  const label = (body.label ?? "").trim().slice(0, 64) || "MCP Client";
  const { token, hash, prefix } = generateMcpToken();

  try {
    const admin = supabaseAdmin();
    const { data, error } = await admin
      .from("mcp_tokens")
      .insert({
        user_id: user.id,
        label,
        token_hash: hash,
        token_prefix: prefix,
      })
      .select("id, label, token_prefix, last_used_at, created_at")
      .single();

    if (error || !data) {
      return Response.json({ error: error?.message ?? "Could not create token" }, { status: 500 });
    }

    return Response.json({ token, record: data as McpTokenRecord }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not create MCP token";
    return Response.json({ error: message }, { status: 500 });
  }
}

/** Revokes an MCP access token by id. */
export async function DELETE(request: Request) {
  const user = await requireUser().catch(() => null);
  if (!user) return Response.json({ error: "Not signed in" }, { status: 401 });

  const id = new URL(request.url).searchParams.get("id")?.trim();
  if (!id) return Response.json({ error: "Missing token id" }, { status: 400 });

  try {
    const admin = supabaseAdmin();
    const { error } = await admin
      .from("mcp_tokens")
      .delete()
      .eq("id", id)
      .eq("user_id", user.id);

    if (error) return Response.json({ error: error.message }, { status: 500 });
    return Response.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not revoke MCP token";
    return Response.json({ error: message }, { status: 500 });
  }
}
