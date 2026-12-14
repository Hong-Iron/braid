#!/usr/bin/env node
/**
 * Braid Cross-Agent Stdio MCP Bridge Server.
 *
 * Register this server in Claude Code, Hermes Agent, AND Antigravity CLI (`agy`)
 * so active agents inside ANY of the three harnesses can directly:
 *  - Delegate bulky/cheap work to Hermes local LLM ($0) or another harness
 *  - Save and read cross-harness Shared Project Memory
 *  - Check live Token & USD Budget status before making expensive calls
 *  - Queue tasks onto the Braid Mission Control Kanban board
 */

import readline from "node:readline";
import { OrchestratorDB } from "./db.js";
import { AdapterRegistry } from "./adapters/index.js";
import { SmartRouter, estimateCostUsd } from "./services/router.js";
import { KnowledgeJournalService } from "./services/knowledge.js";
import type { HarnessId, KnowledgeOutcome, TaskPurpose } from "./types.js";

const db = new OrchestratorDB();
const adapters = new AdapterRegistry();
const router = new SmartRouter(db, adapters);
const knowledge = new KnowledgeJournalService(db, adapters);

const TOOLS = [
  {
    name: "braid_delegate",
    description:
      "Delegate a focused subtask to another local AI harness (hermes local $0 LLM for exploration/summarization/log triage, agy for planning/review, or claude for critical code edits). Returns the peer agent's response and token/cost telemetry.",
    inputSchema: {
      type: "object",
      properties: {
        target_harness: {
          type: "string",
          enum: ["hermes", "agy", "claude", "codex", "auto"],
          description:
            "Target harness. Prefer 'hermes' for $0 exploration, log analysis, and summarization; 'agy' or 'codex' for separate quota pools; 'claude' for critical edits.",
        },
        prompt: {
          type: "string",
          description: "Self-contained concise task brief for the target agent.",
        },
        cwd: {
          type: "string",
          description: "Working directory path (defaults to current directory).",
        },
        model: {
          type: "string",
          description: "Optional model override.",
        },
      },
      required: ["target_harness", "prompt"],
    },
  },
  {
    name: "braid_save_context",
    description:
      "Persist a compact architectural decision, verified finding, or handoff note into Braid Shared Memory so Claude, AGY, and Hermes share context without re-reading files.",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", description: "Short unique topic key (e.g. 'auth-flow', 'test-failures')" },
        value: { type: "string", description: "Concise verified context to share with peer agents." },
        source_harness: { type: "string", enum: ["hermes", "agy", "claude", "codex"] },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["key", "value"],
    },
  },
  {
    name: "braid_read_context",
    description:
      "Read shared project context notes saved by Claude, AGY, Hermes, or the user in Braid.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional keyword filter." },
        limit: { type: "number", description: "Max entries to return (default 15)." },
      },
    },
  },
  {
    name: "braid_budget_status",
    description:
      "Inspect today's token consumption, USD spend, and remaining daily budget across Hermes, AGY, and Claude.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "braid_create_task",
    description:
      "Add a follow-up task to the Braid Mission Control Kanban board, assigned to a specific harness or multi-stage pipeline.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        description: { type: "string" },
        harness: { type: "string", enum: ["hermes", "agy", "claude", "codex"] },
        priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
      },
      required: ["title"],
    },
  },
  {
    name: "braid_record_knowledge",
    description:
      "Record a structured 4-part project knowledge entry (1. what was attempted, 2. what the problem was, 3. how it was resolved, 4. why it worked & what happens in other cases) with exact harness, model, role, and timestamp provenance so all 4 harnesses share compounding knowledge.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short 1-line title of the finding or experiment." },
        harness: { type: "string", enum: ["hermes", "agy", "claude", "codex"] },
        model: { type: "string", description: "Exact model ID used (e.g. claude-sonnet-4-6, qwen4-35b)." },
        agent_role: { type: "string", description: "Optional role label (e.g. '코드 탐색', '핵심 구현')." },
        outcome: { type: "string", enum: ["resolved", "failed", "partial", "insight"] },
        attempted: { type: "string", description: "1. What was attempted." },
        problem: { type: "string", description: "2. What went wrong / root cause (if any)." },
        resolution: { type: "string", description: "3. How it was solved (if solved)." },
        why_and_transfer: {
          type: "string",
          description: "4. Why the fix worked and how it behaves or breaks in other cases.",
        },
        tags: { type: "array", items: { type: "string" } },
        files_touched: { type: "array", items: { type: "string" } },
        shared_global: { type: "boolean", description: "Share across all projects if true." },
      },
      required: ["title", "attempted", "problem", "resolution", "why_and_transfer"],
    },
  },
  {
    name: "braid_search_knowledge",
    description:
      "Search Braid's compounding 4-part project knowledge base across Claude, AGY, Hermes, and Codex runs (returns attempted, problem, resolution, why_and_transfer, plus harness/model/timestamp provenance).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keyword, file path, error text, or tag filter." },
        harness: { type: "string", enum: ["hermes", "agy", "claude", "codex"] },
        model: { type: "string", description: "Optional exact model filter." },
        outcome: { type: "string", enum: ["resolved", "failed", "partial", "insight"] },
        limit: { type: "number", description: "Max entries to return (default 10)." },
      },
    },
  },
];

function send(msg: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function handleToolCall(
  name: string,
  args: Record<string, unknown>
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  if (name === "braid_budget_status") {
    const spend = router.getTodaySpendByHarness();
    const policies = db.listBudgetPolicies();
    const statuses = await adapters.detectAll();
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              todaySpend: spend,
              policies,
              harnesses: statuses.map((s) => ({
                id: s.id,
                installed: s.installed,
                activeModel: s.activeModel,
                costTier: s.costTier,
              })),
            },
            null,
            2
          ),
        },
      ],
    };
  }

  if (name === "braid_save_context") {
    const projects = db.listProjects();
    const entry = db.saveSharedMemory({
      projectId: projects[0]?.id ?? null,
      key: String(args.key ?? "note"),
      value: String(args.value ?? ""),
      sourceHarness: (args.source_harness as HarnessId) ?? "user",
      tags: Array.isArray(args.tags) ? args.tags.map(String) : [],
    });
    return {
      content: [{ type: "text", text: `Saved shared context '${entry.key}' (id=${entry.id})` }],
    };
  }

  if (name === "braid_read_context") {
    const limit = typeof args.limit === "number" ? args.limit : 15;
    const query = typeof args.query === "string" ? args.query.toLowerCase() : "";
    let entries = db.listSharedMemory(null, Math.max(limit, 50));
    if (query) {
      entries = entries.filter(
        (e) =>
          e.key.toLowerCase().includes(query) ||
          e.value.toLowerCase().includes(query) ||
          e.tags.some((t) => t.toLowerCase().includes(query))
      );
    }
    return {
      content: [{ type: "text", text: JSON.stringify(entries.slice(0, limit), null, 2) }],
    };
  }

  if (name === "braid_record_knowledge") {
    const projects = db.listProjects();
    const proj = projects[0];
    if (!proj) {
      return {
        isError: true,
        content: [{ type: "text", text: "No project registered in Braid." }],
      };
    }
    const entry = db.createKnowledgeEntry({
      projectId: proj.id,
      projectName: proj.name,
      harness: (args.harness as HarnessId) || "claude",
      model: String(args.model ?? "unknown"),
      agentRole: String(args.agent_role ?? "MCP 에이전트"),
      purpose: (args.purpose as TaskPurpose) || "code",
      outcome: (args.outcome as KnowledgeOutcome) || "resolved",
      title: String(args.title ?? "지식 기록"),
      attempted: String(args.attempted ?? ""),
      problem: String(args.problem ?? "없음"),
      resolution: String(args.resolution ?? ""),
      whyAndTransfer: String(args.why_and_transfer ?? ""),
      tags: Array.isArray(args.tags) ? args.tags.map(String) : [],
      filesTouched: Array.isArray(args.files_touched) ? args.files_touched.map(String) : [],
      sharedGlobal: Boolean(args.shared_global),
      autoCaptured: false,
      extractionMode: "agent-structured",
    });
    const synced = knowledge.syncProjectKnowledgeLedger(proj);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              recorded: true,
              id: entry.id,
              harness: entry.harness,
              model: entry.model,
              createdAt: new Date(entry.createdAt).toISOString(),
              ledgerPath: synced.markdownPath,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  if (name === "braid_search_knowledge") {
    const projects = db.listProjects();
    const entries = db.listKnowledgeEntries({
      projectId: projects[0]?.id,
      scope: "project_plus_global",
      query: typeof args.query === "string" ? args.query : undefined,
      harness: typeof args.harness === "string" ? (args.harness as HarnessId) : undefined,
      model: typeof args.model === "string" ? args.model : undefined,
      outcome: typeof args.outcome === "string" ? (args.outcome as KnowledgeOutcome) : undefined,
      limit: typeof args.limit === "number" ? args.limit : 10,
    });
    return {
      content: [{ type: "text", text: JSON.stringify(entries, null, 2) }],
    };
  }

  if (name === "braid_create_task") {
    const projects = db.listProjects();
    if (projects.length === 0) {
      return {
        isError: true,
        content: [{ type: "text", text: "No project registered in Braid." }],
      };
    }
    const task = db.createTask({
      projectId: projects[0].id,
      title: String(args.title ?? "Untitled Task"),
      description: String(args.description ?? ""),
      harness: (args.harness as HarnessId) ?? "hermes",
      priority: (args.priority as "low" | "medium" | "high" | "urgent") ?? "medium",
    });
    return {
      content: [{ type: "text", text: JSON.stringify(task, null, 2) }],
    };
  }

  if (name === "braid_delegate") {
    const targetArg = String(args.target_harness ?? "hermes") as HarnessId | "auto";
    const prompt = String(args.prompt ?? "").trim();
    const cwd = typeof args.cwd === "string" && args.cwd ? args.cwd : process.cwd();
    const modelArg = typeof args.model === "string" ? args.model : undefined;

    if (!prompt) {
      return { isError: true, content: [{ type: "text", text: "prompt is required" }] };
    }

    const decision = await router.resolveRoute({
      prompt,
      explicitHarness: targetArg,
      explicitModel: modelArg,
    });

    const project = db.listProjects()[0];
    const parentThreadId =
      typeof args.parent_thread_id === "string" && db.getThread(args.parent_thread_id)
        ? args.parent_thread_id
        : db.listThreads(project?.id)[0]?.id ?? null;

    const subThread = project
      ? db.createThread({
          projectId: project.id,
          parentThreadId,
          subagentRole: "mcp-delegate",
          title: `[MCP 위임] ${prompt.slice(0, 40)}`,
          activeHarness: decision.harness,
          activeModel: decision.model,
        })
      : null;

    if (subThread) {
      db.createMessage({
        threadId: subThread.id,
        role: "user",
        harness: null,
        model: null,
        content: prompt,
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
    }

    const run = db.createRun({
      threadId: subThread?.id ?? null,
      taskId: null,
      scheduleId: null,
      projectId: project?.id ?? null,
      harness: decision.harness,
      model: decision.model,
      purpose: decision.purpose,
      effort: decision.effort,
      prompt: `[MCP Delegate] ${prompt}`,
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

    const adapter = adapters.get(decision.harness);
    const res = await adapter.run({
      prompt,
      cwd,
      model: decision.model,
      effort: decision.effort,
      permissionMode: "acceptEdits",
      maxBudgetUsd: decision.maxBudgetUsd,
      budgetSource: decision.budgetSource,
      onEvent: () => {},
    });

    const est = estimateCostUsd(decision.harness, res.model || decision.model, {
      inputTokens: res.inputTokens,
      outputTokens: res.outputTokens,
      cacheReadTokens: res.cacheReadTokens,
    });
    const actualUsd = res.costUsd !== null ? res.costUsd : est.actualUsd;
    const savedUsd = Math.max(0, Number((est.baselineUsd - actualUsd).toFixed(6)));

    if (subThread) {
      db.createMessage({
        threadId: subThread.id,
        role: "assistant",
        harness: decision.harness,
        model: res.model || decision.model,
        content: res.text || res.error || "(응답 없음)",
        thinking: res.thinking || null,
        toolCalls: [],
        handoffMeta: null,
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        cacheReadTokens: res.cacheReadTokens,
        costUsd: actualUsd,
        durationMs: res.durationMs,
        status: res.exitCode === 0 ? "done" : "error",
      });
      db.addThreadUsage(subThread.id, {
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        cacheReadTokens: res.cacheReadTokens,
        costUsd: actualUsd,
        savedUsd,
      });
      db.updateThread(subThread.id, { status: res.exitCode === 0 ? "idle" : "error" });
    }

    db.finishRun(run.id, {
      status: res.exitCode === 0 ? "done" : "error",
      model: res.model || decision.model,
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

    if (project) {
      try {
        knowledge.captureFromExecution({
          projectId: project.id,
          threadId: subThread?.id ?? null,
          runId: run.id,
          harness: decision.harness,
          agentRole: "MCP 위임",
          model: res.model || decision.model,
          purpose: decision.purpose,
          prompt,
          responseText: res.text || res.error || "",
          toolCalls: [],
          status: res.exitCode === 0 ? "done" : "error",
          error: res.error ?? null,
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          costUsd: actualUsd,
          durationMs: res.durationMs,
        });
      } catch {
        // ignore knowledge capture failure in MCP delegate
      }
    }

    return {
      isError: res.exitCode !== 0,
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              harness: decision.harness,
              model: res.model || decision.model,
              durationMs: res.durationMs,
              tokens: {
                input: res.inputTokens,
                output: res.outputTokens,
                cacheRead: res.cacheReadTokens,
              },
              actualUsd,
              savedUsdVsClaude: savedUsd,
              response: res.text,
              error: res.error,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
}

export async function handleRpcMessage(rawLine: string): Promise<Record<string, unknown> | null> {
  let req: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    req = JSON.parse(rawLine);
  } catch {
    return null;
  }

  const { id, method, params } = req;
  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return null;
  }

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "braid-bridge", version: "0.1.0" },
      },
    };
  }

  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: { tools: TOOLS },
    };
  }

  if (method === "tools/call") {
    const toolName = String(params?.name ?? "");
    const toolArgs = (params?.arguments as Record<string, unknown>) ?? {};
    const result = await handleToolCall(toolName, toolArgs);
    return {
      jsonrpc: "2.0",
      id,
      result,
    };
  }

  if (id !== undefined) {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }
  return null;
}

/** Runs the JSON-RPC loop over stdin/stdout. */
export function runMcpBridgeStdio(): void {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    if (!line.trim()) return;
    const reply = await handleRpcMessage(line);
    if (reply) send(reply);
  });
}

// Start stdio loop only when invoked directly as CLI (import.meta.url is absent in the bundled executable)
const isMain =
  typeof import.meta.url === "string" &&
  !!process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));
if (isMain) {
  runMcpBridgeStdio();
}
