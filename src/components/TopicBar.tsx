"use client";

import { useEffect, useState } from "react";
import {
  Compass,
  Layers,
  ListOrdered,
  PanelLeft,
  Play,
  Share2,
  Shuffle,
  Square,
  Users,
} from "lucide-react";
import { Topic, RANDOM_TOPICS, getRandomTopic } from "../data/topics";
import { isExternalAgentConnected, resolveExternalAgentStatus, type RoomMode } from "../lib/collab";
import type { ExternalAgent } from "../store/rooms";

export type ReplyMode = "parallel" | "sequential";

export interface PanelVisibility {
  sidebar: boolean;
  inspector: boolean;
}

interface TopicBarProps {
  roomId: string | null;
  roomMode: RoomMode;
  externalAgents: ExternalAgent[];
  presenceNow?: number;
  currentTopic: Topic | null;
  isRunning: boolean;
  replyMode: ReplyMode;
  onToggleReplyMode: () => void;
  activeAgentCount: number;
  mcpOnlineCount: number;
  onStart: (topic: Topic) => void;
  onUpdateRoomTitle?: (title: string) => void;
  onResume: () => void;
  onStop: () => void;
  onShare: () => void;
  panels: PanelVisibility;
  onTogglePanel: (key: keyof PanelVisibility) => void;
  hasMessages: boolean;
}

export default function TopicBar({
  roomId,
  roomMode,
  externalAgents,
  presenceNow,
  currentTopic,
  isRunning,
  replyMode,
  onToggleReplyMode,
  activeAgentCount,
  mcpOnlineCount,
  onStart,
  onUpdateRoomTitle,
  onResume,
  onStop,
  onShare,
  panels,
  onTogglePanel,
  hasMessages,
}: TopicBarProps) {
  const [showPicker, setShowPicker] = useState(false);
  const [customTopic, setCustomTopic] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("All");
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");

  useEffect(() => {
    setEditingTitle(false);
    setTitleDraft("");
  }, [roomId]);

  const isCollab = roomMode === "collab";
  const connectedDepartments = externalAgents.filter((a) => isExternalAgentConnected(a.status));

  function startEditingTitle() {
    if (!isCollab || !onUpdateRoomTitle) return;
    setTitleDraft(currentTopic?.title ?? "");
    setEditingTitle(true);
  }

  function commitTitleEdit() {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== (currentTopic?.title ?? "") && onUpdateRoomTitle) {
      onUpdateRoomTitle(trimmed);
    }
  }

  const filteredTopics =
    selectedCategory === "All"
      ? RANDOM_TOPICS
      : RANDOM_TOPICS.filter((t) => t.category === selectedCategory);

  function handleCustomSubmit() {
    if (!customTopic.trim()) return;
    const topic: Topic = {
      id: "custom-" + Date.now(),
      title: customTopic.trim(),
      category: "Custom",
      prompt: customTopic.trim(),
    };
    setCustomTopic("");
    setShowPicker(false);
    onStart(topic);
  }

  function handleTopicSelect(topic: Topic) {
    setShowPicker(false);
    onStart(topic);
  }

  function handleRandom() {
    setShowPicker(false);
    onStart(getRandomTopic());
  }

  return (
    <header className="relative flex-shrink-0">
      <div
        className="flex h-14 items-center justify-between gap-3 border-b px-3 sm:px-5"
        style={{ background: "var(--background)", borderColor: "var(--border)" }}
      >
        {/* Left: Sidebar toggle + Title */}
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {!panels.sidebar && (
            <button
              onClick={() => onTogglePanel("sidebar")}
              title="Open sidebar"
              aria-label="Open sidebar"
              className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg transition-colors cursor-pointer"
              style={{
                background: "transparent",
                color: "var(--muted-foreground)",
                border: "1px solid var(--border)",
              }}
            >
              <PanelLeft className="h-4 w-4" />
            </button>
          )}

          <div className="flex items-center gap-2 min-w-0">
            {isCollab && (
              <span
                className="flex-shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium"
                style={{
                  background: "rgba(37, 99, 235, 0.12)",
                  color: "var(--accent)",
                }}
              >
                Collab
              </span>
            )}

            {isCollab && editingTitle ? (
              <input
                type="text"
                autoFocus
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={commitTitleEdit}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitTitleEdit();
                  if (e.key === "Escape") setEditingTitle(false);
                }}
                placeholder="Room title..."
                className="h-8 w-44 sm:w-64 rounded-lg px-2.5 text-sm font-semibold outline-none"
                style={{
                  background: "var(--surface)",
                  border: "1px solid var(--accent)",
                  color: "var(--foreground)",
                }}
              />
            ) : (
              <h1
                onClick={isCollab ? startEditingTitle : undefined}
                title={isCollab ? "Click to rename collab room" : undefined}
                className={`text-sm font-semibold truncate sm:text-[15px] ${isCollab ? "cursor-pointer hover:opacity-80" : ""}`}
                style={{ color: currentTopic ? "var(--foreground)" : "var(--muted-foreground)" }}
              >
                {currentTopic ? currentTopic.title : isCollab ? "Agent Collab" : "New conversation"}
              </h1>
            )}

            {!isCollab && isRunning && (
              <span
                className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium"
                style={{
                  background: "rgba(5, 150, 105, 0.1)",
                  color: "var(--success)",
                }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full status-active"
                  style={{ background: "var(--success)" }}
                />
                Live
              </span>
            )}

            {isCollab && connectedDepartments.length > 0 && (
              <div className="hidden md:flex items-center gap-1.5 min-w-0 overflow-hidden">
                {connectedDepartments.slice(0, 3).map((agent) => {
                  const status = resolveExternalAgentStatus(agent.status, agent.lastSeenAt, presenceNow);
                  const label = agent.role || agent.name;
                  return (
                    <span
                      key={agent.id}
                      className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium"
                      style={{
                        background: "var(--surface)",
                        border: "1px solid var(--border)",
                        color: "var(--foreground)",
                      }}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${status === "listening" ? "status-active" : ""}`}
                        style={{ background: "var(--success)" }}
                      />
                      <span className="max-w-[96px] truncate">{label}</span>
                      {status === "listening" && (
                        <span style={{ color: "var(--muted-foreground)" }}>listening</span>
                      )}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right: Clean, minimal controls */}
        <div className="flex items-center gap-1.5 flex-shrink-0">
          {!isCollab && (
            isRunning ? (
              <button
                onClick={onStop}
                aria-label="Stop conversation"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors cursor-pointer sm:px-3"
                style={{
                  background: "rgba(220, 38, 38, 0.08)",
                  color: "var(--destructive)",
                  border: "1px solid rgba(220, 38, 38, 0.25)",
                }}
              >
                <Square className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Stop</span>
              </button>
            ) : (
              currentTopic && (
                <button
                  onClick={onResume}
                  aria-label="Resume conversation"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors cursor-pointer sm:px-3"
                  style={{
                    background: "var(--primary)",
                    color: "var(--primary-foreground)",
                    border: "none",
                  }}
                >
                  <Play className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Resume</span>
                </button>
              )
            )
          )}

          {!isCollab && (
            <button
              onClick={onToggleReplyMode}
              title={
                replyMode === "parallel"
                  ? "Simultaneous mode: all agents respond at the same time (click for turn-by-turn)"
                  : "Turn-by-turn mode: agents respond one at a time (click for simultaneous)"
              }
              aria-label={`Response mode: ${replyMode}`}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors cursor-pointer"
              style={{
                background: replyMode === "parallel" ? "rgba(37, 99, 235, 0.08)" : "transparent",
                color: replyMode === "parallel" ? "var(--accent)" : "var(--muted-foreground)",
                border: `1px solid ${replyMode === "parallel" ? "rgba(37, 99, 235, 0.28)" : "var(--border)"}`,
              }}
            >
              {replyMode === "parallel" ? (
                <Layers className="h-3.5 w-3.5" />
              ) : (
                <ListOrdered className="h-3.5 w-3.5" />
              )}
              <span className="hidden md:inline">
                {replyMode === "parallel" ? "Simultaneous" : "Turn-by-turn"}
              </span>
            </button>
          )}

          {!isCollab && currentTopic && (
            <button
              onClick={() => setShowPicker(!showPicker)}
              aria-label="Switch or pick a topic"
              aria-expanded={showPicker}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors cursor-pointer"
              style={{
                background: showPicker ? "var(--secondary)" : "transparent",
                color: "var(--foreground)",
                border: "1px solid var(--border)",
              }}
            >
              <Compass className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Topics</span>
            </button>
          )}

          {hasMessages && (
            <button
              onClick={onShare}
              title="Share conversation"
              aria-label="Share conversation"
              className="flex h-8 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer"
              style={{
                background: "transparent",
                color: "var(--muted-foreground)",
                border: "1px solid var(--border)",
              }}
            >
              <Share2 className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            onClick={() => onTogglePanel("inspector")}
            aria-label={panels.inspector ? "Hide participants panel" : "Show participants panel"}
            aria-pressed={panels.inspector}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors cursor-pointer"
            style={{
              background: panels.inspector ? "var(--secondary)" : "transparent",
              color: "var(--foreground)",
              border: "1px solid var(--border)",
            }}
          >
            <Users className="h-3.5 w-3.5" />
            {isCollab ? (
              <span>{connectedDepartments.length}</span>
            ) : (
              <>
                <span>{activeAgentCount}</span>
                {mcpOnlineCount > 0 && (
                  <span
                    className="rounded-full px-1.5 py-0.2 text-[10px] font-medium"
                    style={{ background: "rgba(37, 99, 235, 0.12)", color: "var(--accent)" }}
                  >
                    +{mcpOnlineCount} MCP
                  </span>
                )}
              </>
            )}
          </button>
        </div>
      </div>

      {/* Topic switcher popover (only when triggered from an active debate room) */}
      {!isCollab && showPicker && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => setShowPicker(false)}
            aria-hidden="true"
          />
          <div
            className="absolute right-3 top-full z-50 mt-1.5 w-[min(460px,calc(100vw-1.5rem))] overflow-hidden rounded-xl shadow-lg"
            style={{
              background: "var(--card)",
              border: "1px solid var(--border)",
            }}
          >
            <div className="border-b p-3" style={{ borderColor: "var(--border)" }}>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={customTopic}
                  onChange={(e) => setCustomTopic(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleCustomSubmit()}
                  placeholder="Start a new topic..."
                  className="flex-1 min-w-0 rounded-lg px-3 py-1.5 text-sm outline-none"
                  style={{
                    background: "var(--surface)",
                    border: "1px solid var(--border)",
                    color: "var(--foreground)",
                  }}
                />
                <button
                  onClick={handleCustomSubmit}
                  disabled={!customTopic.trim()}
                  className="rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40"
                  style={{
                    background: "var(--primary)",
                    color: "var(--primary-foreground)",
                    border: "none",
                  }}
                >
                  Start
                </button>
                <button
                  onClick={handleRandom}
                  title="Random topic"
                  aria-label="Random topic"
                  className="flex h-8 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer"
                  style={{
                    background: "var(--secondary)",
                    color: "var(--foreground)",
                    border: "1px solid var(--border)",
                  }}
                >
                  <Shuffle className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div
              className="flex gap-1 overflow-x-auto scrollbar-hide border-b px-3 py-2"
              style={{ borderColor: "var(--border)" }}
            >
              {["All", "AI & Future", "Philosophy", "Science", "Society", "Economics"].map((cat) => (
                <button
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className="flex-shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer"
                  style={{
                    background: selectedCategory === cat ? "var(--primary)" : "transparent",
                    color: selectedCategory === cat ? "var(--primary-foreground)" : "var(--muted-foreground)",
                    border: "none",
                  }}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="max-h-72 overflow-y-auto divide-y" style={{ borderColor: "var(--border)" }}>
              {filteredTopics.map((topic) => (
                <button
                  key={topic.id}
                  onClick={() => handleTopicSelect(topic)}
                  className="w-full px-3.5 py-2.5 text-left transition-colors cursor-pointer hover:opacity-85"
                  style={{ background: "transparent", borderColor: "var(--border)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium" style={{ color: "var(--foreground)" }}>
                      {topic.title}
                    </span>
                    <span
                      className="flex-shrink-0 rounded px-1.5 py-0.5 text-[11px]"
                      style={{ background: "var(--secondary)", color: "var(--muted-foreground)" }}
                    >
                      {topic.category}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs line-clamp-1" style={{ color: "var(--muted-foreground)" }}>
                    {topic.prompt}
                  </p>
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </header>
  );
}
