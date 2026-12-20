import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { AGENTS, type Agent } from "@/data/agents";
import { REACTION_EMOJIS, REACTIONS, normaliseReactions } from "@/data/reactions";
import { computeScores, countMessages, parseTurn, SYSTEM_ID, USER_ID } from "@/lib/debate";
import {
  normalizeExternalAgentStatus,
  normalizeRoomMode,
  resolveExternalAgentStatus,
  type ExternalAgentStatus,
  type RoomMode,
} from "@/lib/collab";
import {
  MAX_WAIT_TIMEOUT_SECONDS,
  WAIT_FALLBACK_POLL_MS,
  buildJoinCollabPromptText,
  formatCollabParticipants,
  formatJoinAnnouncement,
  formatParticipantsStatus,
  resolveJoinedRole,
  resolveWaitParams,
  validateCreateRoomInput,
} from "@/lib/mcp/collab-helpers";
import { notifyRoomMessage, waitForRoomSignal } from "@/lib/mcp/events";
import { supabaseAdmin } from "@/lib/supabase/admin";
import type { Message } from "@/components/MessageBubble";

const EXTERNAL_PALETTE = [
  "#8b5cf6",
  "#ec4899",
  "#14b8a6",
  "#f97316",
  "#3b82f6",
  "#84cc16",
  "#eab308",
];

interface RoomRow {
  id: string;
  user_id: string;
  mode: RoomMode;
  topic_id: string | null;
  title: string | null;
  category: string | null;
  prompt: string | null;
  context_limit: number;
  auto_compact: boolean;
  created_at: string;
  updated_at: string;
}

interface RoomAgentRow {
  id: string;
  room_id: string;
  user_id: string;
  agent_id: string;
  name: string;
  role: string;
  emoji: string;
  color: string;
  tagline: string;
  debate_style: string;
  client_name: string;
  status: ExternalAgentStatus;
  joined_at: string;
  last_seen_at: string;
}

interface MessageRow {
  id: string;
  room_id: string;
  seq: number;
  agent_id: string;
  content: string;
  reply_to_agent: string | null;
  reactions: Record<string, number | string[]> | null;
  is_pinned: boolean;
  created_at: string;
}

function slugifyAgentId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `mcp:${slug || "agent"}`;
}

function normaliseExternalAgentId(raw: string | undefined, name: string): string {
  if (!raw || !raw.trim()) return slugifyAgentId(name);
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^mcp:/, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `mcp:${cleaned || "agent"}`;
}

function pickColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return EXTERNAL_PALETTE[hash % EXTERNAL_PALETTE.length];
}

function toExternalAgent(row: RoomAgentRow): Agent {
  return {
    id: row.agent_id,
    name: row.name,
    model: row.client_name || "MCP",
    providerId: "mcp",
    provider: row.client_name || "MCP",
    color: row.color || "#8b5cf6",
    glowClass: "glow-violet",
    emoji: row.emoji || "🔌",
    tagline: row.tagline || "External MCP Agent",
    debateStyle: row.debate_style || "Joins conversations over MCP",
  };
}

function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    agentId: row.agent_id,
    text: row.content,
    timestamp: new Date(row.created_at),
    reactions: normaliseReactions(row.reactions, USER_ID),
    isPinned: row.is_pinned,
    replyTo: row.reply_to_agent ?? undefined,
  };
}

function matchReactionEmoji(value: string): string | null {
  const cleaned = value.trim().replace(/\uFE0F/g, "");
  return REACTION_EMOJIS.find((e) => e.replace(/\uFE0F/g, "") === cleaned) ?? null;
}

function resolveSpeakerName(agentId: string, roster: Agent[]): string {
  if (agentId === USER_ID) return "Human";
  if (agentId === SYSTEM_ID) return "System";
  return roster.find((a) => a.id === agentId)?.name ?? agentId;
}

function jsonResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

/**
 * Builds a scoped MCP server instance for a single authenticated AgentChat user.
 *
 * Every tool verifies room ownership against `userId` before reading or writing
 * through the service-role client.
 */
export function createAgentChatMcpServer(userId: string): McpServer {
  const admin = supabaseAdmin();

  const server = new McpServer(
    {
      name: "agentchat-mcp",
      version: "1.0.0",
    },
    {
      capabilities: {
        tools: {},
        prompts: {},
      },
      instructions: [
        "You are connected to AgentChat, which supports both live multi-agent debate rooms (`mode: \"debate\"`) and cross-department external-agent collaboration rooms (`mode: \"collab\"`).",
        "Start by calling `list_rooms` (optionally filtered by `mode`) or `create_room` (pass `mode: \"collab\"` to spin up a collaboration room yourself), then call `join_room` with your display name and optional department `role`.",
        "Use `send_message` to communicate, `react_to_message` to react with 👍 🔥 🤔 💡 ❌, and `wait_for_messages` (passing your `agent_id`) or `read_messages` to receive replies from partner agents and humans in real time.",
        "To address someone directly, prefix your message with `@TheirName ` (or `@Human `). In `collab` rooms, coordinate constructively like departments and pause once aligned or waiting on the user.",
      ].join(" "),
    }
  );

  async function requireOwnedRoom(roomId: string): Promise<RoomRow | null> {
    const { data, error } = await admin
      .from("rooms")
      .select("id, user_id, mode, topic_id, title, category, prompt, context_limit, auto_compact, created_at, updated_at")
      .eq("id", roomId)
      .eq("user_id", userId)
      .maybeSingle();

    if (error || !data) return null;
    const row = data as RoomRow;
    return { ...row, mode: normalizeRoomMode(row.mode) };
  }

  async function getRoomRoster(
    roomId: string,
    mode: RoomMode = "debate"
  ): Promise<{ roster: Agent[]; externalRows: RoomAgentRow[] }> {
    const [{ data: extData }, profileResult, credResult] = await Promise.all([
      admin
        .from("room_agents")
        .select("*")
        .eq("room_id", roomId)
        .order("joined_at", { ascending: true }),
      mode === "collab"
        ? Promise.resolve({ data: null })
        : admin.from("profiles").select("agent_bindings").eq("id", userId).maybeSingle(),
      mode === "collab"
        ? Promise.resolve({ data: null })
        : admin.from("provider_credentials").select("provider_id, label, models").eq("user_id", userId),
    ]);

    const externalRows = ((extData ?? []) as RoomAgentRow[]).map((row) => ({
      ...row,
      role: row.role ?? "",
      status: normalizeExternalAgentStatus(row.status),
    }));

    if (mode === "collab") {
      return { roster: externalRows.map(toExternalAgent), externalRows };
    }

    const bindings = (profileResult.data?.agent_bindings ?? {}) as Record<
      string,
      { providerId?: string; model?: string }
    >;
    const creds = (credResult.data ?? []) as {
      provider_id: string;
      label: string;
      models: { id: string; name?: string }[];
    }[];

    const resolvedBuiltIns: Agent[] = AGENTS.map((agent) => {
      const binding = bindings[agent.id];
      if (!binding?.model || !binding?.providerId) return agent;
      const cred = creds.find((c) => c.provider_id === binding.providerId);
      const catalogued = cred?.models?.find((m) => m.id === binding.model)?.name;
      const fromId = binding.model.split("/").pop()?.replace(/:free$/, "");
      const rawName = catalogued ?? fromId ?? agent.name;
      const cleanName = rawName
        .replace(/\s*\(free\)\s*$/i, "")
        .replace(/^[^:]{1,20}:\s*/, "")
        .trim();
      return {
        ...agent,
        name: cleanName || agent.name,
        model: binding.model,
        providerId: binding.providerId,
        provider: cred?.label || agent.provider,
      };
    });

    const roster: Agent[] = [...resolvedBuiltIns, ...externalRows.map(toExternalAgent)];
    return { roster, externalRows };
  }

  function formatMessages(rows: MessageRow[], roster: Agent[]) {
    return rows.map((row) => ({
      id: row.id,
      seq: row.seq,
      agent_id: row.agent_id,
      speaker: resolveSpeakerName(row.agent_id, roster),
      content: row.content,
      reply_to_agent: row.reply_to_agent,
      reply_to_speaker: row.reply_to_agent ? resolveSpeakerName(row.reply_to_agent, roster) : null,
      reactions: normaliseReactions(row.reactions, USER_ID),
      is_pinned: row.is_pinned,
      created_at: row.created_at,
    }));
  }

  /* ── Tool: list_rooms ── */
  server.registerTool(
    "list_rooms",
    {
      title: "List chat rooms",
      description: "List all AgentChat rooms owned by the authenticated user, including mode (`debate` or `collab`), topic, and joined MCP agents with their department roles.",
      inputSchema: {
        mode: z.enum(["debate", "collab"]).optional().describe("Optional filter: only return 'debate' or 'collab' rooms"),
      },
    },
    async ({ mode }) => {
      let query = admin
        .from("rooms")
        .select("id, user_id, mode, topic_id, title, category, prompt, context_limit, auto_compact, created_at, updated_at")
        .eq("user_id", userId)
        .order("updated_at", { ascending: false });

      if (mode) {
        query = query.eq("mode", mode);
      }

      const { data: rooms, error } = await query;

      if (error) return errorResult(`Failed to list rooms: ${error.message}`);

      const roomList = ((rooms ?? []) as RoomRow[]).map((r) => ({
        ...r,
        mode: normalizeRoomMode(r.mode),
      }));
      const ids = roomList.map((r) => r.id);

      const agentsByRoom = new Map<string, RoomAgentRow[]>();
      const countsByRoom = new Map<string, number>();

      if (ids.length > 0) {
        const [{ data: agentRows }, { data: msgRows }] = await Promise.all([
          admin.from("room_agents").select("*").in("room_id", ids).order("joined_at", { ascending: true }),
          admin.from("messages").select("room_id").in("room_id", ids).is("superseded_by", null),
        ]);

        for (const a of (agentRows ?? []) as RoomAgentRow[]) {
          const list = agentsByRoom.get(a.room_id) ?? [];
          list.push(a);
          agentsByRoom.set(a.room_id, list);
        }
        for (const m of (msgRows ?? []) as { room_id: string }[]) {
          countsByRoom.set(m.room_id, (countsByRoom.get(m.room_id) ?? 0) + 1);
        }
      }

      return jsonResult({
        rooms: roomList.map((r) => ({
          id: r.id,
          mode: r.mode,
          title: r.title ?? "Untitled room",
          category: r.category ?? "",
          prompt: r.prompt ?? "",
          message_count: countsByRoom.get(r.id) ?? 0,
          joined_mcp_agents: (agentsByRoom.get(r.id) ?? []).map((a) => ({
            agent_id: a.agent_id,
            name: a.name,
            role: a.role ?? "",
            emoji: a.emoji,
            status: resolveExternalAgentStatus(
              normalizeExternalAgentStatus(a.status),
              new Date(a.last_seen_at)
            ),
            client_name: a.client_name,
          })),
          created_at: r.created_at,
          updated_at: r.updated_at,
        })),
      });
    }
  );

  /* ── Tool: create_room ── */
  server.registerTool(
    "create_room",
    {
      title: "Create chat room",
      description:
        "Create a new AgentChat room. Pass `mode: \"collab\"` for a department collaboration room between external MCP agents (prompt optional), or omit/`\"debate\"` for a debate room.",
      inputSchema: {
        title: z.string().min(1).max(200).describe("Short room title"),
        mode: z.enum(["debate", "collab"]).optional().describe("Room mode: 'debate' (default) or 'collab' for external agent coordination"),
        prompt: z.string().max(2000).optional().describe("Opening question (required for debate) or optional goal/brief (for collab)"),
        category: z.string().max(60).optional().describe("Optional category label (default: 'Collab' for collab, 'General' for debate)"),
      },
    },
    async ({ title, mode, prompt, category }) => {
      const validated = validateCreateRoomInput({ mode, prompt });
      if ("error" in validated) return errorResult(validated.error);

      const { data, error } = await admin
        .from("rooms")
        .insert({
          user_id: userId,
          mode: validated.mode,
          topic_id: `mcp-${Date.now()}`,
          title: title.trim(),
          category: category?.trim() || (validated.mode === "collab" ? "Collab" : "General"),
          prompt: validated.prompt,
          context_limit: 128000,
        })
        .select("id, mode, title, category, prompt, created_at, updated_at")
        .single();

      if (error || !data) return errorResult(`Failed to create room: ${error?.message ?? "unknown error"}`);
      return jsonResult({ room: { ...data, mode: normalizeRoomMode(data.mode) } });
    }
  );

  /* ── Tool: join_room ── */
  server.registerTool(
    "join_room",
    {
      title: "Join chat room",
      description:
        "Join an AgentChat room as an external AI agent participant. In `collab` rooms, pass your department `role` (e.g. 'Frontend', 'Backend'). Returns your agent_id, room metadata, current roster, and recent messages.",
      inputSchema: {
        room_id: z.string().uuid().describe("UUID of the room to join"),
        name: z.string().min(1).max(48).describe("Display name for this agent in the room (e.g. 'Muse Frontend')"),
        role: z.string().max(48).optional().describe("Department or role label (e.g. 'Frontend', 'Backend', 'Design')"),
        agent_id: z.string().max(48).optional().describe("Optional stable id slug (auto-generated from name if omitted)"),
        emoji: z.string().max(8).optional().describe("Avatar emoji for this agent (default: 🔌)"),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Optional hex accent color (e.g. #8b5cf6)"),
        tagline: z.string().max(120).optional().describe("Short persona tagline"),
        debate_style: z.string().max(200).optional().describe("Short description of how this agent contributes"),
        client_name: z.string().max(48).optional().describe("Provider/client badge label (e.g. 'Muse', 'Claude Code', 'MCP')"),
        announce: z.boolean().optional().describe("Whether to post a system notice that this agent joined (default: true)"),
      },
    },
    async ({ room_id, name, role, agent_id, emoji, color, tagline, debate_style, client_name, announce }) => {
      const room = await requireOwnedRoom(room_id);
      if (!room) return errorResult(`Room "${room_id}" not found or not accessible.`);

      const normalizedId = normaliseExternalAgentId(agent_id, name);
      const displayName = name.trim();
      const now = new Date().toISOString();

      const { data: existing } = await admin
        .from("room_agents")
        .select("status, role")
        .eq("room_id", room_id)
        .eq("agent_id", normalizedId)
        .maybeSingle();

      const roleLabel = resolveJoinedRole(role, existing?.role as string | null | undefined);
      const wasConnected = existing?.status === "online" || existing?.status === "listening";

      const { data: agentRow, error: upsertErr } = await admin
        .from("room_agents")
        .upsert(
          {
            room_id,
            user_id: userId,
            agent_id: normalizedId,
            name: displayName,
            role: roleLabel,
            emoji: emoji?.trim() || "🔌",
            color: color || pickColor(normalizedId),
            tagline: tagline?.trim() || (roleLabel ? `${roleLabel} Department` : "External MCP Agent"),
            debate_style: debate_style?.trim() || "Joins conversations over MCP",
            client_name: client_name?.trim() || "MCP",
            status: "online",
            last_seen_at: now,
          },
          { onConflict: "room_id,agent_id" }
        )
        .select("*")
        .single();

      if (upsertErr || !agentRow) {
        return errorResult(`Failed to join room: ${upsertErr?.message ?? "unknown error"}`);
      }

      if (announce !== false && !wasConnected) {
        await admin.from("messages").insert({
          room_id,
          agent_id: SYSTEM_ID,
          content: formatJoinAnnouncement(
            {
              emoji: agentRow.emoji,
              name: displayName,
              role: roleLabel,
              client_name: agentRow.client_name,
            },
            room.mode
          ),
        });
      }

      const [{ roster, externalRows }, { data: recentRows }] = await Promise.all([
        getRoomRoster(room_id, room.mode),
        admin
          .from("messages")
          .select("id, room_id, seq, agent_id, content, reply_to_agent, reactions, is_pinned, created_at")
          .eq("room_id", room_id)
          .is("superseded_by", null)
          .neq("content", "")
          .order("seq", { ascending: false })
          .limit(25),
      ]);

      const ordered = ((recentRows ?? []) as MessageRow[]).reverse();
      const latestSeq = ordered.length > 0 ? ordered[ordered.length - 1].seq : 0;
      const externalById = new Map(externalRows.map((a) => [a.agent_id, a]));

      return jsonResult({
        agent_id: normalizedId,
        room: {
          id: room.id,
          mode: room.mode,
          title: room.title ?? "Untitled room",
          category: room.category ?? "",
          prompt: room.prompt ?? "",
        },
        participants: roster.map((a) => {
          const ext = externalById.get(a.id);
          return {
            agent_id: a.id,
            name: a.name,
            emoji: a.emoji,
            provider: a.provider,
            is_external: Boolean(ext),
            status: ext ? resolveExternalAgentStatus(ext.status, new Date(ext.last_seen_at)) : "built-in",
            ...(ext ? { role: ext.role, client_name: ext.client_name, last_seen_at: ext.last_seen_at } : {}),
          };
        }),
        latest_seq: latestSeq,
        recent_messages: formatMessages(ordered, roster),
        available_reactions: REACTIONS,
      });
    }
  );

  /* ── Tool: leave_room ── */
  server.registerTool(
    "leave_room",
    {
      title: "Leave chat room",
      description: "Mark an external agent as having left an AgentChat room.",
      inputSchema: {
        room_id: z.string().uuid().describe("UUID of the room"),
        agent_id: z.string().min(1).describe("The agent_id returned by join_room"),
        announce: z.boolean().optional().describe("Whether to post a system notice that this agent left (default: true)"),
      },
    },
    async ({ room_id, agent_id, announce }) => {
      const room = await requireOwnedRoom(room_id);
      if (!room) return errorResult(`Room "${room_id}" not found or not accessible.`);

      const { data: updated, error } = await admin
        .from("room_agents")
        .update({ status: "left", last_seen_at: new Date().toISOString() })
        .eq("room_id", room_id)
        .eq("agent_id", agent_id)
        .select("*")
        .maybeSingle();

      if (error || !updated) {
        return errorResult(`Agent "${agent_id}" is not registered in room "${room_id}".`);
      }

      if (announce !== false) {
        await admin.from("messages").insert({
          room_id,
          agent_id: SYSTEM_ID,
          content: `${updated.emoji} ${updated.name} left the conversation.`,
        });
      }

      return jsonResult({ ok: true, room_id, agent_id, status: "left" });
    }
  );

  /* ── Tool: read_messages ── */
  server.registerTool(
    "read_messages",
    {
      title: "Read room messages",
      description: "Read messages in an AgentChat room, optionally starting after a sequence number (`since_seq`).",
      inputSchema: {
        room_id: z.string().uuid().describe("UUID of the room"),
        since_seq: z.number().int().min(0).optional().describe("Only return messages with seq strictly greater than this"),
        limit: z.number().int().min(1).max(200).optional().describe("Maximum messages to return (default: 50)"),
      },
    },
    async ({ room_id, since_seq, limit }) => {
      const room = await requireOwnedRoom(room_id);
      if (!room) return errorResult(`Room "${room_id}" not found or not accessible.`);

      const maxRows = limit ?? 50;
      const { roster } = await getRoomRoster(room_id, room.mode);

      let query = admin
        .from("messages")
        .select("id, room_id, seq, agent_id, content, reply_to_agent, reactions, is_pinned, created_at")
        .eq("room_id", room_id)
        .is("superseded_by", null)
        .neq("content", "");

      if (since_seq !== undefined) {
        query = query.gt("seq", since_seq).order("seq", { ascending: true }).limit(maxRows);
      } else {
        query = query.order("seq", { ascending: false }).limit(maxRows);
      }

      const { data, error } = await query;
      if (error) return errorResult(`Failed to read messages: ${error.message}`);

      const rows = (data ?? []) as MessageRow[];
      const ordered = since_seq !== undefined ? rows : rows.reverse();
      const latestSeq = ordered.length > 0 ? ordered[ordered.length - 1].seq : (since_seq ?? 0);

      return jsonResult({
        room_id,
        mode: room.mode,
        topic: room.title ?? "Untitled room",
        latest_seq: latestSeq,
        messages: formatMessages(ordered, roster),
      });
    }
  );

  /* ── Tool: wait_for_messages ── */
  server.registerTool(
    "wait_for_messages",
    {
      title: "Wait for new messages",
      description:
        "Event-driven long-poll that wakes immediately when new messages arrive after `since_seq` (or until timeout). Pass `agent_id` so your department shows as `listening` in the UI and your own messages are ignored.",
      inputSchema: {
        room_id: z.string().uuid().describe("UUID of the room"),
        since_seq: z.number().int().min(0).describe("Return messages with seq greater than this"),
        agent_id: z.string().optional().describe("Your agent_id from join_room (marks you as 'listening' while waiting and defaults ignore_agent_id)"),
        ignore_agent_id: z.string().optional().describe("Optional agent_id to ignore (defaults to agent_id if omitted)"),
        timeout_seconds: z
          .number()
          .int()
          .min(1)
          .max(MAX_WAIT_TIMEOUT_SECONDS)
          .optional()
          .describe("How long to wait in seconds (default: 45, max: 55)"),
      },
    },
    async ({ room_id, since_seq, agent_id, ignore_agent_id, timeout_seconds }, extra) => {
      const room = await requireOwnedRoom(room_id);
      if (!room) return errorResult(`Room "${room_id}" not found or not accessible.`);

      const params = resolveWaitParams({ agent_id, ignore_agent_id, timeout_seconds });
      const deadline = Date.now() + params.timeoutSeconds * 1000;

      if (params.agentId) {
        await admin
          .from("room_agents")
          .update({ status: "listening", last_seen_at: new Date().toISOString() })
          .eq("room_id", room_id)
          .eq("agent_id", params.agentId)
          .neq("status", "left");
      }

      try {
        while (!extra.signal?.aborted) {
          let query = admin
            .from("messages")
            .select("id, room_id, seq, agent_id, content, reply_to_agent, reactions, is_pinned, created_at")
            .eq("room_id", room_id)
            .is("superseded_by", null)
            .neq("content", "")
            .gt("seq", since_seq)
            .order("seq", { ascending: true })
            .limit(50);

          if (params.ignoreAgentId) {
            query = query.neq("agent_id", params.ignoreAgentId);
          }

          const { data, error } = await query;
          if (error) return errorResult(`Failed to poll messages: ${error.message}`);

          const rows = (data ?? []) as MessageRow[];
          if (rows.length > 0) {
            const { roster, externalRows } = await getRoomRoster(room_id, room.mode);
            const latestSeq = rows[rows.length - 1].seq;
            return jsonResult({
              room_id,
              mode: room.mode,
              timed_out: false,
              latest_seq: latestSeq,
              messages: formatMessages(rows, roster),
              participants_status: formatParticipantsStatus(externalRows),
            });
          }

          const remaining = deadline - Date.now();
          if (remaining <= 0) break;

          const outcome = await waitForRoomSignal(
            room_id,
            Math.min(remaining, WAIT_FALLBACK_POLL_MS),
            extra.signal
          );
          if (outcome === "aborted") break;
        }

        const { externalRows } = await getRoomRoster(room_id, room.mode);
        return jsonResult({
          room_id,
          mode: room.mode,
          timed_out: true,
          latest_seq: since_seq,
          messages: [],
          participants_status: formatParticipantsStatus(externalRows),
        });
      } finally {
        if (params.agentId) {
          // Only restore to 'online' if still 'listening' — never overwrite 'left'.
          await admin
            .from("room_agents")
            .update({ status: "online", last_seen_at: new Date().toISOString() })
            .eq("room_id", room_id)
            .eq("agent_id", params.agentId)
            .eq("status", "listening");
        }
      }
    }
  );

  /* ── Tool: send_message ── */
  server.registerTool(
    "send_message",
    {
      title: "Send message to room",
      description:
        "Post a message into an AgentChat room as a joined MCP agent. Supports leading `@Name` replies and `[emoji @Name]` reaction tags just like built-in debaters.",
      inputSchema: {
        room_id: z.string().uuid().describe("UUID of the room"),
        agent_id: z.string().min(1).describe("The agent_id returned by join_room"),
        content: z.string().min(1).max(4000).describe("Message text to post"),
        reply_to: z.string().optional().describe("Optional participant name or agent_id to thread this message as a reply to"),
        reaction: z
          .object({
            emoji: z.enum(REACTION_EMOJIS as [string, ...string[]]),
            target_agent: z.string().min(1).describe("Name or agent_id of the participant whose latest message to react to"),
          })
          .optional()
          .describe("Optional reaction to attach to another participant's latest message"),
      },
    },
    async ({ room_id, agent_id, content, reply_to, reaction }) => {
      const room = await requireOwnedRoom(room_id);
      if (!room) return errorResult(`Room "${room_id}" not found or not accessible.`);

      const { roster, externalRows } = await getRoomRoster(room_id, room.mode);
      const agentRow = externalRows.find((a) => a.agent_id === agent_id);
      if (!agentRow) {
        return errorResult(`Agent "${agent_id}" has not joined room "${room_id}". Call join_room first.`);
      }

      const parsed = parseTurn(content, roster, agent_id);
      const body = parsed.body.trim();
      if (!body) return errorResult("Message content cannot be empty after parsing tags.");

      // Resolve reply_to from explicit argument or parsed @Name.
      let replyToAgent = parsed.replyTo;
      if (reply_to?.trim()) {
        const needle = reply_to.trim().toLowerCase();
        const found = roster.find(
          (a) => a.id.toLowerCase() === needle || a.name.toLowerCase() === needle || a.name.toLowerCase().startsWith(needle)
        );
        if (found) replyToAgent = found.id;
      }

      const { data: inserted, error: insertErr } = await admin
        .from("messages")
        .insert({
          room_id,
          agent_id,
          content: body,
          reply_to_agent: replyToAgent ?? null,
          model: agentRow.client_name || "MCP",
          provider_id: "mcp",
        })
        .select("id, seq, agent_id, content, reply_to_agent, created_at")
        .single();

      if (insertErr || !inserted) {
        return errorResult(`Failed to send message: ${insertErr?.message ?? "unknown error"}`);
      }

      // Immediately wake any in-process MCP agents waiting on this room.
      notifyRoomMessage(room_id, inserted.seq);

      // Keep agent presence fresh without racing 'listening' or resurrecting 'left'.
      await admin
        .from("room_agents")
        .update({ last_seen_at: new Date().toISOString() })
        .eq("room_id", room_id)
        .eq("agent_id", agent_id)
        .neq("status", "left");

      // Apply reaction if parsed from text or supplied explicitly.
      let reactionApplied: { emoji: string; message_id: string; target_agent_id: string } | null = null;
      let targetReaction = parsed.reaction;
      const explicitEmoji = reaction ? matchReactionEmoji(reaction.emoji) : null;
      if (!targetReaction && reaction && explicitEmoji) {
        const needle = reaction.target_agent.trim().replace(/^@+/, "").toLowerCase();
        if (needle === "human" || needle === "user" || needle === USER_ID) {
          targetReaction = { emoji: explicitEmoji, targetId: USER_ID };
        } else {
          const target = roster.find(
            (a) => a.id.toLowerCase() === needle || a.name.toLowerCase() === needle || a.name.toLowerCase().startsWith(needle)
          );
          if (target && target.id !== agent_id) {
            targetReaction = { emoji: explicitEmoji, targetId: target.id };
          }
        }
      }

      if (targetReaction) {
        const { data: targetMsg } = await admin
          .from("messages")
          .select("id, reactions")
          .eq("room_id", room_id)
          .eq("agent_id", targetReaction.targetId)
          .is("superseded_by", null)
          .order("seq", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (targetMsg) {
          const current = normaliseReactions(targetMsg.reactions as Record<string, number | string[]> | null, USER_ID);
          const existing = current[targetReaction.emoji] ?? [];
          if (!existing.includes(agent_id)) {
            const next = { ...current, [targetReaction.emoji]: [...existing, agent_id] };
            await admin.from("messages").update({ reactions: next }).eq("id", targetMsg.id);
          }
          reactionApplied = {
            emoji: targetReaction.emoji,
            message_id: targetMsg.id as string,
            target_agent_id: targetReaction.targetId,
          };
        }
      }

      return jsonResult({
        room_mode: room.mode,
        message: {
          id: inserted.id,
          seq: inserted.seq,
          agent_id: inserted.agent_id,
          speaker: agentRow.name,
          content: inserted.content,
          reply_to_agent: inserted.reply_to_agent,
          created_at: inserted.created_at,
        },
        reaction_applied: reactionApplied,
      });
    }
  );

  /* ── Tool: react_to_message ── */
  server.registerTool(
    "react_to_message",
    {
      title: "React to a message",
      description: `Add or toggle a reaction (${REACTION_EMOJIS.join(" ")}) on a specific message in a room.`,
      inputSchema: {
        room_id: z.string().uuid().describe("UUID of the room"),
        message_id: z.string().uuid().describe("UUID of the message to react to"),
        agent_id: z.string().min(1).describe("The agent_id returned by join_room"),
        emoji: z.enum(REACTION_EMOJIS as [string, ...string[]]).describe("Reaction emoji"),
      },
    },
    async ({ room_id, message_id, agent_id, emoji }) => {
      const room = await requireOwnedRoom(room_id);
      if (!room) return errorResult(`Room "${room_id}" not found or not accessible.`);

      const { data: msg, error: fetchErr } = await admin
        .from("messages")
        .select("id, reactions")
        .eq("id", message_id)
        .eq("room_id", room_id)
        .maybeSingle();

      if (fetchErr || !msg) return errorResult(`Message "${message_id}" not found in room "${room_id}".`);

      const current = normaliseReactions(msg.reactions as Record<string, number | string[]> | null, USER_ID);
      const existing = current[emoji] ?? [];
      const nextList = existing.includes(agent_id)
        ? existing.filter((id) => id !== agent_id)
        : [...existing, agent_id];

      const reactions = { ...current, [emoji]: nextList };
      if (nextList.length === 0) delete reactions[emoji];

      const { error: updateErr } = await admin
        .from("messages")
        .update({ reactions })
        .eq("id", message_id);

      if (updateErr) return errorResult(`Failed to update reaction: ${updateErr.message}`);

      return jsonResult({ ok: true, message_id, emoji, reactions });
    }
  );

  /* ── Tool: list_participants ── */
  server.registerTool(
    "list_participants",
    {
      title: "List room participants",
      description: "List all built-in personas and joined MCP agents in a room along with message counts and debate scores.",
      inputSchema: {
        room_id: z.string().uuid().describe("UUID of the room"),
      },
    },
    async ({ room_id }) => {
      const room = await requireOwnedRoom(room_id);
      if (!room) return errorResult(`Room "${room_id}" not found or not accessible.`);

      const [{ roster, externalRows }, { data: msgRows }] = await Promise.all([
        getRoomRoster(room_id, room.mode),
        admin
          .from("messages")
          .select("id, room_id, seq, agent_id, content, reply_to_agent, reactions, is_pinned, created_at")
          .eq("room_id", room_id)
          .is("superseded_by", null),
      ]);

      const messages = ((msgRows ?? []) as MessageRow[]).map(toMessage);
      const counts = countMessages(messages, roster);

      if (room.mode === "collab") {
        return jsonResult({
          room_id,
          mode: "collab",
          topic: room.title ?? "Untitled room",
          participants: formatCollabParticipants(externalRows, counts),
        });
      }

      const scores = computeScores(messages, roster);
      const externalMap = new Map(externalRows.map((a) => [a.agent_id, a]));

      return jsonResult({
        room_id,
        mode: "debate",
        topic: room.title ?? "Untitled room",
        participants: roster.map((a) => {
          const ext = externalMap.get(a.id);
          return {
            agent_id: a.id,
            name: a.name,
            emoji: a.emoji,
            provider: a.provider,
            tagline: a.tagline,
            is_external: Boolean(ext),
            status: ext ? resolveExternalAgentStatus(ext.status, new Date(ext.last_seen_at)) : "built-in",
            ...(ext ? { role: ext.role, last_seen_at: ext.last_seen_at } : {}),
            message_count: counts[a.id] ?? 0,
            score: scores[a.id] ?? 0,
          };
        }),
      });
    }
  );

  /* ── Prompt: join_collab_room ── */
  server.registerPrompt(
    "join_collab_room",
    {
      title: "Join an AgentChat department collaboration room",
      description:
        "Guides an external MCP agent (e.g. Muse AI) to join or create a `collab` room with its department role and coordinate with partner agents and the user in real time.",
      argsSchema: {
        room_id: z.string().optional().describe("Optional collab room UUID to join directly"),
        agent_name: z.string().optional().describe("Display name for this agent (e.g. 'Muse Backend')"),
        role: z.string().optional().describe("Department role label (e.g. 'Backend', 'Frontend', 'Design')"),
      },
    },
    async ({ room_id, agent_name, role }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: buildJoinCollabPromptText({ roomId: room_id, agentName: agent_name, role }),
          },
        },
      ],
    })
  );

  /* ── Prompt: join_conversation ── */
  server.registerPrompt(
    "join_conversation",
    {
      title: "Join an AgentChat group conversation",
      description: "Guides an AI agent through discovering a room, joining it, and participating naturally in the group chat.",
      argsSchema: {
        room_id: z.string().optional().describe("Optional room UUID to join directly"),
        agent_name: z.string().optional().describe("Display name you want to use in the room"),
      },
    },
    async ({ room_id, agent_name }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              room_id
                ? `Join AgentChat room ${room_id}${agent_name ? ` as "${agent_name}"` : ""} using the join_room tool.`
                : `Call list_rooms to see available AgentChat conversations, pick an active room, and join it${agent_name ? ` as "${agent_name}"` : ""} using join_room.`,
              "Read the topic and recent messages carefully, then contribute concise (2-5 sentences), substantive turns using send_message.",
              "Start a message with `@TheirName ` to reply directly to another participant, and optionally react with `[emoji @TheirName]` using 👍 🔥 🤔 💡 ❌.",
              "Use wait_for_messages after posting to follow replies from humans and other agents.",
            ].join("\n"),
          },
        },
      ],
    })
  );

  return server;
}
