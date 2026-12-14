import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { OrchestratorDB } from "../server/db.js";
import { AdapterRegistry } from "../server/adapters/index.js";
import {
  SmartRouter,
  classifyPromptPurpose,
  estimateCostUsd,
} from "../server/services/router.js";
import { HandoffService } from "../server/services/handoff.js";
import {
  computeNextCronRun,
  computeNextIntervalRun,
  validateCronExpr,
} from "../server/services/scheduler.js";
import { handleRpcMessage } from "../server/mcp-bridge.js";
import { createBraidServer } from "../server/index.js";
import { runArchitectureLint } from "../server/services/arch-lint.js";
import { verifyFeatureMap, scaffoldFeatureMap } from "../server/services/feature-map.js";
import { runFormalVerification } from "../server/services/formal-verify.js";
import {
  KnowledgeJournalService,
  parseStructuredKnowledgeBlock,
} from "../server/services/knowledge.js";
import {
  formatNumber,
  formatTokens,
  formatUsd,
  formatUsdFixed,
} from "../web/src/lib/format.js";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "braid-test-"));
}

test("DB seeds default project, routing rules, budget policies (including codex), pipelines, and MCP bridge", () => {
  const dir = makeTempDir();
  try {
    const db = new OrchestratorDB(dir);
    assert.ok(db.listProjects().length >= 1);
    assert.equal(db.listRoutingRules().length, 7);
    assert.equal(db.listBudgetPolicies().length, 5);
    assert.ok(db.listBudgetPolicies().some((b) => b.scope === "codex"));
    assert.ok(db.listPipelines().length >= 3);
    assert.ok(db.listMcpServers().some((m) => m.name === "braid-bridge"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Number formatters apply 3-digit comma separators consistently across integers, tokens, and USD", () => {
  assert.equal(formatNumber(1234567), "1,234,567");
  assert.equal(formatTokens(950), "950");
  assert.equal(formatTokens(1250000), "1.25M");
  assert.equal(formatTokens(13328310000), "13,328.31M");
  assert.equal(formatUsd(23347.95), "$23,347.95");
  assert.equal(formatUsdFixed(1234.5), "$1,234.50");
});

test("SmartRouter classifies purposes and computes $0 local Hermes savings vs Claude Sonnet", async () => {
  const dir = makeTempDir();
  try {
    const db = new OrchestratorDB(dir);
    const adapters = new AdapterRegistry();
    const router = new SmartRouter(db, adapters);

    assert.equal(classifyPromptPurpose("이 로그 파일을 요약하고 정리해줘").purpose, "summarize");
    assert.equal(classifyPromptPurpose("프로젝트에서 인증 관련 파일 위치 찾아줘").purpose, "explore");
    assert.equal(classifyPromptPurpose("메모리 누수 크래시 원인 분석해줘").purpose, "deep-debug");
    assert.equal(classifyPromptPurpose("매일 정기 헬스체크 모니터링").purpose, "monitor");
    // A coding request that mentions cron is not a monitoring job (benchmark T1).
    assert.equal(
      classifyPromptPurpose("Bug report: the cron expression `0 9 1 * 1` only fires on Mondays. Fix the cron evaluation.").purpose,
      "code"
    );
    assert.equal(classifyPromptPurpose("cron 표현식 파서 버그 고쳐줘").purpose, "code");
    // "do not edit" and a quoted commit title do not make a review a coding task (benchmark T3).
    assert.equal(
      classifyPromptPurpose('Review the latest commit (HEAD, "refactor: simplify input sanitizing") and note what each hunk changes. Do not edit any files.').purpose,
      "review"
    );
    assert.equal(classifyPromptPurpose("수정 사항 검토해줘").purpose, "review");
    assert.equal(classifyPromptPurpose("Run the health check every hour").purpose, "monitor");

    const localCost = estimateCostUsd("hermes", "qwen4-35b", {
      inputTokens: 100_000,
      outputTokens: 10_000,
      cacheReadTokens: 0,
    });
    assert.equal(localCost.actualUsd, 0);
    assert.ok(localCost.baselineUsd > 0.4);
    assert.equal(localCost.savedUsd, localCost.baselineUsd);

    const route = await router.resolveRoute({
      prompt: "대용량 로그를 요약해줘",
      explicitHarness: "auto",
    });
    assert.equal(route.purpose, "summarize");
    assert.equal(route.estimatedSavingsPct, 100);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Classifier: bug reports about schedules/cron are code, conditional alerts stay monitor", async () => {
  // The benchmark T1 prompt (step 1 of 2) that default routing once sent to the $0.10 monitor rule.
  const t1 = fs.readFileSync(path.join(import.meta.dirname, "../docs/benchmark-runs/prompts/t1.phase1.txt"), "utf8");
  assert.equal(classifyPromptPurpose(t1).purpose, "code");
  // No "fix" verb, but it describes broken behaviour of a schedule: still a code change.
  assert.equal(classifyPromptPurpose("The daily backup cron job never fires on Sundays. Schedule is `0 2 * * 0`.").purpose, "code");
  assert.equal(classifyPromptPurpose("The nightly schedule only runs on the 1st even though the cron says every Monday").purpose, "code");
  assert.equal(classifyPromptPurpose("The hourly status check is broken after the upgrade").purpose, "code");
  assert.equal(classifyPromptPurpose("매일 실행되는 스케줄이 월요일에 실행되지 않아").purpose, "code");
  assert.equal(classifyPromptPurpose("매주 도는 cron 스케줄 버그 좀 봐줘").purpose, "code");
  // Periodic jobs that only mention a failure as a condition are still monitoring.
  assert.equal(classifyPromptPurpose("Every morning check the backup job and alert me if it doesn't run").purpose, "monitor");
  assert.equal(classifyPromptPurpose("Monitor the API hourly and notify me when the health check fails to respond").purpose, "monitor");
  assert.equal(classifyPromptPurpose("매일 정기 헬스체크 모니터링").purpose, "monitor");
});

test("Budget caps: an explicitly chosen engine does not inherit a cap set for another engine", async () => {
  const dir = makeTempDir();
  try {
    const db = new OrchestratorDB(dir);
    // Every engine counts as installed so no fallback changes the harness under test.
    const adapters = { isInstalled: async () => true } as unknown as AdapterRegistry;
    const router = new SmartRouter(db, adapters);
    const monitor = db.listRoutingRules().find((r) => r.purpose === "monitor")!;
    db.upsertRoutingRule({ ...monitor, primaryHarness: "hermes", maxBudgetUsd: 0.1 });
    const prompt = "Run the health check every hour";

    // Auto routing: the rule's own engine, the rule's cap, named by its source.
    const auto = await router.resolveRoute({ prompt, explicitHarness: "auto" });
    assert.equal(auto.purpose, "monitor");
    assert.equal(auto.harness, "hermes");
    assert.equal(auto.maxBudgetUsd, 0.1);
    assert.equal(auto.budgetSource, '라우팅 규칙 "monitor"');

    // The user picked Claude: the Hermes-sized $0.10 cap does not follow (benchmark T1).
    const claude = await router.resolveRoute({ prompt, explicitHarness: "claude" });
    assert.equal(claude.harness, "claude");
    assert.equal(claude.maxBudgetUsd, 0);
    assert.equal(claude.budgetSource, undefined);

    // The explicit engine is the rule's own engine: the cap was set for it and stays.
    const sameEngine = await router.resolveRoute({ prompt, explicitHarness: "hermes" });
    assert.equal(sameEngine.maxBudgetUsd, 0.1);

    // A cap on a role the user picked stays even on another engine: they chose its settings.
    const proj = db.listProjects()[0]!;
    const role = db.createProjectRole({
      projectId: proj.id,
      name: "야간 점검",
      purpose: "monitor",
      harness: "hermes",
      model: "qwen4-35b",
      maxBudgetUsd: 0.25,
    });
    const pinned = await router.resolveRoute({ prompt, roleId: role.id, explicitHarness: "claude" });
    assert.equal(pinned.maxBudgetUsd, 0.25);
    assert.equal(pinned.budgetSource, '프로젝트 역할 "야간 점검"');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A Claude run stopped by --max-budget-usd names the cap and the rule that set it", async () => {
  const { ClaudeAdapter, budgetStopMessage } = await import("../server/adapters/claude.js");
  const dir = makeTempDir();
  fs.writeFileSync(
    path.join(dir, "claude"),
    `#!/bin/sh
echo '{"type":"result","subtype":"error_max_budget_usd","is_error":true,"total_cost_usd":0.1155587,"session_id":"s1"}'
`,
    { mode: 0o755 }
  );
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${oldPath ?? ""}`;
  try {
    const res = await new ClaudeAdapter().run({
      prompt: "fix it",
      cwd: dir,
      maxBudgetUsd: 0.1,
      budgetSource: '라우팅 규칙 "monitor"',
      onEvent: () => {},
    } as Parameters<InstanceType<typeof ClaudeAdapter>["run"]>[0]);
    const err = res.error ?? "";
    assert.doesNotMatch(err, /Claude execution error/);
    assert.match(err, /라우팅 규칙 "monitor"의 1회 비용 상한\(\$0\.1, --max-budget-usd\)/);
    assert.match(err, /사용: \$0\.1156/);
  } finally {
    process.env.PATH = oldPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // Without a known cap or source the message still says it was the budget cap.
  assert.match(budgetStopMessage(undefined, undefined, null), /비용 상한\(설정된 값, --max-budget-usd\)/);
});

test("HandoffService compresses prior thread context into a compact structured packet", async () => {
  const dir = makeTempDir();
  try {
    const db = new OrchestratorDB(dir);
    const adapters = new AdapterRegistry();
    const handoff = new HandoffService(db, adapters);
    const proj = db.listProjects()[0];
    const thread = db.createThread({
      projectId: proj.id,
      title: "Handoff Test",
      activeHarness: "hermes",
    });

    const bigLog = "Found module A, B, C in server/. ".repeat(220);
    db.createMessage({
      threadId: thread.id,
      role: "user",
      harness: null,
      model: null,
      content: "서버 라우팅 구조를 파악하고 인증 미들웨어를 개선해줘",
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
    db.createMessage({
      threadId: thread.id,
      role: "assistant",
      harness: "hermes",
      model: "qwen4-35b",
      content: bigLog,
      thinking: null,
      toolCalls: [{ id: "tc1", name: "grep", status: "done" }],
      handoffMeta: null,
      inputTokens: 3000,
      outputTokens: 1500,
      cacheReadTokens: 0,
      costUsd: 0,
      durationMs: 420,
      status: "done",
    });

    // The last reply holds review notes the next agent must see in full.
    const notes = `Review notes. ${"Hunk 1 swaps the clamp order; ".repeat(40)}FINDING-3: off-by-one in the day-of-week range.`;
    db.createMessage({
      threadId: thread.id,
      role: "assistant",
      harness: "hermes",
      model: "qwen4-35b",
      content: notes,
      thinking: null,
      toolCalls: [],
      handoffMeta: null,
      inputTokens: 1000,
      outputTokens: 400,
      cacheReadTokens: 0,
      costUsd: 0,
      durationMs: 300,
      status: "done",
    });

    const meta = await handoff.buildHandoffPacket({
      threadId: thread.id,
      projectPath: proj.path,
      fromHarness: "hermes",
      toHarness: "claude",
      useHermesCompressor: false,
    });

    assert.equal(meta.fromHarness, "hermes");
    assert.equal(meta.toHarness, "claude");
    assert.ok(meta.compressedTokens < meta.rawEstimatedTokens, "older long output is still distilled");
    assert.ok(meta.tokensSaved > 0);
    assert.ok(meta.packet.includes("HERMES → CLAUDE"));
    assert.ok(meta.packet.includes(notes), "the last reply is passed on whole");
    assert.ok(!meta.packet.includes(bigLog), "older replies are shortened");
    assert.ok(meta.packet.includes("서버 라우팅 구조를 파악하고 인증 미들웨어를 개선해줘"), "the goal is kept");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Cron parser validates expressions and computes accurate next execution times", () => {
  assert.equal(validateCronExpr("0 9 * * *"), true);
  assert.equal(validateCronExpr("*/15 8-18 * * 1-5"), true);
  assert.equal(validateCronExpr("bad cron"), false);

  const base = new Date("2026-12-13T08:10:00").getTime();
  const next = computeNextCronRun("0 9 * * *", base);
  assert.ok(next !== null);
  const d = new Date(next!);
  assert.equal(d.getHours(), 9);
  assert.equal(d.getMinutes(), 0);
});

test("MCP Bridge handles initialize, tools/list, and shared-memory/budget tool calls", async () => {
  const initReply = await handleRpcMessage(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
  );
  assert.equal((initReply?.result as { serverInfo?: { name?: string } })?.serverInfo?.name, "braid-bridge");

  const listReply = await handleRpcMessage(
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })
  );
  const tools = (listReply?.result as { tools: Array<{ name: string }> }).tools;
  assert.ok(tools.some((t) => t.name === "braid_delegate"));
  assert.ok(tools.some((t) => t.name === "braid_budget_status"));

  const budgetReply = await handleRpcMessage(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "braid_budget_status", arguments: {} },
    })
  );
  assert.ok(budgetReply?.result);
});

test("Rolling 5-hour interval scheduler respects active window hours and never drifts at midnight", () => {
  // 22:00 + 302m = 03:02 next day -> without active window stays at 03:02
  const start22 = new Date("2026-12-13T22:00:00").getTime();
  const rawNext = computeNextIntervalRun(302, start22, null, null);
  assert.equal(rawNext - start22, 302 * 60_000);
  const rawDate = new Date(rawNext);
  assert.equal(rawDate.getHours(), 3);
  assert.equal(rawDate.getMinutes(), 2);

  // With 07:00~23:00 active window -> clamps 03:02 to 07:00
  const clampedNext = computeNextIntervalRun(302, start22, "07:00", "23:00");
  const clampedDate = new Date(clampedNext);
  assert.equal(clampedDate.getHours(), 7);
  assert.equal(clampedDate.getMinutes(), 0);
});

test("5-hour renewal presets API and real Webhook scheduled message delivery work end-to-end", async () => {
  const dir = makeTempDir();
  const { server, scheduler, runner, db } = createBraidServer({
    dataDir: dir,
    startScheduler: false,
  });

  const receivedPayloads: Array<Record<string, unknown>> = [];
  const mockWebhook = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      receivedPayloads.push(JSON.parse(body));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ received: true }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  await new Promise<void>((resolve) => mockWebhook.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const webhookPort = (mockWebhook.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const projects = db.listProjects();
    // 1. Test 1-click 5-hour renewal preset (all 3 quota harnesses: Claude + AGY + Codex)
    const presetRes = await fetch(`${base}/api/schedules/presets/five-hour`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: projects[0].id,
        target: "all",
        intervalMinutes: 302,
        activeWindowStart: "07:00",
        activeWindowEnd: "23:00",
        runImmediately: false,
      }),
    });
    assert.equal(presetRes.status, 201);
    const presetBody = (await presetRes.json()) as {
      created: Array<{ harness: string; model: string; intervalMinutes: number; minimalTokenMode: boolean; isWindowRenewal: boolean }>;
    };
    assert.equal(presetBody.created.length, 3);
    assert.equal(presetBody.created[0].harness, "claude");
    assert.equal(presetBody.created[0].model, "haiku");
    assert.equal(presetBody.created[0].intervalMinutes, 302);
    assert.equal(presetBody.created[0].minimalTokenMode, true);
    assert.equal(presetBody.created[1].harness, "agy");
    assert.equal(presetBody.created[1].model, "flash");
    assert.equal(presetBody.created[2].harness, "codex");
    assert.equal(presetBody.created[2].model, "codex-mini-latest");

    // 2. Test custom destination scheduled message (Webhook) real execution + audit log
    const webhookSch = db.createSchedule({
      projectId: projects[0].id,
      name: "Webhook 5h Ping",
      scheduleType: "interval",
      intervalMinutes: 302,
      targetType: "webhook",
      targetId: `http://127.0.0.1:${webhookPort}/hook`,
      prompt: "5시간 제한 리뉴얼 체크인",
      isWindowRenewal: true,
      nextRunAt: Date.now() + 302 * 60_000,
    });

    const result = await runner.runSchedule(webhookSch.id);
    assert.equal(result.ok, true);
    assert.equal(receivedPayloads.length, 1);
    assert.equal(receivedPayloads[0].message, "5시간 제한 리뉴얼 체크인");

    const logsRes = await fetch(`${base}/api/schedules/logs?scheduleId=${webhookSch.id}`);
    assert.equal(logsRes.status, 200);
    const logs = (await logsRes.json()) as Array<{ status: string; targetType: string }>;
    assert.equal(logs.length, 1);
    assert.equal(logs[0].status, "done");
    assert.equal(logs[0].targetType, "webhook");

    const targetsRes = await fetch(`${base}/api/schedules/targets`);
    assert.equal(targetsRes.status, 200);
    const targetsData = (await targetsRes.json()) as { harnesses: unknown[] };
    assert.equal(targetsData.harnesses.length, 4);
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => mockWebhook.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Sub-session lifecycle: spawn child under parent, inherit context, list, merge back to parent, and filter sessions", async () => {
  const dir = makeTempDir();
  const { server, scheduler, db } = createBraidServer({ dataDir: dir, startScheduler: false });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const project = db.listProjects()[0];
    const parent = db.createThread({
      projectId: project.id,
      title: "메인 아키텍처 스레드",
      activeHarness: "claude",
      sharedContext: { goal: "결제 모듈 리팩터링" },
    });
    db.createMessage({
      threadId: parent.id,
      role: "user",
      harness: null,
      model: null,
      content: "결제 모듈의 의존성과 테스트 범위를 조사해줘",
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

    // 1. Spawn a Hermes sub-session inheriting parent context (without invoking live CLI)
    const spawnRes = await fetch(`${base}/api/threads/${parent.id}/subsessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        role: "코드 탐색",
        harness: "hermes",
        model: "qwen4-35b",
        prompt: "",
        inheritParentContext: true,
        runImmediately: false,
      }),
    });
    assert.equal(spawnRes.status, 201);
    const { subSession } = (await spawnRes.json()) as {
      subSession: { id: string; parentThreadId: string; subagentRole: string };
    };
    assert.equal(subSession.parentThreadId, parent.id);
    assert.equal(subSession.subagentRole, "코드 탐색");

    // Verify inherited handoff message exists in sub-session
    const subDetailRes = await fetch(`${base}/api/threads/${subSession.id}`);
    const subDetail = (await subDetailRes.json()) as {
      parentThread: { id: string } | null;
      messages: Array<{ role: string }>;
    };
    assert.equal(subDetail.parentThread?.id, parent.id);
    assert.ok(subDetail.messages.some((m) => m.role === "handoff"));

    // Simulate sub-session finding
    db.createMessage({
      threadId: subSession.id,
      role: "assistant",
      harness: "hermes",
      model: "qwen4-35b",
      content: "결제 모듈 핵심 파일 3개(billing.ts, webhook.ts, retry.ts) 파악 완료.",
      thinking: null,
      toolCalls: [],
      handoffMeta: null,
      inputTokens: 800,
      outputTokens: 120,
      cacheReadTokens: 0,
      costUsd: 0,
      durationMs: 320,
      status: "done",
    });

    // 2. List sub-sessions via parent endpoint & unified sessions filter
    const listRes = await fetch(`${base}/api/threads/${parent.id}/subsessions`);
    const subs = (await listRes.json()) as Array<{ id: string }>;
    assert.equal(subs.length, 1);
    assert.equal(subs[0].id, subSession.id);

    const unifiedSubsRes = await fetch(`${base}/api/sessions?parentId=${parent.id}`);
    const unifiedSubs = (await unifiedSubsRes.json()) as Array<{ id: string; isSubSession: boolean }>;
    assert.equal(unifiedSubs.length, 1);
    assert.equal(unifiedSubs[0].isSubSession, true);

    // 3. Merge sub-session back into parent thread
    const mergeRes = await fetch(`${base}/api/threads/${subSession.id}/merge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ useHermesCompressor: false }),
    });
    assert.equal(mergeRes.status, 200);
    const mergeBody = (await mergeRes.json()) as {
      parentThreadId: string;
      subSession: { mergedIntoParentAt: number | null };
    };
    assert.equal(mergeBody.parentThreadId, parent.id);
    assert.ok(mergeBody.subSession.mergedIntoParentAt !== null);

    // Parent thread should now contain the merged handoff card
    const parentMsgs = db.listMessages(parent.id);
    assert.ok(parentMsgs.some((m) => m.role === "handoff"));
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("HTTP API end-to-end endpoints work cleanly", async () => {
  const dir = makeTempDir();
  const { server, scheduler } = createBraidServer({ dataDir: dir, startScheduler: false });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      harnesses: Array<{ id: string; models: string[]; modelOptions?: Array<{ id: string; label: string }> }>;
    };
    assert.equal(health.ok, true);
    assert.equal(health.harnesses.length, 4);
    for (const h of health.harnesses) {
      assert.ok(h.models.length >= 2, `Expected discovered models for ${h.id}`);
      assert.ok(Array.isArray(h.modelOptions) && h.modelOptions.length >= 2, `Expected modelOptions for ${h.id}`);
    }

    const projRes = await fetch(`${base}/api/projects`);
    const projects = (await projRes.json()) as Array<{ id: string }>;
    assert.ok(projects.length >= 1);

    const thrRes = await fetch(`${base}/api/threads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: projects[0].id, title: "API Integration Thread" }),
    });
    assert.equal(thrRes.status, 201);
    const thr = (await thrRes.json()) as { id: string };

    const routeRes = await fetch(`${base}/api/routing/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "이 파일 구조를 탐색해서 정리해줘", harness: "auto" }),
    });
    assert.equal(routeRes.status, 200);
    const decision = (await routeRes.json()) as { purpose: string; harness: string };
    assert.equal(decision.purpose, "explore");

    const schRes = await fetch(`${base}/api/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: projects[0].id,
        name: "Daily Health",
        scheduleType: "cron",
        cronExpr: "0 9 * * *",
        harness: "hermes",
        prompt: "Check repo",
      }),
    });
    assert.equal(schRes.status, 201);

    const telRes = await fetch(`${base}/api/telemetry/overview?days=7`);
    assert.equal(telRes.status, 200);

    const sessRes = await fetch(`${base}/api/sessions`);
    assert.equal(sessRes.status, 200);
    assert.ok(Array.isArray(await sessRes.json()));

    const delRes = await fetch(`${base}/api/threads/${thr.id}`, { method: "DELETE" });
    assert.equal(delRes.status, 200);
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Session deliverable inspector API extracts goal, final output, files, commands, tool breakdown, turns, and sub-sessions", async () => {
  const dir = makeTempDir();
  const { server, scheduler, db } = createBraidServer({ dataDir: dir, startScheduler: false });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const project = db.listProjects()[0];
    const parent = db.createThread({
      projectId: project.id,
      title: "결제 모듈 리팩터링",
      activeHarness: "claude",
      sharedContext: { goal: "결제 재시도 로직 분리 및 단위 테스트 작성" },
    });

    db.createMessage({
      threadId: parent.id,
      role: "user",
      harness: null,
      model: null,
      content: "결제 재시도 로직을 retry.ts로 분리하고 테스트를 돌려줘",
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

    db.createMessage({
      threadId: parent.id,
      role: "assistant",
      harness: "claude",
      model: "sonnet",
      content: "## 완료 요약\n- `src/retry.ts` 신규 작성\n- `src/billing.ts` 수정\n- 단위 테스트 전체 통과",
      thinking: "재시도 백오프 정책을 분리해 순수 함수로 추출합니다.",
      toolCalls: [
        {
          id: "t1",
          name: "Write",
          input: { file_path: "src/retry.ts" },
          output: "wrote 48 lines",
          status: "done",
        },
        {
          id: "t2",
          name: "Edit",
          input: { file_path: "src/billing.ts" },
          output: "updated import",
          status: "done",
        },
        {
          id: "t3",
          name: "Bash",
          input: { command: "npm test" },
          output: "pass 12, fail 0",
          status: "done",
        },
      ],
      handoffMeta: null,
      inputTokens: 4200,
      outputTokens: 680,
      cacheReadTokens: 1500,
      costUsd: 0.021,
      durationMs: 2400,
      status: "done",
    });

    const child = db.createThread({
      projectId: project.id,
      parentThreadId: parent.id,
      subagentRole: "테스트 작성",
      title: "[테스트 작성] retry 경계값 검증",
      activeHarness: "codex",
      sharedContext: { goal: "경계값 테스트 추가" },
    });
    db.createMessage({
      threadId: child.id,
      role: "assistant",
      harness: "codex",
      model: "gpt-5-codex",
      content: "경계값 테스트 5건 추가 완료",
      thinking: null,
      toolCalls: [
        {
          id: "tc_sub1",
          name: "Write",
          input: { file_path: "tests/retry.test.ts" },
          output: "ok",
          status: "done",
        },
      ],
      handoffMeta: null,
      inputTokens: 900,
      outputTokens: 210,
      cacheReadTokens: 0,
      costUsd: 0.004,
      durationMs: 900,
      status: "done",
    });

    const inspectParentRes = await fetch(
      `${base}/api/sessions/inspect?source=orchestrator&id=${encodeURIComponent(parent.id)}`
    );
    assert.equal(inspectParentRes.status, 200);
    const parentInsp = (await inspectParentRes.json()) as {
      goal: string;
      finalOutput: string;
      files: Array<{ path: string; action: string }>;
      commands: Array<{ command: string }>;
      toolBreakdown: Array<{ name: string; count: number }>;
      turns: Array<{ role: string }>;
      subSessions: Array<{ id: string; subagentRole?: string | null }>;
    };

    assert.equal(parentInsp.goal, "결제 재시도 로직 분리 및 단위 테스트 작성");
    assert.ok(parentInsp.finalOutput.includes("src/retry.ts"));
    assert.ok(parentInsp.files.some((f) => f.path === "src/retry.ts" && f.action === "created"));
    assert.ok(parentInsp.files.some((f) => f.path === "src/billing.ts" && f.action === "modified"));
    assert.ok(parentInsp.commands.some((c) => c.command === "npm test"));
    assert.equal(parentInsp.toolBreakdown.length, 3);
    assert.equal(parentInsp.turns.length, 2);
    assert.equal(parentInsp.subSessions.length, 1);
    assert.equal(parentInsp.subSessions[0].id, child.id);

    const inspectChildRes = await fetch(
      `${base}/api/sessions/inspect?source=orchestrator&id=${encodeURIComponent(child.id)}`
    );
    assert.equal(inspectChildRes.status, 200);
    const childInsp = (await inspectChildRes.json()) as {
      summary: { parentId?: string | null; isSubSession?: boolean; agentRole?: string | null };
      files: Array<{ path: string }>;
    };
    assert.equal(childInsp.summary.parentId, parent.id);
    assert.equal(childInsp.summary.isSubSession, true);
    assert.equal(childInsp.summary.agentRole, "테스트 작성");
    assert.ok(childInsp.files.some((f) => f.path === "tests/retry.test.ts"));
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("App settings API persists theme, accent, density, font scale, and resets cleanly", async () => {
  const dir = makeTempDir();
  const { server, scheduler } = createBraidServer({ dataDir: dir, startScheduler: false });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const initRes = await fetch(`${base}/api/settings`);
    assert.equal(initRes.status, 200);
    const initBody = (await initRes.json()) as {
      settings: {
        themeMode: string;
        themeRamp: string;
        themeAccent: string;
        useCommas: boolean;
        defaultRenewalMinutes: number;
      };
      dbPath: string;
    };
    assert.equal((initBody.settings as { language?: string }).language, "en");
    assert.equal(initBody.settings.themeMode, "dark");
    assert.equal(initBody.settings.themeRamp, "graphite");
    assert.equal(initBody.settings.themeAccent, "emerald");
    assert.equal(initBody.settings.useCommas, true);
    assert.equal(initBody.settings.defaultRenewalMinutes, 302);
    assert.ok(initBody.dbPath.endsWith("braid.db"));

    const putRes = await fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        language: "ko",
        themeMode: "light",
        themeRamp: "warm",
        themeAccent: "cobalt",
        density: "compact",
        fontScale: "lg",
        useCommas: false,
        defaultRenewalMinutes: 305,
      }),
    });
    assert.equal(putRes.status, 200);
    const updated = (await putRes.json()) as {
      settings: {
        language: string;
        themeMode: string;
        themeRamp: string;
        themeAccent: string;
        density: string;
        fontScale: string;
        useCommas: boolean;
        defaultRenewalMinutes: number;
      };
    };
    assert.equal(updated.settings.language, "ko");
    assert.equal(updated.settings.themeMode, "light");
    assert.equal(updated.settings.themeRamp, "warm");
    assert.equal(updated.settings.themeAccent, "cobalt");
    assert.equal(updated.settings.density, "compact");
    assert.equal(updated.settings.fontScale, "lg");
    assert.equal(updated.settings.useCommas, false);
    assert.equal(updated.settings.defaultRenewalMinutes, 305);

    const resetRes = await fetch(`${base}/api/settings/reset`, { method: "POST" });
    assert.equal(resetRes.status, 200);
    const resetBody = (await resetRes.json()) as {
      settings: { language: string; themeMode: string; themeRamp: string; themeAccent: string; useCommas: boolean };
    };
    assert.equal(resetBody.settings.language, "en");
    assert.equal(resetBody.settings.themeMode, "dark");
    assert.equal(resetBody.settings.themeRamp, "graphite");
    assert.equal(resetBody.settings.themeAccent, "emerald");
    assert.equal(resetBody.settings.useCommas, true);
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Per-project custom roles & pipelines are isolated per project, drive SmartRouter, and support full CRUD + template cloning", async () => {
  const dir = makeTempDir();
  const proj2Dir = makeTempDir();
  const { server, scheduler, db } = createBraidServer({ dataDir: dir, startScheduler: false });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const p1 = db.listProjects()[0];
    const p2 = db.createProject({ name: "Secondary App", path: proj2Dir });

    // 1. Both projects automatically start with 4 seeded starter roles
    const p1RolesRes = await fetch(`${base}/api/projects/${p1.id}/roles`);
    assert.equal(p1RolesRes.status, 200);
    const p1Roles = (await p1RolesRes.json()) as Array<{ id: string; purpose: string; name: string }>;
    assert.equal(p1Roles.length, 4);

    // 2. Create a custom role in p1 for "summarize" assigned to AGY / gemini-4-carbon-low
    const createRoleRes = await fetch(`${base}/api/projects/${p1.id}/roles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "기술 문서 요약가",
        description: "변경 이력과 API 문서를 간결히 정리",
        purpose: "summarize",
        harness: "agy",
        model: "gemini-4-carbon-low",
        effort: "low",
        fallbackHarness: "hermes",
        fallbackModel: "qwen4-35b",
        maxBudgetUsd: 0.5,
        systemPrompt: "핵심 변경사항 3줄 요약 후 파일 목록을 붙이세요.",
      }),
    });
    assert.equal(createRoleRes.status, 201);
    const customRole = (await createRoleRes.json()) as { id: string; name: string; model: string };
    assert.equal(customRole.name, "기술 문서 요약가");
    assert.equal(customRole.model, "gemini-4-carbon-low");

    // 3. SmartRouter preview for p1 matches p1's custom role; p2 still falls back to global Hermes summarize rule!
    const routeP1Res = await fetch(`${base}/api/routing/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "변경된 로그를 요약해줘", projectId: p1.id, harness: "auto" }),
    });
    const routeP1 = (await routeP1Res.json()) as { roleName?: string; harness: string; model: string };
    assert.equal(routeP1.roleName, "기술 문서 요약가");

    const routeP2Res = await fetch(`${base}/api/routing/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "변경된 로그를 요약해줘", projectId: p2.id, harness: "auto" }),
    });
    const routeP2 = (await routeP2Res.json()) as { roleName?: string; harness: string };
    assert.equal(routeP2.roleName, undefined);
    assert.equal(routeP2.harness, "hermes");

    // 4. Update role model
    const updRoleRes = await fetch(`${base}/api/projects/${p1.id}/roles/${customRole.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gemini-4-neon-medium" }),
    });
    assert.equal(updRoleRes.status, 200);
    const updRole = (await updRoleRes.json()) as { model: string };
    assert.equal(updRole.model, "gemini-4-neon-medium");

    // 5. Create a custom project-scoped pipeline in p1 linked to customRole
    const createPipeRes = await fetch(`${base}/api/pipelines`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: p1.id,
        name: "P1 전용 탐색-요약 릴레이",
        description: "프로젝트 1 전용 파이프라인",
        stages: [
          {
            id: "st1",
            name: "1. 탐색",
            roleId: p1Roles[0].id,
            roleName: p1Roles[0].name,
            purpose: "explore",
            harness: "hermes",
            model: "qwen4-35b",
            effort: "low",
            promptTemplate: "{{input}}",
            compressHandoff: false,
          },
          {
            id: "st2",
            name: "2. 문서 요약",
            roleId: customRole.id,
            roleName: customRole.name,
            purpose: "summarize",
            harness: "agy",
            model: "gemini-4-neon-medium",
            effort: "low",
            promptTemplate: "요약: {{input}}",
            compressHandoff: true,
          },
        ],
      }),
    });
    assert.equal(createPipeRes.status, 201);
    const createdPipe = (await createPipeRes.json()) as {
      id: string;
      projectId: string | null;
      stages: Array<{ roleId?: string | null }>;
    };
    assert.equal(createdPipe.projectId, p1.id);
    assert.equal(createdPipe.stages.length, 2);
    assert.equal(createdPipe.stages[1].roleId, customRole.id);

    // 6. Verify project isolation: p1 sees its custom pipeline, p2 does NOT
    const p1Pipes = (await (await fetch(`${base}/api/pipelines?projectId=${p1.id}`)).json()) as Array<{
      id: string;
      projectId: string | null;
    }>;
    const p2Pipes = (await (await fetch(`${base}/api/pipelines?projectId=${p2.id}`)).json()) as Array<{
      id: string;
      projectId: string | null;
    }>;
    assert.ok(p1Pipes.some((p) => p.id === createdPipe.id));
    assert.ok(!p2Pipes.some((p) => p.id === createdPipe.id));

    // 7. Update pipeline & clone built-in template into p2
    const updPipeRes = await fetch(`${base}/api/pipelines/${createdPipe.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "P1 전용 릴레이 v2" }),
    });
    assert.equal(updPipeRes.status, 200);
    assert.equal(((await updPipeRes.json()) as { name: string }).name, "P1 전용 릴레이 v2");

    const dupRes = await fetch(`${base}/api/pipelines/pipe_hermes_to_claude/duplicate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: p2.id, name: "P2 복제 릴레이" }),
    });
    assert.equal(dupRes.status, 201);
    const dupPipe = (await dupRes.json()) as { id: string; projectId: string | null; name: string };
    assert.equal(dupPipe.projectId, p2.id);
    assert.equal(dupPipe.name, "P2 복제 릴레이");

    // 8. Delete custom role & pipeline cleanly
    assert.equal((await fetch(`${base}/api/projects/${p1.id}/roles/${customRole.id}`, { method: "DELETE" })).status, 200);
    assert.equal((await fetch(`${base}/api/pipelines/${createdPipe.id}`, { method: "DELETE" })).status, 200);
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(proj2Dir, { recursive: true, force: true });
  }
});

test("Unified 5-hour and weekly quota API returns live/estimated pools and persists custom plan limits", async () => {
  const dir = makeTempDir();
  const { server, scheduler } = createBraidServer({ dataDir: dir, startScheduler: false });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const res = await fetch(`${base}/api/quotas`);
    assert.equal(res.status, 200);
    const snap = (await res.json()) as {
      fetchedAt: number;
      pools: Array<{
        id: string;
        harness: string;
        fiveHour: { window: string; remainingPct: number | null; usedTokens: number; limitTokens: number | null };
        weekly: { window: string; remainingPct: number | null; usedTokens: number; limitTokens: number | null };
      }>;
      limits: { claudePlan: string; claudeFiveHourTokens: number; claudeWeeklyTokens: number };
    };

    assert.ok(snap.fetchedAt > 0);
    assert.ok(snap.pools.some((p) => p.harness === "agy"));
    assert.ok(snap.pools.some((p) => p.id === "claude"));
    assert.ok(snap.pools.some((p) => p.id === "codex"));
    assert.ok(snap.pools.some((p) => p.id === "hermes"));

    const claudePool = snap.pools.find((p) => p.id === "claude")!;
    assert.equal(claudePool.fiveHour.window, "5h");
    assert.equal(claudePool.weekly.window, "weekly");
    assert.equal(claudePool.fiveHour.limitTokens, 100_000_000);
    assert.equal(claudePool.weekly.limitTokens, 500_000_000);

    // Update plan limits via PUT /api/quotas/limits and verify immediate recalculation + persistence
    const putRes = await fetch(`${base}/api/quotas/limits`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        claudePlan: "max5x",
        claudeFiveHourTokens: 25_000_000,
        claudeWeeklyTokens: 150_000_000,
        codexPlan: "pro",
        codexFiveHourTokens: 60_000_000,
        codexWeeklyTokens: 400_000_000,
      }),
    });
    assert.equal(putRes.status, 200);
    const updated = (await putRes.json()) as typeof snap;
    assert.equal(updated.limits.claudePlan, "max5x");
    assert.equal(updated.limits.claudeFiveHourTokens, 25_000_000);
    assert.equal(updated.limits.claudeWeeklyTokens, 150_000_000);
    const claudeUpdated = updated.pools.find((p) => p.id === "claude")!;
    assert.equal(claudeUpdated.fiveHour.limitTokens, 25_000_000);
    assert.equal(claudeUpdated.weekly.limitTokens, 150_000_000);
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Built-in shared skills (graphify, ponytail, caveman, etc.), local Graphify engine, and SKILL.md sync work end-to-end", async () => {
  const dir = makeTempDir();
  const sampleRepo = makeTempDir();
  // Create a small multi-module TypeScript project to exercise Graphify AST/import extraction
  fs.mkdirSync(path.join(sampleRepo, "src", "core"), { recursive: true });
  fs.writeFileSync(
    path.join(sampleRepo, "src", "core", "db.ts"),
    "export interface User { id: string }\nexport function loadUser(id: string): User { return { id }; }\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(sampleRepo, "src", "auth.ts"),
    "import { loadUser } from './core/db.js';\nexport function checkAuth(id: string) { return Boolean(loadUser(id)); }\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(sampleRepo, "src", "index.ts"),
    "import { checkAuth } from './auth.js';\nimport { loadUser } from './core/db.js';\nexport function main() { return checkAuth('1') && loadUser('1'); }\n",
    "utf8"
  );

  const { server, scheduler, db } = createBraidServer({ dataDir: dir, startScheduler: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const proj = db.createProject({ name: "Sample Graph Repo", path: sampleRepo });

    // 1. Verify all 7 famous built-in shared skills are seeded
    const listRes = await fetch(`${base}/api/skills?projectId=${proj.id}`);
    assert.equal(listRes.status, 200);
    const skills = (await listRes.json()) as Array<{
      id: string;
      slug: string;
      slashCommand: string;
      builtIn: boolean;
      enabledForProject?: boolean;
      projectMode?: string | null;
    }>;
    assert.ok(skills.length >= 7);
    for (const slug of ["graphify", "ponytail", "caveman", "superpowers", "planning-with-files", "unslop", "security-review"]) {
      assert.ok(skills.some((s) => s.slug === slug), `Expected built-in skill ${slug}`);
    }

    // 2. Toggle caveman ON for this project in ultra mode
    const caveman = skills.find((s) => s.slug === "caveman")!;
    const toggleRes = await fetch(`${base}/api/projects/${proj.id}/skills/${caveman.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true, mode: "ultra" }),
    });
    assert.equal(toggleRes.status, 200);
    const updatedSkills = (await toggleRes.json()) as typeof skills;
    const updatedCaveman = updatedSkills.find((s) => s.slug === "caveman")!;
    assert.equal(updatedCaveman.enabledForProject, true);
    assert.equal(updatedCaveman.projectMode, "ultra");

    // 3. Build Graphify knowledge graph & verify nodes, edges, hub detection, and on-disk report
    const graphRes = await fetch(`${base}/api/projects/${proj.id}/graphify/build`, { method: "POST" });
    assert.equal(graphRes.status, 200);
    const graph = (await graphRes.json()) as {
      stats: { fileCount: number; edgeCount: number; symbolCount: number };
      hubs: Array<{ id: string; inDegree: number }>;
      edges: Array<{ source: string; target: string }>;
      reportMarkdown: string;
    };
    assert.equal(graph.stats.fileCount, 3);
    assert.equal(graph.stats.edgeCount, 3);
    assert.ok(graph.stats.symbolCount >= 4);
    assert.equal(graph.hubs[0].id, "src/core/db.ts");
    assert.equal(graph.hubs[0].inDegree, 2);
    assert.ok(graph.reportMarkdown.includes("src/core/db.ts"));
    assert.ok(fs.existsSync(path.join(sampleRepo, ".braid", "graphify", "graph.json")));
    assert.ok(fs.existsSync(path.join(sampleRepo, ".braid", "graphify", "GRAPH_REPORT.md")));

    // 4. Sync active skills to project .claude/skills and .agents/skills SKILL.md files
    const syncRes = await fetch(`${base}/api/skills/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: proj.id, scope: "project" }),
    });
    assert.equal(syncRes.status, 200);
    const syncBody = (await syncRes.json()) as { syncedCount: number; writtenFiles: string[]; errors: string[] };
    assert.ok(syncBody.syncedCount >= 3);
    assert.equal(syncBody.errors.length, 0);
    assert.ok(fs.existsSync(path.join(sampleRepo, ".claude", "skills", "ponytail", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(sampleRepo, ".agents", "skills", "caveman", "SKILL.md")));

    // 5. Create & delete custom shared skill
    const createCustomRes = await fetch(`${base}/api/skills`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "API Schema Guard",
        slug: "api-schema-guard",
        description: "Validate API response schemas",
        instructions: "Always validate payloads before returning JSON.",
      }),
    });
    assert.equal(createCustomRes.status, 201);
    const createdCustom = (await createCustomRes.json()) as { id: string; slug: string };
    assert.equal(createdCustom.slug, "api-schema-guard");
    assert.equal((await fetch(`${base}/api/skills/${createdCustom.id}`, { method: "DELETE" })).status, 200);
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(sampleRepo, { recursive: true, force: true });
  }
});

test("4-Stage Trust Pyramid: deterministic arch-lint catches violations with remediation, Feature Map verifies paths, Formal checker proves 0 deadlocks, and API persists evidence", async () => {
  // 1. Stage 1 Arch Lint passes with 0 violations on Braid itself
  const selfArch = runArchitectureLint(process.cwd());
  assert.equal(selfArch.passed, true, `Expected 0 arch violations, got: ${JSON.stringify(selfArch.violations)}`);
  assert.equal(selfArch.errorCount, 0);
  assert.ok(selfArch.scannedFiles >= 40);

  // 2. Stage 1 Arch Lint accurately detects injected cross-layer import, explicit `any`, escape-hatch comment, and hardcoded dark surface with remediation guidance
  const badRepo = makeTempDir();
  fs.mkdirSync(path.join(badRepo, "web", "src", "views"), { recursive: true });
  fs.mkdirSync(path.join(badRepo, "server"), { recursive: true });
  fs.writeFileSync(path.join(badRepo, "server", "secret.ts"), "export const x = 1;\n", "utf8");
  fs.writeFileSync(
    path.join(badRepo, "web", "src", "views", "BadView.tsx"),
    [
      'import { x } from "../../../server/secret.js";',
      "// @ts-ignore bypass",
      "export function BadView(arg: any) {",
      '  return <div className="bg-[#0f0f10]">{x}{String(arg)}</div>;',
      "}",
    ].join("\n"),
    "utf8"
  );

  // 3. Stage 2 Feature Map verifies 100% of Braid mapped paths exist on disk
  const selfMap = verifyFeatureMap(process.cwd());
  assert.equal(selfMap.exists, true);
  assert.equal(selfMap.passed, true, `Missing Feature Map paths: ${JSON.stringify(selfMap.missingPaths)}`);
  assert.ok(selfMap.features.length >= 9);
  assert.equal(selfMap.missingPaths.length, 0);

  // 4. Stage 4 Formal Verification proves 0 deadlocks & all invariants across 3 TLA+ state machines + 3 math proofs
  const formal = runFormalVerification(process.cwd());
  assert.equal(formal.passed, true);
  assert.equal(formal.totalDeadlocks, 0);
  assert.ok(formal.totalStatesExplored > 0);
  assert.equal(formal.models.length, 3);
  assert.equal(formal.mathProofs.length, 3);
  assert.equal(formal.stateMachines.length, 3);
  assert.equal(formal.specExists, true);

  const dataDir = makeTempDir();
  const { server, scheduler, db } = createBraidServer({ dataDir, startScheduler: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const badArch = runArchitectureLint(badRepo);
    assert.equal(badArch.passed, false);
    const ruleIds = new Set(badArch.violations.map((v) => v.ruleId));
    assert.ok(ruleIds.has("arch/layer-boundary"), "Expected layer-boundary violation");
    assert.ok(ruleIds.has("safety/no-escape-hatch-comments"), "Expected escape-hatch violation");
    assert.ok(ruleIds.has("types/no-explicit-any"), "Expected explicit-any violation");
    assert.ok(ruleIds.has("ui/no-hardcoded-dark-surface"), "Expected dark-surface violation");
    assert.ok(badArch.violations.every((v) => v.remediation.length > 10));

    // Scaffold Feature Map on a new repo
    const scaffolded = scaffoldFeatureMap(badRepo, "BadRepo");
    assert.equal(scaffolded.exists, true);
    assert.equal(scaffolded.passed, true);

    // Test Trust Pyramid API on Braid repo (already seeded as default project)
    const proj = db.listProjects()[0];
    const getRes = await fetch(`${base}/api/projects/${proj.id}/trust-pyramid`);
    assert.equal(getRes.status, 200);
    const snap = (await getRes.json()) as {
      archLint: { passed: boolean };
      featureMap: { passed: boolean };
      formal: { passed: boolean; totalDeadlocks: number };
      stages: Array<{ stage: number; passed: boolean }>;
    };
    assert.equal(snap.archLint.passed, true);
    assert.equal(snap.featureMap.passed, true);
    assert.equal(snap.formal.passed, true);
    assert.equal(snap.formal.totalDeadlocks, 0);
    assert.equal(snap.stages.length, 4);
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(badRepo, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("Compounding Project Knowledge Journal: structured capture, deterministic fallback, provenance filters, disk ledger sync, and prompt injection work end-to-end", async () => {
  // 1. Structured block parser strips machine block and preserves all 4 fields
  const rawReply = [
    "SQLite UNIQUE 제약 오류를 해결했습니다.",
    "",
    "```braid-knowledge",
    "title: 중복 프로젝트 경로 UNIQUE 오류 해결",
    "outcome: resolved",
    "attempted: 테스트에서 process.cwd() 경로로 프로젝트를 새로 생성",
    "problem: OrchestratorDB가 초기화 시 process.cwd()를 기본 프로젝트로 이미 시드해 UNIQUE 제약 위반 발생",
    "resolution: db.createProject 대신 db.listProjects()[0]을 재사용하도록 수정",
    "why_and_transfer: projects.path에 UNIQUE 인덱스가 있으므로 동일 경로 재등록 테스트에서는 기존 시드 레코드를 조회하거나 임시 디렉터리를 써야 함",
    "tags: sqlite, testing, unique-constraint",
    "files: tests/core.test.ts, server/db.ts",
    "```",
  ].join("\n");

  const parsedRes = parseStructuredKnowledgeBlock(rawReply);
  assert.ok(parsedRes.parsed);
  assert.equal(parsedRes.parsed.outcome, "resolved");
  assert.equal(parsedRes.parsed.title, "중복 프로젝트 경로 UNIQUE 오류 해결");
  assert.ok(parsedRes.parsed.whyAndTransfer?.includes("UNIQUE"));
  assert.ok(!parsedRes.cleanedText.includes("braid-knowledge"));

  const dataDir = makeTempDir();
  const sampleRepo = makeTempDir();
  const { server, scheduler, db } = createBraidServer({ dataDir, startScheduler: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const proj = db.createProject({ name: "Knowledge Test Repo", path: sampleRepo });
    const svc = new KnowledgeJournalService(db);

    // 2. Capture from structured Claude turn
    const cap1 = svc.captureFromExecution({
      projectId: proj.id,
      harness: "claude",
      agentRole: "핵심 구현",
      model: "claude-sonnet-4-6",
      purpose: "code",
      prompt: "Trust Pyramid 테스트 실패 수정",
      responseText: rawReply,
      toolCalls: [{ id: "t1", name: "Edit", input: { path: "tests/core.test.ts" }, status: "done" }],
      status: "done",
      inputTokens: 1200,
      outputTokens: 450,
      costUsd: 0.0103,
      durationMs: 2400,
    });
    assert.ok(cap1.entry);
    assert.equal(cap1.entry.extractionMode, "agent-structured");
    assert.equal(cap1.entry.harness, "claude");
    assert.equal(cap1.entry.model, "claude-sonnet-4-6");

    // 3. Deterministic capture on a failed Hermes turn
    const cap2 = svc.captureFromExecution({
      projectId: proj.id,
      harness: "hermes",
      agentRole: "서브 세션: 로그 분석",
      model: "qwen4-35b",
      purpose: "debug" as "deep-debug",
      prompt: "포트 4310 연결 거부 원인 조사",
      responseText: "ECONNREFUSED 127.0.0.1:4310 발생",
      toolCalls: [
        { id: "t2", name: "Bash", input: { command: "curl" }, output: "ECONNREFUSED", isError: true, status: "error" },
      ],
      status: "error",
      error: "ECONNREFUSED 127.0.0.1:4310",
      inputTokens: 800,
      outputTokens: 120,
      costUsd: 0,
      durationMs: 650,
    });
    assert.ok(cap2.entry);
    assert.equal(cap2.entry.outcome, "failed");
    assert.equal(cap2.entry.extractionMode, "deterministic");

    // 4. Verify on-disk Markdown & JSONL ledgers were automatically synced
    assert.ok(fs.existsSync(path.join(sampleRepo, ".braid", "KNOWLEDGE_BASE.md")));
    assert.ok(fs.existsSync(path.join(sampleRepo, ".braid", "knowledge.jsonl")));
    const mdText = fs.readFileSync(path.join(sampleRepo, ".braid", "KNOWLEDGE_BASE.md"), "utf8");
    assert.ok(mdText.includes("claude-sonnet-4-6"));
    assert.ok(mdText.includes("qwen4-35b"));
    assert.ok(mdText.includes("왜 작동했고, 다른 경우에는 어떻게 될지"));

    // 5. Verify REST provenance filtering (by harness, model, outcome) & prompt injection
    const listRes = await fetch(
      `${base}/api/knowledge?projectId=${proj.id}&harness=claude&model=claude-sonnet-4-6`
    );
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      entries: Array<{ id: string; harness: string; model: string; whyAndTransfer: string }>;
      stats: { total: number; byHarness: { claude: number; hermes: number } };
    };
    assert.equal(listBody.entries.length, 1);
    assert.equal(listBody.entries[0].harness, "claude");
    assert.equal(listBody.stats.total, 2);
    assert.equal(listBody.stats.byHarness.claude, 1);
    assert.equal(listBody.stats.byHarness.hermes, 1);

    // 6. Pin entry & preview prompt injection
    const pinRes = await fetch(`${base}/api/knowledge/${cap1.entry.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: true, sharedGlobal: true }),
    });
    assert.equal(pinRes.status, 200);
    const previewRes = await fetch(
      `${base}/api/projects/${proj.id}/knowledge/preview-prompt?q=SQLite`
    );
    assert.equal(previewRes.status, 200);
    const previewBody = (await previewRes.json()) as { prompt: string; entryCount: number };
    assert.ok(previewBody.entryCount >= 1);
    assert.ok(previewBody.prompt.includes("PINNED"));
    assert.ok(previewBody.prompt.includes("braid-knowledge"));

    // 7. Manual creation + deletion via API
    const createRes = await fetch(`${base}/api/knowledge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: proj.id,
        harness: "agy",
        model: "gemini-3-flash",
        title: "SVG 상태 머신 라벨 겹침 해결",
        attempted: "노드와 엣지 라벨을 같은 레이어에 렌더링",
        problem: "양방향 화살표 라벨이 인접 노드 박스 뒤에 가려짐",
        resolution: "엣지 라벨 pill을 최상위 SVG 그룹으로 분리",
        whyAndTransfer: "SVG 페인터 알고리즘상 뒤쪽 요소가 앞쪽 요소를 덮으므로 라벨을 마지막에 그려야 모든 해상도에서 가독성이 유지됨",
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { id: string; harness: string };
    assert.equal(created.harness, "agy");
    assert.equal((await fetch(`${base}/api/knowledge/${created.id}`, { method: "DELETE" })).status, 200);
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(sampleRepo, { recursive: true, force: true });
  }
});

test("Session deletion API deletes Braid parent + child sub-sessions, supports batch deletion, and dismisses/restores native sessions", async () => {
  const dataDir = makeTempDir();
  const { server, scheduler, db } = createBraidServer({ dataDir, startScheduler: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const proj = db.listProjects()[0];
    const parent = db.createThread({ projectId: proj.id, title: "삭제 테스트 부모 스레드" });
    const child = db.createThread({
      projectId: proj.id,
      parentThreadId: parent.id,
      subagentRole: "탐색",
      title: "삭제 테스트 서브 세션",
    });
    const extra = db.createThread({ projectId: proj.id, title: "일괄 삭제 테스트 스레드" });

    // 1. Delete parent via DELETE /api/sessions -> deletes BOTH parent & child sub-session
    const delParentRes = await fetch(`${base}/api/sessions`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "orchestrator", id: parent.id }),
    });
    assert.equal(delParentRes.status, 200);
    const delParentBody = (await delParentRes.json()) as { ok: boolean; deletedCount: number };
    assert.equal(delParentBody.ok, true);
    assert.equal(delParentBody.deletedCount, 1);
    assert.equal(db.getThread(parent.id), null);
    assert.equal(db.getThread(child.id), null);

    // 2. Batch delete orchestrator thread + safely dismiss a native agy-db session
    const batchRes = await fetch(`${base}/api/sessions`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: [
          { source: "orchestrator", id: extra.id },
          { source: "agy-db", id: "fake-agy-conv-123" },
        ],
        deleteNativeFile: false,
      }),
    });
    assert.equal(batchRes.status, 200);
    const batchBody = (await batchRes.json()) as { deletedCount: number };
    assert.equal(batchBody.deletedCount, 2);
    assert.equal(db.getThread(extra.id), null);

    // 3. Dismissed count increments and restore brings count back to 0
    const countRes = await fetch(`${base}/api/sessions/dismissed-count`);
    const countBody = (await countRes.json()) as { count: number };
    assert.equal(countBody.count, 1);

    const restoreRes = await fetch(`${base}/api/sessions/restore-dismissed`, { method: "POST" });
    const restoreBody = (await restoreRes.json()) as { restored: number };
    assert.equal(restoreBody.restored, 1);
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("Safe Local File Viewer API reads project files with metadata and blocks path traversal & secret files", async () => {
  const dataDir = makeTempDir();
  const sampleRepo = makeTempDir();
  fs.writeFileSync(path.join(sampleRepo, "README.md"), "# Demo Repo\n\nLine 2\n", "utf8");
  fs.writeFileSync(path.join(sampleRepo, ".env"), "SECRET_API_KEY=do-not-expose\n", "utf8");
  fs.writeFileSync(path.join(sampleRepo, "auth.json"), '{"token":"secret"}\n', "utf8");

  const { server, scheduler, db } = createBraidServer({ dataDir, startScheduler: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const proj = db.createProject({ name: "File Viewer Repo", path: sampleRepo });

    // 1. Read allowed Markdown file cleanly
    const okRes = await fetch(
      `${base}/api/files/read?projectId=${proj.id}&path=${encodeURIComponent("README.md")}`
    );
    assert.equal(okRes.status, 200);
    const body = (await okRes.json()) as {
      name: string;
      language: string;
      lineCount: number;
      isBinary: boolean;
      content: string;
    };
    assert.equal(body.name, "README.md");
    assert.equal(body.language, "markdown");
    assert.equal(body.isBinary, false);
    assert.ok(body.content.includes("# Demo Repo"));

    // 2. Block secret files (.env and auth.json) with 403
    const envRes = await fetch(
      `${base}/api/files/read?projectId=${proj.id}&path=${encodeURIComponent(".env")}`
    );
    assert.equal(envRes.status, 403);
    const authRes = await fetch(
      `${base}/api/files/read?projectId=${proj.id}&path=${encodeURIComponent("auth.json")}`
    );
    assert.equal(authRes.status, 403);

    // 3. Block path traversal outside allowed roots with 403
    const travRes = await fetch(
      `${base}/api/files/read?projectId=${proj.id}&path=${encodeURIComponent("/etc/passwd")}`
    );
    assert.equal(travRes.status, 403);
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(sampleRepo, { recursive: true, force: true });
  }
});

test("Workspace panes: raw media endpoint serves images/PDFs only, and the terminal accepts only Braid's own page", async () => {
  const dataDir = makeTempDir();
  const sampleRepo = makeTempDir();
  const png = Buffer.from(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
      "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082",
    "hex"
  );
  fs.writeFileSync(path.join(sampleRepo, "shot.png"), png);
  fs.writeFileSync(path.join(sampleRepo, "notes.txt"), "plain text\n", "utf8");
  fs.writeFileSync(path.join(sampleRepo, "logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>", "utf8");

  const { server, scheduler, db } = createBraidServer({ dataDir, startScheduler: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const raw = (p: string, projectId: string) =>
    fetch(`${base}/api/files/raw?projectId=${projectId}&path=${encodeURIComponent(p)}`);

  try {
    const proj = db.createProject({ name: "Media Repo", path: sampleRepo });

    const okRes = await raw("shot.png", proj.id);
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await okRes.arrayBuffer()), png);

    // SVGs are served inert
    const svgRes = await raw("logo.svg", proj.id);
    assert.equal(svgRes.status, 200);
    assert.match(svgRes.headers.get("content-security-policy") ?? "", /sandbox/);

    // Non-media files and paths outside allowed roots are refused
    assert.equal((await raw("notes.txt", proj.id)).status, 403);
    assert.equal((await raw("/etc/passwd", proj.id)).status, 403);
    assert.equal((await raw(path.join(os.homedir(), "Desktop", "x.png"), proj.id)).status, 403);

    // Temp folders are open for media (agents save screenshots there)
    const tmpShot = path.join(makeTempDir(), "agent-shot.png");
    fs.writeFileSync(tmpShot, png);
    assert.equal((await raw(tmpShot, proj.id)).status, 200);
    fs.rmSync(path.dirname(tmpShot), { recursive: true, force: true });

    // Terminal: runs in the folder given and reports exit code and final folder
    const run = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${base}/api/terminal/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Braid-Terminal": "1", ...headers },
        body: JSON.stringify(body),
      });
    const termRes = await run({ command: "echo hello-term; cd ..; exit 3", cwd: sampleRepo });
    assert.equal(termRes.status, 200);
    const text = await termRes.text();
    assert.ok(text.includes("hello-term"));
    const trailer = JSON.parse(text.slice(text.indexOf("\u001eBRAID_END ") + 11).trim()) as {
      exitCode: number;
      cwd: string;
    };
    assert.equal(trailer.exitCode, 3);
    assert.equal(fs.realpathSync(trailer.cwd), fs.realpathSync(path.dirname(sampleRepo)));

    // Another local origin (e.g. a dev server on :3000) and header-less calls are refused
    assert.equal((await run({ command: "echo no" }, { Origin: "http://localhost:3000" })).status, 403);
    const noHeader = await fetch(`${base}/api/terminal/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: "echo no" }),
    });
    assert.equal(noHeader.status, 403);
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(sampleRepo, { recursive: true, force: true });
  }
});

test("Pipeline stages without compression still receive the previous stage's output", async () => {
  const { buildRawStageHandoff } = await import("../server/services/runner.js");
  const meta = buildRawStageHandoff({
    fromHarness: "claude",
    toHarness: "hermes",
    toModel: "qwen",
    previousStageName: "Plan",
    previousOutput: "Step 1: add tests\nStep 2: ship",
  });
  assert.equal(meta.compressor, "raw");
  assert.equal(meta.tokensSaved, 0);
  assert.ok(meta.packet.includes("Step 2: ship"));
  assert.ok(meta.packet.includes("Plan"));

  const long = buildRawStageHandoff({
    fromHarness: "claude",
    toHarness: "hermes",
    previousStageName: "",
    previousOutput: "x".repeat(30_000),
  });
  assert.ok(long.packet.length < 25_000);
  assert.match(long.packet, /truncated 6000 chars/);

  const empty = buildRawStageHandoff({
    fromHarness: "claude",
    toHarness: "hermes",
    previousStageName: "Scout",
    previousOutput: "  ",
  });
  assert.match(empty.packet, /no text output/);
});

test("Chat media detection finds image and PDF paths in tool calls", async () => {
  const { findMediaPaths, findMessageMedia } = await import("../web/src/lib/media.js");
  const shot = findMediaPaths({
    id: "1",
    name: "Bash",
    status: "done",
    input: { command: "npx playwright screenshot http://localhost:3000 /tmp/shots/home.png" },
    output: "Saved to /tmp/shots/home.png and wrote report at ~/out/report.pdf.",
  });
  assert.deepEqual(shot.sort(), ["/tmp/shots/home.png", "~/out/report.pdf"].sort());
  const write = findMediaPaths({ id: "2", name: "Write", status: "done", input: { file_path: "docs/diagram.svg" } });
  assert.deepEqual(write, ["docs/diagram.svg"]);
  const none = findMediaPaths({ id: "3", name: "Read", status: "done", input: { file_path: "src/app.ts" }, output: "img.png.bak" });
  assert.deepEqual(none, []);
  assert.deepEqual(
    findMessageMedia([
      { id: "a", name: "W", status: "done", input: { file_path: "/a/b.png" } },
      { id: "b", name: "W", status: "done", input: { file_path: "/a/b.png" } },
    ]),
    ["/a/b.png"]
  );
});

test("Role-linked pipeline stages run with the role's current settings, not the copy made at link time", async () => {
  const { resolveStageSettings } = await import("../server/services/runner.js");
  const stage = { harness: "claude" as const, model: "sonnet", effort: "medium" as const, purpose: "code" as const };
  // Role edited after linking: hermes / qwen / low
  const role = { harness: "hermes" as const, model: "qwen", effort: "low" as const, purpose: "explore" as const };
  assert.deepEqual(resolveStageSettings(stage, role), {
    harness: "hermes",
    model: "qwen",
    effort: "low",
    purpose: "explore",
  });
  // Unlinked (or deleted role): the stage's own settings
  assert.deepEqual(resolveStageSettings(stage, null), {
    harness: "claude",
    model: "sonnet",
    effort: "medium",
    purpose: "code",
  });
  // Role with no model set on a different harness must not inherit the other harness's model
  assert.equal(resolveStageSettings(stage, { ...role, model: "" }).model, "");
});

test("Pipelines on a worktree thread run every stage in one worktree outside the project, stay running between stages, and stop on cancel", async () => {
  const { execFileSync } = await import("node:child_process");
  const dataDir = makeTempDir();
  const home = makeTempDir();
  const repo = makeTempDir();
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  fs.writeFileSync(path.join(repo, "README.md"), "# repo\n");
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "init"], { cwd: repo });

  const oldHome = process.env.BRAID_HOME;
  process.env.BRAID_HOME = home;
  const proto = AdapterRegistry.prototype as unknown as {
    get: (id: string) => unknown;
    isInstalled: (id: string) => Promise<boolean>;
  };
  const origGet = proto.get;
  const origInstalled = proto.isInstalled;
  const calls: Array<{ harness: string; cwd: string; prompt: string; systemAppend?: string | null }> = [];
  proto.isInstalled = async () => true;
  proto.get = (id: string) => ({
    id,
    run: async (o: { cwd: string; prompt: string; systemAppend?: string | null; signal?: AbortSignal }) => {
      calls.push({ harness: id, cwd: o.cwd, prompt: o.prompt, systemAppend: o.systemAppend });
      const aborted = await new Promise<boolean>((resolve) => {
        const t = setTimeout(() => resolve(false), 120);
        o.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          resolve(true);
        });
      });
      return {
        text: aborted ? "" : `output of ${id}`,
        thinking: "",
        nativeSessionId: null,
        model: "m",
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        thinkingTokens: 0,
        costUsd: 0,
        durationMs: 120,
        exitCode: aborted ? 130 : 0,
      };
    },
  });

  const { server, scheduler, db, runner } = createBraidServer({ dataDir, startScheduler: false });
  try {
    const proj = db.createProject({ name: "pipe-wt", path: repo });
    const stage = (harness: "hermes" | "claude", compressHandoff: boolean) => ({
      id: `st_${harness}`,
      name: harness,
      purpose: "code" as const,
      harness,
      model: "m",
      effort: "low" as const,
      promptTemplate: "{{input}}",
      compressHandoff,
    });
    const pipe = db.createPipeline({ projectId: proj.id, name: "two", stages: [stage("hermes", false), stage("claude", false)] });

    // 1. Worktree created once, outside the repo, and used by both stages; running throughout.
    const thread = db.createThread({ projectId: proj.id, useWorktree: true, permissionMode: "acceptEdits" });
    const done = runner.sendThreadMessage({ threadId: thread.id, prompt: "build", pipelineId: pipe.id, permissionMode: "bypass" });
    let finished = false;
    void done.finally(() => (finished = true));
    let sawIdle = false;
    await new Promise((r) => setTimeout(r, 20));
    while (!finished) {
      if (!runner.isRunning(thread.id)) sawIdle = !finished;
      await new Promise((r) => setTimeout(r, 5));
    }
    await done;
    assert.equal(sawIdle, false, "thread reported idle between stages");
    assert.equal(runner.isRunning(thread.id), false);
    const wt = db.getThread(thread.id)!.worktreePath!;
    assert.ok(wt, "pipeline created the worktree");
    assert.ok(wt.startsWith(fs.realpathSync(home)) || wt.startsWith(home), `worktree under BRAID_HOME: ${wt}`);
    assert.ok(!path.resolve(wt).startsWith(path.resolve(repo) + path.sep), "worktree is outside the project");
    assert.deepEqual(calls.map((c) => c.cwd), [wt, wt]);
    assert.match(calls[1].systemAppend ?? "", /output of hermes/, "stage 2 got stage 1's output");
    assert.equal(fs.existsSync(path.join(repo, ".braid-worktrees")), false);

    // 2. Cancel during stage 1: stage 2 never starts.
    calls.length = 0;
    const t2 = db.createThread({ projectId: proj.id });
    const run2 = runner.sendThreadMessage({ threadId: t2.id, prompt: "build", pipelineId: pipe.id });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(runner.cancelThread(t2.id), true);
    await run2;
    assert.deepEqual(calls.map((c) => c.harness), ["hermes"]);
    assert.equal(runner.isRunning(t2.id), false);
  } finally {
    proto.get = origGet;
    proto.isInstalled = origInstalled;
    if (oldHome === undefined) delete process.env.BRAID_HOME;
    else process.env.BRAID_HOME = oldHome;
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const d of [dataDir, home, repo]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test("First run does not register the filesystem root or the home folder as a project", () => {
  const start = process.cwd();
  for (const dir of [path.parse(start).root, os.homedir()]) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "braid-seed-"));
    try {
      process.chdir(dir);
      const db = new OrchestratorDB(dataDir);
      assert.equal(db.listProjects().length, 0, `no project seeded for ${dir}`);
    } finally {
      process.chdir(start);
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
});
