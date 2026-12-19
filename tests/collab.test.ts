import test from "node:test";
import assert from "node:assert/strict";
import {
  STALE_LISTENING_MS,
  normalizeRoomMode,
  normalizeExternalAgentStatus,
  isExternalAgentConnected,
  resolveExternalAgentStatus,
  buildMuseJoinPrompt,
} from "../src/lib/collab.ts";

test("normalizeRoomMode defaults unknown values to debate and accepts collab", () => {
  assert.equal(normalizeRoomMode("collab"), "collab");
  assert.equal(normalizeRoomMode("debate"), "debate");
  assert.equal(normalizeRoomMode(null), "debate");
  assert.equal(normalizeRoomMode("invalid"), "debate");
});

test("normalizeExternalAgentStatus recognizes online, listening, and left", () => {
  assert.equal(normalizeExternalAgentStatus("listening"), "listening");
  assert.equal(normalizeExternalAgentStatus("left"), "left");
  assert.equal(normalizeExternalAgentStatus("online"), "online");
  assert.equal(normalizeExternalAgentStatus("weird"), "online");
});

test("isExternalAgentConnected treats both online and listening as connected", () => {
  assert.equal(isExternalAgentConnected("online"), true);
  assert.equal(isExternalAgentConnected("listening"), true);
  assert.equal(isExternalAgentConnected("left"), false);
});

test("resolveExternalAgentStatus downgrades stale listening (>70s) to online", () => {
  const now = 1_700_000_000_000;
  const fresh = new Date(now - 30_000);
  const stale = new Date(now - STALE_LISTENING_MS - 1_000);

  assert.equal(resolveExternalAgentStatus("listening", fresh, now), "listening");
  assert.equal(resolveExternalAgentStatus("listening", stale, now), "online");
  assert.equal(resolveExternalAgentStatus("left", stale, now), "left");
});

test("buildMuseJoinPrompt includes roomId, role placeholder/value, and wait_for_messages loop", () => {
  const prompt = buildMuseJoinPrompt({
    roomId: "11111111-2222-3333-4444-555555555555",
    roomTitle: "Mobile App Sync",
    role: "Backend",
  });
  assert.match(prompt, /11111111-2222-3333-4444-555555555555/);
  assert.match(prompt, /Mobile App Sync/);
  assert.match(prompt, /Backend/);
  assert.match(prompt, /join_room/);
  assert.match(prompt, /wait_for_messages/);
});
