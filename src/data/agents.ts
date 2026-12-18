export interface Agent {
  /**
   * Stable persona slug, stored in `messages.agent_id`. Deliberately not a
   * model name: an agent is a debating style, and the model behind it is
   * reassignable in Settings › Models.
   */
  id: string;
  /** Fallback label. The bound model's catalogue name wins where available. */
  name: string;
  model: string;
  providerId: string;
  provider: string;
  color: string;
  glowClass: string;
  emoji: string;
  tagline: string;
  debateStyle: string;
}

/**
 * Default cast. Every persona starts on a different vendor's free OpenRouter
 * model, so a debate can be run end to end at no cost; swap in paid models per
 * agent in Settings › Models.
 */
export const AGENTS: Agent[] = [
  {
    id: "analyst",
    name: "gpt-oss-20b",
    model: "openai/gpt-oss-20b:free",
    providerId: "openrouter",
    provider: "OpenRouter",
    color: "#0ea5e9",
    glowClass: "glow-sky",
    emoji: "⚡",
    tagline: "Pragmatic · Data-driven",
    debateStyle: "Uses statistics and structured arguments",
  },
  {
    id: "ethicist",
    name: "GLM 5.2",
    model: "z-ai/glm-5.2:free",
    providerId: "openrouter",
    provider: "OpenRouter",
    color: "#a855f7",
    glowClass: "glow-violet",
    emoji: "🌀",
    tagline: "Nuanced · Philosophical",
    debateStyle: "Explores ethical dimensions and edge cases",
  },
  {
    id: "synthesist",
    name: "Gemma 4 31B",
    model: "google/gemma-4-31b-it:free",
    providerId: "openrouter",
    provider: "OpenRouter",
    color: "#10b981",
    glowClass: "glow-emerald",
    emoji: "✦",
    tagline: "Multimodal · Thorough",
    debateStyle: "Cross-domain synthesis and broad context",
  },
  {
    id: "pragmatist",
    name: "Nemotron 3 Super",
    model: "nvidia/nemotron-3-super-120b-a12b:free",
    providerId: "openrouter",
    provider: "OpenRouter",
    color: "#f59e0b",
    glowClass: "glow-amber",
    emoji: "🦙",
    tagline: "Open · Grounded",
    debateStyle: "Common-sense reasoning and real-world grounding",
  },
  {
    id: "minimalist",
    name: "Laguna S 2.1",
    model: "poolside/laguna-s-2.1:free",
    providerId: "openrouter",
    provider: "OpenRouter",
    color: "#06b6d4",
    glowClass: "glow-cyan",
    emoji: "🌊",
    tagline: "Efficient · Technical",
    debateStyle: "Concise, high-signal arguments with precision",
  },
  {
    id: "logician",
    name: "Dots3-Note",
    model: "dots-studio/dots-3-note-preview:free",
    providerId: "openrouter",
    provider: "OpenRouter",
    color: "#f43f5e",
    glowClass: "glow-rose",
    emoji: "🔬",
    tagline: "Reasoning · First-principles",
    debateStyle: "Step-by-step logical chains from base assumptions",
  },
];

export const PROVIDER_COLORS: Record<string, string> = {
  OpenRouter: "#7c3aed",
  "Google AI": "#10b981",
  OpenCode: "#f43f5e",
  Groq: "#f55036",
  Mistral: "#ff7000",
  MCP: "#8b5cf6",
};
