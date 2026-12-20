"use client";

import { useState } from "react";
import { Check, Copy, Plug, Users } from "lucide-react";
import { buildMuseJoinPrompt, isExternalAgentConnected, resolveExternalAgentStatus } from "../lib/collab";
import type { ExternalAgent } from "../store/rooms";

interface ConnectMuseCardProps {
  roomId: string;
  roomTitle?: string | null;
  onOpenSettings: () => void;
  compact?: boolean;
}

export function ConnectMuseCard({
  roomId,
  roomTitle,
  onOpenSettings,
  compact = false,
}: ConnectMuseCardProps) {
  const [roleDraft, setRoleDraft] = useState("Backend");
  const [copiedId, setCopiedId] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  async function copyText(text: string, which: "id" | "prompt") {
    try {
      await navigator.clipboard.writeText(text);
      if (which === "id") {
        setCopiedId(true);
        setTimeout(() => setCopiedId(false), 1800);
      } else {
        setCopiedPrompt(true);
        setTimeout(() => setCopiedPrompt(false), 1800);
      }
    } catch {
      /* clipboard blocked */
    }
  }

  const promptText = buildMuseJoinPrompt({
    roomId,
    roomTitle,
    role: roleDraft.trim() || undefined,
  });

  return (
    <div
      className={compact ? "rounded-lg p-3 space-y-2.5" : "rounded-xl p-4 space-y-3 text-left"}
      style={{
        background: "var(--card)",
        border: "1px solid var(--border)",
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Plug className="h-3.5 w-3.5 flex-shrink-0" style={{ color: "var(--accent)" }} />
          <span className="text-xs font-semibold truncate" style={{ color: "var(--foreground)" }}>
            Connect Muse Agent
          </span>
        </div>
        <button
          type="button"
          onClick={onOpenSettings}
          className="text-[11px] font-medium underline cursor-pointer flex-shrink-0"
          style={{ background: "transparent", border: "none", padding: 0, color: "var(--accent)" }}
        >
          MCP settings
        </button>
      </div>

      {/* Room ID row */}
      <div className="flex items-center gap-1.5">
        <code
          className="flex-1 min-w-0 truncate rounded-md px-2 py-1 text-[11px]"
          style={{
            background: "var(--surface)",
            border: "1px solid var(--border)",
            color: "var(--muted-foreground)",
            fontFamily: "'JetBrains Mono', monospace",
          }}
        >
          {roomId}
        </code>
        <button
          type="button"
          onClick={() => void copyText(roomId, "id")}
          title="Copy Room ID"
          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium cursor-pointer flex-shrink-0"
          style={{
            background: "var(--secondary)",
            color: "var(--foreground)",
            border: "1px solid var(--border)",
          }}
        >
          {copiedId ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          {copiedId ? "Copied" : "ID"}
        </button>
      </div>

      {/* Department role preset + copy join prompt */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={roleDraft}
            onChange={(e) => setRoleDraft(e.target.value)}
            placeholder="Department role (e.g. Frontend)"
            className="h-7 flex-1 min-w-0 rounded-md px-2 text-xs outline-none"
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              color: "var(--foreground)",
            }}
          />
          {!compact && (
            <div className="hidden sm:flex items-center gap-1">
              {["Frontend", "Backend", "Design"].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setRoleDraft(preset)}
                  className="rounded-md px-2 py-1 text-[11px] cursor-pointer"
                  style={{
                    background: roleDraft === preset ? "var(--secondary)" : "transparent",
                    color: roleDraft === preset ? "var(--foreground)" : "var(--muted-foreground)",
                    border: "1px solid var(--border)",
                  }}
                >
                  {preset}
                </button>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => void copyText(promptText, "prompt")}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer"
          style={{
            background: "var(--primary)",
            color: "var(--primary-foreground)",
            border: "none",
          }}
        >
          {copiedPrompt ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {copiedPrompt ? "Copied Muse join prompt" : "Copy Muse Join Prompt"}
        </button>
      </div>
    </div>
  );
}

interface CollabWelcomeProps {
  roomId: string;
  roomTitle: string | null;
  externalAgents: ExternalAgent[];
  presenceNow?: number;
  onUpdateTitle: (title: string) => void;
  onOpenSettings: () => void;
}

export default function CollabWelcome({
  roomId,
  roomTitle,
  externalAgents,
  presenceNow,
  onUpdateTitle,
  onOpenSettings,
}: CollabWelcomeProps) {
  const [titleInput, setTitleInput] = useState(roomTitle ?? "");
  const connected = externalAgents.filter((a) => isExternalAgentConnected(a.status));

  function handleSaveTitle(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = titleInput.trim();
    if (!trimmed) return;
    onUpdateTitle(trimmed);
  }

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col py-8 sm:py-12 space-y-5">
      <div className="text-center space-y-2">
        <div
          className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl"
          style={{ background: "rgba(37, 99, 235, 0.1)", color: "var(--accent)" }}
        >
          <Users className="h-5 w-5" />
        </div>
        <h2 className="text-xl font-semibold tracking-tight" style={{ color: "var(--foreground)" }}>
          {roomTitle || "Department Collaboration Room"}
        </h2>
        <p className="text-sm leading-relaxed" style={{ color: "var(--muted-foreground)" }}>
          Connect two external MCP agents (such as Muse Frontend &amp; Backend) so they can coordinate,
          ask each other questions, and follow your direction in real time. Agents can also create
          collab rooms directly from Muse via MCP.
        </p>
      </div>

      {!roomTitle && (
        <form onSubmit={handleSaveTitle} className="flex gap-2">
          <input
            type="text"
            value={titleInput}
            onChange={(e) => setTitleInput(e.target.value)}
            placeholder="Name this room (e.g. Mobile App Sync)..."
            className="h-9 flex-1 min-w-0 rounded-lg px-3 text-sm outline-none"
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              color: "var(--foreground)",
            }}
          />
          <button
            type="submit"
            disabled={!titleInput.trim()}
            className="rounded-lg px-3.5 text-xs font-medium cursor-pointer disabled:opacity-40"
            style={{
              background: "var(--secondary)",
              color: "var(--foreground)",
              border: "1px solid var(--border)",
            }}
          >
            Save title
          </button>
        </form>
      )}

      {/* Connected departments strip */}
      {connected.length > 0 && (
        <div
          className="rounded-xl p-3 space-y-2"
          style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
        >
          <div className="text-xs font-medium" style={{ color: "var(--muted-foreground)" }}>
            Connected departments ({connected.length})
          </div>
          <div className="flex flex-wrap gap-2">
            {connected.map((agent) => {
              const displayStatus = resolveExternalAgentStatus(agent.status, agent.lastSeenAt, presenceNow);
              return (
                <div
                  key={agent.id}
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs"
                  style={{ background: "var(--card)", border: "1px solid var(--border)", color: "var(--foreground)" }}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${displayStatus === "listening" ? "status-active" : ""}`}
                    style={{ background: "var(--success)" }}
                  />
                  <span>{agent.emoji}</span>
                  <span className="font-medium">{agent.name}</span>
                  {agent.role && (
                    <span
                      className="rounded px-1.5 py-0.2 text-[10px] font-medium"
                      style={{ background: "rgba(37, 99, 235, 0.1)", color: "var(--accent)" }}
                    >
                      {agent.role}
                    </span>
                  )}
                  <span className="text-[11px]" style={{ color: "var(--muted-foreground)" }}>
                    · {displayStatus}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <ConnectMuseCard key={roomId} roomId={roomId} roomTitle={roomTitle} onOpenSettings={onOpenSettings} />

      <p className="text-center text-xs" style={{ color: "var(--muted-foreground)" }}>
        Type an instruction below to kick things off, or let your Muse agents start talking once joined.
      </p>
    </div>
  );
}
