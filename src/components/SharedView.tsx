"use client";

import { Message } from "./MessageBubble";
import { MessageSquare } from "lucide-react";
import { Topic } from "../data/topics";
import type { SharedPayload } from "../lib/share";

type SharedAgent = SharedPayload["roster"][number];

interface SharedViewProps {
  topic: Topic | null;
  messages: Message[];
  /** The sender's agents, carried in the link — never the local default cast. */
  roster: SharedAgent[];
  onExit: () => void;
}

/** Keeps a message visible even when its speaker is missing from the roster. */
const UNKNOWN_AGENT: Omit<SharedAgent, "id"> = {
  name: "Agent",
  provider: "",
  color: "#94a3b8",
  emoji: "\u{1F916}",
};

export default function SharedView({ topic, messages, roster, onExit }: SharedViewProps) {
  const lookup = (id: string): SharedAgent => roster.find((a) => a.id === id) ?? { id, ...UNKNOWN_AGENT };
  const agentIds = [...new Set(messages.map((m) => m.agentId).filter((id) => !["__user__", "__system__"].includes(id)))];

  return (
    <div className="flex flex-col h-full w-full" style={{ background: "var(--background)" }}>
      {/* Header */}
      <div
        className="flex items-center justify-between gap-2 px-3 py-3 border-b flex-shrink-0 sm:px-6 sm:py-4"
        style={{ background: "var(--card)", borderColor: "var(--border)" }}
      >
        <div className="flex min-w-0 items-center gap-3">
          <div
            className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg"
            style={{ background: "var(--primary)", color: "var(--primary-foreground)" }}
          >
            <MessageSquare className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                className="hidden text-sm px-2 py-0.5 rounded-full sm:inline"
                style={{ background: "var(--muted)", color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}
              >
                SHARED DEBATE
              </span>
              {topic && (
                <span
                  className="text-sm px-2 py-0.5 rounded-full"
                  style={{ background: "var(--primary)", color: "#fff", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}
                >
                  {topic.category}
                </span>
              )}
            </div>
            <h1
              className="truncate text-base font-bold mt-0.5"
              style={{ fontFamily: "'Fraunces', serif", fontStyle: "italic", color: "var(--foreground)" }}
            >
              {topic?.title ?? "Untitled Debate"}
            </h1>
          </div>
        </div>
        <div className="flex flex-shrink-0 items-center gap-2 sm:gap-3">
          {/* Agent avatars */}
          <div className="hidden items-center sm:flex">
            {agentIds.slice(0, 5).map((id, i) => {
              const agent = lookup(id);
              return (
                <div
                  key={id}
                  className="flex items-center justify-center rounded-full text-lg"
                  style={{
                    width: 32,
                    height: 32,
                    background: `${agent.color}22`,
                    border: `2px solid ${agent.color}50`,
                    marginLeft: i > 0 ? -8 : 0,
                    zIndex: agentIds.length - i,
                  }}
                >
                  {agent.emoji}
                </div>
              );
            })}
          </div>
          <span
            className="hidden text-sm md:inline"
            style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
          >
            {messages.length} messages
          </span>
          <button
            onClick={onExit}
            className="whitespace-nowrap rounded-xl px-3 py-2 text-sm font-medium transition-all hover:opacity-80 sm:px-4"
            style={{ background: "var(--primary)", color: "#fff", border: "none", cursor: "pointer", fontFamily: "'Outfit', sans-serif" }}
          >
            Open App →
          </button>
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto py-4 max-w-3xl mx-auto w-full px-3 sm:px-4">
        {messages.map((msg) => {
          if (msg.agentId === "__user__") {
            return (
              <div key={msg.id} className="flex justify-end mb-3">
                <div
                  className="rounded-xl px-4 py-2.5 max-w-[85%] break-words text-base leading-relaxed sm:max-w-md"
                  style={{ background: "var(--primary)", color: "#fff", fontFamily: "'Outfit', sans-serif" }}
                >
                  {msg.text}
                </div>
              </div>
            );
          }
          if (msg.agentId === "__system__") {
            return (
              <div
                key={msg.id}
                className="rounded-xl px-4 py-3 mb-3"
                style={{ background: "var(--muted)", border: "1px solid var(--border)" }}
              >
                <p className="text-sm leading-relaxed whitespace-pre-line" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 13 }}>
                  {msg.text}
                </p>
              </div>
            );
          }

          const agent = lookup(msg.agentId);
          const timeStr = msg.timestamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

          return (
            <div key={msg.id} className="flex gap-3 mb-4">
              <div
                className="flex-shrink-0 flex items-center justify-center rounded-xl mt-0.5"
                style={{ width: 40, height: 40, background: `${agent.color}18`, border: `1.5px solid ${agent.color}35`, fontSize: 20 }}
              >
                {agent.emoji}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-baseline gap-2 mb-1">
                  <span className="text-base font-semibold" style={{ color: agent.color, fontFamily: "'Outfit', sans-serif" }}>
                    {agent.name}
                  </span>
                  {agent.provider && (
                    <span className="text-sm px-1.5 py-0.5 rounded" style={{ background: `${agent.color}15`, color: agent.color, fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}>
                      {agent.provider}
                    </span>
                  )}
                  <span className="text-sm" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}>
                    {timeStr}
                  </span>
                </div>
                <p className="text-base leading-relaxed" style={{ color: "var(--card-foreground)", fontFamily: "'Outfit', sans-serif" }}>
                  {msg.text}
                </p>
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer */}
      <div
        className="text-center py-3 text-sm border-t"
        style={{ borderColor: "var(--border)", color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}
      >
        Generated by Agent Council · agent-chat-group.app
      </div>
    </div>
  );
}
