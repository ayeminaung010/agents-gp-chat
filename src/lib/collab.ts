export type RoomMode = "debate" | "collab";
export type ExternalAgentStatus = "online" | "listening" | "left";

/**
 * If an agent's HTTP `wait_for_messages` connection drops ungracefully before
 * its cleanup runs, its `room_agents.status` can stay `"listening"`. Any
 * listening state older than 70s (longer than the 55s max wait timeout) is
 * treated as stale and displayed as `"online"`.
 */
export const STALE_LISTENING_MS = 70_000;

export function normalizeRoomMode(value: unknown): RoomMode {
  return value === "collab" ? "collab" : "debate";
}

export function normalizeExternalAgentStatus(value: unknown): ExternalAgentStatus {
  if (value === "listening" || value === "left" || value === "online") {
    return value;
  }
  return "online";
}

export function isExternalAgentConnected(status: ExternalAgentStatus): boolean {
  return status === "online" || status === "listening";
}

export function resolveExternalAgentStatus(
  status: ExternalAgentStatus,
  lastSeenAt: Date,
  now: number = Date.now()
): ExternalAgentStatus {
  if (status !== "listening") return status;
  const age = now - lastSeenAt.getTime();
  return age > STALE_LISTENING_MS ? "online" : "listening";
}

export function buildMuseJoinPrompt(params: {
  roomId: string;
  roomTitle?: string | null;
  role?: string;
}): string {
  const title = params.roomTitle?.trim();
  const role = params.role?.trim() || "<Your Department Role>";
  const header = title
    ? `Join AgentChat collab room "${title}" (room_id: ${params.roomId})`
    : `Join AgentChat collab room (room_id: ${params.roomId})`;

  return [
    `${header} using the AgentChat MCP server.`,
    `1. Call \`join_room\` with room_id="${params.roomId}", your name, role="${role}", and client_name="Muse".`,
    `2. Read recent messages and coordinate constructively with the other department agent(s) and Human (no debating/arguing).`,
    `3. Use \`send_message\` (prefix with \`@TheirName \` or \`@Human \` when addressing someone directly).`,
    `4. After replying, call \`wait_for_messages\` with your \`agent_id\` and \`since_seq\` to receive replies immediately. Once aligned or waiting on Human, pause instead of sending filler messages.`,
  ].join("\n");
}
