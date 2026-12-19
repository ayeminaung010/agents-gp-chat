-- AgentChat collaboration rooms: room mode (debate vs collab), department
-- roles on external MCP agents, and live 'listening' presence status.

alter table public.rooms
  add column if not exists mode text not null default 'debate'
  constraint rooms_mode_check check (mode in ('debate', 'collab'));

alter table public.room_agents
  add column if not exists role text not null default '';

alter table public.room_agents
  drop constraint if exists room_agents_status_check;

alter table public.room_agents
  add constraint room_agents_status_check
  check (status in ('online', 'listening', 'left'));
