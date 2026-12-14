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
import type {
  HarnessModelOption,
  HarnessStatus,
  PermissionMode,
} from "../types.js";

function mapAgyMode(mode?: PermissionMode): string | null {
  switch (mode) {
    case "plan":
      return "plan";
    case "acceptEdits":
      return "accept-edits";
    case "auto":
      return "auto";
    default:
      return null;
  }
}

const AGY_EFFORT_LEVELS = /-(none|low|medium|high|xhigh|max)$/i;

/**
 * agy CLI arguments for a Braid model choice.
 *
 * agy no longer knows the short names Braid routes with, so they map onto agy's own
 * default model: `pro` (or nothing) runs the default model at the requested effort,
 * `flash` runs it at low effort. Model ids that already name an effort level
 * (`gemini-4-neon-high`) and orchestrators take no `--effort`; any other id gets it.
 */
/** Tool name, input and error text from an agy `step_update` of a tool step. */
export function describeAgyStep(su: Record<string, unknown>): {
  name: string;
  input?: Record<string, unknown>;
  error?: string;
} {
  const info = (su.tool_info && typeof su.tool_info === "object" ? su.tool_info : {}) as Record<
    string,
    unknown
  >;
  const name = String(su.tool_name || info.name || su.step_type || "tool");
  const input =
    info.parameters && typeof info.parameters === "object"
      ? (info.parameters as Record<string, unknown>)
      : undefined;
  const err = info.error as Record<string, unknown> | undefined;
  const error = err && typeof err.message === "string" ? err.message : undefined;
  return { name, input, error };
}

/** Explains an empty agy turn whose tools were auto-denied in headless mode. */
export function agyContinueAfterDenialPrompt(denied: string[]): string {
  return (
    `Your last step (${denied.join(", ")}) was denied: this session is headless and cannot approve it, ` +
    "and approval will not come. Do not try to run commands. Finish the original task now with what you " +
    "have already read (read files again if you need to), and write your complete answer. " +
    "Mention any command you could not run."
  );
}

export function agyDeniedMessage(denied: string[], permissionMode?: string): string {
  const what = denied.join(", ");
  return permissionMode === "bypass"
    ? `AGY가 권한이 필요한 작업(${what})을 거부당해 응답 없이 끝났습니다. AGY settings.json의 permissions.allow 규칙을 확인하세요.`
    : `AGY가 헤드리스 모드에서 권한이 필요한 작업(${what})을 자동 거부당해 응답 없이 끝났습니다. 권한 모드를 Bypass로 바꾸거나 AGY settings.json의 permissions.allow에 허용 규칙을 추가한 뒤 다시 실행하세요.`;
}

export function agyModelArgs(
  model: string | undefined,
  effort: string | undefined,
): string[] {
  const id = (model ?? "").trim();
  const lower = id.toLowerCase();
  if (!lower || lower === "pro" || lower === "default") {
    return effort ? ["--effort", effort] : [];
  }
  if (lower === "flash") {
    return ["--effort", effort === "none" ? "none" : "low"];
  }
  if (
    AGY_EFFORT_LEVELS.test(lower) ||
    lower.includes("orchestrator") ||
    !effort
  ) {
    return ["--model", id];
  }
  return ["--model", id, "--effort", effort];
}

/** Same arguments without `--effort`, for a retry after the CLI refused it. */
export function withoutAgyEffort(args: string[]): string[] {
  const i = args.indexOf("--effort");
  return i < 0 ? args : [...args.slice(0, i), ...args.slice(i + 2)];
}

export function isAgyEffortRejection(message: string): boolean {
  return /--effort is not supported/i.test(message);
}

export class AgyAdapter implements HarnessAdapter {
  public readonly id = "agy" as const;

  async detectStatus(): Promise<HarnessStatus> {
    const bin = resolveBinary("agy");
    const appInstalled = fs.existsSync("/Applications/Antigravity.app");
    const summariesDb = path.join(
      os.homedir(),
      ".gemini",
      "antigravity",
      "conversation_summaries.db",
    );
    const hasLocalDb = fs.existsSync(summariesDb);

    let version: string | null = null;
    let quotaSummary: unknown = null;
    const seenOptions = new Map<string, HarnessModelOption>();
    const addOpt = (opt: HarnessModelOption) => {
      const id = opt.id.trim();
      if (!id || seenOptions.has(id)) return;
      seenOptions.set(id, { ...opt, id });
    };

    // Short aliases supported by routing presets
    addOpt({
      id: "pro",
      label: "pro (AGY 기본 모델)",
      group: "AGY 단축 별칭",
      isDefault: true,
    });
    addOpt({
      id: "flash",
      label: "flash (AGY 기본 모델 · low effort)",
      group: "AGY 단축 별칭",
    });

    let liveParsedCount = 0;
    const notes: string[] = [];

    if (bin) {
      const [verRes, usageRes, modelsRes] = await Promise.all([
        execQuick(bin, ["--version"]),
        execQuick(bin, ["usage", "--json"], 6000),
        execQuick(bin, ["models"], 8000),
      ]);
      if (verRes.ok) version = verRes.stdout.trim();
      if (usageRes.ok) {
        try {
          quotaSummary = JSON.parse(usageRes.stdout);
        } catch {
          quotaSummary = usageRes.stdout.trim();
        }
      }
      if (modelsRes.ok && modelsRes.stdout.trim()) {
        for (const rawLine of modelsRes.stdout.split("\n")) {
          const line = rawLine.trim();
          if (
            !line ||
            line.startsWith("-") ||
            line.toLowerCase().startsWith("fetching ") ||
            line.toLowerCase().startsWith("available ")
          ) {
            continue;
          }
          const tabParts = line
            .split("\t")
            .map((p) => p.trim())
            .filter(Boolean);
          const id = tabParts[0] || line.split(/\s+/)[0];
          const displayName = tabParts[1] || id;
          if (!id || !/^[a-z0-9][a-z0-9._:-]*$/i.test(id)) continue;

          const group = id.startsWith("claude")
            ? "AGY 실시간 · Claude"
            : id.includes("orchestrator")
              ? "AGY 실시간 · Orchestrator"
              : id.startsWith("gemini")
                ? "AGY 실시간 · Gemini"
                : "AGY 실시간 모델";
          addOpt({
            id,
            label: displayName !== id ? `${displayName} (${id})` : id,
            group,
          });
          liveParsedCount += 1;
        }
      }
      notes.push(
        "agy CLI 감지 완료 — 헤드리스 stream-json, 쿼터 조회(agy usage --json), 샌드박스 지원",
      );
    } else {
      if (appInstalled) {
        notes.push(
          "Antigravity Desktop App은 설치됨 (로컬 대화 DB 연동 활성). CLI 실행을 위해 아래 명령으로 agy CLI만 추가 설치하면 즉시 활성화됩니다.",
        );
      } else {
        notes.push(
          "agy CLI가 아직 설치되어 있지 않습니다. 설치 전에는 라우터가 자동으로 fallback 하네스(Claude/Hermes)로 우회합니다.",
        );
      }
      if (hasLocalDb) {
        notes.push(
          "~/.gemini/antigravity/conversation_summaries.db 세션 읽기 활성화됨",
        );
      }
    }

    if (liveParsedCount === 0) {
      addOpt({
        id: "gemini-4-neon-high",
        label: "Gemini 4 Neon (High)",
        group: "AGY 기본 목록",
      });
      addOpt({
        id: "gemini-4-carbon-medium",
        label: "Gemini 4 Carbon (Medium)",
        group: "AGY 기본 목록",
      });
      addOpt({
        id: "gemini-4-hydrogen-medium",
        label: "Gemini 4 Hydrogen (Medium)",
        group: "AGY 기본 목록",
      });
    }

    const modelOptions = Array.from(seenOptions.values());
    const models = modelOptions.map((m) => m.id);

    return {
      id: "agy",
      name: "Google Antigravity (agy)",
      installed: Boolean(bin),
      binaryPath: bin,
      version:
        version ||
        (appInstalled ? "Desktop App installed (CLI pending)" : null),
      activeModel: "pro",
      models,
      modelOptions,
      costTier: "quota-pool",
      strengths: [
        "Claude와 분리된 독립 쿼터 풀 (Gemini Flash/Pro 5h·주간 한도)",
        "빠른 아키텍처 설계 · 광범위 리서치 · 코드 리뷰",
        "내장 OS 터미널 샌드박스 & 구조화 JSON 출력",
      ],
      installCommand:
        "curl -fsSL https://antigravity.google/cli/install.sh | bash",
      notes,
      quotaSummary,
    };
  }

  async run(options: AdapterRunOptions): Promise<AdapterRunResult> {
    const bin = resolveBinary("agy");
    const startedAt = Date.now();
    if (!bin) {
      const err =
        "agy CLI 바이너리가 아직 설치되어 있지 않습니다. 터미널에서 `curl -fsSL https://antigravity.google/cli/install.sh | bash` 실행 후 다시 시도하거나, Auto-Fallback을 통해 Claude/Hermes로 실행하세요.";
      options.onEvent({
        type: "error",
        harness: "agy",
        error: err,
        timestamp: Date.now(),
      });
      return {
        text: "",
        thinking: "",
        nativeSessionId: null,
        model: options.model || "pro",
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

    const mode = mapAgyMode(options.permissionMode);
    const buildArgs = (prompt: string, conversation: string | null): string[] => {
      const a = ["-p", prompt, "--output-format", "stream-json"];
      if (mode) a.push("--mode", mode);
      if (options.permissionMode === "bypass") a.push("--dangerously-skip-permissions");
      if (conversation) a.push("--conversation", conversation);
      return a;
    };
    let args = buildArgs(fullPrompt, options.nativeSessionId ?? null);
    let modelArgs = agyModelArgs(options.model, options.effort);
    // Usage and denials from a first attempt that ended on a denied tool (see below).
    let continuedAfter: string[] | null = null;
    const carried = { input: 0, output: 0, cache: 0, thinking: 0, tools: 0 };

    let text = "";
    let thinking = "";
    let nativeSessionId: string | null = options.nativeSessionId ?? null;
    let resolvedModel = options.model || "pro";
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let thinkingTokens = 0;
    let errorMsg: string | undefined;
    let deniedActions: string[] = [];
    let completedTools = 0;

    let exitCode = 0;
    let stderr = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      text = "";
      thinking = "";
      inputTokens = 0;
      outputTokens = 0;
      cacheReadTokens = 0;
      thinkingTokens = 0;
      errorMsg = undefined;
      deniedActions = [];
      completedTools = 0;
      ({ exitCode, stderr } = await spawnLineStream(
        bin,
        [...args, ...modelArgs],
        {
          cwd: options.cwd,
          signal: options.signal,
          onLine: (line) => {
            let obj: Record<string, unknown>;
            try {
              obj = JSON.parse(line) as Record<string, unknown>;
            } catch {
              return;
            }

            const now = Date.now();
            const eventType = String(obj.event ?? "");

            if (eventType === "init") {
              if (typeof obj.conversation_id === "string") {
                nativeSessionId = obj.conversation_id;
              }
              const initObj = obj.init as Record<string, unknown> | undefined;
              if (initObj && typeof initObj.model === "string") {
                resolvedModel = initObj.model;
              }
              options.onEvent({
                type: "init",
                harness: "agy",
                model: resolvedModel,
                nativeSessionId: nativeSessionId ?? undefined,
                timestamp: now,
              });
              return;
            }

            if (
              eventType === "step_update" &&
              obj.step_update &&
              typeof obj.step_update === "object"
            ) {
              const su = obj.step_update as Record<string, unknown>;
              if (typeof su.conversation_id === "string") {
                nativeSessionId = su.conversation_id;
              }
              const stepType = String(su.step_type ?? "");
              const state = String(su.state ?? "");
              if (typeof su.text_delta === "string" && su.text_delta) {
                if (stepType.includes("think")) {
                  thinking += su.text_delta;
                  options.onEvent({
                    type: "thinking_delta",
                    harness: "agy",
                    text: su.text_delta,
                    timestamp: now,
                  });
                } else {
                  text += su.text_delta;
                  options.onEvent({
                    type: "text_delta",
                    harness: "agy",
                    text: su.text_delta,
                    timestamp: now,
                  });
                }
              } else if (
                stepType &&
                stepType !== "user_input" &&
                stepType !== "agent_response" &&
                stepType !== "checkpoint"
              ) {
                const id = `agy_step_${su.step_index ?? now}`;
                const tool = describeAgyStep(su);
                if (state === "ACTIVE" || state === "PENDING") {
                  options.onEvent({
                    type: "tool_use",
                    harness: "agy",
                    toolCall: { id, name: tool.name, input: tool.input, status: "running" },
                    timestamp: now,
                  });
                } else if (state === "DONE" || state === "ERROR") {
                  if (state === "DONE") completedTools++;
                  options.onEvent({
                    type: "tool_result",
                    harness: "agy",
                    toolCall: {
                      id,
                      name: tool.name,
                      input: tool.input,
                      output: tool.error,
                      durationMs: su.duration_seconds
                        ? Math.round(Number(su.duration_seconds) * 1000)
                        : undefined,
                      isError: state === "ERROR",
                      status: state === "ERROR" ? "error" : "done",
                    },
                    timestamp: now,
                  });
                }
              }
              return;
            }

            if (
              eventType === "result" &&
              obj.result &&
              typeof obj.result === "object"
            ) {
              const res = obj.result as Record<string, unknown>;
              if (typeof res.conversation_id === "string") {
                nativeSessionId = res.conversation_id;
              }
              if (!text && typeof res.response === "string") {
                text = res.response;
              }
              const usage = res.usage as Record<string, unknown> | undefined;
              if (usage) {
                inputTokens = Number(usage.input_tokens ?? 0);
                outputTokens = Number(usage.output_tokens ?? 0);
                cacheReadTokens = Number(usage.cache_read_tokens ?? 0);
                thinkingTokens = Number(usage.thinking_tokens ?? 0);
              }
              if (Array.isArray(res.denied_actions)) {
                for (const d of res.denied_actions as Array<Record<string, unknown>>) {
                  const label = String(d?.display_name ?? d?.action ?? "").trim();
                  if (label && !deniedActions.includes(label)) deniedActions.push(label);
                }
              }
              if (typeof res.error === "string" && res.error) {
                errorMsg = res.error;
              } else if (res.status && res.status !== "SUCCESS") {
                errorMsg = `agy status: ${String(res.status)}`;
              }
            }
          },
        },
      ));
      // Some models refuse --effort; rerun once without it rather than failing the turn.
      if (
        modelArgs.includes("--effort") &&
        !text &&
        isAgyEffortRejection(`${errorMsg ?? ""}\n${stderr}`)
      ) {
        modelArgs = withoutAgyEffort(modelArgs);
        continue;
      }
      // Headless agy ends the whole turn at the first tool it is not allowed to run, even
      // halfway through a task, and an instruction to carry on does not stop it. Continue the
      // same conversation once and ask it to finish without that tool.
      if (
        !continuedAfter &&
        !text.trim() &&
        !errorMsg &&
        exitCode === 0 &&
        deniedActions.length > 0 &&
        nativeSessionId &&
        options.permissionMode !== "bypass" &&
        !options.signal?.aborted
      ) {
        continuedAfter = [...deniedActions];
        carried.input += inputTokens;
        carried.output += outputTokens;
        carried.cache += cacheReadTokens;
        carried.thinking += thinkingTokens;
        carried.tools += completedTools;
        args = buildArgs(agyContinueAfterDenialPrompt(continuedAfter), nativeSessionId);
        continue;
      }
      break;
    }

    if (continuedAfter) {
      inputTokens += carried.input;
      outputTokens += carried.output;
      cacheReadTokens += carried.cache;
      thinkingTokens += carried.thinking;
      completedTools += carried.tools;
      for (const d of continuedAfter) if (!deniedActions.includes(d)) deniedActions.push(d);
      if (text.trim()) {
        text = `_(${continuedAfter.join(", ")} 실행이 자동 거부되어 AGY가 멈췄고, 같은 대화에서 명령 없이 마무리하도록 한 번 더 요청했습니다)_\n\n${text}`;
      }
    }

    const durationMs = Date.now() - startedAt;
    // Headless agy auto-denies tools it would have to ask about, and then can end the turn
    // with no reply while still reporting SUCCESS. Say why instead of an empty "done".
    // If other tools did their work (files written), keep the turn and explain the silence.
    if (!text.trim() && !errorMsg && deniedActions.length > 0) {
      const why = agyDeniedMessage(deniedActions, options.permissionMode);
      if (completedTools > 0) text = `_(AGY가 작업 후 응답 없이 끝났습니다)_\n\n${why}`;
      else errorMsg = why;
    }
    if (exitCode !== 0 && !errorMsg) {
      errorMsg = stderr.trim() || `agy exited with code ${exitCode}`;
    }

    return {
      text,
      thinking,
      nativeSessionId,
      model: resolvedModel,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      thinkingTokens,
      costUsd: null,
      durationMs,
      exitCode,
      error: errorMsg,
    };
  }
}
