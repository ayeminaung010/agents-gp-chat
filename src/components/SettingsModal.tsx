"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { User, updateProfile, changePassword, logout, AVATAR_OPTIONS } from "../store/auth";
import {
  Provider,
  ProviderModel,
  fetchProviders,
  saveProviderSettings,
  saveProviderModels,
  storeApiKey,
  deleteApiKey,
  addProvider,
  deleteProvider,
  maskKey,
} from "../store/providers";
import { AGENTS } from "../data/agents";
import { AgentBinding, fetchBindings, loadBindings, setBinding } from "../store/agent-config";
import { REPLY_TOKENS } from "../lib/debate";

/**
 * Asks the server to list the models a provider actually exposes. A successful
 * listing is also the connection test — it proves the key authenticates.
 */
async function fetchLiveModels(
  provider: Provider,
  /** An unsaved key, so a new one can be verified before it is stored. */
  draftKey?: string
): Promise<
  | { ok: true; models: ProviderModel[]; verified: boolean }
  | { ok: false; error: string }
> {
  try {
    const res = await fetch("/api/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: { id: provider.id, name: provider.name, baseUrl: provider.baseUrl },
        apiKey: draftKey,
      }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) return { ok: false, error: json.error || `Request failed (${res.status})` };
    const models: ProviderModel[] = (json.models ?? []).map(
      (m: { id: string; name: string; contextWindow: number; isReasoning?: boolean; isFree?: boolean; isGated?: boolean }) => ({
        id: m.id,
        name: m.name,
        contextWindow: m.contextWindow,
        isReasoning: m.isReasoning,
        isFree: m.isFree,
        isGated: m.isGated,
        // Anything the provider serves at zero cost defaults to on, whether or
        // not the catalogue already had entries and whether or not it is
        // gated: a free model is never held back from the picker. An explicit
        // choice already made for this model still wins, so a sync never
        // re-enables something that was deliberately turned off.
        isEnabled:
          provider.models.find((existing) => existing.id === m.id)?.isEnabled ??
          (m.isFree ?? false),
      })
    );
    return { ok: true, models, verified: json.verified !== false };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not reach the provider" };
  }
}

/**
 * Actually calls a model with a one-word prompt.
 *
 * A provider listing a model is not a promise that it will serve it — OpenCode
 * advertises contributor-tier models that answer "Model is unavailable", and
 * OpenRouter free models come and go. The only reliable check is a real call.
 */
async function testModel(
  provider: Provider,
  model: string
): Promise<{ ok: true; reply: string } | { ok: false; error: string }> {
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: { id: provider.id, name: provider.name, baseUrl: provider.baseUrl },
        model,
        system: "Reply with exactly one short word.",
        messages: [{ role: "user", content: "Say hello." }],
        // Exactly the budget a real turn gets. A smaller one would let a
        // reasoning model fail the test while working fine in a debate —
        // the test must not be stricter than the thing it is testing.
        maxTokens: REPLY_TOKENS,
        temperature: 0,
      }),
    });

    if (!res.ok || !res.body) {
      const body = await res.json().catch(() => null);
      return { ok: false, error: body?.error || `Request failed (${res.status})` };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let reply = "";
    let error = "";

    outer: while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let i: number;
      while ((i = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        if (!line.trim()) continue;
        try {
          const event = JSON.parse(line);
          if (event.type === "delta") reply += event.text;
          if (event.type === "error") { error = event.message; break outer; }
          if (event.type === "done") break outer;
        } catch {
          /* partial line */
        }
      }
    }
    await reader.cancel().catch(() => {});

    if (error) return { ok: false, error };
    if (!reply.trim()) return { ok: false, error: "Answered, but with no text." };
    return { ok: true, reply: reply.trim().slice(0, 60) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not reach the provider" };
  }
}

/** The model an agent should fall back to when its provider changes. */
function defaultModelFor(provider: Provider | undefined): string {
  if (!provider || provider.models.length === 0) return "";
  const enabled = provider.models.filter((m) => m.isEnabled);
  const pool = (enabled.length > 0 ? enabled : provider.models).filter((m) => !m.isGated);
  if (pool.length === 0) return "";
  return (pool.find((m) => m.isFree) ?? pool[0]).id;
}

function formatContext(tokens: number): string {
  if (!tokens) return "";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M ctx`;
  return `${Math.round(tokens / 1000)}k ctx`;
}

interface SettingsModalProps {
  user: User;
  onClose: () => void;
  onLogout: () => void;
  onUserUpdate: (u: User) => void;
}

type Tab = "profile" | "providers" | "models" | "mcp" | "account";

export default function SettingsModal({ user, onClose, onLogout, onUserUpdate }: SettingsModalProps) {
  const [tab, setTab] = useState<Tab>("profile");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-4"
      style={{ background: "rgba(0,0,0,0.8)", backdropFilter: "blur(8px)" }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        // Column below md so the nav can sit on top as a tab strip; the row
        // layout returns as soon as there is width for a 200px rail.
        className="w-full h-full flex flex-col overflow-hidden rounded-none sm:h-[min(86vh,780px)] sm:rounded-2xl md:flex-row"
        style={{
          // Providers and Models both lay out a key field, a base URL, a model
          // picker and a test button on one row. At the old 780px those rows
          // wrapped into an unreadable stack, so the shell is sized to the
          // widest tab and then capped against the viewport.
          maxWidth: 1120,
          position: "relative",
          background: "var(--card)",
          border: "1px solid var(--border)",
          boxShadow: "0 0 80px rgba(0,0,0,0.6)",
        }}
      >
        {/* Left nav */}
        <div
          className="flex w-full flex-shrink-0 flex-col border-b md:w-[200px] md:min-w-[200px] md:border-b-0 md:border-r"
          style={{ background: "var(--muted)", borderColor: "var(--border)" }}
        >
          <div className="p-4 pr-12 border-b md:pr-4" style={{ borderColor: "var(--border)" }}>
            <div className="text-base font-semibold" style={{ fontFamily: "'Outfit', sans-serif", color: "var(--foreground)" }}>Settings</div>
            <div className="text-sm mt-0.5" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}>
              Manage your account
            </div>
          </div>

          <nav className="flex flex-row gap-1 overflow-x-auto scrollbar-hide p-2 md:flex-1 md:flex-col md:gap-0 md:space-y-0.5 md:overflow-x-visible">
            {([
              ["profile", "👤", "Profile"],
              ["providers", "🔌", "Providers"],
              ["models", "🤖", "Models"],
              ["mcp", "🔗", "MCP Server"],
              ["account", "🔐", "Security"],
            ] as [Tab, string, string][]).map(([t, icon, label]) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className="flex flex-shrink-0 items-center gap-2.5 whitespace-nowrap px-3 py-2.5 rounded-lg text-base text-left transition-all md:w-full"
                style={{
                  background: tab === t ? "var(--card)" : "transparent",
                  color: tab === t ? "var(--foreground)" : "var(--muted-foreground)",
                  border: "none",
                  cursor: "pointer",
                  fontFamily: "'Outfit', sans-serif",
                }}
              >
                <span style={{ fontSize: 15 }}>{icon}</span>
                {label}
              </button>
            ))}
          </nav>

          <div className="hidden p-3 border-t md:block" style={{ borderColor: "var(--border)" }}>
            <button
              onClick={() => { onLogout(); onClose(); }}
              className="w-full rounded-lg py-2 text-sm font-medium transition-all hover:opacity-80"
              style={{ background: "#f43f5e18", color: "#f43f5e", border: "1px solid #f43f5e30", cursor: "pointer", fontFamily: "'Outfit', sans-serif" }}
            >
              Sign Out
            </button>
          </div>
        </div>

        {/* Right content */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {tab === "profile" && <ProfileTab user={user} onUserUpdate={onUserUpdate} />}
          {tab === "providers" && <ProvidersTab />}
          {tab === "models" && <ModelsTab />}
          {tab === "mcp" && <McpTab />}
          {tab === "account" && <SecurityTab user={user} />}

          {/* The rail's sign-out is hidden below md, so the tab strip layout
              needs its own. */}
          <div className="px-4 pb-6 sm:px-6 md:hidden">
            <button
              onClick={() => { onLogout(); onClose(); }}
              className="w-full rounded-lg py-2.5 text-sm font-medium transition-all hover:opacity-80"
              style={{ background: "#f43f5e18", color: "#f43f5e", border: "1px solid #f43f5e30", cursor: "pointer", fontFamily: "'Outfit', sans-serif" }}
            >
              Sign Out
            </button>
          </div>
        </div>

        {/* Close button */}
        <button
          onClick={onClose}
          className="absolute top-3 right-3 z-20 rounded-lg w-8 h-8 flex items-center justify-center transition-all hover:opacity-70"
          style={{ background: "var(--muted)", border: "1px solid var(--border)", color: "var(--muted-foreground)", cursor: "pointer" }}
        >
          ✕
        </button>
      </div>
    </div>
  );
}

/* ── Profile Tab ── */
function ProfileTab({ user, onUserUpdate }: { user: User; onUserUpdate: (u: User) => void }) {
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [avatar, setAvatar] = useState(user.avatar);
  const [msg, setMsg] = useState("");
  const [saving, setSaving] = useState(false);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMsg("");
    const res = await updateProfile(user.id, { name, email, avatar });
    setSaving(false);
    if (!res.ok) { setMsg(res.error); return; }
    onUserUpdate({ ...user, name, email, avatar });
    setMsg("Profile saved.");
  }

  return (
    <div className="p-4 sm:p-6">
      <h2 className="text-lg font-bold mb-5" style={{ fontFamily: "'Fraunces', serif", color: "var(--foreground)" }}>
        Profile
      </h2>
      <form onSubmit={handleSave} className="space-y-4 max-w-md">
        <div>
          <label className="text-sm block mb-2" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}>AVATAR</label>
          <div className="flex gap-1.5 flex-wrap mb-1">
            {AVATAR_OPTIONS.map((a) => (
              <button
                key={a}
                type="button"
                onClick={() => setAvatar(a)}
                className="rounded-lg text-xl transition-all"
                style={{ width: 42, height: 42, background: avatar === a ? "var(--primary)" : "var(--muted)", border: avatar === a ? "2px solid var(--primary)" : "2px solid transparent", cursor: "pointer" }}
              >
                {a}
              </button>
            ))}
          </div>
        </div>

        <Field label="NAME">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className="w-full rounded-lg px-3 py-2.5 text-base outline-none"
            style={{ background: "var(--muted)", border: "1px solid var(--border)", color: "var(--foreground)", fontFamily: "'Outfit', sans-serif" }}
          />
        </Field>

        <Field label="EMAIL">
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="w-full rounded-lg px-3 py-2.5 text-base outline-none"
            style={{ background: "var(--muted)", border: "1px solid var(--border)", color: "var(--foreground)", fontFamily: "'Outfit', sans-serif" }}
          />
        </Field>

        {msg && (
          <div className="rounded-lg px-3 py-2 text-sm" style={{ background: msg.includes("saved") ? "#10b98118" : "#f43f5e18", color: msg.includes("saved") ? "#10b981" : "#f43f5e", fontFamily: "'Outfit', sans-serif" }}>
            {msg}
          </div>
        )}

        <div className="flex items-center gap-3 pt-1">
          <button
            type="submit"
            disabled={saving}
            className="rounded-xl px-6 py-2 text-base font-medium transition-all"
            style={{ background: "var(--primary)", color: "#fff", border: "none", cursor: "pointer", fontFamily: "'Outfit', sans-serif" }}
          >
            {saving ? "Saving…" : "Save Changes"}
          </button>
          <span className="text-sm" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}>
            Plan: <span style={{ color: "var(--accent)" }}>{user.plan.toUpperCase()}</span>
          </span>
        </div>
      </form>
    </div>
  );
}

/* ── Providers Tab ── */
function ProvidersTab() {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [loading, setLoading] = useState(true);
  const [editId, setEditId] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [testStatus, setTestStatus] = useState<Record<string, "idle" | "testing" | "ok" | "fail">>({});
  const [testError, setTestError] = useState<Record<string, string>>({});

  const reload = useCallback(async () => {
    setProviders(await fetchProviders());
    setLoading(false);
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  async function toggleEnabled(p: Provider) {
    const next = { ...p, isEnabled: !p.isEnabled };
    setProviders((list) => list.map((x) => (x.id === p.id ? next : x)));
    await saveProviderSettings(next);
  }

  async function saveBaseUrl(p: Provider, baseUrl: string) {
    const next = { ...p, baseUrl };
    setProviders((list) => list.map((x) => (x.id === p.id ? next : x)));
    await saveProviderSettings(next);
  }

  /** Sends the typed key to the server, which encrypts it into Vault. */
  async function saveKey(p: Provider) {
    const draft = (keyDrafts[p.id] ?? "").trim();
    if (!draft) return;
    setTestStatus((s) => ({ ...s, [p.id]: "testing" }));
    setTestError((s) => ({ ...s, [p.id]: "" }));

    const result = await storeApiKey(p.id, draft, p.baseUrl, p.name);
    if (!result.ok) {
      setTestStatus((s) => ({ ...s, [p.id]: "fail" }));
      setTestError((s) => ({ ...s, [p.id]: result.error }));
      return;
    }
    // The plaintext is no longer needed anywhere in the browser.
    setKeyDrafts((d) => ({ ...d, [p.id]: "" }));
    setTestStatus((s) => ({ ...s, [p.id]: "idle" }));
    setTestError((s) => ({ ...s, [p.id]: "Key saved to Supabase Vault." }));
    await reload();
  }

  async function removeKey(p: Provider) {
    await deleteApiKey(p.id);
    setTestStatus((s) => ({ ...s, [p.id]: "idle" }));
    setTestError((s) => ({ ...s, [p.id]: "" }));
    await reload();
  }

  async function handleDelete(id: string) {
    await deleteProvider(id);
    await reload();
  }

  /**
   * Really calls the provider. Tests the untyped-but-unsaved draft key when
   * there is one, otherwise the key already in Vault. On success the model
   * list is refreshed from the response.
   */
  async function testConnection(p: Provider) {
    setTestStatus((s) => ({ ...s, [p.id]: "testing" }));
    setTestError((s) => ({ ...s, [p.id]: "" }));

    const draft = (keyDrafts[p.id] ?? "").trim();
    const result = await fetchLiveModels(p, draft || undefined);
    if (!result.ok) {
      setTestStatus((s) => ({ ...s, [p.id]: "fail" }));
      setTestError((s) => ({ ...s, [p.id]: result.error }));
      return;
    }

    setTestStatus((s) => ({ ...s, [p.id]: "ok" }));
    setTestError((s) => ({
      ...s,
      [p.id]: result.verified
        ? `${result.models.length} models available`
        : `${result.models.length} models available — this provider lists them publicly, so the key itself is only checked on first use`,
    }));
    if (result.models.length > 0) {
      await saveProviderModels(p.id, result.models, p);
      await reload();
    }
  }

  if (loading) {
    return (
      <div className="p-6 text-base" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>
        Loading providers…
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6">
      <div className="flex items-center justify-between mb-2 pr-10">
        <h2 className="text-lg font-bold" style={{ fontFamily: "'Fraunces', serif", color: "var(--foreground)" }}>API Providers</h2>
        <button
          onClick={() => setShowAddForm(true)}
          className="rounded-xl px-4 py-2 text-sm font-medium transition-all"
          style={{ background: "var(--primary)", color: "#fff", border: "none", cursor: "pointer", fontFamily: "'Outfit', sans-serif" }}
        >
          + Add Provider
        </button>
      </div>
      <p className="text-sm mb-5" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>
        Keys are encrypted into Supabase Vault the moment you save them. They are never sent back to the browser — only the last four characters are shown.
      </p>

      {showAddForm && (
        <AddProviderForm
          onAdd={async (input) => { await addProvider(input); await reload(); setShowAddForm(false); }}
          onCancel={() => setShowAddForm(false)}
        />
      )}

      <div className="space-y-3">
        {providers.map((p) => {
          const isEditing = editId === p.id;
          const status = testStatus[p.id];

          return (
            <div
              key={p.id}
              className="rounded-xl overflow-hidden"
              style={{ border: `1px solid ${p.isEnabled ? p.color + "40" : "var(--border)"}`, background: "var(--muted)" }}
            >
              {/* Header */}
              <div className="flex items-center gap-2 px-3 py-3 sm:gap-3 sm:px-4">
                <span className="flex-shrink-0" style={{ fontSize: 20 }}>{p.icon}</span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-base font-semibold" style={{ color: "var(--foreground)", fontFamily: "'Outfit', sans-serif" }}>{p.name}</span>
                    {p.isBuiltIn && (
                      <span className="text-sm px-1.5 py-0.5 rounded" style={{ background: "var(--secondary)", color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}>built-in</span>
                    )}
                    {p.hasKey && (
                      <span className="text-sm px-1.5 py-0.5 rounded" style={{ background: "#10b98118", color: "#10b981", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}>
                        key {maskKey(p.lastFour)}
                      </span>
                    )}
                    {!p.hasKey && p.hasServerKey && (
                      <span className="text-sm px-1.5 py-0.5 rounded" style={{ background: "var(--secondary)", color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}>server key</span>
                    )}
                    {status === "testing" && <span className="text-sm" style={{ color: "var(--muted-foreground)" }}>Testing…</span>}
                    {status === "ok" && <span className="text-sm" style={{ color: "#10b981" }}>✓ Connected</span>}
                    {status === "fail" && <span className="text-sm" style={{ color: "#f43f5e" }}>✗ Failed</span>}
                  </div>
                  <div className="text-sm mt-0.5 truncate" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}>{p.baseUrl}</div>
                </div>
                <div className="flex flex-shrink-0 items-center gap-2">
                  <Toggle value={p.isEnabled} onChange={() => toggleEnabled(p)} color={p.color} />
                  <button
                    onClick={() => setEditId(isEditing ? null : p.id)}
                    className="rounded-lg px-2 py-1.5 text-sm"
                    style={{ background: "var(--secondary)", border: "none", color: "var(--muted-foreground)", cursor: "pointer" }}
                  >
                    {isEditing ? "▲" : "▼"}
                  </button>
                </div>
              </div>

              {/* Body */}
              {isEditing && (
                <div className="px-4 pb-4 space-y-3 border-t pt-3" style={{ borderColor: "var(--border)" }}>
                  <div>
                    <label className="text-sm block mb-1" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>API Key</label>
                    <div className="flex flex-wrap gap-2">
                      <input
                        type="password"
                        autoComplete="off"
                        value={keyDrafts[p.id] ?? ""}
                        onChange={(e) => setKeyDrafts((d) => ({ ...d, [p.id]: e.target.value }))}
                        placeholder={p.hasKey ? `Stored — ${maskKey(p.lastFour)}` : "sk-..."}
                        className="flex-1 min-w-[12rem] rounded-lg px-3 py-2 outline-none"
                        style={{ background: "var(--background)", border: "1px solid var(--border)", color: "var(--foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 13 }}
                      />
                      <button
                        onClick={() => saveKey(p)}
                        disabled={!(keyDrafts[p.id] ?? "").trim()}
                        className="rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap"
                        style={{ background: "var(--primary)", color: "#fff", border: "none", cursor: (keyDrafts[p.id] ?? "").trim() ? "pointer" : "not-allowed", opacity: (keyDrafts[p.id] ?? "").trim() ? 1 : 0.5, fontFamily: "'Outfit', sans-serif" }}
                      >
                        Save key
                      </button>
                      <button
                        onClick={() => testConnection(p)}
                        disabled={status === "testing"}
                        className="rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap"
                        style={{ background: p.color + "22", color: p.color, border: `1px solid ${p.color}40`, cursor: status === "testing" ? "wait" : "pointer", fontFamily: "'Outfit', sans-serif" }}
                        title="Calls the provider and refreshes its model list"
                      >
                        {status === "testing" ? "Testing…" : "Test & sync"}
                      </button>
                    </div>
                    {testError[p.id] && (
                      <p className="text-sm mt-1" style={{ color: status === "fail" ? "#f43f5e" : "#10b981", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}>
                        {testError[p.id]}
                      </p>
                    )}
                    {p.hasKey && (
                      <button
                        onClick={() => removeKey(p)}
                        className="text-sm mt-2"
                        style={{ background: "none", border: "none", color: "#f43f5e", cursor: "pointer", fontFamily: "'Outfit', sans-serif", padding: 0 }}
                      >
                        Remove stored key
                      </button>
                    )}
                    {!p.hasKey && p.hasServerKey && (
                      <p className="text-sm mt-1" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif", fontSize: 12 }}>
                        This deployment has a server-side key for {p.name}. Save your own to use it instead.
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="text-sm block mb-1" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>Base URL</label>
                    <input
                      value={p.baseUrl}
                      onChange={(e) => setProviders((list) => list.map((x) => (x.id === p.id ? { ...x, baseUrl: e.target.value } : x)))}
                      onBlur={(e) => saveBaseUrl(p, e.target.value)}
                      className="w-full rounded-lg px-3 py-2 outline-none"
                      style={{ background: "var(--background)", border: "1px solid var(--border)", color: "var(--foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 13 }}
                    />
                  </div>

                  {!p.isBuiltIn && (
                    <button
                      onClick={() => handleDelete(p.id)}
                      className="text-sm"
                      style={{ background: "none", border: "none", color: "#f43f5e", cursor: "pointer", fontFamily: "'Outfit', sans-serif", padding: 0 }}
                    >
                      Delete provider
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ── Add Provider Form ── */
function AddProviderForm({
  onAdd,
  onCancel,
}: {
  onAdd: (input: { name: string; baseUrl: string; apiKey: string }) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");

  const ready = name.trim() && baseUrl.trim() && apiKey.trim();

  return (
    <div className="rounded-xl p-4 mb-4 space-y-3" style={{ background: "var(--muted)", border: "1px solid var(--border)" }}>
      <div className="text-base font-semibold" style={{ fontFamily: "'Outfit', sans-serif", color: "var(--foreground)" }}>New Provider</div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className="text-sm block mb-1" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>Name</label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="My Provider" className="w-full rounded-lg px-3 py-2 text-base outline-none" style={{ background: "var(--background)", border: "1px solid var(--border)", color: "var(--foreground)", fontFamily: "'Outfit', sans-serif" }} />
        </div>
        <div>
          <label className="text-sm block mb-1" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>Base URL</label>
          <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" className="w-full rounded-lg px-3 py-2 outline-none" style={{ background: "var(--background)", border: "1px solid var(--border)", color: "var(--foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 13 }} />
        </div>
      </div>
      <p className="text-sm" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif", fontSize: 12 }}>
        Any endpoint speaking the OpenAI <code>/chat/completions</code> format works.
      </p>
      <div>
        <label className="text-sm block mb-1" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>API Key</label>
        <input type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-..." className="w-full rounded-lg px-3 py-2 outline-none" style={{ background: "var(--background)", border: "1px solid var(--border)", color: "var(--foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 13 }} />
      </div>
      <div className="flex gap-2">
        <button
          onClick={() => ready && onAdd({ name: name.trim(), baseUrl: baseUrl.trim(), apiKey: apiKey.trim() })}
          disabled={!ready}
          className="rounded-xl px-5 py-2 text-sm font-medium"
          style={{ background: "var(--primary)", color: "#fff", border: "none", cursor: ready ? "pointer" : "not-allowed", opacity: ready ? 1 : 0.5, fontFamily: "'Outfit', sans-serif" }}
        >
          Add Provider
        </button>
        <button onClick={onCancel} className="rounded-xl px-5 py-2 text-sm" style={{ background: "transparent", color: "var(--muted-foreground)", border: "1px solid var(--border)", cursor: "pointer", fontFamily: "'Outfit', sans-serif" }}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/* ── Models Tab ── */
/**
 * A searchable model list.
 *
 * A raw `<select>` of a provider's catalogue is unusable once a sync pulls in
 * four hundred models, and it hides the two things that decide whether a model
 * is a good debater here: what it costs, and whether it reasons.
 */
function ModelPicker({
  provider,
  value,
  onChange,
  color,
}: {
  provider: Provider | undefined;
  value: string;
  onChange: (modelId: string) => void;
  color: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [freeOnly, setFreeOnly] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  const models = provider?.models ?? [];
  const selected = models.find((m) => m.id === value);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const hasFree = models.some((m) => m.isFree);
  const needle = query.trim().toLowerCase();
  const matches = models
    .filter((m) => (freeOnly ? m.isFree : true))
    .filter((m) => !needle || m.id.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle))
    // Enabled models first — those are the ones the user curated.
    .sort((a, b) => Number(b.isEnabled) - Number(a.isEnabled));

  return (
    <div ref={boxRef} className="relative flex-1 min-w-0">
      <button
        type="button"
        onClick={() => { setOpen((v) => !v); setQuery(""); }}
        className="w-full flex items-center gap-2 rounded-lg px-2 py-1.5 text-left outline-none"
        style={{ background: "var(--background)", border: "1px solid var(--border)", cursor: "pointer" }}
      >
        <span
          className="flex-1 min-w-0 truncate"
          style={{
            color: value ? "var(--foreground)" : "#f43f5e",
            fontFamily: "'JetBrains Mono', monospace",
            fontSize: 12,
          }}
        >
          {value || "No model selected"}
        </span>
        {selected?.isFree && <Tag text="free" color="#10b981" />}
        {selected?.isGated && <Tag text="needs opt-in" color="#f43f5e" />}
        {selected?.isReasoning && <Tag text="reasons" color="#f59e0b" />}
        <span style={{ color: "var(--muted-foreground)", fontSize: 10 }}>▾</span>
      </button>

      {open && (
        <div
          className="absolute left-0 right-0 z-10 mt-1 rounded-lg overflow-hidden"
          style={{ background: "var(--card)", border: "1px solid var(--border)", boxShadow: "0 12px 32px rgba(0,0,0,0.5)" }}
        >
          <div className="flex items-center gap-2 p-2 border-b" style={{ borderColor: "var(--border)" }}>
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${models.length} models…`}
              className="flex-1 min-w-0 rounded px-2 py-1 outline-none text-sm"
              style={{ background: "var(--background)", border: "1px solid var(--border)", color: "var(--foreground)", fontFamily: "'Outfit', sans-serif" }}
            />
            {hasFree && (
              <button
                type="button"
                onClick={() => setFreeOnly((v) => !v)}
                className="rounded px-2 py-1 text-sm whitespace-nowrap"
                style={{
                  background: freeOnly ? "#10b98122" : "transparent",
                  color: freeOnly ? "#10b981" : "var(--muted-foreground)",
                  border: `1px solid ${freeOnly ? "#10b98140" : "var(--border)"}`,
                  cursor: "pointer",
                  fontFamily: "'JetBrains Mono', monospace",
                  fontSize: 11,
                }}
              >
                free only
              </button>
            )}
          </div>

          <div style={{ maxHeight: 220, overflowY: "auto" }}>
            {matches.length === 0 && (
              <div className="px-3 py-3 text-sm" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>
                {models.length === 0
                  ? "No catalogue yet — sync this provider below."
                  : "Nothing matches that search."}
              </div>
            )}
            {matches.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => { onChange(m.id); setOpen(false); }}
                className="w-full text-left px-3 py-2 flex items-center gap-2"
                style={{
                  background: m.id === value ? `${color}18` : "transparent",
                  border: "none",
                  borderBottom: "1px solid var(--border)",
                  cursor: "pointer",
                }}
              >
                <div className="flex-1 min-w-0">
                  <div className="truncate text-sm" style={{ color: "var(--foreground)", fontFamily: "'Outfit', sans-serif" }}>
                    {m.name}
                  </div>
                  <div className="truncate" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}>
                    {[formatContext(m.contextWindow), m.id].filter(Boolean).join(" · ")}
                  </div>
                </div>
                {m.isFree && <Tag text="free" color="#10b981" />}
                {m.isGated && <Tag text="needs opt-in" color="#f43f5e" />}
                {m.isReasoning && <Tag text="reasons" color="#f59e0b" />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Tag({ text, color }: { text: string; color: string }) {
  return (
    <span
      className="rounded px-1.5 flex-shrink-0"
      style={{ background: `${color}22`, color, fontFamily: "'JetBrains Mono', monospace", fontSize: 10, lineHeight: "16px" }}
    >
      {text}
    </span>
  );
}

function ModelsTab() {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [bindings, setBindings] = useState<Record<string, AgentBinding>>({});
  const [syncing, setSyncing] = useState<Record<string, boolean>>({});
  const [syncNote, setSyncNote] = useState<Record<string, { text: string; bad?: boolean }>>({});
  // agentId → the result of actually calling that agent's model.
  const [probe, setProbe] = useState<Record<string, { state: "testing" | "ok" | "fail"; text: string }>>({});
  const [testingAll, setTestingAll] = useState(false);
  const [openCatalogues, setOpenCatalogues] = useState<Record<string, boolean>>({});
  const [catalogueSearch, setCatalogueSearch] = useState<Record<string, string>>({});
  const [catalogueFilter, setCatalogueFilter] = useState<Record<string, "all" | "free" | "enabled">>({});
  const [catalogueLimit, setCatalogueLimit] = useState<Record<string, number>>({});
  const autoSynced = useRef<Set<string>>(new Set());

  useEffect(() => {
    fetchProviders().then(setProviders);
    setBindings(loadBindings());
    fetchBindings().then(setBindings);
  }, []);

  /** Optimistic locally, then persisted to the user's Supabase row. */
  const persist = useCallback(async (provider: Provider, models: ProviderModel[]) => {
    setProviders((list) => list.map((p) => (p.id === provider.id ? { ...p, models } : p)));
    await saveProviderModels(provider.id, models, provider);
  }, []);

  /** Replaces a provider's model list with what its API reports right now. */
  const syncModels = useCallback(
    async (provider: Provider) => {
      setSyncing((s) => ({ ...s, [provider.id]: true }));
      setSyncNote((s) => ({ ...s, [provider.id]: { text: "" } }));

      const result = await fetchLiveModels(provider);
      setSyncing((s) => ({ ...s, [provider.id]: false }));

      if (!result.ok) {
        setSyncNote((s) => ({ ...s, [provider.id]: { text: result.error, bad: true } }));
        return;
      }
      setSyncNote((s) => ({
        ...s,
        [provider.id]: {
          text: result.verified
            ? `Synced ${result.models.length} models · key verified`
            : `Synced ${result.models.length} models · this provider lists models publicly, so the key is only checked on first use`,
        },
      }));
      if (result.models.length > 0) await persist(provider, result.models);
    },
    [persist]
  );

  // A provider with a key but no synced catalogue is the state that leaves the
  // picker empty, so fill it in once without making the user find the button.
  useEffect(() => {
    for (const p of providers) {
      if (!p.isEnabled) continue;
      if (!p.hasKey && !p.hasServerKey) continue;
      if (autoSynced.current.has(p.id)) continue;
      autoSynced.current.add(p.id);
      void syncModels(p);
    }
  }, [providers, syncModels]);

  function toggleModel(provider: Provider, modelId: string) {
    void persist(
      provider,
      provider.models.map((m) => (m.id === modelId ? { ...m, isEnabled: !m.isEnabled } : m))
    );
  }

  async function rebind(agentId: string, updates: Partial<AgentBinding>) {
    setBindings(await setBinding(agentId, updates));
    // The old result describes the old model, so it must not linger.
    setProbe((p) => { const next = { ...p }; delete next[agentId]; return next; });
  }

  async function runProbe(agentId: string, provider: Provider | undefined, model: string) {
    if (!provider || !model) return;
    setProbe((p) => ({ ...p, [agentId]: { state: "testing", text: "" } }));
    const result = await testModel(provider, model);
    setProbe((p) => ({
      ...p,
      [agentId]: result.ok
        ? { state: "ok", text: `replied "${result.reply}"` }
        : { state: "fail", text: result.error },
    }));
  }

  /** Sequential, not parallel — six simultaneous calls trip free-tier limits. */
  async function probeAll() {
    setTestingAll(true);
    for (const agent of AGENTS) {
      const binding = bindings[agent.id] ?? { providerId: agent.providerId, model: agent.model, enabled: true };
      if (binding.enabled === false) continue;
      await runProbe(agent.id, providers.find((p) => p.id === binding.providerId), binding.model);
    }
    setTestingAll(false);
  }

  /**
   * Switching provider must switch the model too. Carrying an OpenRouter model
   * id over to Google leaves a binding that can only fail at debate time.
   */
  async function rebindProvider(agentId: string, providerId: string) {
    const target = providers.find((p) => p.id === providerId);
    await rebind(agentId, { providerId, model: defaultModelFor(target) });
  }

  // Two active agents pointed at the same model share a name in the transcript,
  // which makes "@Name" addressing ambiguous. Worth flagging where it is set.
  const modelUse = new Map<string, number>();
  let enabledCount = 0;
  for (const agent of AGENTS) {
    const binding = bindings[agent.id];
    if (binding?.enabled === false) continue;
    enabledCount++;
    if (binding?.model) modelUse.set(binding.model, (modelUse.get(binding.model) ?? 0) + 1);
  }

  return (
    <div className="p-4 sm:p-6">
      <h2 className="text-lg font-bold mb-2" style={{ fontFamily: "'Fraunces', serif", color: "var(--foreground)" }}>Models</h2>
      <p className="text-sm mb-5" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>
        Choose which agents participate in group chats and which model each uses. Toggle an agent off to remove it from the chat.
      </p>

      {/* Per-agent wiring */}
      <div className="mb-7">
        <div className="flex items-center gap-2 mb-3">
          <div className="text-sm font-semibold uppercase tracking-widest" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}>
            Agent Assignments ({enabledCount}/{AGENTS.length} in chat)
          </div>
          <button
            onClick={() => void probeAll()}
            disabled={testingAll || enabledCount === 0}
            className="ml-auto rounded-lg px-2.5 py-1 text-sm font-medium"
            style={{ background: "var(--muted)", color: "var(--foreground)", border: "1px solid var(--border)", cursor: testingAll ? "wait" : "pointer", fontFamily: "'Outfit', sans-serif", fontSize: 12, opacity: enabledCount === 0 ? 0.5 : 1 }}
          >
            {testingAll ? "Testing…" : "Test active models"}
          </button>
        </div>
        <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(400px, 1fr))" }}>
          {AGENTS.map((agent) => {
            const binding = bindings[agent.id] ?? { providerId: agent.providerId, model: agent.model, enabled: true };
            const isEnabled = binding.enabled !== false;
            const provider = providers.find((p) => p.id === binding.providerId);
            const bound = provider?.models.find((m) => m.id === binding.model);
            const known = bound !== undefined;
            const duplicated = isEnabled && (modelUse.get(binding.model) ?? 0) > 1;
            const result = probe[agent.id];

            // The label an agent will actually speak under, so what is chosen
            // here matches what appears in the transcript.
            const speaking =
              bound?.name ??
              binding.model.split("/").pop()?.replace(/:free$/, "") ??
              agent.name;

            return (
              <div
                key={agent.id}
                className="rounded-lg px-3 py-2.5 transition-opacity"
                style={{ background: "var(--muted)", opacity: isEnabled ? 1 : 0.58 }}
              >
                <div className="flex items-center gap-2 mb-2">
                  <span style={{ fontSize: 15 }}>{agent.emoji}</span>
                  <span className="text-base font-medium truncate" style={{ color: isEnabled ? agent.color : "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>
                    {speaking}
                  </span>
                  <span className="text-sm truncate flex-1" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif", fontSize: 12 }}>
                    · {agent.tagline}
                  </span>
                  <button
                    type="button"
                    onClick={() => void rebind(agent.id, { enabled: !isEnabled })}
                    className="rounded-md px-2 py-0.5 text-xs font-medium flex-shrink-0 cursor-pointer"
                    style={{
                      background: isEnabled ? "transparent" : "var(--primary)",
                      color: isEnabled ? "var(--destructive, #dc2626)" : "var(--primary-foreground, #fff)",
                      border: isEnabled ? "1px solid var(--border)" : "none",
                    }}
                  >
                    {isEnabled ? "Remove" : "+ Add back"}
                  </button>
                </div>

                {isEnabled ? (
                  <>
                    <div className="flex flex-wrap gap-2">
                      <select
                        value={binding.providerId}
                        onChange={(e) => void rebindProvider(agent.id, e.target.value)}
                        className="rounded-lg px-2 py-1.5 text-sm outline-none"
                        style={{ background: "var(--background)", border: "1px solid var(--border)", color: "var(--foreground)", fontFamily: "'Outfit', sans-serif" }}
                      >
                        {providers.map((p) => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                      <ModelPicker
                        provider={provider}
                        value={binding.model}
                        color={agent.color}
                        onChange={(modelId) => void rebind(agent.id, { model: modelId })}
                      />
                      <button
                        onClick={() => void runProbe(agent.id, provider, binding.model)}
                        disabled={!provider || !binding.model || result?.state === "testing"}
                        title="Send this model a one-word prompt and report what happens"
                        className="rounded-lg px-2.5 py-1.5 text-sm font-medium flex-shrink-0"
                        style={{
                          background: "var(--background)",
                          color: "var(--muted-foreground)",
                          border: "1px solid var(--border)",
                          cursor: result?.state === "testing" ? "wait" : "pointer",
                          fontFamily: "'Outfit', sans-serif",
                          fontSize: 12,
                        }}
                      >
                        {result?.state === "testing" ? "Testing…" : "Test"}
                      </button>
                    </div>

                    {provider && !provider.hasKey && !provider.hasServerKey && (
                      <Hint bad>No API key for {provider.name} — add one in Settings › Providers.</Hint>
                    )}
                    {provider && !provider.isEnabled && (
                      <Hint bad>{provider.name} is switched off in Settings › Providers.</Hint>
                    )}
                    {!binding.model && <Hint bad>Pick a model, or this agent cannot take a turn.</Hint>}
                    {binding.model && !known && provider && provider.models.length > 0 && (
                      <Hint bad>Not in {provider.name}&apos;s catalogue — sync below, or pick another.</Hint>
                    )}
                    {bound?.isGated && (
                      <Hint bad>
                        {provider?.name} lists this model but will refuse it until it is enabled for your
                        organisation — Mistral&apos;s Labs models are toggled at admin.mistral.ai. Pick another
                        unless you have done that.
                      </Hint>
                    )}
                    {duplicated && <Hint>Another agent uses this model, so both speak under the same name.</Hint>}
                    {result?.state === "ok" && <Hint>✓ Works — {result.text}</Hint>}
                    {result?.state === "fail" && <Hint bad>✕ {result.text}</Hint>}
                  </>
                ) : (
                  <div className="text-xs" style={{ color: "var(--muted-foreground)" }}>
                    Removed from group chats. Click &ldquo;+ Add back&rdquo; anytime to include this agent again.
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Provider catalogues — collapsed by default with search & filters so
          large 400+ model lists never flood the page. */}
      <div className="mb-3 flex items-center justify-between">
        <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace" }}>
          Provider Catalogues
        </div>
        <span className="text-xs" style={{ color: "var(--muted-foreground)" }}>
          Click a provider to browse or filter models
        </span>
      </div>

      <div className="space-y-2">
        {providers.map((p) => {
          const note = syncNote[p.id];
          const enabledCount = p.models.filter((m) => m.isEnabled).length;
          const freeCount = p.models.filter((m) => m.isFree).length;
          const isOpen = !!openCatalogues[p.id];
          const query = (catalogueSearch[p.id] ?? "").trim().toLowerCase();
          const filter = catalogueFilter[p.id] ?? "all";
          const limit = catalogueLimit[p.id] ?? 30;

          const filteredModels = isOpen
            ? p.models.filter((m) => {
                if (filter === "free" && !m.isFree) return false;
                if (filter === "enabled" && !m.isEnabled) return false;
                if (query && !m.name.toLowerCase().includes(query) && !m.id.toLowerCase().includes(query)) return false;
                return true;
              })
            : [];
          const visibleModels = filteredModels.slice(0, limit);
          const remaining = filteredModels.length - visibleModels.length;

          return (
            <div
              key={p.id}
              className="rounded-xl overflow-hidden"
              style={{ background: "var(--muted)", border: "1px solid var(--border)" }}
            >
              {/* Accordion header */}
              <div className="flex items-center gap-2.5 px-3.5 py-2.5">
                <button
                  type="button"
                  onClick={() => setOpenCatalogues((prev) => ({ ...prev, [p.id]: !prev[p.id] }))}
                  className="flex flex-1 min-w-0 items-center gap-2.5 text-left cursor-pointer"
                  style={{ background: "transparent", border: "none", padding: 0 }}
                >
                  <span
                    className="text-xs flex-shrink-0 transition-transform"
                    style={{ color: "var(--muted-foreground)", transform: isOpen ? "rotate(90deg)" : "rotate(0deg)" }}
                  >
                    ▸
                  </span>
                  <span className="text-sm font-semibold truncate" style={{ color: "var(--foreground)" }}>
                    {p.name}
                  </span>
                  <span
                    className="text-xs flex-shrink-0"
                    style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace" }}
                  >
                    {p.models.length} listed · {enabledCount} on
                    {freeCount > 0 ? ` · ${freeCount} free` : ""}
                  </span>
                  {!p.hasKey && !p.hasServerKey && <Tag text="no key" color="#f43f5e" />}
                </button>

                <button
                  type="button"
                  onClick={() => void syncModels(p)}
                  disabled={syncing[p.id]}
                  className="rounded-lg px-2.5 py-1 text-xs font-medium flex-shrink-0 cursor-pointer"
                  style={{
                    background: "var(--card)",
                    color: "var(--foreground)",
                    border: "1px solid var(--border)",
                    opacity: syncing[p.id] ? 0.6 : 1,
                  }}
                >
                  {syncing[p.id] ? "Syncing…" : "Sync"}
                </button>
              </div>

              {note?.text && (
                <div
                  className="px-3.5 pb-2 text-xs"
                  style={{ color: note.bad ? "#f43f5e" : "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace" }}
                >
                  {note.text}
                </div>
              )}

              {/* Expanded searchable, bounded catalogue */}
              {isOpen && (
                <div className="border-t p-3 space-y-2.5" style={{ borderColor: "var(--border)", background: "var(--card)" }}>
                  {p.models.length === 0 ? (
                    <div className="text-xs py-2" style={{ color: "var(--muted-foreground)" }}>
                      No models listed yet — add an API key in Settings › Providers, then click Sync.
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={catalogueSearch[p.id] ?? ""}
                          onChange={(e) => {
                            setCatalogueSearch((prev) => ({ ...prev, [p.id]: e.target.value }));
                            setCatalogueLimit((prev) => ({ ...prev, [p.id]: 30 }));
                          }}
                          placeholder={`Search ${p.models.length} models…`}
                          className="flex-1 min-w-[180px] rounded-lg px-3 py-1.5 text-xs outline-none"
                          style={{
                            background: "var(--surface, var(--muted))",
                            border: "1px solid var(--border)",
                            color: "var(--foreground)",
                          }}
                        />
                        <div className="flex items-center gap-1">
                          {(
                            [
                              ["all", `All (${p.models.length})`],
                              ["free", `Free (${freeCount})`],
                              ["enabled", `Enabled (${enabledCount})`],
                            ] as const
                          ).map(([fId, fLabel]) => (
                            <button
                              key={fId}
                              type="button"
                              onClick={() => {
                                setCatalogueFilter((prev) => ({ ...prev, [p.id]: fId }));
                                setCatalogueLimit((prev) => ({ ...prev, [p.id]: 30 }));
                              }}
                              className="rounded-md px-2 py-1 text-xs font-medium cursor-pointer"
                              style={{
                                background: filter === fId ? "var(--primary)" : "var(--muted)",
                                color: filter === fId ? "var(--primary-foreground, #fff)" : "var(--muted-foreground)",
                                border: "none",
                              }}
                            >
                              {fLabel}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="max-h-[320px] overflow-y-auto pr-1">
                        {visibleModels.length === 0 ? (
                          <div className="py-4 text-center text-xs" style={{ color: "var(--muted-foreground)" }}>
                            No models match that filter.
                          </div>
                        ) : (
                          <div className="grid gap-1.5" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))" }}>
                            {visibleModels.map((m) => (
                              <div
                                key={m.id}
                                className="flex items-center justify-between gap-3 rounded-lg px-3 py-2"
                                style={{ background: "var(--muted)" }}
                              >
                                <div className="min-w-0">
                                  <div className="text-sm truncate flex items-center gap-1.5" style={{ color: "var(--foreground)" }}>
                                    <span className="truncate font-medium">{m.name}</span>
                                    {m.isFree && <Tag text="free" color="#10b981" />}
                                    {m.isGated && <Tag text="needs opt-in" color="#f43f5e" />}
                                    {m.isReasoning && <Tag text="reasons" color="#f59e0b" />}
                                  </div>
                                  <div
                                    className="text-xs truncate"
                                    style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}
                                  >
                                    {[formatContext(m.contextWindow), m.id].filter(Boolean).join(" · ")}
                                  </div>
                                </div>
                                <Toggle value={m.isEnabled} onChange={() => toggleModel(p, m.id)} color={p.color} />
                              </div>
                            ))}
                          </div>
                        )}

                        {remaining > 0 && (
                          <button
                            type="button"
                            onClick={() => setCatalogueLimit((prev) => ({ ...prev, [p.id]: limit + 40 }))}
                            className="mt-2 w-full rounded-lg py-1.5 text-xs font-medium cursor-pointer"
                            style={{
                              background: "var(--muted)",
                              color: "var(--foreground)",
                              border: "1px solid var(--border)",
                            }}
                          >
                            Show more ({remaining} remaining)
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Hint({ children, bad }: { children: React.ReactNode; bad?: boolean }) {
  return (
    <div
      className="mt-1.5 text-sm"
      style={{ color: bad ? "#f43f5e" : "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}
    >
      {children}
    </div>
  );
}

/* ── Security Tab ── */
function SecurityTab({ user }: { user: User }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [msg, setMsg] = useState("");
  const [saving, setSaving] = useState(false);

  async function handleChange(e: React.FormEvent) {
    e.preventDefault();
    setMsg("");
    if (next !== confirm) { setMsg("New passwords do not match."); return; }
    setSaving(true);
    const res = await changePassword(user.id, current, next);
    setSaving(false);
    if (!res.ok) { setMsg(res.error); return; }
    setMsg("Password updated successfully.");
    setCurrent(""); setNext(""); setConfirm("");
  }

  return (
    <div className="p-4 sm:p-6">
      <h2 className="text-lg font-bold mb-2" style={{ fontFamily: "'Fraunces', serif", color: "var(--foreground)" }}>Security</h2>
      <div className="mb-6 rounded-xl p-4" style={{ background: "var(--muted)", border: "1px solid var(--border)" }}>
        <div className="text-sm mb-1" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}>SIGNED IN AS</div>
        <div className="flex items-center gap-2.5 mt-2">
          <span style={{ fontSize: 28 }}>{user.avatar}</span>
          <div>
            <div className="text-base font-semibold" style={{ color: "var(--foreground)", fontFamily: "'Outfit', sans-serif" }}>{user.name}</div>
            <div className="text-sm" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}>{user.email}</div>
          </div>
        </div>
        <div className="mt-3 text-sm" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}>
          Member since {new Date(user.createdAt).toLocaleDateString()}
        </div>
      </div>

      <form onSubmit={handleChange} className="space-y-3 max-w-sm">
        <div className="text-base font-semibold mb-3" style={{ fontFamily: "'Outfit', sans-serif", color: "var(--foreground)" }}>Change Password</div>
        {[
          ["Current password", current, setCurrent],
          ["New password", next, setNext],
          ["Confirm new password", confirm, setConfirm],
        ].map(([label, val, setter]) => (
          <Field key={label as string} label={(label as string).toUpperCase()}>
            <input
              type="password"
              value={val as string}
              onChange={(e) => (setter as (v: string) => void)(e.target.value)}
              placeholder={label as string}
              className="w-full rounded-lg px-3 py-2.5 text-base outline-none"
              style={{ background: "var(--muted)", border: "1px solid var(--border)", color: "var(--foreground)", fontFamily: "'Outfit', sans-serif" }}
            />
          </Field>
        ))}

        {msg && (
          <div className="rounded-lg px-3 py-2 text-sm" style={{ background: msg.includes("success") ? "#10b98118" : "#f43f5e18", color: msg.includes("success") ? "#10b981" : "#f43f5e", fontFamily: "'Outfit', sans-serif" }}>
            {msg}
          </div>
        )}

        <button
          type="submit"
          disabled={saving || !current || !next || !confirm}
          className="rounded-xl px-6 py-2 text-base font-medium transition-all"
          style={{ background: "var(--primary)", color: "#fff", border: "none", cursor: "pointer", fontFamily: "'Outfit', sans-serif" }}
        >
          {saving ? "Saving…" : "Update Password"}
        </button>
      </form>
    </div>
  );
}

/* ── MCP Server Tab ── */
interface McpTokenItem {
  id: string;
  label: string;
  token_prefix: string;
  last_used_at: string | null;
  created_at: string;
}

const MCP_TOOLS_SUMMARY = [
  ["list_rooms", "List your debate rooms and joined MCP agents"],
  ["create_room", "Create a new group conversation room"],
  ["join_room", "Join a room as an agent and get the recent transcript"],
  ["leave_room", "Mark the agent as having left a room"],
  ["read_messages", "Read messages in a room (supports since_seq)"],
  ["wait_for_messages", "Long-poll for new replies from humans and other agents"],
  ["send_message", "Post a message (supports @Name replies and [emoji @Name] reactions)"],
  ["react_to_message", "Toggle 👍 🔥 🤔 💡 ❌ reactions on a message"],
  ["list_participants", "List built-in models, MCP agents, and live scores"],
] as const;

function McpTab() {
  const [tokens, setTokens] = useState<McpTokenItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [label, setLabel] = useState("");
  const [creating, setCreating] = useState(false);
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState<"token" | "config" | "url" | null>(null);

  const endpointUrl =
    typeof window !== "undefined" ? `${window.location.origin}/api/mcp` : "http://localhost:3000/api/mcp";

  const loadTokens = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/mcp/tokens");
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || "Could not load MCP tokens");
      } else {
        setTokens(json.tokens ?? []);
      }
    } catch {
      setError("Could not reach the server");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTokens();
  }, [loadTokens]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError("");
    try {
      const res = await fetch("/api/mcp/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: label.trim() || "MCP Client" }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || "Could not create token");
      } else {
        setFreshToken(json.token);
        setLabel("");
        setTokens((prev) => [json.record, ...prev]);
      }
    } catch {
      setError("Could not create token");
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(id: string) {
    setError("");
    try {
      const res = await fetch(`/api/mcp/tokens?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setError(json.error || "Could not revoke token");
        return;
      }
      setTokens((prev) => prev.filter((t) => t.id !== id));
    } catch {
      setError("Could not revoke token");
    }
  }

  function copyText(text: string, which: "token" | "config" | "url") {
    void navigator.clipboard.writeText(text);
    setCopied(which);
    setTimeout(() => setCopied((c) => (c === which ? null : c)), 1800);
  }

  const mcpConfigJson = JSON.stringify(
    {
      mcpServers: {
        agentchat: {
          type: "http",
          url: endpointUrl,
          headers: {
            Authorization: `Bearer ${freshToken ?? "<YOUR_AGENTCHAT_MCP_TOKEN>"}`,
          },
        },
      },
    },
    null,
    2
  );

  return (
    <div className="p-4 sm:p-6 space-y-6">
      <div>
        <h2 className="text-lg font-bold mb-1" style={{ fontFamily: "'Fraunces', serif", color: "var(--foreground)" }}>
          MCP Server
        </h2>
        <p className="text-sm leading-relaxed" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>
          Connect external AI agents (Claude Code, Cursor, Antigravity, Codex, or any Streamable HTTP MCP client) so they can join your group chats, read live messages, reply with <code>@Name</code>, and react alongside built-in models.
        </p>
      </div>

      {/* Endpoint */}
      <div className="rounded-xl p-4" style={{ background: "var(--muted)", border: "1px solid var(--border)" }}>
        <div className="text-xs font-semibold uppercase tracking-wider mb-1.5" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace" }}>
          STREAMABLE HTTP ENDPOINT
        </div>
        <div className="flex items-center gap-2">
          <code
            className="flex-1 truncate rounded-lg px-3 py-2 text-sm"
            style={{ background: "var(--card)", border: "1px solid var(--border)", color: "var(--foreground)", fontFamily: "'JetBrains Mono', monospace" }}
          >
            {endpointUrl}
          </code>
          <button
            type="button"
            onClick={() => copyText(endpointUrl, "url")}
            className="rounded-lg px-3 py-2 text-sm font-medium flex-shrink-0"
            style={{ background: "var(--card)", border: "1px solid var(--border)", color: "var(--foreground)", cursor: "pointer", fontFamily: "'Outfit', sans-serif" }}
          >
            {copied === "url" ? "Copied ✓" : "Copy"}
          </button>
        </div>
      </div>

      {/* Create token */}
      <div className="rounded-xl p-4 space-y-3" style={{ background: "var(--muted)", border: "1px solid var(--border)" }}>
        <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace" }}>
          ACCESS TOKENS
        </div>
        <form onSubmit={handleCreate} className="flex flex-col gap-2 sm:flex-row">
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Token label (e.g. Claude Code, Cursor)"
            className="flex-1 rounded-lg px-3 py-2 text-sm outline-none"
            style={{ background: "var(--card)", border: "1px solid var(--border)", color: "var(--foreground)", fontFamily: "'Outfit', sans-serif" }}
          />
          <button
            type="submit"
            disabled={creating}
            className="rounded-lg px-4 py-2 text-sm font-medium flex-shrink-0"
            style={{ background: "var(--primary)", color: "#fff", border: "none", cursor: creating ? "wait" : "pointer", fontFamily: "'Outfit', sans-serif" }}
          >
            {creating ? "Generating…" : "+ Generate Token"}
          </button>
        </form>

        {error && (
          <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "#f43f5e18", color: "#f43f5e", fontFamily: "'Outfit', sans-serif" }}>
            {error}
          </div>
        )}

        {freshToken && (
          <div className="rounded-lg p-3 space-y-2" style={{ background: "#10b98114", border: "1px solid #10b98140" }}>
            <div className="text-xs font-semibold" style={{ color: "#10b981", fontFamily: "'JetBrains Mono', monospace" }}>
              NEW TOKEN — COPY NOW (SHOWN ONCE)
            </div>
            <div className="flex items-center gap-2">
              <code
                className="flex-1 truncate rounded px-2.5 py-1.5 text-xs"
                style={{ background: "var(--card)", color: "var(--foreground)", fontFamily: "'JetBrains Mono', monospace" }}
              >
                {freshToken}
              </code>
              <button
                type="button"
                onClick={() => copyText(freshToken, "token")}
                className="rounded-lg px-3 py-1.5 text-xs font-medium flex-shrink-0"
                style={{ background: "#10b981", color: "#fff", border: "none", cursor: "pointer", fontFamily: "'Outfit', sans-serif" }}
              >
                {copied === "token" ? "Copied ✓" : "Copy Token"}
              </button>
            </div>
          </div>
        )}

        {/* Token list */}
        {loading ? (
          <div className="text-sm py-2" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>
            Loading tokens…
          </div>
        ) : tokens.length === 0 ? (
          <div className="text-sm py-1" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>
            No MCP tokens yet. Generate one above to connect an external agent.
          </div>
        ) : (
          <div className="space-y-1.5">
            {tokens.map((t) => (
              <div
                key={t.id}
                className="flex items-center justify-between gap-2 rounded-lg px-3 py-2"
                style={{ background: "var(--card)", border: "1px solid var(--border)" }}
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium truncate" style={{ color: "var(--foreground)", fontFamily: "'Outfit', sans-serif" }}>
                    {t.label}
                  </div>
                  <div className="text-xs" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace" }}>
                    {t.token_prefix}•••••••• · {t.last_used_at ? `last used ${new Date(t.last_used_at).toLocaleString()}` : "never used"}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleRevoke(t.id)}
                  className="rounded-lg px-2.5 py-1 text-xs font-medium flex-shrink-0"
                  style={{ background: "#f43f5e18", color: "#f43f5e", border: "1px solid #f43f5e30", cursor: "pointer", fontFamily: "'Outfit', sans-serif" }}
                >
                  Revoke
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Client config snippet */}
      <div className="rounded-xl p-4 space-y-2" style={{ background: "var(--muted)", border: "1px solid var(--border)" }}>
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace" }}>
            MCP CLIENT CONFIG (JSON)
          </span>
          <button
            type="button"
            onClick={() => copyText(mcpConfigJson, "config")}
            className="rounded-lg px-2.5 py-1 text-xs font-medium"
            style={{ background: "var(--card)", border: "1px solid var(--border)", color: "var(--foreground)", cursor: "pointer", fontFamily: "'Outfit', sans-serif" }}
          >
            {copied === "config" ? "Copied ✓" : "Copy JSON"}
          </button>
        </div>
        <pre
          className="rounded-lg p-3 text-xs overflow-x-auto"
          style={{ background: "var(--card)", border: "1px solid var(--border)", color: "var(--foreground)", fontFamily: "'JetBrains Mono', monospace" }}
        >
          {mcpConfigJson}
        </pre>
      </div>

      {/* Available tools */}
      <div className="rounded-xl p-4 space-y-2" style={{ background: "var(--muted)", border: "1px solid var(--border)" }}>
        <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace" }}>
          EXPOSED MCP TOOLS
        </div>
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {MCP_TOOLS_SUMMARY.map(([name, desc]) => (
            <div key={name} className="rounded-lg px-3 py-2" style={{ background: "var(--card)", border: "1px solid var(--border)" }}>
              <div className="text-xs font-semibold" style={{ color: "var(--primary)", fontFamily: "'JetBrains Mono', monospace" }}>
                {name}
              </div>
              <div className="text-xs mt-0.5" style={{ color: "var(--muted-foreground)", fontFamily: "'Outfit', sans-serif" }}>
                {desc}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ── Shared helpers ── */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="text-sm block mb-1" style={{ color: "var(--muted-foreground)", fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}>
        {label}
      </label>
      {children}
    </div>
  );
}

function Toggle({ value, onChange, color }: { value: boolean; onChange: () => void; color: string }) {
  return (
    <button
      type="button"
      onClick={onChange}
      className="rounded-full transition-all flex-shrink-0"
      style={{
        width: 36,
        height: 20,
        background: value ? color : "var(--border)",
        border: "none",
        cursor: "pointer",
        position: "relative",
      }}
    >
      <span
        style={{
          position: "absolute",
          top: 2,
          left: value ? 18 : 2,
          width: 16,
          height: 16,
          borderRadius: "50%",
          background: "#fff",
          transition: "left 0.15s ease",
        }}
      />
    </button>
  );
}
