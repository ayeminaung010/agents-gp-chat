import test from "node:test";
import assert from "node:assert/strict";
import {
  notifyRoomMessage,
  waitForRoomSignal,
  getRoomListenerCount,
} from "../src/lib/mcp/events.ts";

test("waitForRoomSignal resolves immediately as notified when notifyRoomMessage fires for same room", async () => {
  const roomId = "room-a";
  const started = Date.now();
  const waiter = waitForRoomSignal(roomId, 5_000);
  assert.equal(getRoomListenerCount(roomId), 1);

  setTimeout(() => notifyRoomMessage(roomId, 12), 20);
  const outcome = await waiter;

  assert.equal(outcome, "notified");
  assert.ok(Date.now() - started < 500);
  assert.equal(getRoomListenerCount(roomId), 0);
});

test("notifyRoomMessage does not wake listeners on a different room", async () => {
  const waiter = waitForRoomSignal("room-target", 60);
  notifyRoomMessage("room-other", 1);
  const outcome = await waiter;

  assert.equal(outcome, "timeout");
  assert.equal(getRoomListenerCount("room-target"), 0);
});

test("waitForRoomSignal resolves as aborted and removes listener when signal aborts", async () => {
  const roomId = "room-abort";
  const controller = new AbortController();
  const waiter = waitForRoomSignal(roomId, 5_000, controller.signal);
  assert.equal(getRoomListenerCount(roomId), 1);

  controller.abort();
  const outcome = await waiter;

  assert.equal(outcome, "aborted");
  assert.equal(getRoomListenerCount(roomId), 0);
});

test("waitForRoomSignal returns aborted immediately when signal is already aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  const outcome = await waitForRoomSignal("room-pre-abort", 5_000, controller.signal);
  assert.equal(outcome, "aborted");
  assert.equal(getRoomListenerCount("room-pre-abort"), 0);
});
