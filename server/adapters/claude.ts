import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  execQuick,
  resolveBinary,
  spawnLineStream,
  type AdapterRunOptions,
  type AdapterRunResult,
  type HarnessAdapter,
} from "./base.js";
import type { HarnessModelOption, HarnessStatus, PermissionMode } from "../types.js";
import { detectUsageLimit } from "./limits.js";

function discoverClaudeModels(): {
  activeModel: string;
  modelOptions: HarnessModelOption[];
} {
  const claudeDir = path.join(os.homedir(), ".claude");
  const seen = new Map<string, HarnessModelOption>();
  const add = (opt: HarnessModelOption) => {
    const id = opt.id.trim();
    if (!id || id === "<synthetic>" || seen.has(id)) return;
    seen.set(id, { ...opt, id });
  };

  let activeModel = "sonnet";
  const settingsModelIds: string[] = [];

  // 1. Read non-secret model keys from ~/.claude/settings.json
  const settingsPath = path.join(claudeDir, "settings.json");
  if (fs.existsSync(settingsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as {
        model?: unknown;
        modelSettings?: Record<string, unknown>;
      };
      if (typeof parsed.model === "string" && parsed.model.trim()) {
        activeModel = parsed.model.trim();
      }
      if (parsed.modelSettings && typeof parsed.modelSettings === "object") {
        for (const k of Object.keys(parsed.modelSettings)) {
          if (k && k !== "<synthetic>") settingsModelIds.push(k);
        }
      }
    } catch {
      // ignore
    }
  }

  // Official Claude CLI short aliases
  add({
    id: "sonnet",
    label: activeModel === "sonnet" ? "sonnet (Claude 기본)" : "sonnet (최신 Sonnet 별칭)",
    group: "Claude CLI 별칭",
    isDefault: activeModel === "sonnet",
  });
  add({
    id: "opus",
    label: activeModel === "opus" ? "opus (Claude 기본)" : "opus (최신 Opus 별칭)",
    group: "Claude CLI 별칭",
    isDefault: activeModel === "opus",
  });
  add({
    id: "haiku",
    label: activeModel === "haiku" ? "haiku (Claude 기본)" : "haiku (초저토큰 · 5h 리뉴얼)",
    group: "Claude CLI 별칭",
    isDefault: activeModel === "haiku",
  });

  if (!seen.has(activeModel)) {
    add({
      id: activeModel,
      label: `${activeModel} (Claude 기본)`,
      group: "로컬 설정 · 최근 사용",
      isDefault: true,
    });
  }

  for (const mId of settingsModelIds) {
    add({ id: mId, label: `${mId} (settings.json)`, group: "로컬 설정 · 최근 사용" });
  }

  // 2. Scan up to 25 most recent ~/.claude/projects/*/*.jsonl files for actual observed model IDs
  const projectsDir = path.join(claudeDir, "projects");
  if (fs.existsSync(projectsDir)) {
    try {
      const files: Array<{ full: string; mtime: number }> = [];
      for (const d of fs.readdirSync(projectsDir, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const pdir = path.join(projectsDir, d.name);
        for (const f of fs.readdirSync(pdir, { withFileTypes: true })) {
          if (!f.isFile() || !f.name.endsWith(".jsonl")) continue;
          const full = path.join(pdir, f.name);
          try {
            files.push({ full, mtime: fs.statSync(full).mtimeMs });
          } catch {
            // ignore
          }
        }
      }
      files.sort((a, b) => b.mtime - a.mtime);

      const observed = new Set<string>();
      for (const entry of files.slice(0, 25)) {
        try {
          const fd = fs.openSync(entry.full, "r");
          const buf = Buffer.alloc(65_536);
          const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
          fs.closeSync(fd);
          const snippet = buf.toString("utf8", 0, bytes);
          const regex = /"model"\s*:\s*"([^"]+)"/g;
          let m: RegExpExecArray | null;
          while ((m = regex.exec(snippet)) !== null) {
            if (m[1] && m[1] !== "<synthetic>") observed.add(m[1]);
          }
        } catch {
          // ignore
        }
      }
      for (const mId of Array.from(observed).sort().reverse()) {
        add({ id: mId, label: mId, group: "로컬 설정 · 최근 사용" });
      }
    } catch {
      // ignore
    }
  }

  // Ensure standard concrete models are always selectable
  for (const fallback of [
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-haiku-4-5",
    "claude-sonnet-4-6",
    "claude-opus-4-6",
  ]) {
    add({ id: fallback, label: fallback, group: "Claude 모델 ID" });
  }

  return {
    activeModel,
    modelOptions: Array.from(seen.values()),
  };
}

function mapClaudePermissionMode(mode?: PermissionMode): string | null {
  switch (mode) {
    case "acceptEdits":
      return "acceptEdits";
    case "plan":
      return "plan";
    case "auto":
      return "auto";
    case "bypass":
      return "bypassPermissions";
    case "default":
    default:
      return "acceptEdits";
  }
}

export class ClaudeAdapter implements HarnessAdapter {
  public readonly id = "claude" as const;

  async detectStatus(): Promise<HarnessStatus> {
    const bin = resolveBinary("claude");
    let version: string | null = null;
    const notes: string[] = [];

    if (bin) {
      const res = await execQuick(bin, ["--version"]);
      if (res.ok) {
        version = res.stdout.trim();
      }
      notes.push("네이티브 stream-json 스트리밍, 세션 재개(--resume), 예산 제한(--max-budget-usd), Worktree 지원");
    } else {
      notes.push("Claude Code CLI가 감지되지 않았습니다.");
    }

    const discovered = discoverClaudeModels();

    return {
      id: "claude",
      name: "Claude Code",
      installed: Boolean(bin),
      binaryPath: bin,
      version,
      activeModel: discovered.activeModel,
      models: discovered.modelOptions.map((m) => m.id),
      modelOptions: discovered.modelOptions,
      costTier: "premium-api",
      strengths: [
        "고정밀 멀티파일 리팩터링 & 코드 구현",
        "복잡한 디버깅 & 아키텍처 난제 해결",
        "Prompt Cache & Effort/Budget 정밀 제어",
      ],
      installCommand: "npm install -g @anthropic-ai/claude-code",
      notes,
    };
  }

  async run(options: AdapterRunOptions): Promise<AdapterRunResult> {
    const bin = resolveBinary("claude");
    const startedAt = Date.now();
    if (!bin) {
      const err = "claude CLI가 설치되어 있지 않습니다. PATH에 claude가 있는지 확인하세요.";
      options.onEvent({ type: "error", harness: "claude", error: err, timestamp: Date.now() });
      return {
        text: "",
        thinking: "",
        nativeSessionId: null,
        model: options.model || "sonnet",
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        thinkingTokens: 0,
        costUsd: 0,
        durationMs: 0,
        exitCode: 127,
        error: err,
      };
    }

    const args: string[] = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
    ];

    if (options.model) {
      args.push("--model", options.model);
    }
    if (options.effort) {
      args.push("--effort", options.effort);
    }
    if (options.nativeSessionId) {
      args.push("--resume", options.nativeSessionId);
    }
    const perm = mapClaudePermissionMode(options.permissionMode);
    if (perm) {
      args.push("--permission-mode", perm);
    }
    if (options.maxBudgetUsd && options.maxBudgetUsd > 0) {
      args.push("--max-budget-usd", String(options.maxBudgetUsd));
    }
    if (options.systemAppend) {
      args.push("--append-system-prompt", options.systemAppend);
    }
    if (options.useWorktree) {
      args.push("--worktree");
    }
    if (options.mcpConfigPath) {
      args.push("--mcp-config", options.mcpConfigPath);
    }
    if (options.noSessionPersistence && !options.nativeSessionId) {
      args.push("--no-session-persistence");
    }

    // Pass prompt via stdin (safe for any length/quotes)
    let text = "";
    let thinking = "";
    let sawPartialText = false;
    let sawPartialThinking = false;
    let nativeSessionId: string | null = options.nativeSessionId ?? null;
    let resolvedModel = options.model || "sonnet";
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let costUsd: number | null = null;
    let errorMsg: string | undefined;
    // Claude Code marks API failures on the assistant message: error "rate_limit" is its usage limit.
    let apiError: string | null = null;
    let apiErrorText = "";

    const toolStartMap = new Map<string, number>();

    const { exitCode, stderr } = await spawnLineStream(bin, args, {
      cwd: options.cwd,
      stdinText: options.prompt,
      signal: options.signal,
      onLine: (line) => {
        let obj: Record<string, unknown>;
        try {
          obj = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }

        const now = Date.now();
        const type = String(obj.type ?? "");

        if (type === "system" && obj.subtype === "init") {
          if (typeof obj.session_id === "string") nativeSessionId = obj.session_id;
          if (typeof obj.model === "string") resolvedModel = obj.model;
          options.onEvent({
            type: "init",
            harness: "claude",
            model: resolvedModel,
            nativeSessionId: nativeSessionId ?? undefined,
            timestamp: now,
          });
          return;
        }

        if (type === "stream_event" && obj.event && typeof obj.event === "object") {
          const ev = obj.event as Record<string, unknown>;
          if (ev.type === "content_block_delta" && ev.delta && typeof ev.delta === "object") {
            const delta = ev.delta as Record<string, unknown>;
            if (delta.type === "text_delta" && typeof delta.text === "string") {
              sawPartialText = true;
              text += delta.text;
              options.onEvent({
                type: "text_delta",
                harness: "claude",
                text: delta.text,
                timestamp: now,
              });
            } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
              sawPartialThinking = true;
              thinking += delta.thinking;
              options.onEvent({
                type: "thinking_delta",
                harness: "claude",
                text: delta.thinking,
                timestamp: now,
              });
            }
          }
          return;
        }

        if (type === "assistant" && obj.message && typeof obj.message === "object") {
          const message = obj.message as Record<string, unknown>;
          if (typeof message.model === "string" && message.model !== "<synthetic>") resolvedModel = message.model;
          const content = Array.isArray(message.content) ? message.content : [];
          if (typeof obj.error === "string" && obj.error) {
            apiError = obj.error;
            apiErrorText = content
              .map((c) => (c && typeof c === "object" && (c as { type?: unknown }).type === "text" ? String((c as { text?: unknown }).text ?? "") : ""))
              .join("")
              .trim();
          }
          for (const block of content) {
            if (!block || typeof block !== "object") continue;
            const b = block as Record<string, unknown>;
            if (b.type === "text" && typeof b.text === "string" && !sawPartialText) {
              text += b.text;
              options.onEvent({
                type: "text_delta",
                harness: "claude",
                text: b.text,
                timestamp: now,
              });
            } else if (b.type === "thinking" && typeof b.thinking === "string" && !sawPartialThinking) {
              thinking += b.thinking;
              options.onEvent({
                type: "thinking_delta",
                harness: "claude",
                text: b.thinking,
                timestamp: now,
              });
            } else if (b.type === "tool_use") {
              const id = String(b.id ?? `tool_${now}`);
              const name = String(b.name ?? "tool");
              toolStartMap.set(id, now);
              options.onEvent({
                type: "tool_use",
                harness: "claude",
                toolCall: {
                  id,
                  name,
                  input: (b.input as Record<string, unknown>) ?? {},
                  status: "running",
                },
                timestamp: now,
              });
            }
          }
          // Reset partial flags for next turn inside multi-step tool loop
          sawPartialText = false;
          sawPartialThinking = false;
          return;
        }

        if (type === "user" && obj.message && typeof obj.message === "object") {
          const message = obj.message as Record<string, unknown>;
          const content = Array.isArray(message.content) ? message.content : [];
          for (const block of content) {
            if (!block || typeof block !== "object") continue;
            const b = block as Record<string, unknown>;
            if (b.type === "tool_result") {
              const id = String(b.tool_use_id ?? "");
              const started = toolStartMap.get(id) ?? now;
              const isErr = Boolean(b.is_error);
              let outStr = "";
              if (typeof b.content === "string") {
                outStr = b.content;
              } else if (Array.isArray(b.content)) {
                outStr = b.content
                  .map((c) => (typeof c === "object" && c && "text" in c ? String((c as { text: unknown }).text) : JSON.stringify(c)))
                  .join("\n");
              } else if (b.content) {
                outStr = JSON.stringify(b.content);
              }
              options.onEvent({
                type: "tool_result",
                harness: "claude",
                toolCall: {
                  id,
                  name: "tool",
                  output: outStr.slice(0, 6000),
                  durationMs: Math.max(0, now - started),
                  isError: isErr,
                  status: isErr ? "error" : "done",
                },
                timestamp: now,
              });
            }
          }
          return;
        }

        if (type === "result") {
          if (typeof obj.session_id === "string") nativeSessionId = obj.session_id;
          if (!text && typeof obj.result === "string") {
            text = obj.result;
          }
          if (typeof obj.total_cost_usd === "number") {
            costUsd = obj.total_cost_usd;
          }
          const usage = obj.usage as Record<string, unknown> | undefined;
          if (usage) {
            inputTokens = Number(usage.input_tokens ?? 0);
            outputTokens = Number(usage.output_tokens ?? 0);
            cacheReadTokens = Number(usage.cache_read_input_tokens ?? 0);
          }
          if (obj.is_error) {
            const subtype = typeof obj.subtype === "string" ? obj.subtype : "";
            if (/budget/i.test(subtype)) {
              errorMsg = budgetStopMessage(options.maxBudgetUsd, options.budgetSource, costUsd);
            } else {
              errorMsg =
                typeof obj.result === "string" && obj.result
                  ? obj.result
                  : `Claude execution error${subtype ? ` (${subtype})` : ""}`;
            }
          }
        }
      },
    });

    const durationMs = Date.now() - startedAt;
    if (apiError && !errorMsg) {
      errorMsg = apiErrorText || `Claude API error: ${apiError}`;
    }
    if (exitCode !== 0 && !errorMsg) {
      errorMsg = stderr.trim() || `claude exited with code ${exitCode}`;
    }
    const usageLimit = detectUsageLimit("claude", errorMsg, { flagged: apiError === "rate_limit" });

    return {
      text,
      thinking,
      nativeSessionId,
      model: resolvedModel,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      thinkingTokens: 0,
      costUsd,
      durationMs,
      exitCode,
      error: errorMsg,
      usageLimit,
    };
  }
}

/**
 * Message for a Claude run that `--max-budget-usd` stopped (result subtype
 * `error_max_budget_usd`): names the cap and the role or rule that set it.
 */
export function budgetStopMessage(
  capUsd: number | undefined,
  source: string | undefined,
  spentUsd: number | null
): string {
  const cap = capUsd && capUsd > 0 ? `$${capUsd}` : "설정된 값";
  const from = source ? `${source}의 ` : "";
  const spent = typeof spentUsd === "number" ? ` (사용: $${Number(spentUsd.toFixed(4))})` : "";
  const where = source
    ? `${source}의 상한을 올리거나 비우면(상한 없음) 계속할 수 있습니다.`
    : "라우팅 규칙이나 프로젝트 역할의 상한을 올리거나 비우면(상한 없음) 계속할 수 있습니다.";
  return `Claude가 ${from}1회 비용 상한(${cap}, --max-budget-usd)에 도달해 중단했습니다${spent}. ${where}`;
}
