import type { HarnessId } from "../types.js";

/** A turn that ended because the CLI ran into its own usage, quota or rate limit. */
export interface UsageLimitHit {
  harness: HarnessId;
  /** The CLI's own words, trimmed. */
  message: string;
  /** When the CLI says the limit resets, as it wrote it (e.g. "3:10pm (Asia/Seoul)"). */
  resetsHint?: string;
}

// Each pattern comes from a message the CLI really prints; see tests/stress-edge.test.ts STRESS 15.
const LIMIT_PATTERNS: RegExp[] = [
  // Claude Code: "You've hit your session limit · resets 3:10pm (Asia/Seoul)",
  // "You've hit your 5-hour limit · …", "You've hit your Fable limit · …", "You've hit your limit · …".
  // Codex: "You’ve hit your usage limit. …", "You hit your spend cap set in your workspace."
  /\bhit your\b[^.·\n]{0,40}?\b(?:limit|cap)\b/i,
  // Older Claude Code: "Claude AI usage limit reached|1749924000"; AGY: "5-hour usage limit reached";
  // OpenAI-style providers behind Hermes: "weekly usage limit exceeded".
  /\busage limit (?:reached|exceeded)\b/i,
  // AGY: "You have exhausted your quota on this model.", "exhausted your capacity".
  /\bexhausted your (?:quota|capacity)\b/i,
  // Gemini / AGY: RESOURCE_EXHAUSTED, NON_RETRYABLE_QUOTA_EXCEEDED.
  /\bRESOURCE_EXHAUSTED\b/,
  /QUOTA_EXCEEDED/,
  // Codex: "Quota exceeded. Check your plan and billing details."; "rate limit exceeded: …".
  /\bquota exceeded\b/i,
  /\brate limit exceeded\b/i,
  // Codex: "Your API key has reached its spend limit."
  /\breached its spend limit\b/i,
  // Codex: "exceeded retry limit, last status: 429 Too Many Requests".
  /\blast status: 429\b/i,
  // OpenAI-compatible APIs (Hermes providers, proxies): insufficient_quota, "Error code: 429".
  /\binsufficient_quota\b/i,
  /\b(?:error code|status(?: code)?|api error):? 429\b/i,
  /\b429 Too Many Requests\b/i,
  // AGY with an empty Gemini Enterprise wallet.
  /\bprepaid balance is insufficient\b/i,
];

const RESET_PATTERNS: RegExp[] = [
  /\bresets (?:at |in |on )?([^.\n·]+?)(?:\.\s|\.$|$|\n| ·)/i,
  /\btry again (?:at|in|after) ([^.\n]+?)(?:\.\s|\.$|$|\n)/i,
];

export function isUsageLimitText(text: string | null | undefined): boolean {
  if (!text) return false;
  return LIMIT_PATTERNS.some((re) => re.test(text));
}

/**
 * Reads a turn's error text and says whether it was the CLI's usage limit.
 * Only error text is read, never a normal reply, so an answer that talks about
 * rate limits is not mistaken for one.
 */
export function detectUsageLimit(
  harness: HarnessId,
  errorText: string | null | undefined,
  opts: { flagged?: boolean } = {}
): UsageLimitHit | null {
  const text = (errorText ?? "").trim();
  if (!text) return null;
  if (!opts.flagged && !isUsageLimitText(text)) return null;
  // Old Claude format carries an epoch after a pipe: "Claude AI usage limit reached|1749924000".
  const piped = /usage limit reached\|(\d{9,11})/i.exec(text);
  let resetsHint: string | undefined;
  if (piped) {
    resetsHint = new Date(Number(piped[1]) * 1000).toLocaleString();
  } else {
    for (const re of RESET_PATTERNS) {
      const m = re.exec(text);
      if (m?.[1]) {
        resetsHint = m[1].trim();
        break;
      }
    }
  }
  const message = text.length > 400 ? `${text.slice(0, 400)}…` : text;
  return { harness, message, ...(resetsHint ? { resetsHint } : {}) };
}
