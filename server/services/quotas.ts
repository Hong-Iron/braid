import fs from "node:fs";
import { FileResultCache, JsonlTailCache } from "./file-scan-cache.js";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OrchestratorDB } from "../db.js";
import type { AdapterRegistry } from "../adapters/index.js";
import { execQuick, resolveBinary } from "../adapters/base.js";
import { estimateCostUsd } from "./router.js";
import type {
  HarnessId,
  QuotaLimitsConfig,
  QuotaPoolSummary,
  QuotaSnapshot,
  QuotaWindowState,
} from "../types.js";

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

interface WindowAccum {
  activeTokens5h: number;
  cacheRead5h: number;
  usd5h: number;
  earliest5hMs: number | null;
  activeTokens7d: number;
  cacheRead7d: number;
  usd7d: number;
  earliest7dMs: number | null;
}

function emptyAccum(): WindowAccum {
  return {
    activeTokens5h: 0,
    cacheRead5h: 0,
    usd5h: 0,
    earliest5hMs: null,
    activeTokens7d: 0,
    cacheRead7d: 0,
    usd7d: 0,
    earliest7dMs: null,
  };
}

export function formatResetCountdown(resetIso: string | null, nowMs = Date.now()): string | null {
  if (!resetIso) return null;
  const ts = Date.parse(resetIso);
  if (Number.isNaN(ts)) return null;
  const diffMs = ts - nowMs;
  if (diffMs <= 0) return "곧 리셋";
  const totalMin = Math.ceil(diffMs / 60_000);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days}일 ${hours}시간 후`;
  if (hours > 0) return `${hours}시간 ${mins}분 후`;
  return `${mins}분 후`;
}

interface ClaudeUsageTurn {
  msgId: string;
  ts: number;
  model: string;
  inTok: number;
  outTok: number;
  ccTok: number;
  crTok: number;
}

function parseClaudeUsageLine(line: string, filePath: string): ClaudeUsageTurn | null {
  if (!line.includes('"usage"')) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  const tsStr = typeof obj.timestamp === "string" ? obj.timestamp : null;
  if (!tsStr) return null;
  const ts = Date.parse(tsStr);
  if (Number.isNaN(ts)) return null;

  const msg = (obj.message && typeof obj.message === "object"
    ? obj.message
    : null) as Record<string, unknown> | null;
  const usage = (msg?.usage && typeof msg.usage === "object"
    ? msg.usage
    : null) as Record<string, unknown> | null;
  if (!usage) return null;

  const model = typeof msg?.model === "string" ? msg.model : "sonnet";
  if (model === "<synthetic>") return null;

  const msgId =
    (typeof msg?.id === "string" && msg.id) ||
    (typeof obj.requestId === "string" && obj.requestId) ||
    `${filePath}:${ts}`;

  return {
    msgId,
    ts,
    model,
    inTok: Number(usage.input_tokens ?? 0),
    outTok: Number(usage.output_tokens ?? 0),
    ccTok: Number(usage.cache_creation_input_tokens ?? 0),
    crTok: Number(usage.cache_read_input_tokens ?? 0),
  };
}

// Module-level so the incremental offsets survive across snapshots.
const claudeUsageCache = new JsonlTailCache<ClaudeUsageTurn>(parseClaudeUsageLine);

async function scanClaudeRollingWindows(nowMs: number): Promise<WindowAccum> {
  const acc = emptyAccum();
  const baseDir = path.join(os.homedir(), ".claude", "projects");
  if (!fs.existsSync(baseDir)) return acc;

  const cut5h = nowMs - FIVE_HOURS_MS;
  const cut7d = nowMs - SEVEN_DAYS_MS;

  const candidates: Array<{ file: string; stat: fs.Stats }> = [];
  const collectJsonls = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isFile() && ent.name.endsWith(".jsonl")) {
        try {
          const stat = fs.statSync(full);
          if (stat.mtimeMs >= cut7d) {
            candidates.push({ file: full, stat });
          }
        } catch {
          // ignore
        }
      } else if (ent.isDirectory()) {
        const subDir = path.join(full, "subagents");
        if (fs.existsSync(subDir)) {
          collectJsonls(subDir);
        }
      }
    }
  };

  try {
    for (const proj of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (proj.isDirectory()) {
        collectJsonls(path.join(baseDir, proj.name));
      }
    }
  } catch {
    return acc;
  }
  claudeUsageCache.retainOnly(new Set(candidates.map((c) => c.file)));

  // Deduplicate streamed assistant usage snapshots by message.id || requestId
  const turns = new Map<string, ClaudeUsageTurn>();
  for (const { file, stat } of candidates) {
    const items = await claudeUsageCache.read(file, stat);
    for (const t of items) {
      if (t.ts < cut7d) continue;
      const prev = turns.get(t.msgId);
      if (!prev || t.outTok >= prev.outTok) {
        turns.set(t.msgId, t);
      }
    }
  }

  for (const t of turns.values()) {
    const active = t.inTok + t.outTok + t.ccTok;
    const cost = estimateCostUsd("claude", t.model, {
      inputTokens: t.inTok + t.ccTok + t.crTok,
      outputTokens: t.outTok,
      cacheReadTokens: t.crTok,
    }).actualUsd;

    acc.activeTokens7d += active;
    acc.cacheRead7d += t.crTok;
    acc.usd7d += cost;
    if (acc.earliest7dMs === null || t.ts < acc.earliest7dMs) {
      acc.earliest7dMs = t.ts;
    }

    if (t.ts >= cut5h) {
      acc.activeTokens5h += active;
      acc.cacheRead5h += t.crTok;
      acc.usd5h += cost;
      if (acc.earliest5hMs === null || t.ts < acc.earliest5hMs) {
        acc.earliest5hMs = t.ts;
      }
    }
  }

  return acc;
}

function scanHermesRollingWindows(nowMs: number): WindowAccum {
  const acc = emptyAccum();
  const dbPath = path.join(os.homedir(), ".hermes", "state.db");
  if (!fs.existsSync(dbPath)) return acc;

  const cut5hSec = (nowMs - FIVE_HOURS_MS) / 1000;
  const cut7dSec = (nowMs - SEVEN_DAYS_MS) / 1000;

  try {
    const hdb = new DatabaseSync(dbPath, { readOnly: true });
    const rows = hdb
      .prepare(
        `SELECT started_at, input_tokens, output_tokens, cache_read_tokens
         FROM sessions
         WHERE started_at >= ?`
      )
      .all(cut7dSec) as Array<{
      started_at?: number;
      input_tokens?: number;
      output_tokens?: number;
      cache_read_tokens?: number;
    }>;
    hdb.close();

    for (const r of rows) {
      const tsSec = Number(r.started_at ?? 0);
      const tsMs = tsSec > 1e12 ? tsSec : tsSec * 1000;
      const inTok = Number(r.input_tokens ?? 0);
      const outTok = Number(r.output_tokens ?? 0);
      const crTok = Number(r.cache_read_tokens ?? 0);
      const active = inTok + outTok;

      acc.activeTokens7d += active;
      acc.cacheRead7d += crTok;
      if (tsSec >= cut5hSec || tsMs >= nowMs - FIVE_HOURS_MS) {
        acc.activeTokens5h += active;
        acc.cacheRead5h += crTok;
      }
    }
  } catch {
    // ignore
  }
  return acc;
}

const codexFileCache = new FileResultCache<{ fileIn: number; fileOut: number; fileCache: number }>();

function scanCodexRollingWindows(nowMs: number): WindowAccum {
  const acc = emptyAccum();
  const baseDir = path.join(os.homedir(), ".codex", "sessions");
  if (!fs.existsSync(baseDir)) return acc;

  const cut5h = nowMs - FIVE_HOURS_MS;
  const cut7d = nowMs - SEVEN_DAYS_MS;

  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && ent.name.endsWith(".jsonl")) {
        try {
          const stat = fs.statSync(full);
          if (stat.mtimeMs < cut7d) continue;
          const { fileIn, fileOut, fileCache } = codexFileCache.get(full, stat, () => {
            const raw = fs.readFileSync(full, "utf8");
            let fileIn = 0;
            let fileOut = 0;
            let fileCache = 0;
            for (const line of raw.split("\n")) {
              if (!line || !line.includes("token")) continue;
              try {
                const obj = JSON.parse(line) as Record<string, unknown>;
                const u = (obj.usage ?? (obj.payload as Record<string, unknown> | undefined)?.info) as
                  | Record<string, unknown>
                  | undefined;
                if (!u) continue;
                const i = Number(u.input_tokens ?? 0);
                const o = Number(u.output_tokens ?? 0);
                const c = Number(u.cached_input_tokens ?? 0);
                if (i + o > fileIn + fileOut) {
                  fileIn = i;
                  fileOut = o;
                  fileCache = c;
                }
              } catch {
                // ignore
              }
            }
            return { fileIn, fileOut, fileCache };
          });
          const active = Math.max(0, fileIn - fileCache) + fileOut;
          const cost = estimateCostUsd("codex", "gpt-5-codex", {
            inputTokens: fileIn,
            outputTokens: fileOut,
            cacheReadTokens: fileCache,
          }).actualUsd;
          acc.activeTokens7d += active;
          acc.cacheRead7d += fileCache;
          acc.usd7d += cost;
          if (stat.mtimeMs >= cut5h) {
            acc.activeTokens5h += active;
            acc.cacheRead5h += fileCache;
            acc.usd5h += cost;
            if (acc.earliest5hMs === null || stat.mtimeMs < acc.earliest5hMs) {
              acc.earliest5hMs = stat.mtimeMs;
            }
          }
        } catch {
          // ignore
        }
      }
    }
  };
  walk(baseDir);
  return acc;
}

interface AgyLiveGroup {
  name: string;
  description?: string;
  buckets?: Array<{
    id?: string;
    name?: string;
    window?: "5h" | "weekly" | string;
    remaining_fraction?: number;
    reset_time?: string;
    description?: string;
  }>;
}

async function fetchLiveAgyUsage(): Promise<AgyLiveGroup[]> {
  const bin = resolveBinary("agy");
  if (!bin) return [];
  const res = await execQuick(bin, ["usage", "--json"], 6500);
  if (!res.ok || !res.stdout.trim()) return [];
  try {
    const parsed = JSON.parse(res.stdout) as {
      command?: { data?: { groups?: AgyLiveGroup[] } };
    };
    return Array.isArray(parsed.command?.data?.groups) ? parsed.command!.data!.groups! : [];
  } catch {
    return [];
  }
}

export class QuotaService {
  private cache: { expiresAt: number; data: QuotaSnapshot } | null = null;
  private inflight: Promise<QuotaSnapshot> | null = null;

  constructor(
    private readonly db: OrchestratorDB,
    private readonly adapters: AdapterRegistry
  ) {}

  /** Marks the cached snapshot stale; it is still served while a fresh one is computed. */
  invalidateCache(): void {
    if (this.cache) this.cache.expiresAt = 0;
  }

  /**
   * Returns the latest snapshot. A stale snapshot is returned immediately while a refresh
   * runs in the background (the live AGY probe alone can take seconds), so the quota HUD
   * never sits on a loading state after the first load. Concurrent refreshes are shared.
   */
  async getSnapshot(forceRefresh = false): Promise<QuotaSnapshot> {
    const now = Date.now();
    if (!forceRefresh && this.cache) {
      if (this.cache.expiresAt <= now) void this.refresh().catch(() => undefined);
      return this.cache.data;
    }
    // A forced refresh (e.g. after quota limits change) must not reuse a computation that
    // started before the change, so it waits for any in-flight one and then starts its own.
    if (forceRefresh && this.inflight) {
      return this.inflight.catch(() => undefined).then(() => this.refresh());
    }
    return this.refresh();
  }

  private refresh(): Promise<QuotaSnapshot> {
    if (!this.inflight) {
      this.inflight = this.computeSnapshot().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  private async computeSnapshot(): Promise<QuotaSnapshot> {
    const now = Date.now();
    const limits: QuotaLimitsConfig = this.db.getQuotaLimits();
    const [agyGroups, agyInstalled, claudeInstalled, codexInstalled, hermesInstalled] =
      await Promise.all([
        fetchLiveAgyUsage(),
        this.adapters.isInstalled("agy"),
        this.adapters.isInstalled("claude"),
        this.adapters.isInstalled("codex"),
        this.adapters.isInstalled("hermes"),
      ]);

    const claudeWin = await scanClaudeRollingWindows(now);
    const hermesWin = scanHermesRollingWindows(now);
    const codexWin = scanCodexRollingWindows(now);

    // Also include Braid orchestrator runs recorded in our DB (e.g. if a CLI wasn't writing native logs)
    const cut7d = now - SEVEN_DAYS_MS;
    const cut5h = now - FIVE_HOURS_MS;
    const recentRuns = this.db.listRuns(500, cut7d);
    const agyWin = emptyAccum();
    for (const r of recentRuns) {
      const active = Math.max(0, r.inputTokens - r.cacheReadTokens) + r.outputTokens;
      const target =
        r.harness === "agy"
          ? agyWin
          : r.harness === "hermes"
            ? hermesWin
            : r.harness === "codex"
              ? codexWin
              : null; // Claude runs already write to ~/.claude/projects/*.jsonl
      if (!target) continue;
      target.activeTokens7d += active;
      target.cacheRead7d += r.cacheReadTokens;
      target.usd7d += r.costUsd;
      if (r.startedAt >= cut5h) {
        target.activeTokens5h += active;
        target.cacheRead5h += r.cacheReadTokens;
        target.usd5h += r.costUsd;
        if (target.earliest5hMs === null || r.startedAt < target.earliest5hMs) {
          target.earliest5hMs = r.startedAt;
        }
      }
    }

    const pools: QuotaPoolSummary[] = [];

    // 1. Live official AGY pools (Gemini Models & Claude/GPT 3P)
    if (agyGroups.length > 0) {
      for (const grp of agyGroups) {
        const b5 = grp.buckets?.find((b) => b.window === "5h");
        const bw = grp.buckets?.find((b) => b.window === "weekly");
        const isGemini = grp.name.toLowerCase().includes("gemini");
        const rem5 =
          typeof b5?.remaining_fraction === "number"
            ? Math.max(0, Math.min(100, Math.round(b5.remaining_fraction * 100)))
            : null;
        const remW =
          typeof bw?.remaining_fraction === "number"
            ? Math.max(0, Math.min(100, Math.round(bw.remaining_fraction * 100)))
            : null;

        pools.push({
          id: isGemini ? "agy-gemini" : "agy-3p",
          harness: "agy",
          label: isGemini ? "AGY Gemini" : "AGY 3P (Claude·GPT)",
          source: "live-cli",
          installed: agyInstalled,
          fiveHour: {
            window: "5h",
            remainingPct: rem5,
            usedTokens: isGemini ? agyWin.activeTokens5h : 0,
            cacheReadTokens: isGemini ? agyWin.cacheRead5h : 0,
            limitTokens: null,
            remainingTokens: null,
            usedUsd: isGemini ? agyWin.usd5h : 0,
            resetAt: b5?.reset_time ?? null,
            resetLabel: formatResetCountdown(b5?.reset_time ?? null, now),
          },
          weekly: {
            window: "weekly",
            remainingPct: remW,
            usedTokens: isGemini ? agyWin.activeTokens7d : 0,
            cacheReadTokens: isGemini ? agyWin.cacheRead7d : 0,
            limitTokens: null,
            remainingTokens: null,
            usedUsd: isGemini ? agyWin.usd7d : 0,
            resetAt: bw?.reset_time ?? null,
            resetLabel: formatResetCountdown(bw?.reset_time ?? null, now),
          },
          note: grp.description,
        });
      }
    } else {
      pools.push({
        id: "agy-gemini",
        harness: "agy",
        label: "AGY",
        source: "local-estimate",
        installed: agyInstalled,
        fiveHour: {
          window: "5h",
          remainingPct: agyInstalled ? 100 : null,
          usedTokens: agyWin.activeTokens5h,
          cacheReadTokens: agyWin.cacheRead5h,
          limitTokens: null,
          remainingTokens: null,
          usedUsd: agyWin.usd5h,
          resetAt: null,
          resetLabel: null,
        },
        weekly: {
          window: "weekly",
          remainingPct: agyInstalled ? 100 : null,
          usedTokens: agyWin.activeTokens7d,
          cacheReadTokens: agyWin.cacheRead7d,
          limitTokens: null,
          remainingTokens: null,
          usedUsd: agyWin.usd7d,
          resetAt: null,
          resetLabel: null,
        },
        note: agyInstalled ? "agy usage 응답 대기" : "agy CLI 미설치",
      });
    }

    // 2. Claude Code (Exact local 5h & 7d rolling non-cache-read token usage vs configured plan cap)
    const buildEstimatedWindow = (
      windowType: "5h" | "weekly",
      used: number,
      cacheRead: number,
      usd: number,
      limit: number,
      earliestMs: number | null
    ): QuotaWindowState => {
      const remaining = Math.max(0, limit - used);
      const remainingPct =
        limit > 0 ? Math.max(0, Math.min(100, Math.round((remaining / limit) * 100))) : 0;
      const resetMs =
        earliestMs !== null
          ? earliestMs + (windowType === "5h" ? FIVE_HOURS_MS : SEVEN_DAYS_MS)
          : null;
      const resetIso = resetMs ? new Date(resetMs).toISOString() : null;
      return {
        window: windowType,
        remainingPct,
        usedTokens: used,
        cacheReadTokens: cacheRead,
        limitTokens: limit,
        remainingTokens: remaining,
        usedUsd: Number(usd.toFixed(4)),
        resetAt: resetIso,
        resetLabel: formatResetCountdown(resetIso, now),
      };
    };

    pools.push({
      id: "claude",
      harness: "claude",
      label: "Claude",
      source: "local-estimate",
      installed: claudeInstalled,
      fiveHour: buildEstimatedWindow(
        "5h",
        claudeWin.activeTokens5h,
        claudeWin.cacheRead5h,
        claudeWin.usd5h,
        limits.claudeFiveHourTokens,
        claudeWin.earliest5hMs
      ),
      weekly: buildEstimatedWindow(
        "weekly",
        claudeWin.activeTokens7d,
        claudeWin.cacheRead7d,
        claudeWin.usd7d,
        limits.claudeWeeklyTokens,
        claudeWin.earliest7dMs
      ),
      note: `로컬 JSONL 비캐시 활성 토큰 기준 (${limits.claudePlan.toUpperCase()} 한도)`,
    });

    // 3. Codex
    pools.push({
      id: "codex",
      harness: "codex",
      label: "Codex",
      source: "local-estimate",
      installed: codexInstalled,
      fiveHour: buildEstimatedWindow(
        "5h",
        codexWin.activeTokens5h,
        codexWin.cacheRead5h,
        codexWin.usd5h,
        limits.codexFiveHourTokens,
        codexWin.earliest5hMs
      ),
      weekly: buildEstimatedWindow(
        "weekly",
        codexWin.activeTokens7d,
        codexWin.cacheRead7d,
        codexWin.usd7d,
        limits.codexWeeklyTokens,
        codexWin.earliest7dMs
      ),
      note: codexInstalled
        ? `로컬 세션 기준 (${limits.codexPlan.toUpperCase()} 한도)`
        : "Codex CLI 미설치",
    });

    // 4. Hermes Local ($0 Unlimited)
    pools.push({
      id: "hermes",
      harness: "hermes",
      label: "Hermes",
      source: "unlimited-local",
      installed: hermesInstalled,
      unlimited: true,
      fiveHour: {
        window: "5h",
        remainingPct: 100,
        usedTokens: hermesWin.activeTokens5h,
        cacheReadTokens: hermesWin.cacheRead5h,
        limitTokens: null,
        remainingTokens: null,
        usedUsd: 0,
        resetAt: null,
        resetLabel: null,
      },
      weekly: {
        window: "weekly",
        remainingPct: 100,
        usedTokens: hermesWin.activeTokens7d,
        cacheReadTokens: hermesWin.cacheRead7d,
        limitTokens: null,
        remainingTokens: null,
        usedUsd: 0,
        resetAt: null,
        resetLabel: null,
      },
      note: "로컬 서버 무제한 ($0) — 5h·주간 오프로딩 집계",
    });

    // 5-hour renewal schedule status
    const activeRenewals = this.db
      .listSchedules()
      .filter((s) => s.enabled && s.isWindowRenewal && s.nextRunAt);
    const nextRenewalAt =
      activeRenewals.length > 0
        ? Math.min(...activeRenewals.map((s) => s.nextRunAt!))
        : null;

    const snapshot: QuotaSnapshot = {
      fetchedAt: now,
      pools,
      limits,
      renewalCount: activeRenewals.length,
      nextRenewalAt,
    };

    this.cache = { expiresAt: now + 45_000, data: snapshot };
    return snapshot;
  }
}
