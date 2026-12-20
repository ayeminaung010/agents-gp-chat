import { Agent, AGENTS } from "../data/agents";
import { Topic } from "../data/topics";
import { Message } from "../components/MessageBubble";
import { Provider, estimateTokens } from "../store/providers";
import { AgentBinding } from "../store/agent-config";
import { REACTIONS, normaliseReactionEmoji, reactionWeight } from "../data/reactions";

export const USER_ID = "__user__";
export const SYSTEM_ID = "__system__";

/**
 * Room for the reply, reserved out of the model's context.
 *
 * This has to be far larger than the reply itself. Reasoning models bill their
 * private thinking against the same allowance, so a budget sized for "2-5
 * sentences" is spent before the model writes a single visible word — which
 * looks like an agent that thinks forever and never speaks.
 */
export const REPLY_TOKENS = 1200;
const TRANSCRIPT_BUDGET = 6000;

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

/* ── Display identity ── */

/**
 * An agent labelled with the model it is actually bound to.
 *
 * The persona (id, colour, debating style) is fixed; the model behind it is
 * not. Deriving the name from the binding is what stops a bubble reading
 * "Claude Sonnet 5" while the request goes to Gemma.
 */
export function resolveDisplayAgents(
  providers: Provider[],
  bindings: Record<string, AgentBinding>
): Agent[] {
  return AGENTS.map((agent) => {
    const binding = bindings[agent.id];
    if (!binding) return agent;

    const provider = providers.find((p) => p.id === binding.providerId);
    const catalogued = provider?.models.find((m) => m.id === binding.model)?.name;

    // Catalogue name, else the readable tail of the model id, else the
    // persona's own fallback label.
    const fromId = binding.model.split("/").pop()?.replace(/:free$/, "");
    const name = catalogued ?? fromId ?? agent.name;

    return {
      ...agent,
      name: cleanModelName(name),
      model: binding.model,
      providerId: binding.providerId,
      provider: provider?.name ?? agent.provider,
    };
  });
}

/**
 * Catalogue names arrive as "NVIDIA: Nemotron 3 Super (free)". The vendor
 * prefix and tier suffix are noise in a chat bubble, and the parentheses
 * confuse the "@Name" addressing convention.
 */
function cleanModelName(name: string): string {
  return name
    .replace(/\s*\(free\)\s*$/i, "")
    .replace(/^[^:]{1,20}:\s*/, "")
    .trim();
}

/* ── Prompting ── */

export function buildSystemPrompt(agent: Agent, topic: Topic, roster: Agent[]): string {
  const others = roster.filter((a) => a.id !== agent.id).map((a) => a.name);
  const participants = others.length > 0 ? others.join(", ") : "no other models yet";

  return [
    `You are ${agent.name}, one of ${roster.length} AI models taking part in a live, unscripted group debate.`,
    `Your persona: ${agent.tagline}. Your debating style: ${agent.debateStyle}.`,
    ``,
    `Topic: "${topic.title}" (${topic.category}).`,
    topic.prompt,
    ``,
    `Other participants: ${participants}. A human observer may also join in; their messages are labelled "Human".`,
    ``,
    `Rules for every turn:`,
    `- Speak only as ${agent.name}. Never write another participant's turn, and never prefix your own name.`,
    `- Contribute exactly one message: 2-5 sentences, under 90 words.`,
    `- Move the debate forward. Add a new argument, concrete evidence, or a specific objection. Never restate a point already made.`,
    `- To answer one participant directly, start your message with "@TheirName " — nothing before it except the optional reaction tag described below.`,
    `- Hold a real position and defend it. Disagreement is welcome; empty agreement is not.`,
    `- Plain conversational prose. No markdown headings, no bullet lists, no stage directions.`,
    ``,
    `You may also react to the last thing another participant said. To do it, put`,
    `exactly one tag at the very start of your message, before the "@TheirName" if`,
    `you use one, in the form [emoji @TheirName]:`,
    ...REACTIONS.map((r) => `  ${r.emoji} — ${r.meaning}`),
    `Example: [${REACTIONS[0].emoji} @${others[0] ?? "SomeModel"}] That reframes the problem usefully, but it ignores enforcement costs.`,
    `React only when you mean it, never to yourself, and never more than one tag.`,
    `Apart from that tag, use no emoji anywhere in your message.`,
  ].join("\n");
}

/**
 * Renders the room history as an alternating turn list. The agent's own
 * messages become `assistant` turns; everyone else's are folded into `user`
 * turns tagged with the speaker, which is the only shape every provider
 * (including Gemini, which rejects consecutive same-role turns) accepts.
 */
function formatReactionsSummary(reactions: Message["reactions"], roster: Agent[]): string {
  const parts: string[] = [];
  for (const [emoji, reactors] of Object.entries(reactions ?? {})) {
    if (!reactors || reactors.length === 0) continue;
    const names = reactors.map((id) =>
      id === USER_ID ? "Human" : roster.find((a) => a.id === id)?.name ?? id
    );
    parts.push(`${emoji} ${names.join(", ")}`);
  }
  return parts.length > 0 ? `[Reactions: ${parts.join(" · ")}]` : "";
}

export function buildTranscript(
  agent: Agent,
  messages: Message[],
  topic: Topic,
  roster: Agent[]
): ChatTurn[] {
  const labelled: ChatTurn[] = [];
  for (const m of messages) {
    if (m.text.trim().length === 0 || m.agentId === SYSTEM_ID) continue;
    const reactionNote = formatReactionsSummary(m.reactions, roster);
    if (m.agentId === agent.id) {
      labelled.push({ role: "assistant", content: m.text.trim() });
      if (reactionNote) {
        labelled.push({ role: "user", content: `(On your last message: ${reactionNote})` });
      }
      continue;
    }
    const speaker =
      m.agentId === USER_ID ? "Human" : roster.find((a) => a.id === m.agentId)?.name ?? "Participant";
    const text = reactionNote ? `${speaker}: ${m.text.trim()}\n${reactionNote}` : `${speaker}: ${m.text.trim()}`;
    labelled.push({ role: "user", content: text });
  }

  // Drop the oldest turns until the transcript fits the budget.
  let used = labelled.reduce((sum, t) => sum + estimateTokens(t.content), 0);
  let start = 0;
  while (start < labelled.length && used > TRANSCRIPT_BUDGET) {
    used -= estimateTokens(labelled[start].content);
    start++;
  }
  const trimmed = labelled.slice(start);

  // Merge neighbours that share a role, then guarantee the sequence opens on a
  // user turn — providers reject a conversation that starts with `assistant`.
  const merged: ChatTurn[] = [];
  for (const turn of trimmed) {
    const last = merged[merged.length - 1];
    if (last && last.role === turn.role) last.content += `\n\n${turn.content}`;
    else merged.push({ ...turn });
  }
  while (merged.length > 0 && merged[0].role === "assistant") merged.shift();

  if (merged.length === 0) {
    return [{ role: "user", content: `Moderator: ${topic.prompt} Open the debate with your position.` }];
  }
  merged.push({ role: "user", content: "Moderator: your turn." });
  return merged;
}

/* ── Addressing ── */

/**
 * Splits a leading "@Name" off a reply. Returns the addressed agent's id when
 * the name matches a participant, so threading reflects what was actually said
 * rather than a coin flip.
 */
/** A participant named the way a model spelled it, or undefined. */
function matchAgent(spoken: string, roster: Agent[]): Agent | undefined {
  const needle = spoken.trim().replace(/^@+/, "").toLowerCase();
  if (!needle) return undefined;
  return (
    roster.find((a) => a.id.toLowerCase() === needle || a.name.toLowerCase() === needle) ??
    roster.find((a) => a.name.toLowerCase().startsWith(needle))
  );
}

function matchTargetId(spoken: string, roster: Agent[]): string | undefined {
  const needle = spoken.trim().replace(/^@+/, "").toLowerCase();
  if (!needle) return undefined;
  if (needle === "human" || needle === "user" || needle === USER_ID) return USER_ID;
  return matchAgent(needle, roster)?.id;
}

/**
 * Splits a leading "[emoji @Name]" reaction tag off a turn.
 *
 * Tolerates minor model formatting drift (`[emoji Name]`, `[@Name emoji]`,
 * Unicode variation selectors, and Unicode names) while still stripping
 * malformed or self-directed tags so scaffolding never leaks into the chat.
 */
export function parseReaction(
  text: string,
  roster: Agent[],
  selfId: string
): { reaction?: { emoji: string; targetId: string }; body: string } {
  const bracket = /^\s*\[\s*([^\]]{2,64}?)\s*\]\s*/u.exec(text);
  if (!bracket) return { body: text };

  const inner = bracket[1].trim();
  const body = text.slice(bracket[0].length);

  // Match either "[emoji @Name]" / "[emoji Name]" or "[@Name emoji]"
  const firstFirst = /^(\S+)\s+@?(.+)$/u.exec(inner);
  const emojiFirst = firstFirst ? normaliseReactionEmoji(firstFirst[1]) : null;
  if (firstFirst && emojiFirst) {
    const targetId = matchTargetId(firstFirst[2], roster);
    if (!targetId || targetId === selfId) return { body };
    return { reaction: { emoji: emojiFirst, targetId }, body };
  }

  const lastEmoji = /^@?(.+?)\s+(\S+)$/u.exec(inner);
  const emojiLast = lastEmoji ? normaliseReactionEmoji(lastEmoji[2]) : null;
  if (lastEmoji && emojiLast) {
    const targetId = matchTargetId(lastEmoji[1], roster);
    if (!targetId || targetId === selfId) return { body };
    return { reaction: { emoji: emojiLast, targetId }, body };
  }

  // Only strip unrecognised brackets if they look like a reaction attempt (@ inside)
  if (inner.includes("@")) return { body };
  return { body: text };
}

export function parseAddressee(text: string, roster: Agent[]): { replyTo?: string; body: string } {
  const at = /^\s*@/.exec(text);
  if (!at) return { body: text };
  const after = text.slice(at[0].length);
  const lower = after.toLowerCase();

  // Full names first, longest first. Most models here are named with spaces
  // ("Gemini 3.7 Flash"), and a shortest-match rule stops at "Gemini" and
  // leaves "3.7 Flash" at the head of the message as if it were the argument.
  for (const agent of [...roster].sort((a, b) => b.name.length - a.name.length)) {
    const name = agent.name.toLowerCase();
    if (!lower.startsWith(name)) continue;
    const rest = after.slice(name.length);
    // Must end at a boundary, so "@GPT" cannot claim "@GPT-4".
    if (rest && /^[\w.-]/.test(rest)) continue;
    const gap = /^[,:]?\s*/.exec(rest)?.[0] ?? "";
    return { replyTo: agent.id, body: after.slice(name.length + gap.length) };
  }

  // Then an abbreviation the model chose itself — "@Gemini" for "Gemini 3.7
  // Flash". Only one token, so it cannot swallow the sentence.
  const token = /^([\w.-]{1,32})[,:]?\s+/.exec(after);
  if (!token) return { body: text };
  const target = matchAgent(token[1], roster);
  if (!target) return { body: text };
  return { replyTo: target.id, body: after.slice(token[0].length) };
}

/**
 * Everything structural at the front of a turn: an optional reaction tag, then
 * an optional "@Name" addressee, leaving the argument itself.
 */
export function parseTurn(
  text: string,
  roster: Agent[],
  selfId: string
): { reaction?: { emoji: string; targetId: string }; replyTo?: string; body: string } {
  const first = parseReaction(text, roster, selfId);
  const addressed = parseAddressee(first.body, roster);
  if (first.reaction) {
    return { reaction: first.reaction, ...addressed };
  }
  // Handle models that put "@Name [emoji @Name]" in reverse order.
  const second = parseReaction(addressed.body, roster, selfId);
  return { reaction: second.reaction, replyTo: addressed.replyTo, body: second.body };
}

/* ── Derived stats ── */

/**
 * Debate score from what actually happened in the room: substance of an
 * agent's own messages, how often others addressed it, and the reactions and
 * pins its messages earned.
 *
 * Reactions are weighted rather than counted, because they do not all mean
 * approval — see `REACTIONS`. Agent and human reactions count the same: a
 * rival model conceding a point is at least as good evidence that it landed
 * as the observer saying so.
 */
export function computeScores(messages: Message[], roster: Agent[] = AGENTS): Record<string, number> {
  const scores: Record<string, number> = Object.fromEntries(roster.map((a) => [a.id, 0]));

  for (const msg of messages) {
    if (msg.agentId === USER_ID || msg.agentId === SYSTEM_ID) continue;
    if (!(msg.agentId in scores)) continue;

    const words = msg.text.trim().split(/\s+/).filter(Boolean).length;
    scores[msg.agentId] += Math.min(Math.round(words / 10), 8);

    for (const [emoji, reactors] of Object.entries(msg.reactions ?? {})) {
      scores[msg.agentId] += reactionWeight(emoji) * reactors.length;
    }
    if (msg.isPinned) scores[msg.agentId] += 4;

    // Being answered directly is the clearest signal a point landed.
    if (msg.replyTo && msg.replyTo in scores) scores[msg.replyTo] += 3;
  }

  return scores;
}

export function countMessages(messages: Message[], roster: Agent[] = AGENTS): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(roster.map((a) => [a.id, 0]));
  for (const msg of messages) {
    if (msg.agentId in counts) counts[msg.agentId] += 1;
  }
  return counts;
}

/* ── Resolving an agent to a live endpoint ── */

export interface AgentEndpoint {
  agent: Agent;
  provider: Provider;
  model: string;
}

export function resolveAgent(
  agent: Agent,
  providers: Provider[],
  bindings: Record<string, AgentBinding>
): { endpoint: AgentEndpoint } | { error: string } {
  const binding = bindings[agent.id] ?? { providerId: agent.providerId, model: agent.model };
  const provider = providers.find((p) => p.id === binding.providerId);

  if (!provider) return { error: `${agent.name}: provider "${binding.providerId}" is not configured.` };
  if (!provider.isEnabled) return { error: `${agent.name}: ${provider.name} is disabled in Settings › Providers.` };
  if (!binding.model) return { error: `${agent.name}: no model selected in Settings › Models.` };
  // `hasServerKey` covers deployments that supply a shared key by env var, so
  // a user without their own key can still run.
  if (!provider.hasKey && !provider.hasServerKey) {
    return { error: `${agent.name}: no API key for ${provider.name}. Add one in Settings › Providers.` };
  }

  return { endpoint: { agent, provider, model: binding.model } };
}

/* ── Streaming a turn ── */

export interface TurnRequest {
  endpoint: AgentEndpoint;
  topic: Topic;
  roster: Agent[];
  messages: Message[];
  signal: AbortSignal;
}

/** What the caller is told while a turn is in flight. */
export interface TurnProgress {
  /** The visible reply so far. Empty while the model is still thinking. */
  text: string;
  /** True once the model has emitted private reasoning but no reply yet. */
  isReasoning: boolean;
  /** Set while waiting to re-attempt after a busy provider turned us away. */
  retryIn?: number;
}

/** One frame of a turn, as sent by `/api/chat`. Mirrors `TurnEvent`. */
type TurnEvent =
  | { type: "delta"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "done"; finish?: string }
  | { type: "error"; message: string; retryable?: boolean };

/**
 * A failure the provider itself described as temporary. Retrying one of these
 * is the difference between a debate that survives a busy free tier and one
 * that fills the room with warnings.
 */
export class TurnError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
    this.name = "TurnError";
  }
}

/** Backoff between attempts. Free tiers recover in seconds, not milliseconds. */
const RETRY_DELAYS_MS = [2_000, 6_000];

function pause(ms: number, signal: AbortSignal): Promise<void> {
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
 * Calls the model behind `endpoint` and reports progress as it arrives.
 *
 * A provider that reports itself busy is retried with backoff; anything else
 * — a wrong model id, a rejected key — fails immediately, because asking again
 * would give the same answer.
 */
export async function streamAgentTurn(
  req: TurnRequest,
  onProgress: (progress: TurnProgress) => void
): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await attemptTurn(req, onProgress);
    } catch (err) {
      const retryable = err instanceof TurnError && err.retryable;
      if (!retryable || attempt >= RETRY_DELAYS_MS.length || req.signal.aborted) throw err;

      const wait = RETRY_DELAYS_MS[attempt];
      onProgress({ text: "", isReasoning: false, retryIn: wait });
      await pause(wait, req.signal);
      if (req.signal.aborted) throw err;
    }
  }
}

/** One attempt at a turn. Throws `TurnError` so the caller can decide to retry. */
async function attemptTurn(
  req: TurnRequest,
  onProgress: (progress: TurnProgress) => void
): Promise<string> {
  const { endpoint, topic, roster, messages, signal } = req;

  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({
      // Identity only — the server resolves the key from Vault.
      provider: {
        id: endpoint.provider.id,
        name: endpoint.provider.name,
        baseUrl: endpoint.provider.baseUrl,
      },
      model: endpoint.model,
      system: buildSystemPrompt(endpoint.agent, topic, roster),
      messages: buildTranscript(endpoint.agent, messages, topic, roster),
      maxTokens: REPLY_TOKENS,
      temperature: 0.9,
    }),
  });

  if (!res.ok) {
    const body = await res
      .json()
      .then((j: { error?: string; retryable?: boolean }) => j)
      .catch(() => null);
    throw new TurnError(
      body?.error || `Request to ${endpoint.provider.name} failed (${res.status})`,
      body?.retryable ?? res.status >= 500
    );
  }
  if (!res.body) throw new TurnError(`${endpoint.provider.name} returned no response body`, true);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();

  let buffer = "";
  let full = "";
  let isReasoning = false;
  let failure = "";
  let failureRetryable = false;

  /** Applies one NDJSON line. Returns false once the turn is over. */
  function apply(line: string): boolean {
    if (!line.trim()) return true;

    let event: TurnEvent;
    try {
      event = JSON.parse(line);
    } catch {
      return true; // a partial line; the next chunk completes it
    }

    switch (event.type) {
      case "delta":
        full += event.text;
        isReasoning = false;
        onProgress({ text: full, isReasoning });
        return true;
      case "reasoning":
        // Private thinking. Never shown as the reply, but it proves the turn
        // is alive rather than stalled.
        if (!full) {
          isReasoning = true;
          onProgress({ text: full, isReasoning });
        }
        return true;
      case "error":
        failure = event.message;
        // Only worth another attempt while nothing has been shown yet —
        // restarting mid-sentence would duplicate what the user already read.
        failureRetryable = (event.retryable ?? false) && !full;
        return false;
      case "done":
        return false;
    }
  }

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    let newline: number;
    let ended = false;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!apply(line)) { ended = true; break; }
    }
    if (ended) break;
  }

  await reader.cancel().catch(() => {});

  if (failure) throw new TurnError(failure, failureRetryable);

  const text = full.trim();
  if (!text) throw new TurnError(`${endpoint.agent.name} returned an empty reply`, false);
  return text;
}
