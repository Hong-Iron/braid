import type { AppLanguage, HarnessId } from "../types";

let runtimeUseCommas = true;
let runtimeCompactTokens = true;
let runtimeLanguage: AppLanguage = "en";

export function configureNumberFormatting(opts: {
  useCommas?: boolean;
  compactTokens?: boolean;
  language?: AppLanguage;
}): void {
  if (opts.useCommas !== undefined) runtimeUseCommas = opts.useCommas;
  if (opts.compactTokens !== undefined) runtimeCompactTokens = opts.compactTokens;
  if (opts.language !== undefined) runtimeLanguage = opts.language;
}

const INT_FMT = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

const DEC1_FMT = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

const DEC2_FMT = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const DEC4_FMT = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
});

function fmtNum(val: number, decimals: 0 | 1 | 2 | 4): string {
  if (!runtimeUseCommas) {
    return decimals === 0 ? String(Math.round(val)) : val.toFixed(decimals);
  }
  if (decimals === 0) return INT_FMT.format(Math.round(val));
  if (decimals === 1) return DEC1_FMT.format(val);
  if (decimals === 2) return DEC2_FMT.format(val);
  return DEC4_FMT.format(val);
}

/** Formats any integer with 3-digit comma separators (e.g. 12,345). */
export function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "0";
  return fmtNum(n, 0);
}

/** Formats token counts with 3-digit comma separators (e.g. 13,328.31M, 1,420.5k, or exact 13,328,310). */
export function formatTokens(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n <= 0) return "0";
  if (!runtimeCompactTokens) return fmtNum(n, 0);
  if (n >= 1_000_000) return `${fmtNum(n / 1_000_000, 2)}M`;
  if (n >= 1_000) return `${fmtNum(n / 1_000, 1)}k`;
  return fmtNum(n, 0);
}

/** Formats USD amounts consistently with 3-digit commas (e.g. $23,347.95). */
export function formatUsd(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n <= 0) return "$0.00";
  if (n > 0 && n < 0.01) return `$${fmtNum(n, 4)}`;
  return `$${fmtNum(n, 2)}`;
}

/** Formats USD always with 2 decimal places and 3-digit commas (for uniform KPI cards). */
export function formatUsdFixed(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n <= 0) return "$0.00";
  return `$${fmtNum(n, 2)}`;
}

export function formatPercent(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "0%";
  return `${fmtNum(n, 0)}%`;
}

export function formatRelativeTime(tsMs: number | null | undefined): string {
  if (!tsMs) return "-";
  const diff = Date.now() - tsMs;
  const abs = Math.abs(diff);
  const future = diff < 0;
  const isEn = runtimeLanguage === "en";
  if (abs < 60_000) {
    if (isEn) return future ? "soon" : "just now";
    return future ? "곧 실행" : "방금 전";
  }
  if (abs < 3_600_000) {
    const m = Math.round(abs / 60_000);
    if (isEn) return future ? `in ${formatNumber(m)}m` : `${formatNumber(m)}m ago`;
    return future ? `${formatNumber(m)}분 후` : `${formatNumber(m)}분 전`;
  }
  if (abs < 86_400_000) {
    const h = Math.round(abs / 3_600_000);
    if (isEn) return future ? `in ${formatNumber(h)}h` : `${formatNumber(h)}h ago`;
    return future ? `${formatNumber(h)}시간 후` : `${formatNumber(h)}시간 전`;
  }
  const d = Math.round(abs / 86_400_000);
  if (isEn) return future ? `in ${formatNumber(d)}d` : `${formatNumber(d)}d ago`;
  return future ? `${formatNumber(d)}일 후` : `${formatNumber(d)}일 전`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return "-";
  if (ms < 1_000) return `${formatNumber(ms)}ms`;
  if (ms < 60_000) return `${DEC1_FMT.format(ms / 1_000)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1_000);
  return `${formatNumber(m)}m ${s}s`;
}

export const ALL_HARNESSES: HarnessId[] = ["hermes", "agy", "claude", "codex"];

/**
 * Restrained matte Graphite-compatible harness colors.
 * Surfaces stay neutral; hue lives strictly in the 6px status dot and chart series bars.
 */
export const HARNESS_META: Record<
  HarnessId,
  {
    label: string;
    short: string;
    dotColor: string;
    barColor: string;
    tagClass: string;
    costBadge: string;
  }
> = {
  hermes: {
    label: "Hermes",
    short: "H",
    dotColor: "#4cc38a",
    barColor: "#4cc38a",
    tagClass: "bg-[#232325] border-[#ededed]/10 text-[#ededed]",
    costBadge: "로컬 $0",
  },
  agy: {
    label: "AGY",
    short: "A",
    dotColor: "#5b9cf6",
    barColor: "#5b9cf6",
    tagClass: "bg-[#232325] border-[#ededed]/10 text-[#ededed]",
    costBadge: "Google 쿼터",
  },
  claude: {
    label: "Claude",
    short: "C",
    dotColor: "#d99b52",
    barColor: "#d99b52",
    tagClass: "bg-[#232325] border-[#ededed]/10 text-[#ededed]",
    costBadge: "Anthropic",
  },
  codex: {
    label: "Codex",
    short: "X",
    dotColor: "#b4b4bc",
    barColor: "#8f939e",
    tagClass: "bg-[#232325] border-[#ededed]/10 text-[#ededed]",
    costBadge: "OpenAI 쿼터",
  },
};
