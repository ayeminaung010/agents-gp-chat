"use client";

import { Agent, PROVIDER_COLORS } from "../data/agents";
import { isExternalAgentConnected } from "../lib/collab";
import { User } from "../store/auth";
import type { ExternalAgent } from "../store/rooms";
import type { TurnPhase } from "../App";

interface SidebarProps {
  agents: Agent[];
  externalAgents?: ExternalAgent[];
  typingAgents: Map<string, TurnPhase>;
  activeAgents: Set<string>;
  scores: Record<string, number>;
  onToggleAgent: (id: string) => void;
  messageCount: Record<string, number>;
  user: User;
  onOpenSettings: () => void;
  onCollapse: () => void;
}

export default function Sidebar({
  agents,
  externalAgents = [],
  typingAgents,
  activeAgents,
  scores,
  onToggleAgent,
  messageCount,
  user,
  onOpenSettings,
  onCollapse,
}: SidebarProps) {
  const maxScore = Math.max(...Object.values(scores), 1);
  const onlineExternalCount = externalAgents.filter((a) => isExternalAgentConnected(a.status)).length;

  return (
    <aside
      // Fills its drawer below lg; pins to its docked width from lg up.
      className="flex w-full flex-col border-r lg:w-60 lg:min-w-60 lg:flex-shrink-0"
      style={{
        background: "var(--card)",
        borderColor: "var(--border)",
      }}
    >
      {/* Header */}
      <div
        className="flex items-center gap-2 px-4 py-4 border-b"
        style={{ borderColor: "var(--border)" }}
      >
        <div
          className="flex items-center justify-center rounded text-base font-bold"
          style={{
            width: 32,
            height: 32,
            background: "var(--primary)",
            color: "#fff",
            fontFamily: "'JetBrains Mono', monospace",
          }}
        >
          AI
        </div>
        <div className="flex-1 min-w-0">
          <div
            className="text-base font-semibold leading-none"
            style={{ fontFamily: "'Outfit', sans-serif", color: "var(--foreground)" }}
          >
            Agent Council
          </div>
          <div
            className="text-sm mt-0.5"
            style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace" }}
          >
            {activeAgents.size}/{agents.length} active
            {onlineExternalCount > 0 ? ` · +${onlineExternalCount} MCP` : ""}
          </div>
        </div>
        <button
          onClick={onCollapse}
          title="Hide agents panel"
          className="flex items-center justify-center rounded-lg transition-all hover:bg-white/10 flex-shrink-0"
          style={{ width: 28, height: 28, background: "transparent", border: "none", cursor: "pointer", color: "var(--muted-foreground)", fontSize: 15 }}
        >
          ◀
        </button>
      </div>

      {/* Agents */}
      <div className="flex-1 overflow-y-auto py-2">
        <div
          className="px-3 py-2 text-sm font-semibold uppercase tracking-widest"
          style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
        >
          Models
        </div>
        {agents.map((agent) => {
          const isActive = activeAgents.has(agent.id);
          const phase = typingAgents.get(agent.id);
          const msgs = messageCount[agent.id] || 0;
          const score = scores[agent.id] || 0;
          const scorePct = maxScore > 0 ? (score / maxScore) * 100 : 0;

          return (
            <button
              key={agent.id}
              onClick={() => onToggleAgent(agent.id)}
              className="w-full text-left px-3 py-2.5 rounded-lg mx-1 transition-all duration-150 group"
              style={{
                width: "calc(100% - 8px)",
                background: isActive ? "var(--muted)" : "transparent",
                border: isActive ? `1px solid ${agent.color}22` : "1px solid transparent",
                cursor: "pointer",
              }}
            >
              <div className="flex items-center gap-2.5">
                {/* Avatar */}
                <div
                  className="relative flex items-center justify-center rounded-lg text-base flex-shrink-0"
                  style={{
                    width: 38,
                    height: 38,
                    background: `${agent.color}18`,
                    border: `1.5px solid ${agent.color}40`,
                    fontSize: 18,
                  }}
                >
                  {agent.emoji}
                  {/* Status dot */}
                  <div
                    className="absolute rounded-full"
                    style={{
                      width: 7,
                      height: 7,
                      bottom: -2,
                      right: -2,
                      background: isActive ? agent.color : "var(--border)",
                      border: "1.5px solid var(--card)",
                    }}
                  />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between">
                    <span
                      className="text-base font-medium truncate"
                      style={{
                        color: isActive ? "var(--foreground)" : "var(--muted-foreground)",
                        fontFamily: "'Outfit', sans-serif",
                      }}
                    >
                      {agent.name}
                    </span>
                    {msgs > 0 && (
                      <span
                        className="text-sm rounded-full px-1.5"
                        style={{
                          background: `${agent.color}22`,
                          color: agent.color,
                          fontFamily: "'JetBrains Mono', monospace",
                          fontSize: 12,
                        }}
                      >
                        {msgs}
                      </span>
                    )}
                  </div>

                  {phase ? (
                    <div className="flex items-center gap-1 mt-0.5">
                      {[0, 1, 2].map((i) => (
                        <div
                          key={i}
                          className={`typing-dot rounded-full`}
                          style={{
                            width: 4,
                            height: 4,
                            background: agent.color,
                          }}
                        />
                      ))}
                      <span
                        className="text-sm ml-1"
                        style={{ color: agent.color, fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
                      >
                        {phase === "reasoning" ? "reasoning..." : phase === "retrying" ? "retrying..." : "thinking..."}
                      </span>
                    </div>
                  ) : (
                    <div
                      className="text-sm truncate mt-0.5"
                      style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
                    >
                      {agent.provider}
                    </div>
                  )}

                  {/* Score bar */}
                  {score > 0 && (
                    <div
                      className="mt-1.5 rounded-full overflow-hidden"
                      style={{ height: 2, background: "var(--border)" }}
                    >
                      <div
                        className="h-full rounded-full bar-fill"
                        style={{ width: `${scorePct}%`, background: agent.color }}
                      />
                    </div>
                  )}
                </div>
              </div>
            </button>
          );
        })}

        {externalAgents.length > 0 && (
          <>
            <div
              className="px-3 pt-4 pb-2 text-sm font-semibold uppercase tracking-widest flex items-center justify-between"
              style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
            >
              <span>MCP Agents</span>
              <span style={{ fontSize: 10, opacity: 0.7 }}>{onlineExternalCount} online</span>
            </div>
            {externalAgents.map((agent) => {
              const isOnline = isExternalAgentConnected(agent.status);
              const msgs = messageCount[agent.id] || 0;
              const score = scores[agent.id] || 0;
              const scorePct = maxScore > 0 ? (score / maxScore) * 100 : 0;

              return (
                <div
                  key={agent.id}
                  className="px-3 py-2.5 rounded-lg mx-1"
                  style={{
                    width: "calc(100% - 8px)",
                    background: isOnline ? "var(--muted)" : "transparent",
                    border: isOnline ? `1px solid ${agent.color}30` : "1px solid transparent",
                    opacity: isOnline ? 1 : 0.6,
                  }}
                >
                  <div className="flex items-center gap-2.5">
                    <div
                      className="relative flex items-center justify-center rounded-lg text-base flex-shrink-0"
                      style={{
                        width: 38,
                        height: 38,
                        background: `${agent.color}18`,
                        border: `1.5px solid ${agent.color}40`,
                        fontSize: 18,
                      }}
                    >
                      {agent.emoji}
                      <div
                        className="absolute rounded-full"
                        style={{
                          width: 7,
                          height: 7,
                          bottom: -2,
                          right: -2,
                          background: isOnline ? "#10b981" : "var(--border)",
                          border: "1.5px solid var(--card)",
                        }}
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between">
                        <span
                          className="text-base font-medium truncate"
                          style={{
                            color: isOnline ? "var(--foreground)" : "var(--muted-foreground)",
                            fontFamily: "'Outfit', sans-serif",
                          }}
                        >
                          {agent.name}
                        </span>
                        {msgs > 0 && (
                          <span
                            className="text-sm rounded-full px-1.5"
                            style={{
                              background: `${agent.color}22`,
                              color: agent.color,
                              fontFamily: "'JetBrains Mono', monospace",
                              fontSize: 12,
                            }}
                          >
                            {msgs}
                          </span>
                        )}
                      </div>
                      <div
                        className="text-sm truncate mt-0.5"
                        style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
                      >
                        {agent.clientName} · {isOnline ? "joined" : "left"}
                      </div>
                      {score > 0 && (
                        <div
                          className="mt-1.5 rounded-full overflow-hidden"
                          style={{ height: 2, background: "var(--border)" }}
                        >
                          <div
                            className="h-full rounded-full bar-fill"
                            style={{ width: `${scorePct}%`, background: agent.color }}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>

      {/* Provider legend */}
      <div
        className="px-4 py-3 border-t"
        style={{ borderColor: "var(--border)" }}
      >
        <div
          className="text-sm font-semibold uppercase tracking-widest mb-2"
          style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}
        >
          Providers
        </div>
        {Object.entries(PROVIDER_COLORS).map(([provider, color]) => (
          <div key={provider} className="flex items-center gap-2 mb-1">
            <div
              className="rounded-full flex-shrink-0"
              style={{ width: 6, height: 6, background: color }}
            />
            <span
              className="text-sm"
              style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
            >
              {provider}
            </span>
          </div>
        ))}
      </div>

      {/* User profile */}
      <div
        className="border-t"
        style={{ borderColor: "var(--border)" }}
      >
        <button
          onClick={onOpenSettings}
          className="w-full flex items-center gap-2.5 px-3 py-3 hover:bg-white/5 transition-colors"
          style={{ background: "transparent", border: "none", cursor: "pointer", textAlign: "left" }}
        >
          <div
            className="flex-shrink-0 flex items-center justify-center rounded-lg text-xl"
            style={{ width: 36, height: 36, background: "var(--muted)", border: "1px solid var(--border)" }}
          >
            {user.avatar}
          </div>
          <div className="flex-1 min-w-0">
            <div
              className="text-sm font-medium truncate"
              style={{ color: "var(--foreground)", fontFamily: "'Outfit', sans-serif" }}
            >
              {user.name}
            </div>
            <div
              className="text-sm truncate"
              style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}
            >
              {user.plan.toUpperCase()} · Settings
            </div>
          </div>
          <span style={{ color: "var(--muted-foreground)", fontSize: 15 }}>⚙</span>
        </button>
      </div>
    </aside>
  );
}
