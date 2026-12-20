/**
 * The reaction vocabulary, shared by the hover toolbar, the agent prompt and
 * the debate score.
 *
 * It lives in its own leaf module because all three consumers need it and
 * `debate.ts` already imports `Message` from `MessageBubble` — putting it in
 * either would close an import cycle.
 */

export interface Reaction {
  emoji: string;
  /** How an agent is told to use it, and what a human sees on hover. */
  meaning: string;
  /**
   * Contribution to the debate score, per reactor.
   *
   * `❌` is deliberately negative. It is the one reaction that means "this is
   * wrong", and scoring it as approval made disagreement reward the thing it
   * disagreed with. `🤔` is half marks: it says a point was interesting enough
   * to doubt, which is not the same as landing it.
   */
  weight: number;
}

export const REACTIONS: Reaction[] = [
  { emoji: "👍", meaning: "agree", weight: 2 },
  { emoji: "🔥", meaning: "strong point", weight: 2 },
  { emoji: "🤔", meaning: "unconvinced", weight: 1 },
  { emoji: "💡", meaning: "genuine insight", weight: 2 },
  { emoji: "❌", meaning: "factually wrong", weight: -2 },
];

export const REACTION_EMOJIS: string[] = REACTIONS.map((r) => r.emoji);

/** Strips Unicode variation selectors (e.g. U+FE0F) so 👍️ matches 👍. */
export function normaliseReactionEmoji(value: string): string | null {
  const cleaned = value.trim().replace(/\uFE0F/g, "");
  return REACTION_EMOJIS.find((e) => e.replace(/\uFE0F/g, "") === cleaned) ?? null;
}

export function reactionWeight(emoji: string): number {
  const canon = normaliseReactionEmoji(emoji);
  return REACTIONS.find((r) => r.emoji === canon)?.weight ?? 0;
}

export function isReactionEmoji(value: string): boolean {
  return normaliseReactionEmoji(value) !== null;
}

/**
 * Who reacted, keyed by emoji — agent ids, or `USER_ID` for the human.
 *
 * Attribution is the point: a bare tally cannot say whether a 🔥 came from you
 * or from a rival model, and "which agents backed this argument" is the more
 * interesting half.
 */
export type Reactions = Record<string, string[]>;

/**
 * Reads both the current shape and the numeric tallies stored before
 * reactions carried attribution. A legacy count becomes that many human
 * reactions, which is accurate — agents could not react at all back then.
 */
export function normaliseReactions(raw: unknown, userId: string): Reactions {
  if (!raw || typeof raw !== "object") return {};
  const out: Reactions = {};

  for (const [emoji, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(value)) {
      const ids = value.filter((v): v is string => typeof v === "string");
      if (ids.length > 0) out[emoji] = ids;
    } else if (typeof value === "number" && value > 0) {
      out[emoji] = Array.from({ length: Math.min(value, 99) }, () => userId);
    }
  }
  return out;
}
