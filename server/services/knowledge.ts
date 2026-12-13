import fs from "node:fs";
import path from "node:path";
import type { OrchestratorDB } from "../db.js";
import type { AdapterRegistry } from "../adapters/index.js";
import type {
  HarnessId,
  KnowledgeEntry,
  KnowledgeOutcome,
  Project,
  TaskPurpose,
  ToolCallItem,
} from "../types.js";

export interface ParsedKnowledgeBlock {
  title?: string;
  outcome?: KnowledgeOutcome;
  attempted?: string;
  problem?: string;
  resolution?: string;
  whyAndTransfer?: string;
  tags?: string[];
  filesTouched?: string[];
}

function normalizeOutcome(raw: string | undefined, fallback: KnowledgeOutcome): KnowledgeOutcome {
  const s = (raw ?? "").trim().toLowerCase();
  if (s === "resolved" || s === "solved" || s === "done" || s === "해결" || s === "해결됨") {
    return "resolved";
  }
  if (s === "failed" || s === "error" || s === "blocked" || s === "실패" || s === "미해결") {
    return "failed";
  }
  if (s === "partial" || s === "부분" || s === "부분해결" || s === "부분 해결") {
    return "partial";
  }
  if (s === "insight" || s === "info" || s === "탐색" || s === "인사이트") {
    return "insight";
  }
  return fallback;
}

function cleanSingleLine(s: string, maxLen = 140): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > maxLen ? `${one.slice(0, maxLen - 1)}…` : one;
}

function formatExactIsoLocal(tsMs: number): string {
  const d = new Date(tsMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * Parses an optional fenced ```braid-knowledge ... ``` block emitted by an agent.
 * Supports both English keys (`attempted`, `problem`, `resolution`, `why_and_transfer`)
 * and Korean aliases (`시도`, `문제`, `해결`, `원리`, `일반화`).
 */
export function parseStructuredKnowledgeBlock(rawText: string): {
  parsed: ParsedKnowledgeBlock | null;
  cleanedText: string;
} {
  const blockRx = /```braid-knowledge\s*\n([\s\S]*?)```/i;
  const match = rawText.match(blockRx);
  if (!match) {
    return { parsed: null, cleanedText: rawText };
  }

  const body = match[1];
  const fields: Record<string, string> = {};
  let activeKey: string | null = null;

  for (const rawLine of body.split(/\r?\n/)) {
    const kv = rawLine.match(
      /^\s*(title|제목|outcome|결과|attempted|시도|1\.?\s*시도|problem|문제|2\.?\s*문제|resolution|해결|3\.?\s*해결|why_and_transfer|why|원리|일반화|4\.?\s*원리|tags|태그|files|파일)\s*:\s*(.*)$/i
    );
    if (kv) {
      const k = kv[1].toLowerCase().replace(/^[\d.\s]+/, "");
      const canonical =
        k === "제목"
          ? "title"
          : k === "결과"
            ? "outcome"
            : k === "시도"
              ? "attempted"
              : k === "문제"
                ? "problem"
                : k === "해결"
                  ? "resolution"
                  : k === "why" || k === "원리" || k === "일반화"
                    ? "why_and_transfer"
                    : k === "태그"
                      ? "tags"
                      : k === "파일"
                        ? "files"
                        : k;
      activeKey = canonical;
      fields[canonical] = kv[2].trim();
    } else if (activeKey && rawLine.trim()) {
      fields[activeKey] = fields[activeKey]
        ? `${fields[activeKey]}\n${rawLine.trim()}`
        : rawLine.trim();
    }
  }

  const hasContent = Boolean(
    fields.attempted || fields.problem || fields.resolution || fields.why_and_transfer
  );
  if (!hasContent) {
    return { parsed: null, cleanedText: rawText };
  }

  const splitList = (raw?: string): string[] =>
    (raw ?? "")
      .replace(/^\[|\]$/g, "")
      .split(/[,，]/)
      .map((s) => s.trim().replace(/^["'`]|["'`]$/g, ""))
      .filter(Boolean);

  const cleanedText = rawText.replace(blockRx, "").trim();

  return {
    parsed: {
      title: fields.title,
      outcome: fields.outcome ? normalizeOutcome(fields.outcome, "resolved") : undefined,
      attempted: fields.attempted,
      problem: fields.problem,
      resolution: fields.resolution,
      whyAndTransfer: fields.why_and_transfer,
      tags: splitList(fields.tags),
      filesTouched: splitList(fields.files),
    },
    cleanedText: cleanedText || rawText,
  };
}

function extractFilesFromToolCallsAndText(
  toolCalls: ToolCallItem[],
  text: string
): string[] {
  const files = new Set<string>();
  const pathRx = /\b(?:server|web|src|docs|scripts|tests|app|lib|packages)\/[a-zA-Z0-9._/-]+\.[a-zA-Z0-9]{1,8}\b/g;

  for (const tc of toolCalls) {
    const inp = tc.input;
    if (inp && typeof inp === "object") {
      const rec = inp as Record<string, unknown>;
      for (const key of ["file_path", "path", "Path", "TargetFile", "filename", "file"]) {
        const val = rec[key];
        if (typeof val === "string" && val.trim()) {
          files.add(val.trim().replace(/^.*\/(server|web|src|docs|scripts|tests)\//, "$1/"));
        }
      }
    }
    const serialized = typeof inp === "string" ? inp : JSON.stringify(inp ?? "");
    let m: RegExpExecArray | null;
    while ((m = pathRx.exec(serialized)) !== null) {
      files.add(m[0]);
    }
  }

  let m: RegExpExecArray | null;
  while ((m = pathRx.exec(text)) !== null) {
    files.add(m[0]);
    if (files.size >= 12) break;
  }

  return Array.from(files).slice(0, 12);
}

function extractKeywords(text: string): string[] {
  const stop = new Set([
    "the",
    "and",
    "for",
    "with",
    "from",
    "that",
    "this",
    "have",
    "into",
    "으로",
    "에서",
    "하고",
    "하는",
    "있는",
    "해줘",
    "해주세요",
    "모든",
    "기록",
  ]);
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9가-힣._/-]+/)
    .filter((w) => w.length >= 2 && !stop.has(w));
  return Array.from(new Set(tokens)).slice(0, 24);
}

function deriveDeterministicKnowledge(params: {
  prompt: string;
  responseText: string;
  toolCalls: ToolCallItem[];
  status: "done" | "error" | "cancelled";
  error?: string | null;
  purpose: TaskPurpose;
  harness: HarnessId;
  model: string;
}): {
  title: string;
  outcome: KnowledgeOutcome;
  attempted: string;
  problem: string;
  resolution: string;
  whyAndTransfer: string;
  tags: string[];
  filesTouched: string[];
} {
  const filesTouched = extractFilesFromToolCallsAndText(params.toolCalls, params.responseText);
  const failedTools = params.toolCalls.filter((t) => t.isError || t.status === "error");
  const toolNames = Array.from(new Set(params.toolCalls.map((t) => t.name))).slice(0, 6);

  const responseLines = params.responseText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("```"));

  // Extract error/problem clues from output or failed tool calls
  const errorLineMatches = responseLines.filter((l) =>
    /(error|exception|failed|실패|오류|버그|원인|문제|conflict|timeout|constraint|cannot|unable)/i.test(
      l
    )
  );
  const solutionLineMatches = responseLines.filter((l) =>
    /(해결|수정|적용|완료|교체|추가|고쳤|fixed|resolved|updated|implemented|added|replaced|passed|통과)/i.test(
      l
    )
  );
  const reasonLineMatches = responseLines.filter((l) =>
    /(때문|이유|원리|방지|불변|경우|주의|다른|재사용|because|reason|prevent|ensures|when|otherwise|caveat)/i.test(
      l
    )
  );

  let outcome: KnowledgeOutcome = "resolved";
  if (params.status === "error" || params.status === "cancelled" || params.error) {
    outcome = "failed";
  } else if (failedTools.length > 0) {
    outcome = "partial";
  } else if (
    params.purpose === "explore" ||
    params.purpose === "summarize" ||
    params.purpose === "plan" ||
    params.purpose === "monitor"
  ) {
    outcome = "insight";
  }

  const title = cleanSingleLine(
    params.prompt.replace(/^\[파이프라인[^\]]*\]\s*/i, "").replace(/^\[MCP Delegate\]\s*/i, ""),
    88
  );

  // 1. Attempted
  const attemptedParts = [`요청 목표: ${cleanSingleLine(params.prompt, 220)}`];
  if (toolNames.length > 0) {
    attemptedParts.push(`사용 도구: ${toolNames.join(", ")} (총 ${params.toolCalls.length}회)`);
  }
  if (filesTouched.length > 0) {
    attemptedParts.push(`대상 파일: ${filesTouched.slice(0, 5).join(", ")}`);
  }
  const attempted = attemptedParts.join("\n");

  // 2. Problem
  let problem = "특이 오류 없이 정상 수행됨.";
  if (params.error) {
    problem = `실행 오류 발생: ${cleanSingleLine(params.error, 260)}`;
  } else if (failedTools.length > 0) {
    const firstFail = failedTools[0];
    problem = `도구 실행(${firstFail.name}) 중 오류 ${failedTools.length}건 감지: ${cleanSingleLine(
      firstFail.output || "상세 출력 없음",
      240
    )}`;
  } else if (errorLineMatches.length > 0) {
    problem = errorLineMatches.slice(0, 2).map((l) => cleanSingleLine(l, 160)).join(" / ");
  }

  // 3. Resolution
  let resolution: string;
  if (outcome === "failed") {
    resolution =
      "이번 실행에서는 미해결 상태로 종료됨. 동일 접근을 반복하지 말고 위 오류 원인을 먼저 해결하거나 다른 하네스/모델로 에스컬레이션 필요.";
  } else if (solutionLineMatches.length > 0) {
    resolution = solutionLineMatches
      .slice(0, 3)
      .map((l) => cleanSingleLine(l, 170))
      .join("\n");
  } else if (responseLines.length > 0) {
    resolution = responseLines
      .slice(0, 3)
      .map((l) => cleanSingleLine(l, 170))
      .join("\n");
  } else {
    resolution = "정상 완료됨 (응답 텍스트 없음).";
  }

  // 4. Why it worked & transferability to other cases
  let whyAndTransfer: string;
  if (reasonLineMatches.length > 0) {
    whyAndTransfer = reasonLineMatches
      .slice(0, 3)
      .map((l) => cleanSingleLine(l, 180))
      .join("\n");
  } else if (outcome === "failed") {
    whyAndTransfer = `실패 패턴 보존: ${params.harness.toUpperCase()}(${params.model}) 환경에서 위 조건이 재현되면 동일 오류가 발생합니다. 환경/권한/입력 경계를 먼저 점검한 뒤 재시도하세요.`;
  } else if (filesTouched.length > 0) {
    whyAndTransfer = `${filesTouched.slice(0, 3).join(", ")}의 구현 경계와 인터페이스 계약을 맞춰 동작했습니다. 유사 모듈이나 다른 프로젝트에서 같은 패턴을 적용할 때도 스키마·경계 조건이 동일한지 먼저 확인하면 안전하게 재사용할 수 있습니다.`;
  } else {
    whyAndTransfer = `${params.purpose} 목적에 맞춰 ${params.harness.toUpperCase()}(${params.model})로 처리해 결과를 도출했습니다. 입력 구조나 제약 조건이 달라지는 경우 검증 테스트(또는 다른 하네스 교차 검토)를 병행하세요.`;
  }

  const tags = Array.from(
    new Set([
      params.purpose,
      params.harness,
      ...(outcome === "failed" ? ["troubleshooting"] : []),
      ...filesTouched.slice(0, 3).map((f) => path.basename(f, path.extname(f))),
    ])
  ).slice(0, 8);

  return {
    title,
    outcome,
    attempted,
    problem,
    resolution,
    whyAndTransfer,
    tags,
    filesTouched,
  };
}

export class KnowledgeJournalService {
  constructor(
    private readonly db: OrchestratorDB,
    private readonly adapters?: AdapterRegistry
  ) {}

  ledgerPaths(projectPath: string) {
    const dir = path.join(path.resolve(projectPath), ".braid");
    return {
      dir,
      markdownPath: path.join(dir, "KNOWLEDGE_BASE.md"),
      jsonlPath: path.join(dir, "knowledge.jsonl"),
    };
  }

  /**
   * Builds a compact, token-budgeted knowledge injection block for every agent turn:
   *  (1) Top relevant accumulated knowledge from this project + global shared entries
   *  (2) Mandatory 4-question reflection footer protocol so every agent records what it tried,
   *      what broke, how it fixed it, and why it works / what happens in other cases.
   */
  buildInjectionPrompt(
    projectId: string,
    userPrompt: string
  ): { prompt: string; injectedIds: string[]; entryCount: number } {
    const all = this.db.listKnowledgeEntries({
      projectId,
      scope: "project_plus_global",
      limit: 120,
    });

    const queryKw = new Set(extractKeywords(userPrompt));
    const scored = all.map((entry) => {
      const hay = `${entry.title} ${entry.attempted} ${entry.problem} ${entry.resolution} ${entry.whyAndTransfer} ${entry.tags.join(" ")} ${entry.filesTouched.join(" ")}`.toLowerCase();
      let score = entry.pinned ? 12 : 0;
      if (entry.projectId === projectId) score += 3;
      if (entry.outcome === "failed") score += 2; // prevent repeating past mistakes
      for (const kw of queryKw) {
        if (hay.includes(kw)) score += 3;
      }
      // Mild recency boost (up to +3 for entries within last 7 days)
      const ageDays = Math.max(0, (Date.now() - entry.createdAt) / 86_400_000);
      score += Math.max(0, 3 - ageDays * 0.4);
      return { entry, score };
    });

    scored.sort((a, b) => b.score - a.score || b.entry.createdAt - a.entry.createdAt);
    const selected = scored.slice(0, 5).map((s) => s.entry);

    const sections: string[] = [];

    if (selected.length > 0) {
      const entryLines = selected.map((e, i) => {
        const ts = formatExactIsoLocal(e.createdAt).slice(0, 16);
        return [
          `${i + 1}. [${e.outcome.toUpperCase()} | ${e.harness}/${e.model} | ${ts}${e.pinned ? " | PINNED" : ""}] ${cleanSingleLine(e.title, 80)}`,
          `   - 시도: ${cleanSingleLine(e.attempted, 130)}`,
          `   - 문제: ${cleanSingleLine(e.problem, 130)}`,
          `   - 해결: ${cleanSingleLine(e.resolution, 140)}`,
          `   - 원리/다른 경우: ${cleanSingleLine(e.whyAndTransfer, 150)}`,
        ].join("\n");
      });

      sections.push(
        `[Braid 누적 프로젝트 지식 베이스 (${selected.length}/${all.length}건 자동 참조 — 중복 시행착오 방지)]\n` +
          entryLines.join("\n")
      );
    }

    sections.push(
      [
        "[Braid 자동 지식 축적 프로토콜 — 모든 하네스 공통]",
        "작업을 마친 뒤 응답 맨 끝에 아래 형식의 컴팩트 지식 블록을 반드시 추가해 다음 에이전트(Claude·AGY·Hermes·Codex)가 재사용할 수 있게 하세요:",
        "```braid-knowledge",
        "title: 한 줄 핵심 제목",
        "outcome: resolved | failed | partial | insight",
        "attempted: 1. 무엇을 시도했는지 (접근법, 변경 대상)",
        "problem: 2. 문제가 있었다면 무엇이 문제였는지 (없으면 '없음')",
        "resolution: 3. 해결했다면 어떻게 해결했는지",
        "why_and_transfer: 4. 그 해결책이 왜 작동했고, 다른 조건/케이스에서는 어떻게 동작하거나 주의해야 하는지",
        "tags: 관련태그1, 관련태그2",
        "```",
      ].join("\n")
    );

    return {
      prompt: sections.join("\n\n"),
      injectedIds: selected.map((e) => e.id),
      entryCount: selected.length,
    };
  }

  /**
   * Automatically records a 4-part structured knowledge entry whenever an agent finishes executing.
   * Returns the saved entry AND cleaned assistant response text (with raw machine block stripped).
   */
  captureFromExecution(params: {
    projectId: string;
    threadId?: string | null;
    runId?: string | null;
    taskId?: string | null;
    messageId?: string | null;
    harness: HarnessId;
    agentRole?: string;
    model: string;
    purpose: TaskPurpose;
    prompt: string;
    responseText: string;
    toolCalls: ToolCallItem[];
    status: "done" | "error" | "cancelled";
    error?: string | null;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    durationMs: number;
    skipMinimalPing?: boolean;
  }): { entry: KnowledgeEntry | null; cleanedResponseText: string } {
    if (params.skipMinimalPing) {
      return { entry: null, cleanedResponseText: params.responseText };
    }
    if (params.runId && this.db.hasKnowledgeForRun(params.runId)) {
      return { entry: null, cleanedResponseText: params.responseText };
    }

    const project = this.db.getProject(params.projectId);
    if (!project) {
      return { entry: null, cleanedResponseText: params.responseText };
    }

    const { parsed, cleanedText } = parseStructuredKnowledgeBlock(params.responseText);
    const fallback = deriveDeterministicKnowledge({
      prompt: params.prompt,
      responseText: cleanedText,
      toolCalls: params.toolCalls,
      status: params.status,
      error: params.error,
      purpose: params.purpose,
      harness: params.harness,
      model: params.model,
    });

    const extractionMode = parsed ? "agent-structured" : "deterministic";
    const mergedFiles = Array.from(
      new Set([...(parsed?.filesTouched ?? []), ...fallback.filesTouched])
    ).slice(0, 12);
    const mergedTags = Array.from(
      new Set([...(parsed?.tags ?? []), ...fallback.tags])
    ).slice(0, 10);

    const entry = this.db.createKnowledgeEntry({
      projectId: project.id,
      projectName: project.name,
      threadId: params.threadId ?? null,
      runId: params.runId ?? null,
      taskId: params.taskId ?? null,
      messageId: params.messageId ?? null,
      harness: params.harness,
      agentRole: params.agentRole || "메인 스레드",
      model: params.model,
      purpose: params.purpose,
      outcome: parsed?.outcome ?? fallback.outcome,
      title: parsed?.title?.trim() || fallback.title,
      attempted: parsed?.attempted?.trim() || fallback.attempted,
      problem: parsed?.problem?.trim() || fallback.problem,
      resolution: parsed?.resolution?.trim() || fallback.resolution,
      whyAndTransfer: parsed?.whyAndTransfer?.trim() || fallback.whyAndTransfer,
      tags: mergedTags,
      filesTouched: mergedFiles,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      costUsd: params.costUsd,
      durationMs: params.durationMs,
      autoCaptured: true,
      extractionMode,
    });

    this.syncProjectKnowledgeLedger(project);
    return { entry, cleanedResponseText: cleanedText };
  }

  /**
   * Optional zero-cost ($0) local Hermes distillation to deepen an entry's 4-part analysis
   * (especially root cause & transferability to other cases).
   */
  async distillWithHermes(entryId: string): Promise<{ entry: KnowledgeEntry; usedHermes: boolean }> {
    const existing = this.db.getKnowledgeEntry(entryId);
    if (!existing) throw new Error("Knowledge entry not found");
    const project = this.db.getProject(existing.projectId);

    if (!this.adapters) {
      return { entry: existing, usedHermes: false };
    }

    const hermes = this.adapters.get("hermes");
    const status = await hermes.detectStatus();
    if (!status.installed) {
      return { entry: existing, usedHermes: false };
    }

    const distillPrompt = [
      "다음 에이전트 실행 기록을 4가지 핵심 항목으로 더 명확하고 재사용 가능하게 다듬어 주세요.",
      "특히 4번(그 해결책이 왜 작동했고, 다른 경우에는 어떻게 될지)을 원리·경계 조건·부작용 관점으로 구체화하세요.",
      "",
      `제목: ${existing.title}`,
      `에이전트/모델: ${existing.harness} / ${existing.model}`,
      `1. 시도: ${existing.attempted}`,
      `2. 문제: ${existing.problem}`,
      `3. 해결: ${existing.resolution}`,
      `4. 원리 및 다른 경우: ${existing.whyAndTransfer}`,
      `파일: ${existing.filesTouched.join(", ") || "없음"}`,
      "",
      "반드시 아래 형식으로만 답하세요:",
      "```braid-knowledge",
      "title: ...",
      "outcome: resolved | failed | partial | insight",
      "attempted: ...",
      "problem: ...",
      "resolution: ...",
      "why_and_transfer: ...",
      "tags: ...",
      "```",
    ].join("\n");

    const res = await hermes.run({
      prompt: distillPrompt,
      cwd: project?.path ?? process.cwd(),
      model: status.activeModel ?? "qwen4-35b",
      effort: "low",
      permissionMode: "plan",
      onEvent: () => {},
    });

    const { parsed } = parseStructuredKnowledgeBlock(res.text);
    if (!parsed) {
      return { entry: existing, usedHermes: false };
    }

    const updated =
      this.db.updateKnowledgeEntry(existing.id, {
        title: parsed.title || existing.title,
        outcome: parsed.outcome || existing.outcome,
        attempted: parsed.attempted || existing.attempted,
        problem: parsed.problem || existing.problem,
        resolution: parsed.resolution || existing.resolution,
        whyAndTransfer: parsed.whyAndTransfer || existing.whyAndTransfer,
        tags: parsed.tags && parsed.tags.length > 0 ? parsed.tags : existing.tags,
        extractionMode: "hermes-distilled",
      }) ?? existing;

    if (project) this.syncProjectKnowledgeLedger(project);
    return { entry: updated, usedHermes: true };
  }

  /**
   * Backfills structured 4-part knowledge entries from existing historical runs in SQLite
   * that occurred before auto-capture was enabled, preserving original harness, model, and timestamp.
   */
  backfillFromRuns(projectId: string, limit = 40): { createdCount: number; entries: KnowledgeEntry[] } {
    const project = this.db.getProject(projectId);
    if (!project) throw new Error("Project not found");

    const runs = this.db
      .listRuns(200)
      .filter((r) => r.projectId === project.id && r.status !== "running")
      .slice(0, limit);

    const created: KnowledgeEntry[] = [];
    for (const run of runs) {
      if (this.db.hasKnowledgeForRun(run.id)) continue;
      // Skip tiny 5h renewal ping runs
      if (/5시간|리뉴얼|ping|체크인|ok만/i.test(run.prompt) && run.prompt.length < 70) continue;

      let responseText = "";
      let toolCalls: ToolCallItem[] = [];
      let agentRole = "과거 실행 백필";

      if (run.threadId) {
        const thread = this.db.getThread(run.threadId);
        if (thread?.parentThreadId) {
          agentRole = `서브 세션: ${thread.subagentRole || "워커"}`;
        } else {
          agentRole = "메인 스레드";
        }
        const msgs = this.db.listMessages(run.threadId);
        const matchMsg = msgs
          .filter((m) => m.role === "assistant" && m.harness === run.harness)
          .sort(
            (a, b) =>
              Math.abs(a.createdAt - (run.finishedAt ?? run.startedAt)) -
              Math.abs(b.createdAt - (run.finishedAt ?? run.startedAt))
          )[0];
        if (matchMsg) {
          responseText = matchMsg.content;
          toolCalls = matchMsg.toolCalls;
        }
      }

      const fallback = deriveDeterministicKnowledge({
        prompt: run.prompt,
        responseText,
        toolCalls,
        status: run.status === "error" ? "error" : run.status === "cancelled" ? "cancelled" : "done",
        error: run.error,
        purpose: run.purpose,
        harness: run.harness,
        model: run.model,
      });

      const entry = this.db.createKnowledgeEntry({
        projectId: project.id,
        projectName: project.name,
        threadId: run.threadId,
        runId: run.id,
        taskId: run.taskId,
        harness: run.harness,
        agentRole,
        model: run.model,
        purpose: run.purpose,
        outcome: fallback.outcome,
        title: fallback.title,
        attempted: fallback.attempted,
        problem: fallback.problem,
        resolution: fallback.resolution,
        whyAndTransfer: fallback.whyAndTransfer,
        tags: fallback.tags,
        filesTouched: fallback.filesTouched,
        inputTokens: run.inputTokens,
        outputTokens: run.outputTokens,
        costUsd: run.costUsd,
        durationMs: run.durationMs,
        autoCaptured: true,
        extractionMode: "deterministic",
        createdAt: run.finishedAt ?? run.startedAt,
      });
      created.push(entry);
    }

    if (created.length > 0) {
      this.syncProjectKnowledgeLedger(project);
    }
    return { createdCount: created.length, entries: created };
  }

  /**
   * Renders the full compounding project knowledge base onto disk at
   * `<project>/.braid/KNOWLEDGE_BASE.md` and `knowledge.jsonl`
   * so Claude, Hermes, AGY, Codex, and developers can all read and share it.
   */
  syncProjectKnowledgeLedger(project: Pick<Project, "id" | "name" | "path">): {
    markdownPath: string;
    jsonlPath: string;
    entryCount: number;
  } {
    const { dir, markdownPath, jsonlPath } = this.ledgerPaths(project.path);
    fs.mkdirSync(dir, { recursive: true });

    const entries = this.db.listKnowledgeEntries({
      projectId: project.id,
      scope: "project_plus_global",
      sort: "pinned",
      limit: 500,
    });
    const stats = this.db.getKnowledgeStats(project.id, "project_plus_global");

    const lines: string[] = [
      `# ${project.name} — Braid 누적 지식 베이스 (Knowledge Journal)`,
      "",
      `> 마지막 갱신: \`${formatExactIsoLocal(Date.now())}\` · 누적 기록 **${stats.total.toLocaleString("en-US")}건** (고정 ${stats.pinnedCount.toLocaleString("en-US")}건 · 전역 공유 ${stats.globalSharedCount.toLocaleString("en-US")}건)`,
      "> 모든 에이전트(Hermes · AGY · Claude · Codex)가 실행 결과를 4단계(시도 / 문제 / 해결 / 원리 및 다른 경우)로 축적·공유합니다.",
      "",
      "## 에이전트별 기여 현황",
      "",
      "| 하네스 | 기록 수 | 대표 모델 |",
      "| --- | ---: | --- |",
      ...(["claude", "agy", "hermes", "codex"] as const).map((h) => {
        const models = stats.byModel
          .filter((m) => m.harness === h)
          .slice(0, 3)
          .map((m) => `\`${m.model}\` (${m.count})`)
          .join(", ");
        return `| **${h.toUpperCase()}** | ${stats.byHarness[h].toLocaleString("en-US")} | ${models || "-"} |`;
      }),
      "",
      "---",
      "",
    ];

    for (const e of entries) {
      const ts = formatExactIsoLocal(e.createdAt);
      const tokTotal = (e.inputTokens + e.outputTokens).toLocaleString("en-US");
      lines.push(
        `## ${e.pinned ? "[PINNED] " : ""}${e.title}`,
        "",
        `- **시점**: \`${ts}\` | **에이전트**: \`${e.harness.toUpperCase()}\` (${e.agentRole}) | **모델**: \`${e.model}\` | **결과**: \`${e.outcome}\` | **토큰/비용**: ${tokTotal} tok / $${e.costUsd.toFixed(4)} | **방식**: \`${e.extractionMode}\``,
        ...(e.filesTouched.length > 0
          ? [`- **연관 파일**: ${e.filesTouched.map((f) => `\`${f}\``).join(", ")}`]
          : []),
        ...(e.tags.length > 0 ? [`- **태그**: ${e.tags.map((t) => `#${t}`).join(" ")}`] : []),
        "",
        `1. **무엇을 시도했는지**: ${e.attempted}`,
        `2. **무엇이 문제였는지**: ${e.problem}`,
        `3. **어떻게 해결했는지**: ${e.resolution}`,
        `4. **왜 작동했고, 다른 경우에는 어떻게 될지**: ${e.whyAndTransfer}`,
        "",
        "---",
        ""
      );
    }

    fs.writeFileSync(markdownPath, lines.join("\n"), "utf8");
    fs.writeFileSync(
      jsonlPath,
      entries.map((e) => JSON.stringify(e)).join("\n") + (entries.length > 0 ? "\n" : ""),
      "utf8"
    );

    return { markdownPath, jsonlPath, entryCount: entries.length };
  }
}
