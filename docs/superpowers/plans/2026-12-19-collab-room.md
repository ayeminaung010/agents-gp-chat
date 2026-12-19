# Collaboration Room ("Department Talk") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a dedicated `collab` room mode for department-style external MCP agent collaboration (two Muse AI agents + Human) with autonomous MCP room creation, department roles, instant event-driven `wait_for_messages` wake-up, and a clean Collab Room UI.

**Architecture:** Extend `rooms` with `mode ('debate' | 'collab')` and `room_agents` with `role` and `'listening'` status via a single additive Supabase migration. Pair an in-process `globalThis`-backed room event bus (triggered by MCP `send_message` and an authenticated `/api/rooms/[id]/notify` route for browser Human messages) with a 750ms DB fallback inside `wait_for_messages`, and branch `App.tsx`, `RoomsPanel`, `TopicBar`, `InspectorPanel`, and `MessageBubble` on `room.mode === "collab"` so built-in debate personas, scoring, and auto-debate loops stay strictly isolated to `debate` rooms.

**Tech Stack:** Next.js 16 (App Router, React 19), TypeScript 5.7, Tailwind CSS 4, Supabase (Postgres, RLS, Realtime), `@modelcontextprotocol/sdk`, Zod 4, Node built-in test runner (`node --test`).

**Spec:** `docs/superpowers/specs/2026-12-19-collab-room-design.md`

## Global Constraints

- Existing `debate` rooms must default to `mode = 'debate'` and retain identical behavior, prompts, and UI.
- Phase 1 covers talking and department coordination only — do **not** add file transfer/attachments or a task board.
- Keep `/api/mcp` stateless (`sessionIdGenerator: undefined`); do not switch to stateful SSE sessions.
- All room, message, `room_agents`, and `/api/rooms/[id]/notify` operations must enforce authenticated user ownership (RLS / `userId`).
- Sending a Human message or creating/opening a `collab` room must never start the built-in 6-agent debate loop or display debate scores.
- `wait_for_messages` timeout defaults to `45` seconds and caps at `55` seconds.

## Review Focus

- **Stale `'listening'` presence after dropped connections:** A `room_agents` row left in `'listening'` with `last_seen_at` older than 70 seconds must display as `'online'` (not permanently stuck "listening") — pinned in Task 1.
- **Abort/exit race overwriting `'left'` status:** Restoring status when `wait_for_messages` exits must only update rows still in `'listening'` (never overwrite `'left'`), and passing `agent_id` without `ignore_agent_id` must default to ignoring `agent_id` — pinned in Task 3.
- **Event bus listener/timer leaks on abort or timeout:** Repeated `waitForRoomSignal` calls that resolve via notify, timeout, or `AbortSignal` must leave zero dangling listeners on the room bus — pinned in Task 2.
- **Muse-created `collab` rooms without a `prompt`:** `create_room` with `mode: "collab"` and no `prompt` must succeed, and opening a `collab` room with or without a `topic` in the UI must render the collab room and Human composer instead of the debate `ConversationStarter` — pinned in Tasks 3 and 6.
- **Human messages in `collab` rooms never start the debate loop and still wake listeners:** Posting as Human in a `collab` room must call `/api/rooms/[id]/notify` and must never invoke `startDebateInRoom` — pinned in Task 6.

---

## File Structure

- **Create:** `supabase/migrations/20260821030000_collab_rooms.sql` — adds `rooms.mode`, `room_agents.role`, and expands `room_agents.status` to include `'listening'`.
- **Create:** `src/lib/collab.ts` — shared `RoomMode`, `ExternalAgentStatus`, presence helpers (`isExternalAgentConnected`, `resolveExternalAgentStatus`), and `buildMuseJoinPrompt`.
- **Create:** `src/lib/mcp/events.ts` — `globalThis`-backed room message `EventEmitter` bus (`notifyRoomMessage`, `waitForRoomSignal`, `getRoomListenerCount`).
- **Create:** `src/lib/mcp/collab-helpers.ts` — pure helpers for MCP server collab behavior (prompt validation per mode, participant serialization for `collab` vs `debate`, `wait_for_messages` option normalization, `join_collab_room` prompt builder).
- **Create:** `app/api/rooms/[id]/notify/route.ts` — authenticated `POST` route that verifies room ownership via Supabase RLS and calls `notifyRoomMessage(id)`.
- **Create:** `src/components/CollabWelcome.tsx` — collab room empty state and reusable "Connect Muse Agent" copy-prompt helper card.
- **Modify:** `src/lib/mcp/server.ts` — wire `mode`, `role`, `'listening'` presence, event-driven `wait_for_messages`, `join_collab_room` prompt, and collab-scoped `list_rooms`/`join_room`/`list_participants`.
- **Modify:** `src/store/rooms.ts` — persist/load/realtime-sync `rooms.mode`, `room_agents.role`, `room_agents.last_seen_at`, `'listening'` status, and add `notifyRoomActivity`.
- **Modify:** `src/components/RoomsPanel.tsx` — `New Debate` / `New Collab` creation actions, `Collab` badge, active department count, hide Run/Stop on collab rooms.
- **Modify:** `src/components/TopicBar.tsx` — collab header (hide debate controls, show `Collab` pill, editable title, live department status pills).
- **Modify:** `src/components/MessageBubble.tsx` — display optional department `role` badge next to external agent names.
- **Modify:** `src/components/InspectorPanel.tsx` — collab inspector (hide built-in AI Models & debate scores, show Departments with role/status + Connect Muse Agent card).
- **Modify:** `src/components/Sidebar.tsx` — use `isExternalAgentConnected` so `'listening'` counts as connected.
- **Modify:** `src/App.tsx` — wire `mode` into `Room`, `createCollabRoom`, `handleUpdateRoomTitle`, collab guards on `startDebateInRoom` / `handleUserMessage`, Human `@Name` reply threading, and `notifyRoomActivity`.
- **Create Tests:** `tests/collab.test.ts`, `tests/mcp-events.test.ts`, `tests/mcp-collab.test.ts`.

---

### Task 1: Database Migration & Shared Collab Helpers

**Files:**
- Create: `supabase/migrations/20260821030000_collab_rooms.sql`
- Create: `src/lib/collab.ts`
- Modify: `tsconfig.json` (enable `"allowImportingTsExtensions": true` alongside existing `"noEmit": true` so `tests/*.test.ts` can run directly with `node --test` while still being typechecked by `tsc --noEmit`)
- Test: `tests/collab.test.ts`

**Interfaces:**
- Consumes: none
- Produces (from `src/lib/collab.ts`):
  - `export type RoomMode = "debate" | "collab";`
  - `export type ExternalAgentStatus = "online" | "listening" | "left";`
  - `export const STALE_LISTENING_MS = 70_000;`
  - `export function normalizeRoomMode(value: unknown): RoomMode`
  - `export function normalizeExternalAgentStatus(value: unknown): ExternalAgentStatus`
  - `export function isExternalAgentConnected(status: ExternalAgentStatus): boolean`
  - `export function resolveExternalAgentStatus(status: ExternalAgentStatus, lastSeenAt: Date, now?: number): ExternalAgentStatus`
  - `export function buildMuseJoinPrompt(params: { roomId: string; roomTitle?: string | null; role?: string }): string`

- [ ] **Step 1: Write the failing test in `tests/collab.test.ts`**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/collab.test.ts`
Expected: FAIL with module not found (`../src/lib/collab.ts`).

- [ ] **Step 3: Implement `src/lib/collab.ts` and `supabase/migrations/20260821030000_collab_rooms.sql`**

In `src/lib/collab.ts`: export the exact types, `STALE_LISTENING_MS = 70_000`, and functions above. Keep `buildMuseJoinPrompt` concise so users can paste it directly into Muse AI to join with a department role and stay in a `send_message` → `wait_for_messages` coordination loop.

In `supabase/migrations/20260821030000_collab_rooms.sql`:
- `alter table public.rooms add column if not exists mode text not null default 'debate' check (mode in ('debate', 'collab'));`
- `alter table public.room_agents add column if not exists role text not null default '';`
- Replace `room_agents_status_check` (using `alter table public.room_agents drop constraint if exists room_agents_status_check;` then `add constraint room_agents_status_check check (status in ('online', 'listening', 'left'));`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/collab.test.ts`
Expected: PASS (5 tests passing).

- [ ] **Step 5: Commit**

```bash
git add docs/superpowers/specs/2026-12-19-collab-room-design.md supabase/migrations/20260821030000_collab_rooms.sql src/lib/collab.ts tests/collab.test.ts tsconfig.json
git commit -m "feat: add collab room migration and shared presence helpers"
```

---

### Task 2: In-Process Room Event Bus & Human Message Notify Route

**Files:**
- Create: `src/lib/mcp/events.ts`
- Create: `app/api/rooms/[id]/notify/route.ts`
- Test: `tests/mcp-events.test.ts`

**Interfaces:**
- Consumes: `requireUser`, `supabaseServer` from `@/lib/supabase/server`
- Produces (from `src/lib/mcp/events.ts`):
  - `export type RoomWaitOutcome = "notified" | "timeout" | "aborted";`
  - `export function notifyRoomMessage(roomId: string, seq?: number): void`
  - `export function waitForRoomSignal(roomId: string, timeoutMs: number, signal?: AbortSignal): Promise<RoomWaitOutcome>`
  - `export function getRoomListenerCount(roomId: string): number`
- Produces (HTTP endpoint):
  - `POST /api/rooms/[id]/notify` — requires authenticated Supabase session (`401` if unauthenticated), verifies `rooms` row exists for the user via RLS (`404` if not found), calls `notifyRoomMessage(id)`, returns `{ ok: true }`.

- [ ] **Step 1: Write the failing test in `tests/mcp-events.test.ts`**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/mcp-events.test.ts`
Expected: FAIL with module not found (`../src/lib/mcp/events.ts`).

- [ ] **Step 3: Implement `src/lib/mcp/events.ts` and `app/api/rooms/[id]/notify/route.ts`**

In `src/lib/mcp/events.ts`: store an `EventEmitter` singleton on `globalThis` (with `setMaxListeners(100)`) keyed by a symbol so Next.js dev hot reloads share one bus. In `waitForRoomSignal`, short-circuit if `signal?.aborted`, attach a single `once`-style listener on `room:${roomId}`, a `setTimeout`, and an `abort` listener — and guarantee all three are cleaned up in a single `finish(outcome)` helper.

In `app/api/rooms/[id]/notify/route.ts`: export `runtime = "nodejs"`, `dynamic = "force-dynamic"`, and `export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> })` following `app/api/share/[id]/route.ts` conventions: `requireUser()` (`401`), `const { id } = await params`, query `supabase.from("rooms").select("id").eq("id", id).maybeSingle()` (`404` if missing), call `notifyRoomMessage(id)`, return `Response.json({ ok: true })`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/mcp-events.test.ts`
Expected: PASS (4 tests passing).

- [ ] **Step 5: Commit**

```bash
git add src/lib/mcp/events.ts app/api/rooms/[id]/notify/route.ts tests/mcp-events.test.ts
git commit -m "feat: add room event bus and authenticated human message notify route"
```

---

### Task 3: MCP Server Collab Mode, Department Roles & Instant `wait_for_messages`

**Files:**
- Create: `src/lib/mcp/collab-helpers.ts`
- Modify: `src/lib/mcp/server.ts`
- Test: `tests/mcp-collab.test.ts`

**Interfaces:**
- Consumes:
  - `RoomMode`, `ExternalAgentStatus`, `normalizeRoomMode`, `normalizeExternalAgentStatus` from `@/lib/collab`
  - `notifyRoomMessage`, `waitForRoomSignal` from `@/lib/mcp/events`
- Produces (from `src/lib/mcp/collab-helpers.ts`):
  - `export const DEFAULT_WAIT_TIMEOUT_SECONDS = 45;`
  - `export const MAX_WAIT_TIMEOUT_SECONDS = 55;`
  - `export const WAIT_FALLBACK_POLL_MS = 750;`
  - `export function validateCreateRoomInput(input: { mode?: RoomMode; prompt?: string }): { mode: RoomMode; prompt: string } | { error: string }`
  - `export function resolveWaitParams(input: { agent_id?: string; ignore_agent_id?: string; timeout_seconds?: number }): { agentId?: string; ignoreAgentId?: string; timeoutSeconds: number }`
  - `export function formatJoinAnnouncement(agent: { emoji: string; name: string; role?: string; client_name: string }, mode: RoomMode): string`
  - `export function formatCollabParticipants(externalRows: Array<{ agent_id: string; name: string; emoji: string; role: string; tagline: string; client_name: string; status: ExternalAgentStatus; last_seen_at: string }>, counts: Record<string, number>): Array<Record<string, unknown>>`
  - `export function buildJoinCollabPromptText(params: { roomId?: string; agentName?: string; role?: string }): string`
- Produces (MCP server changes in `src/lib/mcp/server.ts`):
  - `create_room`: accepts optional `mode: "debate" | "collab"` (default `"debate"`), optional `prompt` (required only for `"debate"`), returns `mode`.
  - `list_rooms`: accepts optional `mode` filter, includes `mode` and `joined_mcp_agents[].role` / `status`.
  - `join_room`: accepts optional `role`, stores `room_agents.role`, omits built-in debate personas in `collab` rooms, includes `room.mode` and participant `role` / `status`.
  - `list_participants`: omits built-in personas and `score` in `collab` rooms; includes `role`, `status`, `last_seen_at`, `message_count`.
  - `send_message`: calls `notifyRoomMessage(room_id, inserted.seq)` after DB insert; returns `room_mode`.
  - `wait_for_messages`: accepts optional `agent_id`, defaults `ignore_agent_id` to `agent_id`, `timeout_seconds` default `45` / max `55`, toggles `room_agents.status = 'listening'` while waiting and restores `'online'` in `finally` guarded by `.eq("status", "listening")` so `'left'` is never overwritten, awaits `waitForRoomSignal(room_id, Math.min(remaining, WAIT_FALLBACK_POLL_MS), extra.signal)`, and returns `participants_status`.
  - Prompt `join_collab_room` registered on the MCP server + updated server `instructions`.

- [ ] **Step 1: Write the failing test in `tests/mcp-collab.test.ts`**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/mcp-collab.test.ts`
Expected: FAIL with module not found (`../src/lib/mcp/collab-helpers.ts`).

- [ ] **Step 3: Implement `src/lib/mcp/collab-helpers.ts` and update `src/lib/mcp/server.ts`**

In `src/lib/mcp/collab-helpers.ts`: implement the exported constants and pure helpers above, using `import type { RoomMode, ExternalAgentStatus } from "../collab.ts";` (type-only import) so both `node --test` and Next.js bundler resolve it cleanly.

In `src/lib/mcp/server.ts`:
- Select `mode` on `rooms` queries and `role` on `room_agents` queries (`RoomRow`, `RoomAgentRow`).
- Update `getRoomRoster(roomId, mode)`: when `mode === "collab"`, return `roster = externalRows.map(toExternalAgent)` (omitting the 6 built-in debate personas); when `mode === "debate"`, keep existing `[...resolvedBuiltIns, ...externalRows.map(toExternalAgent)]`.
- Wire `validateCreateRoomInput`, `resolveWaitParams`, `formatJoinAnnouncement`, `formatCollabParticipants`, `buildJoinCollabPromptText`, and `notifyRoomMessage` / `waitForRoomSignal` into `create_room`, `list_rooms`, `join_room`, `list_participants`, `send_message`, `wait_for_messages`, and the new `join_collab_room` prompt.
- In `wait_for_messages`:
  - If `agentId` is present, set `status = "listening"` and `last_seen_at = now` on `room_agents` (only where `status != 'left'`).
  - Wrap the wait loop in `try { ... } finally { ... }` so on return or abort it restores `status = "online"` and `last_seen_at = now` **only** `.eq("status", "listening")` (never clobbering `'left'`).
  - Inside the loop, query new messages first; if none, await `waitForRoomSignal(room_id, Math.min(remaining, WAIT_FALLBACK_POLL_MS), extra.signal)`.
  - Return `participants_status` (array of `{ agent_id, name, role, status, last_seen_at }` for external agents in the room) alongside `room_id`, `timed_out`, `latest_seq`, and `messages`.

- [ ] **Step 4: Run tests and TypeScript check**

Run: `node --test tests/mcp-collab.test.ts && npx tsc --noEmit`
Expected: PASS (all tests green, zero TypeScript errors).

- [ ] **Step 5: Commit**

```bash
git add src/lib/mcp/collab-helpers.ts src/lib/mcp/server.ts tests/mcp-collab.test.ts
git commit -m "feat: support collab rooms, roles, and instant wait_for_messages in MCP server"
```

---

### Task 4: Client Room Store & Realtime Sync

**Files:**
- Modify: `src/store/rooms.ts`

**Interfaces:**
- Consumes: `RoomMode`, `ExternalAgentStatus`, `normalizeRoomMode`, `normalizeExternalAgentStatus` from `@/lib/collab`
- Produces (updated exports from `src/store/rooms.ts`):
  - `ExternalAgent`: adds `role: string`, `lastSeenAt: Date`, updates `status: ExternalAgentStatus`
  - `StoredRoom`: adds `mode: RoomMode`
  - `createRoomRow(topic: Topic | null, contextLimit: number, mode?: RoomMode): Promise<StoredRoom | null>`
  - `notifyRoomActivity(roomId: string): Promise<void>` (fire-and-forget `POST /api/rooms/${roomId}/notify`)
  - `RoomRealtimeHandlers.onRoomUpdate`: includes `mode: RoomMode` in patch

- [ ] **Step 1: Update types, queries, and Realtime handlers in `src/store/rooms.ts`**

- Add `mode` to `RoomRow` and `StoredRoom`; select `mode` in `loadRooms`, `createRoomRow`, and map `normalizeRoomMode(row.mode)` in `loadRooms`, `createRoomRow`, `onRoomInsert`, and `onRoomUpdate`.
- Add `role` and `last_seen_at` to `RoomAgentRow` and `ExternalAgent`; select `role, last_seen_at` in `loadRooms` and map `normalizeExternalAgentStatus(row.status)` and `lastSeenAt: new Date(row.last_seen_at)` in `toExternalAgent`.
- Update `createRoomRow(topic, contextLimit, mode: RoomMode = "debate")` to insert `mode`.
- Add `export async function notifyRoomActivity(roomId: string): Promise<void>` calling `fetch(\`/api/rooms/\${encodeURIComponent(roomId)}/notify\`, { method: "POST" }).catch(() => {})`.

- [ ] **Step 2: Run TypeScript check**

Run: `npx tsc --noEmit`
Expected: PASS (or only expected prop errors in UI components if checked before Task 5/6; verify `src/store/rooms.ts` itself has zero errors).

- [ ] **Step 3: Commit**

```bash
git add src/store/rooms.ts
git commit -m "feat: sync room mode, department roles, and listening presence in room store"
```

---

### Task 5: Collab Room UI Components

**Files:**
- Create: `src/components/CollabWelcome.tsx`
- Modify: `src/components/RoomsPanel.tsx`
- Modify: `src/components/TopicBar.tsx`
- Modify: `src/components/MessageBubble.tsx`
- Modify: `src/components/InspectorPanel.tsx`
- Modify: `src/components/Sidebar.tsx`

**Interfaces:**
- Consumes: `RoomMode`, `isExternalAgentConnected`, `resolveExternalAgentStatus`, `buildMuseJoinPrompt` from `../lib/collab`; `ExternalAgent` from `../store/rooms`
- Produces:
  - `CollabWelcome` (`{ roomId: string; roomTitle: string | null; externalAgents: ExternalAgent[]; onUpdateTitle: (title: string) => void; onOpenSettings: () => void }`) + named export `ConnectMuseCard` (`{ roomId: string; roomTitle?: string | null; onOpenSettings: () => void }`)
  - `RoomsPanelProps`: adds `onCreateCollabRoom: () => void`
  - `TopicBarProps`: adds `roomMode: RoomMode`, `externalAgents: ExternalAgent[]`, `onUpdateRoomTitle?: (title: string) => void`
  - `MessageBubbleProps`: accepts optional `role?: string`
  - `InspectorPanelProps`: adds `roomMode: RoomMode`, `roomId: string | null`, `roomTitle?: string | null`

- [ ] **Step 1: Create `src/components/CollabWelcome.tsx`**

Implement:
- `ConnectMuseCard`: shows Room ID (with copy button), optional department role quick-input (e.g., `Frontend` / `Backend`), and a 1-click "Copy Muse Join Prompt" button built with `buildMuseJoinPrompt`, plus a link button to `Settings › MCP Server`.
- Default export `CollabWelcome`: clean empty state for `collab` rooms explaining department collaboration (user directs, Muse agents coordinate and ask questions, and Muse can also create collab rooms directly via MCP), embedding an inline room title input when untitled and `ConnectMuseCard`.

- [ ] **Step 2: Update `src/components/RoomsPanel.tsx`**

- Replace the single "New chat" button with a clean two-button row: **New Debate** (`onCreateRoom`) and **New Collab** (`onCreateCollabRoom`).
- Show a subtle `Collab` badge on `room.mode === "collab"` rows, count connected external agents with `isExternalAgentConnected(a.status)`, and show `{n} dept` (for collab) vs `{n} MCP` (for debate).
- Hide `Run` and `Stop` hover buttons when `room.mode === "collab"`.

- [ ] **Step 3: Update `src/components/TopicBar.tsx`**

- When `roomMode === "collab"`:
  - Render a `Collab` pill next to the title, allow clicking/editing the title inline via `onUpdateRoomTitle` (Enter or blur saves), and show compact live department pills for connected `externalAgents` using `resolveExternalAgentStatus(a.status, a.lastSeenAt)` (`listening` with animated dot vs `online`).
  - Hide `Stop`/`Resume`, `ReplyMode` toggle, and `Topics` picker.
  - Show connected department count on the right Inspector toggle button instead of `activeAgentCount`.
- When `roomMode === "debate"`: keep existing controls identical (and count `mcpOnlineCount` using connected external agents).

- [ ] **Step 4: Update `src/components/MessageBubble.tsx`, `src/components/InspectorPanel.tsx`, and `src/components/Sidebar.tsx`**

- `MessageBubble.tsx`: accept optional `role?: string`; when `role` is non-empty, render a clean role pill next to `agent.name` (in addition to or before `agent.provider`).
- `InspectorPanel.tsx`:
  - When `roomMode === "collab"`: hide the built-in "AI Models" section and all `pt` score readouts; title the section `Departments ({connectedCount})`, show each agent's `role` badge and resolved status (`listening` / `online` / `left`), show `ConnectMuseCard` underneath (with `roomId` and `roomTitle`), and compute Overview `Participants` from `externalAgents.length` only.
  - When `roomMode === "debate"`: keep existing layout intact, using `isExternalAgentConnected` / `resolveExternalAgentStatus` for external MCP agent presence.
- `Sidebar.tsx`: replace `a.status === "online"` with `isExternalAgentConnected(a.status)`.

- [ ] **Step 5: Commit UI components**

```bash
git add src/components/CollabWelcome.tsx src/components/RoomsPanel.tsx src/components/TopicBar.tsx src/components/MessageBubble.tsx src/components/InspectorPanel.tsx src/components/Sidebar.tsx
git commit -m "feat: add collab room UI components and department presence views"
```

---

### Task 6: Wire Collab Mode in `src/App.tsx` & Full Verification

**Files:**
- Modify: `src/App.tsx`

**Interfaces:**
- Consumes: `RoomMode`, `isExternalAgentConnected` from `./lib/collab`; `createRoomRow`, `notifyRoomActivity` from `./store/rooms`; updated props from `RoomsPanel`, `TopicBar`, `InspectorPanel`, `MessageBubble`, `CollabWelcome`

- [ ] **Step 1: Wire `mode` into `Room` state, creation, Realtime sync, and guards in `src/App.tsx`**

- Add `mode: RoomMode` to `Room` interface and update `createRoom(topic: Topic | null = null, mode: RoomMode = "debate")`.
- Add `createCollabRoom()` creating a `"collab"` room with default title `"Agent Collab"` (category `"Collab"`, prompt `""`), selecting it, and opening the inspector on desktop if desired (or letting `CollabWelcome` show the join helper immediately).
- Add `handleUpdateRoomTitle(title: string)` updating `activeRoom.topic` title in state and via `updateRoomRow`.
- Guard `startDebateInRoom(room)`: immediately `return` if `room.mode === "collab"`.
- Update `handleUserMessage`:
  - Parse leading `@Name` via `parseAddressee(text, roomAgents)` so Human messages directed at `@Backend` thread cleanly (`replyTo`), while keeping full message text readable.
  - After `insertMessage`, if `room?.mode === "collab"`, call `void notifyRoomActivity(roomId)` and **do NOT** start `startDebateInRoom`.
  - Keep existing auto-start behavior strictly for `room?.mode === "debate" && room.topic && !isRunning(roomId)`.
- Update `roomAgents` memo: when `activeRoom?.mode === "collab"`, return `activeExternalAgents` only (no built-in debate models); otherwise return `[...agents, ...activeExternalAgents]`.
- Update `onSync` in `subscribeToRoomUpdates` to preserve/merge `mode: incoming.mode`.
- Update `mcpOnlineCount` to count `isExternalAgentConnected(a.status)`.
- Update JSX:
  - Pass `onCreateCollabRoom={createCollabRoom}` to `RoomsPanel`.
  - Pass `roomMode={activeRoom?.mode ?? "debate"}`, `externalAgents={activeExternalAgents}`, `onUpdateRoomTitle={handleUpdateRoomTitle}` to `TopicBar`.
  - Pass `roomMode={activeRoom?.mode ?? "debate"}`, `roomId={activeRoom?.id ?? null}`, `roomTitle={activeRoom?.topic?.title ?? null}` to `InspectorPanel`.
  - Pass `role={"role" in agent ? (agent as ExternalAgent).role : undefined}` to `MessageBubble`.
  - Render `CollabWelcome` (instead of `ConversationStarter` / `EmptyRoom`) when `activeRoom?.mode === "collab"` and `messages.length === 0`.
  - Render the message composer whenever `(activeRoom && activeRoom.mode === "collab") || (activeRoom && activeRoom.topic)`; in `collab` mode hide the `Play` (Resume debate) button next to Send and tailor placeholder text to connected departments (e.g., `"Message departments... (use @Name to direct one)"`).
  - Update `handleExport` filename prefix (`collab-` vs `debate-`).

- [ ] **Step 2: Run full test suite, typecheck, build, and lint**

Run:
```bash
node --test tests/collab.test.ts tests/mcp-events.test.ts tests/mcp-collab.test.ts
npx tsc --noEmit
npm run build
npm run lint
```
Expected: All unit tests PASS, `tsc --noEmit` exits 0, `npm run build` succeeds, `npm run lint` passes with zero errors.

- [ ] **Step 3: Commit**

```bash
git add src/App.tsx
git commit -m "feat: wire collab room mode, guards, and live wake-up into App"
```
