"use client";

import { useState } from "react";
import {
  Download,
  Pin,
  Plug,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import { Agent } from "../data/agents";
import { isExternalAgentConnected, resolveExternalAgentStatus, type RoomMode } from "../lib/collab";
import type { ExternalAgent } from "../store/rooms";
import type { TurnPhase } from "../App";
import { ConnectMuseCard } from "./CollabWelcome";
import { Message } from "./MessageBubble";

interface InspectorPanelProps {
  roomMode: RoomMode;
  roomId: string | null;
  roomTitle?: string | null;
  presenceNow?: number;
  agents: Agent[];
  externalAgents: ExternalAgent[];
  typingAgents: Map<string, TurnPhase>;
  activeAgents: Set<string>;
  scores: Record<string, number>;
  messageCount: Record<string, number>;
  agentModels: Record<string, { model: string; provider: string; ready: boolean }>;
  messages: Message[];
  pinnedMessages: Message[];
  onToggleAgent: (id: string) => void;
  onRemoveExternalAgent: (agentId: string) => void;
  onOpenSettings: () => void;
  onExport: () => void;
  onClearChat: () => void;
  onClose: () => void;
}

export default function InspectorPanel({
  roomMode,
  roomId,
  roomTitle,
  presenceNow,
  agents,
  externalAgents,
  typingAgents,
  activeAgents,
  scores,
  messageCount,
  agentModels,
  messages,
  pinnedMessages,
  onToggleAgent,
  onRemoveExternalAgent,
  onOpenSettings,
  onExport,
  onClearChat,
  onClose,
}: InspectorPanelProps) {
  const [tab, setTab] = useState<"participants" | "details">("participants");

  const isCollab = roomMode === "collab";
  const totalMessages = messages.length;
  const wordCount = messages.reduce((sum, m) => sum + m.text.trim().split(/\s+/).filter(Boolean).length, 0);
  const avgWords = totalMessages > 0 ? Math.round(wordCount / totalMessages) : 0;
  const allAgents: Agent[] = isCollab ? externalAgents : [...agents, ...externalAgents];
  const connectedExternalCount = externalAgents.filter((a) => isExternalAgentConnected(a.status)).length;

  return (
    <aside
      className="flex h-full w-full flex-col border-l overflow-hidden lg:w-[296px] lg:min-w-[296px] lg:flex-shrink-0"
      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
    >
      {/* Header with tabs */}
      <div
        className="flex h-14 items-center justify-between border-b px-3 flex-shrink-0"
        style={{ borderColor: "var(--border)" }}
      >
        <div
          className="inline-flex rounded-lg p-0.5"
          style={{ background: "var(--secondary)" }}
        >
          {(
            [
              ["participants", isCollab ? "Departments" : "Participants"],
              ["details", "Details"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className="rounded-md px-3 py-1 text-xs font-medium transition-colors cursor-pointer"
              style={{
                background: tab === id ? "var(--card)" : "transparent",
                color: tab === id ? "var(--foreground)" : "var(--muted-foreground)",
                border: "none",
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          onClick={onClose}
          title="Close panel"
          aria-label="Close panel"
          className="flex h-8 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer"
          style={{ background: "transparent", color: "var(--muted-foreground)", border: "none" }}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {tab === "participants" ? (
        <div className="flex-1 overflow-y-auto p-3 space-y-5">
          {/* Built-in agents (debate rooms only) */}
          {!isCollab && (
            <section>
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="text-xs font-medium" style={{ color: "var(--muted-foreground)" }}>
                  AI Models ({activeAgents.size}/{agents.length})
                </span>
                <button
                  onClick={onOpenSettings}
                  className="inline-flex items-center gap-1 text-xs font-medium cursor-pointer"
                  style={{ background: "transparent", border: "none", color: "var(--accent)" }}
                >
                  <Settings className="h-3 w-3" />
                  Configure
                </button>
              </div>

              <div className="space-y-1.5">
                {agents.map((agent) => {
                  const isActive = activeAgents.has(agent.id);
                  const phase = typingAgents.get(agent.id);
                  const msgs = messageCount[agent.id] || 0;
                  const score = scores[agent.id] || 0;
                  const info = agentModels[agent.id];

                  return (
                    <div
                      key={agent.id}
                      className="w-full rounded-lg p-2.5 text-left transition-colors"
                      style={{
                        background: isActive ? "var(--card)" : "transparent",
                        border: `1px solid ${isActive ? "var(--border)" : "transparent"}`,
                        opacity: isActive ? 1 : 0.6,
                      }}
                    >
                      <div className="flex items-center gap-2.5">
                        <div
                          className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full text-xs font-semibold"
                          style={{
                            background: `${agent.color}18`,
                            color: agent.color,
                          }}
                        >
                          {agent.name.slice(0, 2).toUpperCase()}
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="text-sm font-medium truncate"
                              style={{ color: "var(--foreground)" }}
                            >
                              {agent.name}
                            </span>
                            <div className="flex items-center gap-1.5 flex-shrink-0">
                              {isActive && info && !info.ready && (
                                <span
                                  className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                                  style={{
                                    background: "rgba(217, 119, 6, 0.12)",
                                    color: "#d97706",
                                  }}
                                >
                                  No key
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => onToggleAgent(agent.id)}
                                title={isActive ? `Remove ${agent.name} from chat` : `Add ${agent.name} to chat`}
                                className="rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer"
                                style={{
                                  background: isActive ? "transparent" : "var(--secondary)",
                                  color: isActive ? "var(--muted-foreground)" : "var(--foreground)",
                                  border: "1px solid var(--border)",
                                }}
                              >
                                {isActive ? "Remove" : "+ Add"}
                              </button>
                            </div>
                          </div>

                          {phase ? (
                            <div className="mt-0.5 flex items-center gap-1.5">
                              <span className="inline-flex gap-0.5">
                                {[0, 1, 2].map((i) => (
                                  <span
                                    key={i}
                                    className="typing-dot h-1 w-1 rounded-full"
                                    style={{ background: agent.color }}
                                  />
                                ))}
                              </span>
                              <span className="text-xs" style={{ color: agent.color }}>
                                {phase === "reasoning"
                                  ? "Reasoning..."
                                  : phase === "retrying"
                                    ? "Retrying..."
                                    : "Thinking..."}
                              </span>
                            </div>
                          ) : (
                            <div
                              className="mt-0.5 flex items-center justify-between gap-2 text-xs"
                              style={{ color: "var(--muted-foreground)" }}
                            >
                              <span className="truncate">{isActive ? agent.provider : "Removed from chat"}</span>
                              {(msgs > 0 || score !== 0) && (
                                <span
                                  className="flex-shrink-0 tabular-nums"
                                  style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}
                                >
                                  {msgs}m · {score}pt
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* External MCP agents / Departments */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between px-1">
              <span className="text-xs font-medium" style={{ color: "var(--muted-foreground)" }}>
                {isCollab ? `Departments (${connectedExternalCount})` : `MCP Agents (${connectedExternalCount})`}
              </span>
              <button
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1 text-xs font-medium cursor-pointer"
                style={{ background: "transparent", border: "none", color: "var(--accent)" }}
              >
                <Plug className="h-3 w-3" />
                Connect
              </button>
            </div>

            {externalAgents.length === 0 ? (
              !isCollab && (
                <div
                  className="rounded-lg p-3 text-xs leading-relaxed"
                  style={{
                    background: "var(--card)",
                    border: "1px dashed var(--border)",
                    color: "var(--muted-foreground)",
                  }}
                >
                  No external MCP agents in this room yet. Generate a token in{" "}
                  <button
                    onClick={onOpenSettings}
                    className="font-medium underline cursor-pointer"
                    style={{ background: "transparent", border: "none", padding: 0, color: "var(--foreground)" }}
                  >
                    Settings › MCP Server
                  </button>{" "}
                  to let Muse, Claude Code, Cursor, or Antigravity join.
                </div>
              )
            ) : (
              <div className="space-y-1.5">
                {externalAgents.map((agent) => {
                  const displayStatus = resolveExternalAgentStatus(agent.status, agent.lastSeenAt, presenceNow);
                  const isConnected = isExternalAgentConnected(displayStatus);
                  const msgs = messageCount[agent.id] || 0;
                  const score = scores[agent.id] || 0;

                  return (
                    <div
                      key={agent.id}
                      className="rounded-lg p-2.5"
                      style={{
                        background: "var(--card)",
                        border: "1px solid var(--border)",
                        opacity: isConnected ? 1 : 0.6,
                      }}
                    >
                      <div className="flex items-center gap-2.5">
                        <div
                          className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full text-sm"
                          style={{ background: `${agent.color}18`, color: agent.color }}
                        >
                          {agent.emoji}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className="text-sm font-medium truncate"
                                style={{ color: "var(--foreground)" }}
                              >
                                {agent.name}
                              </span>
                              {agent.role && (
                                <span
                                  className="rounded px-1.5 py-0.2 text-[10px] font-medium flex-shrink-0"
                                  style={{ background: `${agent.color}18`, color: agent.color }}
                                >
                                  {agent.role}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 flex-shrink-0">
                              <span
                                className={`h-2 w-2 rounded-full ${displayStatus === "listening" ? "status-active" : ""}`}
                                style={{ background: isConnected ? "var(--success)" : "var(--border)" }}
                              />
                              <button
                                type="button"
                                onClick={() => onRemoveExternalAgent(agent.id)}
                                title={`Remove ${agent.name} from room`}
                                aria-label={`Remove ${agent.name} from room`}
                                className="flex h-5 w-5 items-center justify-center rounded transition-colors cursor-pointer"
                                style={{ background: "transparent", border: "none", color: "var(--muted-foreground)" }}
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                          <div
                            className="mt-0.5 flex items-center justify-between gap-2 text-xs"
                            style={{ color: "var(--muted-foreground)" }}
                          >
                            <span className="truncate">
                              {agent.clientName} · {displayStatus}
                            </span>
                            {msgs > 0 && (
                              <span
                                className="flex-shrink-0 tabular-nums"
                                style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}
                              >
                                {isCollab ? `${msgs}m` : `${msgs}m · ${score}pt`}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {isCollab && roomId && (
              <ConnectMuseCard
                key={roomId}
                roomId={roomId}
                roomTitle={roomTitle}
                onOpenSettings={onOpenSettings}
                compact
              />
            )}
          </section>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-3 space-y-5">
          {/* Stats */}
          <section>
            <div className="mb-2 px-1 text-xs font-medium" style={{ color: "var(--muted-foreground)" }}>
              Overview
            </div>
            <div className="grid grid-cols-2 gap-2">
              {[
                { label: "Messages", value: totalMessages },
                { label: "Avg words", value: avgWords },
                { label: "Participants", value: allAgents.length },
                { label: "Pinned", value: pinnedMessages.length },
              ].map(({ label, value }) => (
                <div
                  key={label}
                  className="rounded-lg p-3"
                  style={{ background: "var(--card)", border: "1px solid var(--border)" }}
                >
                  <div
                    className="text-lg font-semibold tabular-nums"
                    style={{ color: "var(--foreground)" }}
                  >
                    {value}
                  </div>
                  <div className="text-xs mt-0.5" style={{ color: "var(--muted-foreground)" }}>
                    {label}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Pinned messages */}
          <section>
            <div className="mb-2 flex items-center gap-1.5 px-1 text-xs font-medium" style={{ color: "var(--muted-foreground)" }}>
              <Pin className="h-3.5 w-3.5" />
              Pinned messages
            </div>
            {pinnedMessages.length === 0 ? (
              <p
                className="rounded-lg p-3 text-xs"
                style={{
                  background: "var(--card)",
                  border: "1px solid var(--border)",
                  color: "var(--muted-foreground)",
                }}
              >
                Hover any message and click the pin icon to save key points here.
              </p>
            ) : (
              <div className="space-y-2">
                {pinnedMessages.map((msg) => {
                  const speaker = allAgents.find((a) => a.id === msg.agentId);
                  return (
                    <div
                      key={msg.id}
                      className="rounded-lg p-2.5 text-xs"
                      style={{ background: "var(--card)", border: "1px solid var(--border)" }}
                    >
                      <div className="font-medium mb-1" style={{ color: speaker?.color ?? "var(--foreground)" }}>
                        {speaker?.name ?? "Human"}
                      </div>
                      <p className="line-clamp-3 leading-relaxed" style={{ color: "var(--secondary-foreground)" }}>
                        {msg.text}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Room actions */}
          <section className="space-y-2 pt-2 border-t" style={{ borderColor: "var(--border)" }}>
            <button
              onClick={onExport}
              disabled={totalMessages === 0}
              className="flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40"
              style={{
                background: "var(--card)",
                color: "var(--foreground)",
                border: "1px solid var(--border)",
              }}
            >
              <Download className="h-3.5 w-3.5" />
              Export transcript
            </button>
            <button
              onClick={onClearChat}
              disabled={totalMessages === 0}
              className="flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40"
              style={{
                background: "transparent",
                color: "var(--destructive)",
                border: "1px solid var(--border)",
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear messages
            </button>
          </section>
        </div>
      )}
    </aside>
  );
}
