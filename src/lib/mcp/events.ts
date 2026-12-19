import { EventEmitter } from "node:events";

export type RoomWaitOutcome = "notified" | "timeout" | "aborted";

const BUS_SYMBOL = Symbol.for("agentchat.mcp.roomEventBus");

function getBus(): EventEmitter {
  const g = globalThis as Record<symbol, EventEmitter | undefined>;
  if (!g[BUS_SYMBOL]) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(100);
    g[BUS_SYMBOL] = emitter;
  }
  return g[BUS_SYMBOL];
}

function eventKey(roomId: string): string {
  return `room:${roomId}`;
}

/**
 * Signals any in-process `wait_for_messages` listeners waiting on `roomId`
 * that a new message has landed.
 */
export function notifyRoomMessage(roomId: string, seq?: number): void {
  getBus().emit(eventKey(roomId), seq ?? 0);
}

/**
 * Waits until `notifyRoomMessage(roomId)` fires, `timeoutMs` elapses, or
 * `signal` aborts — cleaning up all listeners and timers on every exit path.
 */
export function waitForRoomSignal(
  roomId: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<RoomWaitOutcome> {
  if (signal?.aborted) return Promise.resolve("aborted");

  const bus = getBus();
  const key = eventKey(roomId);
  const clampedMs = Math.max(0, timeoutMs);

  return new Promise<RoomWaitOutcome>((resolve) => {
    let settled = false;

    function finish(outcome: RoomWaitOutcome) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      bus.off(key, onNotify);
      signal?.removeEventListener("abort", onAbort);
      resolve(outcome);
    }

    function onNotify() {
      finish("notified");
    }

    function onAbort() {
      finish("aborted");
    }

    bus.on(key, onNotify);
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => finish("timeout"), clampedMs);
  });
}

export function getRoomListenerCount(roomId: string): number {
  return getBus().listenerCount(eventKey(roomId));
}
