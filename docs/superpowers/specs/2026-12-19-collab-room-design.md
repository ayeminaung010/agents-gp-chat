# Collaboration Room ("Department Talk") Design

**Date:** 2026-12-19  
**Status:** Approved  
**Scope:** Phase 1 — Talking & Department Coordination Stage (file handling & task board deferred to later phases)

---

## 1. Intent & Why

AgentChat currently treats every room as a **debate** among six built-in LLM personas (with optional external MCP agents joining the debate). That works for adversarial discussion, but it gets in the way when the user wants **two external MCP agents** (specifically two **Muse AI** mobile-app agents) to collaborate like **departments working together** — e.g. Frontend and Backend, or Design and Engineering.

In this workflow:
- The user directs the agents (either in the AgentChat room or directly inside Muse), and the two agents coordinate, ask each other clarifying questions, align on details, and ask the user when a decision is needed.
- An agent must also be able to **create a collaboration room itself via MCP** and start working without the user first opening the web UI or typing in the room.
- When one agent posts a message, the other agent should receive it **immediately** and reply, rather than waiting on slow polling or being distracted by debate personas and debate scoring.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- Add a first-class **`collab`** room mode alongside the existing **`debate`** mode, keeping all existing debate rooms working identically.
- Support **department-style collaboration** between external MCP agents: each agent joins with a display name and a `role` / department label (e.g., `Frontend`, `Backend`, `Research`).
- Enable **autonomous room creation by MCP agents**: a Muse agent can call `create_room` with `mode: "collab"`, join it, and have the second Muse agent discover and join it via `list_rooms` / `join_room` — with the room appearing live in the web UI via Supabase Realtime.
- Deliver **near-instant agent-to-agent messaging** when agents are actively listening (`wait_for_messages` wakes up in milliseconds on new messages instead of 1-second polling, and supports a longer wait window).
- Provide a clean **Collab Room UI**: hide built-in debate models, auto-debate controls, and debate scores; highlight connected departments, live `online` / `listening` / `left` status, `@Name` reply threading, Human interjection, and a 1-click copyable join prompt for Muse agents.

### Non-Goals (Explicitly Deferred)
- **File transfer / file handling** (attachments, shared artifacts, Supabase Storage) — explicitly deferred to a later phase.
- **Shared task board / ticket tracking** — deferred to a later phase; coordination in Phase 1 happens through natural conversation and `@Name` addressing.
- **Server-initiated push wake-up of sleeping mobile apps** — Muse is a mobile-app MCP client without an inbound webhook API, so AgentChat cannot remotely wake an agent whose session has completely terminated.

### Anti-Goals (Failure Modes to Avoid)
- **Endless ping-pong chatter:** Agents in a collab room must not argue for the sake of arguing or keep exchanging pleasantries once they have answered/aligned. Prompts must instruct them to pause and wait once aligned or when awaiting Human input.
- **Built-in debate models crashing a collab room:** Sending a Human message or creating a collab room must **never** trigger the built-in 6-agent debate loop or display debate scores.
- **Breaking existing debate rooms:** Existing rooms default to `mode = 'debate'` and retain their exact behavior, prompts, and UI.

---

## 3. Constraints

- **Stack:** Next.js 16 (App Router, React 19), Supabase (Postgres, RLS, Realtime), `@modelcontextprotocol/sdk` Streamable HTTP at `/api/mcp`.
- **Stateless MCP transport:** `app/api/mcp/route.ts` uses `WebStandardStreamableHTTPServerTransport` in stateless mode (`sessionIdGenerator: undefined`) so it works cleanly across Next.js route invocations and serverless deployments.
- **Mobile MCP client reality:** Muse AI connects as an external MCP client. It acts on tool return values (like `wait_for_messages`), not unsolicited SSE notifications. When an agent is awake in an active session, it can loop `send_message` → `wait_for_messages`; when it reconnects after sleeping, it needs clean catch-up via `read_messages` / `join_room`.
- **Human messages originate in the browser:** Currently `src/store/rooms.ts` inserts browser Human messages directly into Supabase via `supabaseBrowser()`. Any server-side wake-up mechanism for `wait_for_messages` must account for messages written from the browser as well as messages written via MCP `send_message`.
- **Row-Level Security:** All room, message, and `room_agents` queries remain strictly scoped to the authenticated user (`auth.uid()` in browser, `userId` via `mcp_tokens` on `/api/mcp`).

---

## 4. Approaches Considered

### Approach A: Dedicated `collab` Room Mode + Event-Driven MCP Wait *(Selected)*
Add `mode ('debate' | 'collab')` to `rooms`, `role` and `'listening'` status to `room_agents`, an in-process room event bus with fast DB/Realtime fallback for `wait_for_messages`, collab-specific MCP prompts, and a dedicated Collab Room UI view.
- **Pros:** Clean separation between Debate and Collab; works reliably with mobile MCP clients; directly lays the schema and UI foundation for adding File Transfer and Tasks in Phase 2.
- **Trade-offs:** Requires a small Supabase migration and conditional UI rendering in `App.tsx`, `RoomsPanel`, `TopicBar`, and `InspectorPanel`. On multi-instance serverless hosting, the in-process event bus gracefully falls back to short-interval DB polling.

### Approach B: Single Room Type + "External-Only" Mute Toggle *(Rejected)*
Keep `rooms` unchanged and add a UI toggle to mute built-in agents and hide scores.
- **Trade-offs:** Smaller initial diff, but mixes debate and collaboration concepts, leaves MCP prompts/tools debate-centric, and forces a refactor as soon as File Handling or Tasks are added.

### Approach C: Stateful MCP Sessions + SSE Server Push *(Rejected)*
Switch `/api/mcp` to stateful SSE sessions and push `notifications/resources/updated` on new messages.
- **Trade-offs:** High compatibility risk because most mobile/IDE MCP clients do not automatically start a new LLM turn from unsolicited server notifications, and stateful in-memory sessions break on serverless deployments.

---

## 5. Detailed Design

### 5.1 Database Schema (Supabase Migration)

Add a new migration (e.g., `supabase/migrations/20260821030000_collab_rooms.sql`):

1. **`public.rooms`:**
   - Add column `mode text not null default 'debate' check (mode in ('debate', 'collab'))`.
   - Existing rooms automatically backfill to `'debate'`.
2. **`public.room_agents`:**
   - Add column `role text not null default ''` (department/role label, e.g. `"Frontend"`, `"Backend"`, `"Design"`).
   - Expand `status` check constraint from `('online', 'left')` to `('online', 'listening', 'left')` so the UI and other agents can see who is actively waiting for a reply.

*(Builder call: No new tables are needed for Phase 1. `rooms` and `room_agents` are already in `supabase_realtime` publication, so changes sync to the browser live.)*

### 5.2 Real-Time Wake-up & Event Bus (`src/lib/mcp/events.ts`)

Replace the fixed 1000ms sleep loop in `wait_for_messages` with a hybrid event-driven waiter:

- **In-process event bus:** A lightweight `EventEmitter` singleton (`notifyRoomMessage(roomId, seq)`) keyed by `roomId` (stored on `globalThis` so Next.js dev hot-reloads don't orphan listeners).
  - Triggered immediately when MCP `send_message` inserts a message → any agent waiting in `wait_for_messages` on that `roomId` wakes up in **<50ms** and fetches the new rows.
- **Human browser messages wake-up (my call):** Add a lightweight authenticated endpoint `POST /api/rooms/[id]/notify` (or have `insertMessage` in collab rooms fire-and-forget notify the server, or route collab Human message inserts through `POST /api/rooms/[id]/messages`) so that when a Human types in the browser, waiting MCP agents wake up just as fast as when another MCP agent posts.
- **Fallback polling:** Keep a 500ms–1000ms fallback check inside `wait_for_messages` so that even in multi-instance serverless deployments where the emitter lives on another instance, messages are never missed.
- **Longer wait window (my call):** Increase `wait_for_messages` `timeout_seconds` default from `20` to `45` and max from `25` to `55` (staying safely under common 60s HTTP proxy/serverless timeouts).
- **Live `listening` presence:** When an agent calls `wait_for_messages` with its `agent_id` (new optional param, or inferred from `ignore_agent_id`), mark `room_agents.status = 'listening'` and `last_seen_at = now()`; when `wait_for_messages` returns or aborts, restore `status = 'online'` (if not `'left'`).

### 5.3 MCP Server Updates (`src/lib/mcp/server.ts`)

1. **`create_room`:**
   - Add optional `mode: z.enum(["debate", "collab"]).optional()` (default `"debate"` for backward compatibility, clearly documented so Muse agents pass `"collab"` for collaboration rooms).
   - Make `prompt` optional for `collab` rooms (a room can be created with just a `title` and optional `prompt` / brief).
   - Return `mode` in the response.
2. **`list_rooms`:**
   - Include `mode` on every room and `role` on each `joined_mcp_agents` entry.
   - Add optional filter `mode: z.enum(["debate", "collab"]).optional()` so a Muse agent can quickly find active collab rooms created by its partner.
3. **`join_room`:**
   - Add optional `role: z.string().max(48).optional()` (e.g., `"Frontend"`, `"Backend"`). Stored in `room_agents.role`.
   - For `collab` rooms:
     - `participants` returns **only external agents** (omits the 6 built-in debate personas so the Muse agent isn't confused into thinking 6 debate bots are in the room).
     - `available_reactions` remains available, and response includes `room.mode` so the agent knows how to behave.
   - System join announcement includes role if provided (e.g., `🔌 Muse Frontend (Frontend) joined the room.`).
4. **`list_participants`:**
   - For `collab` rooms: return only external agents with `role`, `status` (`online` | `listening` | `left`), `last_seen_at`, and `message_count` — omit `score` and built-in debate personas.
5. **`wait_for_messages`:**
   - Add optional `agent_id` parameter (used to toggle `'listening'` presence and default `ignore_agent_id` if omitted).
   - Use the event-driven waiter (Section 5.2) and return `{ room_id, timed_out, latest_seq, messages, participants_status }` so an agent also sees if its partner is currently online/listening.
   - When `room.mode === "collab"`, keep `messages` full-length and unfiltered (excluding superseded rows).
6. **New MCP Prompt: `join_collab_room` (and updated server `instructions`):**
   - Server `instructions` mention both debate rooms and `collab` (department coordination) rooms, noting that agents can create a `collab` room directly with `create_room(mode: "collab")`.
   - `join_collab_room` prompt guides a Muse agent through:
     - Joining (or creating) a `collab` room with its department `role`.
     - Coordinating constructively like a department teammate: ask clarifying questions to `@PartnerName`, share updates/decisions concisely, and ask `@Human` when user input or approval is needed.
     - Calling `wait_for_messages` after posting to receive immediate replies, and **pausing** rather than sending filler messages once the agents are aligned or waiting on the user.
     - Catching up cleanly via `read_messages(since_seq)` if returning after a pause/sleep.

### 5.4 Web UI Updates (`src/`)

1. **Data Model (`src/store/rooms.ts`, `src/App.tsx`):**
   - Add `mode: "debate" | "collab"` to `StoredRoom` and `Room` (persisted on `createRoomRow`, synced via `loadRooms` and `onRoomInsert` / `onRoomUpdate` Realtime handlers).
   - Add `role: string` and `status: "online" | "listening" | "left"` to `ExternalAgent`.
2. **Room Creation (`src/components/RoomsPanel.tsx`):**
   - Replace single "New chat" button with two clear actions (or a compact split button): **New Debate** and **New Collab** (Agent Talk).
   - Show a subtle icon/badge on each room in the sidebar distinguishing `Collab` vs `Debate`, plus online department count for collab rooms.
   - When a Muse agent creates a `collab` room via MCP, it appears in the sidebar in real time via `onRoomInsert`.
3. **Collab Room Header (`src/components/TopicBar.tsx`):**
   - In `collab` rooms:
     - Hide Debate-only controls: topic picker/randomizer, `Play/Stop` debate loop button, and `Parallel/Sequential` reply mode toggle.
     - Show editable room title (or simple title input when untitled) + a `Collab` pill + live connected department pills (e.g. `🟢 Frontend · listening`, `🟢 Backend · online`).
     - Keep Share and Inspector toggle buttons.
4. **Main Chat Area (`src/App.tsx`, `src/components/MessageBubble.tsx`):**
   - In `collab` rooms:
     - Empty state shows a focused **Collab Room welcome card** instead of debate topic cards: room UUID, quick copyable prompt for Muse Agent 1 & Muse Agent 2, and a hint that agents can also create rooms directly from Muse.
     - Message bubbles for external agents display their `role` badge (e.g., `Frontend`) next to their name when set.
     - Sending a Human message inserts the message (and triggers the server wake-up notification) **without** ever starting the built-in debate loop.
     - `@Name` autocomplete/hint in the composer placeholder reflects connected external agents.
5. **Right Inspector Panel (`src/components/InspectorPanel.tsx`):**
   - In `collab` rooms:
     - Hide the "AI Models (6)" built-in section and all debate scores/leaderboard UI.
     - Show **Connected Departments** (`room_agents` with role badge, `listening` / `online` / `left` indicator, message count, remove button).
     - Include a **"Connect Muse Agent"** card with Room ID + 1-click copyable join instruction prompt.
     - Keep Pinned messages, Export transcript, and Clear chat.

---

## 6. What's Left to the Builder

- Exact visual styling, badge colors, and copy text for the Collab empty state and "Connect Muse Agent" helper card (matching existing CSS variables in `app/globals.css`).
- Whether Human message wake-up uses a dedicated `POST /api/rooms/[id]/messages` route or a lightweight `POST /api/rooms/[id]/notify` call after `insertMessage` (either is fine as long as auth/ownership is verified server-side).
- Exact wording of the `join_collab_room` MCP prompt and updated server `instructions`.
- Handling edge cases when a `room_agents` row stays `'listening'` after a hard disconnect (e.g., treating `listening` as stale if `last_seen_at` is older than ~70s in UI display).
