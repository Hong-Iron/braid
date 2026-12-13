import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  execQuick,
  resolveBinary,
  spawnLineStream,
  type AdapterRunOptions,
  type AdapterRunResult,
  type HarnessAdapter,
} from "./base.js";
import type { EffortLevel, HarnessModelOption, HarnessStatus } from "../types.js";

function discoverHermesModels(profileActiveModel: string | null): {
  activeModel: string | null;
  modelOptions: HarnessModelOption[];
} {
  const hermesDir = path.join(os.homedir(), ".hermes");
  const seen = new Map<string, HarnessModelOption>();
  const add = (opt: HarnessModelOption) => {
    const id = opt.id.trim();
    if (!id || seen.has(id)) return;
    seen.set(id, { ...opt, id });
  };

  let configDefaultModel: string | null = null;

  // 1. Parse non-secret model section from ~/.hermes/config.yaml
  const configPath = path.join(hermesDir, "config.yaml");
  if (fs.existsSync(configPath)) {
    try {
      const raw = fs.readFileSync(configPath, "utf8");
      const lines = raw.split("\n");
      let inModelBlock = false;
      for (const line of lines) {
        if (/^model:\s*$/.test(line)) {
          inModelBlock = true;
          continue;
        }
        if (inModelBlock && /^\S/.test(line)) {
          inModelBlock = false;
        }
        if (inModelBlock) {
          const dm = line.match(/^\s+default:\s*["']?([^"'\s#]+)["']?/);
          if (dm?.[1]) configDefaultModel = dm[1];
        }
        const fm = line.match(/^fallback_model:\s*["']?([^"'\s#]+)["']?/);
        if (fm?.[1] && fm[1] !== "null" && fm[1] !== "None") {
          add({ id: fm[1], label: fm[1], group: "로컬 · 커스텀 서버" });
        }
      }
    } catch {
      // ignore unreadable config
    }
  }

  const activeModel = profileActiveModel || configDefaultModel || "qwen4-35b";
  if (activeModel) {
    add({
      id: activeModel,
      label: `${activeModel} (활성 기본)`,
      group: "로컬 · 커스텀 서버",
      isDefault: true,
    });
  }

  // 2. Read cached server endpoint models (~/.hermes/cache/endpoint_model_metadata.json)
  const endpointMetaPath = path.join(hermesDir, "cache", "endpoint_model_metadata.json");
  if (fs.existsSync(endpointMetaPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(endpointMetaPath, "utf8")) as Record<
        string,
        { models?: Record<string, { name?: string; context_length?: number }> }
      >;
      for (const entry of Object.values(data)) {
        if (!entry?.models || typeof entry.models !== "object") continue;
        for (const [mId, info] of Object.entries(entry.models)) {
          const ctx = typeof info?.context_length === "number" ? info.context_length : undefined;
          const ctxStr = ctx ? ` · ${Math.round(ctx / 1000)}k` : "";
          const existing = seen.get(mId);
          if (existing) {
            existing.contextLength = ctx;
            if (!existing.label.includes("k)") && ctxStr) {
              existing.label = `${mId}${existing.isDefault ? " (활성 기본" + ctxStr + ")" : " (" + ctxStr.slice(3) + ")"}`;
            }
          } else {
            add({
              id: mId,
              label: ctxStr ? `${mId} (${ctxStr.slice(3)})` : mId,
              group: "로컬 · 커스텀 서버",
              contextLength: ctx,
            });
          }
        }
      }
    } catch {
      // ignore
    }
  }

  // 3. Recently used models from ~/.hermes/state.db
  const stateDbPath = path.join(hermesDir, "state.db");
  if (fs.existsSync(stateDbPath)) {
    try {
      const sdb = new DatabaseSync(stateDbPath, { readOnly: true });
      const rows = sdb
        .prepare("SELECT DISTINCT model FROM sessions WHERE model IS NOT NULL AND model != '' ORDER BY started_at DESC LIMIT 20")
        .all() as Array<{ model?: string }>;
      sdb.close();
      for (const r of rows) {
        if (r.model) {
          add({ id: r.model, label: r.model, group: "최근 사용" });
        }
      }
    } catch {
      // ignore
    }
  }

  // 4. Hermes curated catalog (~/.hermes/cache/model_catalog.json)
  const catalogPath = path.join(hermesDir, "cache", "model_catalog.json");
  if (fs.existsSync(catalogPath)) {
    try {
      const cat = JSON.parse(fs.readFileSync(catalogPath, "utf8")) as {
        providers?: Record<string, { models?: Array<{ id?: string } | string> }>;
      };
      const orModels = cat.providers?.openrouter?.models ?? [];
      for (const item of orModels.slice(0, 28)) {
        const mId = typeof item === "string" ? item : item?.id;
        if (mId) {
          add({ id: mId, label: mId, group: "Hermes 카탈로그" });
        }
      }
    } catch {
      // ignore
    }
  }

  // Fallback baseline options if catalog is absent
  if (seen.size < 2) {
    add({ id: "qwen4-35b", label: "qwen4-35b", group: "로컬 · 커스텀 서버" });
    add({ id: "anthropic/claude-sonnet-5.5", label: "anthropic/claude-sonnet-5.5", group: "Hermes 카탈로그" });
    add({ id: "openai/gpt-5.5", label: "openai/gpt-5.5", group: "Hermes 카탈로그" });
  }

  return {
    activeModel,
    modelOptions: Array.from(seen.values()),
  };
}

function mapHermesReasoning(effort?: EffortLevel): string | null {
  if (!effort) return null;
  return effort; // low, medium, high, xhigh, max all match Hermes --reasoning!
}

export class HermesAdapter implements HarnessAdapter {
  public readonly id = "hermes" as const;

  async detectStatus(): Promise<HarnessStatus> {
    const bin = resolveBinary("hermes");
    let version: string | null = null;
    let activeModel: string | null = "qwen4-35b";
    let quotaSummary: unknown = null;
    const notes: string[] = [];

    if (bin) {
      const [verRes, profRes, usageRes] = await Promise.all([
        execQuick(bin, ["--version"]),
        execQuick(bin, ["profile", "list"]),
        execQuick(bin, ["usage", "--json"], 4000),
      ]);

      if (verRes.ok) {
        const firstLine = verRes.stdout.split("\n")[0]?.trim();
        version = firstLine || verRes.stdout.trim();
      }
      if (profRes.ok) {
        for (const line of profRes.stdout.split("\n")) {
          const match = line.match(/◆\S+\s+(\S+)/);
          if (match?.[1]) {
            activeModel = match[1];
          }
        }
      }
      if (usageRes.ok) {
        try {
          quotaSummary = JSON.parse(usageRes.stdout);
        } catch {
          quotaSummary = usageRes.stdout.trim();
        }
      } else {
        notes.push("로컬 서버 모델(provider: server) 구동 감지 — 탐색·요약·정기 모니터링에 실질 토큰 비용 $0!");
      }
      notes.push("네이티브 stream-json, SQLite 영구 메모리/세션, Cron, MCP, 60+ 커넥터 지원");
    } else {
      notes.push("Hermes Agent CLI가 감지되지 않았습니다.");
    }

    const discovered = discoverHermesModels(activeModel);
    activeModel = discovered.activeModel;
    const modelOptions = discovered.modelOptions;
    const models = modelOptions.map((m) => m.id);

    return {
      id: "hermes",
      name: "Hermes Agent",
      installed: Boolean(bin),
      binaryPath: bin,
      version,
      activeModel,
      models,
      modelOptions,
      costTier: "free-local",
      strengths: [
        "로컬 LLM ($0) 기반 대용량 탐색 · 로그 분석 · 핸드오프 압축",
        "상시 Cron 스케줄링 · 영구 메모리 · 메시징 게이트웨이",
        "60+ 호스트 커넥터 & 다중 프로파일",
      ],
      installCommand: "curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash",
      notes,
      quotaSummary,
    };
  }

  async run(options: AdapterRunOptions): Promise<AdapterRunResult> {
    const bin = resolveBinary("hermes");
    const startedAt = Date.now();
    if (!bin) {
      const err = "hermes CLI가 설치되어 있지 않습니다.";
      options.onEvent({ type: "error", harness: "hermes", error: err, timestamp: Date.now() });
      return {
        text: "",
        thinking: "",
        nativeSessionId: null,
        model: options.model || "qwen4-35b",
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

    const fullPrompt = options.systemAppend
      ? `${options.systemAppend}\n\n---\n\n${options.prompt}`
      : options.prompt;

    const args: string[] = [
      "chat",
      "--query-file",
      "-",
      "--oneshot",
      "--format",
      "stream-json",
      "--in",
      options.cwd,
      "--accept-hooks",
    ];

    if (options.model) {
      args.push("-m", options.model);
    }
    const reasoning = mapHermesReasoning(options.effort);
    if (reasoning) {
      args.push("--reasoning", reasoning);
    }
    if (options.nativeSessionId) {
      args.push("--resume", options.nativeSessionId);
    }
    if (options.useWorktree) {
      args.push("--worktree");
    }
    if (options.permissionMode === "bypass" || options.permissionMode === "auto") {
      args.push("--yolo");
    }

    let text = "";
    let nativeSessionId: string | null = options.nativeSessionId ?? null;
    let resolvedModel = options.model || "qwen4-35b";
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let errorMsg: string | undefined;

    const { exitCode, stderr } = await spawnLineStream(bin, args, {
      cwd: options.cwd,
      stdinText: fullPrompt,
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
          if (typeof obj.session_id === "string" && obj.session_id) {
            nativeSessionId = obj.session_id;
          }
          if (typeof obj.model === "string" && obj.model) {
            resolvedModel = obj.model;
          }
          options.onEvent({
            type: "init",
            harness: "hermes",
            model: resolvedModel,
            nativeSessionId: nativeSessionId ?? undefined,
            timestamp: now,
          });
          return;
        }

        if (type === "text" && typeof obj.text === "string") {
          text += obj.text;
          options.onEvent({
            type: "text_delta",
            harness: "hermes",
            text: obj.text,
            timestamp: now,
          });
          return;
        }

        if (type === "tool_use") {
          const id = String(obj.tool_call_id ?? `htool_${now}`);
          const name = String(obj.name ?? "tool");
          options.onEvent({
            type: "tool_use",
            harness: "hermes",
            toolCall: {
              id,
              name,
              input: (obj.input as Record<string, unknown>) ?? {},
              status: "running",
            },
            timestamp: now,
          });
          return;
        }

        if (type === "tool_result") {
          const id = String(obj.tool_call_id ?? `htool_${now}`);
          const name = String(obj.name ?? "tool");
          const isErr = Boolean(obj.is_error);
          options.onEvent({
            type: "tool_result",
            harness: "hermes",
            toolCall: {
              id,
              name,
              output: String(obj.output ?? "").slice(0, 6000),
              durationMs: Number(obj.duration_ms ?? 0),
              isError: isErr,
              status: isErr ? "error" : "done",
            },
            timestamp: now,
          });
          return;
        }

        if (type === "result") {
          if (typeof obj.session_id === "string" && obj.session_id) {
            nativeSessionId = obj.session_id;
          }
          if (!text && typeof obj.text === "string") {
            text = obj.text;
          }
          const tokens = obj.tokens as Record<string, unknown> | undefined;
          if (tokens) {
            inputTokens = Number(tokens.input ?? 0);
            outputTokens = Number(tokens.output ?? 0);
            cacheReadTokens = Number(tokens.cache_read ?? 0);
          }
          if (typeof obj.error === "string" && obj.error) {
            errorMsg = obj.error;
          }
        }
      },
    });

    // Fallback: parse `session_id: xxx` from stderr if init/result didn't include it
    if (!nativeSessionId && stderr) {
      const m = stderr.match(/session_id:\s*(\S+)/);
      if (m?.[1]) nativeSessionId = m[1];
    }

    const durationMs = Date.now() - startedAt;
    if (exitCode !== 0 && !errorMsg) {
      errorMsg = stderr.trim() || `hermes exited with code ${exitCode}`;
    }

    return {
      text,
      thinking: "",
      nativeSessionId,
      model: resolvedModel,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      thinkingTokens: 0,
      costUsd: null, // calculated by router pricing (0 for local models!)
      durationMs,
      exitCode,
      error: errorMsg,
    };
  }
}
