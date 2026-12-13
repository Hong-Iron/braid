import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OrchestratorDB } from "../db.js";
import type { TelemetryService } from "./telemetry.js";
import type {
  NativeSessionSummary,
  SessionArtifactItem,
  SessionCommandRecord,
  SessionDeliverableFile,
  SessionInspectTurn,
  SessionInspection,
  ToolCallItem,
} from "../types.js";

function recordFile(
  map: Map<string, SessionDeliverableFile>,
  filePath: unknown,
  action: SessionDeliverableFile["action"]
): void {
  if (typeof filePath !== "string" || !filePath.trim()) return;
  const cleaned = filePath.trim();
  const existing = map.get(cleaned);
  if (!existing) {
    map.set(cleaned, { path: cleaned, action, count: 1 });
    return;
  }
  existing.count += 1;
  // Promote read -> modified -> created / artifact
  const rank: Record<SessionDeliverableFile["action"], number> = {
    read: 1,
    modified: 2,
    created: 3,
    artifact: 4,
  };
  if (rank[action] > rank[existing.action]) {
    existing.action = action;
  }
}

function classifyToolEffects(
  toolName: string,
  input: Record<string, unknown> | string | undefined,
  output: string | undefined,
  isError: boolean | undefined,
  filesMap: Map<string, SessionDeliverableFile>,
  commands: SessionCommandRecord[],
  toolCounts: Map<string, number>
): void {
  toolCounts.set(toolName, (toolCounts.get(toolName) ?? 0) + 1);
  const obj = typeof input === "object" && input ? input : null;
  const lower = toolName.toLowerCase();

  if (obj) {
    const fpath =
      obj.file_path ?? obj.path ?? obj.Path ?? obj.target_file ?? obj.TargetFile ?? obj.filename;
    if (/(write|create|save)/.test(lower)) {
      recordFile(filesMap, fpath, "created");
    } else if (/(edit|patch|replace|modify|multi_edit|notebook)/.test(lower)) {
      recordFile(filesMap, fpath, "modified");
    } else if (/(read|view|open|cat)/.test(lower)) {
      recordFile(filesMap, fpath, "read");
    }

    const cmd = obj.command ?? obj.CommandLine ?? obj.cmd;
    if (typeof cmd === "string" && cmd.trim()) {
      commands.push({
        command: cmd.trim().slice(0, 320),
        outputPreview: output ? output.slice(0, 260) : undefined,
        isError: Boolean(isError),
      });
    }
  }
}

function buildToolBreakdown(toolCounts: Map<string, number>): Array<{ name: string; count: number }> {
  return Array.from(toolCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 14);
}

function sortFiles(filesMap: Map<string, SessionDeliverableFile>): SessionDeliverableFile[] {
  const rank: Record<SessionDeliverableFile["action"], number> = {
    artifact: 0,
    created: 1,
    modified: 2,
    read: 3,
  };
  return Array.from(filesMap.values())
    .sort((a, b) => rank[a.action] - rank[b.action] || b.count - a.count)
    .slice(0, 60);
}

export class SessionInspectorService {
  constructor(
    private readonly db: OrchestratorDB,
    private readonly telemetry: TelemetryService
  ) {}

  inspect(source: NativeSessionSummary["source"], id: string): SessionInspection | null {
    const all = this.telemetry.listUnifiedSessions({ scope: "all" });
    const summary =
      all.find((s) => s.source === source && s.id === id) ??
      all.find((s) => s.id === id) ??
      null;

    const subSessions = all.filter((s) => s.parentId === id);

    if (source === "orchestrator") {
      return this.inspectOrchestrator(id, summary, subSessions);
    }
    if (source === "claude-jsonl") {
      return this.inspectClaude(id, summary, subSessions);
    }
    if (source === "hermes-db") {
      return this.inspectHermes(id, summary, subSessions);
    }
    if (source === "agy-db") {
      return this.inspectAgy(id, summary, subSessions);
    }
    if (source === "codex-jsonl") {
      return this.inspectCodex(id, summary, subSessions);
    }
    return null;
  }

  private inspectOrchestrator(
    id: string,
    summary: NativeSessionSummary | null,
    subSessions: NativeSessionSummary[]
  ): SessionInspection | null {
    const thread = this.db.getThread(id);
    if (!thread) return null;
    const msgs = this.db.listMessages(thread.id);
    const proj = this.db.getProject(thread.projectId);

    const filesMap = new Map<string, SessionDeliverableFile>();
    const commands: SessionCommandRecord[] = [];
    const toolCounts = new Map<string, number>();

    for (const f of thread.sharedContext.touchedFiles) {
      recordFile(filesMap, f, "modified");
    }

    const turns: SessionInspectTurn[] = msgs.slice(-80).map((m) => {
      for (const tc of m.toolCalls) {
        classifyToolEffects(
          tc.name,
          tc.input,
          tc.output,
          tc.isError,
          filesMap,
          commands,
          toolCounts
        );
      }
      return {
        id: m.id,
        role: m.role,
        content: m.content,
        thinking: m.thinking,
        toolCalls: m.toolCalls,
        model: m.model,
        inputTokens: m.inputTokens,
        outputTokens: m.outputTokens,
        timestamp: m.createdAt,
      };
    });

    const firstUser = msgs.find((m) => m.role === "user")?.content ?? "";
    const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant")?.content ?? "";

    const resolvedSummary: NativeSessionSummary = summary ?? {
      id: thread.id,
      harness: thread.activeHarness,
      source: "orchestrator",
      title: thread.title,
      cwd: proj?.path ?? null,
      model: thread.activeModel || thread.activeHarness,
      messageCount: msgs.length,
      inputTokens: thread.totalInputTokens,
      outputTokens: thread.totalOutputTokens,
      cacheReadTokens: thread.totalCacheReadTokens,
      estimatedCostUsd: thread.totalCostUsd,
      updatedAt: thread.updatedAt,
      preview: lastAssistant.slice(0, 140),
      isSubSession: Boolean(thread.parentThreadId),
      parentId: thread.parentThreadId,
      agentRole: thread.subagentRole,
      subSessionCount: subSessions.length,
      status: thread.status,
    };

    return {
      summary: resolvedSummary,
      goal: thread.sharedContext.goal || firstUser || thread.title,
      finalOutput: lastAssistant || thread.sharedContext.compressedSummary || "(아직 생성된 응답이 없습니다)",
      files: sortFiles(filesMap),
      commands: commands.slice(-30),
      artifacts: [],
      toolBreakdown: buildToolBreakdown(toolCounts),
      turns,
      subSessions,
    };
  }

  private findClaudeFile(id: string): string | null {
    const baseDir = path.join(os.homedir(), ".claude", "projects");
    if (!fs.existsSync(baseDir)) return null;

    const isSub = id.includes("::");
    const [parentId, subName] = isSub ? id.split("::") : [null, id];

    for (const d of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const pdir = path.join(baseDir, d.name);
      const candidate = isSub && parentId
        ? path.join(pdir, parentId, "subagents", `${subName}.jsonl`)
        : path.join(pdir, `${id}.jsonl`);
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }

  private inspectClaude(
    id: string,
    summary: NativeSessionSummary | null,
    subSessions: NativeSessionSummary[]
  ): SessionInspection | null {
    const filePath = this.findClaudeFile(id);
    if (!filePath) return null;

    const lines = fs.readFileSync(filePath, "utf8").split("\n");
    const filesMap = new Map<string, SessionDeliverableFile>();
    const commands: SessionCommandRecord[] = [];
    const toolCounts = new Map<string, number>();

    const toolResultMap = new Map<string, { output: string; isError: boolean }>();
    const rawTurns: SessionInspectTurn[] = [];
    const assistantIndexByMsgId = new Map<string, number>();
    let firstUser = "";

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      const ts = typeof obj.timestamp === "string" ? Date.parse(obj.timestamp) : undefined;
      const msg = obj.message as Record<string, unknown> | undefined;
      if (!msg) continue;

      if (obj.type === "user") {
        let userText = "";
        if (typeof msg.content === "string") {
          userText = msg.content;
        } else if (Array.isArray(msg.content)) {
          const textParts: string[] = [];
          for (const block of msg.content) {
            if (!block || typeof block !== "object") continue;
            const b = block as Record<string, unknown>;
            if (b.type === "text" && typeof b.text === "string") {
              textParts.push(b.text);
            } else if (b.type === "tool_result" && typeof b.tool_use_id === "string") {
              let out = "";
              if (typeof b.content === "string") out = b.content;
              else if (Array.isArray(b.content)) {
                out = b.content
                  .map((c) => (typeof c === "object" && c && "text" in c ? String((c as { text: unknown }).text) : ""))
                  .join("\n");
              }
              toolResultMap.set(b.tool_use_id, {
                output: out.slice(0, 2000),
                isError: Boolean(b.is_error),
              });
            }
          }
          userText = textParts.join("\n").trim();
        }
        if (userText) {
          if (!firstUser) firstUser = userText;
          rawTurns.push({
            id: String(obj.uuid || `u_${i}`),
            role: "user",
            content: userText.slice(0, 4000),
            thinking: null,
            toolCalls: [],
            timestamp: ts,
          });
        }
      } else if (obj.type === "assistant") {
        const mid = String(msg.id || obj.requestId || `a_${i}`);
        const contentBlocks = Array.isArray(msg.content) ? msg.content : [];
        let textPart = "";
        let thinkPart = "";
        const tools: ToolCallItem[] = [];

        for (const block of contentBlocks) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "text" && typeof b.text === "string") {
            textPart += (textPart ? "\n" : "") + b.text;
          } else if (b.type === "thinking" && typeof b.thinking === "string") {
            thinkPart += (thinkPart ? "\n" : "") + b.thinking;
          } else if (b.type === "tool_use") {
            tools.push({
              id: String(b.id || `t_${i}`),
              name: String(b.name || "tool"),
              input: (b.input as Record<string, unknown>) ?? {},
              status: "done",
            });
          }
        }

        const u = msg.usage as Record<string, unknown> | undefined;
        const inp = u
          ? Number(u.input_tokens ?? 0) +
            Number(u.cache_read_input_tokens ?? 0) +
            Number(u.cache_creation_input_tokens ?? 0)
          : undefined;
        const out = u ? Number(u.output_tokens ?? 0) : undefined;
        const model = typeof msg.model === "string" && !msg.model.startsWith("<") ? msg.model : null;

        const existingIdx = assistantIndexByMsgId.get(mid);
        if (existingIdx !== undefined) {
          const cur = rawTurns[existingIdx];
          if (textPart) cur.content = cur.content ? `${cur.content}\n${textPart}` : textPart;
          if (thinkPart) cur.thinking = cur.thinking ? `${cur.thinking}\n${thinkPart}` : thinkPart;
          if (tools.length) cur.toolCalls = [...cur.toolCalls, ...tools];
          if (inp !== undefined) cur.inputTokens = inp;
          if (out !== undefined) cur.outputTokens = out;
        } else if (textPart || thinkPart || tools.length) {
          assistantIndexByMsgId.set(mid, rawTurns.length);
          rawTurns.push({
            id: mid,
            role: "assistant",
            content: textPart.slice(0, 8000),
            thinking: thinkPart ? thinkPart.slice(0, 4000) : null,
            toolCalls: tools,
            model,
            inputTokens: inp,
            outputTokens: out,
            timestamp: ts,
          });
        }
      }
    }

    // Attach tool_results & classify deliverables
    for (const turn of rawTurns) {
      for (const tc of turn.toolCalls) {
        const res = toolResultMap.get(tc.id);
        if (res) {
          tc.output = res.output;
          tc.isError = res.isError;
          tc.status = res.isError ? "error" : "done";
        }
        classifyToolEffects(tc.name, tc.input, tc.output, tc.isError, filesMap, commands, toolCounts);
      }
    }

    const lastAssistant =
      [...rawTurns].reverse().find((t) => t.role === "assistant" && t.content.trim())?.content ?? "";

    const fallbackSummary: NativeSessionSummary = summary ?? {
      id,
      harness: "claude",
      source: "claude-jsonl",
      title: firstUser.slice(0, 60) || `Claude ${id.slice(0, 8)}`,
      cwd: null,
      model: "claude",
      messageCount: rawTurns.length,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      estimatedCostUsd: 0,
      updatedAt: Date.now(),
      preview: firstUser.slice(0, 140),
      isSubSession: id.includes("::"),
      parentId: id.includes("::") ? id.split("::")[0] : null,
      agentRole: id.includes("::") ? "subagent" : null,
      subSessionCount: subSessions.length,
    };

    return {
      summary: fallbackSummary,
      goal: firstUser || fallbackSummary.title,
      finalOutput: lastAssistant || "(최종 텍스트 응답 없음 — 툴 호출 타임라인을 확인하세요)",
      files: sortFiles(filesMap),
      commands: commands.slice(-30),
      artifacts: [],
      toolBreakdown: buildToolBreakdown(toolCounts),
      turns: rawTurns.slice(-80),
      subSessions,
    };
  }

  private inspectHermes(
    id: string,
    summary: NativeSessionSummary | null,
    subSessions: NativeSessionSummary[]
  ): SessionInspection | null {
    const dbPath = path.join(os.homedir(), ".hermes", "state.db");
    if (!fs.existsSync(dbPath)) return null;

    let ro: DatabaseSync | null = null;
    try {
      ro = new DatabaseSync(dbPath, { readOnly: true });
      const rows = ro
        .prepare(
          `SELECT id, role, content, tool_calls, tool_name, reasoning, reasoning_content, timestamp, token_count
           FROM messages
           WHERE session_id = ?
           ORDER BY id ASC
           LIMIT 120`
        )
        .all(id) as Record<string, unknown>[];

      const filesMap = new Map<string, SessionDeliverableFile>();
      const commands: SessionCommandRecord[] = [];
      const toolCounts = new Map<string, number>();
      const turns: SessionInspectTurn[] = [];
      let firstUser = "";

      for (const r of rows) {
        const role = String(r.role ?? "");
        const content = String(r.content ?? "");
        const ts = r.timestamp ? Math.round(Number(r.timestamp) * 1000) : undefined;

        if (role === "user") {
          if (!firstUser && content.trim()) firstUser = content.trim();
          turns.push({
            id: String(r.id),
            role: "user",
            content: content.slice(0, 4000),
            thinking: null,
            toolCalls: [],
            timestamp: ts,
          });
        } else if (role === "assistant") {
          const tcs: ToolCallItem[] = [];
          if (typeof r.tool_calls === "string" && r.tool_calls.trim()) {
            try {
              const parsed = JSON.parse(r.tool_calls) as Array<Record<string, unknown>>;
              if (Array.isArray(parsed)) {
                for (let idx = 0; idx < parsed.length; idx++) {
                  const tc = parsed[idx];
                  const fn = (tc.function as Record<string, unknown> | undefined) ?? tc;
                  const name = String(fn.name ?? "tool");
                  let inputObj: Record<string, unknown> | string | undefined;
                  if (typeof fn.arguments === "string") {
                    try {
                      inputObj = JSON.parse(fn.arguments) as Record<string, unknown>;
                    } catch {
                      inputObj = fn.arguments;
                    }
                  } else if (typeof fn.arguments === "object" && fn.arguments) {
                    inputObj = fn.arguments as Record<string, unknown>;
                  }
                  tcs.push({ id: String(tc.id ?? `${r.id}_${idx}`), name, input: inputObj, status: "done" });
                  classifyToolEffects(name, inputObj, undefined, false, filesMap, commands, toolCounts);
                }
              }
            } catch {
              // ignore malformed tool_calls
            }
          }
          const thinking =
            typeof r.reasoning_content === "string" && r.reasoning_content
              ? r.reasoning_content
              : typeof r.reasoning === "string" && r.reasoning
                ? r.reasoning
                : null;
          turns.push({
            id: String(r.id),
            role: "assistant",
            content: content.slice(0, 8000),
            thinking: thinking ? thinking.slice(0, 4000) : null,
            toolCalls: tcs,
            timestamp: ts,
          });
        } else if (role === "tool" && turns.length > 0) {
          const lastTurn = turns[turns.length - 1];
          const tname = String(r.tool_name ?? "tool");
          const targetTc = lastTurn.toolCalls.find((t) => !t.output && t.name === tname) ?? lastTurn.toolCalls[0];
          if (targetTc) {
            targetTc.output = content.slice(0, 2000);
          }
        }
      }

      const lastAssistant =
        [...turns].reverse().find((t) => t.role === "assistant" && t.content.trim())?.content ?? "";

      const resolvedSummary: NativeSessionSummary = summary ?? {
        id,
        harness: "hermes",
        source: "hermes-db",
        title: firstUser.slice(0, 60) || `Hermes ${id.slice(0, 8)}`,
        cwd: null,
        model: "qwen4-35b",
        messageCount: turns.length,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        estimatedCostUsd: 0,
        updatedAt: Date.now(),
        preview: firstUser.slice(0, 140),
        isSubSession: false,
        parentId: null,
        agentRole: null,
        subSessionCount: subSessions.length,
      };

      return {
        summary: resolvedSummary,
        goal: firstUser || resolvedSummary.title,
        finalOutput: lastAssistant || "(최종 응답 없음)",
        files: sortFiles(filesMap),
        commands: commands.slice(-30),
        artifacts: [],
        toolBreakdown: buildToolBreakdown(toolCounts),
        turns: turns.slice(-80),
        subSessions,
      };
    } catch {
      return null;
    } finally {
      try {
        ro?.close();
      } catch {
        // ignore
      }
    }
  }

  private inspectAgy(
    id: string,
    summary: NativeSessionSummary | null,
    subSessions: NativeSessionSummary[]
  ): SessionInspection | null {
    const brainDir = path.join(os.homedir(), ".gemini", "antigravity", "brain", id);
    const transcriptPath = path.join(brainDir, ".system_generated", "logs", "transcript.jsonl");

    const filesMap = new Map<string, SessionDeliverableFile>();
    const commands: SessionCommandRecord[] = [];
    const toolCounts = new Map<string, number>();
    const artifacts: SessionArtifactItem[] = [];
    const turns: SessionInspectTurn[] = [];
    let firstUser = "";

    // Discover markdown artifacts in AGY brain folder
    if (fs.existsSync(brainDir)) {
      try {
        for (const f of fs.readdirSync(brainDir, { withFileTypes: true })) {
          if (f.isFile() && f.name.endsWith(".md")) {
            const full = path.join(brainDir, f.name);
            const st = fs.statSync(full);
            const body = fs.readFileSync(full, "utf8");
            artifacts.push({
              name: f.name,
              path: full,
              sizeBytes: st.size,
              preview: body.slice(0, 4000),
            });
            recordFile(filesMap, full, "artifact");
          }
        }
      } catch {
        // ignore
      }
    }

    if (fs.existsSync(transcriptPath)) {
      try {
        const lines = fs.readFileSync(transcriptPath, "utf8").split("\n");
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (!line.trim()) continue;
          let obj: Record<string, unknown>;
          try {
            obj = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }
          const type = String(obj.type ?? "");
          const ts = typeof obj.created_at === "string" ? Date.parse(obj.created_at) : undefined;
          const content = typeof obj.content === "string" ? obj.content : "";

          if (type === "user_input") {
            if (!firstUser && content.trim()) firstUser = content.trim();
            turns.push({
              id: `agy_u_${obj.step_index ?? i}`,
              role: "user",
              content: content.slice(0, 4000),
              thinking: null,
              toolCalls: [],
              timestamp: ts,
            });
          } else if (type === "planner_response" || type === "agent_response") {
            const tcs: ToolCallItem[] = [];
            if (Array.isArray(obj.tool_calls)) {
              for (let idx = 0; idx < obj.tool_calls.length; idx++) {
                const tc = obj.tool_calls[idx] as Record<string, unknown>;
                const name = String(tc.name ?? "tool");
                const args = (tc.arguments ?? tc.args) as Record<string, unknown> | string | undefined;
                const out = typeof tc.output === "string" ? tc.output.slice(0, 1800) : undefined;
                tcs.push({ id: `agy_tc_${i}_${idx}`, name, input: args, output: out, status: "done" });
                classifyToolEffects(name, args, out, false, filesMap, commands, toolCounts);
              }
            }
            const thinking = typeof obj.thinking === "string" && obj.thinking ? obj.thinking.slice(0, 3000) : null;
            if (content || tcs.length || thinking) {
              turns.push({
                id: `agy_a_${obj.step_index ?? i}`,
                role: "assistant",
                content: content.slice(0, 8000),
                thinking,
                toolCalls: tcs,
                model: typeof obj.model === "string" ? obj.model : "antigravity",
                inputTokens: typeof obj.input_tokens === "number" ? obj.input_tokens : undefined,
                outputTokens: typeof obj.output_tokens === "number" ? obj.output_tokens : undefined,
                timestamp: ts,
              });
            }
          }
        }
      } catch {
        // ignore
      }
    }

    const lastAssistant =
      [...turns].reverse().find((t) => t.role === "assistant" && t.content.trim())?.content ??
      artifacts[0]?.preview ??
      summary?.preview ??
      "(기록된 최종 응답 없음)";

    const resolvedSummary: NativeSessionSummary = summary ?? {
      id,
      harness: "agy",
      source: "agy-db",
      title: firstUser.slice(0, 60) || `AGY ${id.slice(0, 8)}`,
      cwd: null,
      model: "antigravity",
      messageCount: turns.length,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      estimatedCostUsd: 0,
      updatedAt: Date.now(),
      preview: firstUser.slice(0, 140),
      isSubSession: false,
      parentId: null,
      agentRole: null,
      subSessionCount: subSessions.length,
    };

    return {
      summary: resolvedSummary,
      goal: firstUser || resolvedSummary.title,
      finalOutput: lastAssistant,
      files: sortFiles(filesMap),
      commands: commands.slice(-30),
      artifacts,
      toolBreakdown: buildToolBreakdown(toolCounts),
      turns: turns.slice(-80),
      subSessions,
    };
  }

  private inspectCodex(
    id: string,
    summary: NativeSessionSummary | null,
    subSessions: NativeSessionSummary[]
  ): SessionInspection | null {
    const baseDir = path.join(os.homedir(), ".codex", "sessions");
    if (!fs.existsSync(baseDir)) return null;

    let matchPath: string | null = null;
    const walk = (dir: string, depth: number) => {
      if (matchPath || depth > 4) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, depth + 1);
        else if (e.isFile() && e.name.endsWith(".jsonl")) {
          if (e.name.includes(id)) {
            matchPath = full;
            return;
          }
        }
      }
    };
    walk(baseDir, 0);
    if (!matchPath) return null;

    const lines = fs.readFileSync(matchPath, "utf8").split("\n");
    const filesMap = new Map<string, SessionDeliverableFile>();
    const commands: SessionCommandRecord[] = [];
    const toolCounts = new Map<string, number>();
    const turns: SessionInspectTurn[] = [];
    let firstUser = "";

    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(lines[i]) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (obj.type === "item.completed" && obj.item && typeof obj.item === "object") {
        const it = obj.item as Record<string, unknown>;
        const itType = String(it.type ?? "");
        if (itType === "agent_message" && typeof it.text === "string") {
          turns.push({
            id: String(it.id ?? `cx_${i}`),
            role: "assistant",
            content: it.text.slice(0, 8000),
            thinking: null,
            toolCalls: [],
          });
        } else if (itType === "user_message" && typeof it.text === "string") {
          if (!firstUser) firstUser = it.text;
          turns.push({
            id: String(it.id ?? `cxu_${i}`),
            role: "user",
            content: it.text.slice(0, 4000),
            thinking: null,
            toolCalls: [],
          });
        } else if (itType === "command_execution") {
          classifyToolEffects(
            "shell",
            { command: it.command },
            String(it.aggregated_output ?? ""),
            Number(it.exit_code ?? 0) !== 0,
            filesMap,
            commands,
            toolCounts
          );
        } else if (itType === "file_change" && Array.isArray(it.changes)) {
          for (const ch of it.changes as Array<{ path?: string; kind?: string }>) {
            recordFile(filesMap, ch.path, ch.kind === "add" ? "created" : "modified");
          }
          toolCounts.set("file_change", (toolCounts.get("file_change") ?? 0) + 1);
        }
      }
    }

    const lastAssistant =
      [...turns].reverse().find((t) => t.role === "assistant" && t.content.trim())?.content ?? "";

    const resolvedSummary: NativeSessionSummary = summary ?? {
      id,
      harness: "codex",
      source: "codex-jsonl",
      title: firstUser.slice(0, 60) || `Codex ${id.slice(0, 8)}`,
      cwd: null,
      model: "gpt-5-codex",
      messageCount: turns.length,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      estimatedCostUsd: 0,
      updatedAt: Date.now(),
      preview: firstUser.slice(0, 140),
      isSubSession: false,
      parentId: null,
      agentRole: null,
      subSessionCount: subSessions.length,
    };

    return {
      summary: resolvedSummary,
      goal: firstUser || resolvedSummary.title,
      finalOutput: lastAssistant || "(최종 응답 없음)",
      files: sortFiles(filesMap),
      commands: commands.slice(-30),
      artifacts: [],
      toolBreakdown: buildToolBreakdown(toolCounts),
      turns: turns.slice(-80),
      subSessions,
    };
  }
}
