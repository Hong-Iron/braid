import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OrchestratorDB } from "../db.js";
import type {
  ActivityHeatmapDay,
  ActivityHeatmapResponse,
  HarnessId,
  NativeSessionSummary,
} from "../types.js";
import { CLAUDE_SONNET_BASELINE, estimateCostUsd } from "./router.js";
import { FileResultCache } from "./file-scan-cache.js";

export interface DailySeriesPoint {
  date: string; // YYYY-MM-DD
  claudeTokens: number;
  hermesTokens: number;
  agyTokens: number;
  codexTokens: number;
  actualUsd: number;
  savedUsd: number;
}

export interface ModelUsageRow {
  harness: HarnessId;
  model: string;
  sessions: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  actualUsd: number;
  savedUsd: number;
}

export interface TelemetryOverview {
  windowDays: number;
  totals: {
    totalTokens: number;
    claudeTokens: number;
    hermesTokens: number;
    agyTokens: number;
    codexTokens: number;
    cacheReadTokens: number;
    cacheHitRatePct: number;
    actualUsd: number;
    claudeOnlyBaselineUsd: number;
    estimatedSavingsUsd: number;
    offloadedTokenSharePct: number;
  };
  today: {
    claudeTokens: number;
    claudeUsd: number;
    hermesTokens: number;
    hermesUsd: number;
    agyTokens: number;
    agyUsd: number;
    codexTokens: number;
    codexUsd: number;
    totalUsd: number;
    savedUsd: number;
  };
  dailySeries: DailySeriesPoint[];
  byModel: ModelUsageRow[];
  sources: {
    claudeJsonlFiles: number;
    claudeSubagentFiles: number;
    hermesDbSessions: number;
    hermesSubSessions: number;
    agyDbConversations: number;
    agySubConversations: number;
    codexJsonlFiles: number;
    orchestratorRuns: number;
    orchestratorSubSessions: number;
  };
}

interface RawUsageSample {
  id: string;
  harness: HarnessId;
  source: NativeSessionSummary["source"];
  title: string;
  cwd: string | null;
  model: string;
  messageCount: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  actualUsd: number;
  baselineUsd: number;
  savedUsd: number;
  timestampMs: number;
  preview: string;
  isSubSession: boolean;
  parentId: string | null;
  agentRole: string | null;
  status?: string;
}

function dayKey(tsMs: number): string {
  const d = new Date(tsMs);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export class TelemetryService {
  // Per-file parse results, so unchanged session logs are never re-read.
  private readonly claudeFileCache = new FileResultCache<RawUsageSample>();

  private cache: {
    expiresAt: number;
    windowDays: number;
    samples: RawUsageSample[];
    counts: TelemetryOverview["sources"];
  } | null = null;

  constructor(private readonly db: OrchestratorDB) {}

  invalidateCache(): void {
    this.cache = null;
  }

  private findFileInside(rootDir: string, predicate: (absPath: string, name: string) => boolean): string | null {
    if (!fs.existsSync(rootDir)) return null;
    const resolvedRoot = path.resolve(rootDir);
    const stack = [resolvedRoot];
    let visited = 0;
    while (stack.length > 0 && visited < 4000) {
      const dir = stack.pop()!;
      visited += 1;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        const full = path.resolve(dir, ent.name);
        if (!full.startsWith(resolvedRoot + path.sep)) continue;
        if (ent.isDirectory()) {
          stack.push(full);
        } else if (ent.isFile() && predicate(full, ent.name)) {
          return full;
        }
      }
    }
    return null;
  }

  deleteSession(
    source: NativeSessionSummary["source"],
    id: string,
    opts?: { deleteNativeFile?: boolean }
  ): { ok: boolean; mode: "deleted" | "dismissed"; detail: string } {
    if (!id || id.includes("\0") || id.includes("..") || id.includes("/") || id.includes("\\")) {
      return {
        ok: false,
        mode: "dismissed",
        detail: "유효하지 않은 세션 ID 형식입니다.",
      };
    }

    if (source === "orchestrator") {
      const ok = this.db.deleteThread(id);
      this.invalidateCache();
      return {
        ok,
        mode: "deleted",
        detail: ok ? "Braid 통합 스레드 및 하위 서브 세션을 삭제했습니다." : "해당 스레드를 찾을 수 없습니다.",
      };
    }

    if (source === "claude-jsonl" && opts?.deleteNativeFile) {
      const baseDir = path.join(os.homedir(), ".claude", "projects");
      let targetFile: string | null = null;
      if (id.includes("::")) {
        const [parentId, subId] = id.split("::");
        targetFile = this.findFileInside(
          baseDir,
          (abs, name) =>
            name === `${subId}.jsonl` && abs.includes(`${path.sep}${parentId}${path.sep}subagents${path.sep}`)
        );
      } else {
        targetFile = this.findFileInside(
          baseDir,
          (abs, name) => name === `${id}.jsonl` && !abs.includes(`${path.sep}subagents${path.sep}`)
        );
      }
      if (targetFile && fs.existsSync(targetFile)) {
        fs.unlinkSync(targetFile);
        this.db.dismissSession(source, id);
        this.invalidateCache();
        return {
          ok: true,
          mode: "deleted",
          detail: `Claude 세션 파일(${path.basename(targetFile)})을 삭제했습니다.`,
        };
      }
    }

    if (source === "codex-jsonl" && opts?.deleteNativeFile) {
      const baseDir = path.join(os.homedir(), ".codex", "sessions");
      const targetFile = this.findFileInside(
        baseDir,
        (_abs, name) => name === `${id}.jsonl` || (name.endsWith(".jsonl") && name.includes(id))
      );
      if (targetFile && fs.existsSync(targetFile)) {
        fs.unlinkSync(targetFile);
        this.db.dismissSession(source, id);
        this.invalidateCache();
        return {
          ok: true,
          mode: "deleted",
          detail: `Codex 세션 파일(${path.basename(targetFile)})을 삭제했습니다.`,
        };
      }
    }

    if (source === "hermes-db" && opts?.deleteNativeFile) {
      const dbPath = path.join(os.homedir(), ".hermes", "state.db");
      if (fs.existsSync(dbPath)) {
        let rw: DatabaseSync | null = null;
        try {
          rw = new DatabaseSync(dbPath);
          rw.prepare("DELETE FROM messages WHERE session_id = ?").run(id);
          rw.prepare("DELETE FROM sessions WHERE parent_session_id = ?").run(id);
          rw.prepare("DELETE FROM sessions WHERE id = ?").run(id);
          this.db.dismissSession(source, id);
          this.invalidateCache();
          return {
            ok: true,
            mode: "deleted",
            detail: "Hermes 로컬 state.db에서 해당 세션을 삭제했습니다.",
          };
        } catch {
          // fall through to safe dismiss
        } finally {
          try {
            rw?.close();
          } catch {
            // ignore
          }
        }
      }
    }

    // Safe dismiss from Braid explorer (default for agy-db and when deleteNativeFile is false)
    this.db.dismissSession(source, id);
    this.invalidateCache();
    return {
      ok: true,
      mode: "dismissed",
      detail:
        source === "agy-db"
          ? "Braid 세션 목록에서 제거했습니다 (AGY 원본 대화 DB는 안전하게 보존됨)."
          : "Braid 세션 목록에서 제거했습니다 (원본 CLI 파일 보존).",
    };
  }

  private scanClaudeJsonl(cutoffMs: number): {
    samples: RawUsageSample[];
    fileCount: number;
    subagentFileCount: number;
  } {
    const baseDir = path.join(os.homedir(), ".claude", "projects");
    const samples: RawUsageSample[] = [];
    let fileCount = 0;
    let subagentFileCount = 0;

    if (!fs.existsSync(baseDir)) return { samples, fileCount, subagentFileCount };

    try {
      const projDirs = fs.readdirSync(baseDir, { withFileTypes: true });
      const candidates: Array<{
        fullPath: string;
        mtimeMs: number;
        isSub: boolean;
        parentSessionId: string | null;
      }> = [];

      for (const d of projDirs) {
        if (!d.isDirectory()) continue;
        const pdir = path.join(baseDir, d.name);
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(pdir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const f of entries) {
          if (f.isFile() && f.name.endsWith(".jsonl")) {
            fileCount++;
            const fullPath = path.join(pdir, f.name);
            try {
              const st = fs.statSync(fullPath);
              if (st.mtimeMs >= cutoffMs) {
                candidates.push({
                  fullPath,
                  mtimeMs: st.mtimeMs,
                  isSub: false,
                  parentSessionId: null,
                });
              }
            } catch {
              // ignore
            }
          } else if (f.isDirectory()) {
            // Scan Claude Code subagent sessions: <parentSessionId>/subagents/agent-*.jsonl
            const subDir = path.join(pdir, f.name, "subagents");
            if (fs.existsSync(subDir)) {
              try {
                const subFiles = fs.readdirSync(subDir, { withFileTypes: true });
                for (const sf of subFiles) {
                  if (!sf.isFile() || !sf.name.endsWith(".jsonl")) continue;
                  subagentFileCount++;
                  const fullPath = path.join(subDir, sf.name);
                  try {
                    const st = fs.statSync(fullPath);
                    if (st.mtimeMs >= cutoffMs) {
                      candidates.push({
                        fullPath,
                        mtimeMs: st.mtimeMs,
                        isSub: true,
                        parentSessionId: f.name,
                      });
                    }
                  } catch {
                    // ignore
                  }
                }
              } catch {
                // ignore
              }
            }
          }
        }
      }

      // Sort newest first; scan up to 110 main sessions + 140 subagent sessions to stay fast
      const mainCandidates = candidates
        .filter((c) => !c.isSub)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, 110);
      const subCandidates = candidates
        .filter((c) => c.isSub)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, 140);

      for (const item of [...mainCandidates, ...subCandidates]) {
        try {
          const st = fs.statSync(item.fullPath);
          const sample = this.claudeFileCache.get(item.fullPath, st, (): RawUsageSample => {
            const content = fs.readFileSync(item.fullPath, "utf8");
            const lines = content.split("\n");
            const usageByMsgId = new Map<
              string,
              { inp: number; cr: number; cw: number; out: number }
            >();
            let model = "claude-sonnet";
            let title = "";
            let preview = "";
            let cwd: string | null = null;
            let msgCount = 0;
            let agentId: string | null = null;

            for (const line of lines) {
              if (!line.trim()) continue;
              let obj: Record<string, unknown>;
              try {
                obj = JSON.parse(line) as Record<string, unknown>;
              } catch {
                continue;
              }
              if (!cwd && typeof obj.cwd === "string") cwd = obj.cwd;
              if (!agentId && typeof obj.agentId === "string") agentId = obj.agentId;
              if (obj.type === "custom-title" && typeof obj.customTitle === "string") {
                title = obj.customTitle;
              }
              if (obj.type === "user" || obj.type === "assistant") {
                msgCount++;
                const msg = obj.message as Record<string, unknown> | undefined;
                if (msg) {
                  if (typeof msg.model === "string" && !msg.model.startsWith("<")) {
                    model = msg.model;
                  }
                  if (obj.type === "user" && !preview) {
                    if (typeof msg.content === "string") {
                      preview = msg.content.slice(0, 160);
                    } else if (Array.isArray(msg.content)) {
                      const txt = msg.content.find(
                        (c) => typeof c === "object" && c && (c as { type?: string }).type === "text"
                      ) as { text?: string } | undefined;
                      if (txt?.text) preview = txt.text.slice(0, 160);
                    }
                  }
                  const u = msg.usage as Record<string, unknown> | undefined;
                  if (u && obj.type === "assistant") {
                    const mid = String(msg.id || obj.requestId || `line_${msgCount}`);
                    const inp = Number(u.input_tokens ?? 0);
                    const cr = Number(u.cache_read_input_tokens ?? 0);
                    const cw = Number(u.cache_creation_input_tokens ?? 0);
                    const out = Number(u.output_tokens ?? 0);
                    const prev = usageByMsgId.get(mid);
                    if (!prev || out >= prev.out) {
                      usageByMsgId.set(mid, { inp, cr, cw, out });
                    }
                  }
                }
              }
            }

            let inputTokens = 0;
            let outputTokens = 0;
            let cacheReadTokens = 0;
            for (const v of usageByMsgId.values()) {
              inputTokens += v.inp + v.cr + v.cw;
              cacheReadTokens += v.cr;
              outputTokens += v.out;
            }

            const cost = estimateCostUsd("claude", model, {
              inputTokens,
              outputTokens,
              cacheReadTokens,
            });
            const sessionId = path.basename(item.fullPath, ".jsonl");
            return {
              id: item.isSub ? `${item.parentSessionId}::${sessionId}` : sessionId,
              harness: "claude",
              source: "claude-jsonl",
              title:
                title ||
                preview.slice(0, 60) ||
                (item.isSub
                  ? `Subagent ${sessionId.replace(/^agent-/, "").slice(0, 10)}`
                  : `Claude Session ${sessionId.slice(0, 8)}`),
              cwd,
              model,
              messageCount: msgCount,
              inputTokens,
              outputTokens,
              cacheReadTokens,
              actualUsd: cost.actualUsd,
              baselineUsd: cost.actualUsd + cost.savedUsd,
              savedUsd: cost.savedUsd,
              timestampMs: item.mtimeMs,
              preview,
              isSubSession: item.isSub,
              parentId: item.parentSessionId,
              agentRole: item.isSub ? agentId || "subagent" : null,
            };
          });
          samples.push(sample);
        } catch {
          // ignore unreadable jsonl
        }
      }
    } catch {
      // ignore fs errors
    }

    return { samples, fileCount, subagentFileCount };
  }

  private scanHermesDb(cutoffMs: number): {
    samples: RawUsageSample[];
    totalCount: number;
    subCount: number;
  } {
    const dbPath = path.join(os.homedir(), ".hermes", "state.db");
    const samples: RawUsageSample[] = [];
    let totalCount = 0;
    let subCount = 0;
    if (!fs.existsSync(dbPath)) return { samples, totalCount, subCount };

    let ro: DatabaseSync | null = null;
    try {
      ro = new DatabaseSync(dbPath, { readOnly: true });
      const countRow = ro.prepare("SELECT COUNT(*) as c FROM sessions").get() as { c: number };
      totalCount = Number(countRow?.c ?? 0);
      const subRow = ro
        .prepare(
          "SELECT COUNT(*) as c FROM sessions WHERE parent_session_id IS NOT NULL AND parent_session_id != ''"
        )
        .get() as { c: number };
      subCount = Number(subRow?.c ?? 0);

      const cutoffSec = cutoffMs / 1000;
      const rows = ro
        .prepare(
          `SELECT id, parent_session_id, source, title, display_name, model, cwd, message_count,
                  input_tokens, output_tokens, cache_read_tokens,
                  estimated_cost_usd, actual_cost_usd, billing_provider,
                  started_at, COALESCE(last_activity_at, ended_at, started_at) as last_ts
           FROM sessions
           WHERE COALESCE(last_activity_at, ended_at, started_at) >= ?
           ORDER BY last_ts DESC
           LIMIT 360`
        )
        .all(cutoffSec) as Record<string, unknown>[];

      for (const r of rows) {
        const model = String(r.model || "qwen4-35b");
        const inputTokens = Number(r.input_tokens ?? 0);
        const outputTokens = Number(r.output_tokens ?? 0);
        const cacheReadTokens = Number(r.cache_read_tokens ?? 0);
        const provider = String(r.billing_provider ?? "").toLowerCase();
        const isLocal =
          provider === "server" || provider === "local" || provider === "ollama" || provider === "";

        const est = estimateCostUsd("hermes", model, {
          inputTokens,
          outputTokens,
          cacheReadTokens,
        });
        const actualUsd = isLocal
          ? 0
          : Number(r.actual_cost_usd ?? r.estimated_cost_usd ?? est.actualUsd);
        const baselineUsd = est.baselineUsd;
        const savedUsd = Math.max(0, baselineUsd - actualUsd);
        const tsMs = Math.round(Number(r.last_ts ?? r.started_at ?? 0) * 1000);
        const parentId = r.parent_session_id ? String(r.parent_session_id) : null;

        samples.push({
          id: String(r.id),
          harness: "hermes",
          source: "hermes-db",
          title: String(r.title || r.display_name || `Hermes ${String(r.id).slice(0, 8)}`),
          cwd: r.cwd ? String(r.cwd) : null,
          model,
          messageCount: Number(r.message_count ?? 0),
          inputTokens,
          outputTokens,
          cacheReadTokens,
          actualUsd,
          baselineUsd,
          savedUsd,
          timestampMs: tsMs || Date.now(),
          preview: `${provider || "local"} · ${model}`,
          isSubSession: Boolean(parentId),
          parentId,
          agentRole: parentId ? String(r.source || "child") : null,
        });
      }
    } catch {
      // DB busy or schema mismatch - fail softly
    } finally {
      try {
        ro?.close();
      } catch {
        // ignore
      }
    }

    return { samples, totalCount, subCount };
  }

  private scanAgyDb(cutoffMs: number): {
    samples: RawUsageSample[];
    totalCount: number;
    subCount: number;
  } {
    const dbPath = path.join(os.homedir(), ".gemini", "antigravity", "conversation_summaries.db");
    const samples: RawUsageSample[] = [];
    let totalCount = 0;
    let subCount = 0;
    if (!fs.existsSync(dbPath)) return { samples, totalCount, subCount };

    let ro: DatabaseSync | null = null;
    try {
      ro = new DatabaseSync(dbPath, { readOnly: true });
      const countRow = ro
        .prepare("SELECT COUNT(*) as c FROM conversation_summaries")
        .get() as { c: number };
      totalCount = Number(countRow?.c ?? 0);

      const parentMap = new Map<string, string>();
      try {
        const pRows = ro
          .prepare("SELECT conversation_id, parent_id FROM conversation_parents")
          .all() as Array<{ conversation_id: string; parent_id: string }>;
        for (const pr of pRows) {
          parentMap.set(pr.conversation_id, pr.parent_id);
        }
        subCount = parentMap.size;
      } catch {
        // table may not exist on older installs
      }

      const rows = ro
        .prepare(
          `SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris
           FROM conversation_summaries
           ORDER BY last_modified_time DESC
           LIMIT 300`
        )
        .all() as Record<string, unknown>[];

      for (const r of rows) {
        const tsMs = Date.parse(String(r.last_modified_time ?? "")) || Date.now();
        if (tsMs < cutoffMs) continue;
        const steps = Number(r.step_count ?? 0);
        const estInput = steps * 2200;
        const estOutput = steps * 350;
        const est = estimateCostUsd("agy", "pro", {
          inputTokens: estInput,
          outputTokens: estOutput,
          cacheReadTokens: Math.round(estInput * 0.5),
        });
        let cwd: string | null = null;
        try {
          const uris = JSON.parse(String(r.workspace_uris ?? "[]")) as string[];
          if (uris[0]) cwd = uris[0].replace(/^file:\/\//, "");
        } catch {
          const raw = String(r.workspace_uris ?? "");
          if (raw.includes("file://")) {
            cwd = raw.split("file://")[1]?.split(/["\s,]/)[0] ?? null;
          }
        }
        const cid = String(r.conversation_id);
        const parentId = parentMap.get(cid) ?? null;
        samples.push({
          id: cid,
          harness: "agy",
          source: "agy-db",
          title: String(r.title || `AGY ${cid.slice(0, 8)}`),
          cwd,
          model: "antigravity",
          messageCount: steps,
          inputTokens: estInput,
          outputTokens: estOutput,
          cacheReadTokens: Math.round(estInput * 0.5),
          actualUsd: est.actualUsd,
          baselineUsd: est.baselineUsd,
          savedUsd: est.savedUsd,
          timestampMs: tsMs,
          preview: String(r.preview ?? "").slice(0, 160),
          isSubSession: Boolean(parentId),
          parentId,
          agentRole: parentId ? "subagent" : null,
        });
      }
    } catch {
      // ignore
    } finally {
      try {
        ro?.close();
      } catch {
        // ignore
      }
    }

    return { samples, totalCount, subCount };
  }

  private scanCodexJsonl(cutoffMs: number): { samples: RawUsageSample[]; fileCount: number } {
    const baseDir = path.join(os.homedir(), ".codex", "sessions");
    const samples: RawUsageSample[] = [];
    let fileCount = 0;
    if (!fs.existsSync(baseDir)) return { samples, fileCount };

    const candidates: Array<{ fullPath: string; mtimeMs: number }> = [];
    const walk = (dir: string, depth: number) => {
      if (depth > 4) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(full, depth + 1);
        } else if (e.isFile() && e.name.endsWith(".jsonl")) {
          fileCount++;
          try {
            const st = fs.statSync(full);
            if (st.mtimeMs >= cutoffMs) {
              candidates.push({ fullPath: full, mtimeMs: st.mtimeMs });
            }
          } catch {
            // ignore
          }
        }
      }
    };
    walk(baseDir, 0);

    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const item of candidates.slice(0, 100)) {
      try {
        const lines = fs.readFileSync(item.fullPath, "utf8").split("\n");
        let inputTokens = 0;
        let outputTokens = 0;
        let cacheReadTokens = 0;
        let model = "gpt-5-codex";
        let cwd: string | null = null;
        let preview = "";
        let sessionId = path.basename(item.fullPath, ".jsonl");
        let parentId: string | null = null;
        let msgCount = 0;

        for (const line of lines) {
          if (!line.trim()) continue;
          let obj: Record<string, unknown>;
          try {
            obj = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }
          if (typeof obj.thread_id === "string") sessionId = obj.thread_id;
          const payload = (obj.payload as Record<string, unknown> | undefined) ?? obj;
          if (!cwd && typeof payload.cwd === "string") cwd = payload.cwd;
          if (!parentId && typeof payload.parent_thread_id === "string") {
            parentId = payload.parent_thread_id;
          }
          if (!parentId && typeof payload.forked_from_id === "string") {
            parentId = payload.forked_from_id;
          }
          if (typeof payload.model === "string") model = payload.model;
          if (obj.type === "turn.completed" && obj.usage && typeof obj.usage === "object") {
            const u = obj.usage as Record<string, unknown>;
            inputTokens += Number(u.input_tokens ?? 0);
            cacheReadTokens += Number(u.cached_input_tokens ?? 0);
            outputTokens += Number(u.output_tokens ?? 0);
            msgCount++;
          } else if (obj.type === "event_msg" && payload.type === "token_count" && payload.info) {
            const info = payload.info as Record<string, unknown>;
            const last = info.last_token_usage as Record<string, unknown> | undefined;
            if (last) {
              inputTokens += Number(last.input_tokens ?? 0);
              cacheReadTokens += Number(last.cached_input_tokens ?? 0);
              outputTokens += Number(last.output_tokens ?? 0);
            }
          } else if (obj.type === "item.completed" && obj.item && typeof obj.item === "object") {
            const it = obj.item as Record<string, unknown>;
            if (it.type === "agent_message" && typeof it.text === "string" && !preview) {
              preview = it.text.slice(0, 160);
            }
            msgCount++;
          }
        }

        const est = estimateCostUsd("codex", model, {
          inputTokens,
          outputTokens,
          cacheReadTokens,
        });
        samples.push({
          id: sessionId,
          harness: "codex",
          source: "codex-jsonl",
          title: preview.slice(0, 60) || `Codex ${sessionId.slice(0, 8)}`,
          cwd,
          model,
          messageCount: msgCount,
          inputTokens,
          outputTokens,
          cacheReadTokens,
          actualUsd: est.actualUsd,
          baselineUsd: est.actualUsd + est.savedUsd,
          savedUsd: est.savedUsd,
          timestampMs: item.mtimeMs,
          preview,
          isSubSession: Boolean(parentId),
          parentId,
          agentRole: parentId ? "subagent" : null,
        });
      } catch {
        // ignore unreadable file
      }
    }

    return { samples, fileCount };
  }

  private getSamples(windowDays: number, force = false): {
    samples: RawUsageSample[];
    counts: TelemetryOverview["sources"];
  } {
    const now = Date.now();
    const cutoffMs = now - windowDays * 86_400_000;

    if (!force && this.cache && this.cache.expiresAt > now && this.cache.windowDays >= windowDays) {
      const filtered =
        this.cache.windowDays === windowDays
          ? this.cache.samples
          : this.cache.samples.filter((s) => s.timestampMs >= cutoffMs);
      return { samples: filtered, counts: this.cache.counts };
    }

    const claude = this.scanClaudeJsonl(cutoffMs);
    const hermes = this.scanHermesDb(cutoffMs);
    const agy = this.scanAgyDb(cutoffMs);
    const codex = this.scanCodexJsonl(cutoffMs);
    const runs = this.db.listRuns(500, cutoffMs);

    const runSamples: RawUsageSample[] = runs.map((r) => ({
      id: r.id,
      harness: r.harness,
      source: "orchestrator",
      title: r.prompt.slice(0, 72),
      cwd: null,
      model: r.model,
      messageCount: 1,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      cacheReadTokens: r.cacheReadTokens,
      actualUsd: r.costUsd,
      baselineUsd: r.baselineCostUsd,
      savedUsd: r.savedUsd,
      timestampMs: r.startedAt,
      preview: r.prompt.slice(0, 140),
      isSubSession: false,
      parentId: null,
      agentRole: null,
    }));

    const orchSubs = this.db.listThreads().filter((t) => Boolean(t.parentThreadId)).length;
    const samples = [...runSamples, ...claude.samples, ...hermes.samples, ...agy.samples, ...codex.samples];
    const counts = {
      claudeJsonlFiles: claude.fileCount,
      claudeSubagentFiles: claude.subagentFileCount,
      hermesDbSessions: hermes.totalCount,
      hermesSubSessions: hermes.subCount,
      agyDbConversations: agy.totalCount,
      agySubConversations: agy.subCount,
      codexJsonlFiles: codex.fileCount,
      orchestratorRuns: runs.length,
      orchestratorSubSessions: orchSubs,
    };

    this.cache = { expiresAt: now + 15_000, windowDays, samples, counts };
    return { samples, counts };
  }

  getActivityHeatmap(
    rawDays = 365,
    opts?: { projectId?: string; force?: boolean }
  ): ActivityHeatmapResponse {
    const days = Math.max(30, Math.min(371, Math.round(Number.isFinite(rawDays) ? rawDays : 365)));
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Align start date cleanly to Sunday so the GitHub-style 7-row grid aligns week by week
    const rawStart = new Date(today.getTime() - (days - 1) * 86_400_000);
    const startDateObj = new Date(rawStart.getTime() - rawStart.getDay() * 86_400_000);
    const spanDays = Math.round((today.getTime() - startDateObj.getTime()) / 86_400_000) + 1;
    const cutoffMs = startDateObj.getTime();

    const { samples } = this.getSamples(spanDays + 2, Boolean(opts?.force));
    const projectPath = opts?.projectId ? this.db.getProject(opts.projectId)?.path ?? null : null;
    const normalizedProjPath = projectPath ? path.resolve(projectPath) : null;

    const buckets = new Map<string, ActivityHeatmapDay>();
    const orderedKeys: string[] = [];
    for (let i = 0; i < spanDays; i++) {
      const dk = dayKey(startDateObj.getTime() + i * 86_400_000);
      orderedKeys.push(dk);
      buckets.set(dk, {
        date: dk,
        count: 0,
        level: 0,
        sessionsCount: 0,
        runsCount: 0,
        todosCompleted: 0,
        knowledgeCount: 0,
        scheduleRuns: 0,
        totalTokens: 0,
        savedUsd: 0,
        byHarness: { hermes: 0, agy: 0, claude: 0, codex: 0 },
      });
    }

    for (const s of samples) {
      if (s.timestampMs < cutoffMs) continue;
      if (normalizedProjPath && s.cwd) {
        const resolvedCwd = path.resolve(s.cwd);
        if (resolvedCwd !== normalizedProjPath && !resolvedCwd.startsWith(normalizedProjPath + path.sep)) {
          continue;
        }
      }
      const dk = dayKey(s.timestampMs);
      const bucket = buckets.get(dk);
      if (!bucket) continue;
      if (s.source === "orchestrator") {
        bucket.runsCount += 1;
      } else {
        bucket.sessionsCount += 1;
      }
      bucket.count += 1;
      bucket.byHarness[s.harness] = (bucket.byHarness[s.harness] ?? 0) + 1;
      bucket.totalTokens += s.inputTokens + s.outputTokens;
      bucket.savedUsd = Number((bucket.savedUsd + s.savedUsd).toFixed(4));
    }

    for (const ts of this.db.listCompletedTodoTimestamps(cutoffMs, opts?.projectId)) {
      const bucket = buckets.get(dayKey(ts));
      if (!bucket) continue;
      bucket.todosCompleted += 1;
      bucket.count += 1;
    }

    for (const ts of this.db.listKnowledgeTimestamps(cutoffMs, opts?.projectId)) {
      const bucket = buckets.get(dayKey(ts));
      if (!bucket) continue;
      bucket.knowledgeCount += 1;
      bucket.count += 1;
    }

    if (!opts?.projectId) {
      for (const ts of this.db.listScheduleLogTimestamps(cutoffMs)) {
        const bucket = buckets.get(dayKey(ts));
        if (!bucket) continue;
        bucket.scheduleRuns += 1;
        bucket.count += 1;
      }
    }

    const entries = orderedKeys.map((k) => buckets.get(k)!);
    const nonZeroCounts = entries
      .map((e) => e.count)
      .filter((c) => c > 0)
      .sort((a, b) => a - b);

    const maxDayCount = nonZeroCounts.length > 0 ? nonZeroCounts[nonZeroCounts.length - 1] : 0;
    const p95 =
      nonZeroCounts.length > 0
        ? nonZeroCounts[Math.min(nonZeroCounts.length - 1, Math.floor(nonZeroCounts.length * 0.92))]
        : 0;
    const scaleBase = Math.max(4, p95 || maxDayCount);

    let totalContributions = 0;
    let activeDays = 0;
    let totalTokens = 0;
    let totalSavedUsd = 0;
    let longestStreak = 0;
    let runningStreak = 0;

    for (const entry of entries) {
      if (entry.count > 0) {
        activeDays += 1;
        runningStreak += 1;
        if (runningStreak > longestStreak) longestStreak = runningStreak;
        const ratio = entry.count / scaleBase;
        entry.level = ratio >= 0.85 ? 4 : ratio >= 0.55 ? 3 : ratio >= 0.25 ? 2 : 1;
      } else {
        runningStreak = 0;
        entry.level = 0;
      }
      totalContributions += entry.count;
      totalTokens += entry.totalTokens;
      totalSavedUsd += entry.savedUsd;
    }

    // Current streak: count backwards from today (or yesterday if today hasn't logged activity yet)
    let currentStreak = 0;
    let idx = entries.length - 1;
    if (idx >= 0 && entries[idx].count === 0) {
      idx -= 1;
    }
    while (idx >= 0 && entries[idx].count > 0) {
      currentStreak += 1;
      idx -= 1;
    }

    return {
      days: spanDays,
      startDate: orderedKeys[0] ?? dayKey(startDateObj.getTime()),
      endDate: orderedKeys[orderedKeys.length - 1] ?? dayKey(today.getTime()),
      totalContributions,
      activeDays,
      currentStreak,
      longestStreak,
      totalTokens,
      totalSavedUsd: Number(totalSavedUsd.toFixed(4)),
      maxDayCount,
      entries,
    };
  }

  getOverview(windowDays = 14, force = false): TelemetryOverview {
    const { samples, counts } = this.getSamples(windowDays, force);
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayMs = todayStart.getTime();

    const dayBuckets = new Map<string, DailySeriesPoint>();
    for (let i = windowDays - 1; i >= 0; i--) {
      const d = dayKey(Date.now() - i * 86_400_000);
      dayBuckets.set(d, {
        date: d,
        claudeTokens: 0,
        hermesTokens: 0,
        agyTokens: 0,
        codexTokens: 0,
        actualUsd: 0,
        savedUsd: 0,
      });
    }

    const modelMap = new Map<string, ModelUsageRow>();

    let claudeTokens = 0;
    let hermesTokens = 0;
    let agyTokens = 0;
    let codexTokens = 0;
    let totalInput = 0;
    let cacheReadTokens = 0;
    let actualUsd = 0;
    let claudeOnlyBaselineUsd = 0;
    let estimatedSavingsUsd = 0;

    const today = {
      claudeTokens: 0,
      claudeUsd: 0,
      hermesTokens: 0,
      hermesUsd: 0,
      agyTokens: 0,
      agyUsd: 0,
      codexTokens: 0,
      codexUsd: 0,
      totalUsd: 0,
      savedUsd: 0,
    };

    for (const s of samples) {
      const tok = s.inputTokens + s.outputTokens;
      totalInput += s.inputTokens;
      cacheReadTokens += s.cacheReadTokens;
      actualUsd += s.actualUsd;
      claudeOnlyBaselineUsd += s.baselineUsd;
      estimatedSavingsUsd += s.savedUsd;

      if (s.harness === "claude") claudeTokens += tok;
      if (s.harness === "hermes") hermesTokens += tok;
      if (s.harness === "agy") agyTokens += tok;
      if (s.harness === "codex") codexTokens += tok;

      if (s.timestampMs >= todayMs) {
        if (s.harness === "claude") {
          today.claudeTokens += tok;
          today.claudeUsd += s.actualUsd;
        } else if (s.harness === "hermes") {
          today.hermesTokens += tok;
          today.hermesUsd += s.actualUsd;
        } else if (s.harness === "agy") {
          today.agyTokens += tok;
          today.agyUsd += s.actualUsd;
        } else if (s.harness === "codex") {
          today.codexTokens += tok;
          today.codexUsd += s.actualUsd;
        }
        today.totalUsd += s.actualUsd;
        today.savedUsd += s.savedUsd;
      }

      const dk = dayKey(s.timestampMs);
      const bucket = dayBuckets.get(dk);
      if (bucket) {
        if (s.harness === "claude") bucket.claudeTokens += tok;
        if (s.harness === "hermes") bucket.hermesTokens += tok;
        if (s.harness === "agy") bucket.agyTokens += tok;
        if (s.harness === "codex") bucket.codexTokens += tok;
        bucket.actualUsd = Number((bucket.actualUsd + s.actualUsd).toFixed(4));
        bucket.savedUsd = Number((bucket.savedUsd + s.savedUsd).toFixed(4));
      }

      const mk = `${s.harness}::${s.model}`;
      const existing = modelMap.get(mk) ?? {
        harness: s.harness,
        model: s.model,
        sessions: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        actualUsd: 0,
        savedUsd: 0,
      };
      existing.sessions += 1;
      existing.inputTokens += s.inputTokens;
      existing.outputTokens += s.outputTokens;
      existing.cacheReadTokens += s.cacheReadTokens;
      existing.actualUsd = Number((existing.actualUsd + s.actualUsd).toFixed(4));
      existing.savedUsd = Number((existing.savedUsd + s.savedUsd).toFixed(4));
      modelMap.set(mk, existing);
    }

    const totalTokens = claudeTokens + hermesTokens + agyTokens + codexTokens;
    const offloadedTokenSharePct =
      totalTokens > 0 ? Math.round(((hermesTokens + agyTokens + codexTokens) / totalTokens) * 100) : 0;
    const cacheHitRatePct =
      totalInput > 0 ? Math.round((cacheReadTokens / totalInput) * 100) : 0;

    return {
      windowDays,
      totals: {
        totalTokens,
        claudeTokens,
        hermesTokens,
        agyTokens,
        codexTokens,
        cacheReadTokens,
        cacheHitRatePct,
        actualUsd: Number(actualUsd.toFixed(4)),
        claudeOnlyBaselineUsd: Number(claudeOnlyBaselineUsd.toFixed(4)),
        estimatedSavingsUsd: Number(estimatedSavingsUsd.toFixed(4)),
        offloadedTokenSharePct,
      },
      today: {
        ...today,
        claudeUsd: Number(today.claudeUsd.toFixed(4)),
        hermesUsd: Number(today.hermesUsd.toFixed(4)),
        agyUsd: Number(today.agyUsd.toFixed(4)),
        codexUsd: Number(today.codexUsd.toFixed(4)),
        totalUsd: Number(today.totalUsd.toFixed(4)),
        savedUsd: Number(today.savedUsd.toFixed(4)),
      },
      dailySeries: Array.from(dayBuckets.values()),
      byModel: Array.from(modelMap.values()).sort(
        (a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens)
      ),
      sources: counts,
    };
  }

  listUnifiedSessions(filter?: {
    harness?: HarnessId;
    query?: string;
    scope?: "all" | "main" | "sub";
    parentId?: string;
  }): NativeSessionSummary[] {
    const { samples } = this.getSamples(30, false);

    const threads = this.db.listThreads();
    const orchChildCounts = new Map<string, number>();
    for (const t of threads) {
      if (t.parentThreadId) {
        orchChildCounts.set(t.parentThreadId, (orchChildCounts.get(t.parentThreadId) ?? 0) + 1);
      }
    }

    const threadSummaries: NativeSessionSummary[] = threads.map((t) => {
      const proj = this.db.getProject(t.projectId);
      const msgs = this.db.listMessages(t.id);
      return {
        id: t.id,
        harness: t.activeHarness,
        source: "orchestrator",
        title: t.title,
        cwd: proj?.path ?? null,
        model: t.activeModel || t.activeHarness,
        messageCount: msgs.length,
        inputTokens: t.totalInputTokens,
        outputTokens: t.totalOutputTokens,
        cacheReadTokens: t.totalCacheReadTokens,
        estimatedCostUsd: t.totalCostUsd,
        updatedAt: t.updatedAt,
        preview: msgs[msgs.length - 1]?.content.slice(0, 140) || "Unified Braid thread",
        isSubSession: Boolean(t.parentThreadId),
        parentId: t.parentThreadId,
        agentRole: t.subagentRole,
        subSessionCount: orchChildCounts.get(t.id) ?? 0,
        status: t.status,
      };
    });

    const nativeSamples = samples.filter((s) => s.source !== "orchestrator");
    const nativeChildCounts = new Map<string, number>();
    for (const s of nativeSamples) {
      if (s.parentId) {
        nativeChildCounts.set(s.parentId, (nativeChildCounts.get(s.parentId) ?? 0) + 1);
      }
    }

    const nativeSummaries: NativeSessionSummary[] = nativeSamples.map((s) => ({
      id: s.id,
      harness: s.harness,
      source: s.source,
      title: s.title,
      cwd: s.cwd,
      model: s.model,
      messageCount: s.messageCount,
      inputTokens: s.inputTokens,
      outputTokens: s.outputTokens,
      cacheReadTokens: s.cacheReadTokens,
      estimatedCostUsd: s.actualUsd,
      updatedAt: s.timestampMs,
      preview: s.preview,
      isSubSession: s.isSubSession,
      parentId: s.parentId,
      agentRole: s.agentRole,
      subSessionCount: nativeChildCounts.get(s.id) ?? 0,
    }));

    const dismissed = this.db.getDismissedSessionKeys();
    let combined = [...threadSummaries, ...nativeSummaries].filter(
      (s) => !dismissed.has(`${s.source}:${s.id}`) && (!s.parentId || !dismissed.has(`${s.source}:${s.parentId}`))
    );
    if (filter?.harness) {
      combined = combined.filter((s) => s.harness === filter.harness);
    }
    if (filter?.parentId) {
      combined = combined.filter((s) => s.parentId === filter.parentId);
    } else if (filter?.scope === "main") {
      combined = combined.filter((s) => !s.isSubSession);
    } else if (filter?.scope === "sub") {
      combined = combined.filter((s) => s.isSubSession);
    }
    if (filter?.query?.trim()) {
      const q = filter.query.toLowerCase();
      combined = combined.filter(
        (s) =>
          s.title.toLowerCase().includes(q) ||
          s.preview.toLowerCase().includes(q) ||
          (s.cwd || "").toLowerCase().includes(q) ||
          (s.model || "").toLowerCase().includes(q) ||
          (s.agentRole || "").toLowerCase().includes(q) ||
          (s.parentId || "").toLowerCase().includes(q)
      );
    }
    combined.sort((a, b) => b.updatedAt - a.updatedAt);
    return combined.slice(0, 220);
  }
}
