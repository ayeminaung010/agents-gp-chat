"use client";

import { useState } from "react";
import { Pin } from "lucide-react";
import { useHasHover } from "../hooks/useBreakpoint";
import { Agent } from "../data/agents";
import { REACTIONS, REACTION_EMOJIS, type Reactions } from "../data/reactions";

export interface Message {
  id: string;
  agentId: string;
  text: string;
  timestamp: Date;
  isStreaming?: boolean;
  reactions: Reactions;
  isPinned?: boolean;
  replyTo?: string;
}

interface MessageBubbleProps {
  message: Message;
  agent: Agent;
  replyToAgent?: Agent;
  replyToText?: string;
  onReact: (msgId: string, emoji: string) => void;
  onPin: (msgId: string) => void;
  roster?: Agent[];
  userId?: string;
}

export default function MessageBubble({
  message,
  agent,
  replyToAgent,
  replyToText,
  onReact,
  onPin,
  roster = [],
  userId = "__user__",
}: MessageBubbleProps) {
  function reactorLabel(id: string): string {
    if (id === userId) return "You";
    const found = roster.find((a) => a.id === id);
    return found ? found.name : id;
  }

  const [showReactions, setShowReactions] = useState(false);
  const hasHover = useHasHover();
  const timeStr = message.timestamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const isMcp = agent.providerId === "mcp";

  return (
    <div
      className="message-in group relative flex gap-3 rounded-xl px-3 py-3 transition-colors sm:px-4"
      style={{
        background: showReactions ? "var(--surface)" : "transparent",
      }}
      onMouseEnter={hasHover ? () => setShowReactions(true) : undefined}
      onMouseLeave={hasHover ? () => setShowReactions(false) : undefined}
      onClick={hasHover ? undefined : () => setShowReactions((v) => !v)}
    >
      {/* Avatar */}
      <div
        className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full mt-0.5 text-xs font-semibold"
        style={{
          background: `${agent.color}18`,
          color: agent.color,
        }}
      >
        {isMcp ? agent.emoji : agent.name.slice(0, 2).toUpperCase()}
      </div>

      <div className="flex-1 min-w-0">
        {/* Header */}
        <div className="flex items-center gap-2 mb-1 flex-wrap">
          <span className="text-sm font-semibold" style={{ color: "var(--foreground)" }}>
            {agent.name}
          </span>
          <span
            className="rounded-md px-1.5 py-0.5 text-[11px] font-medium"
            style={{
              background: isMcp ? "rgba(37, 99, 235, 0.1)" : "var(--secondary)",
              color: isMcp ? "var(--accent)" : "var(--muted-foreground)",
            }}
          >
            {agent.provider}
          </span>
          <span className="text-xs" style={{ color: "var(--muted-foreground)" }}>
            {timeStr}
          </span>
          {message.isPinned && (
            <Pin className="h-3.5 w-3.5" style={{ color: "#d97706" }} aria-label="Pinned" />
          )}
        </div>

        {/* Reply context */}
        {replyToAgent && replyToText && (
          <div
            className="mb-2 truncate rounded-r-md px-2.5 py-1 text-xs"
            style={{
              background: "var(--surface)",
              borderLeft: `2px solid ${replyToAgent.color}`,
              color: "var(--muted-foreground)",
            }}
          >
            <span className="font-medium" style={{ color: "var(--foreground)" }}>
              {replyToAgent.name}:{" "}
            </span>
            {replyToText.slice(0, 90)}
          </div>
        )}

        {/* Message text */}
        <p
          className="text-[15px] leading-[1.6] break-words"
          style={{ color: "var(--card-foreground)" }}
        >
          {message.text}
          {message.isStreaming && <span className="stream-cursor" style={{ color: agent.color }} />}
        </p>

        {/* Reactions */}
        {Object.values(message.reactions).some((reactors) => reactors.length > 0) && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {Object.entries(message.reactions)
              .filter(([, reactors]) => reactors.length > 0)
              .map(([emoji, reactors]) => {
                const names = reactors.map(reactorLabel);
                const mine = reactors.includes(userId);
                const meaning = REACTIONS.find((r) => r.emoji === emoji)?.meaning ?? "";
                return (
                  <button
                    key={emoji}
                    onClick={(e) => {
                      e.stopPropagation();
                      onReact(message.id, emoji);
                    }}
                    title={`${names.join(", ")}${meaning ? ` — ${meaning}` : ""}`}
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs transition-colors cursor-pointer"
                    style={{
                      background: mine ? "rgba(37, 99, 235, 0.1)" : "var(--secondary)",
                      border: `1px solid ${mine ? "var(--accent)" : "var(--border)"}`,
                      color: "var(--foreground)",
                    }}
                  >
                    <span>{emoji}</span>
                    <span className="tabular-nums font-medium">{reactors.length}</span>
                  </button>
                );
              })}
          </div>
        )}
      </div>

      {/* Hover action toolbar */}
      {showReactions && !message.isStreaming && (
        <div
          className="absolute right-3 top-2 z-10 flex items-center gap-0.5 rounded-lg p-1 shadow-sm"
          style={{
            background: "var(--card)",
            border: "1px solid var(--border)",
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {REACTION_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              onClick={() => onReact(message.id, emoji)}
              aria-label={`React with ${emoji}`}
              className="flex h-7 w-7 items-center justify-center rounded-md text-sm transition-colors cursor-pointer"
              style={{ background: "transparent", border: "none" }}
            >
              {emoji}
            </button>
          ))}
          <div className="mx-0.5 h-4 w-px" style={{ background: "var(--border)" }} />
          <button
            onClick={() => onPin(message.id)}
            title={message.isPinned ? "Unpin message" : "Pin message"}
            aria-label={message.isPinned ? "Unpin message" : "Pin message"}
            className="flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer"
            style={{
              background: "transparent",
              border: "none",
              color: message.isPinned ? "#d97706" : "var(--muted-foreground)",
            }}
          >
            <Pin className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
