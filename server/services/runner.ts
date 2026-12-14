import type { OrchestratorDB } from "../db.js";
import type { AdapterRegistry } from "../adapters/index.js";
import type {
  EffortLevel,
  HandoffMetadata,
  HarnessId,
  MessageNotice,
  PipelinePreset,
  PipelineStage,
  Project,
  ProjectRole,
  UnifiedThread,
  PermissionMode,
  StreamEvent,
  TaskPurpose,
  ToolCallItem,
} from "../types.js";
import { SmartRouter, estimateCostUsd, estimateTextTokens } from "./router.js";
import { HandoffService } from "./handoff.js";
import { createIsolatedWorktree, inspectProjectGit } from "./git.js";
import { ConnectorService } from "./connectors.js";
import { GraphifyService } from "./graphify.js";
import { SkillHubService } from "./skills.js";
import { KnowledgeJournalService } from "./knowledge.js";
import { execQuick, resolveBinary } from "../adapters/base.js";
import { detectUsageLimit, type UsageLimitHit } from "../adapters/limits.js";
import { computeNextRunForSchedule } from "./scheduler.js";

export type EventBroadcaster = (event: StreamEvent) => void;

const HARNESS_LABELS: Record<HarnessId, string> = {
  claude: "Claude",
  codex: "Codex",
  agy: "AGY",
  hermes: "Hermes",
};

/** Settings a pipeline stage runs with: its linked role's current ones, else its own. */
export function resolveStageSettings(
  stage: Pick<PipelineStage, "harness" | "model" | "effort" | "purpose">,
  role: Pick<ProjectRole, "harness" | "model" | "effort" | "purpose"> | null
): { harness: HarnessId; model: string; effort: EffortLevel; purpose: TaskPurpose } {
  if (role) {
    return {
      harness: role.harness || stage.harness || "hermes",
      model: role.model || (role.harness === stage.harness ? stage.model : "") || "",
      effort: role.effort || stage.effort || "medium",
      purpose: role.purpose || stage.purpose || "code",
    };
  }
  return {
    harness: stage.harness || "hermes",
    model: stage.model || "",
    effort: stage.effort || "medium",
    purpose: stage.purpose || "code",
  };
}

const RAW_STAGE_HANDOFF_MAX_CHARS = 24_000;

/** Passes the previous pipeline stage's output on unchanged (capped) when compression is off. */
/**
 * Headless runs cannot ask for approval, so outside Bypass a CLI auto-denies tools
 * such as shell commands. Headless AGY used to end the turn on the first denial
 * (benchmark T3: it tried `git show`, was denied, and wrote no review). Tell the
 * agent up front to carry on without them.
 */
export function withHeadlessNote(systemAppend: string | null, permissionMode?: PermissionMode): string | null {
  if (permissionMode === "bypass") return systemAppend;
  const note =
    "[Braid] This run is headless and cannot ask for approval, so shell commands and other tools that need it may be auto-denied. " +
    "If one is denied, do not stop: continue with the context you were given and by reading files, and finish the task. " +
    "Mention any command you could not run in your reply.";
  return systemAppend ? `${systemAppend}\n\n${note}` : note;
}

export function buildRawStageHandoff(params: {
  fromHarness: HarnessId;
  toHarness: HarnessId;
  toModel?: string;
  previousStageName: string;
  previousOutput: string;
}): HandoffMetadata {
  const output = params.previousOutput.trim() || "(the previous stage produced no text output)";
  const clipped =
    output.length > RAW_STAGE_HANDOFF_MAX_CHARS
      ? `${output.slice(0, RAW_STAGE_HANDOFF_MAX_CHARS)}\n…[truncated ${output.length - RAW_STAGE_HANDOFF_MAX_CHARS} chars]`
      : output;
  const packet = [
    `# Previous pipeline stage${params.previousStageName ? `: ${params.previousStageName}` : ""} (${params.fromHarness})`,
    "Its full output follows. Continue from it.",
    "",
    clipped,
  ].join("\n");
  const tokens = estimateTextTokens(packet);
  return {
    fromHarness: params.fromHarness,
    toHarness: params.toHarness,
    toModel: params.toModel,
    compressor: "raw",
    rawEstimatedTokens: tokens,
    compressedTokens: tokens,
    tokensSaved: 0,
    packet,
    touchedFiles: [],
  };
}

export class ExecutionRunner {
  private readonly activeControllers = new Map<string, AbortController>();

  constructor(
    private readonly db: OrchestratorDB,
    private readonly adapters: AdapterRegistry,
    private readonly router: SmartRouter,
    private readonly handoff: HandoffService,
    private readonly connectors: ConnectorService,
    private readonly broadcast: EventBroadcaster,
    private readonly skills?: SkillHubService,
    private readonly graphify?: GraphifyService,
    private readonly knowledge?: KnowledgeJournalService
  ) {}

  /** Pipelines in flight, by thread: the thread stays "running" between stages too. */
  private readonly pipelineRuns = new Map<string, { cancelled: boolean }>();

  cancelThread(threadId: string): boolean {
    const pipe = this.pipelineRuns.get(threadId);
    if (pipe) pipe.cancelled = true; // stops before the next stage
    const ctrl = this.activeControllers.get(threadId);
    if (!ctrl && !pipe) return false;
    if (ctrl) {
      ctrl.abort();
      this.activeControllers.delete(threadId);
    }
    this.db.updateThread(threadId, { status: "idle" });
    return true;
  }

  /** Tells the thread when the engine it asked for was swapped (not installed, over budget). */
  private noteRouteChange(
    threadId: string,
    route: { harness: HarnessId; model: string; reason: string; wasFallback?: boolean; wasDowngraded?: boolean }
  ): void {
    if (!route.wasFallback && !route.wasDowngraded) return;
    const msg = this.db.createMessage({
      threadId,
      role: "system",
      harness: route.harness,
      model: route.model,
      content: `⚠️ ${route.reason}`,
      thinking: null,
      toolCalls: [],
      handoffMeta: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      costUsd: 0,
      durationMs: 0,
      status: "done",
    });
    this.broadcast({
      type: "system_note",
      threadId,
      messageId: msg.id,
      text: msg.content,
      timestamp: Date.now(),
    });
  }

  isRunning(threadId: string): boolean {
    return this.activeControllers.has(threadId) || this.pipelineRuns.has(threadId);
  }

  private getNativeSessionId(threadId: string, harness: HarnessId): string | null {
    const t = this.db.getThread(threadId);
    if (!t) return null;
    if (harness === "claude") return t.claudeSessionId;
    if (harness === "hermes") return t.hermesSessionId;
    if (harness === "codex") return t.codexThreadId;
    return t.agyConversationId;
  }

  private setNativeSessionId(threadId: string, harness: HarnessId, nativeId: string | null): void {
    if (!nativeId) return;
    if (harness === "claude") this.db.updateThread(threadId, { claudeSessionId: nativeId });
    else if (harness === "hermes") this.db.updateThread(threadId, { hermesSessionId: nativeId });
    else if (harness === "codex") this.db.updateThread(threadId, { codexThreadId: nativeId });
    else this.db.updateThread(threadId, { agyConversationId: nativeId });
  }

  async sendThreadMessage(params: {
    threadId: string;
    prompt: string;
    harness?: HarnessId | "auto";
    model?: string;
    effort?: EffortLevel;
    purpose?: TaskPurpose;
    permissionMode?: PermissionMode;
    useHermesHandoffCompressor?: boolean;
    pipelineId?: string | null;
  }): Promise<{ messageId: string; runId?: string }> {
    const thread = this.db.getThread(params.threadId);
    if (!thread) throw new Error(`Thread not found: ${params.threadId}`);
    const project = this.db.getProject(thread.projectId);
    if (!project) throw new Error(`Project not found: ${thread.projectId}`);

    if (this.isRunning(thread.id)) {
      throw new Error("이 스레드에서 이미 에이전트가 실행 중입니다. 중단 후 다시 시도하세요.");
    }

    const trimmed = params.prompt.trim();
    if (!trimmed) throw new Error("프롬프트가 비어 있습니다.");

    // Handle local slash commands right inside the unified chat studio!
    if (trimmed.startsWith("/")) {
      const handled = await this.handleSlashCommand(thread.id, project.path, trimmed);
      if (handled) return handled;
    }

    // Multi-stage pipeline requested?
    if (params.pipelineId) {
      return this.runPipelineInThread({
        threadId: thread.id,
        pipelineId: params.pipelineId,
        prompt: trimmed,
        permissionMode: params.permissionMode,
      });
    }

    // Record user message & auto-title thread on first prompt
    this.db.createMessage({
      threadId: thread.id,
      role: "user",
      harness: null,
      model: null,
      content: trimmed,
      thinking: null,
      toolCalls: [],
      handoffMeta: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      costUsd: 0,
      durationMs: 0,
      status: "done",
    });

    if (thread.title === "새 통합 스레드" || !thread.sharedContext.goal) {
      this.db.updateThread(thread.id, {
        title: thread.title === "새 통합 스레드" ? trimmed.slice(0, 48) : thread.title,
        sharedContext: {
          ...thread.sharedContext,
          goal: thread.sharedContext.goal || trimmed.slice(0, 300),
        },
      });
    }

    return this.routeAndRun({
      threadId: thread.id,
      prompt: trimmed,
      harness: params.harness ?? thread.activeHarness,
      model: params.model,
      effort: params.effort,
      purpose: params.purpose,
      permissionMode: params.permissionMode,
      useHermesHandoffCompressor: params.useHermesHandoffCompressor,
    });
  }

  /**
   * Re-runs the thread's last request on another engine, with the thread's context handed over.
   * Used by the buttons on a usage-limit note: the request is not posted again.
   */
  async continueOnHarness(params: {
    threadId: string;
    harness: HarnessId;
    model?: string;
    permissionMode?: PermissionMode;
    useHermesHandoffCompressor?: boolean;
  }): Promise<{ messageId: string; runId?: string }> {
    const thread = this.db.getThread(params.threadId);
    if (!thread) throw new Error(`Thread not found: ${params.threadId}`);
    if (this.isRunning(thread.id)) {
      throw new Error("이 스레드에서 이미 에이전트가 실행 중입니다. 중단 후 다시 시도하세요.");
    }
    const lastUser = [...this.db.listMessages(thread.id)].reverse().find((m) => m.role === "user");
    if (!lastUser) throw new Error("이어서 실행할 요청이 없습니다.");
    return this.routeAndRun({
      threadId: thread.id,
      prompt: lastUser.content,
      harness: params.harness,
      model: params.model,
      permissionMode: params.permissionMode,
      useHermesHandoffCompressor: params.useHermesHandoffCompressor,
    });
  }

  /** Engines to offer after `limited` hit its limit: installed, not tried yet, in a fixed order. */
  private async handoffTargets(exclude: HarnessId[]): Promise<HarnessId[]> {
    const order: HarnessId[] = ["claude", "codex", "agy", "hermes"];
    const out: HarnessId[] = [];
    for (const h of order) {
      if (exclude.includes(h)) continue;
      if (await this.adapters.isInstalled(h)) out.push(h);
    }
    return out;
  }

  /** Posts the "engine hit its usage limit" note, with the engines the thread can continue on. */
  private async noteUsageLimit(
    threadId: string,
    limit: UsageLimitHit,
    opts: { tried?: HarnessId[]; autoSwitchTo?: HarnessId | null } = {}
  ): Promise<HarnessId[]> {
    const targets = await this.handoffTargets([...(opts.tried ?? []), limit.harness]);
    const name = HARNESS_LABELS[limit.harness];
    const resets = limit.resetsHint ? ` It resets ${limit.resetsHint}.` : "";
    // The CLI's own words are already in the failed reply above, so the note does not repeat them.
    const lines = [`⛔ **${name} hit its usage limit.**${resets}`];
    if (opts.autoSwitchTo) {
      lines.push(
        `Auto mode: continuing on **${HARNESS_LABELS[opts.autoSwitchTo]}** with this thread's context.`
      );
    } else if (targets.length) {
      lines.push("Continue on another engine; the thread's context goes with it.");
    } else {
      lines.push("No other engine is installed to continue on. Wait for the limit to reset, or install another CLI.");
    }
    const notice: MessageNotice = {
      kind: "usage_limit",
      harness: limit.harness,
      ...(limit.resetsHint ? { resetsHint: limit.resetsHint } : {}),
      targets,
      autoSwitchedTo: opts.autoSwitchTo ?? null,
    };
    const msg = this.db.createMessage({
      threadId,
      role: "system",
      harness: limit.harness,
      model: null,
      content: lines.join("\n\n"),
      thinking: null,
      toolCalls: [],
      handoffMeta: null,
      notice,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      costUsd: 0,
      durationMs: 0,
      status: "done",
    });
    this.broadcast({
      type: "system_note",
      threadId,
      messageId: msg.id,
      harness: limit.harness,
      text: msg.content,
      timestamp: Date.now(),
    });
    return targets;
  }

  /** Routes one request, hands the context over if the engine changes, and runs the turn. */
  private async routeAndRun(params: {
    threadId: string;
    prompt: string;
    harness: HarnessId | "auto";
    model?: string;
    effort?: EffortLevel;
    purpose?: TaskPurpose;
    permissionMode?: PermissionMode;
    useHermesHandoffCompressor?: boolean;
    /** Auto mode: the user asked for "auto", so a usage limit moves the turn on by itself. */
    autoMode?: boolean;
    /** Engines that already hit their limit on this request. */
    tried?: HarnessId[];
  }): Promise<{ messageId: string; runId?: string }> {
    const thread = this.db.getThread(params.threadId);
    if (!thread) throw new Error(`Thread not found: ${params.threadId}`);
    const project = this.db.getProject(thread.projectId);
    if (!project) throw new Error(`Project not found: ${thread.projectId}`);
    const trimmed = params.prompt;
    const autoMode = params.autoMode ?? params.harness === "auto";

    // Resolve smart route (project-scoped roles override global rules automatically)
    const route = await this.router.resolveRoute({
      prompt: trimmed,
      projectId: project.id,
      explicitPurpose: params.purpose,
      explicitHarness: params.harness,
      explicitModel: params.model,
      explicitEffort: params.effort ?? thread.effort,
    });
    this.noteRouteChange(thread.id, route);

    const prevHarness = thread.activeHarness;
    const prevMessages = this.db.listMessages(thread.id);
    const hasPriorAssistantTurns = prevMessages.some((m) => m.role === "assistant");

    // Cross-Harness Handoff! Whenever switching harness in an ongoing conversation,
    // compress prior context into a compact Handoff Packet so the target harness
    // continues seamlessly without burning huge input tokens.
    let systemAppend: string | null = null;
    if (hasPriorAssistantTurns && prevHarness !== route.harness) {
      const handoffMeta = await this.handoff.buildHandoffPacket({
        threadId: thread.id,
        projectPath: thread.worktreePath || project.path,
        fromHarness: prevHarness,
        toHarness: route.harness,
        fromModel: thread.activeModel,
        toModel: route.model,
        useHermesCompressor: params.useHermesHandoffCompressor ?? true,
      });

      const handoffMsg = this.db.createMessage({
        threadId: thread.id,
        role: "handoff",
        harness: route.harness,
        model: route.model,
        content: handoffMeta.packet,
        thinking: null,
        toolCalls: [],
        handoffMeta,
        inputTokens: handoffMeta.compressedTokens,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
        durationMs: 0,
        status: "done",
      });

      this.broadcast({
        type: "handoff",
        threadId: thread.id,
        messageId: handoffMsg.id,
        harness: route.harness,
        model: route.model,
        handoff: handoffMeta,
        timestamp: Date.now(),
      });

      systemAppend = handoffMeta.packet;
    }

    if (route.roleSystemPrompt) {
      systemAppend = systemAppend
        ? `[역할 지침: ${route.roleName ?? route.purpose}]\n${route.roleSystemPrompt}\n\n${systemAppend}`
        : `[역할 지침: ${route.roleName ?? route.purpose}]\n${route.roleSystemPrompt}`;
    }

    if (this.skills) {
      const activeSkills = this.skills.buildActiveSkillsPrompt(
        project.id,
        project.path,
        route.harness
      );
      if (activeSkills.prompt) {
        systemAppend = systemAppend
          ? `${activeSkills.prompt}\n\n${systemAppend}`
          : activeSkills.prompt;
      }
    }

    if (this.knowledge) {
      const kn = this.knowledge.buildInjectionPrompt(project.id, trimmed);
      if (kn.prompt) {
        systemAppend = systemAppend ? `${systemAppend}\n\n${kn.prompt}` : kn.prompt;
      }
    }

    const agentRole = route.roleName
      ? route.roleName
      : thread.parentThreadId
        ? `서브 세션: ${thread.subagentRole || "워커"}`
        : "메인 스레드";

    const turn = await this.executeSingleTurn({
      threadId: thread.id,
      projectId: project.id,
      cwd: thread.worktreePath || project.path,
      prompt: trimmed,
      harness: route.harness,
      model: route.model,
      effort: route.effort,
      purpose: route.purpose,
      permissionMode: params.permissionMode ?? thread.permissionMode,
      maxBudgetUsd: route.maxBudgetUsd,
      budgetSource: route.budgetSource,
      systemAppend,
      useWorktree: thread.useWorktree && !thread.worktreePath,
      routeReason: route.reason,
      agentRole,
      deferLimitNote: true,
    });

    if (turn.usageLimit) {
      const tried = [...(params.tried ?? []), route.harness];
      const targets = await this.handoffTargets(tried);
      const next = autoMode ? targets[0] : undefined;
      await this.noteUsageLimit(thread.id, turn.usageLimit, { tried, autoSwitchTo: next ?? null });
      if (next) {
        return this.routeAndRun({
          ...params,
          harness: next,
          model: undefined,
          autoMode: true,
          tried,
        });
      }
    }
    return turn;
  }

  private async executeSingleTurn(opts: {
    threadId: string;
    projectId: string;
    cwd: string;
    prompt: string;
    harness: HarnessId;
    model: string;
    effort: EffortLevel;
    purpose: TaskPurpose;
    permissionMode: PermissionMode;
    maxBudgetUsd: number;
    budgetSource?: string;
    systemAppend: string | null;
    useWorktree: boolean;
    taskId?: string | null;
    scheduleId?: string | null;
    routeReason?: string;
    agentRole?: string;
    /** The caller posts the usage-limit note itself (it may switch engines first). */
    deferLimitNote?: boolean;
  }): Promise<{
    messageId: string;
    runId: string;
    text: string;
    exitCode: number;
    usageLimit?: UsageLimitHit | null;
  }> {
    const controller = new AbortController();
    this.activeControllers.set(opts.threadId, controller);

    // Optional git worktree isolation on first run
    let workingDir = opts.cwd;
    if (opts.useWorktree) {
      const wt = await createIsolatedWorktree(opts.cwd, opts.threadId);
      if (wt.ok && wt.worktreePath) {
        workingDir = wt.worktreePath;
        this.db.updateThread(opts.threadId, { worktreePath: wt.worktreePath });
      }
    }

    const assistantMsg = this.db.createMessage({
      threadId: opts.threadId,
      role: "assistant",
      harness: opts.harness,
      model: opts.model,
      content: "",
      thinking: null,
      toolCalls: [],
      handoffMeta: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      costUsd: 0,
      durationMs: 0,
      status: "streaming",
    });

    const run = this.db.createRun({
      threadId: opts.threadId,
      taskId: opts.taskId ?? null,
      scheduleId: opts.scheduleId ?? null,
      projectId: opts.projectId,
      harness: opts.harness,
      model: opts.model,
      purpose: opts.purpose,
      effort: opts.effort,
      prompt: opts.prompt,
      status: "running",
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      thinkingTokens: 0,
      costUsd: 0,
      baselineCostUsd: 0,
      savedUsd: 0,
      durationMs: 0,
      nativeSessionId: null,
      error: null,
      startedAt: Date.now(),
    });

    this.db.updateThread(opts.threadId, {
      activeHarness: opts.harness,
      activeModel: opts.model,
      effort: opts.effort,
      permissionMode: opts.permissionMode,
      status: "running",
    });

    this.broadcast({
      type: "init",
      threadId: opts.threadId,
      messageId: assistantMsg.id,
      runId: run.id,
      harness: opts.harness,
      model: opts.model,
      text: opts.routeReason,
      timestamp: Date.now(),
    });

    const toolCalls: ToolCallItem[] = [];
    let accText = "";
    let accThinking = "";

    const mcpConfigPath =
      opts.harness === "claude" ? this.connectors.writeClaudeMcpConfigTemp() : null;

    const adapter = this.adapters.get(opts.harness);
    const nativeSessionId = this.getNativeSessionId(opts.threadId, opts.harness);

    try {
      const res = await adapter.run({
        prompt: opts.prompt,
        cwd: workingDir,
        model: opts.model,
        effort: opts.effort,
        permissionMode: opts.permissionMode,
        nativeSessionId,
        systemAppend: withHeadlessNote(opts.systemAppend, opts.permissionMode),
        useWorktree: false, // handled explicitly above for unified diff visibility
        maxBudgetUsd: opts.maxBudgetUsd,
        budgetSource: opts.budgetSource,
        mcpConfigPath,
        signal: controller.signal,
        onEvent: (ev) => {
          const enriched: StreamEvent = {
            ...ev,
            threadId: opts.threadId,
            messageId: assistantMsg.id,
            runId: run.id,
          };

          if (ev.type === "text_delta" && ev.text) {
            accText += ev.text;
          } else if (ev.type === "thinking_delta" && ev.text) {
            accThinking += ev.text;
          } else if (ev.type === "tool_use" && ev.toolCall) {
            toolCalls.push(ev.toolCall);
          } else if (ev.type === "tool_result" && ev.toolCall) {
            const idx = toolCalls.findIndex((t) => t.id === ev.toolCall!.id);
            if (idx >= 0) {
              toolCalls[idx] = {
                ...toolCalls[idx],
                output: ev.toolCall.output,
                durationMs: ev.toolCall.durationMs,
                isError: ev.toolCall.isError,
                status: ev.toolCall.status,
              };
            } else {
              toolCalls.push(ev.toolCall);
            }
          }

          this.broadcast(enriched);
        },
      });

      const finalText = res.text || accText || (res.error ? `오류: ${res.error}` : "(응답 없음)");
      const finalThinking = res.thinking || accThinking || null;

      const est = estimateCostUsd(opts.harness, res.model || opts.model, {
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        cacheReadTokens: res.cacheReadTokens,
      });
      const actualUsd = res.costUsd !== null ? res.costUsd : est.actualUsd;
      const savedUsd = Math.max(0, Number((est.baselineUsd - actualUsd).toFixed(6)));
      const status = controller.signal.aborted
        ? "cancelled"
        : res.exitCode === 0 && !res.error
          ? "done"
          : "error";

      this.setNativeSessionId(opts.threadId, opts.harness, res.nativeSessionId);

      // Automatically capture 4-part structured knowledge (attempted / problem / resolution / why & transfer)
      let displayFinalText = finalText;
      if (this.knowledge) {
        try {
          const captured = this.knowledge.captureFromExecution({
            projectId: opts.projectId,
            threadId: opts.threadId,
            runId: run.id,
            taskId: opts.taskId ?? null,
            messageId: assistantMsg.id,
            harness: opts.harness,
            agentRole: opts.agentRole,
            model: res.model || opts.model,
            purpose: opts.purpose,
            prompt: opts.prompt,
            responseText: finalText,
            toolCalls,
            status,
            error: res.error ?? null,
            inputTokens: res.inputTokens,
            outputTokens: res.outputTokens,
            costUsd: actualUsd,
            durationMs: res.durationMs,
          });
          displayFinalText = captured.cleanedResponseText || finalText;
          if (captured.entry) {
            this.broadcast({
              type: "knowledge_recorded",
              threadId: opts.threadId,
              messageId: assistantMsg.id,
              runId: run.id,
              harness: opts.harness,
              model: res.model || opts.model,
              knowledgeEntry: captured.entry,
              timestamp: Date.now(),
            });
          }
        } catch {
          // Knowledge journal capture must never fail the primary agent turn
        }
      }

      this.db.updateMessage(assistantMsg.id, {
        content: displayFinalText,
        thinking: finalThinking,
        toolCalls,
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        cacheReadTokens: res.cacheReadTokens,
        costUsd: actualUsd,
        durationMs: res.durationMs,
        status,
        model: res.model || opts.model,
      });

      this.db.finishRun(run.id, {
        status,
        model: res.model || opts.model,
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        cacheReadTokens: res.cacheReadTokens,
        thinkingTokens: res.thinkingTokens,
        costUsd: actualUsd,
        baselineCostUsd: est.baselineUsd,
        savedUsd,
        durationMs: res.durationMs,
        nativeSessionId: res.nativeSessionId,
        error: res.error ?? null,
      });

      this.db.addThreadUsage(opts.threadId, {
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        cacheReadTokens: res.cacheReadTokens,
        costUsd: actualUsd,
        savedUsd,
      });

      this.db.updateThread(opts.threadId, {
        status: status === "error" ? "error" : "idle",
      });

      this.broadcast({
        type: "result",
        threadId: opts.threadId,
        messageId: assistantMsg.id,
        runId: run.id,
        harness: opts.harness,
        model: res.model || opts.model,
        nativeSessionId: res.nativeSessionId ?? undefined,
        text: displayFinalText,
        durationMs: res.durationMs,
        usage: {
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          cacheReadTokens: res.cacheReadTokens,
          thinkingTokens: res.thinkingTokens,
          costUsd: actualUsd,
        },
        error: res.error,
        timestamp: Date.now(),
      });

      const usageLimit =
        status === "error"
          ? res.usageLimit ?? detectUsageLimit(opts.harness, res.error)
          : null;
      if (usageLimit && !opts.deferLimitNote) {
        await this.noteUsageLimit(opts.threadId, usageLimit);
      }

      return {
        messageId: assistantMsg.id,
        runId: run.id,
        text: displayFinalText,
        exitCode: res.exitCode,
        usageLimit,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (this.knowledge) {
        try {
          const captured = this.knowledge.captureFromExecution({
            projectId: opts.projectId,
            threadId: opts.threadId,
            runId: run.id,
            taskId: opts.taskId ?? null,
            messageId: assistantMsg.id,
            harness: opts.harness,
            agentRole: opts.agentRole,
            model: opts.model,
            purpose: opts.purpose,
            prompt: opts.prompt,
            responseText: accText || `실행 오류: ${msg}`,
            toolCalls,
            status: "error",
            error: msg,
            inputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
            durationMs: 0,
          });
          if (captured.entry) {
            this.broadcast({
              type: "knowledge_recorded",
              threadId: opts.threadId,
              messageId: assistantMsg.id,
              runId: run.id,
              harness: opts.harness,
              model: opts.model,
              knowledgeEntry: captured.entry,
              timestamp: Date.now(),
            });
          }
        } catch {
          // ignore
        }
      }
      this.db.updateMessage(assistantMsg.id, {
        content: accText || `실행 오류: ${msg}`,
        status: "error",
      });
      this.db.finishRun(run.id, { status: "error", error: msg });
      this.db.updateThread(opts.threadId, { status: "error" });
      this.broadcast({
        type: "error",
        threadId: opts.threadId,
        messageId: assistantMsg.id,
        runId: run.id,
        harness: opts.harness,
        error: msg,
        timestamp: Date.now(),
      });
      return { messageId: assistantMsg.id, runId: run.id, text: msg, exitCode: 1 };
    } finally {
      this.activeControllers.delete(opts.threadId);
    }
  }

  async runPipelineInThread(params: {
    threadId: string;
    pipelineId: string;
    prompt: string;
    taskId?: string | null;
    scheduleId?: string | null;
    permissionMode?: PermissionMode;
  }): Promise<{ messageId: string; runId: string; lastText: string; ok: boolean }> {
    const thread = this.db.getThread(params.threadId);
    const pipeline = this.db.getPipeline(params.pipelineId);
    if (!thread) throw new Error(`Thread not found: ${params.threadId}`);
    if (!pipeline) throw new Error(`Pipeline not found: ${params.pipelineId}`);
    const project = this.db.getProject(thread.projectId);
    if (!project) throw new Error(`Project not found: ${thread.projectId}`);
    if (this.isRunning(thread.id)) {
      throw new Error("이 스레드에서 이미 에이전트가 실행 중입니다. 중단 후 다시 시도하세요.");
    }
    const state = { cancelled: false };
    this.pipelineRuns.set(thread.id, state);
    try {
      return await this.runPipelineStages(thread, project, pipeline, params, state);
    } finally {
      this.pipelineRuns.delete(thread.id);
    }
  }

  private async runPipelineStages(
    thread: UnifiedThread,
    project: Project,
    pipeline: PipelinePreset,
    params: {
      threadId: string;
      pipelineId: string;
      prompt: string;
      taskId?: string | null;
      scheduleId?: string | null;
      permissionMode?: PermissionMode;
    },
    state: { cancelled: boolean }
  ): Promise<{ messageId: string; runId: string; lastText: string; ok: boolean }> {
    // A worktree thread gets its worktree before the first stage, so every stage works in it
    // (stages are run without per-turn worktree creation).
    let cwd = thread.worktreePath || project.path;
    if (thread.useWorktree && !thread.worktreePath) {
      const wt = await createIsolatedWorktree(project.path, thread.id);
      if (wt.ok && wt.worktreePath) {
        cwd = wt.worktreePath;
        this.db.updateThread(thread.id, { worktreePath: wt.worktreePath });
      }
    }
    const permissionMode = params.permissionMode ?? thread.permissionMode;

    this.db.createMessage({
      threadId: thread.id,
      role: "user",
      harness: null,
      model: null,
      content: `[파이프라인 실행: ${pipeline.name}]\n\n${params.prompt}`,
      thinking: null,
      toolCalls: [],
      handoffMeta: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      costUsd: 0,
      durationMs: 0,
      status: "done",
    });

    let prevOutput = "";
    let prevHarness: HarnessId | null = null;
    let lastMsgId = "";
    let lastRunId = "";
    let allOk = true;

    for (let i = 0; i < pipeline.stages.length; i++) {
      const stage = pipeline.stages[i];
      if (state.cancelled) {
        allOk = false;
        break;
      }

      // Conditional escalation check (e.g., Hermes $0 monitor -> only escalate to Claude on [ESCALATE])
      if (stage.onlyIfPreviousMatches) {
        let matched = false;
        try {
          const re = new RegExp(stage.onlyIfPreviousMatches, "i");
          matched = re.test(prevOutput);
        } catch {
          matched = prevOutput
            .toLowerCase()
            .includes(stage.onlyIfPreviousMatches.toLowerCase());
        }
        if (!matched) {
          const skipMsg = this.db.createMessage({
            threadId: thread.id,
            role: "system",
            harness: stage.harness,
            model: stage.model,
            content: `스테이지 "${stage.name}" 생략됨 — 이전 출력에서 조건(\`${stage.onlyIfPreviousMatches}\`) 미감지, 유료 토큰 절약`,
            thinking: null,
            toolCalls: [],
            handoffMeta: null,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            costUsd: 0,
            durationMs: 0,
            status: "done",
          });
          lastMsgId = skipMsg.id;
          continue;
        }
      }

      // Resolve linked project role (if stage references a custom ProjectRole)
      // A stage linked to a role follows the role's current settings: the stage only
      // keeps a copy from when it was linked, and later role edits must take effect.
      // (Changing a stage's harness/model in the builder unlinks it.)
      const linkedRole = stage.roleId ? this.db.getProjectRole(stage.roleId) : null;
      const { harness: stageHarness, model: stageModel, effort: stageEffort, purpose: stagePurpose } =
        resolveStageSettings(stage, linkedRole);

      // Resolve availability/fallback for this stage
      const route = await this.router.resolveRoute({
        prompt: params.prompt,
        projectId: project.id,
        roleId: linkedRole?.id,
        explicitPurpose: stagePurpose,
        explicitHarness: stageHarness,
        explicitModel: stageModel,
        explicitEffort: stageEffort,
      });
      this.noteRouteChange(thread.id, route);

      this.broadcast({
        type: "pipeline_stage",
        threadId: thread.id,
        harness: route.harness,
        model: route.model,
        stageIndex: i,
        stageTotal: pipeline.stages.length,
        stageName: stage.name,
        timestamp: Date.now(),
      });

      let handoffSystemAppend: string | null = null;
      if (prevHarness) {
        // Every stage after the first hears from the one before it: a compressed packet,
        // or (with stage compression off) the previous stage's output as-is. Without
        // this, an uncompressed stage ran on the original prompt alone.
        const hMeta = stage.compressHandoff
          ? await this.handoff.buildHandoffPacket({
              threadId: thread.id,
              projectPath: cwd,
              fromHarness: prevHarness,
              toHarness: route.harness,
              toModel: route.model,
              useHermesCompressor: false, // keep multi-stage pipeline snappy
              extraInstruction: `Pipeline stage ${i + 1}/${pipeline.stages.length}: ${stage.name}`,
            })
          : buildRawStageHandoff({
              fromHarness: prevHarness,
              toHarness: route.harness,
              toModel: route.model,
              previousStageName: pipeline.stages[i - 1]?.name ?? "",
              previousOutput: prevOutput,
            });
        const hMsg = this.db.createMessage({
          threadId: thread.id,
          role: "handoff",
          harness: route.harness,
          model: route.model,
          content: hMeta.packet,
          thinking: null,
          toolCalls: [],
          handoffMeta: hMeta,
          inputTokens: hMeta.compressedTokens,
          outputTokens: 0,
          cacheReadTokens: 0,
          costUsd: 0,
          durationMs: 0,
          status: "done",
        });
        this.broadcast({
          type: "handoff",
          threadId: thread.id,
          messageId: hMsg.id,
          harness: route.harness,
          handoff: hMeta,
          timestamp: Date.now(),
        });
        handoffSystemAppend = hMeta.packet;
      }

      if (linkedRole?.systemPrompt) {
        const roleHeader = `[스테이지 역할 지침: ${linkedRole.name}]\n${linkedRole.systemPrompt}`;
        handoffSystemAppend = handoffSystemAppend
          ? `${roleHeader}\n\n${handoffSystemAppend}`
          : roleHeader;
      }

      if (this.skills) {
        const activeSkills = this.skills.buildActiveSkillsPrompt(
          project.id,
          project.path,
          route.harness
        );
        if (activeSkills.prompt) {
          handoffSystemAppend = handoffSystemAppend
            ? `${activeSkills.prompt}\n\n${handoffSystemAppend}`
            : activeSkills.prompt;
        }
      }

      if (this.knowledge) {
        const kn = this.knowledge.buildInjectionPrompt(project.id, params.prompt);
        if (kn.prompt) {
          handoffSystemAppend = handoffSystemAppend
            ? `${handoffSystemAppend}\n\n${kn.prompt}`
            : kn.prompt;
        }
      }

      const stagePrompt = stage.promptTemplate.replace(/\{\{input\}\}/g, params.prompt);
      const res = await this.executeSingleTurn({
        threadId: thread.id,
        projectId: project.id,
        cwd,
        prompt: stagePrompt,
        harness: route.harness,
        model: route.model,
        effort: route.effort,
        purpose: stage.purpose,
        permissionMode,
        maxBudgetUsd: route.maxBudgetUsd,
        budgetSource: route.budgetSource,
        systemAppend: handoffSystemAppend,
        useWorktree: false,
        taskId: params.taskId,
        scheduleId: params.scheduleId,
        routeReason: `[Stage ${i + 1}/${pipeline.stages.length}] ${stage.name}`,
        agentRole: `파이프라인: ${stage.name}`,
      });

      prevOutput = res.text;
      prevHarness = route.harness;
      lastMsgId = res.messageId;
      lastRunId = res.runId;
      if (res.exitCode !== 0) {
        allOk = false;
        break;
      }
    }

    return { messageId: lastMsgId, runId: lastRunId, lastText: prevOutput, ok: allOk };
  }

  async runTask(taskId: string): Promise<{ threadId: string; runId: string }> {
    const task = this.db.getTask(taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    const project = this.db.getProject(task.projectId);
    if (!project) throw new Error(`Project not found: ${task.projectId}`);

    let threadId = task.threadId;
    if (!threadId || !this.db.getThread(threadId)) {
      const t = this.db.createThread({
        projectId: task.projectId,
        title: `[Task] ${task.title}`,
        activeHarness: task.harness,
        activeModel: task.model,
        useWorktree: task.useWorktree,
        sharedContext: { goal: `${task.title}\n${task.description}` },
      });
      threadId = t.id;
    }

    this.db.updateTask(task.id, { status: "running", threadId });

    const prompt = task.description ? `${task.title}\n\n${task.description}` : task.title;

    try {
      if (task.mode === "pipeline" && task.pipelineId) {
        const res = await this.runPipelineInThread({
          threadId,
          pipelineId: task.pipelineId,
          prompt,
          taskId: task.id,
        });
        this.db.updateTask(task.id, {
          status: res.ok ? "review" : "failed",
          lastRunId: res.runId,
          lastOutput: res.lastText.slice(0, 2000),
        });
        return { threadId, runId: res.runId };
      } else {
        const res = await this.sendThreadMessage({
          threadId,
          prompt,
          harness: task.harness,
          model: task.model || undefined,
          purpose: task.purpose,
        });
        const run = res.runId ? this.db.getRun(res.runId) : null;
        const msg = this.db.getMessage(res.messageId);
        this.db.updateTask(task.id, {
          status: run?.status === "error" ? "failed" : "review",
          lastRunId: res.runId ?? null,
          lastOutput: msg?.content.slice(0, 2000) ?? null,
        });
        return { threadId, runId: res.runId ?? "" };
      }
    } catch (err) {
      this.db.updateTask(task.id, {
        status: "failed",
        lastOutput: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  async runSchedule(scheduleId: string): Promise<{ threadId: string | null; runId: string | null; ok: boolean; response: string }> {
    const sch = this.db.getSchedule(scheduleId);
    if (!sch) throw new Error(`Schedule not found: ${scheduleId}`);
    const project = this.db.getProject(sch.projectId);
    const cwd = project?.path || process.cwd();
    const startedAt = Date.now();

    const finishLog = (params: {
      ok: boolean;
      targetSummary: string;
      harness?: HarnessId | null;
      model?: string | null;
      inputTokens?: number;
      outputTokens?: number;
      costUsd?: number;
      response: string;
      error?: string | null;
      runId?: string | null;
    }) => {
      const durationMs = Date.now() - startedAt;
      const nextRunAt =
        sch.scheduleType === "once"
          ? null
          : sch.enabled
            ? computeNextRunForSchedule(sch, Date.now())
            : sch.nextRunAt;

      this.db.updateSchedule(sch.id, {
        lastRunAt: Date.now(),
        nextRunAt,
        lastRunId: params.runId ?? null,
        lastStatus: params.ok ? "done" : "failed",
        lastResponse: params.response.slice(0, 600),
        runCount: sch.runCount + 1,
      });

      this.db.addScheduleLog({
        scheduleId: sch.id,
        scheduleName: sch.name,
        targetType: sch.targetType,
        targetSummary: params.targetSummary,
        harness: params.harness ?? null,
        model: params.model ?? null,
        status: params.ok ? "done" : "error",
        inputTokens: params.inputTokens ?? 0,
        outputTokens: params.outputTokens ?? 0,
        costUsd: params.costUsd ?? 0,
        responsePreview: params.response.slice(0, 600),
        error: params.error ?? null,
        durationMs,
        executedAt: Date.now(),
      });
    };

    try {
      // 1. Custom HTTP Webhook delivery (Slack / Discord / n8n / custom endpoint)
      if (sch.targetType === "webhook") {
        const url = (sch.targetId || "").trim();
        if (!url || !/^https?:\/\//i.test(url)) {
          throw new Error("유효한 Webhook URL (http:// 또는 https://)이 필요합니다.");
        }
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 10_000);
        let resp: Response;
        try {
          resp = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              text: sch.prompt,
              content: sch.prompt,
              message: sch.prompt,
              scheduleId: sch.id,
              scheduleName: sch.name,
              timestamp: new Date().toISOString(),
            }),
            signal: ctrl.signal,
          });
        } finally {
          clearTimeout(timer);
        }
        const bodyText = await resp.text().catch(() => "");
        const ok = resp.ok;
        const preview = ok
          ? `HTTP ${resp.status} OK${bodyText ? ` · ${bodyText.slice(0, 160)}` : ""}`
          : `HTTP ${resp.status} ${bodyText.slice(0, 200)}`;
        finishLog({
          ok,
          targetSummary: `webhook:${url}`,
          response: preview,
          error: ok ? null : preview,
        });
        return { threadId: null, runId: null, ok, response: preview };
      }

      // 2. Hermes Messaging Platform delivery (Telegram / Discord / Slack / WhatsApp / Signal)
      if (sch.targetType === "hermes-platform") {
        const dest = (sch.targetId || "").trim();
        if (!dest) throw new Error("전송할 메신저 대상(예: telegram, discord:#ops, slack:#general)을 지정하세요.");
        const bin = resolveBinary("hermes");
        if (!bin) throw new Error("hermes CLI가 설치되어 있지 않습니다.");
        const res = await execQuick(bin, ["send", "--to", dest, "--json", sch.prompt], 15_000);
        const preview = (res.stdout || res.stderr || (res.ok ? "전송 완료" : "전송 실패")).trim();
        finishLog({
          ok: res.ok,
          targetSummary: `messenger:${dest}`,
          harness: "hermes",
          model: "hermes-send (0 tok)",
          response: preview,
          error: res.ok ? null : preview,
        });
        return { threadId: null, runId: null, ok: res.ok, response: preview };
      }

      // 3. Existing Braid Unified Thread delivery
      if (sch.targetType === "thread" && sch.targetId && this.db.getThread(sch.targetId)) {
        const thread = this.db.getThread(sch.targetId)!;
        const res = await this.sendThreadMessage({
          threadId: thread.id,
          prompt: sch.prompt,
          harness: sch.harness,
          model: sch.model || undefined,
          effort: sch.minimalTokenMode ? "low" : undefined,
          purpose: sch.purpose,
        });
        const run = res.runId ? this.db.getRun(res.runId) : null;
        const msg = this.db.getMessage(res.messageId);
        const ok = run?.status !== "error";
        const preview = msg?.content || (ok ? "스레드 전송 완료" : run?.error || "오류");
        finishLog({
          ok,
          targetSummary: `thread:${thread.title}`,
          harness: run?.harness ?? sch.harness,
          model: run?.model ?? sch.model,
          inputTokens: run?.inputTokens ?? 0,
          outputTokens: run?.outputTokens ?? 0,
          costUsd: run?.costUsd ?? 0,
          response: preview,
          error: ok ? null : run?.error ?? preview,
          runId: res.runId ?? null,
        });
        return { threadId: thread.id, runId: res.runId ?? null, ok, response: preview };
      }

      // 4. Native Session ID OR Ultra-Low-Token Harness Ping (5-Hour Rolling Window Renewal!)
      if (sch.targetType === "native-session" || (sch.targetType === "harness" && sch.minimalTokenMode && sch.mode === "single")) {
        const harness = sch.harness;
        const model =
          sch.model ||
          (harness === "claude"
            ? "haiku"
            : harness === "agy"
              ? "flash"
              : harness === "codex"
                ? "codex-mini-latest"
                : "qwen4-35b");
        const adapter = this.adapters.get(harness);
        const nativeSessionId = sch.targetType === "native-session" ? sch.targetId : null;

        const run = this.db.createRun({
          threadId: null,
          taskId: null,
          scheduleId: sch.id,
          projectId: sch.projectId,
          harness,
          model,
          purpose: sch.purpose,
          effort: "low",
          prompt: sch.prompt,
          status: "running",
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          thinkingTokens: 0,
          costUsd: 0,
          baselineCostUsd: 0,
          savedUsd: 0,
          durationMs: 0,
          nativeSessionId,
          error: null,
          startedAt,
        });

        const res = await adapter.run({
          prompt: sch.prompt,
          cwd,
          model,
          effort: "low",
          permissionMode: "plan",
          nativeSessionId,
          maxBudgetUsd: 0.1,
          budgetSource: `예약 작업 "${sch.name}"(저토큰 핑 고정 상한)`,
          noSessionPersistence: sch.minimalTokenMode && !nativeSessionId,
          onEvent: () => {},
        });

        const est = estimateCostUsd(harness, res.model || model, {
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          cacheReadTokens: res.cacheReadTokens,
        });
        const actualUsd = res.costUsd !== null ? res.costUsd : est.actualUsd;
        const savedUsd = Math.max(0, Number((est.baselineUsd - actualUsd).toFixed(6)));
        const ok = res.exitCode === 0 && !res.error;

        this.db.finishRun(run.id, {
          status: ok ? "done" : "error",
          model: res.model || model,
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          cacheReadTokens: res.cacheReadTokens,
          thinkingTokens: res.thinkingTokens,
          costUsd: actualUsd,
          baselineCostUsd: est.baselineUsd,
          savedUsd,
          durationMs: res.durationMs,
          nativeSessionId: res.nativeSessionId,
          error: res.error ?? null,
        });

        const preview = ok
          ? res.text.trim() || "윈도우 리뉴얼 핑 완료"
          : res.error || `exit code ${res.exitCode}`;
        const targetSummary = nativeSessionId
          ? `${harness}:session(${nativeSessionId.slice(0, 10)})`
          : `${harness}:${res.model || model}${sch.isWindowRenewal ? " (5h renewal)" : ""}`;

        finishLog({
          ok,
          targetSummary,
          harness,
          model: res.model || model,
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          costUsd: actualUsd,
          response: preview,
          error: ok ? null : preview,
          runId: run.id,
        });

        return { threadId: null, runId: run.id, ok, response: preview };
      }

      // 5. Standard Full Thread / Multi-Stage Pipeline Execution
      const thread = this.db.createThread({
        projectId: sch.projectId,
        title: `[예약] ${sch.name} (${new Date().toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })})`,
        activeHarness: sch.harness,
        activeModel: sch.model,
        sharedContext: { goal: sch.prompt },
      });

      if (sch.mode === "pipeline" && sch.pipelineId) {
        const res = await this.runPipelineInThread({
          threadId: thread.id,
          pipelineId: sch.pipelineId,
          prompt: sch.prompt,
          scheduleId: sch.id,
        });
        const run = res.runId ? this.db.getRun(res.runId) : null;
        finishLog({
          ok: res.ok,
          targetSummary: `pipeline:${sch.pipelineId}`,
          harness: run?.harness ?? sch.harness,
          model: run?.model ?? sch.model,
          inputTokens: run?.inputTokens ?? 0,
          outputTokens: run?.outputTokens ?? 0,
          costUsd: run?.costUsd ?? 0,
          response: res.lastText || (res.ok ? "파이프라인 완료" : "파이프라인 오류"),
          error: res.ok ? null : "Pipeline failed",
          runId: res.runId,
        });
        return { threadId: thread.id, runId: res.runId, ok: res.ok, response: res.lastText };
      } else {
        const res = await this.sendThreadMessage({
          threadId: thread.id,
          prompt: sch.prompt,
          harness: sch.harness,
          model: sch.model || undefined,
          purpose: sch.purpose,
        });
        const run = res.runId ? this.db.getRun(res.runId) : null;
        const msg = this.db.getMessage(res.messageId);
        const ok = run?.status !== "error";
        const preview = msg?.content || (ok ? "완료" : run?.error || "오류");
        finishLog({
          ok,
          targetSummary: `${sch.harness}:${run?.model || sch.model || "default"}`,
          harness: run?.harness ?? sch.harness,
          model: run?.model ?? sch.model,
          inputTokens: run?.inputTokens ?? 0,
          outputTokens: run?.outputTokens ?? 0,
          costUsd: run?.costUsd ?? 0,
          response: preview,
          error: ok ? null : run?.error ?? preview,
          runId: res.runId ?? null,
        });
        return { threadId: thread.id, runId: res.runId ?? null, ok, response: preview };
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      finishLog({
        ok: false,
        targetSummary: `${sch.targetType}:${sch.targetId || sch.harness}`,
        harness: sch.targetType === "webhook" ? null : sch.harness,
        model: sch.model || null,
        response: errMsg,
        error: errMsg,
      });
      throw err;
    }
  }

  private async handleSlashCommand(
    threadId: string,
    projectPath: string,
    raw: string
  ): Promise<{ messageId: string } | null> {
    const [cmd, ...rest] = raw.split(/\s+/);
    const arg = rest.join(" ").trim();
    const thread = this.db.getThread(threadId)!;

    if (cmd === "/handoff") {
      const target = rest[0] as HarnessId | undefined;
      if (!target || !["hermes", "agy", "claude", "codex"].includes(target)) {
        const msg = this.db.createMessage({
          threadId,
          role: "system",
          harness: null,
          model: null,
          content:
            "사용법: `/handoff <hermes|agy|claude|codex> [추가 지시]` — 현재 스레드 문맥을 압축해 대상 하네스로 전환합니다.",
          thinking: null,
          toolCalls: [],
          handoffMeta: null,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          costUsd: 0,
          durationMs: 0,
          status: "done",
        });
        return { messageId: msg.id };
      }
      const note = rest.slice(1).join(" ").trim();
      const hMeta = await this.handoff.buildHandoffPacket({
        threadId,
        projectPath,
        fromHarness: thread.activeHarness,
        toHarness: target,
        fromModel: thread.activeModel,
        toModel: this.router.defaultModelForHarness(target),
        useHermesCompressor: true,
        extraInstruction: note || undefined,
      });
      this.db.updateThread(threadId, {
        activeHarness: target,
        activeModel: this.router.defaultModelForHarness(target),
      });
      const msg = this.db.createMessage({
        threadId,
        role: "handoff",
        harness: target,
        model: this.router.defaultModelForHarness(target),
        content: hMeta.packet,
        thinking: null,
        toolCalls: [],
        handoffMeta: hMeta,
        inputTokens: hMeta.compressedTokens,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
        durationMs: 0,
        status: "done",
      });
      this.broadcast({
        type: "handoff",
        threadId,
        messageId: msg.id,
        harness: target,
        handoff: hMeta,
        timestamp: Date.now(),
      });
      return { messageId: msg.id };
    }

    if (cmd === "/compact") {
      const hMeta = await this.handoff.buildHandoffPacket({
        threadId,
        projectPath,
        fromHarness: thread.activeHarness,
        toHarness: thread.activeHarness,
        useHermesCompressor: true,
        extraInstruction: "Manual /compact context compression",
      });
      const msg = this.db.createMessage({
        threadId,
        role: "handoff",
        harness: thread.activeHarness,
        model: thread.activeModel,
        content: hMeta.packet,
        thinking: null,
        toolCalls: [],
        handoffMeta: hMeta,
        inputTokens: hMeta.compressedTokens,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
        durationMs: 0,
        status: "done",
      });
      return { messageId: msg.id };
    }

    if (cmd === "/route") {
      const decision = await this.router.resolveRoute({ prompt: arg || "테스트 코드 구현" });
      const msg = this.db.createMessage({
        threadId,
        role: "system",
        harness: decision.harness,
        model: decision.model,
        content: [
          `### 스마트 라우팅 예측 결과`,
          `- **분류된 목적**: \`${decision.purpose}\``,
          `- **추천 하네스/모델**: **${decision.harness.toUpperCase()}** / \`${decision.model}\` (effort: \`${decision.effort}\`)`,
          `- **예상 비용 절감률 (Claude Sonnet 기준)**: **${decision.estimatedSavingsPct}%**`,
          `- **근거**: ${decision.reason}`,
        ].join("\n"),
        thinking: null,
        toolCalls: [],
        handoffMeta: null,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
        durationMs: 0,
        status: "done",
      });
      return { messageId: msg.id };
    }

    if (cmd === "/diff") {
      const git = await inspectProjectGit(thread.worktreePath || projectPath);
      const body = !git.isGitRepo
        ? "현재 프로젝트는 Git 저장소가 아닙니다."
        : git.changedFiles.length === 0
          ? `브랜치 \`${git.branch}\` — 변경된 파일이 없습니다.`
          : [
              `### Git Diff (\`${git.branch}\`, 변경 ${git.dirtyCount.toLocaleString("en-US")}건)`,
              "```diff",
              git.diffPreview.slice(0, 5000) || git.diffStat,
              "```",
            ].join("\n");
      const msg = this.db.createMessage({
        threadId,
        role: "system",
        harness: null,
        model: null,
        content: body,
        thinking: null,
        toolCalls: [],
        handoffMeta: null,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
        durationMs: 0,
        status: "done",
      });
      return { messageId: msg.id };
    }

    if (cmd === "/budget") {
      const spend = this.router.getTodaySpendByHarness();
      const policies = this.db.listBudgetPolicies();
      const lines = ["### 오늘 하네스별 사용량 및 예산 현황"];
      for (const h of ["hermes", "agy", "claude", "codex"] as const) {
        const p = policies.find((x) => x.scope === h);
        const s = spend[h];
        const usdStr = s.usd.toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 4,
        });
        const capStr = p
          ? p.dailyUsdLimit.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
          : "-";
        lines.push(
          `- **${h.toUpperCase()}**: ${s.tokens.toLocaleString("en-US")} tok / $${usdStr} (한도: $${capStr})`
        );
      }
      const msg = this.db.createMessage({
        threadId,
        role: "system",
        harness: null,
        model: null,
        content: lines.join("\n"),
        thinking: null,
        toolCalls: [],
        handoffMeta: null,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
        durationMs: 0,
        status: "done",
      });
      return { messageId: msg.id };
    }

    if (cmd === "/graphify" && this.graphify) {
      const proj = this.db.getProject(thread.projectId);
      if (proj) {
        const snap = this.graphify.buildProjectGraph(proj, true);
        const skill = this.db.getSharedSkill("graphify");
        if (skill) {
          this.db.setProjectSkillState(proj.id, skill.id, true, "auto-inject");
        }
        const msg = this.db.createMessage({
          threadId,
          role: "system",
          harness: null,
          model: null,
          content:
            snap.reportMarkdown +
            `\n\n---\n저장 경로: \`${snap.outputDir}/GRAPH_REPORT.md\` (Graphify 자동 주입 활성화됨 — 4개 하네스 공유)`,
          thinking: null,
          toolCalls: [],
          handoffMeta: null,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          costUsd: 0,
          durationMs: 0,
          status: "done",
        });
        return { messageId: msg.id };
      }
    }

    if (cmd === "/skills" && this.skills) {
      const list = this.skills.listSkills(thread.projectId);
      const lines = [
        "### 현재 프로젝트 공유 스킬 상태 (4개 하네스 공통)",
        ...list.map(
          (s) =>
            `- **${s.name}** (\`${s.slashCommand}\`): ${
              s.enabledForProject ? `활성 [${s.projectMode || s.activeMode}]` : "비활성"
            }`
        ),
        "",
        "사용 예: `/graphify`, `/ponytail ultra`, `/ponytail off`, `/caveman`, `/caveman off`",
      ];
      const msg = this.db.createMessage({
        threadId,
        role: "system",
        harness: null,
        model: null,
        content: lines.join("\n"),
        thinking: null,
        toolCalls: [],
        handoffMeta: null,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
        durationMs: 0,
        status: "done",
      });
      return { messageId: msg.id };
    }

    if (this.skills) {
      const normalizedCmd = cmd === "/ultracave" ? "/caveman" : cmd;
      const effectiveArg = cmd === "/ultracave" ? "ultra" : arg;
      const allSkills = this.skills.listSkills(thread.projectId);
      const matched = allSkills.find((s) => s.slashCommand === normalizedCmd);
      if (matched) {
        const lowerArg = effectiveArg.toLowerCase();
        if (lowerArg === "off" || lowerArg === "disable") {
          this.db.setProjectSkillState(thread.projectId, matched.id, false, matched.projectMode);
          const msg = this.db.createMessage({
            threadId,
            role: "system",
            harness: null,
            model: null,
            content: `스킬 **${matched.name}** 비활성화됨 (현재 프로젝트).`,
            thinking: null,
            toolCalls: [],
            handoffMeta: null,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            costUsd: 0,
            durationMs: 0,
            status: "done",
          });
          return { messageId: msg.id };
        }
        const chosenMode =
          lowerArg && matched.modes.includes(lowerArg)
            ? lowerArg
            : matched.projectMode || matched.activeMode;
        this.db.setProjectSkillState(thread.projectId, matched.id, true, chosenMode);
        const msg = this.db.createMessage({
          threadId,
          role: "system",
          harness: null,
          model: null,
          content: `스킬 **${matched.name}** 활성화됨 (모드: \`${chosenMode}\`, 적용 하네스: ${matched.harnesses.join(", ")}).`,
          thinking: null,
          toolCalls: [],
          handoffMeta: null,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          costUsd: 0,
          durationMs: 0,
          status: "done",
        });
        return { messageId: msg.id };
      }
    }

    if (cmd === "/knowledge") {
      const entries = this.db.listKnowledgeEntries({
        projectId: thread.projectId,
        scope: "project_plus_global",
        query: arg || undefined,
        limit: 8,
      });
      const lines =
        entries.length === 0
          ? [
              "### 프로젝트 지식 저널",
              arg
                ? `검색어 \`${arg}\`에 일치하는 지식 기록이 없습니다.`
                : "아직 누적된 지식 기록이 없습니다. 에이전트가 작업을 완료하면 4단계(시도·문제·해결·원리/다른 경우)로 자동 축적됩니다.",
            ]
          : [
              `### 프로젝트 지식 저널 (${entries.length}건 표시${arg ? ` · 검색: ${arg}` : ""})`,
              ...entries.map((e, idx) => {
                const dt = new Date(e.createdAt).toLocaleString("ko-KR");
                return [
                  `**${idx + 1}. ${e.title}** (\`${e.harness.toUpperCase()}\` · \`${e.model}\` · ${dt} · \`${e.outcome}\`)`,
                  `  - **1. 시도**: ${e.attempted.replace(/\n/g, " ")}`,
                  `  - **2. 문제**: ${e.problem.replace(/\n/g, " ")}`,
                  `  - **3. 해결**: ${e.resolution.replace(/\n/g, " ")}`,
                  `  - **4. 원리/다른 경우**: ${e.whyAndTransfer.replace(/\n/g, " ")}`,
                ].join("\n");
              }),
            ];
      const msg = this.db.createMessage({
        threadId,
        role: "system",
        harness: null,
        model: null,
        content: lines.join("\n\n"),
        thinking: null,
        toolCalls: [],
        handoffMeta: null,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
        durationMs: 0,
        status: "done",
      });
      return { messageId: msg.id };
    }

    if (cmd === "/help") {
      const msg = this.db.createMessage({
        threadId,
        role: "system",
        harness: null,
        model: null,
        content: [
          "### Braid 슬래시 커맨드",
          "- `/knowledge [검색어]` — 현재 프로젝트에 누적된 4단계 지식 저널(시도·문제·해결·원리) 조회",
          "- `/graphify` — 현재 프로젝트 코드베이스 지식 그래프 구축 및 자동 주입 활성화",
          "- `/ponytail [lite|full|ultra|off]` — YAGNI · 과잉 설계 방지 시니어 모드 전환",
          "- `/caveman [standard|ultra|off]` — 출력 토큰 초압축 모드 전환 (`/ultracave` 지원)",
          "- `/skills` — 현재 프로젝트에 활성화된 4-하네스 공유 스킬 현황 확인",
          "- `/handoff <hermes|agy|claude|codex> [메모]` — 현재 문맥을 압축해 지정 하네스로 핸드오프 전환",
          "- `/compact` — 현재 대화 문맥을 요약 패킷으로 압축",
          "- `/route <프롬프트>` — 토큰 절약 라우터가 선택할 하네스와 모델을 미리 확인",
          "- `/diff` — 현재 프로젝트 또는 Worktree의 Git 변경사항 확인",
          "- `/budget` — 오늘 하네스별 토큰·비용 및 예산 한도 확인",
        ].join("\n"),
        thinking: null,
        toolCalls: [],
        handoffMeta: null,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
        durationMs: 0,
        status: "done",
      });
      return { messageId: msg.id };
    }

    return null;
  }
}
