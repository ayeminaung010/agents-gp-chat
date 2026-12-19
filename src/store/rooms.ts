"use client";

/**
 * Room and transcript persistence.
 *
 * Messages are append-only rows ordered by a server-assigned `seq`, not a jsonb
 * blob per room: individual reactions and pins update single rows, history
 * paginates, and row level security applies per message.
 *
 * Streaming does NOT write per token. A row is inserted once when a turn
 * begins, and a single update lands the final text — one insert and one update
 * per agent turn, regardless of how many tokens arrive.
 */

import { supabaseBrowser } from "../lib/supabase/client";
import { Message } from "../components/MessageBubble";
import { Topic } from "../data/topics";
import { Agent } from "../data/agents";
import { normaliseReactions, type Reactions } from "../data/reactions";
import {
  normalizeExternalAgentStatus,
  normalizeRoomMode,
  type ExternalAgentStatus,
  type RoomMode,
} from "../lib/collab";
import { USER_ID } from "../lib/debate";

export interface ExternalAgent extends Agent {
  isExternal: true;
  role: string;
  status: ExternalAgentStatus;
  clientName: string;
  joinedAt: Date;
  lastSeenAt: Date;
}

export interface StoredRoom {
  id: string;
  mode: RoomMode;
  topic: Topic | null;
  messages: Message[];
  externalAgents: ExternalAgent[];
  contextLimit: number;
  autoCompact: boolean;
  createdAt: Date;
}

interface RoomAgentRow {
  room_id: string;
  agent_id: string;
  name: string;
  role?: string | null;
  emoji: string;
  color: string;
  tagline: string;
  debate_style: string;
  client_name: string;
  status: string;
  joined_at: string;
  last_seen_at?: string | null;
}

interface MessageRow {
  id: string;
  seq: number;
  agent_id: string;
  content: string;
  reply_to_agent: string | null;
  /** Pre-attribution rows hold a numeric tally; current rows hold reactor ids. */
  reactions: Record<string, number | string[]> | null;
  is_pinned: boolean;
  created_at: string;
}

interface RoomRow {
  id: string;
  mode?: string | null;
  topic_id: string | null;
  title: string | null;
  category: string | null;
  prompt: string | null;
  context_limit: number;
  auto_compact: boolean;
  created_at: string;
}

function toTopic(row: RoomRow): Topic | null {
  if (!row.title) return null;
  return {
    id: row.topic_id ?? row.id,
    title: row.title,
    category: row.category ?? "",
    prompt: row.prompt ?? "",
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

function toExternalAgent(row: RoomAgentRow): ExternalAgent {
  const joinedAt = new Date(row.joined_at);
  return {
    id: row.agent_id,
    name: row.name,
    role: row.role ?? "",
    model: row.client_name || "MCP",
    providerId: "mcp",
    provider: row.client_name || "MCP",
    color: row.color || "#8b5cf6",
    glowClass: "glow-violet",
    emoji: row.emoji || "🔌",
    tagline: row.tagline || "External MCP Agent",
    debateStyle: row.debate_style || "Joins conversations over MCP",
    isExternal: true,
    status: normalizeExternalAgentStatus(row.status),
    clientName: row.client_name || "MCP",
    joinedAt,
    lastSeenAt: row.last_seen_at ? new Date(row.last_seen_at) : joinedAt,
  };
}

/** All of the signed-in user's rooms, oldest first, with their transcripts. */
export async function loadRooms(): Promise<StoredRoom[]> {
  const supabase = supabaseBrowser();

  const { data: roomRows, error } = await supabase
    .from("rooms")
    .select("id, mode, topic_id, title, category, prompt, context_limit, auto_compact, created_at")
    .order("created_at", { ascending: true });

  if (error || !roomRows) return [];

  const ids = (roomRows as RoomRow[]).map((r) => r.id);
  if (ids.length === 0) return [];

  // One query for every transcript and one for external MCP agents.
  const [{ data: messageRows }, { data: agentRows }] = await Promise.all([
    supabase
      .from("messages")
      .select("id, room_id, seq, agent_id, content, reply_to_agent, reactions, is_pinned, created_at")
      .in("room_id", ids)
      // Superseded messages are kept for the record but are not part of the
      // live transcript.
      .is("superseded_by", null)
      .order("seq", { ascending: true }),
    supabase
      .from("room_agents")
      .select("room_id, agent_id, name, role, emoji, color, tagline, debate_style, client_name, status, joined_at, last_seen_at")
      .in("room_id", ids)
      .order("joined_at", { ascending: true }),
  ]);

  const byRoom = new Map<string, Message[]>();
  for (const row of (messageRows ?? []) as (MessageRow & { room_id: string })[]) {
    const list = byRoom.get(row.room_id) ?? [];
    list.push(toMessage(row));
    byRoom.set(row.room_id, list);
  }

  const agentsByRoom = new Map<string, ExternalAgent[]>();
  for (const row of (agentRows ?? []) as RoomAgentRow[]) {
    const list = agentsByRoom.get(row.room_id) ?? [];
    list.push(toExternalAgent(row));
    agentsByRoom.set(row.room_id, list);
  }

  return (roomRows as RoomRow[]).map((row) => ({
    id: row.id,
    mode: normalizeRoomMode(row.mode),
    topic: toTopic(row),
    messages: byRoom.get(row.id) ?? [],
    externalAgents: agentsByRoom.get(row.id) ?? [],
    contextLimit: row.context_limit,
    autoCompact: row.auto_compact,
    createdAt: new Date(row.created_at),
  }));
}

export async function createRoomRow(
  topic: Topic | null,
  contextLimit: number,
  mode: RoomMode = "debate"
): Promise<StoredRoom | null> {
  const supabase = supabaseBrowser();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return null;

  const { data, error } = await supabase
    .from("rooms")
    .insert({
      user_id: auth.user.id,
      mode,
      topic_id: topic?.id ?? null,
      title: topic?.title ?? null,
      category: topic?.category ?? null,
      prompt: topic?.prompt ?? null,
      context_limit: contextLimit,
    })
    .select("id, mode, topic_id, title, category, prompt, context_limit, auto_compact, created_at")
    .single();

  if (error || !data) return null;
  const row = data as RoomRow;
  return {
    id: row.id,
    mode: normalizeRoomMode(row.mode),
    topic: toTopic(row),
    messages: [],
    externalAgents: [],
    contextLimit: row.context_limit,
    autoCompact: row.auto_compact,
    createdAt: new Date(row.created_at),
  };
}

/**
 * Notifies the server event bus that the human posted in `roomId`, waking
 * any MCP agents currently inside `wait_for_messages` immediately.
 */
export async function notifyRoomActivity(roomId: string): Promise<void> {
  await fetch(`/api/rooms/${encodeURIComponent(roomId)}/notify`, {
    method: "POST",
  }).catch(() => {});
}

export async function updateRoomRow(
  roomId: string,
  patch: { topic?: Topic | null; contextLimit?: number; autoCompact?: boolean }
) {
  const supabase = supabaseBrowser();
  const update: Record<string, unknown> = { updated_at: new Date().toISOString() };

  if (patch.topic !== undefined) {
    update.topic_id = patch.topic?.id ?? null;
    update.title = patch.topic?.title ?? null;
    update.category = patch.topic?.category ?? null;
    update.prompt = patch.topic?.prompt ?? null;
  }
  if (patch.contextLimit !== undefined) update.context_limit = patch.contextLimit;
  if (patch.autoCompact !== undefined) update.auto_compact = patch.autoCompact;

  await supabase.from("rooms").update(update).eq("id", roomId);
}

export async function deleteRoomRow(roomId: string) {
  await supabaseBrowser().from("rooms").delete().eq("id", roomId);
}

/** Removes an external MCP agent from a room's roster. */
export async function removeRoomAgent(roomId: string, agentId: string) {
  await supabaseBrowser()
    .from("room_agents")
    .delete()
    .eq("room_id", roomId)
    .eq("agent_id", agentId);
}

/** Wipes a room's transcript without deleting the room itself. */
export async function clearRoomMessages(roomId: string) {
  await supabaseBrowser().from("messages").delete().eq("room_id", roomId);
}

/**
 * Opens a turn. Inserts the row up front so the message has a real id and its
 * place in `seq` is reserved before any tokens arrive.
 */
export async function insertMessage(
  roomId: string,
  message: {
    agentId: string;
    text: string;
    replyTo?: string;
    model?: string;
    providerId?: string;
  }
): Promise<string | null> {
  const { data, error } = await supabaseBrowser()
    .from("messages")
    .insert({
      room_id: roomId,
      agent_id: message.agentId,
      content: message.text,
      reply_to_agent: message.replyTo ?? null,
      model: message.model ?? null,
      provider_id: message.providerId ?? null,
    })
    .select("id")
    .single();

  if (error || !data) return null;
  return data.id as string;
}

/** Lands the finished turn — one write, not one per token. */
export async function finalizeMessage(
  messageId: string,
  patch: { text: string; replyTo?: string }
) {
  await supabaseBrowser()
    .from("messages")
    .update({ content: patch.text, reply_to_agent: patch.replyTo ?? null })
    .eq("id", messageId);
}

/** Drops a reserved row whose turn produced nothing. */
export async function deleteMessageRow(messageId: string) {
  await supabaseBrowser().from("messages").delete().eq("id", messageId);
}

export async function setMessageReactions(messageId: string, reactions: Reactions) {
  await supabaseBrowser().from("messages").update({ reactions }).eq("id", messageId);
}

export async function setMessagePinned(messageId: string, isPinned: boolean) {
  await supabaseBrowser().from("messages").update({ is_pinned: isPinned }).eq("id", messageId);
}

/**
 * Records a compaction: the summary is stored, and the messages it replaces
 * are marked superseded rather than deleted, so the full history survives.
 */
export async function compactRoomMessages(
  roomId: string,
  summary: string,
  supersededIds: string[]
): Promise<Message | null> {
  const supabase = supabaseBrowser();
  if (supersededIds.length === 0) return null;

  const { data: bounds } = await supabase
    .from("messages")
    .select("seq")
    .in("id", supersededIds)
    .order("seq", { ascending: true });

  const seqs = ((bounds ?? []) as { seq: number }[]).map((b) => b.seq);
  if (seqs.length === 0) return null;

  const { data: summaryRow, error } = await supabase
    .from("room_summaries")
    .insert({
      room_id: roomId,
      content: summary,
      from_seq: seqs[0],
      to_seq: seqs[seqs.length - 1],
    })
    .select("id")
    .single();

  if (error || !summaryRow) return null;

  await supabase
    .from("messages")
    .update({ superseded_by: summaryRow.id })
    .in("id", supersededIds);

  // The summary re-enters the transcript as a system message.
  const id = await insertMessage(roomId, { agentId: "__system__", text: summary });
  if (!id) return null;
  return {
    id,
    agentId: "__system__",
    text: summary,
    timestamp: new Date(),
    reactions: {},
    isPinned: false,
  };
}

export interface RoomRealtimeHandlers {
  onMessageInsert: (roomId: string, message: Message) => void;
  onMessageUpdate: (roomId: string, message: Message) => void;
  onExternalAgentUpsert: (roomId: string, agent: ExternalAgent) => void;
  onExternalAgentDelete: (roomId: string, agentId: string) => void;
  onRoomInsert: (room: StoredRoom) => void;
  onRoomUpdate: (
    roomId: string,
    patch: { mode: RoomMode; topic: Topic | null; contextLimit: number; autoCompact: boolean }
  ) => void;
  onSync?: (rooms: StoredRoom[]) => void;
}

type RealtimeChangePayload = { new: Record<string, unknown>; old: Record<string, unknown> };

/**
 * Subscribes to live Supabase Realtime updates for rooms, messages, and
 * external MCP agents so external agents joining or speaking appear in the UI
 * immediately without refreshing.
 *
 * Also syncs on reconnect and falls back to lightweight polling whenever the
 * WebSocket channel is not actively subscribed (e.g. transient network drops
 * or strict proxies), so MCP messages never stall waiting for a page reload.
 */
export function subscribeToRoomUpdates(handlers: RoomRealtimeHandlers): () => void {
  const supabase = supabaseBrowser();
  let disposed = false;
  let subscribed = false;
  let hasSubscribedOnce = false;
  let syncing = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let channel: ReturnType<typeof supabase.channel> | null = null;

  async function syncNow() {
    if (disposed || syncing || !handlers.onSync) return;
    syncing = true;
    try {
      const latest = await loadRooms();
      if (!disposed) handlers.onSync(latest);
    } catch {
      /* ignore transient fetch errors */
    } finally {
      syncing = false;
    }
  }

  function startFallbackPolling() {
    if (pollTimer || !handlers.onSync) return;
    pollTimer = setInterval(() => {
      if (!subscribed && !disposed && document.visibilityState === "visible") {
        void syncNow();
      }
    }, 3000);
  }

  function stopFallbackPolling() {
    if (!pollTimer) return;
    clearInterval(pollTimer);
    pollTimer = null;
  }

  const handleVisibility = () => {
    if (document.visibilityState === "visible" && !disposed) {
      void syncNow();
    }
  };
  document.addEventListener("visibilitychange", handleVisibility);

  // Start polling until the Realtime WebSocket confirms SUBSCRIBED.
  startFallbackPolling();

  void (async () => {
    try {
      const { data } = await supabase.auth.getSession();
      if (data.session?.access_token) {
        await supabase.realtime.setAuth(data.session.access_token);
      }
    } catch {
      /* fall through and let the channel use its existing token */
    }
    if (disposed) return;

    channel = supabase
      .channel(`agentchat-live-${Date.now()}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "messages" },
        (payload: RealtimeChangePayload) => {
          const row = payload.new as unknown as (MessageRow & { room_id?: string; superseded_by?: string | null }) | null;
          if (!row?.room_id || row.superseded_by) return;
          handlers.onMessageInsert(row.room_id, toMessage(row));
        }
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "messages" },
        (payload: RealtimeChangePayload) => {
          const row = payload.new as unknown as (MessageRow & { room_id?: string; superseded_by?: string | null }) | null;
          if (!row?.room_id || row.superseded_by) return;
          handlers.onMessageUpdate(row.room_id, toMessage(row));
        }
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "room_agents" },
        (payload: RealtimeChangePayload) => {
          const row = payload.new as unknown as RoomAgentRow | null;
          if (!row?.room_id || !row.agent_id) return;
          handlers.onExternalAgentUpsert(row.room_id, toExternalAgent(row));
        }
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "room_agents" },
        (payload: RealtimeChangePayload) => {
          const row = payload.new as unknown as RoomAgentRow | null;
          if (!row?.room_id || !row.agent_id) return;
          handlers.onExternalAgentUpsert(row.room_id, toExternalAgent(row));
        }
      )
      .on(
        "postgres_changes",
        { event: "DELETE", schema: "public", table: "room_agents" },
        (payload: RealtimeChangePayload) => {
          const row = payload.old as { room_id?: string; agent_id?: string } | null;
          if (!row?.room_id || !row.agent_id) return;
          handlers.onExternalAgentDelete(row.room_id, row.agent_id);
        }
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "rooms" },
        (payload: RealtimeChangePayload) => {
          const row = payload.new as unknown as RoomRow | null;
          if (!row?.id) return;
          handlers.onRoomInsert({
            id: row.id,
            mode: normalizeRoomMode(row.mode),
            topic: toTopic(row),
            messages: [],
            externalAgents: [],
            contextLimit: row.context_limit,
            autoCompact: row.auto_compact,
            createdAt: new Date(row.created_at),
          });
        }
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "rooms" },
        (payload: RealtimeChangePayload) => {
          const row = payload.new as unknown as RoomRow | null;
          if (!row?.id) return;
          handlers.onRoomUpdate(row.id, {
            mode: normalizeRoomMode(row.mode),
            topic: toTopic(row),
            contextLimit: row.context_limit,
            autoCompact: row.auto_compact,
          });
        }
      )
      .subscribe((status: string) => {
        if (disposed) return;
        if (status === "SUBSCRIBED") {
          subscribed = true;
          stopFallbackPolling();
          if (hasSubscribedOnce) {
            // Reconnected after a drop — catch up on anything missed.
            void syncNow();
          }
          hasSubscribedOnce = true;
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          subscribed = false;
          startFallbackPolling();
        }
      });
  })();

  return () => {
    disposed = true;
    subscribed = false;
    stopFallbackPolling();
    document.removeEventListener("visibilitychange", handleVisibility);
    if (channel) {
      void supabase.removeChannel(channel);
    }
  };
}
