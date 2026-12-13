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

function discoverCodexModels(): {
  activeModel: string;
  modelOptions: HarnessModelOption[];
} {
  const codexDir = path.join(os.homedir(), ".codex");
  const seen = new Map<string, HarnessModelOption>();
  const add = (opt: HarnessModelOption) => {
    const id = opt.id.trim();
    if (!id || seen.has(id)) return;
    seen.set(id, { ...opt, id });
  };

  let activeModel = "gpt-5-codex";

  // 1. Read non-secret model setting from ~/.codex/config.toml if present
  const configPath = path.join(codexDir, "config.toml");
  if (fs.existsSync(configPath)) {
    try {
      const raw = fs.readFileSync(configPath, "utf8");
      const m = raw.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
      if (m?.[1]) {
        activeModel = m[1].trim();
        add({
          id: activeModel,
          label: `${activeModel} (config.toml 기본)`,
          group: "Codex 설정",
          isDefault: true,
        });
      }
    } catch {
      // ignore
    }
  }

  // 2. Curated OpenAI Codex models
  const curated: Array<{ id: string; label: string }> = [
    { id: "gpt-5-codex", label: "gpt-5-codex (표준 코딩)" },
    { id: "gpt-5.3-codex", label: "gpt-5.3-codex (고성능 코딩)" },
    { id: "gpt-5.4", label: "gpt-5.4 (범용 추론)" },
    { id: "codex-mini-latest", label: "codex-mini-latest (경량 · 5h 리뉴얼)" },
    { id: "o4-mini", label: "o4-mini (빠른 추론)" },
    { id: "o3", label: "o3 (심층 추론)" },
  ];
  for (const c of curated) {
    add({
      id: c.id,
      label: c.label,
      group: "OpenAI Codex 모델",
      isDefault: c.id === activeModel,
    });
  }

  return {
    activeModel,
    modelOptions: Array.from(seen.values()),
  };
}

function mapCodexSandbox(mode?: PermissionMode): string {
  switch (mode) {
    case "plan":
      return "read-only";
    case "bypass":
      return "danger-full-access";
    case "acceptEdits":
    case "auto":
    case "default":
    default:
      return "workspace-write";
  }
}

export class CodexAdapter implements HarnessAdapter {
  public readonly id = "codex" as const;

  async detectStatus(): Promise<HarnessStatus> {
    const bin = resolveBinary("codex");
    let version: string | null = null;
    const notes: string[] = [];

    if (bin) {
      const res = await execQuick(bin, ["--version"]);
      if (res.ok) {
        version = res.stdout.trim();
      }
      notes.push(
        "codex exec --json 스트리밍, exec resume 세션 이어받기, 샌드박스 제어, MCP 지연 로딩 지원"
      );
    } else {
      notes.push(
        "Codex CLI 미설치 상태입니다. 설치 후 재진단하면 즉시 활성화되며 그 전에는 자동 폴백됩니다."
      );
    }

    const discovered = discoverCodexModels();

    return {
      id: "codex",
      name: "OpenAI Codex",
      installed: Boolean(bin),
      binaryPath: bin,
      version,
      activeModel: discovered.activeModel,
      models: discovered.modelOptions.map((m) => m.id),
      modelOptions: discovered.modelOptions,
      costTier: "quota-pool",
      strengths: [
        "Claude·AGY와 분리된 OpenAI ChatGPT/API 독립 5시간·주간 쿼터 풀",
        "비동기 백그라운드 리팩터링, 테스트 작성, PR 검증에 특화",
        "로컬 JSONL 스트리밍(codex exec --json) 및 샌드박스 실행",
      ],
      installCommand: "npm install -g @openai/codex",
      notes,
    };
  }

  async run(options: AdapterRunOptions): Promise<AdapterRunResult> {
    const bin = resolveBinary("codex");
    const startedAt = Date.now();
    if (!bin) {
      const err =
        "codex CLI가 설치되어 있지 않습니다. `npm install -g @openai/codex` 설치 후 다시 시도하세요.";
      options.onEvent({ type: "error", harness: "codex", error: err, timestamp: Date.now() });
      return {
        text: "",
        thinking: "",
        nativeSessionId: null,
        model: options.model || "gpt-5-codex",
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

    const args: string[] = options.nativeSessionId
      ? ["exec", "resume", options.nativeSessionId, "--json"]
      : ["exec", "--json", "--sandbox", mapCodexSandbox(options.permissionMode)];

    if (options.model) {
      args.push("-m", options.model);
    }
    if (options.effort) {
      const mapped = options.effort === "xhigh" || options.effort === "max" ? "high" : options.effort;
      args.push("-c", `model_reasoning_effort="${mapped}"`);
    }
    // Read prompt safely from stdin
    args.push("-");

    let text = "";
    let thinking = "";
    let nativeSessionId: string | null = options.nativeSessionId ?? null;
    const resolvedModel = options.model || "gpt-5-codex";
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

        if (type === "thread.started") {
          if (typeof obj.thread_id === "string") {
            nativeSessionId = obj.thread_id;
          }
          options.onEvent({
            type: "init",
            harness: "codex",
            model: resolvedModel,
            nativeSessionId: nativeSessionId ?? undefined,
            timestamp: now,
          });
          return;
        }

        if ((type === "item.started" || type === "item.updated" || type === "item.completed") && obj.item && typeof obj.item === "object") {
          const item = obj.item as Record<string, unknown>;
          const itemType = String(item.type ?? "");
          const itemId = String(item.id ?? `codex_${now}`);

          if (itemType === "reasoning" && type === "item.completed" && typeof item.text === "string") {
            thinking += (thinking ? "\n" : "") + item.text;
            options.onEvent({
              type: "thinking_delta",
              harness: "codex",
              text: item.text,
              timestamp: now,
            });
            return;
          }

          if (itemType === "agent_message" && type === "item.completed" && typeof item.text === "string") {
            text += (text ? "\n" : "") + item.text;
            options.onEvent({
              type: "text_delta",
              harness: "codex",
              text: item.text,
              timestamp: now,
            });
            return;
          }

          if (
            itemType === "command_execution" ||
            itemType === "file_change" ||
            itemType === "mcp_tool_call"
          ) {
            const toolName =
              itemType === "command_execution"
                ? "shell"
                : itemType === "file_change"
                  ? "file_change"
                  : String(item.tool ?? item.name ?? "mcp_tool");

            if (type === "item.started") {
              options.onEvent({
                type: "tool_use",
                harness: "codex",
                toolCall: {
                  id: itemId,
                  name: toolName,
                  input:
                    typeof item.command === "string"
                      ? { command: item.command }
                      : (item.arguments as Record<string, unknown>) ??
                        (item.changes as Record<string, unknown>) ??
                        {},
                  status: "running",
                },
                timestamp: now,
              });
            } else if (type === "item.completed") {
              const failed = item.status === "failed" || Number(item.exit_code ?? 0) !== 0;
              const output = String(
                item.aggregated_output ?? item.result ?? item.error ?? ""
              ).slice(0, 6000);
              options.onEvent({
                type: "tool_result",
                harness: "codex",
                toolCall: {
                  id: itemId,
                  name: toolName,
                  output,
                  isError: failed,
                  status: failed ? "error" : "done",
                },
                timestamp: now,
              });
            }
          }
          return;
        }

        if (type === "turn.completed" && obj.usage && typeof obj.usage === "object") {
          const u = obj.usage as Record<string, unknown>;
          inputTokens += Number(u.input_tokens ?? 0);
          cacheReadTokens += Number(u.cached_input_tokens ?? 0);
          outputTokens += Number(u.output_tokens ?? 0);
          return;
        }

        if (type === "turn.failed" || type === "error") {
          const err = obj.error as Record<string, unknown> | string | undefined;
          errorMsg =
            typeof err === "string"
              ? err
              : typeof err?.message === "string"
                ? err.message
                : String(obj.message ?? "Codex execution failed");
        }
      },
    });

    const durationMs = Date.now() - startedAt;
    if (exitCode !== 0 && !errorMsg) {
      errorMsg = stderr.trim() || `codex exited with code ${exitCode}`;
    }

    return {
      text,
      thinking,
      nativeSessionId,
      model: resolvedModel,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      thinkingTokens: 0,
      costUsd: null,
      durationMs,
      exitCode,
      error: errorMsg,
    };
  }
}
