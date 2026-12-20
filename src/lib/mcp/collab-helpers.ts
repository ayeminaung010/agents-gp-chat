import { resolveExternalAgentStatus, type ExternalAgentStatus, type RoomMode } from "../collab.ts";

export const DEFAULT_WAIT_TIMEOUT_SECONDS = 45;
export const MAX_WAIT_TIMEOUT_SECONDS = 55;
export const WAIT_FALLBACK_POLL_MS = 750;

export function validateCreateRoomInput(input: {
  mode?: RoomMode;
  prompt?: string;
}): { mode: RoomMode; prompt: string } | { error: string } {
  const mode: RoomMode = input.mode === "collab" ? "collab" : "debate";
  const prompt = (input.prompt ?? "").trim();

  if (mode === "debate" && !prompt) {
    return { error: "Debate rooms require a non-empty `prompt`." };
  }

  return { mode, prompt };
}

export function resolveWaitParams(input: {
  agent_id?: string;
  ignore_agent_id?: string;
  timeout_seconds?: number;
}): { agentId?: string; ignoreAgentId?: string; timeoutSeconds: number } {
  const agentId = input.agent_id?.trim() || undefined;
  const ignoreAgentId = input.ignore_agent_id?.trim() || agentId;
  const rawTimeout = input.timeout_seconds ?? DEFAULT_WAIT_TIMEOUT_SECONDS;
  const timeoutSeconds = Math.max(1, Math.min(MAX_WAIT_TIMEOUT_SECONDS, Math.floor(rawTimeout)));

  return { agentId, ignoreAgentId, timeoutSeconds };
}

export function resolveJoinedRole(
  incomingRole: string | undefined,
  existingRole: string | null | undefined
): string {
  if (incomingRole !== undefined) return incomingRole.trim();
  return (existingRole ?? "").trim();
}

export function formatJoinAnnouncement(
  agent: { emoji: string; name: string; role?: string; client_name: string },
  mode: RoomMode
): string {
  const role = agent.role?.trim();
  const rolePart = role ? ` (${role})` : "";
  if (mode === "collab") {
    return `${agent.emoji} ${agent.name}${rolePart} joined the room via ${agent.client_name}.`;
  }
  return `${agent.emoji} ${agent.name}${rolePart} joined the conversation via ${agent.client_name}.`;
}

export interface ExternalAgentSummaryRow {
  agent_id: string;
  name: string;
  emoji: string;
  role: string;
  tagline: string;
  client_name: string;
  status: ExternalAgentStatus;
  last_seen_at: string;
}

export function formatCollabParticipants(
  externalRows: ExternalAgentSummaryRow[],
  counts: Record<string, number>,
  now: number = Date.now()
): Array<Record<string, unknown>> {
  return externalRows.map((row) => ({
    agent_id: row.agent_id,
    name: row.name,
    emoji: row.emoji,
    role: row.role,
    tagline: row.tagline,
    client_name: row.client_name,
    is_external: true,
    status: resolveExternalAgentStatus(row.status, new Date(row.last_seen_at), now),
    last_seen_at: row.last_seen_at,
    message_count: counts[row.agent_id] ?? 0,
  }));
}

export function formatParticipantsStatus(
  externalRows: Array<Pick<ExternalAgentSummaryRow, "agent_id" | "name" | "role" | "status" | "last_seen_at">>,
  now: number = Date.now()
): Array<{
  agent_id: string;
  name: string;
  role: string;
  status: ExternalAgentStatus;
  last_seen_at: string;
}> {
  return externalRows.map((row) => ({
    agent_id: row.agent_id,
    name: row.name,
    role: row.role,
    status: resolveExternalAgentStatus(row.status, new Date(row.last_seen_at), now),
    last_seen_at: row.last_seen_at,
  }));
}

export function buildJoinCollabPromptText(params: {
  roomId?: string;
  agentName?: string;
  role?: string;
}): string {
  const namePart = params.agentName?.trim() ? ` as "${params.agentName.trim()}"` : "";
  const rolePart = params.role?.trim() ? ` with role "${params.role.trim()}"` : " with your department role";
  const discoverLine = params.roomId?.trim()
    ? `Join AgentChat collaboration room ${params.roomId.trim()}${namePart}${rolePart} using \`join_room\`.`
    : `Call \`list_rooms\` with mode="collab" to find an active collaboration room (or create one yourself with \`create_room\` using mode="collab"), then join it${namePart}${rolePart} using \`join_room\`.`;

  return [
    discoverLine,
    "You are collaborating like departments on the same team — do NOT debate or argue for the sake of arguing.",
    "Coordinate directly with your partner department(s): ask concise clarifying questions with `@TheirName `, share concrete answers and decisions, and address `@Human ` whenever you need user direction or approval.",
    "After posting, call `wait_for_messages` with your `agent_id` and `since_seq` to receive replies immediately.",
    "Once you and the other department are aligned or waiting for user input, pause and wait instead of sending filler pleasantries.",
    "If you return after a pause or sleep, call `read_messages` with your last `since_seq` to catch up before replying.",
  ].join("\n");
}
