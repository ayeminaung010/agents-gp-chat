"use client";

import { Scissors, Zap } from "lucide-react";
import { estimateTokens } from "../store/providers";
import { Message } from "./MessageBubble";

const DEFAULT_LIMIT = 128000;

interface ContextBarProps {
  messages: Message[];
  contextLimit: number;
  autoCompact: boolean;
  onToggleAutoCompact: () => void;
  onCompactNow: () => void;
}

export default function ContextBar({
  messages,
  contextLimit,
  autoCompact,
  onToggleAutoCompact,
  onCompactNow,
}: ContextBarProps) {
  const usedTokens = messages.reduce(
    (sum, m) => sum + estimateTokens(m.text),
    0
  );
  const pct = Math.min((usedTokens / contextLimit) * 100, 100);
  const remaining = contextLimit - usedTokens;
  const isWarning = pct > 70;
  const isDanger = pct > 90;

  const color = isDanger ? "var(--destructive)" : isWarning ? "#d97706" : "var(--success)";

  if (messages.length === 0) return null;

  return (
    <div
      className="flex items-center gap-3 border-b px-4 py-1.5 text-xs"
      style={{
        borderColor: "var(--border)",
        background: "var(--surface)",
      }}
    >
      <span
        className="flex-shrink-0 font-medium"
        style={{ color: "var(--muted-foreground)" }}
      >
        Context
      </span>

      <div className="flex-1 rounded-full overflow-hidden" style={{ height: 4, background: "var(--border)" }}>
        <div
          className="h-full rounded-full transition-all duration-500"
          style={{ width: `${pct}%`, background: color }}
        />
      </div>

      <span
        className="hidden flex-shrink-0 tabular-nums sm:inline"
        style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}
      >
        {formatTokens(usedTokens)} / {formatTokens(contextLimit)}
      </span>

      <span
        className="hidden flex-shrink-0 md:inline"
        style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}
      >
        {formatTokens(remaining)} left
      </span>

      <button
        onClick={onToggleAutoCompact}
        aria-label="Toggle auto-compaction"
        aria-pressed={autoCompact}
        className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs flex-shrink-0 transition-colors cursor-pointer"
        style={{
          background: autoCompact ? "var(--card)" : "transparent",
          color: autoCompact ? "var(--foreground)" : "var(--muted-foreground)",
          border: "1px solid var(--border)",
        }}
      >
        <Zap className="h-3 w-3" />
        <span className="hidden sm:inline">Auto</span>
      </button>

      {(isWarning || messages.length > 20) && (
        <button
          onClick={onCompactNow}
          aria-label="Compact context now"
          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium flex-shrink-0 transition-colors cursor-pointer"
          style={{
            background: "var(--card)",
            color: isDanger ? "var(--destructive)" : "#d97706",
            border: "1px solid var(--border)",
          }}
          title="Summarize oldest messages to free context"
        >
          <Scissors className="h-3 w-3" />
          <span className="hidden sm:inline">{isDanger ? "Compact now" : "Compact"}</span>
        </button>
      )}
    </div>
  );
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(1) + "k";
  return String(n);
}

/* Context window compaction logic */

export interface CompactionPlan {
  summary: string;
  /** Ids of the messages the summary stands in for. */
  supersededIds: string[];
  recent: Message[];
}

/**
 * Works out what a compaction would do without performing it, so the caller
 * can record the summary and mark the superseded rows in one transaction.
 */
export function planCompaction(messages: Message[], keepRecent = 20): CompactionPlan | null {
  if (messages.length <= keepRecent) return null;

  const toSummarize = messages.slice(0, messages.length - keepRecent);
  const recent = messages.slice(messages.length - keepRecent);

  return {
    summary: buildSummary(toSummarize),
    supersededIds: toSummarize.map((m) => m.id),
    recent,
  };
}

export function compactMessages(messages: Message[], keepRecent = 20): Message[] {
  const plan = planCompaction(messages, keepRecent);
  if (!plan) return messages;

  const summaryMsg: Message = {
    id: `compact-${Date.now()}`,
    agentId: "__system__",
    text: plan.summary,
    timestamp: new Date(),
    reactions: {},
    isPinned: false,
    isStreaming: false,
  };

  return [summaryMsg, ...plan.recent];
}

function buildSummary(messages: Message[]): string {
  const agentCounts: Record<string, number> = {};
  const snippets: string[] = [];

  messages.forEach((m) => {
    if (m.agentId === "__user__" || m.agentId === "__system__") return;
    agentCounts[m.agentId] = (agentCounts[m.agentId] || 0) + 1;
    if (snippets.length < 3) snippets.push(`${m.agentId}: "${m.text.slice(0, 60)}…"`);
  });

  const agentList = Object.entries(agentCounts)
    .map(([id, c]) => `${id} (${c} msgs)`)
    .join(", ");

  return `📋 [Context compacted — ${messages.length} earlier messages summarized]\n\nParticipants: ${agentList}\n\nKey points from earlier:\n${snippets.map((s, i) => `${i + 1}. ${s}`).join("\n")}`;
}

export { DEFAULT_LIMIT };
