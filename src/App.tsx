"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { ArrowUp, Play, Plug, Shuffle } from "lucide-react";
import { AGENTS, Agent } from "./data/agents";
import { Topic, RANDOM_TOPICS, getRandomTopic } from "./data/topics";
import { REACTIONS, type Reactions } from "./data/reactions";
import TopicBar, { PanelVisibility, ReplyMode } from "./components/TopicBar";
import InspectorPanel from "./components/InspectorPanel";
import MessageBubble, { Message } from "./components/MessageBubble";
import RoomsPanel from "./components/RoomsPanel";
import CollabWelcome from "./components/CollabWelcome";
import AuthModal from "./components/AuthModal";
import SettingsModal from "./components/SettingsModal";
import ContextBar, { planCompaction, DEFAULT_LIMIT } from "./components/ContextBar";
import ShareModal from "./components/ShareModal";
import { decodeShare } from "./lib/share";
import SharedView from "./components/SharedView";
import MobileDrawer from "./components/MobileDrawer";
import { useBreakpoint } from "./hooks/useBreakpoint";
import { getCurrentUser, logout, onAuthChange, User } from "./store/auth";
import { SUPABASE_CONFIGURED } from "./lib/supabase/config";
import { estimateTokens, fetchProviders, MODEL_CONTEXT_LIMITS, Provider } from "./store/providers";
import { AgentBinding, fetchBindings, loadBindings, setBinding } from "./store/agent-config";
import {
  clearRoomMessages,
  compactRoomMessages,
  createRoomRow,
  deleteRoomRow,
  finalizeMessage,
  deleteMessageRow,
  insertMessage,
  loadRooms,
  notifyRoomActivity,
  removeRoomAgent,
  setMessagePinned,
  setMessageReactions,
  subscribeToRoomUpdates,
  updateRoomRow,
  type ExternalAgent,
} from "./store/rooms";
import { isExternalAgentConnected, type RoomMode } from "./lib/collab";
import {
  computeScores,
  countMessages,
  TurnError,
  parseAddressee,
  parseTurn,
  resolveAgent,
  resolveDisplayAgents,
  streamAgentTurn,
  SYSTEM_ID,
  USER_ID,
  type AgentEndpoint,
} from "./lib/debate";

let msgIdCounter = 0;
function newId() {
  return `msg-${++msgIdCounter}-${Date.now()}`;
}

/** Breathing room between turns so a live debate stays readable. */
const TURN_GAP_MIN = 900;
const TURN_GAP_MAX = 2400;

function randomDelay(min = TURN_GAP_MIN, max = TURN_GAP_MAX) {
  return Math.floor(Math.random() * (max - min) + min);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
  });
}

/**
 * Why an agent has not spoken yet. `reasoning` means the model is emitting
 * private thinking tokens — it is working, not stuck. `retrying` means the
 * provider said it was busy and we are waiting before asking again.
 */
export type TurnPhase = "waiting" | "reasoning" | "retrying";

export interface Room {
  id: string;
  mode: RoomMode;
  topic: Topic | null;
  messages: Message[];
  externalAgents: ExternalAgent[];
  isRunning: boolean;
  createdAt: Date;
  unread: number;
  contextLimit: number;
  autoCompact: boolean;
}

/** Rounds an agent may lose to a congested provider before it sits out. */
const MAX_BUSY_ROUNDS = 3;

const PHASE_LABELS: Record<TurnPhase, string> = {
  waiting: "thinking",
  reasoning: "reasoning",
  retrying: "waiting for a busy provider",
};

function emptyScores() {
  return Object.fromEntries(AGENTS.map((a) => [a.id, 0]));
}

/** Creates the room in Supabase and returns the persisted shape. */
async function createRoom(topic: Topic | null = null, mode: RoomMode = "debate"): Promise<Room | null> {
  const stored = await createRoomRow(topic, DEFAULT_LIMIT, mode);
  if (!stored) return null;
  return { ...stored, isRunning: false, unread: 0 };
}

type SharedData = ReturnType<typeof decodeShare>;

export default function App() {
  // Browser-only state must be read after mount, never during render — reading
  // window/localStorage while rendering desyncs the server-prerendered HTML
  // from the first client render and triggers a hydration error.
  const [mounted, setMounted] = useState(false);
  const [sharedData, setSharedData] = useState<SharedData>(null);
  const [viewingShared, setViewingShared] = useState(false);
  const [user, setUser] = useState<User | null>(null);

  // Provider credentials and per-agent model bindings, re-read whenever the
  // settings modal closes so edits take effect on the next turn.
  const [providers, setProviders] = useState<Provider[]>([]);
  const [bindings, setBindings] = useState<Record<string, AgentBinding>>({});

  useEffect(() => {
    try {
      const hash = window.location.hash;
      if (hash.startsWith("#share=")) {
        const decoded = decodeShare(hash.slice(7));
        setSharedData(decoded);
        setViewingShared(!!decoded);
      }
    } catch {
      /* malformed share payload — fall through to the normal app */
    }
    getCurrentUser().then((current) => {
      setUser(current);
      setMounted(true);
    });
    setBindings(loadBindings());

    // Keeps this tab in step when the session changes anywhere else.
    return onAuthChange(setUser);
  }, []);

  const [showSettings, setShowSettings] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [replyMode, setReplyMode] = useState<ReplyMode>("parallel");
  const replyModeRef = useRef<ReplyMode>("parallel");
  const [panels, setPanels] = useState<PanelVisibility>({ sidebar: true, inspector: false });
  const breakpoint = useBreakpoint();

  useEffect(() => {
    try {
      const saved = localStorage.getItem("agentchat-theme");
      if (saved === "dark" || saved === "light") {
        setTheme(saved);
        document.documentElement.dataset.theme = saved;
      }
      const savedMode = localStorage.getItem("agentchat-reply-mode");
      if (savedMode === "parallel" || savedMode === "sequential") {
        setReplyMode(savedMode);
        replyModeRef.current = savedMode;
      }
    } catch {
      /* ignore storage errors */
    }
  }, []);

  function toggleReplyMode() {
    setReplyMode((prev) => {
      const next: ReplyMode = prev === "parallel" ? "sequential" : "parallel";
      replyModeRef.current = next;
      try {
        localStorage.setItem("agentchat-reply-mode", next);
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  function toggleTheme() {
    setTheme((prev) => {
      const next = prev === "light" ? "dark" : "light";
      document.documentElement.dataset.theme = next;
      try {
        localStorage.setItem("agentchat-theme", next);
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  const isDocked = useCallback(
    (key: keyof PanelVisibility) => {
      if (breakpoint === "desktop") return true;
      if (breakpoint === "tablet") return key === "sidebar";
      return false;
    },
    [breakpoint]
  );

  // Two clean columns on desktop (sidebar + chat), with the right inspector
  // tucked away until opened.
  useEffect(() => {
    setPanels(
      breakpoint === "desktop"
        ? { sidebar: true, inspector: false }
        : breakpoint === "tablet"
          ? { sidebar: true, inspector: false }
          : { sidebar: false, inspector: false }
    );
  }, [breakpoint]);

  const [rooms, setRooms] = useState<Room[]>([]);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  // agentId → what the agent is doing while it has not spoken yet. Reasoning
  // models can be quiet for a long time; saying which it is stops a live turn
  // from looking like a hung one.
  const [typingAgents, setTypingAgents] = useState<Map<string, TurnPhase>>(new Map());
  const activeAgents = useMemo(
    () => new Set(AGENTS.filter((a) => bindings[a.id]?.enabled !== false).map((a) => a.id)),
    [bindings]
  );
  const [userInput, setUserInput] = useState("");

  const chatEndRef = useRef<HTMLDivElement>(null);
  // One controller per room aborts that room's in-flight model call and the
  // pause between turns the moment the user stops it.
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  // The debate loop reads history between turns, long after the closure that
  // started it captured `rooms` — a ref keeps it looking at current state.
  const roomsRef = useRef<Room[]>([]);
  // Compaction is async; this stops a re-render starting a second one over the
  // same messages and writing two summaries.
  const compactingRef = useRef<Set<string>>(new Set());
  const configRef = useRef({ providers, bindings });

  const activeRoom = rooms.find((r) => r.id === activeRoomId) ?? null;

  // Personas labelled with the model each is currently bound to. Everything
  // downstream — bubbles, sidebar, prompts, @-addressing — uses this, so a
  // displayed name can never drift from the model behind it.
  const agents = useMemo(() => resolveDisplayAgents(providers, bindings), [providers, bindings]);
  const activeExternalAgents = activeRoom?.externalAgents ?? [];
  const isCollabRoom = activeRoom?.mode === "collab";
  const hasListeningAgent = activeExternalAgents.some((a) => a.status === "listening");
  const [presenceNow, setPresenceNow] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!hasListeningAgent) return;
    setPresenceNow(Date.now());
    const timer = setInterval(() => setPresenceNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [hasListeningAgent]);

  const roomAgents = useMemo<Agent[]>(
    () => (isCollabRoom ? activeExternalAgents : [...agents, ...activeExternalAgents]),
    [isCollabRoom, agents, activeExternalAgents]
  );

  useEffect(() => {
    roomsRef.current = rooms;
  }, [rooms]);

  useEffect(() => {
    configRef.current = { providers, bindings };
  }, [providers, bindings]);

  // Providers and rooms live in Supabase, so they can only be read once there
  // is a user — and must be dropped from memory the moment there isn't.
  useEffect(() => {
    if (!user) {
      setProviders([]);
      setRooms([]);
      setActiveRoomId(null);
      return;
    }
    fetchProviders().then(setProviders);
    fetchBindings().then(setBindings);
    loadRooms().then((stored) => {
      const restored: Room[] = stored.map((r) => ({ ...r, isRunning: false, unread: 0 }));
      setRooms(restored);
      setActiveRoomId((current) => current ?? restored[restored.length - 1]?.id ?? null);
    });

    const unsubscribe = subscribeToRoomUpdates({
      onMessageInsert(roomId, msg) {
        if (!msg.text.trim()) return;
        setRooms((prev) =>
          prev.map((r) => {
            if (r.id !== roomId) return r;
            if (r.messages.some((m) => m.id === msg.id)) return r;
            return { ...r, messages: [...r.messages, msg] };
          })
        );
      },
      onMessageUpdate(roomId, msg) {
        setRooms((prev) =>
          prev.map((r) => {
            if (r.id !== roomId) return r;
            const exists = r.messages.some((m) => m.id === msg.id);
            if (!exists) {
              if (!msg.text.trim()) return r;
              return { ...r, messages: [...r.messages, msg] };
            }
            return {
              ...r,
              messages: r.messages.map((m) => {
                if (m.id !== msg.id) return m;
                if (m.isStreaming) return { ...m, reactions: msg.reactions, isPinned: msg.isPinned };
                return { ...m, ...msg, isStreaming: false };
              }),
            };
          })
        );
      },
      onExternalAgentUpsert(roomId, agent) {
        setRooms((prev) =>
          prev.map((r) => {
            if (r.id !== roomId) return r;
            const exists = r.externalAgents.some((a) => a.id === agent.id);
            const externalAgents = exists
              ? r.externalAgents.map((a) => (a.id === agent.id ? agent : a))
              : [...r.externalAgents, agent];
            return { ...r, externalAgents };
          })
        );
      },
      onExternalAgentDelete(roomId, agentId) {
        setRooms((prev) =>
          prev.map((r) => {
            if (r.id !== roomId) return r;
            return { ...r, externalAgents: r.externalAgents.filter((a) => a.id !== agentId) };
          })
        );
      },
      onRoomInsert(stored) {
        setRooms((prev) => {
          if (prev.some((r) => r.id === stored.id)) return prev;
          return [...prev, { ...stored, isRunning: false, unread: 0 }];
        });
        setActiveRoomId((current) => current ?? stored.id);
      },
      onRoomUpdate(roomId, patch) {
        setRooms((prev) =>
          prev.map((r) => (r.id === roomId ? { ...r, ...patch } : r))
        );
      },
      onSync(stored) {
        setRooms((prev) => {
          const prevById = new Map(prev.map((r) => [r.id, r]));
          return stored.map((incoming) => {
            const existing = prevById.get(incoming.id);
            if (!existing) {
              return { ...incoming, isRunning: false, unread: 0 };
            }
            // Keep any currently streaming local bubbles intact while merging
            // persisted messages (such as new MCP agent turns).
            const streamingById = new Map(
              existing.messages.filter((m) => m.isStreaming).map((m) => [m.id, m])
            );
            const merged = incoming.messages
              .filter((m) => m.text.trim().length > 0 || streamingById.has(m.id))
              .map((m) => {
                const live = streamingById.get(m.id);
                return live ? { ...live, reactions: m.reactions, isPinned: m.isPinned } : m;
              });
            const seen = new Set(merged.map((m) => m.id));
            for (const live of streamingById.values()) {
              if (!seen.has(live.id)) merged.push(live);
            }
            return {
              ...existing,
              mode: incoming.mode,
              topic: incoming.topic,
              externalAgents: incoming.externalAgents,
              contextLimit: incoming.contextLimit,
              autoCompact: incoming.autoCompact,
              messages: merged,
            };
          });
        });
      },
    });

    return unsubscribe;
  }, [user?.id]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeRoom?.messages.length]);

  useEffect(() => {
    if (!activeRoomId) return;
    setRooms((prev) =>
      prev.map((r) => (r.id === activeRoomId ? { ...r, unread: 0 } : r))
    );
  }, [activeRoomId]);

  // Auto-compact when context is over 85% (debate rooms only — collab rooms
  // preserve full seq history for external MCP agents).
  useEffect(() => {
    if (!activeRoom || !activeRoom.autoCompact || activeRoom.mode === "collab") return;
    const used = activeRoom.messages.reduce((s, m) => s + estimateTokens(m.text), 0);
    if (used / activeRoom.contextLimit > 0.85) {
      void handleCompactRoom(activeRoom.id);
    }
  }, [activeRoom?.messages.length]);

  // Abort every live request when the app unmounts.
  useEffect(() => {
    const controllers = controllersRef.current;
    return () => {
      controllers.forEach((c) => c.abort());
      controllers.clear();
    };
  }, []);

  function isRunning(roomId: string) {
    return controllersRef.current.has(roomId);
  }

  function updateRoom(roomId: string, updater: (r: Room) => Room) {
    setRooms((prev) => prev.map((r) => (r.id === roomId ? updater(r) : r)));
  }

  /**
   * Compaction shrinks what is sent to the models. In the database nothing is
   * deleted: the replaced messages are marked as superseded by the summary.
   */
  async function handleCompactRoom(roomId: string) {
    if (compactingRef.current.has(roomId)) return;
    const room = roomsRef.current.find((r) => r.id === roomId);
    if (!room) return;

    const plan = planCompaction(room.messages);
    if (!plan) return;

    compactingRef.current.add(roomId);
    try {
      const summaryMsg = await compactRoomMessages(roomId, plan.summary, plan.supersededIds);
      if (!summaryMsg) return;
      updateRoom(roomId, (r) => ({ ...r, messages: [summaryMsg, ...plan.recent] }));
    } finally {
      compactingRef.current.delete(roomId);
    }
  }

  function appendMessage(roomId: string, msg: Message) {
    setRooms((prev) =>
      prev.map((r) => {
        if (r.id !== roomId) return r;
        if (r.messages.some((m) => m.id === msg.id)) return r;
        const unread = activeRoomId === roomId ? 0 : r.unread + 1;
        return { ...r, messages: [...r.messages, msg], unread };
      })
    );
  }

  function patchMessage(roomId: string, msgId: string, patch: Partial<Message>) {
    setRooms((prev) =>
      prev.map((r) => {
        if (r.id !== roomId) return r;
        return {
          ...r,
          messages: r.messages.map((m) => (m.id === msgId ? { ...m, ...patch } : m)),
        };
      })
    );
  }

  async function postSystemMessage(roomId: string, text: string) {
    const id = (await insertMessage(roomId, { agentId: SYSTEM_ID, text })) ?? newId();
    appendMessage(roomId, {
      id,
      agentId: SYSTEM_ID,
      text,
      timestamp: new Date(),
      reactions: {},
      isPinned: false,
    });
  }

  function setTyping(agentId: string, phase: TurnPhase | null) {
    setTypingAgents((prev) => {
      if (phase === null && !prev.has(agentId)) return prev;
      if (phase !== null && prev.get(agentId) === phase) return prev;
      const next = new Map(prev);
      if (phase === null) next.delete(agentId);
      else next.set(agentId, phase);
      return next;
    });
  }

  /**
   * Runs one agent's turn against its live provider, writing tokens into the
   * message as they arrive. Returns false when the room should stop.
   */
  const runAgentTurn = useCallback(
    async (
      roomId: string,
      endpoint: AgentEndpoint,
      topic: Topic,
      roster: Agent[],
      signal: AbortSignal,
      snapshotMessages?: Message[]
    ) => {
      const agent = endpoint.agent;
      const room = roomsRef.current.find((r) => r.id === roomId);
      if (!room) return;
      // Include any external MCP agents currently in the room so built-in
      // debaters see their names, can @-address them, and can react to them.
      const fullRoster = [...roster, ...room.externalAgents];
      const history = snapshotMessages ?? room.messages.filter((m) => !m.isStreaming);

      // Reserve the row before the first token so the message has its real
      // database id and its place in the room's sequence.
      const msgId = await insertMessage(roomId, {
        agentId: agent.id,
        text: "",
        model: endpoint.model,
        providerId: endpoint.provider.id,
      });
      if (!msgId) return;
      if (signal.aborted) {
        // Stopped between reserving the row and starting the call.
        void deleteMessageRow(msgId);
        return;
      }

      let placed = false;
      let finalText = "";
      let finalReplyTo: string | undefined;
      let finalReaction: { emoji: string; targetId: string } | undefined;

      setTyping(agent.id, "waiting");
      try {
        const final = await streamAgentTurn(
          { endpoint, topic, roster: fullRoster, messages: history, signal },
          (progress) => {
            if (!progress.text) {
              // Still thinking. Reporting *that* is the difference between a
              // slow turn and one that looks dead.
              if (progress.retryIn) setTyping(agent.id, "retrying");
              else setTyping(agent.id, progress.isReasoning ? "reasoning" : "waiting");
              return;
            }
            const { replyTo, body } = parseTurn(progress.text, fullRoster, agent.id);
            if (!placed) {
              // Hold the typing indicator until the first token lands, then
              // swap it for the real message bubble.
              placed = true;
              setTyping(agent.id, null);
              appendMessage(roomId, {
                id: msgId,
                agentId: agent.id,
                text: body,
                timestamp: new Date(),
                isStreaming: true,
                reactions: {},
                isPinned: false,
                replyTo,
              });
              return;
            }
            patchMessage(roomId, msgId, { text: body, replyTo, isStreaming: true });
          }
        );

        const parsed = parseTurn(final, fullRoster, agent.id);
        finalText = parsed.body.trim();
        finalReplyTo = parsed.replyTo;
        finalReaction = parsed.reaction;

        if (placed) {
          patchMessage(roomId, msgId, { text: finalText, replyTo: finalReplyTo, isStreaming: false });
        } else {
          // The whole reply arrived in a single chunk.
          appendMessage(roomId, {
            id: msgId,
            agentId: agent.id,
            text: finalText,
            timestamp: new Date(),
            isStreaming: false,
            reactions: {},
            isPinned: false,
            replyTo: finalReplyTo,
          });
        }
      } finally {
        setTyping(agent.id, null);
        // One write per turn, whatever happened. A turn that produced nothing
        // — aborted, or failed — leaves no empty row behind.
        if (finalText) {
          void finalizeMessage(msgId, { text: finalText, replyTo: finalReplyTo });
          if (finalReaction) {
            applyAgentReaction(roomId, finalReaction.emoji, finalReaction.targetId, agent.id);
          }
        } else {
          void deleteMessageRow(msgId);
        }
      }
    },
    [activeRoomId]
  );

  /**
   * The debate loop: agents take turns calling their real models until the
   * user stops the room or a provider error interrupts it.
   */
  const runDebate = useCallback(
    async (roomId: string, topic: Topic, roster: Agent[], signal: AbortSignal) => {
      let turn = 0;
      let consecutiveFailures = 0;
      // Agents taken out of the rotation, and why. A model that does not exist
      // or is not on the account fails identically every round, so retrying it
      // forever would drown the room in the same warning.
      const benched = new Map<string, string>();
      // agentId → how many rounds running its provider has been too busy.
      const strikes = new Map<string, number>();

      /** Reports a reason once, then leaves the agent out of the rotation. */
      function bench(agent: Agent, reason: string) {
        if (benched.has(agent.id)) return;
        benched.set(agent.id, reason);
        void postSystemMessage(roomId, `⚠ ${reason}\n${agent.name} is sitting out the rest of this debate.`);
      }

      async function executeOne(agent: Agent, snapshotMessages?: Message[]): Promise<boolean> {
        const { providers: ps, bindings: bs } = configRef.current;
        const resolved = resolveAgent(agent, ps, bs);
        if ("error" in resolved) {
          bench(agent, resolved.error);
          return false;
        }

        try {
          await runAgentTurn(roomId, resolved.endpoint, topic, roster, signal, snapshotMessages);
          strikes.delete(agent.id);
          return true;
        } catch (err) {
          if (signal.aborted) return false;
          const detail = err instanceof Error ? err.message : String(err);

          if (err instanceof TurnError && err.retryable) {
            const strike = (strikes.get(agent.id) ?? 0) + 1;
            strikes.set(agent.id, strike);
            if (strike >= MAX_BUSY_ROUNDS) {
              bench(agent, `${agent.name}'s provider stayed busy across ${strike} rounds — ${detail}`);
            } else if (strike === 1) {
              void postSystemMessage(roomId, `⚠ ${agent.name} is busy — ${detail}\nTrying again next round.`);
            }
          } else {
            bench(agent, `${agent.name} could not respond — ${detail}`);
          }
          return false;
        }
      }

      while (!signal.aborted) {
        // Everyone benched means there is no debate left to run.
        if (benched.size >= roster.length) {
          void postSystemMessage(
            roomId,
            "Debate stopped: no agent can respond. Pick different models in Settings › Models."
          );
          stopRoom(roomId);
          return;
        }

        if (replyModeRef.current === "parallel") {
          // Simultaneous wave: every active agent receives the same transcript
          // snapshot and streams its response concurrently without waiting.
          const eligible = roster.filter((a) => !benched.has(a.id));
          const snapshot =
            roomsRef.current
              .find((r) => r.id === roomId)
              ?.messages.filter((m) => !m.isStreaming) ?? [];

          const results = await Promise.all(eligible.map((agent) => executeOne(agent, snapshot)));
          if (signal.aborted) return;

          if (results.some(Boolean)) {
            consecutiveFailures = 0;
          } else {
            consecutiveFailures += eligible.length;
            if (consecutiveFailures >= roster.length * 2) {
              void postSystemMessage(
                roomId,
                "Debate stopped: no agent has managed a turn. Check Settings › Providers."
              );
              stopRoom(roomId);
              return;
            }
          }
        } else {
          // Sequential turn-by-turn mode.
          const agent = roster[turn % roster.length];
          turn++;
          if (benched.has(agent.id)) continue;

          const ok = await executeOne(agent);
          if (signal.aborted) return;

          if (ok) {
            consecutiveFailures = 0;
          } else {
            consecutiveFailures++;
            if (consecutiveFailures >= roster.length * 2) {
              void postSystemMessage(
                roomId,
                "Debate stopped: no agent has managed a turn. Check Settings › Providers."
              );
              stopRoom(roomId);
              return;
            }
          }
        }

        if (signal.aborted) return;
        await sleep(randomDelay(), signal);
      }
    },
    [runAgentTurn]
  );

  function startDebateInRoom(room: Room) {
    if (room.mode === "collab") return;
    if (!room.topic || isRunning(room.id)) return;
    const topic = room.topic;

    const roster = agents.filter((a) => activeAgents.has(a.id));
    if (roster.length === 0) {
      if (room.externalAgents.some((a) => isExternalAgentConnected(a.status))) return;
      void postSystemMessage(room.id, "No built-in agents are enabled. Add one in Participants or Settings › Models, or connect an MCP agent.");
      return;
    }

    // Surface a misconfigured provider before any request goes out.
    const { providers: ps, bindings: bs } = configRef.current;
    const blocked = roster
      .map((a) => resolveAgent(a, ps, bs))
      .filter((r): r is { error: string } => "error" in r);
    if (blocked.length === roster.length) {
      void postSystemMessage(
        room.id,
        `⚠ No agent can run yet:\n${blocked.map((b) => `• ${b.error}`).join("\n")}`
      );
      return;
    }

    // The usable context is whatever the narrowest model in the roster allows.
    const windows = roster
      .map((a) => resolveAgent(a, ps, bs))
      .flatMap((r) => {
        if (!("endpoint" in r)) return [];
        const { provider, model } = r.endpoint;
        // Prefer the window the provider itself reported for this model.
        const known = provider.models.find((m) => m.id === model)?.contextWindow;
        return [known || MODEL_CONTEXT_LIMITS[model] || DEFAULT_LIMIT];
      });
    const contextLimit = windows.length > 0 ? Math.min(...windows) : DEFAULT_LIMIT;

    const controller = new AbortController();
    controllersRef.current.set(room.id, controller);
    updateRoom(room.id, (r) => ({ ...r, isRunning: true, contextLimit }));
    void updateRoomRow(room.id, { contextLimit });

    runDebate(room.id, topic, roster, controller.signal).finally(() => {
      if (controllersRef.current.get(room.id) === controller) {
        controllersRef.current.delete(room.id);
        updateRoom(room.id, (r) => ({ ...r, isRunning: false }));
      }
    });
  }

  function stopRoom(roomId: string) {
    controllersRef.current.get(roomId)?.abort();
    controllersRef.current.delete(roomId);
    setTypingAgents(new Map());
    setRooms((prev) =>
      prev.map((r) => {
        if (r.id !== roomId) return r;
        return {
          ...r,
          isRunning: false,
          messages: r.messages
            // A turn aborted before its first token leaves an empty bubble.
            .filter((m) => !(m.isStreaming && m.text.trim() === ""))
            .map((m) => (m.isStreaming ? { ...m, isStreaming: false } : m)),
        };
      })
    );
  }

  async function createEmptyRoom() {
    const room = await createRoom(null, "debate");
    if (!room) return;
    setRooms((prev) => (prev.some((r) => r.id === room.id) ? prev : [...prev, room]));
    setActiveRoomId(room.id);
  }

  async function createCollabRoom() {
    const initialTopic: Topic = {
      id: `collab-${Date.now()}`,
      title: "Agent Collab",
      category: "Collab",
      prompt: "",
    };
    const room = await createRoom(initialTopic, "collab");
    if (!room) return;
    setRooms((prev) => (prev.some((r) => r.id === room.id) ? prev : [...prev, room]));
    setActiveRoomId(room.id);
  }

  async function handleUpdateRoomTitle(title: string) {
    if (!activeRoom) return;
    const trimmed = title.trim();
    if (!trimmed) return;
    const nextTopic: Topic = activeRoom.topic
      ? { ...activeRoom.topic, title: trimmed }
      : {
          id: `${activeRoom.mode}-${Date.now()}`,
          title: trimmed,
          category: activeRoom.mode === "collab" ? "Collab" : "Custom",
          prompt: "",
        };
    updateRoom(activeRoom.id, (r) => ({ ...r, topic: nextTopic }));
    await updateRoomRow(activeRoom.id, { topic: nextTopic });
  }

  async function handleStartTopic(topic: Topic) {
    // An untouched debate room takes the topic; collab rooms or rooms with history get a new debate room.
    if (
      activeRoom &&
      activeRoom.mode === "debate" &&
      (activeRoom.messages.length === 0 || activeRoom.topic === null)
    ) {
      const updatedRoom: Room = { ...activeRoom, topic };
      setRooms((prev) => prev.map((r) => (r.id === activeRoom.id ? updatedRoom : r)));
      await updateRoomRow(activeRoom.id, { topic });
      startDebateInRoom(updatedRoom);
      return;
    }

    const room = await createRoom(topic, "debate");
    if (!room) return;
    setRooms((prev) => (prev.some((r) => r.id === room.id) ? prev : [...prev, room]));
    setActiveRoomId(room.id);
    startDebateInRoom(room);
  }

  function handleDeleteRoom(roomId: string) {
    stopRoom(roomId);
    void deleteRoomRow(roomId);
    setRooms((prev) => {
      const next = prev.filter((r) => r.id !== roomId);
      if (activeRoomId === roomId) setActiveRoomId(next.length > 0 ? next[next.length - 1].id : null);
      return next;
    });
  }

  /**
   * Updates `reactorId`'s reaction on a message.
   *
   * Human clicks use `mode = "toggle"` so clicking again removes the reaction.
   * Agent reactions use `mode = "add"` so reacting again on a later turn is
   * idempotent instead of accidentally deleting the reaction.
   *
   * Computes from the latest React state so concurrent parallel-mode agents
   * reacting to the same message never overwrite each other.
   */
  function applyReaction(
    roomId: string,
    msgId: string,
    emoji: string,
    reactorId: string,
    mode: "toggle" | "add" = "toggle"
  ) {
    const current = roomsRef.current
      .find((r) => r.id === roomId)
      ?.messages.find((m) => m.id === msgId);
    if (!current) return;

    const existing = current.reactions[emoji] ?? [];
    if (mode === "add" && existing.includes(reactorId)) return;
    const next = existing.includes(reactorId)
      ? existing.filter((id) => id !== reactorId)
      : [...existing, reactorId];

    const reactions: Reactions = { ...current.reactions, [emoji]: next };
    if (next.length === 0) delete reactions[emoji];

    // Update roomsRef synchronously so concurrent parallel-mode agents
    // reacting in the same tick merge cleanly instead of overwriting each other.
    roomsRef.current = roomsRef.current.map((r) =>
      r.id === roomId
        ? { ...r, messages: r.messages.map((m) => (m.id === msgId ? { ...m, reactions } : m)) }
        : r
    );
    setRooms((prev) =>
      prev.map((r) =>
        r.id === roomId
          ? { ...r, messages: r.messages.map((m) => (m.id === msgId ? { ...m, reactions } : m)) }
          : r
      )
    );
    void setMessageReactions(msgId, reactions);
  }

  function handleReact(msgId: string, emoji: string) {
    if (!activeRoomId) return;
    applyReaction(activeRoomId, msgId, emoji, USER_ID, "toggle");
  }

  /**
   * Lands an agent's reaction on the most recent thing its target actually
   * said. A model reacts to the argument in front of it, so anything older
   * would attach the reaction to the wrong point.
   */
  function applyAgentReaction(roomId: string, emoji: string, targetAgentId: string, reactorId: string) {
    const room = roomsRef.current.find((r) => r.id === roomId);
    const target = [...(room?.messages ?? [])].reverse().find(
      (m) => m.agentId === targetAgentId && !m.isStreaming && m.text.trim().length > 0
    );
    if (!target) return;
    applyReaction(roomId, target.id, emoji, reactorId, "add");
  }

  function handlePin(msgId: string) {
    if (!activeRoomId) return;
    const current = roomsRef.current
      .find((r) => r.id === activeRoomId)
      ?.messages.find((m) => m.id === msgId);
    if (!current) return;

    const isPinned = !current.isPinned;
    setRooms((prev) =>
      prev.map((r) =>
        r.id === activeRoomId
          ? { ...r, messages: r.messages.map((m) => (m.id === msgId ? { ...m, isPinned } : m)) }
          : r
      )
    );
    void setMessagePinned(msgId, isPinned);
  }

  function handleExport() {
    if (!activeRoom) return;
    const topicTitle = activeRoom.topic?.title ?? "untitled";
    const lines = activeRoom.messages.map((m) => {
      const agent = roomAgents.find((a) => a.id === m.agentId);
      const speaker = agent?.name ?? (m.agentId === SYSTEM_ID ? "System" : "User");
      const model = agent ? ` (${bindings[agent.id]?.model ?? agent.model})` : "";
      return `[${m.timestamp.toLocaleTimeString()}] ${speaker}${model}: ${m.text}`;
    });
    const blob = new Blob([`Topic: ${topicTitle}\n\n${lines.join("\n\n")}`], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const prefix = activeRoom.mode === "collab" ? "collab" : "debate";
    a.download = `${prefix}-${topicTitle.slice(0, 30).replace(/\s+/g, "-")}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleClearRoom() {
    if (!activeRoom) return;
    stopRoom(activeRoom.id);
    void clearRoomMessages(activeRoom.id);
    updateRoom(activeRoom.id, (r) => ({ ...r, messages: [], isRunning: false }));
  }

  async function handleUserMessage(e: React.FormEvent) {
    e.preventDefault();
    const text = userInput.trim();
    if (!text || !activeRoomId) return;
    const roomId = activeRoomId;
    setUserInput("");

    const roomBefore = roomsRef.current.find((r) => r.id === roomId);
    const addresseeRoster =
      roomBefore?.mode === "collab" ? roomBefore.externalAgents : roomAgents;
    const parsedAddress = parseAddressee(text, addresseeRoster);
    const replyTo = parsedAddress.replyTo;

    const id = (await insertMessage(roomId, { agentId: USER_ID, text, replyTo })) ?? newId();
    const msg: Message = {
      id,
      agentId: USER_ID,
      text,
      timestamp: new Date(),
      reactions: {},
      isPinned: false,
      replyTo,
    };
    setRooms((prev) =>
      prev.map((r) => {
        if (r.id !== roomId) return r;
        if (r.messages.some((m) => m.id === msg.id)) return r;
        return { ...r, messages: [...r.messages, msg] };
      })
    );

    const room = roomsRef.current.find((r) => r.id === roomId);
    if (
      room?.mode === "collab" ||
      room?.externalAgents.some((a) => isExternalAgentConnected(a.status))
    ) {
      void notifyRoomActivity(roomId);
    }

    // Collab rooms are strictly external-agent + Human — never start the built-in debate loop.
    if (room?.mode === "collab") return;

    // A live debate picks the message up on the next turn; an idle debate room
    // with a topic starts one so the agents actually answer.
    if (room?.topic && !isRunning(roomId)) {
      // Let the state update land so the first turn sees the message.
      setTimeout(() => {
        const fresh = roomsRef.current.find((r) => r.id === roomId);
        if (fresh && fresh.mode === "debate") startDebateInRoom(fresh);
      }, 50);
    }
  }

  function handleSettingsClose() {
    // Pick up provider credentials and model bindings edited in the modal.
    fetchProviders().then(setProviders);
    fetchBindings().then(setBindings);
    setShowSettings(false);
  }

  function toggleAgent(id: string) {
    const currentlyEnabled = bindings[id]?.enabled !== false;
    const nextEnabled = !currentlyEnabled;
    setBindings((prev) => ({
      ...prev,
      [id]: {
        providerId: prev[id]?.providerId ?? AGENTS.find((a) => a.id === id)?.providerId ?? "openrouter",
        model: prev[id]?.model ?? AGENTS.find((a) => a.id === id)?.model ?? "",
        enabled: nextEnabled,
      },
    }));
    void setBinding(id, { enabled: nextEnabled });
  }

  function handleRemoveExternalAgent(agentId: string) {
    if (!activeRoomId) return;
    const roomId = activeRoomId;
    setRooms((prev) =>
      prev.map((r) =>
        r.id === roomId
          ? { ...r, externalAgents: r.externalAgents.filter((a) => a.id !== agentId) }
          : r
      )
    );
    void removeRoomAgent(roomId, agentId);
  }

  function handleLogout() {
    // Stop every live debate first — the auth listener clears rooms once the
    // sign-out lands, and an in-flight request would outlive its room.
    rooms.forEach((r) => stopRoom(r.id));
    void logout();
    setUser(null);
  }

  const messages = activeRoom?.messages ?? [];
  // Scores and counts are read off the transcript, so they always describe
  // what the models actually said in this room.
  const scores = useMemo(() => (activeRoom ? computeScores(messages, roomAgents) : emptyScores()), [messages, activeRoom, roomAgents]);
  const messageCount = useMemo(() => (activeRoom ? countMessages(messages, roomAgents) : emptyScores()), [messages, activeRoom, roomAgents]);
  const pinnedMessages = messages.filter((m) => m.isPinned);

  // What each agent is actually wired to right now, for the insights panel.
  const agentModels = useMemo(() => {
    const rows: Record<string, { model: string; provider: string; ready: boolean }> = {};
    for (const agent of agents) {
      const binding = bindings[agent.id] ?? { providerId: agent.providerId, model: agent.model };
      const provider = providers.find((p) => p.id === binding.providerId);
      const resolved = resolveAgent(agent, providers, bindings);
      rows[agent.id] = {
        model: binding.model,
        provider: provider?.name ?? binding.providerId,
        ready: !("error" in resolved),
      };
    }
    for (const ext of activeExternalAgents) {
      rows[ext.id] = {
        model: ext.clientName,
        provider: "MCP",
        ready: isExternalAgentConnected(ext.status),
      };
    }
    return rows;
  }, [agents, activeExternalAgents, providers, bindings]);

  function getReplyToInfo(msg: Message) {
    if (!msg.replyTo) return {};
    const replyAgent = roomAgents.find((a) => a.id === msg.replyTo);
    const replyMsg = [...messages].reverse().find((m) => m.agentId === msg.replyTo && m.id !== msg.id);
    return { replyToAgent: replyAgent, replyToText: replyMsg?.text };
  }

  function togglePanel(key: keyof PanelVisibility) {
    setPanels((p) => {
      const open = !p[key];
      if (!open || isDocked(key)) return { ...p, [key]: open };
      const next: PanelVisibility = { ...p, [key]: true };
      for (const other of ["sidebar", "inspector"] as (keyof PanelVisibility)[]) {
        if (other !== key && !isDocked(other)) next[other] = false;
      }
      return next;
    });
  }

  function handleSelectRoom(roomId: string) {
    setActiveRoomId(roomId);
    if (!isDocked("sidebar")) setPanels((p) => ({ ...p, sidebar: false }));
  }

  // Until the mount effect has read window/localStorage we cannot know whether
  // to show the share view, the auth gate, or the app — render the neutral
  // shell that the server also produces.
  if (!mounted) {
    return <div className="h-full w-full" style={{ background: "var(--background)" }} />;
  }

  // Show shared chat view (no auth required)
  if (viewingShared && sharedData) {
    return (
      <SharedView
        topic={sharedData.topic}
        messages={sharedData.messages}
        roster={sharedData.roster}
        onExit={() => {
          window.location.hash = "";
          setViewingShared(false);
        }}
      />
    );
  }

  if (!SUPABASE_CONFIGURED) {
    return <SetupNotice />;
  }

  if (!user) {
    return <AuthModal onSuccess={setUser} />;
  }

  const sidebarPanel = (
    <RoomsPanel
      rooms={rooms}
      activeRoomId={activeRoomId}
      user={user}
      theme={theme}
      onToggleTheme={toggleTheme}
      onOpenSettings={() => setShowSettings(true)}
      onSelectRoom={handleSelectRoom}
      onCreateRoom={createEmptyRoom}
      onCreateCollabRoom={createCollabRoom}
      onDeleteRoom={handleDeleteRoom}
      onStopRoom={stopRoom}
      onResumeRoom={(room) => startDebateInRoom(room)}
      onCollapse={() => togglePanel("sidebar")}
    />
  );

  const inspectorPanel = (
    <InspectorPanel
      roomMode={activeRoom?.mode ?? "debate"}
      roomId={activeRoom?.id ?? null}
      roomTitle={activeRoom?.topic?.title ?? null}
      presenceNow={presenceNow}
      agents={agents}
      externalAgents={activeExternalAgents}
      typingAgents={typingAgents}
      activeAgents={activeAgents}
      scores={scores}
      messageCount={messageCount}
      agentModels={agentModels}
      messages={messages}
      pinnedMessages={pinnedMessages}
      onToggleAgent={toggleAgent}
      onRemoveExternalAgent={handleRemoveExternalAgent}
      onOpenSettings={() => setShowSettings(true)}
      onExport={handleExport}
      onClearChat={handleClearRoom}
      onClose={() => togglePanel("inspector")}
    />
  );

  function placePanel(
    key: keyof PanelVisibility,
    side: "left" | "right",
    label: string,
    panel: React.ReactNode
  ) {
    if (isDocked(key)) return panels[key] ? panel : null;
    return (
      <MobileDrawer open={panels[key]} side={side} label={label} onClose={() => togglePanel(key)}>
        {panel}
      </MobileDrawer>
    );
  }

  const mcpOnlineCount = activeExternalAgents.filter((a) => isExternalAgentConnected(a.status)).length;
  const showComposer = Boolean(activeRoom && (activeRoom.mode === "collab" || activeRoom.topic));

  return (
    <div className="flex h-full w-full overflow-hidden" style={{ background: "var(--background)" }}>
      {showSettings && (
        <SettingsModal user={user} onClose={handleSettingsClose} onLogout={handleLogout} onUserUpdate={setUser} />
      )}
      {showShare && (
        <ShareModal
          topic={activeRoom?.topic ?? null}
          messages={messages}
          roster={roomAgents}
          roomId={activeRoom?.id ?? null}
          onClose={() => setShowShare(false)}
        />
      )}

      {/* Left sidebar */}
      {placePanel("sidebar", "left", "Conversations", sidebarPanel)}

      {/* Main chat canvas */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden" style={{ background: "var(--background)" }}>
        <TopicBar
          roomId={activeRoom?.id ?? null}
          roomMode={activeRoom?.mode ?? "debate"}
          externalAgents={activeExternalAgents}
          presenceNow={presenceNow}
          currentTopic={activeRoom?.topic ?? null}
          isRunning={activeRoom?.isRunning ?? false}
          replyMode={replyMode}
          onToggleReplyMode={toggleReplyMode}
          activeAgentCount={activeAgents.size}
          mcpOnlineCount={mcpOnlineCount}
          onStart={handleStartTopic}
          onUpdateRoomTitle={handleUpdateRoomTitle}
          onResume={() => activeRoom && startDebateInRoom(activeRoom)}
          onStop={() => activeRoom && stopRoom(activeRoom.id)}
          onShare={() => setShowShare(true)}
          panels={panels}
          onTogglePanel={togglePanel}
          hasMessages={messages.length > 0}
        />

        {activeRoom && activeRoom.mode === "debate" && messages.length > 0 && (
          <ContextBar
            messages={messages}
            contextLimit={activeRoom.contextLimit}
            autoCompact={activeRoom.autoCompact}
            onToggleAutoCompact={() => {
              const autoCompact = !activeRoom.autoCompact;
              updateRoom(activeRoom.id, (r) => ({ ...r, autoCompact }));
              void updateRoomRow(activeRoom.id, { autoCompact });
            }}
            onCompactNow={() => void handleCompactRoom(activeRoom.id)}
          />
        )}

        <div className="flex-1 overflow-y-auto">
          {!activeRoom || (activeRoom.mode !== "collab" && !activeRoom.topic) ? (
            <ConversationStarter onStart={handleStartTopic} />
          ) : (
            <div className="mx-auto w-full max-w-3xl px-3 py-5 sm:px-6">
              {messages.length === 0 && activeRoom.mode === "collab" && (
                <CollabWelcome
                  key={activeRoom.id}
                  roomId={activeRoom.id}
                  roomTitle={activeRoom.topic?.title ?? null}
                  externalAgents={activeExternalAgents}
                  presenceNow={presenceNow}
                  onUpdateTitle={handleUpdateRoomTitle}
                  onOpenSettings={() => setShowSettings(true)}
                />
              )}

              {messages.length === 0 && activeRoom.mode === "debate" && !activeRoom.isRunning && activeRoom.topic && (
                <EmptyRoom topic={activeRoom.topic} onStart={() => startDebateInRoom(activeRoom)} />
              )}

              <div className="space-y-1">
                {messages.map((msg) => {
                  if (msg.agentId === USER_ID) {
                    const reactionEntries = Object.entries(msg.reactions ?? {}).filter(
                      ([, reactors]) => reactors.length > 0
                    );
                    return (
                      <div key={msg.id} className="message-in px-3 py-2 sm:px-4">
                        <div className="flex flex-col items-end gap-1.5">
                          <div
                            className="rounded-2xl rounded-tr-sm px-4 py-2.5 max-w-[80%] break-words text-[15px] leading-[1.55] sm:max-w-lg"
                            style={{ background: "var(--primary)", color: "var(--primary-foreground)" }}
                          >
                            {msg.text}
                          </div>
                          {reactionEntries.length > 0 && (
                            <div className="flex flex-wrap justify-end gap-1.5">
                              {reactionEntries.map(([emoji, reactors]) => {
                                const names = reactors.map((id) =>
                                  id === USER_ID
                                    ? "You"
                                    : roomAgents.find((a) => a.id === id)?.name ?? id
                                );
                                const mine = reactors.includes(USER_ID);
                                const meaning = REACTIONS.find((r) => r.emoji === emoji)?.meaning ?? "";
                                const label =
                                  names.length <= 2
                                    ? names.join(", ")
                                    : `${names[0]}, ${names[1]} +${names.length - 2}`;
                                return (
                                  <button
                                    key={emoji}
                                    onClick={() => handleReact(msg.id, emoji)}
                                    title={`${names.join(", ")}${meaning ? ` — ${meaning}` : ""}`}
                                    className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs transition-colors cursor-pointer"
                                    style={{
                                      background: mine ? "rgba(37, 99, 235, 0.12)" : "var(--secondary)",
                                      border: `1px solid ${mine ? "var(--accent)" : "var(--border)"}`,
                                      color: "var(--foreground)",
                                    }}
                                  >
                                    <span className="leading-none">{emoji}</span>
                                    <span className="tabular-nums font-medium">{reactors.length}</span>
                                    <span
                                      className="max-w-[140px] truncate text-[11px]"
                                      style={{ color: mine ? "var(--accent)" : "var(--muted-foreground)" }}
                                    >
                                      {label}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  }
                  if (msg.agentId === SYSTEM_ID) {
                    return (
                      <div
                        key={msg.id}
                        className="message-in mx-3 my-2 rounded-lg px-3.5 py-2.5 sm:mx-4"
                        style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
                      >
                        <p
                          className="text-xs leading-relaxed whitespace-pre-line"
                          style={{ color: "var(--muted-foreground)" }}
                        >
                          {msg.text}
                        </p>
                      </div>
                    );
                  }
                  const agent: Agent | undefined =
                    roomAgents.find((a) => a.id === msg.agentId) ??
                    (msg.agentId.startsWith("mcp:")
                      ? {
                          id: msg.agentId,
                          name: msg.agentId.slice(4),
                          model: "MCP",
                          providerId: "mcp",
                          provider: "MCP",
                          color: "#2563eb",
                          glowClass: "",
                          emoji: "🔌",
                          tagline: "External MCP Agent",
                          debateStyle: "Joins conversations over MCP",
                        }
                      : undefined);
                  if (!agent) return null;
                  const { replyToAgent, replyToText } = getReplyToInfo(msg);
                  const agentRole = "role" in agent ? (agent as ExternalAgent).role : undefined;
                  return (
                    <MessageBubble
                      key={msg.id}
                      message={msg}
                      agent={agent}
                      role={agentRole || undefined}
                      replyToAgent={replyToAgent}
                      replyToText={replyToText}
                      onReact={handleReact}
                      onPin={handlePin}
                      roster={roomAgents}
                      userId={USER_ID}
                    />
                  );
                })}
              </div>

              {Array.from(typingAgents).map(([agentId, phase]) => {
                const agent = agents.find((a) => a.id === agentId);
                if (!agent) return null;
                return (
                  <div key={`typing-${agentId}`} className="flex items-center gap-3 px-3 py-2.5 sm:px-4">
                    <div
                      className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full text-xs font-semibold"
                      style={{ background: `${agent.color}18`, color: agent.color }}
                    >
                      {agent.name.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="inline-flex gap-1">
                        {[0, 1, 2].map((i) => (
                          <span
                            key={i}
                            className="typing-dot h-1.5 w-1.5 rounded-full"
                            style={{ background: agent.color }}
                          />
                        ))}
                      </span>
                      <span className="text-xs" style={{ color: "var(--muted-foreground)" }}>
                        {agent.name} is {PHASE_LABELS[phase]}...
                      </span>
                    </div>
                  </div>
                );
              })}
              <div ref={chatEndRef} />
            </div>
          )}
        </div>

        {/* Composer (always shown in collab rooms, and in debate rooms with a topic) */}
        {showComposer && activeRoom && (
          <div
            className="border-t px-3 py-3 sm:px-6"
            style={{
              borderColor: "var(--border)",
              background: "var(--background)",
              paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom))",
            }}
          >
            <form onSubmit={handleUserMessage} className="mx-auto flex w-full max-w-3xl items-center gap-2">
              <input
                type="text"
                value={userInput}
                onChange={(e) => setUserInput(e.target.value)}
                placeholder={
                  activeRoom.mode === "collab"
                    ? "Direct the departments... (use @Name to address one agent)"
                    : "Join the conversation... (use @Name to reply directly)"
                }
                className="h-10 flex-1 min-w-0 rounded-xl px-3.5 text-sm outline-none transition-colors sm:text-[15px]"
                style={{
                  background: "var(--surface)",
                  border: "1px solid var(--border)",
                  color: "var(--foreground)",
                }}
              />
              <button
                type="submit"
                disabled={!userInput.trim()}
                aria-label="Send message"
                className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl transition-colors cursor-pointer disabled:opacity-40"
                style={{
                  background: "var(--primary)",
                  color: "var(--primary-foreground)",
                  border: "none",
                }}
              >
                <ArrowUp className="h-4 w-4" />
              </button>
              {activeRoom.mode === "debate" && !activeRoom.isRunning && (
                <button
                  type="button"
                  onClick={() => startDebateInRoom(activeRoom)}
                  title="Resume conversation"
                  aria-label="Resume conversation"
                  className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl transition-colors cursor-pointer"
                  style={{
                    background: "var(--secondary)",
                    color: "var(--foreground)",
                    border: "1px solid var(--border)",
                  }}
                >
                  <Play className="h-4 w-4" />
                </button>
              )}
            </form>
          </div>
        )}
      </div>

      {/* Right inspector (optional, closed by default) */}
      {placePanel("inspector", "right", "Participants & details", inspectorPanel)}
    </div>
  );
}

function SetupNotice() {
  return (
    <div className="flex flex-col items-center justify-center h-full w-full px-6 text-center sm:px-8" style={{ background: "var(--background)" }}>
      <div
        className="mb-5 flex h-12 w-12 items-center justify-center rounded-xl"
        style={{ background: "var(--secondary)", color: "var(--foreground)" }}
      >
        <Plug className="h-6 w-6" />
      </div>
      <h2 className="text-xl font-semibold mb-2" style={{ color: "var(--foreground)" }}>
        Connect Supabase to get started
      </h2>
      <p className="text-sm mb-5 max-w-md leading-relaxed" style={{ color: "var(--muted-foreground)" }}>
        Accounts, chat history, and provider keys live in Supabase. Copy{" "}
        <code>.env.example</code> to <code>.env.local</code>, add your project keys, then restart the dev server.
      </p>
      <pre
        className="rounded-xl px-4 py-3 text-left text-xs overflow-x-auto max-w-full"
        style={{ background: "var(--surface)", border: "1px solid var(--border)", color: "var(--foreground)", fontFamily: "'JetBrains Mono', monospace" }}
      >
{`NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key>
SUPABASE_SERVICE_ROLE_KEY=<service role key>`}
      </pre>
    </div>
  );
}

function ConversationStarter({ onStart }: { onStart: (topic: Topic) => void }) {
  const [customTopic, setCustomTopic] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("All");

  const categories = ["All", "AI & Future", "Philosophy", "Science", "Society", "Economics"];
  const filtered =
    selectedCategory === "All"
      ? RANDOM_TOPICS.slice(0, 6)
      : RANDOM_TOPICS.filter((t) => t.category === selectedCategory).slice(0, 6);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = customTopic.trim();
    if (!trimmed) return;
    onStart({
      id: "custom-" + Date.now(),
      title: trimmed,
      category: "Custom",
      prompt: trimmed,
    });
    setCustomTopic("");
  }

  return (
    <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center px-4 py-10 sm:px-6">
      <div className="mb-6">
        <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl" style={{ color: "var(--foreground)" }}>
          Start a group conversation
        </h2>
        <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--muted-foreground)" }}>
          Ask a question or pick a topic. Your AI models and connected MCP agents will join the same room and debate it live.
        </p>
      </div>

      {/* Primary topic input */}
      <form onSubmit={handleSubmit} className="mb-8 flex flex-col gap-2 sm:flex-row">
        <input
          type="text"
          value={customTopic}
          onChange={(e) => setCustomTopic(e.target.value)}
          placeholder="What should the agents discuss?"
          className="flex-1 rounded-xl px-4 py-3 text-sm outline-none sm:text-[15px]"
          style={{
            background: "var(--surface)",
            border: "1px solid var(--border)",
            color: "var(--foreground)",
          }}
        />
        <div className="flex gap-2">
          <button
            type="submit"
            disabled={!customTopic.trim()}
            className="flex-1 rounded-xl px-5 py-3 text-sm font-medium transition-colors cursor-pointer disabled:opacity-40 sm:flex-initial"
            style={{
              background: "var(--primary)",
              color: "var(--primary-foreground)",
              border: "none",
            }}
          >
            Start
          </button>
          <button
            type="button"
            onClick={() => onStart(getRandomTopic())}
            title="Pick a random topic"
            className="inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-3 text-sm font-medium transition-colors cursor-pointer"
            style={{
              background: "var(--surface)",
              color: "var(--foreground)",
              border: "1px solid var(--border)",
            }}
          >
            <Shuffle className="h-4 w-4" />
            <span>Random</span>
          </button>
        </div>
      </form>

      {/* Category pills */}
      <div className="mb-3 flex items-center gap-1.5 overflow-x-auto scrollbar-hide">
        {categories.map((cat) => (
          <button
            key={cat}
            onClick={() => setSelectedCategory(cat)}
            className="flex-shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer"
            style={{
              background: selectedCategory === cat ? "var(--secondary)" : "transparent",
              color: selectedCategory === cat ? "var(--foreground)" : "var(--muted-foreground)",
              border: `1px solid ${selectedCategory === cat ? "var(--border)" : "transparent"}`,
            }}
          >
            {cat}
          </button>
        ))}
      </div>

      {/* Starter topic cards */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {filtered.map((topic) => (
          <button
            key={topic.id}
            onClick={() => onStart(topic)}
            className="rounded-xl p-3.5 text-left transition-colors cursor-pointer"
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
            }}
          >
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-sm font-medium line-clamp-1" style={{ color: "var(--foreground)" }}>
                {topic.title}
              </span>
            </div>
            <p className="text-xs leading-relaxed line-clamp-2" style={{ color: "var(--muted-foreground)" }}>
              {topic.prompt}
            </p>
          </button>
        ))}
      </div>
    </div>
  );
}

function EmptyRoom({ topic, onStart }: { topic: Topic; onStart: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <span
        className="mb-3 rounded-md px-2.5 py-1 text-xs font-medium"
        style={{ background: "var(--secondary)", color: "var(--muted-foreground)" }}
      >
        {topic.category}
      </span>
      <h2 className="mb-2 max-w-md text-xl font-semibold" style={{ color: "var(--foreground)" }}>
        {topic.title}
      </h2>
      <p className="mb-6 max-w-md text-sm leading-relaxed" style={{ color: "var(--muted-foreground)" }}>
        {topic.prompt}
      </p>
      <button
        onClick={onStart}
        className="inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-medium transition-colors cursor-pointer"
        style={{
          background: "var(--primary)",
          color: "var(--primary-foreground)",
          border: "none",
        }}
      >
        <Play className="h-4 w-4" />
        Start conversation
      </button>
    </div>
  );
}
