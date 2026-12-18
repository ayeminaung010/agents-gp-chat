"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { AGENTS, Agent } from "./data/agents";
import { Topic } from "./data/topics";
import Sidebar from "./components/Sidebar";
import TopicBar, { PanelVisibility } from "./components/TopicBar";
import InsightsPanel from "./components/InsightsPanel";
import MessageBubble, { Message } from "./components/MessageBubble";
import RoomsPanel from "./components/RoomsPanel";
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
import { AgentBinding, fetchBindings, loadBindings } from "./store/agent-config";
import {
  clearRoomMessages,
  compactRoomMessages,
  createRoomRow,
  deleteRoomRow,
  finalizeMessage,
  deleteMessageRow,
  insertMessage,
  loadRooms,
  setMessagePinned,
  setMessageReactions,
  subscribeToRoomUpdates,
  updateRoomRow,
  type ExternalAgent,
} from "./store/rooms";
import {
  computeScores,
  countMessages,
  TurnError,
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
async function createRoom(topic: Topic | null = null): Promise<Room | null> {
  const stored = await createRoomRow(topic, DEFAULT_LIMIT);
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
  const [panels, setPanels] = useState<PanelVisibility>({ rooms: true, agents: true, insights: true });
  const breakpoint = useBreakpoint();

  // A panel is "docked" when it sits in the flex row beside the chat. Anything
  // not docked slides over the chat instead, so the transcript keeps the full
  // width on the screens that have none to spare. A tablet has room for one
  // dock; the roster is the panel worth keeping in view during a debate.
  const isDocked = useCallback(
    (key: keyof PanelVisibility) => {
      if (breakpoint === "desktop") return true;
      if (breakpoint === "tablet") return key === "agents";
      return false;
    },
    [breakpoint]
  );

  // Crossing a breakpoint re-seeds which panels are showing: everything on a
  // desktop, the roster on a tablet, nothing over a phone's chat.
  useEffect(() => {
    setPanels(
      breakpoint === "desktop"
        ? { rooms: true, agents: true, insights: true }
        : breakpoint === "tablet"
          ? { rooms: false, agents: true, insights: false }
          : { rooms: false, agents: false, insights: false }
    );
  }, [breakpoint]);

  const [rooms, setRooms] = useState<Room[]>([]);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  // agentId → what the agent is doing while it has not spoken yet. Reasoning
  // models can be quiet for a long time; saying which it is stops a live turn
  // from looking like a hung one.
  const [typingAgents, setTypingAgents] = useState<Map<string, TurnPhase>>(new Map());
  const [activeAgents, setActiveAgents] = useState<Set<string>>(
    new Set(AGENTS.map((a) => a.id))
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
  const roomAgents = useMemo<Agent[]>(
    () => [...agents, ...activeExternalAgents],
    [agents, activeExternalAgents]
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

  // Auto-compact when context is over 85%
  useEffect(() => {
    if (!activeRoom || !activeRoom.autoCompact) return;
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
    async (roomId: string, endpoint: AgentEndpoint, topic: Topic, roster: Agent[], signal: AbortSignal) => {
      const agent = endpoint.agent;
      const room = roomsRef.current.find((r) => r.id === roomId);
      if (!room) return;
      // Include any external MCP agents currently in the room so built-in
      // debaters see their names, can @-address them, and can react to them.
      const fullRoster = [...roster, ...room.externalAgents];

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
          { endpoint, topic, roster: fullRoster, messages: room.messages, signal },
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

        const agent = roster[turn % roster.length];
        turn++;
        if (benched.has(agent.id)) continue;

        const { providers: ps, bindings: bs } = configRef.current;
        const resolved = resolveAgent(agent, ps, bs);
        if ("error" in resolved) {
          bench(agent, resolved.error);
          continue;
        }

        try {
          await runAgentTurn(roomId, resolved.endpoint, topic, roster, signal);
          consecutiveFailures = 0;
          strikes.delete(agent.id);
        } catch (err) {
          if (signal.aborted) return;
          const detail = err instanceof Error ? err.message : String(err);

          if (err instanceof TurnError && err.retryable) {
            // Busy, not broken. The turn already backed off and tried again,
            // but a free endpoint can stay congested for minutes — so pass the
            // turn on and come back to this agent next round rather than
            // writing it off.
            const strike = (strikes.get(agent.id) ?? 0) + 1;
            strikes.set(agent.id, strike);
            if (strike >= MAX_BUSY_ROUNDS) {
              bench(agent, `${agent.name}'s provider stayed busy across ${strike} rounds — ${detail}`);
            } else if (strike === 1) {
              // Say it once; repeating it every round is just noise.
              void postSystemMessage(roomId, `⚠ ${agent.name} is busy — ${detail}\nTrying again next round.`);
            }
          } else {
            // Retrying cannot help, so the binding itself is wrong.
            bench(agent, `${agent.name} could not respond — ${detail}`);
          }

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

        if (signal.aborted) return;
        await sleep(randomDelay(), signal);
      }
    },
    [runAgentTurn]
  );

  function startDebateInRoom(room: Room) {
    if (!room.topic || isRunning(room.id)) return;
    const topic = room.topic;

    const roster = agents.filter((a) => activeAgents.has(a.id));
    if (roster.length === 0) {
      void postSystemMessage(room.id, "⚠ No agents are enabled. Turn at least one on in the agents panel.");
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
    const room = await createRoom(null);
    if (!room) return;
    setRooms((prev) => [...prev, room]);
    setActiveRoomId(room.id);
  }

  async function handleStartTopic(topic: Topic) {
    // An untouched room takes the topic; anything with history gets a new one.
    if (activeRoom && (activeRoom.messages.length === 0 || activeRoom.topic === null)) {
      const updatedRoom: Room = { ...activeRoom, topic };
      setRooms((prev) => prev.map((r) => (r.id === activeRoom.id ? updatedRoom : r)));
      await updateRoomRow(activeRoom.id, { topic });
      startDebateInRoom(updatedRoom);
      return;
    }

    const room = await createRoom(topic);
    if (!room) return;
    setRooms((prev) => [...prev, room]);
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
   * Adds `reactorId`'s reaction to a message, or removes it if already there.
   *
   * Reactions carry who gave them, so one reactor counts once — which also
   * stops a score being farmed by clicking the same emoji repeatedly.
   */
  function applyReaction(roomId: string, msgId: string, emoji: string, reactorId: string) {
    const current = roomsRef.current.find((r) => r.id === roomId)?.messages.find((m) => m.id === msgId);
    if (!current) return;

    const existing = current.reactions[emoji] ?? [];
    const next = existing.includes(reactorId)
      ? existing.filter((id) => id !== reactorId)
      : [...existing, reactorId];

    const reactions = { ...current.reactions, [emoji]: next };
    if (next.length === 0) delete reactions[emoji];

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
    applyReaction(activeRoomId, msgId, emoji, USER_ID);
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
    applyReaction(roomId, target.id, emoji, reactorId);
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
    a.download = `debate-${topicTitle.slice(0, 30).replace(/\s+/g, "-")}.txt`;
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

    const id = (await insertMessage(roomId, { agentId: USER_ID, text })) ?? newId();
    const msg: Message = {
      id,
      agentId: USER_ID,
      text,
      timestamp: new Date(),
      reactions: {},
      isPinned: false,
    };
    setRooms((prev) =>
      prev.map((r) => (r.id === roomId ? { ...r, messages: [...r.messages, msg] } : r))
    );

    // A live debate picks the message up on the next turn; an idle room with a
    // topic starts one so the agents actually answer.
    const room = roomsRef.current.find((r) => r.id === roomId);
    if (room?.topic && !isRunning(roomId)) {
      // Let the state update land so the first turn sees the message.
      setTimeout(() => {
        const fresh = roomsRef.current.find((r) => r.id === roomId);
        if (fresh) startDebateInRoom(fresh);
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
    setActiveAgents((prev) => {
      const next = new Set(prev);
      if (next.has(id)) { if (next.size > 1) next.delete(id); }
      else next.add(id);
      return next;
    });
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
        ready: ext.status === "online",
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
      // Docked panels toggle independently. Drawers do not: two of them
      // stacked over the same chat would leave the top one unreachable.
      if (!open || isDocked(key)) return { ...p, [key]: open };
      const next: PanelVisibility = { ...p, [key]: true };
      for (const other of ["rooms", "agents", "insights"] as (keyof PanelVisibility)[]) {
        if (other !== key && !isDocked(other)) next[other] = false;
      }
      return next;
    });
  }

  // Picking a room on a phone should get the drawer out of the way.
  function handleSelectRoom(roomId: string) {
    setActiveRoomId(roomId);
    if (!isDocked("rooms")) setPanels((p) => ({ ...p, rooms: false }));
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

  // Each panel is built once and then either docked into the row or handed to
  // a drawer, so the two layouts cannot drift apart.
  const roomsPanel = (
    <RoomsPanel
      rooms={rooms}
      activeRoomId={activeRoomId}
      onSelectRoom={handleSelectRoom}
      onCreateRoom={createEmptyRoom}
      onDeleteRoom={handleDeleteRoom}
      onStopRoom={stopRoom}
      onResumeRoom={(room) => startDebateInRoom(room)}
      onCollapse={() => togglePanel("rooms")}
    />
  );

  const agentsPanel = (
    <Sidebar
      agents={agents}
      externalAgents={activeExternalAgents}
      typingAgents={typingAgents}
      activeAgents={activeAgents}
      scores={scores}
      onToggleAgent={toggleAgent}
      messageCount={messageCount}
      user={user}
      onOpenSettings={() => setShowSettings(true)}
      onCollapse={() => togglePanel("agents")}
    />
  );

  const insightsPanel = (
    <InsightsPanel
      agents={roomAgents}
      scores={scores}
      messages={messages}
      pinnedMessages={pinnedMessages}
      agentModels={agentModels}
      topic={activeRoom?.topic?.title ?? ""}
      isRunning={activeRoom?.isRunning ?? false}
      onExport={handleExport}
      onClearChat={handleClearRoom}
      onCollapse={() => togglePanel("insights")}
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

  return (
    <div className="flex h-full w-full overflow-hidden grid-overlay" style={{ background: "var(--background)" }}>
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

      {/* Left panels — docked beside the chat, or slid over it */}
      {placePanel("rooms", "left", "Debate rooms", roomsPanel)}
      {placePanel("agents", "left", "Agent roster", agentsPanel)}

      {/* Main */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <TopicBar
          currentTopic={activeRoom?.topic ?? null}
          isRunning={activeRoom?.isRunning ?? false}
          onStart={handleStartTopic}
          onStop={() => activeRoom && stopRoom(activeRoom.id)}
          onNewTopic={createEmptyRoom}
          onShare={() => setShowShare(true)}
          panels={panels}
          onTogglePanel={togglePanel}
          hasMessages={messages.length > 0}
        />

        {activeRoom && messages.length > 0 && (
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

        <div className="flex-1 overflow-y-auto py-4">
          {!activeRoom && <NoRoomState onCreate={createEmptyRoom} />}
          {activeRoom && !activeRoom.topic && <PickTopicPrompt />}
          {activeRoom && activeRoom.topic && messages.length === 0 && !activeRoom.isRunning && (
            <EmptyRoom topic={activeRoom.topic} onStart={() => startDebateInRoom(activeRoom)} />
          )}

          {messages.map((msg) => {
            if (msg.agentId === USER_ID) {
              return (
                <div key={msg.id} className="message-in px-3 py-2 sm:px-4">
                  <div className="flex items-start gap-2 justify-end sm:gap-3">
                    <div className="rounded-xl px-4 py-2.5 max-w-[80%] break-words text-base leading-relaxed sm:max-w-md" style={{ background: "var(--primary)", color: "#fff", fontFamily: "'Outfit', sans-serif" }}>
                      {msg.text}
                    </div>
                    <div className="flex-shrink-0 flex items-center justify-center rounded-xl text-lg sm:text-xl" style={{ width: 34, height: 34, background: "var(--primary)", marginTop: 2 }}>
                      {user.avatar}
                    </div>
                  </div>
                </div>
              );
            }
            if (msg.agentId === SYSTEM_ID) {
              return (
                <div key={msg.id} className="message-in px-4 py-3 mx-3 my-2 rounded-xl sm:px-6 sm:mx-4" style={{ background: "var(--muted)", border: "1px solid var(--border)" }}>
                  <p className="text-sm leading-relaxed whitespace-pre-line" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 13 }}>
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
                    color: "#8b5cf6",
                    glowClass: "glow-violet",
                    emoji: "🔌",
                    tagline: "External MCP Agent",
                    debateStyle: "Joins conversations over MCP",
                  }
                : undefined);
            if (!agent) return null;
            const { replyToAgent, replyToText } = getReplyToInfo(msg);
            return (
              <MessageBubble key={msg.id} message={msg} agent={agent} replyToAgent={replyToAgent} replyToText={replyToText} onReact={handleReact} onPin={handlePin} roster={roomAgents} userId={USER_ID} />
            );
          })}

          {Array.from(typingAgents).map(([agentId, phase]) => {
            const agent = agents.find((a) => a.id === agentId);
            if (!agent) return null;
            return (
              <div key={`typing-${agentId}`} className="flex items-center gap-2 px-3 py-2 sm:gap-3 sm:px-4">
                <div className="flex-shrink-0 flex items-center justify-center rounded-xl" style={{ width: 34, height: 34, background: `${agent.color}18`, border: `1.5px solid ${agent.color}35`, fontSize: 18 }}>
                  {agent.emoji}
                </div>
                <div className="flex items-center gap-1.5 rounded-xl px-3 py-2" style={{ background: "var(--muted)" }}>
                  {[0, 1, 2].map((i) => <div key={i} className="typing-dot rounded-full" style={{ width: 6, height: 6, background: agent.color }} />)}
                </div>
                <span className="text-sm truncate" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}>
                  {agent.name} is {PHASE_LABELS[phase]}...
                </span>
              </div>
            );
          })}
          <div ref={chatEndRef} />
        </div>

        {/* Input bar */}
        <div
          className="px-3 py-3 border-t sm:px-4"
          style={{
            borderColor: "var(--border)",
            background: "var(--card)",
            // Clears the home indicator on notched phones; 0 everywhere else.
            paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom))",
          }}
        >
          <form onSubmit={handleUserMessage} className="flex gap-2 items-center">
            {/* The avatar is a decorative echo of the composer — the first
                thing to go when the row gets tight. */}
            <div className="hidden flex-shrink-0 items-center justify-center rounded-lg text-lg sm:flex" style={{ width: 34, height: 34, background: "var(--muted)", flexShrink: 0 }}>
              {user.avatar}
            </div>
            <div className="flex-1 flex items-center rounded-xl px-3 py-2" style={{ background: "var(--muted)", border: "1px solid var(--border)" }}>
              <input
                type="text"
                value={userInput}
                onChange={(e) => setUserInput(e.target.value)}
                placeholder={activeRoom ? "Message the debate..." : "Create a room to start"}
                disabled={!activeRoom}
                className="flex-1 min-w-0 bg-transparent outline-none text-base"
                // 16px is the threshold below which iOS Safari zooms in on focus.
                style={{ color: "var(--foreground)", fontFamily: "'Outfit', sans-serif", fontSize: 16 }}
              />
            </div>
            <button
              type="submit"
              disabled={!userInput.trim() || !activeRoom}
              aria-label="Send message"
              className="rounded-xl px-3 py-2 text-base font-medium transition-all flex-shrink-0 sm:px-4"
              style={{
                background: userInput.trim() && activeRoom ? "var(--primary)" : "var(--muted)",
                color: userInput.trim() && activeRoom ? "#fff" : "var(--muted-foreground)",
                border: "none",
                cursor: userInput.trim() && activeRoom ? "pointer" : "not-allowed",
                fontFamily: "'Outfit', sans-serif",
                minHeight: 38,
              }}
            >
              <span className="hidden sm:inline">Send</span>
              <span className="sm:hidden" aria-hidden="true">↑</span>
            </button>
            {activeRoom && !activeRoom.isRunning && activeRoom.topic && (
              <button
                type="button"
                onClick={() => startDebateInRoom(activeRoom)}
                aria-label="Resume debate"
                className="rounded-xl px-3 py-2 text-base font-medium flex-shrink-0"
                style={{ background: "#10b98118", color: "#10b981", border: "1px solid #10b98130", cursor: "pointer", fontFamily: "'Outfit', sans-serif", minHeight: 38 }}
              >
                ▶
              </button>
            )}
          </form>
        </div>
      </div>

      {/* Right panel */}
      {placePanel("insights", "right", "Debate insights", insightsPanel)}
    </div>
  );
}

function SetupNotice() {
  return (
    <div className="flex flex-col items-center justify-center h-full w-full px-6 text-center sm:px-8" style={{ background: "var(--background)" }}>
      <div className="text-6xl mb-6">🔌</div>
      <h2 className="text-2xl font-bold mb-3" style={{ fontFamily: "'Fraunces', serif", fontStyle: "italic", color: "var(--foreground)" }}>
        Supabase isn&apos;t connected
      </h2>
      <p className="text-base mb-5 max-w-md leading-relaxed" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>
        Accounts, debate history and provider keys all live in Supabase. Copy{" "}
        <code>.env.example</code> to <code>.env.local</code>, fill in your project details, then restart the dev server.
      </p>
      <pre
        className="rounded-xl px-4 py-3 text-left text-sm overflow-x-auto max-w-full"
        style={{ background: "var(--muted)", border: "1px solid var(--border)", color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
      >
{`NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key>
SUPABASE_SERVICE_ROLE_KEY=<service role key>`}
      </pre>
    </div>
  );
}

function NoRoomState({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center h-full px-6 text-center sm:px-8" style={{ minHeight: 400 }}>
      <div className="text-6xl mb-6" style={{ filter: "drop-shadow(0 0 24px rgba(124,58,237,0.4))" }}>🗂️</div>
      <h2 className="text-2xl font-bold mb-3" style={{ fontFamily: "'Fraunces', serif", fontStyle: "italic", color: "var(--foreground)" }}>No room selected</h2>
      <p className="text-base mb-6 max-w-xs leading-relaxed" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>
        Create a new debate room or select one from the panel on the left.
      </p>
      <button
        onClick={onCreate}
        className="rounded-xl px-8 py-3 text-base font-semibold transition-all hover:opacity-90"
        style={{ background: "var(--primary)", color: "#fff", border: "none", cursor: "pointer", fontFamily: "'Outfit', sans-serif", boxShadow: "0 0 24px rgba(124,58,237,0.35)" }}
      >
        + Create Room
      </button>
    </div>
  );
}

function PickTopicPrompt() {
  return (
    <div className="flex flex-col items-center justify-center h-full px-6 text-center sm:px-8" style={{ minHeight: 400 }}>
      <div className="text-5xl mb-5" style={{ filter: "drop-shadow(0 0 20px rgba(6,182,212,0.3))" }}>💬</div>
      <h2 className="text-xl font-bold mb-2" style={{ fontFamily: "'Fraunces', serif", fontStyle: "italic", color: "var(--foreground)" }}>
        Empty room
      </h2>
      <p className="text-base leading-relaxed max-w-xs" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>
        Pick a topic from the <strong style={{ color: "var(--accent)" }}>Topics</strong> button above or hit <strong style={{ color: "var(--accent)" }}>🎲 Random</strong> to assign one and start the debate.
      </p>
    </div>
  );
}

function EmptyRoom({ topic, onStart }: { topic: Topic; onStart: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center h-full px-6 text-center sm:px-8" style={{ minHeight: 400 }}>
      <div className="text-6xl mb-5" style={{ filter: "drop-shadow(0 0 20px rgba(124,58,237,0.3))" }}>🤖</div>
      <span className="text-sm px-2 py-0.5 rounded-full mb-3" style={{ background: "var(--primary)", color: "#fff", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}>
        {topic.category}
      </span>
      <h2 className="text-xl font-bold mb-3" style={{ fontFamily: "'Fraunces', serif", fontStyle: "italic", color: "var(--foreground)", maxWidth: 360 }}>
        {topic.title}
      </h2>
      <p className="text-base mb-6 max-w-sm leading-relaxed" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>
        {topic.prompt}
      </p>
      <button
        onClick={onStart}
        className="rounded-xl px-8 py-3 text-base font-semibold transition-all hover:opacity-90"
        style={{ background: "var(--primary)", color: "#fff", border: "none", cursor: "pointer", fontFamily: "'Outfit', sans-serif", boxShadow: "0 0 20px rgba(124,58,237,0.3)" }}
      >
        ▶ Start Debate
      </button>
    </div>
  );
}
