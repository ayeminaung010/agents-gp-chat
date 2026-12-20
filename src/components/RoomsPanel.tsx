"use client";

import { useState } from "react";
import {
  MessageSquare,
  Moon,
  PanelLeftClose,
  Play,
  Plus,
  Settings,
  Square,
  Sun,
  Trash2,
  Users,
} from "lucide-react";
import { Room } from "../App";
import { isExternalAgentConnected } from "../lib/collab";
import { User } from "../store/auth";

interface RoomsPanelProps {
  rooms: Room[];
  activeRoomId: string | null;
  user: User;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onSelectRoom: (id: string) => void;
  onCreateRoom: () => void;
  onCreateCollabRoom: () => void;
  onDeleteRoom: (id: string) => void;
  onStopRoom: (id: string) => void;
  onResumeRoom: (room: Room) => void;
  onCollapse: () => void;
}

export default function RoomsPanel({
  rooms,
  activeRoomId,
  user,
  theme,
  onToggleTheme,
  onOpenSettings,
  onSelectRoom,
  onCreateRoom,
  onCreateCollabRoom,
  onDeleteRoom,
  onStopRoom,
  onResumeRoom,
  onCollapse,
}: RoomsPanelProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  return (
    <aside
      className="flex h-full w-full flex-col border-r overflow-hidden lg:w-[260px] lg:min-w-[260px] lg:flex-shrink-0"
      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
    >
      {/* Brand header */}
      <div className="flex items-center justify-between px-3.5 h-14 flex-shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="flex h-7 w-7 items-center justify-center rounded-lg flex-shrink-0"
            style={{ background: "var(--primary)", color: "var(--primary-foreground)" }}
          >
            <MessageSquare className="h-4 w-4" strokeWidth={2} />
          </div>
          <span
            className="text-sm font-semibold tracking-tight truncate"
            style={{ color: "var(--foreground)" }}
          >
            AgentChat
          </span>
        </div>
        <button
          onClick={onCollapse}
          title="Collapse sidebar"
          aria-label="Collapse sidebar"
          className="flex h-8 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer"
          style={{ color: "var(--muted-foreground)", background: "transparent", border: "none" }}
        >
          <PanelLeftClose className="h-4 w-4" />
        </button>
      </div>

      {/* Primary actions */}
      <div className="grid grid-cols-2 gap-1.5 px-3 pb-3">
        <button
          onClick={onCreateRoom}
          className="flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer"
          style={{
            background: "var(--card)",
            color: "var(--foreground)",
            border: "1px solid var(--border)",
          }}
        >
          <Plus className="h-3.5 w-3.5" />
          New Debate
        </button>
        <button
          onClick={onCreateCollabRoom}
          className="flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer"
          style={{
            background: "rgba(37, 99, 235, 0.08)",
            color: "var(--accent)",
            border: "1px solid rgba(37, 99, 235, 0.28)",
          }}
        >
          <Users className="h-3.5 w-3.5" />
          New Collab
        </button>
      </div>

      {/* Room list */}
      <div className="flex-1 overflow-y-auto px-2 pb-3">
        <div
          className="px-2 pb-1.5 pt-1 text-xs font-medium"
          style={{ color: "var(--muted-foreground)" }}
        >
          Conversations
        </div>

        {rooms.length === 0 ? (
          <div className="px-3 py-8 text-center">
            <p className="text-xs leading-relaxed" style={{ color: "var(--muted-foreground)" }}>
              No conversations yet. Start a new chat or pick a topic to begin.
            </p>
          </div>
        ) : (
          <div className="space-y-0.5">
            {rooms.map((room) => {
              const isActive = room.id === activeRoomId;
              const isHovered = hoveredId === room.id;
              const isConfirming = confirmDelete === room.id;
              const msgCount = room.messages.filter((m) => m.agentId !== "__system__").length;
              const isCollab = room.mode === "collab";
              const mcpOnline = room.externalAgents.filter((a) => isExternalAgentConnected(a.status)).length;

              return (
                <div
                  key={room.id}
                  className="group relative rounded-lg transition-colors"
                  style={{
                    background: isActive ? "var(--secondary)" : "transparent",
                  }}
                  onMouseEnter={() => setHoveredId(room.id)}
                  onMouseLeave={() => {
                    setHoveredId(null);
                    setConfirmDelete(null);
                  }}
                >
                  <button
                    onClick={() => onSelectRoom(room.id)}
                    className="w-full text-left px-2.5 py-2 cursor-pointer"
                    style={{ background: "transparent", border: "none" }}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {!isCollab && room.isRunning && (
                        <span
                          className="h-2 w-2 rounded-full flex-shrink-0 status-active"
                          style={{ background: "var(--success)" }}
                          aria-label="Running"
                        />
                      )}
                      {isCollab && (
                        <span
                          className="rounded px-1.5 py-0.2 text-[10px] font-medium flex-shrink-0"
                          style={{
                            background: "rgba(37, 99, 235, 0.12)",
                            color: "var(--accent)",
                          }}
                        >
                          Collab
                        </span>
                      )}
                      <span
                        className="text-sm truncate flex-1"
                        style={{
                          color: isActive ? "var(--foreground)" : "var(--secondary-foreground)",
                          fontWeight: isActive ? 500 : 400,
                        }}
                      >
                        {room.topic ? room.topic.title : isCollab ? "Agent Collab" : "Untitled chat"}
                      </span>
                      {room.unread > 0 && !isActive && (
                        <span
                          className="flex-shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-medium"
                          style={{ background: "var(--accent)", color: "var(--accent-foreground)" }}
                        >
                          {room.unread}
                        </span>
                      )}
                    </div>

                    <div
                      className="mt-0.5 flex items-center gap-2 text-xs"
                      style={{ color: "var(--muted-foreground)" }}
                    >
                      <span>{msgCount} {msgCount === 1 ? "msg" : "msgs"}</span>
                      <span>·</span>
                      <span>{formatTimeAgo(room.createdAt)}</span>
                      {mcpOnline > 0 && (
                        <>
                          <span>·</span>
                          <span style={{ color: "var(--accent)" }}>
                            {mcpOnline} {isCollab ? "dept" : "MCP"}
                          </span>
                        </>
                      )}
                    </div>
                  </button>

                  {(isHovered || isActive) && (
                    <div
                      className="flex items-center justify-end gap-1 px-2 pb-1.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {!isCollab && (
                        room.isRunning ? (
                          <button
                            onClick={() => onStopRoom(room.id)}
                            aria-label="Stop conversation"
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer"
                            style={{
                              background: "transparent",
                              color: "var(--destructive)",
                              border: "1px solid var(--border)",
                            }}
                          >
                            <Square className="h-3 w-3" />
                            Stop
                          </button>
                        ) : room.topic ? (
                          <button
                            onClick={() => onResumeRoom(room)}
                            aria-label="Start conversation"
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer"
                            style={{
                              background: "transparent",
                              color: "var(--foreground)",
                              border: "1px solid var(--border)",
                            }}
                          >
                            <Play className="h-3 w-3" />
                            Run
                          </button>
                        ) : null
                      )}

                      {isConfirming ? (
                        <button
                          onClick={() => onDeleteRoom(room.id)}
                          className="rounded-md px-2 py-1 text-xs font-medium cursor-pointer"
                          style={{
                            background: "var(--destructive)",
                            color: "#fff",
                            border: "none",
                          }}
                        >
                          Delete
                        </button>
                      ) : (
                        <button
                          onClick={() => setConfirmDelete(room.id)}
                          title="Delete conversation"
                          aria-label="Delete conversation"
                          className="flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer"
                          style={{
                            background: "transparent",
                            color: "var(--muted-foreground)",
                            border: "none",
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer: Profile, Settings, Theme toggle */}
      <div
        className="flex items-center gap-1.5 border-t px-2.5 py-2.5 flex-shrink-0"
        style={{ borderColor: "var(--border)" }}
      >
        <button
          onClick={onOpenSettings}
          className="flex flex-1 min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer"
          style={{ background: "transparent", border: "none" }}
        >
          <div
            className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full text-sm font-medium"
            style={{ background: "var(--secondary)", color: "var(--foreground)" }}
          >
            {user.avatar}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium truncate" style={{ color: "var(--foreground)" }}>
              {user.name}
            </div>
            <div className="text-xs truncate" style={{ color: "var(--muted-foreground)" }}>
              Settings & MCP
            </div>
          </div>
          <Settings className="h-4 w-4 flex-shrink-0" style={{ color: "var(--muted-foreground)" }} />
        </button>

        <button
          onClick={onToggleTheme}
          title={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
          aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
          className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg transition-colors cursor-pointer"
          style={{
            background: "transparent",
            color: "var(--muted-foreground)",
            border: "1px solid var(--border)",
          }}
        >
          {theme === "light" ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
        </button>
      </div>
    </aside>
  );
}

function formatTimeAgo(date: Date): string {
  const diff = Date.now() - date.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}
