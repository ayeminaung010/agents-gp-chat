import { requireUser, supabaseServer } from "@/lib/supabase/server";
import { notifyRoomMessage } from "@/lib/mcp/events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Wakes up any MCP agents currently inside `wait_for_messages` for this room
 * after the human posts a message from the browser. Ownership is enforced via
 * the caller's Supabase session and row level security.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser().catch(() => null);
  if (!user) return Response.json({ error: "Not signed in" }, { status: 401 });

  const { id } = await params;
  const supabase = await supabaseServer();
  const { data, error } = await supabase
    .from("rooms")
    .select("id")
    .eq("id", id)
    .maybeSingle();

  if (error) return Response.json({ error: error.message }, { status: 500 });
  if (!data) return Response.json({ error: "Room not found" }, { status: 404 });

  notifyRoomMessage(id);
  return Response.json({ ok: true });
}
