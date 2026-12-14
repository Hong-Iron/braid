import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import cors from "cors";
import { WebSocketServer, WebSocket } from "ws";
import { checkLocalRequest, isLoopbackOrigin, readLocalRequestHeaders } from "./services/local-guard.js";
import { UpdateCheckService } from "./services/update-check.js";
import { pickFolder } from "./services/folder-picker.js";
import { TERMINAL_END_MARK, resolveTerminalCwd, runTerminalCommand } from "./services/terminal.js";
import { getAppVersion, getWebDir } from "./runtime.js";
import { OrchestratorDB } from "./db.js";
import { AdapterRegistry } from "./adapters/index.js";
import { SmartRouter } from "./services/router.js";
import { HandoffService } from "./services/handoff.js";
import { ExecutionRunner } from "./services/runner.js";
import { TelemetryService } from "./services/telemetry.js";
import { SessionInspectorService } from "./services/inspector.js";
import { QuotaService } from "./services/quotas.js";
import { GraphifyService } from "./services/graphify.js";
import { SkillHubService } from "./services/skills.js";
import { KnowledgeJournalService } from "./services/knowledge.js";
import { buildTrustPyramidSnapshot } from "./services/trust-pyramid.js";
import { scaffoldFeatureMap } from "./services/feature-map.js";
import {
  SchedulerService,
  computeNextCronRun,
  computeNextIntervalRun,
  computeNextRunForSchedule,
  validateCronExpr,
} from "./services/scheduler.js";
import { ConnectorService } from "./services/connectors.js";
import { inspectProjectGit } from "./services/git.js";
import { readSafeLocalFile, resolveSafeMediaFile, revealSafeLocalFile } from "./services/files.js";
import type { EffortLevel, HarnessId, KnowledgeOutcome, StreamEvent, TaskPurpose } from "./types.js";

const VALID_HARNESSES = new Set<HarnessId>(["hermes", "agy", "claude", "codex"]);
const VALID_EFFORTS = new Set<EffortLevel>(["low", "medium", "high", "xhigh", "max"]);
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function sanitizeHarness(value: unknown, fallback: HarnessId): HarnessId {
  return typeof value === "string" && VALID_HARNESSES.has(value as HarnessId)
    ? (value as HarnessId)
    : fallback;
}

function sanitizeEffort(value: unknown, fallback: EffortLevel): EffortLevel {
  return typeof value === "string" && VALID_EFFORTS.has(value as EffortLevel)
    ? (value as EffortLevel)
    : fallback;
}

function sanitizeHHMM(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return HHMM_RE.test(trimmed) ? trimmed : null;
}

function clampFiniteNumber(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeSkillSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
}

export function createBraidServer(opts?: { dataDir?: string; startScheduler?: boolean }) {
  const db = new OrchestratorDB(opts?.dataDir);
  const adapters = new AdapterRegistry();
  const router = new SmartRouter(db, adapters);
  const handoff = new HandoffService(db, adapters);
  const connectors = new ConnectorService(db);
  const telemetry = new TelemetryService(db);
  const inspector = new SessionInspectorService(db, telemetry);
  const quotas = new QuotaService(db, adapters);
  const graphify = new GraphifyService();
  const skillHub = new SkillHubService(db, graphify);
  const knowledge = new KnowledgeJournalService(db, adapters);
  const updates = new UpdateCheckService();

  const app = express();
  // Reject DNS-rebinding hosts and cross-site callers before anything else runs:
  // the API can launch agents with permission prompts disabled.
  app.use((req, res, next) => {
    const headers = readLocalRequestHeaders(req.headers);
    const scoped = req.path.startsWith("/api") || req.path.startsWith("/ws");
    const reason = checkLocalRequest(scoped ? headers : { ...headers, secFetchSite: undefined });
    if (reason) {
      res.status(403).json({ error: reason });
      return;
    }
    next();
  });
  app.use(cors({ origin: (origin, cb) => cb(null, origin === undefined || isLoopbackOrigin(origin)) }));
  app.use(express.json({ limit: "4mb" }));
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (err && typeof err === "object" && "status" in err && Number((err as { status: unknown }).status) === 400) {
        res.status(400).json({ error: "Invalid JSON request body" });
        return;
      }
      next(err);
    }
  );

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: "/ws",
    verifyClient: (info: { req: http.IncomingMessage }) =>
      checkLocalRequest(readLocalRequestHeaders(info.req.headers)) === null,
  });

  const clients = new Set<WebSocket>();
  wss.on("connection", (ws) => {
    clients.add(ws);
    ws.send(JSON.stringify({ type: "connected", timestamp: Date.now() }));
    ws.on("close", () => clients.delete(ws));
  });

  const broadcast = (event: StreamEvent) => {
    if (event.type === "result") {
      quotas.invalidateCache();
    }
    const payload = JSON.stringify(event);
    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
      }
    }
  };

  const runner = new ExecutionRunner(
    db,
    adapters,
    router,
    handoff,
    connectors,
    broadcast,
    skillHub,
    graphify,
    knowledge
  );
  const scheduler = new SchedulerService(db, runner);
  if (opts?.startScheduler !== false) {
    scheduler.start();
  }

  // ---- Health & Harness Doctor ----
  app.get("/api/health", async (req, res) => {
    const force = req.query.refresh === "1";
    const harnesses = await adapters.detectAll(force);
    res.json({
      ok: true,
      service: "Braid Orchestrator",
      dbPath: db.dbPath,
      harnesses,
      now: Date.now(),
    });
  });

  // ---- Projects ----
  app.get("/api/projects", (_req, res) => {
    res.json(db.listProjects());
  });

  // Native folder chooser (Finder on macOS) for picking a project path.
  let pickingFolder = false;
  app.post("/api/system/pick-folder", async (req, res) => {
    if (pickingFolder) {
      res.status(409).json({ error: "A folder dialog is already open" });
      return;
    }
    pickingFolder = true;
    try {
      const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.slice(0, 200) : undefined;
      res.json(await pickFolder(prompt));
    } finally {
      pickingFolder = false;
    }
  });

  app.post("/api/projects", (req, res) => {
    try {
      const { name, path: projPath, description, defaultHarness, dailyBudgetUsd } = req.body;
      if (!name || !projPath) {
        res.status(400).json({ error: "name과 path는 필수입니다." });
        return;
      }
      const resolved = path.resolve(String(projPath));
      if (!fs.existsSync(resolved)) {
        res.status(400).json({ error: `디렉터리가 존재하지 않습니다: ${resolved}` });
        return;
      }
      if (!fs.statSync(resolved).isDirectory()) {
        res.status(400).json({ error: `프로젝트 경로는 디렉터리여야 합니다: ${resolved}` });
        return;
      }
      const created = db.createProject({
        name: String(name).trim(),
        path: resolved,
        description: String(description ?? ""),
        defaultHarness: sanitizeHarness(defaultHarness, "hermes"),
        dailyBudgetUsd: clampFiniteNumber(dailyBudgetUsd, 10, 0, 100_000),
      });
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch("/api/projects/:id", (req, res) => {
    const updated = db.updateProject(req.params.id, req.body);
    if (!updated) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    res.json(updated);
  });

  app.delete("/api/projects/:id", (req, res) => {
    const ok = db.deleteProject(req.params.id);
    res.json({ ok });
  });

  app.get("/api/projects/:id/git", async (req, res) => {
    const proj = db.getProject(req.params.id);
    if (!proj) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const snapshot = await inspectProjectGit(proj.path);
    res.json(snapshot);
  });

  // ---- Safe Local File Viewer ----
  app.get("/api/files/read", (req, res) => {
    try {
      const filePath = typeof req.query.path === "string" ? req.query.path : "";
      const projectId =
        typeof req.query.projectId === "string" && req.query.projectId.trim()
          ? req.query.projectId.trim()
          : undefined;
      const baseDir =
        typeof req.query.baseDir === "string" && req.query.baseDir.trim()
          ? req.query.baseDir.trim()
          : undefined;
      const preview = readSafeLocalFile(db, { filePath, projectId, baseDir });
      res.json(preview);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes("보안 정책") || msg.includes("외부") ? 403 : 404;
      res.status(status).json({ error: msg });
    }
  });

  // Workspace terminal: runs one shell command and streams its output.
  app.post("/api/terminal/run", async (req, res) => {
    // Stricter than the loopback guard: another local dev server (say localhost:3000,
    // perhaps open in the Browser panel) must not be able to run shell commands.
    const origin = req.get("origin");
    if (origin !== undefined && origin !== `${req.protocol}://${req.get("host")}`) {
      res.status(403).json({ error: "Rejected: terminal requests must come from Braid itself." });
      return;
    }
    if (req.get("x-braid-terminal") !== "1") {
      res.status(403).json({ error: "Rejected: missing X-Braid-Terminal header." });
      return;
    }
    const command = typeof req.body?.command === "string" ? req.body.command : "";
    if (!command.trim()) {
      res.status(400).json({ error: "command is required" });
      return;
    }
    const cwd = resolveTerminalCwd(typeof req.body?.cwd === "string" ? req.body.cwd : undefined);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    const controller = new AbortController();
    res.on("close", () => controller.abort());
    const result = await runTerminalCommand({
      command,
      cwd,
      signal: controller.signal,
      onData: (chunk) => {
        if (!res.writableEnded) res.write(chunk);
      },
    });
    if (!res.writableEnded) {
      res.end(`\n${TERMINAL_END_MARK}${JSON.stringify(result)}\n`);
    }
  });

  // Raw images / PDFs for the preview panel and chat thumbnails.
  app.get("/api/files/raw", (req, res) => {
    try {
      const projectId =
        typeof req.query.projectId === "string" && req.query.projectId.trim()
          ? req.query.projectId.trim()
          : undefined;
      const media = resolveSafeMediaFile(db, {
        filePath: typeof req.query.path === "string" ? req.query.path : "",
        projectId,
      });
      res.setHeader("Content-Type", media.contentType);
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("X-Content-Type-Options", "nosniff");
      if (media.contentType === "image/svg+xml") {
        // SVGs can carry scripts; render them inert. (Not for PDFs: it would block the viewer.)
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"
        );
      }
      fs.createReadStream(media.absPath)
        .on("error", () => res.destroy())
        .pipe(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status =
        msg.includes("보안 정책") || msg.includes("외부") || msg.includes("만 열 수") ? 403 : 404;
      res.status(status).json({ error: msg });
    }
  });

  app.post("/api/files/reveal", (req, res) => {
    try {
      const filePath = String(req.body?.path ?? "");
      const projectId =
        typeof req.body?.projectId === "string" && req.body.projectId.trim()
          ? req.body.projectId.trim()
          : undefined;
      const baseDir =
        typeof req.body?.baseDir === "string" && req.body.baseDir.trim()
          ? req.body.baseDir.trim()
          : undefined;
      res.json(revealSafeLocalFile(db, { filePath, projectId, baseDir }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes("보안 정책") || msg.includes("외부") ? 403 : 404;
      res.status(status).json({ error: msg });
    }
  });

  // ---- Unified Threads & Interactive Streaming Chat ----
  app.get("/api/threads", (req, res) => {
    const projectId = typeof req.query.projectId === "string" ? req.query.projectId : undefined;
    res.json(db.listThreads(projectId));
  });

  app.post("/api/threads", (req, res) => {
    try {
      const {
        projectId,
        parentThreadId,
        subagentRole,
        title,
        activeHarness,
        activeModel,
        effort,
        permissionMode,
        useWorktree,
        claudeSessionId,
        hermesSessionId,
        agyConversationId,
        codexThreadId,
        sharedContext,
      } = req.body;
      const pid = projectId || db.listProjects()[0]?.id;
      if (!pid) {
        res.status(400).json({ error: "먼저 프로젝트를 등록하세요." });
        return;
      }
      const thread = db.createThread({
        projectId: pid,
        parentThreadId: parentThreadId ?? null,
        subagentRole: subagentRole ?? null,
        title,
        activeHarness: activeHarness || "hermes",
        activeModel: activeModel ?? "",
        effort: effort || "medium",
        permissionMode: permissionMode || "acceptEdits",
        useWorktree: Boolean(useWorktree),
        claudeSessionId: claudeSessionId ?? null,
        hermesSessionId: hermesSessionId ?? null,
        agyConversationId: agyConversationId ?? null,
        codexThreadId: codexThreadId ?? null,
        sharedContext,
      });
      res.status(201).json(thread);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/threads/:id", (req, res) => {
    const thread = db.getThread(req.params.id);
    if (!thread) {
      res.status(404).json({ error: "Thread not found" });
      return;
    }
    const messages = db.listMessages(thread.id);
    const project = db.getProject(thread.projectId);
    const parentThread = thread.parentThreadId ? db.getThread(thread.parentThreadId) : null;
    const subSessions = db.listSubSessions(thread.id).map((s) => ({
      ...s,
      running: runner.isRunning(s.id),
      lastMessagePreview:
        db
          .listMessages(s.id)
          .filter((m) => m.role === "assistant")
          .slice(-1)[0]
          ?.content.slice(0, 180) ?? "",
    }));
    res.json({
      thread,
      messages,
      project,
      parentThread,
      subSessions,
      running: runner.isRunning(thread.id),
    });
  });

  app.get("/api/threads/:id/subsessions", (req, res) => {
    const parent = db.getThread(req.params.id);
    if (!parent) {
      res.status(404).json({ error: "Parent thread not found" });
      return;
    }
    const subs = db.listSubSessions(parent.id).map((s) => ({
      ...s,
      running: runner.isRunning(s.id),
      lastMessagePreview:
        db
          .listMessages(s.id)
          .filter((m) => m.role === "assistant")
          .slice(-1)[0]
          ?.content.slice(0, 180) ?? "",
    }));
    res.json(subs);
  });

  app.post("/api/threads/:id/subsessions", async (req, res) => {
    try {
      const parent = db.getThread(req.params.id);
      if (!parent) {
        res.status(404).json({ error: "Parent thread not found" });
        return;
      }
      const proj = db.getProject(parent.projectId);
      if (!proj) {
        res.status(404).json({ error: "Project not found" });
        return;
      }

      const harness: HarnessId =
        req.body.harness && ["hermes", "agy", "claude", "codex"].includes(req.body.harness)
          ? req.body.harness
          : "hermes";
      const model = req.body.model || router.defaultModelForHarness(harness);
      const role = req.body.role ? String(req.body.role).trim() : "서브 작업";
      const title = req.body.title?.trim() || `[${role}] ${String(req.body.prompt || parent.title).slice(0, 36)}`;
      const inheritParentContext = req.body.inheritParentContext !== false;

      let inheritedPacket: string | null = null;
      let handoffMeta = null;
      if (inheritParentContext && db.listMessages(parent.id).some((m) => m.role === "user" || m.role === "assistant")) {
        handoffMeta = await handoff.buildHandoffPacket({
          threadId: parent.id,
          projectPath: parent.worktreePath || proj.path,
          fromHarness: parent.activeHarness,
          toHarness: harness,
          fromModel: parent.activeModel,
          toModel: model,
          useHermesCompressor: false,
          extraInstruction: `서브 세션 역할: ${role}`,
        });
        inheritedPacket = handoffMeta.packet;
      }

      const sub = db.createThread({
        projectId: parent.projectId,
        parentThreadId: parent.id,
        subagentRole: role,
        title,
        activeHarness: harness,
        activeModel: model,
        effort: req.body.effort || "medium",
        permissionMode: req.body.permissionMode || parent.permissionMode,
        useWorktree: Boolean(req.body.useWorktree),
        sharedContext: {
          goal: String(req.body.prompt || parent.sharedContext.goal || title),
          decisions: [...parent.sharedContext.decisions],
          touchedFiles: [...parent.sharedContext.touchedFiles],
          compressedSummary: inheritedPacket || parent.sharedContext.compressedSummary,
          lastUpdatedBy: parent.activeHarness,
          lastUpdatedAt: Date.now(),
        },
      });

      if (handoffMeta) {
        db.createMessage({
          threadId: sub.id,
          role: "handoff",
          harness,
          model,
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
      }

      const promptText = typeof req.body.prompt === "string" ? req.body.prompt.trim() : "";
      const runImmediately = req.body.runImmediately !== false && Boolean(promptText);

      res.status(201).json({ subSession: sub, started: runImmediately });

      if (runImmediately && promptText) {
        runner
          .sendThreadMessage({
            threadId: sub.id,
            prompt: promptText,
            harness,
            model,
            effort: req.body.effort || "medium",
            permissionMode: req.body.permissionMode || parent.permissionMode,
          })
          .catch((err) => {
            broadcast({
              type: "error",
              threadId: sub.id,
              error: err instanceof Error ? err.message : String(err),
              timestamp: Date.now(),
            });
          });
      }
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/threads/:id/merge", async (req, res) => {
    try {
      const sub = db.getThread(req.params.id);
      if (!sub || !sub.parentThreadId) {
        res.status(400).json({ error: "상위 스레드가 있는 서브 세션만 병합할 수 있습니다." });
        return;
      }
      const parent = db.getThread(sub.parentThreadId);
      const proj = db.getProject(sub.projectId);
      if (!parent || !proj) {
        res.status(404).json({ error: "상위 스레드 또는 프로젝트를 찾을 수 없습니다." });
        return;
      }
      // Enforce TLA+ invariant NoMergeWhileChildRunning / MergeSubSessionToParent
      if (runner.isRunning(sub.id) || runner.isRunning(parent.id)) {
        res.status(409).json({
          error: "실행 중인 서브 세션 또는 상위 스레드는 완료 후 병합할 수 있습니다.",
        });
        return;
      }

      const meta = await handoff.buildHandoffPacket({
        threadId: sub.id,
        projectPath: sub.worktreePath || proj.path,
        fromHarness: sub.activeHarness,
        toHarness: parent.activeHarness,
        fromModel: sub.activeModel,
        toModel: parent.activeModel,
        useHermesCompressor: Boolean(req.body.useHermesCompressor),
        extraInstruction: `서브 세션 "${sub.title}" (${sub.subagentRole || "서브 작업"}) 결과를 상위 스레드에 병합`,
      });

      const mergedMsg = db.createMessage({
        threadId: parent.id,
        role: "handoff",
        harness: parent.activeHarness,
        model: parent.activeModel,
        content: meta.packet,
        thinking: null,
        toolCalls: [],
        handoffMeta: meta,
        inputTokens: meta.compressedTokens,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
        durationMs: 0,
        status: "done",
      });

      db.updateThread(parent.id, {
        sharedContext: {
          ...parent.sharedContext,
          touchedFiles: Array.from(
            new Set([...parent.sharedContext.touchedFiles, ...meta.touchedFiles])
          ).slice(0, 40),
          compressedSummary: meta.packet.slice(0, 3500),
          lastUpdatedBy: sub.activeHarness,
          lastUpdatedAt: Date.now(),
        },
      });

      const updatedSub = db.updateThread(sub.id, { mergedIntoParentAt: Date.now() });

      broadcast({
        type: "handoff",
        threadId: parent.id,
        messageId: mergedMsg.id,
        harness: parent.activeHarness,
        handoff: meta,
        timestamp: Date.now(),
      });

      res.json({ parentThreadId: parent.id, subSession: updatedSub, message: mergedMsg, handoff: meta });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch("/api/threads/:id", (req, res) => {
    const updated = db.updateThread(req.params.id, req.body);
    if (!updated) {
      res.status(404).json({ error: "Thread not found" });
      return;
    }
    res.json(updated);
  });

  app.delete("/api/threads/:id", (req, res) => {
    runner.cancelThread(req.params.id);
    for (const child of db.listDescendantThreads(req.params.id)) {
      runner.cancelThread(child.id);
    }
    const ok = db.deleteThread(req.params.id);
    telemetry.invalidateCache();
    res.json({ ok });
  });

  app.post("/api/threads/:id/messages", (req, res) => {
    const threadId = req.params.id;
    const {
      prompt,
      harness,
      model,
      effort,
      purpose,
      permissionMode,
      useHermesHandoffCompressor,
      pipelineId,
    } = req.body;

    if (!prompt || !String(prompt).trim()) {
      res.status(400).json({ error: "prompt가 필요합니다." });
      return;
    }
    if (!db.getThread(threadId)) {
      res.status(404).json({ error: "Thread not found" });
      return;
    }

    // Fire asynchronously; real-time tokens/tools stream over WebSocket
    res.status(202).json({ accepted: true, threadId });
    runner
      .sendThreadMessage({
        threadId,
        prompt: String(prompt),
        harness,
        model,
        effort,
        purpose,
        permissionMode,
        useHermesHandoffCompressor,
        pipelineId,
      })
      .catch((err) => {
        broadcast({
          type: "error",
          threadId,
          error: err instanceof Error ? err.message : String(err),
          timestamp: Date.now(),
        });
      });
  });

  // After a usage limit: hand the thread to another engine and re-run its last request there.
  app.post("/api/threads/:id/continue", (req, res) => {
    const threadId = req.params.id;
    const target = String(req.body?.targetHarness ?? "");
    if (!VALID_HARNESSES.has(target as HarnessId)) {
      res.status(400).json({ error: "유효한 targetHarness(hermes, agy, claude, codex)가 필요합니다." });
      return;
    }
    const thread = db.getThread(threadId);
    if (!thread) {
      res.status(404).json({ error: "Thread not found" });
      return;
    }
    if (runner.isRunning(threadId)) {
      res.status(409).json({ error: "이 스레드에서 이미 에이전트가 실행 중입니다." });
      return;
    }
    if (!db.listMessages(threadId).some((m) => m.role === "user")) {
      res.status(400).json({ error: "이어서 실행할 요청이 없습니다." });
      return;
    }
    res.status(202).json({ accepted: true, threadId });
    runner
      .continueOnHarness({
        threadId,
        harness: target as HarnessId,
        model: typeof req.body?.targetModel === "string" && req.body.targetModel ? req.body.targetModel : undefined,
        useHermesHandoffCompressor: req.body?.useHermesCompressor !== false,
      })
      .catch((err) => {
        broadcast({
          type: "error",
          threadId,
          error: err instanceof Error ? err.message : String(err),
          timestamp: Date.now(),
        });
      });
  });

  app.post("/api/threads/:id/handoff", async (req, res) => {
    try {
      const thread = db.getThread(req.params.id);
      if (!thread) {
        res.status(404).json({ error: "Thread not found" });
        return;
      }
      const proj = db.getProject(thread.projectId);
      if (!proj) {
        res.status(404).json({ error: "Project not found" });
        return;
      }
      const rawTargetHarness = String(req.body.targetHarness ?? "");
      if (!VALID_HARNESSES.has(rawTargetHarness as HarnessId)) {
        res.status(400).json({ error: "유효한 targetHarness(hermes, agy, claude, codex)가 필요합니다." });
        return;
      }
      const targetHarness = rawTargetHarness as HarnessId;
      const targetModel = req.body.targetModel || router.defaultModelForHarness(targetHarness);
      const useHermesCompressor = req.body.useHermesCompressor !== false;
      const extraInstruction = req.body.note ? String(req.body.note) : undefined;

      const meta = await handoff.buildHandoffPacket({
        threadId: thread.id,
        projectPath: thread.worktreePath || proj.path,
        fromHarness: thread.activeHarness,
        toHarness: targetHarness,
        fromModel: thread.activeModel,
        toModel: targetModel,
        useHermesCompressor,
        extraInstruction,
      });

      const msg = db.createMessage({
        threadId: thread.id,
        role: "handoff",
        harness: targetHarness,
        model: targetModel,
        content: meta.packet,
        thinking: null,
        toolCalls: [],
        handoffMeta: meta,
        inputTokens: meta.compressedTokens,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
        durationMs: 0,
        status: "done",
      });

      const updatedThread = db.updateThread(thread.id, {
        activeHarness: targetHarness,
        activeModel: targetModel,
      });

      broadcast({
        type: "handoff",
        threadId: thread.id,
        messageId: msg.id,
        harness: targetHarness,
        model: targetModel,
        handoff: meta,
        timestamp: Date.now(),
      });

      res.json({ thread: updatedThread, message: msg, handoff: meta });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/threads/:id/cancel", (req, res) => {
    res.json({ cancelled: runner.cancelThread(req.params.id) });
  });

  app.get("/api/threads/:id/git", async (req, res) => {
    const thread = db.getThread(req.params.id);
    if (!thread) {
      res.status(404).json({ error: "Thread not found" });
      return;
    }
    const proj = db.getProject(thread.projectId);
    if (!proj) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    res.json(await inspectProjectGit(thread.worktreePath || proj.path));
  });

  // ---- Smart Router & Budget Policies & Pipelines ----
  app.get("/api/routing/rules", (_req, res) => {
    res.json(db.listRoutingRules());
  });

  app.put("/api/routing/rules/:purpose", (req, res) => {
    const rules = db.listRoutingRules();
    const cur = rules.find((r) => r.purpose === req.params.purpose);
    if (!cur) {
      res.status(404).json({ error: "Purpose not found" });
      return;
    }
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const updated = db.upsertRoutingRule({
      ...cur,
      label: typeof body.label === "string" && body.label.trim() ? body.label.trim() : cur.label,
      description: typeof body.description === "string" ? body.description : cur.description,
      primaryHarness: sanitizeHarness(body.primaryHarness, cur.primaryHarness),
      primaryModel:
        typeof body.primaryModel === "string" && body.primaryModel.trim()
          ? body.primaryModel.trim()
          : cur.primaryModel,
      effort: sanitizeEffort(body.effort, cur.effort),
      fallbackHarness: sanitizeHarness(body.fallbackHarness, cur.fallbackHarness),
      fallbackModel:
        typeof body.fallbackModel === "string" && body.fallbackModel.trim()
          ? body.fallbackModel.trim()
          : cur.fallbackModel,
      maxBudgetUsd: clampFiniteNumber(body.maxBudgetUsd, cur.maxBudgetUsd, 0, 10_000),
      autoCompressHandoff:
        body.autoCompressHandoff !== undefined
          ? Boolean(body.autoCompressHandoff)
          : cur.autoCompressHandoff,
      purpose: cur.purpose,
    });
    res.json(updated);
  });

  app.post("/api/routing/preview", async (req, res) => {
    const decision = await router.resolveRoute({
      prompt: String(req.body.prompt ?? ""),
      projectId: typeof req.body.projectId === "string" ? req.body.projectId : undefined,
      roleId: typeof req.body.roleId === "string" ? req.body.roleId : undefined,
      explicitPurpose: req.body.purpose,
      explicitHarness: req.body.harness,
      explicitModel: req.body.model,
      explicitEffort: req.body.effort,
    });
    res.json(decision);
  });

  // ---- Per-Project Roles (Custom Role & Model Assignment) ----
  app.get("/api/projects/:id/roles", (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    res.json(db.listProjectRoles(project.id));
  });

  app.post("/api/projects/:id/roles", (req, res) => {
    try {
      const project = db.getProject(req.params.id);
      if (!project) {
        res.status(404).json({ error: "Project not found" });
        return;
      }
      const name = String(req.body.name ?? "").trim();
      if (!name) {
        res.status(400).json({ error: "역할 이름이 필요합니다." });
        return;
      }
      const created = db.createProjectRole({
        projectId: project.id,
        name,
        slug: typeof req.body.slug === "string" ? req.body.slug : undefined,
        description: String(req.body.description ?? ""),
        purpose: req.body.purpose,
        harness: req.body.harness,
        model: String(req.body.model ?? ""),
        effort: req.body.effort,
        fallbackHarness: req.body.fallbackHarness,
        fallbackModel: String(req.body.fallbackModel ?? ""),
        maxBudgetUsd:
          req.body.maxBudgetUsd !== undefined ? Number(req.body.maxBudgetUsd) : undefined,
        systemPrompt: String(req.body.systemPrompt ?? ""),
        sortOrder: req.body.sortOrder !== undefined ? Number(req.body.sortOrder) : undefined,
      });
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put("/api/projects/:id/roles/:roleId", (req, res) => {
    const existing = db.getProjectRole(req.params.roleId);
    if (!existing || existing.projectId !== req.params.id) {
      res.status(404).json({ error: "Role not found" });
      return;
    }
    const updated = db.updateProjectRole(existing.id, {
      name: req.body.name !== undefined ? String(req.body.name) : undefined,
      slug: req.body.slug !== undefined ? String(req.body.slug) : undefined,
      description: req.body.description !== undefined ? String(req.body.description) : undefined,
      purpose: req.body.purpose,
      harness: req.body.harness,
      model: req.body.model !== undefined ? String(req.body.model) : undefined,
      effort: req.body.effort,
      fallbackHarness: req.body.fallbackHarness,
      fallbackModel: req.body.fallbackModel !== undefined ? String(req.body.fallbackModel) : undefined,
      maxBudgetUsd:
        req.body.maxBudgetUsd !== undefined ? Number(req.body.maxBudgetUsd) : undefined,
      systemPrompt: req.body.systemPrompt !== undefined ? String(req.body.systemPrompt) : undefined,
      sortOrder: req.body.sortOrder !== undefined ? Number(req.body.sortOrder) : undefined,
    });
    res.json(updated);
  });

  app.delete("/api/projects/:id/roles/:roleId", (req, res) => {
    const existing = db.getProjectRole(req.params.roleId);
    if (!existing || existing.projectId !== req.params.id) {
      res.status(404).json({ error: "Role not found" });
      return;
    }
    res.json({ ok: db.deleteProjectRole(existing.id) });
  });

  app.post("/api/projects/:id/roles/seed-defaults", (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const replace = Boolean(req.body?.replace);
    res.json(db.seedDefaultProjectRoles(project.id, replace));
  });

  app.get("/api/budgets", (_req, res) => {
    res.json({
      policies: db.listBudgetPolicies(),
      todaySpend: router.getTodaySpendByHarness(),
    });
  });

  app.put("/api/budgets/:scope", (req, res) => {
    const scope = req.params.scope as "global" | HarnessId;
    const cur = db.listBudgetPolicies().find((p) => p.scope === scope);
    if (!cur) {
      res.status(404).json({ error: "Budget scope not found" });
      return;
    }
    const body = req.body && typeof req.body === "object" ? req.body : {};
    res.json(
      db.upsertBudgetPolicy({
        ...cur,
        dailyTokenLimit: Math.round(
          clampFiniteNumber(body.dailyTokenLimit, cur.dailyTokenLimit, 1_000, 10_000_000_000)
        ),
        dailyUsdLimit: clampFiniteNumber(body.dailyUsdLimit, cur.dailyUsdLimit, 0, 100_000),
        warnThresholdPct: Math.round(
          clampFiniteNumber(body.warnThresholdPct, cur.warnThresholdPct, 1, 100)
        ),
        autoDowngrade:
          body.autoDowngrade !== undefined ? Boolean(body.autoDowngrade) : cur.autoDowngrade,
        downgradeToHarness: sanitizeHarness(body.downgradeToHarness, cur.downgradeToHarness),
        downgradeToModel:
          typeof body.downgradeToModel === "string" && body.downgradeToModel.trim()
            ? body.downgradeToModel.trim()
            : cur.downgradeToModel,
        scope,
      })
    );
  });

  app.get("/api/pipelines", (req, res) => {
    const projectId =
      typeof req.query.projectId === "string" && req.query.projectId.trim()
        ? req.query.projectId.trim()
        : undefined;
    res.json(db.listPipelines(projectId));
  });

  app.post("/api/pipelines", (req, res) => {
    try {
      const name = String(req.body.name || "").trim();
      if (!name) {
        res.status(400).json({ error: "파이프라인 이름이 필요합니다." });
        return;
      }
      const stages = Array.isArray(req.body.stages) ? req.body.stages : [];
      if (stages.length === 0) {
        res.status(400).json({ error: "최소 1개 이상의 스테이지가 필요합니다." });
        return;
      }
      const created = db.createPipeline({
        projectId:
          typeof req.body.projectId === "string" && req.body.projectId.trim()
            ? req.body.projectId.trim()
            : null,
        name,
        description: String(req.body.description || ""),
        stages,
      });
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put("/api/pipelines/:id", (req, res) => {
    try {
      const existing = db.getPipeline(req.params.id);
      if (!existing) {
        res.status(404).json({ error: "Pipeline not found" });
        return;
      }
      const updated = db.updatePipeline(existing.id, {
        projectId:
          req.body.projectId !== undefined
            ? req.body.projectId
              ? String(req.body.projectId)
              : null
            : undefined,
        name: req.body.name !== undefined ? String(req.body.name) : undefined,
        description:
          req.body.description !== undefined ? String(req.body.description) : undefined,
        stages: Array.isArray(req.body.stages) ? req.body.stages : undefined,
      });
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/pipelines/:id/duplicate", (req, res) => {
    const projectId =
      typeof req.body.projectId === "string" && req.body.projectId.trim()
        ? req.body.projectId.trim()
        : null;
    const newName = typeof req.body.name === "string" ? req.body.name : undefined;
    const dup = db.duplicatePipelineToProject(req.params.id, projectId, newName);
    if (!dup) {
      res.status(404).json({ error: "Source pipeline not found" });
      return;
    }
    res.status(201).json(dup);
  });

  app.delete("/api/pipelines/:id", (req, res) => {
    res.json({ ok: db.deletePipeline(req.params.id) });
  });

  // ---- Tasks (Mission Control Kanban) ----
  app.get("/api/tasks", (req, res) => {
    const projectId = typeof req.query.projectId === "string" ? req.query.projectId : undefined;
    res.json(db.listTasks(projectId));
  });

  app.post("/api/tasks", (req, res) => {
    try {
      const pid = req.body.projectId || db.listProjects()[0]?.id;
      if (!pid) {
        res.status(400).json({ error: "프로젝트가 필요합니다." });
        return;
      }
      const task = db.createTask({ ...req.body, projectId: pid });
      res.status(201).json(task);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch("/api/tasks/:id", (req, res) => {
    const updated = db.updateTask(req.params.id, req.body);
    if (!updated) {
      res.status(404).json({ error: "Task not found" });
      return;
    }
    res.json(updated);
  });

  app.delete("/api/tasks/:id", (req, res) => {
    res.json({ ok: db.deleteTask(req.params.id) });
  });

  app.post("/api/tasks/:id/run", (req, res) => {
    const task = db.getTask(req.params.id);
    if (!task) {
      res.status(404).json({ error: "Task not found" });
      return;
    }
    res.status(202).json({ accepted: true, taskId: task.id });
    runner.runTask(task.id).catch((err) => {
      broadcast({
        type: "error",
        error: `Task ${task.title} failed: ${err instanceof Error ? err.message : String(err)}`,
        timestamp: Date.now(),
      });
    });
  });

  // ---- Schedules (Cron, Rolling Interval 5h Renewal & Multi-Target Delivery) ----
  app.get("/api/schedules", async (req, res) => {
    const projectId = typeof req.query.projectId === "string" ? req.query.projectId : undefined;
    const [schedules, logs, hermesNative, hermesTargets] = await Promise.all([
      Promise.resolve(db.listSchedules(projectId)),
      Promise.resolve(db.listScheduleLogs(undefined, 40)),
      scheduler.readNativeHermesCrons(),
      scheduler.listHermesSendTargets(),
    ]);
    res.json({ schedules, logs, hermesNative, hermesTargets });
  });

  app.get("/api/schedules/targets", async (_req, res) => {
    const [harnesses, hermesTargets] = await Promise.all([
      adapters.detectAll(false),
      scheduler.listHermesSendTargets(),
    ]);
    const threads = db.listThreads().slice(0, 40);
    const nativeSessions = telemetry
      .listUnifiedSessions()
      .filter((s) => s.source !== "orchestrator")
      .slice(0, 30);
    res.json({ harnesses, threads, nativeSessions, hermesTargets });
  });

  app.get("/api/schedules/logs", (req, res) => {
    const scheduleId = typeof req.query.scheduleId === "string" ? req.query.scheduleId : undefined;
    const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 40)));
    res.json(db.listScheduleLogs(scheduleId, limit));
  });

  app.post("/api/schedules/presets/five-hour", (req, res) => {
    try {
      const pid = req.body.projectId || db.listProjects()[0]?.id;
      if (!pid) {
        res.status(400).json({ error: "프로젝트가 필요합니다." });
        return;
      }
      const presetTarget = String(req.body.target || "claude") as
        | "claude"
        | "agy"
        | "codex"
        | "hermes"
        | "both"
        | "all";
      const intervalMinutes = Math.round(
        clampFiniteNumber(req.body.intervalMinutes, 302, 15, 1440)
      );
      const activeWindowStart = sanitizeHHMM(req.body.activeWindowStart);
      const activeWindowEnd = sanitizeHHMM(req.body.activeWindowEnd);
      const runImmediately = Boolean(req.body.runImmediately);
      const customPrompt =
        typeof req.body.prompt === "string" && req.body.prompt.trim()
          ? req.body.prompt.trim()
          : "Reply with exactly: ok";

      const targets: Array<{ harness: HarnessId; model: string; label: string }> =
        presetTarget === "all"
          ? [
              { harness: "claude", model: "haiku", label: "Claude 5시간 윈도우 리뉴얼" },
              { harness: "agy", model: "flash", label: "AGY 5시간 윈도우 리뉴얼" },
              { harness: "codex", model: "codex-mini-latest", label: "Codex 5시간 윈도우 리뉴얼" },
            ]
          : presetTarget === "both"
            ? [
                { harness: "claude", model: "haiku", label: "Claude 5시간 윈도우 리뉴얼" },
                { harness: "agy", model: "flash", label: "AGY 5시간 윈도우 리뉴얼" },
              ]
            : presetTarget === "agy"
              ? [{ harness: "agy", model: "flash", label: "AGY 5시간 윈도우 리뉴얼" }]
              : presetTarget === "codex"
                ? [{ harness: "codex", model: "codex-mini-latest", label: "Codex 5시간 윈도우 리뉴얼" }]
                : presetTarget === "hermes"
                  ? [{ harness: "hermes", model: "qwen4-35b", label: "Hermes 5시간 정기 핑" }]
                  : [{ harness: "claude", model: "haiku", label: "Claude 5시간 윈도우 리뉴얼" }];

      const created = targets.map((t) => {
        const nextRunAt = computeNextIntervalRun(
          intervalMinutes,
          Date.now(),
          activeWindowStart,
          activeWindowEnd
        );
        const item = db.createSchedule({
          projectId: pid,
          name: t.label,
          description: `매 ${intervalMinutes}분(5h 롤링) 초저토큰 모델(${t.model})로 5시간 제한 윈도우 자동 갱신`,
          scheduleType: "interval",
          intervalMinutes,
          activeWindowStart,
          activeWindowEnd,
          targetType: "harness",
          targetId: null,
          mode: "single",
          harness: t.harness,
          model: t.model,
          purpose: "monitor",
          prompt: customPrompt,
          minimalTokenMode: true,
          isWindowRenewal: true,
          enabled: true,
          nextRunAt,
        });
        if (runImmediately) {
          runner.runSchedule(item.id).catch(() => {});
        }
        return item;
      });

      res.status(201).json({ created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/schedules", (req, res) => {
    try {
      const pid = req.body.projectId || db.listProjects()[0]?.id;
      if (!pid) {
        res.status(400).json({ error: "프로젝트가 필요합니다." });
        return;
      }
      const scheduleType: "cron" | "interval" | "once" =
        req.body.scheduleType === "interval"
          ? "interval"
          : req.body.scheduleType === "once"
            ? "once"
            : "cron";
      const activeWindowStart = sanitizeHHMM(req.body.activeWindowStart);
      const activeWindowEnd = sanitizeHHMM(req.body.activeWindowEnd);

      let nextRunAt: number | null = null;
      let intervalMinutes: number | null = null;
      let cronExpr: string | null = null;

      if (scheduleType === "interval") {
        intervalMinutes = Math.round(
          clampFiniteNumber(req.body.intervalMinutes, 302, 1, 43_200)
        );
        nextRunAt = computeNextIntervalRun(
          intervalMinutes,
          Date.now(),
          activeWindowStart,
          activeWindowEnd
        );
      } else if (scheduleType === "cron") {
        cronExpr = String(req.body.cronExpr || "0 9 * * *");
        if (!validateCronExpr(cronExpr)) {
          res.status(400).json({ error: `잘못된 5-field Cron 식입니다: ${cronExpr}` });
          return;
        }
        nextRunAt = computeNextCronRun(cronExpr);
      } else {
        const rawRunAt = Number(req.body.runAt);
        nextRunAt = Number.isFinite(rawRunAt) && rawRunAt > 0 ? rawRunAt : Date.now() + 60_000;
      }

      const created = db.createSchedule({
        ...req.body,
        projectId: pid,
        scheduleType,
        cronExpr,
        intervalMinutes,
        activeWindowStart,
        activeWindowEnd,
        targetType: req.body.targetType || "harness",
        targetId: req.body.targetId || null,
        minimalTokenMode: Boolean(req.body.minimalTokenMode),
        isWindowRenewal: Boolean(req.body.isWindowRenewal),
        nextRunAt,
      });

      if (req.body.runImmediately) {
        runner.runSchedule(created.id).catch(() => {});
      }

      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch("/api/schedules/:id", (req, res) => {
    const cur = db.getSchedule(req.params.id);
    if (!cur) {
      res.status(404).json({ error: "Schedule not found" });
      return;
    }
    const patch = { ...req.body };
    const nextType = patch.scheduleType ?? cur.scheduleType;
    if (nextType === "cron" && patch.cronExpr) {
      if (!validateCronExpr(patch.cronExpr)) {
        res.status(400).json({ error: `잘못된 Cron 식: ${patch.cronExpr}` });
        return;
      }
      patch.nextRunAt = computeNextCronRun(patch.cronExpr);
    } else if (
      nextType === "interval" &&
      (patch.intervalMinutes !== undefined ||
        patch.activeWindowStart !== undefined ||
        patch.activeWindowEnd !== undefined ||
        (patch.enabled === true && !cur.enabled))
    ) {
      patch.nextRunAt = computeNextRunForSchedule({
        scheduleType: "interval",
        cronExpr: null,
        intervalMinutes: patch.intervalMinutes ?? cur.intervalMinutes ?? 302,
        activeWindowStart:
          patch.activeWindowStart !== undefined ? patch.activeWindowStart : cur.activeWindowStart,
        activeWindowEnd:
          patch.activeWindowEnd !== undefined ? patch.activeWindowEnd : cur.activeWindowEnd,
        runAt: null,
      });
    }
    res.json(db.updateSchedule(cur.id, patch));
  });

  app.delete("/api/schedules/:id", (req, res) => {
    res.json({ ok: db.deleteSchedule(req.params.id) });
  });

  app.post("/api/schedules/:id/run", (req, res) => {
    const sch = db.getSchedule(req.params.id);
    if (!sch) {
      res.status(404).json({ error: "Schedule not found" });
      return;
    }
    res.status(202).json({ accepted: true, scheduleId: sch.id });
    runner.runSchedule(sch.id).catch(() => {});
  });

  // ---- Live Quotas (5-hour & Weekly Remaining) ----
  app.get("/api/quotas", async (req, res) => {
    try {
      const force = req.query.refresh === "1";
      res.json(await quotas.getSnapshot(force));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put("/api/quotas/limits", async (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      db.updateQuotaLimits({
        claudePlan: body.claudePlan,
        claudeFiveHourTokens:
          body.claudeFiveHourTokens !== undefined ? Number(body.claudeFiveHourTokens) : undefined,
        claudeWeeklyTokens:
          body.claudeWeeklyTokens !== undefined ? Number(body.claudeWeeklyTokens) : undefined,
        codexPlan: body.codexPlan,
        codexFiveHourTokens:
          body.codexFiveHourTokens !== undefined ? Number(body.codexFiveHourTokens) : undefined,
        codexWeeklyTokens:
          body.codexWeeklyTokens !== undefined ? Number(body.codexWeeklyTokens) : undefined,
      });
      quotas.invalidateCache();
      res.json(await quotas.getSnapshot(true));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Shared Skills Hub & Built-in Graphify Knowledge Graph ----
  app.get("/api/skills", (req, res) => {
    const projectId =
      typeof req.query.projectId === "string" && req.query.projectId.trim()
        ? req.query.projectId.trim()
        : undefined;
    res.json(skillHub.listSkills(projectId));
  });

  app.post("/api/skills", (req, res) => {
    try {
      const name = String(req.body.name ?? "").trim();
      const instructions = String(req.body.instructions ?? "").trim();
      if (!name || !instructions) {
        res.status(400).json({ error: "스킬 이름과 지침(instructions)이 필요합니다." });
        return;
      }
      const rawSlug = String(req.body.slug ?? "").trim();
      const slug =
        sanitizeSkillSlug(rawSlug) ||
        sanitizeSkillSlug(name) ||
        `skill-${Date.now().toString(36)}`;
      const created = db.upsertSharedSkill({
        slug,
        name,
        slashCommand: req.body.slashCommand ? String(req.body.slashCommand) : `/${slug}`,
        category: req.body.category || "custom",
        description: String(req.body.description ?? ""),
        inspiration: req.body.inspiration ? String(req.body.inspiration) : undefined,
        modes: Array.isArray(req.body.modes) ? req.body.modes : ["default"],
        activeMode: req.body.activeMode ? String(req.body.activeMode) : undefined,
        instructions,
        enabledGlobal: Boolean(req.body.enabledGlobal),
        builtIn: false,
        harnesses: Array.isArray(req.body.harnesses) ? req.body.harnesses : undefined,
      });
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put("/api/skills/:id", (req, res) => {
    const updated = db.updateSharedSkill(req.params.id, {
      name: req.body.name !== undefined ? String(req.body.name) : undefined,
      slashCommand:
        req.body.slashCommand !== undefined ? String(req.body.slashCommand) : undefined,
      category: req.body.category,
      description:
        req.body.description !== undefined ? String(req.body.description) : undefined,
      modes: Array.isArray(req.body.modes) ? req.body.modes : undefined,
      activeMode: req.body.activeMode !== undefined ? String(req.body.activeMode) : undefined,
      instructions:
        req.body.instructions !== undefined ? String(req.body.instructions) : undefined,
      enabledGlobal:
        req.body.enabledGlobal !== undefined ? Boolean(req.body.enabledGlobal) : undefined,
      harnesses: Array.isArray(req.body.harnesses) ? req.body.harnesses : undefined,
    });
    if (!updated) {
      res.status(404).json({ error: "Skill not found" });
      return;
    }
    res.json(updated);
  });

  app.delete("/api/skills/:id", (req, res) => {
    res.json({ ok: db.deleteSharedSkill(req.params.id) });
  });

  app.put("/api/projects/:id/skills/:skillId", (req, res) => {
    const proj = db.getProject(req.params.id);
    const skill = db.getSharedSkill(req.params.skillId);
    if (!proj || !skill) {
      res.status(404).json({ error: "Project or skill not found" });
      return;
    }
    const enabled = Boolean(req.body.enabled);
    const mode = req.body.mode !== undefined ? String(req.body.mode) : undefined;
    db.setProjectSkillState(proj.id, skill.id, enabled, mode);
    res.json(skillHub.listSkills(proj.id));
  });

  app.post("/api/skills/sync", (req, res) => {
    try {
      const projectId =
        typeof req.body.projectId === "string" && req.body.projectId.trim()
          ? req.body.projectId.trim()
          : undefined;
      const project = projectId ? db.getProject(projectId) : null;
      const scope = (req.body.scope as "project" | "global" | "both") || "project";
      const skillIds = Array.isArray(req.body.skillIds)
        ? (req.body.skillIds as string[])
        : undefined;
      const harnesses = Array.isArray(req.body.harnesses)
        ? (req.body.harnesses as HarnessId[])
        : undefined;
      const result = skillHub.syncSkillsToHarnesses({
        project,
        skillIds,
        scope,
        harnesses,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/skills/local", (_req, res) => {
    res.json(skillHub.discoverLocalSkills());
  });

  app.post("/api/skills/import-local", (req, res) => {
    try {
      const filePath = String(req.body.filePath ?? "").trim();
      if (!filePath) {
        res.status(400).json({ error: "filePath가 필요합니다." });
        return;
      }
      res.status(201).json(skillHub.importLocalSkillFile(filePath));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/projects/:id/graphify", (req, res) => {
    const proj = db.getProject(req.params.id);
    if (!proj) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const cached = graphify.loadCachedGraph(proj);
    res.json(cached ?? graphify.buildProjectGraph(proj, true));
  });

  app.post("/api/projects/:id/graphify/build", (req, res) => {
    const proj = db.getProject(req.params.id);
    if (!proj) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    res.json(graphify.buildProjectGraph(proj, true));
  });

  // ---- Trust Pyramid & 4-Stage Harness Engineering Verification ----
  app.get("/api/projects/:id/trust-pyramid", (req, res) => {
    const proj = db.getProject(req.params.id);
    if (!proj) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    res.json(buildTrustPyramidSnapshot(proj));
  });

  app.post("/api/projects/:id/trust-pyramid/verify", (req, res) => {
    const proj = db.getProject(req.params.id);
    if (!proj) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const runDynamicTests = req.body?.runDynamicTests !== false;
    const includeCoreTests = Boolean(req.body?.includeCoreTests);
    res.json(
      buildTrustPyramidSnapshot(proj, {
        runDynamicTests,
        includeCoreTests,
        persistEvidence: true,
      })
    );
  });

  app.post("/api/projects/:id/feature-map/scaffold", (req, res) => {
    const proj = db.getProject(req.params.id);
    if (!proj) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    scaffoldFeatureMap(proj.path, proj.name);
    res.json(buildTrustPyramidSnapshot(proj));
  });

  // ---- Compounding Project Knowledge Journal (4-Part Reflections & Provenance) ----
  app.get("/api/knowledge", (req, res) => {
    const projectId =
      typeof req.query.projectId === "string" && req.query.projectId.trim()
        ? req.query.projectId.trim()
        : undefined;
    const scope =
      req.query.scope === "project" || req.query.scope === "all"
        ? (req.query.scope as "project" | "all")
        : "project_plus_global";
    const harness =
      typeof req.query.harness === "string" &&
      ["hermes", "agy", "claude", "codex"].includes(req.query.harness)
        ? (req.query.harness as HarnessId)
        : undefined;
    const model =
      typeof req.query.model === "string" && req.query.model.trim()
        ? req.query.model.trim()
        : undefined;
    const outcome =
      typeof req.query.outcome === "string" &&
      ["resolved", "failed", "partial", "insight"].includes(req.query.outcome)
        ? (req.query.outcome as KnowledgeOutcome)
        : undefined;
    const query = typeof req.query.q === "string" ? req.query.q : undefined;
    const days = Number(req.query.days ?? 0);
    const sinceMs = Number.isFinite(days) && days > 0 ? Date.now() - days * 86_400_000 : undefined;
    const pinnedOnly = req.query.pinnedOnly === "1" || req.query.pinnedOnly === "true";
    const sort =
      req.query.sort === "oldest" || req.query.sort === "pinned"
        ? (req.query.sort as "oldest" | "pinned")
        : "newest";
    const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 200)));

    const entries = db.listKnowledgeEntries({
      projectId,
      scope,
      harness,
      model,
      outcome,
      query,
      sinceMs,
      pinnedOnly,
      sort,
      limit,
    });
    const stats = db.getKnowledgeStats(projectId, scope);
    const proj = projectId ? db.getProject(projectId) : null;
    const ledgerPath = proj ? knowledge.ledgerPaths(proj.path).markdownPath : null;
    res.json({ entries, stats, ledgerPath });
  });

  app.post("/api/knowledge", (req, res) => {
    try {
      const projectId = String(req.body.projectId || db.listProjects()[0]?.id || "").trim();
      const proj = db.getProject(projectId);
      if (!proj) {
        res.status(400).json({ error: "유효한 프로젝트가 필요합니다." });
        return;
      }
      const title = String(req.body.title ?? "").trim();
      const attempted = String(req.body.attempted ?? "").trim();
      const problem = String(req.body.problem ?? "").trim();
      const resolution = String(req.body.resolution ?? "").trim();
      const whyAndTransfer = String(req.body.whyAndTransfer ?? "").trim();
      if (!title || !attempted) {
        res.status(400).json({ error: "제목과 '1. 무엇을 시도했는지' 항목이 필요합니다." });
        return;
      }
      const harness: HarnessId =
        ["hermes", "agy", "claude", "codex"].includes(String(req.body.harness))
          ? (req.body.harness as HarnessId)
          : "claude";
      const created = db.createKnowledgeEntry({
        projectId: proj.id,
        projectName: proj.name,
        threadId: req.body.threadId ? String(req.body.threadId) : null,
        runId: req.body.runId ? String(req.body.runId) : null,
        harness,
        agentRole: String(req.body.agentRole ?? "수동 기록"),
        model: String(req.body.model ?? "manual"),
        purpose: (req.body.purpose as TaskPurpose) || "code",
        outcome: (req.body.outcome as KnowledgeOutcome) || "resolved",
        title,
        attempted,
        problem: problem || "특이 문제 없음",
        resolution: resolution || "기록 완료",
        whyAndTransfer: whyAndTransfer || "동일 패턴 적용 시 전제 조건을 재확인하세요.",
        tags: Array.isArray(req.body.tags)
          ? req.body.tags.map(String)
          : typeof req.body.tags === "string"
            ? req.body.tags.split(/[,，]/).map((s: string) => s.trim()).filter(Boolean)
            : [],
        filesTouched: Array.isArray(req.body.filesTouched)
          ? req.body.filesTouched.map(String)
          : typeof req.body.filesTouched === "string"
            ? req.body.filesTouched.split(/[,，]/).map((s: string) => s.trim()).filter(Boolean)
            : [],
        pinned: Boolean(req.body.pinned),
        sharedGlobal: Boolean(req.body.sharedGlobal),
        autoCaptured: false,
        extractionMode: "manual",
      });
      knowledge.syncProjectKnowledgeLedger(proj);
      broadcast({
        type: "knowledge_recorded",
        harness: created.harness,
        model: created.model,
        knowledgeEntry: created,
        timestamp: Date.now(),
      });
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put("/api/knowledge/:id", (req, res) => {
    const existing = db.getKnowledgeEntry(req.params.id);
    if (!existing) {
      res.status(404).json({ error: "Knowledge entry not found" });
      return;
    }
    const updated = db.updateKnowledgeEntry(existing.id, {
      title: req.body.title !== undefined ? String(req.body.title) : undefined,
      outcome: req.body.outcome,
      attempted: req.body.attempted !== undefined ? String(req.body.attempted) : undefined,
      problem: req.body.problem !== undefined ? String(req.body.problem) : undefined,
      resolution: req.body.resolution !== undefined ? String(req.body.resolution) : undefined,
      whyAndTransfer:
        req.body.whyAndTransfer !== undefined ? String(req.body.whyAndTransfer) : undefined,
      tags: Array.isArray(req.body.tags) ? req.body.tags.map(String) : undefined,
      filesTouched: Array.isArray(req.body.filesTouched)
        ? req.body.filesTouched.map(String)
        : undefined,
      pinned: req.body.pinned !== undefined ? Boolean(req.body.pinned) : undefined,
      sharedGlobal:
        req.body.sharedGlobal !== undefined ? Boolean(req.body.sharedGlobal) : undefined,
    });
    const proj = db.getProject(existing.projectId);
    if (proj) knowledge.syncProjectKnowledgeLedger(proj);
    res.json(updated);
  });

  app.delete("/api/knowledge/:id", (req, res) => {
    const existing = db.getKnowledgeEntry(req.params.id);
    if (!existing) {
      res.status(404).json({ error: "Knowledge entry not found" });
      return;
    }
    const ok = db.deleteKnowledgeEntry(existing.id);
    const proj = db.getProject(existing.projectId);
    if (proj) knowledge.syncProjectKnowledgeLedger(proj);
    res.json({ ok });
  });

  app.post("/api/knowledge/:id/distill", async (req, res) => {
    try {
      const result = await knowledge.distillWithHermes(req.params.id);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/projects/:id/knowledge/backfill", (req, res) => {
    const proj = db.getProject(req.params.id);
    if (!proj) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    res.json(knowledge.backfillFromRuns(proj.id));
  });

  app.post("/api/projects/:id/knowledge/sync", (req, res) => {
    const proj = db.getProject(req.params.id);
    if (!proj) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    res.json(knowledge.syncProjectKnowledgeLedger(proj));
  });

  app.get("/api/projects/:id/knowledge/preview-prompt", (req, res) => {
    const proj = db.getProject(req.params.id);
    if (!proj) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const samplePrompt = typeof req.query.q === "string" ? req.query.q : "";
    res.json(knowledge.buildInjectionPrompt(proj.id, samplePrompt));
  });

  // ---- Home Activity Heatmap & Persistent TODO Manager ----
  app.get("/api/home/activity", (req, res) => {
    const days = clampFiniteNumber(req.query.days, 365, 30, 371);
    const projectId =
      typeof req.query.projectId === "string" && req.query.projectId.trim()
        ? req.query.projectId.trim()
        : undefined;
    const force = req.query.refresh === "1";
    res.json(telemetry.getActivityHeatmap(days, { projectId, force }));
  });

  app.get("/api/todos", (req, res) => {
    const projectId =
      typeof req.query.projectId === "string" && req.query.projectId.trim()
        ? req.query.projectId.trim()
        : undefined;
    const scope = req.query.scope === "all" ? "all" : "project";
    const dueDate =
      typeof req.query.dueDate === "string" && req.query.dueDate.trim()
        ? req.query.dueDate.trim()
        : undefined;
    const completed =
      req.query.completed === "true" || req.query.completed === "1"
        ? true
        : req.query.completed === "false" || req.query.completed === "0"
          ? false
          : undefined;
    res.json(db.listTodos({ projectId, scope, dueDate, completed }));
  });

  app.post("/api/todos", (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const title = String(body.title ?? "").trim();
      if (!title) {
        res.status(400).json({ error: "TODO 제목이 필요합니다." });
        return;
      }
      const created = db.createTodo({
        projectId:
          typeof body.projectId === "string" && body.projectId.trim()
            ? body.projectId.trim()
            : null,
        title,
        notes: typeof body.notes === "string" ? body.notes : "",
        dueDate: typeof body.dueDate === "string" ? body.dueDate : null,
        priority: body.priority,
        linkedHarness:
          typeof body.linkedHarness === "string" && VALID_HARNESSES.has(body.linkedHarness as HarnessId)
            ? (body.linkedHarness as HarnessId)
            : null,
      });
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch("/api/todos/:id", (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const updated = db.updateTodo(req.params.id, {
      projectId:
        body.projectId !== undefined
          ? typeof body.projectId === "string" && body.projectId.trim()
            ? body.projectId.trim()
            : null
          : undefined,
      title: body.title !== undefined ? String(body.title) : undefined,
      notes: body.notes !== undefined ? String(body.notes) : undefined,
      dueDate: body.dueDate !== undefined ? (body.dueDate === null ? null : String(body.dueDate)) : undefined,
      priority: body.priority,
      completed: body.completed !== undefined ? Boolean(body.completed) : undefined,
      linkedTaskId:
        body.linkedTaskId !== undefined
          ? body.linkedTaskId
            ? String(body.linkedTaskId)
            : null
          : undefined,
      linkedHarness: body.linkedHarness,
    });
    if (!updated) {
      res.status(404).json({ error: "Todo not found" });
      return;
    }
    res.json(updated);
  });

  app.delete("/api/todos/:id", (req, res) => {
    res.json({ ok: db.deleteTodo(req.params.id) });
  });

  app.post("/api/todos/:id/send-to-task", (req, res) => {
    const todo = db.getTodo(req.params.id);
    if (!todo) {
      res.status(404).json({ error: "Todo not found" });
      return;
    }
    const pid = todo.projectId || db.listProjects()[0]?.id;
    if (!pid) {
      res.status(400).json({ error: "프로젝트가 필요합니다." });
      return;
    }
    if (todo.linkedTaskId) {
      const existingTask = db.getTask(todo.linkedTaskId);
      if (existingTask) {
        res.json({ todo, task: existingTask, alreadyLinked: true });
        return;
      }
    }
    const task = db.createTask({
      projectId: pid,
      title: todo.title,
      description: todo.notes || (todo.dueDate ? `Due date: ${todo.dueDate}` : "Created from Home TODO"),
      priority: todo.priority,
      purpose: "code",
      harness: todo.linkedHarness ?? undefined,
      status: todo.completed ? "done" : "backlog",
    });
    const updatedTodo = db.updateTodo(todo.id, { linkedTaskId: task.id }) ?? todo;
    res.status(201).json({ todo: updatedTodo, task, alreadyLinked: false });
  });

  // ---- Telemetry & Unified Sessions ----
  app.get("/api/telemetry/overview", (req, res) => {
    const days = Math.min(90, Math.max(1, Number(req.query.days ?? 14)));
    const force = req.query.refresh === "1";
    res.json(telemetry.getOverview(days, force));
  });

  app.get("/api/runs", (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 60)));
    res.json(db.listRuns(limit));
  });

  app.get("/api/sessions", (req, res) => {
    const harness =
      typeof req.query.harness === "string" &&
      ["claude", "hermes", "agy", "codex"].includes(req.query.harness)
        ? (req.query.harness as HarnessId)
        : undefined;
    const query = typeof req.query.q === "string" ? req.query.q : undefined;
    const scope =
      req.query.scope === "main" || req.query.scope === "sub"
        ? (req.query.scope as "main" | "sub")
        : "all";
    const parentId = typeof req.query.parentId === "string" ? req.query.parentId : undefined;
    res.json(telemetry.listUnifiedSessions({ harness, query, scope, parentId }));
  });

  app.get("/api/sessions/dismissed-count", (_req, res) => {
    res.json({ count: db.getDismissedSessionCount() });
  });

  app.post("/api/sessions/restore-dismissed", (_req, res) => {
    const restored = db.restoreDismissedSessions();
    telemetry.invalidateCache();
    res.json({ ok: true, restored });
  });

  app.delete("/api/sessions", (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const items = Array.isArray(body.items)
      ? (body.items as Array<{ source: string; id: string }>)
      : typeof body.source === "string" && typeof body.id === "string"
        ? [{ source: body.source, id: body.id }]
        : typeof req.query.source === "string" && typeof req.query.id === "string"
          ? [{ source: String(req.query.source), id: String(req.query.id) }]
          : [];

    if (items.length === 0) {
      res.status(400).json({ error: "삭제할 세션의 source와 id가 필요합니다." });
      return;
    }

    const deleteNativeFile = Boolean(body.deleteNativeFile ?? req.query.deleteNativeFile === "1");
    const validSources = new Set([
      "orchestrator",
      "claude-jsonl",
      "hermes-db",
      "agy-db",
      "codex-jsonl",
    ]);

    const results = items
      .filter((it) => validSources.has(it.source) && Boolean(it.id))
      .map((it) => {
        if (it.source === "orchestrator") {
          runner.cancelThread(it.id);
          for (const child of db.listDescendantThreads(it.id)) {
            runner.cancelThread(child.id);
          }
        }
        return {
          source: it.source,
          id: it.id,
          ...telemetry.deleteSession(
            it.source as "orchestrator" | "claude-jsonl" | "hermes-db" | "agy-db" | "codex-jsonl",
            it.id,
            { deleteNativeFile }
          ),
        };
      });

    res.json({
      ok: results.some((r) => r.ok),
      deletedCount: results.filter((r) => r.ok).length,
      results,
    });
  });

  app.get("/api/sessions/inspect", (req, res) => {
    const source = String(req.query.source || "") as
      | "orchestrator"
      | "claude-jsonl"
      | "hermes-db"
      | "agy-db"
      | "codex-jsonl";
    const id = String(req.query.id || "");
    if (!source || !id) {
      res.status(400).json({ error: "source와 id가 필요합니다." });
      return;
    }
    const detail = inspector.inspect(source, id);
    if (!detail) {
      res.status(404).json({ error: "세션 상세 내용을 찾을 수 없습니다." });
      return;
    }
    res.json(detail);
  });

  // ---- App Settings ----
  app.get("/api/settings", (_req, res) => {
    res.json({
      settings: db.getAppSettings(),
      dbPath: db.dbPath,
    });
  });

  app.put("/api/settings", (req, res) => {
    const updated = db.updateAppSettings(req.body ?? {});
    res.json({ settings: updated, dbPath: db.dbPath });
  });

  app.post("/api/settings/reset", (_req, res) => {
    const reset = db.resetAppSettings();
    res.json({ settings: reset, dbPath: db.dbPath });
  });

  app.post("/api/sessions/import", (req, res) => {
    try {
      const { nativeId, harness, title, cwd, preview, targetHarness } = req.body;
      let project =
        db.listProjects().find((p) => cwd && path.resolve(p.path) === path.resolve(cwd)) ??
        db.listProjects()[0];
      if (!project && cwd && fs.existsSync(cwd)) {
        project = db.createProject({ name: path.basename(cwd), path: cwd });
      }
      if (!project) {
        res.status(400).json({ error: "프로젝트를 먼저 생성하세요." });
        return;
      }

      const activeHarness: HarnessId = targetHarness || harness || "hermes";
      const thread = db.createThread({
        projectId: project.id,
        title: title ? `[가져옴] ${String(title).slice(0, 50)}` : `Imported ${harness} session`,
        activeHarness,
        activeModel: router.defaultModelForHarness(activeHarness),
        claudeSessionId: harness === "claude" ? nativeId : null,
        hermesSessionId: harness === "hermes" ? nativeId : null,
        agyConversationId: harness === "agy" ? nativeId : null,
        codexThreadId: harness === "codex" ? nativeId : null,
        sharedContext: {
          goal: String(title || preview || ""),
          compressedSummary: `Imported from native ${harness} session (${nativeId}). Preview: ${String(preview || "")}`,
          lastUpdatedBy: harness,
          lastUpdatedAt: Date.now(),
        },
      });

      db.createMessage({
        threadId: thread.id,
        role: "system",
        harness: harness as HarnessId,
        model: null,
        content: `네이티브 **${String(harness).toUpperCase()}** 세션(\`${nativeId}\`)을 Braid 통합 스레드로 연결했습니다.\n\n> ${String(preview || "기존 세션 컨텍스트 유지")}\n\n동일 하네스로 이어서 작업하거나 상단 핸드오프 버튼으로 **Hermes · AGY · Claude · Codex** 간 문맥을 압축해 전환할 수 있습니다.`,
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

      res.status(201).json(thread);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Connectors / MCP Hub ----
  app.get("/api/connectors", async (_req, res) => {
    const [registry, native] = await Promise.all([
      Promise.resolve(db.listMcpServers()),
      connectors.inspectNativeConnectors(),
    ]);
    res.json({ registry, native });
  });

  app.post("/api/connectors/mcp", (req, res) => {
    try {
      if (!req.body.name) {
        res.status(400).json({ error: "MCP 서버 이름이 필요합니다." });
        return;
      }
      const saved = db.upsertMcpServer({
        name: String(req.body.name),
        transport: req.body.transport || "stdio",
        command: req.body.command || null,
        args: Array.isArray(req.body.args)
          ? req.body.args
          : typeof req.body.args === "string"
            ? req.body.args.split(/\s+/).filter(Boolean)
            : [],
        url: req.body.url || null,
        envKeys: Array.isArray(req.body.envKeys) ? req.body.envKeys : [],
        enabledClaude: req.body.enabledClaude !== false,
        enabledHermes: req.body.enabledHermes !== false,
        enabledAgy: req.body.enabledAgy !== false,
        enabledCodex: req.body.enabledCodex !== false,
        description: String(req.body.description ?? ""),
      });
      res.status(201).json(saved);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete("/api/connectors/mcp/:id", (req, res) => {
    res.json({ ok: db.deleteMcpServer(req.params.id) });
  });

  app.post("/api/connectors/mcp/:id/sync", async (req, res) => {
    const serverEntry = db.listMcpServers().find((m) => m.id === req.params.id);
    if (!serverEntry) {
      res.status(404).json({ error: "MCP entry not found" });
      return;
    }
    const targets: HarnessId[] = Array.isArray(req.body.targets)
      ? req.body.targets
      : ([
          serverEntry.enabledClaude ? "claude" : null,
          serverEntry.enabledHermes ? "hermes" : null,
          serverEntry.enabledAgy ? "agy" : null,
          serverEntry.enabledCodex ? "codex" : null,
        ].filter(Boolean) as HarnessId[]);

    const results: Record<string, { ok: boolean; output: string }> = {};
    for (const t of targets) {
      results[t] = await connectors.syncServerToHarness(serverEntry, t);
    }
    res.json({ results });
  });

  // ---- Shared Memory ----
  app.get("/api/memory", (req, res) => {
    const projectId = typeof req.query.projectId === "string" ? req.query.projectId : undefined;
    res.json(db.listSharedMemory(projectId, 100));
  });

  app.post("/api/memory", (req, res) => {
    if (!req.body.key || !req.body.value) {
      res.status(400).json({ error: "key와 value가 필요합니다." });
      return;
    }
    res.status(201).json(db.saveSharedMemory(req.body));
  });

  app.delete("/api/memory/:id", (req, res) => {
    res.json({ ok: db.deleteSharedMemory(req.params.id) });
  });

  // ---- Update check (GitHub latest release vs running version) ----
  app.get("/api/update", async (req, res) => {
    if (!db.getAppSettings().checkForUpdates && req.query.refresh !== "1") {
      res.json({ currentVersion: getAppVersion(), disabled: true });
      return;
    }
    res.json(await updates.check(req.query.refresh === "1"));
  });

  // ---- Serve Built Frontend (Production / Standalone mode) ----
  const webDist = getWebDir();
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get("/{*splat}", (req, res, next) => {
      if (req.path.startsWith("/api") || req.path.startsWith("/ws")) {
        next();
        return;
      }
      res.sendFile(path.join(webDist, "index.html"));
    });
  }

  return { app, server, db, router, handoff, scheduler, telemetry, runner, quotas };
}

/**
 * Starts Braid on 127.0.0.1:<port> and warms the native-log caches. Used by `npm start`
 * and by the standalone executable.
 */
export function startBraidServer(port = Number(process.env.PORT || 4310)): Promise<http.Server> {
  const { server, telemetry, quotas } = createBraidServer();
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      console.log(`\n🚀 Braid ${getAppVersion()} running at http://127.0.0.1:${port}`);
      console.log(`   WebSocket stream: ws://127.0.0.1:${port}/ws\n`);
      // Warm the native-log caches right after startup, so the first page load does not
      // wait on a cold scan of ~/.claude and ~/.codex session logs.
      setImmediate(() => {
        try {
          telemetry.getOverview(14);
        } catch {
          // the API recomputes on demand
        }
        void quotas.getSnapshot().catch(() => undefined);
      });
      resolve(server);
    });
  });
}

// Start HTTP server if executed directly (import.meta.url is absent in the bundled executable)
const isMain =
  typeof import.meta.url === "string" &&
  !!process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));
if (isMain) {
  void startBraidServer();
}
