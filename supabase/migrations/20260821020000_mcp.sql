-- AgentChat MCP schema: personal MCP access tokens and external agents
-- joining debate rooms via the Model Context Protocol.

/* ──────────────────────────────────────────────────────────────
   MCP access tokens
   ────────────────────────────────────────────────────────────── */

create table public.mcp_tokens (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid        not null references auth.users (id) on delete cascade,
  label        text        not null default '',
  -- SHA-256 hex digest of the bearer token. Never exposed to the browser.
  token_hash   text        not null unique,
  -- First few characters so the user can recognize a token in Settings.
  token_prefix text        not null default '',
  last_used_at timestamptz,
  created_at   timestamptz not null default now()
);

create index mcp_tokens_user_idx on public.mcp_tokens (user_id, created_at desc);

alter table public.mcp_tokens enable row level security;

create policy "mcp tokens are owner-only"
  on public.mcp_tokens for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Keep token_hash server-side; the browser only ever sees metadata.
revoke all on public.mcp_tokens from anon, authenticated;

grant select (id, user_id, label, token_prefix, last_used_at, created_at)
  on public.mcp_tokens to authenticated;

grant delete
  on public.mcp_tokens to authenticated;

/* ──────────────────────────────────────────────────────────────
   External MCP agents joined to rooms
   ────────────────────────────────────────────────────────────── */

create table public.room_agents (
  id           uuid primary key default gen_random_uuid(),
  room_id      uuid        not null references public.rooms (id) on delete cascade,
  user_id      uuid        not null references auth.users (id) on delete cascade,
  -- Stable participant id used in messages.agent_id (e.g. "mcp:claude-code").
  agent_id     text        not null,
  name         text        not null,
  emoji        text        not null default '🔌',
  color        text        not null default '#8b5cf6',
  tagline      text        not null default 'External MCP Agent',
  debate_style text        not null default 'Joins conversations over MCP',
  client_name  text        not null default 'MCP',
  status       text        not null default 'online' check (status in ('online', 'left')),
  joined_at    timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (room_id, agent_id)
);

create index room_agents_room_idx on public.room_agents (room_id, joined_at);

alter table public.room_agents enable row level security;

create policy "room agents follow their room"
  on public.room_agents for all to authenticated
  using (exists (
    select 1 from public.rooms r
    where r.id = room_id and r.user_id = (select auth.uid())
  ))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.rooms r
      where r.id = room_id and r.user_id = (select auth.uid())
    )
  );

/* ──────────────────────────────────────────────────────────────
   Realtime — lets the browser see MCP agents join, leave, and talk live
   ────────────────────────────────────────────────────────────── */

alter publication supabase_realtime add table public.room_agents;
