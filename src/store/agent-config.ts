"use client";

import { AGENTS } from "../data/agents";
import { supabaseBrowser } from "../lib/supabase/client";

/** Which provider + model each agent speaks through, and whether it's in the chat. */
export interface AgentBinding {
  providerId: string;
  model: string;
  /** False removes this agent from group chats until re-enabled. Defaults to true. */
  enabled?: boolean;
}

// Mirrors the profile row so the UI can paint before the fetch resolves.
const CACHE_KEY = "agentchat_agent_bindings";

export function defaultBindings(): Record<string, AgentBinding> {
  return Object.fromEntries(
    AGENTS.map((a) => [a.id, { providerId: a.providerId, model: a.model, enabled: true }])
  );
}

/**
 * Merges saved bindings over the defaults. Only known agents survive, and each
 * field falls back to its default so a partial entry can't leave an agent
 * without a model.
 */
function merge(saved: Record<string, Partial<AgentBinding>> | null): Record<string, AgentBinding> {
  const bindings = defaultBindings();
  if (!saved) return bindings;
  for (const id of Object.keys(bindings)) {
    const entry = saved[id];
    if (!entry) continue;
    bindings[id] = {
      providerId: entry.providerId || bindings[id].providerId,
      model: entry.model || bindings[id].model,
      enabled: entry.enabled !== false,
    };
  }
  return bindings;
}

/** Cached bindings, for the first paint. Always followed by `fetchBindings`. */
export function loadBindings(): Record<string, AgentBinding> {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return merge(raw ? JSON.parse(raw) : null);
  } catch {
    return defaultBindings();
  }
}

/** The authoritative bindings, from the signed-in user's profile. */
export async function fetchBindings(): Promise<Record<string, AgentBinding>> {
  try {
    const supabase = supabaseBrowser();
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user) return loadBindings();

    const { data } = await supabase
      .from("profiles")
      .select("agent_bindings")
      .eq("id", auth.user.id)
      .maybeSingle();

    const bindings = merge(data?.agent_bindings ?? null);
    cache(bindings);
    return bindings;
  } catch {
    return loadBindings();
  }
}

function cache(bindings: Record<string, AgentBinding>) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(bindings));
  } catch {
    /* private mode or storage full — the profile row is the real record */
  }
}

/** Applies one change, writing through to the profile. */
export async function setBinding(
  agentId: string,
  updates: Partial<AgentBinding>
): Promise<Record<string, AgentBinding>> {
  const bindings = loadBindings();
  bindings[agentId] = { ...bindings[agentId], ...updates };
  cache(bindings);

  try {
    const supabase = supabaseBrowser();
    const { data: auth } = await supabase.auth.getUser();
    if (auth.user) {
      await supabase.from("profiles").update({ agent_bindings: bindings }).eq("id", auth.user.id);
    }
  } catch {
    // The cache still holds the change; the next successful write syncs it.
  }
  return bindings;
}
