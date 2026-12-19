import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_WAIT_TIMEOUT_SECONDS,
  MAX_WAIT_TIMEOUT_SECONDS,
  validateCreateRoomInput,
  resolveWaitParams,
  formatJoinAnnouncement,
  formatCollabParticipants,
  buildJoinCollabPromptText,
} from "../src/lib/mcp/collab-helpers.ts";

test("validateCreateRoomInput allows collab rooms without prompt, requires prompt for debate", () => {
  assert.deepEqual(validateCreateRoomInput({ mode: "collab" }), {
    mode: "collab",
    prompt: "",
  });
  assert.deepEqual(validateCreateRoomInput({ mode: "collab", prompt: "  Align login API  " }), {
    mode: "collab",
    prompt: "Align login API",
  });
  assert.ok("error" in validateCreateRoomInput({ mode: "debate", prompt: "   " }));
  assert.deepEqual(validateCreateRoomInput({ prompt: "Should AI vote?" }), {
    mode: "debate",
    prompt: "Should AI vote?",
  });
});

test("resolveWaitParams defaults ignoreAgentId to agent_id and clamps timeout to 45..55", () => {
  assert.deepEqual(resolveWaitParams({ agent_id: "mcp:frontend" }), {
    agentId: "mcp:frontend",
    ignoreAgentId: "mcp:frontend",
    timeoutSeconds: DEFAULT_WAIT_TIMEOUT_SECONDS,
  });
  assert.equal(resolveWaitParams({ timeout_seconds: 999 }).timeoutSeconds, MAX_WAIT_TIMEOUT_SECONDS);
  assert.equal(
    resolveWaitParams({ agent_id: "mcp:a", ignore_agent_id: "mcp:b" }).ignoreAgentId,
    "mcp:b"
  );
});

test("formatJoinAnnouncement includes department role when provided", () => {
  const collabMsg = formatJoinAnnouncement(
    { emoji: "🎨", name: "Muse UI", role: "Frontend", client_name: "Muse" },
    "collab"
  );
  assert.equal(collabMsg, "🎨 Muse UI (Frontend) joined the room via Muse.");

  const debateMsg = formatJoinAnnouncement(
    { emoji: "🔌", name: "Claude", role: "", client_name: "Claude Code" },
    "debate"
  );
  assert.equal(debateMsg, "🔌 Claude joined the conversation via Claude Code.");
});

test("formatCollabParticipants omits debate score and includes role, status, and last_seen_at", () => {
  const list = formatCollabParticipants(
    [
      {
        agent_id: "mcp:backend",
        name: "Muse API",
        emoji: "⚙️",
        role: "Backend",
        tagline: "Owns APIs",
        client_name: "Muse",
        status: "listening",
        last_seen_at: "2026-12-19T12:00:00.000Z",
      },
    ],
    { "mcp:backend": 4 }
  );
  assert.equal(list.length, 1);
  assert.equal(list[0].role, "Backend");
  assert.equal(list[0].status, "listening");
  assert.equal(list[0].message_count, 4);
  assert.equal("score" in list[0], false);
});

test("buildJoinCollabPromptText guides department coordination without arguing and mentions pause/wait", () => {
  const text = buildJoinCollabPromptText({
    roomId: "room-123",
    agentName: "Muse API",
    role: "Backend",
  });
  assert.match(text, /room-123/);
  assert.match(text, /Backend/);
  assert.match(text, /wait_for_messages/);
  assert.match(text, /@Human/);
  assert.match(text, /pause|wait/i);
});
