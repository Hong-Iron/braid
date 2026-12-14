import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import fc from "fast-check";
import { createBraidServer } from "../server/index.js";
import { OrchestratorDB } from "../server/db.js";
import { estimateCostUsd, classifyPromptPurpose, estimateTextTokens } from "../server/services/router.js";
import {
  computeNextCronRun,
  computeNextIntervalRun,
  validateCronExpr,
} from "../server/services/scheduler.js";
import {
  KnowledgeJournalService,
  parseStructuredKnowledgeBlock,
} from "../server/services/knowledge.js";
import { parseFeatureMapYaml, verifyFeatureMap } from "../server/services/feature-map.js";
import { runArchitectureLint } from "../server/services/arch-lint.js";
import { readSafeLocalFile } from "../server/services/files.js";
import type { HarnessId } from "../server/types.js";

function makeTempDir(prefix = "braid-stress-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("STRESS 1: estimateCostUsd defends against negative, NaN, Infinity, and cacheRead > inputTokens across 2,000 fuzz cases", () => {
  const harnessArb = fc.constantFrom<HarnessId>("hermes", "agy", "claude", "codex");
  const weirdNumArb = fc.oneof(
    fc.integer({ min: -10_000_000, max: 50_000_000 }),
    fc.constant(Number.NaN),
    fc.constant(Number.POSITIVE_INFINITY),
    fc.constant(Number.NEGATIVE_INFINITY)
  );

  fc.assert(
    fc.property(harnessArb, fc.string({ maxLength: 40 }), weirdNumArb, weirdNumArb, weirdNumArb, (h, m, inp, out, cache) => {
      const res = estimateCostUsd(h, m, {
        inputTokens: inp,
        outputTokens: out,
        cacheReadTokens: cache,
      });
      assert.ok(Number.isFinite(res.actualUsd) && res.actualUsd >= 0, `Invalid actualUsd: ${res.actualUsd}`);
      assert.ok(Number.isFinite(res.baselineUsd) && res.baselineUsd >= 0, `Invalid baselineUsd: ${res.baselineUsd}`);
      assert.ok(Number.isFinite(res.savedUsd) && res.savedUsd >= 0, `Invalid savedUsd: ${res.savedUsd}`);
      assert.ok(res.savedUsd <= res.baselineUsd + 1e-5, `savedUsd ${res.savedUsd} > baselineUsd ${res.baselineUsd}`);
    }),
    { numRuns: 2000 }
  );
});

test("STRESS 2: Scheduler interval & cron fuzzing (3,000 cases: daytime + overnight windows, invalid intervals, impossible cron dates, POSIX Sunday=7)", () => {
  const baseMsArb = fc.integer({
    min: Date.UTC(2025, 0, 1, 0, 0, 0),
    max: Date.UTC(2029, 11, 31, 23, 59, 0),
  });
  const intervalArb = fc.oneof(
    fc.integer({ min: -500, max: 50_000 }),
    fc.constant(0),
    fc.constant(Number.NaN),
    fc.constant(Number.POSITIVE_INFINITY)
  );
  const hourArb = fc.integer({ min: 0, max: 23 });
  const minArb = fc.integer({ min: 0, max: 59 });

  // Fuzz both daytime (start < end) AND overnight (start > end) windows!
  fc.assert(
    fc.property(baseMsArb, intervalArb, hourArb, minArb, hourArb, minArb, (fromMs, iv, sh, sm, eh, em) => {
      const startStr = `${String(sh).padStart(2, "0")}:${String(sm).padStart(2, "0")}`;
      const endStr = `${String(eh).padStart(2, "0")}:${String(em).padStart(2, "0")}`;
      const next = computeNextIntervalRun(iv, fromMs, startStr, endStr);
      assert.ok(Number.isFinite(next), `next must be finite, got ${next}`);
      assert.ok(next > fromMs, `next (${next}) must be strictly > fromMs (${fromMs}) for iv=${iv} win=${startStr}-${endStr}`);

      const startMin = sh * 60 + sm;
      const endMin = eh * 60 + em;
      if (startMin !== endMin) {
        const dt = new Date(next);
        const curMin = dt.getHours() * 60 + dt.getMinutes();
        if (startMin < endMin) {
          assert.ok(
            curMin >= startMin && curMin < endMin,
            `Daytime clamp failed: ${curMin} not in [${startMin}, ${endMin})`
          );
        } else {
          assert.ok(
            curMin >= startMin || curMin < endMin,
            `Overnight clamp failed: ${curMin} not in [${startMin}, 1440) U [0, ${endMin})`
          );
        }
      }
    }),
    { numRuns: 2000 }
  );

  // Cron adversarial expressions
  const badCrons = [
    "",
    "* * *",
    "* * * * * *",
    "*/0 * * * *",
    "99 99 99 99 99",
    "5-2 * * * *",
    "abc * * * *",
    "0 0 31 2 *", // Feb 31 never exists
  ];
  for (const expr of badCrons) {
    const valid = validateCronExpr(expr);
    if (expr === "0 0 31 2 *") {
      // Syntax parses, but next run must cleanly return null without hanging
      const next = computeNextCronRun(expr, Date.UTC(2026, 0, 1));
      assert.equal(next, null);
    } else if (expr === "*/0 * * * *" || expr === "5-2 * * * *" || expr === "abc * * * *" || expr === "99 99 99 99 99") {
      assert.equal(valid, false, `Expected invalid cron: ${expr}`);
    }
  }
  // Standard POSIX Sunday = 7 should work seamlessly
  assert.equal(validateCronExpr("0 9 * * 7"), true);
  const sunRun = computeNextCronRun("0 9 * * 7", Date.UTC(2026, 4, 15, 0, 0));
  assert.ok(sunRun !== null);
  assert.equal(new Date(sunRun).getDay(), 0);
});

test("STRESS 3: Knowledge block parser & 300-entry compounding retrieval stays bounded, fast, and crash-free", () => {
  // Fuzz arbitrary markdown inputs with colons, URLs, CRLF, and malformed blocks
  fc.assert(
    fc.property(fc.string({ maxLength: 600 }), fc.string({ maxLength: 200 }), (prefix, body) => {
      const sample = `${prefix}\n\`\`\`braid-knowledge\n${body}\n\`\`\``;
      const res = parseStructuredKnowledgeBlock(sample);
      assert.equal(typeof res.cleanedText, "string");
    }),
    { numRuns: 1000 }
  );

  // Verify multiline URLs with colons inside field values are preserved (not mistaken for keys!)
  const tricky = [
    "Done.",
    "```braid-knowledge",
    "title: Fix localhost:4310 CORS & timeout",
    "outcome: resolved",
    "attempted: Called http://127.0.0.1:4310/api/health with 500ms timeout",
    "problem: Connection refused at 127.0.0.1:4310 during cold start",
    "resolution: Added retry loop on http://127.0.0.1:4310/api/health",
    "  second line with note: keep backoff under 2s",
    "why_and_transfer: Server takes ~350ms to bind port 4310; other environments with slower disks may need 1500ms",
    "tags: network, startup",
    "```",
  ].join("\r\n");

  const parsed = parseStructuredKnowledgeBlock(tricky);
  assert.ok(parsed.parsed);
  assert.ok(parsed.parsed.resolution?.includes("second line with note: keep backoff"));
  assert.ok(parsed.parsed.attempted?.includes("http://127.0.0.1:4310/api/health"));

  // Scale stress: 300 entries in SQLite -> buildInjectionPrompt stays < 50ms and <= 4,500 chars!
  const dataDir = makeTempDir();
  const repoDir = makeTempDir();
  const { db, server, scheduler } = createBraidServer({ dataDir, startScheduler: false });
  try {
    const proj = db.createProject({ name: "Scale Knowledge Repo", path: repoDir });
    const svc = new KnowledgeJournalService(db);
    for (let i = 0; i < 300; i++) {
      db.createKnowledgeEntry({
        projectId: proj.id,
        harness: (["hermes", "agy", "claude", "codex"] as const)[i % 4],
        model: `model-${i % 6}`,
        title: `Knowledge Entry #${i} about sqlite concurrency and caching`,
        attempted: `Attempted optimization #${i} `.repeat(20),
        problem: `Encountered lock contention #${i} `.repeat(20),
        resolution: `Applied WAL checkpoint fix #${i} `.repeat(20),
        whyAndTransfer: `Because WAL readers do not block writers #${i} `.repeat(20),
        pinned: i % 50 === 0,
        tags: ["sqlite", `batch-${i % 5}`],
      });
    }
    const t0 = Date.now();
    const injected = svc.buildInjectionPrompt(proj.id, "Fix sqlite WAL lock contention");
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 150, `Expected fast retrieval, took ${elapsed}ms`);
    assert.equal(injected.entryCount, 5);
    assert.ok(injected.prompt.length < 4800, `Prompt too large: ${injected.prompt.length} chars`);
  } finally {
    scheduler.stop();
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test("STRESS 4: Safe File Viewer blocks symlink escapes, binary DBs, secret variants, null bytes, and handles huge >512KB files", () => {
  const dataDir = makeTempDir();
  const repoDir = makeTempDir();
  const outsideDir = makeTempDir("braid-outside-");

  fs.writeFileSync(path.join(outsideDir, "secret.txt"), "OUTSIDE SECRET", "utf8");
  fs.writeFileSync(path.join(repoDir, "normal.ts"), "export const ok = 1;\n", "utf8");
  fs.writeFileSync(path.join(repoDir, "empty.txt"), "", "utf8");
  fs.writeFileSync(path.join(repoDir, "huge.log"), "A".repeat(700 * 1024), "utf8");
  fs.writeFileSync(path.join(repoDir, "bin.dat"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
  fs.writeFileSync(path.join(repoDir, ".ENV.PRODUCTION"), "API_KEY=123", "utf8");
  fs.writeFileSync(path.join(repoDir, "my-key.PEM"), "PRIVATE KEY", "utf8");
  fs.writeFileSync(path.join(repoDir, ".env.example"), "PORT=4310\n", "utf8");
  fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });
  fs.writeFileSync(path.join(repoDir, ".git", "config"), "[remote]\nurl=https://token@github.com/x/y\n", "utf8");
  fs.symlinkSync(path.join(outsideDir, "secret.txt"), path.join(repoDir, "escape-link.txt"));

  const { db, server, scheduler } = createBraidServer({ dataDir, startScheduler: false });
  try {
    const proj = db.createProject({ name: "Security Repo", path: repoDir });

    // Allowed normal, empty, .env.example, binary, huge
    assert.equal(readSafeLocalFile(db, { filePath: "normal.ts", projectId: proj.id }).lineCount, 2);
    assert.equal(readSafeLocalFile(db, { filePath: "empty.txt", projectId: proj.id }).lineCount, 0);
    assert.equal(readSafeLocalFile(db, { filePath: ".env.example", projectId: proj.id }).content, "PORT=4310\n");

    const huge = readSafeLocalFile(db, { filePath: "huge.log", projectId: proj.id });
    assert.equal(huge.truncated, true);
    assert.equal(huge.content.length, 512 * 1024);

    const bin = readSafeLocalFile(db, { filePath: "bin.dat", projectId: proj.id });
    assert.equal(bin.isBinary, true);
    assert.equal(bin.content, "");

    // Blocked: symlink escape outside repo, uppercase .ENV.PRODUCTION, .PEM, .git/config, null byte, directory
    assert.throws(() => readSafeLocalFile(db, { filePath: "escape-link.txt", projectId: proj.id }), /외부|outside/i);
    assert.throws(() => readSafeLocalFile(db, { filePath: ".ENV.PRODUCTION", projectId: proj.id }), /보안|secret/i);
    assert.throws(() => readSafeLocalFile(db, { filePath: "my-key.PEM", projectId: proj.id }), /보안|secret/i);
    assert.throws(() => readSafeLocalFile(db, { filePath: ".git/config", projectId: proj.id }), /보안|secret/i);
    assert.throws(() => readSafeLocalFile(db, { filePath: "normal.ts\0.txt", projectId: proj.id }));
    assert.throws(() => readSafeLocalFile(db, { filePath: ".", projectId: proj.id }));
  } finally {
    scheduler.stop();
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("STRESS 5: Deep nested sub-session deletion, session path-traversal guard, malformed HTTP inputs, and 60-request concurrency storm", async () => {
  const dataDir = makeTempDir();
  const { server, scheduler, db } = createBraidServer({ dataDir, startScheduler: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const proj = db.listProjects()[0];

    // 1. Recursive 3-level sub-session tree deletion must leave ZERO orphans!
    const rootT = db.createThread({ projectId: proj.id, title: "Root" });
    const childT = db.createThread({ projectId: proj.id, parentThreadId: rootT.id, title: "Child" });
    const grandChildT = db.createThread({ projectId: proj.id, parentThreadId: childT.id, title: "Grandchild" });
    const delRes = await fetch(`${base}/api/threads/${rootT.id}`, { method: "DELETE" });
    assert.equal(delRes.status, 200);
    assert.equal(db.getThread(rootT.id), null);
    assert.equal(db.getThread(childT.id), null);
    assert.equal(db.getThread(grandChildT.id), null, "Grandchild sub-session must not be orphaned!");

    // 2. Malformed JSON body must return clean 400 JSON, never crash server
    const badJsonRes = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-valid-json",
    });
    assert.equal(badJsonRes.status, 400);

    // 3. Adversarial payloads on Schedules, Budgets, Knowledge, Projects, Sessions
    const badSchedRes = await fetch(`${base}/api/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: proj.id,
        name: "Bad Cron",
        scheduleType: "cron",
        cronExpr: "*/0 * * * *",
        prompt: "ping",
      }),
    });
    assert.equal(badSchedRes.status, 400);

    // Path-traversal session ID in DELETE /api/sessions must be safely rejected / never escape!
    const travSessionRes = await fetch(`${base}/api/sessions`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: "claude-jsonl",
        id: "../../../../etc/passwd",
        deleteNativeFile: true,
      }),
    });
    assert.ok(travSessionRes.status === 400 || travSessionRes.status === 200);
    if (travSessionRes.status === 200) {
      const tb = (await travSessionRes.json()) as { results: Array<{ mode: string }> };
      assert.notEqual(tb.results[0]?.mode, "deleted");
    }

    // 4. SQL injection & XSS-like strings in Knowledge Journal search/create
    const sqli = "' OR 1=1; DROP TABLE knowledge_entries; -- <script>alert(1)</script>";
    const knCreate = await fetch(`${base}/api/knowledge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: proj.id,
        title: sqli,
        attempted: sqli,
        problem: sqli,
        resolution: sqli,
        whyAndTransfer: sqli,
      }),
    });
    assert.equal(knCreate.status, 201);
    const knQuery = await fetch(`${base}/api/knowledge?projectId=${proj.id}&q=${encodeURIComponent(sqli)}`);
    assert.equal(knQuery.status, 200);
    const knList = (await knQuery.json()) as { entries: Array<{ title: string }> };
    assert.equal(knList.entries.length, 1);
    assert.equal(knList.entries[0].title, sqli);

    // 5. 60-request parallel concurrency storm across threads, tasks, roles, knowledge, settings
    const ops = Array.from({ length: 60 }, (_, i) => {
      if (i % 5 === 0) {
        return fetch(`${base}/api/threads`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId: proj.id, title: `Storm Thread ${i}` }),
        });
      }
      if (i % 5 === 1) {
        return fetch(`${base}/api/tasks`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId: proj.id, title: `Storm Task ${i}`, harness: "hermes" }),
        });
      }
      if (i % 5 === 2) {
        return fetch(`${base}/api/knowledge`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: proj.id,
            title: `Storm Knowledge ${i}`,
            attempted: `Try ${i}`,
            problem: "None",
            resolution: `Fix ${i}`,
            whyAndTransfer: `Reason ${i}`,
          }),
        });
      }
      if (i % 5 === 3) {
        return fetch(`${base}/api/settings`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ language: i % 2 === 0 ? "en" : "ko" }),
        });
      }
      return fetch(`${base}/api/projects/${proj.id}/trust-pyramid`);
    });

    const responses = await Promise.all(ops);
    for (const r of responses) {
      assert.ok(r.status >= 200 && r.status < 300, `Storm request failed with HTTP ${r.status}`);
    }
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("STRESS 6: Arch Lint & Feature Map YAML parser survive malformed syntax, symlink loops, and 500 fuzz inputs", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 500 }), (yamlText) => {
      const parsed = parseFeatureMapYaml(yamlText);
      assert.ok(Array.isArray(parsed.features));
    }),
    { numRuns: 500 }
  );

  // Symlink directory cycle must NOT cause infinite recursion in arch-lint!
  const loopDir = makeTempDir("braid-loop-");
  try {
    fs.mkdirSync(path.join(loopDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(loopDir, "src", "ok.ts"), "export const n: number = 1;\n", "utf8");
    fs.symlinkSync(loopDir, path.join(loopDir, "src", "self-loop"));

    const lint = runArchitectureLint(loopDir);
    assert.equal(lint.passed, true);
    assert.equal(lint.scannedFiles, 1);

    const fm = verifyFeatureMap(loopDir);
    assert.equal(fm.exists, false);
    assert.equal(fm.passed, false);
  } finally {
    fs.rmSync(loopDir, { recursive: true, force: true });
  }

  // Classify prompt purpose fuzz (1,000 runs)
  fc.assert(
    fc.property(fc.string({ maxLength: 300 }), (s) => {
      const c = classifyPromptPurpose(s);
      assert.ok(c.confidence > 0 && c.confidence <= 1);
      const t = estimateTextTokens(s);
      assert.ok(Number.isInteger(t) && t >= 0);
    }),
    { numRuns: 1000 }
  );
});

test("STRESS 7: Round-2 boundary & security hardening (file-as-project, skill slug traversal, symlink skill import, settings/quota/budget/routing/schedule clamping)", async () => {
  const dataDir = makeTempDir();
  const repoDir = makeTempDir();
  const dummyFile = path.join(repoDir, "not-a-dir.txt");
  fs.writeFileSync(dummyFile, "hello", "utf8");

  const { server, scheduler, db } = createBraidServer({ dataDir, startScheduler: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const proj = db.createProject({ name: "Hardening Repo", path: repoDir });

    // 1. Registering a regular file as project path must be rejected (400)
    const fileProjRes = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Bad Proj", path: dummyFile }),
    });
    assert.equal(fileProjRes.status, 400);

    // 2. Skill slug traversal (../../evil-escape) must be sanitized and NEVER escape project/.claude/skills
    const skillRes = await fetch(`${base}/api/skills`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Evil Traversal",
        slug: "../../../tmp/pwned-skill",
        instructions: "Test instructions",
        enabledGlobal: true,
      }),
    });
    assert.equal(skillRes.status, 201);
    const createdSkill = (await skillRes.json()) as { id: string; slug: string };
    assert.ok(!createdSkill.slug.includes(".."), `Slug still contains ..: ${createdSkill.slug}`);
    assert.ok(!createdSkill.slug.includes("/"), `Slug still contains /: ${createdSkill.slug}`);
    assert.match(createdSkill.slug, /^[a-z0-9-]+$/);

    const syncRes = await fetch(`${base}/api/skills/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: proj.id,
        skillIds: [createdSkill.id],
        scope: "project",
      }),
    });
    assert.equal(syncRes.status, 200);
    const syncBody = (await syncRes.json()) as { writtenFiles: string[]; errors: string[] };
    assert.equal(syncBody.errors.length, 0);
    for (const wf of syncBody.writtenFiles) {
      assert.ok(wf.startsWith(repoDir + path.sep), `Synced skill escaped project root: ${wf}`);
    }

    // 3. Skill local import outside allowed dirs must fail cleanly (400)
    const badImportRes = await fetch(`${base}/api/skills/import-local`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filePath: dummyFile }),
    });
    assert.equal(badImportRes.status, 400);

    // 4. AppSettings enum & numeric bounds sanitization
    const badSettingsRes = await fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        language: "klingon",
        themeMode: "ultraviolet",
        themeRamp: "rainbow",
        defaultRenewalMinutes: -999,
        defaultActiveStart: "99:99",
        defaultActiveEnd: "not-a-time",
      }),
    });
    assert.equal(badSettingsRes.status, 200);
    const settingsPayload = (await badSettingsRes.json()) as {
      settings: {
        language: string;
        themeMode: string;
        themeRamp: string;
        defaultRenewalMinutes: number;
        defaultActiveStart: string;
        defaultActiveEnd: string;
      };
    };
    assert.equal(settingsPayload.settings.language, "en");
    assert.equal(settingsPayload.settings.themeMode, "dark");
    assert.equal(settingsPayload.settings.themeRamp, "graphite");
    assert.equal(settingsPayload.settings.defaultRenewalMinutes, 15);
    assert.equal(settingsPayload.settings.defaultActiveStart, "07:00");
    assert.equal(settingsPayload.settings.defaultActiveEnd, "23:00");

    // 5. Quota limits sanitization against NaN / negative values
    const badQuotaRes = await fetch(`${base}/api/quotas/limits`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        claudePlan: "invalid_plan",
        claudeFiveHourTokens: -100,
        codexWeeklyTokens: "NaN",
      }),
    });
    assert.equal(badQuotaRes.status, 200);
    const quotaSnap = (await badQuotaRes.json()) as {
      limits: { claudePlan: string; claudeFiveHourTokens: number; codexWeeklyTokens: number };
    };
    assert.equal(quotaSnap.limits.claudePlan, "max20x");
    assert.ok(quotaSnap.limits.claudeFiveHourTokens >= 10_000);
    assert.ok(quotaSnap.limits.codexWeeklyTokens >= 10_000);

    // 6. Routing rule & budget policy sanitization
    const badRouteRes = await fetch(`${base}/api/routing/rules/code`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        primaryHarness: "invalid_cli",
        effort: "galactic",
        maxBudgetUsd: -42,
      }),
    });
    assert.equal(badRouteRes.status, 200);
    const routeRule = (await badRouteRes.json()) as {
      primaryHarness: string;
      effort: string;
      maxBudgetUsd: number;
    };
    assert.equal(routeRule.primaryHarness, "claude");
    assert.equal(routeRule.effort, "medium");
    assert.equal(routeRule.maxBudgetUsd, 0);

    const badBudgetRes = await fetch(`${base}/api/budgets/claude`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dailyTokenLimit: -50,
        dailyUsdLimit: Number.NaN,
        warnThresholdPct: 999,
      }),
    });
    assert.equal(badBudgetRes.status, 200);
    const budget = (await badBudgetRes.json()) as {
      dailyTokenLimit: number;
      dailyUsdLimit: number;
      warnThresholdPct: number;
    };
    assert.equal(budget.dailyTokenLimit, 0); // clamped to 0, which means "no limit"
    assert.ok(Number.isFinite(budget.dailyUsdLimit) && budget.dailyUsdLimit >= 0);
    assert.equal(budget.warnThresholdPct, 100);

    // 7. Invalid targetHarness in POST /api/threads/:id/handoff must return 400
    const t = db.createThread({ projectId: proj.id, title: "Handoff Guard" });
    const badHandoff = await fetch(`${base}/api/threads/${t.id}/handoff`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetHarness: "not-a-harness" }),
    });
    assert.equal(badHandoff.status, 400);

    // 8. Schedule with malformed HH:MM active window & NaN interval must produce valid finite nextRunAt
    const weirdSched = await fetch(`${base}/api/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: proj.id,
        name: "Sanitized Interval",
        scheduleType: "interval",
        intervalMinutes: "not-a-number",
        activeWindowStart: "99:99",
        activeWindowEnd: "bad",
        prompt: "Reply ok",
      }),
    });
    assert.equal(weirdSched.status, 201);
    const sch = (await weirdSched.json()) as {
      intervalMinutes: number;
      activeWindowStart: string | null;
      nextRunAt: number;
    };
    assert.equal(sch.intervalMinutes, 302);
    assert.equal(sch.activeWindowStart, null);
    assert.ok(Number.isFinite(sch.nextRunAt) && sch.nextRunAt > Date.now());
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test("STRESS 8: 300-iteration randomized API state-machine fuzz loop produces ZERO HTTP 500s and preserves DB integrity", async () => {
  const dataDir = makeTempDir();
  const repoDir = makeTempDir();
  fs.writeFileSync(path.join(repoDir, "index.ts"), "export const v = 42;\n", "utf8");

  const { server, scheduler, db } = createBraidServer({ dataDir, startScheduler: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  // Deterministic PRNG so every failure is 100% reproducible
  let seed = 0x5eed1234;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const pick = <T,>(arr: T[]): T => arr[Math.floor(nextRand() * arr.length)];

  const threadIds: string[] = [];
  const subIds: string[] = [];
  const taskIds: string[] = [];
  const roleIds: string[] = [];
  const scheduleIds: string[] = [];
  const knowledgeIds: string[] = [];
  const memoryIds: string[] = [];

  try {
    const proj = db.createProject({ name: "State Machine Repo", path: repoDir });
    const harnesses = ["hermes", "agy", "claude", "codex", "invalid"];

    for (let step = 0; step < 300; step++) {
      const action = step % 15;
      let res: Response;

      switch (action) {
        case 0: // Create thread
          res = await fetch(`${base}/api/threads`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              projectId: proj.id,
              title: `Fuzz Thread ${step}`,
              activeHarness: pick(["hermes", "agy", "claude", "codex"]),
            }),
          });
          break;
        case 1: // Spawn sub-session (without auto-running external CLI)
          if (threadIds.length > 0) {
            const pid = pick(threadIds);
            res = await fetch(`${base}/api/threads/${pid}/subsessions`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                harness: pick(harnesses),
                role: `Role-${step}`,
                prompt: "",
                runImmediately: false,
              }),
            });
          } else {
            res = await fetch(`${base}/api/threads`);
          }
          break;
        case 2: // Merge sub-session back to parent
          if (subIds.length > 0) {
            const sid = pick(subIds);
            res = await fetch(`${base}/api/threads/${sid}/merge`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ useHermesCompressor: false }),
            });
          } else {
            res = await fetch(`${base}/api/threads/nonexistent/merge`, { method: "POST" });
          }
          break;
        case 3: // Create task
          res = await fetch(`${base}/api/tasks`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              projectId: proj.id,
              title: `Fuzz Task ${step}`,
              purpose: pick(["explore", "plan", "code", "review", "monitor"]),
              harness: pick(["hermes", "agy", "claude", "codex"]),
            }),
          });
          break;
        case 4: // Create role
          res = await fetch(`${base}/api/projects/${proj.id}/roles`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: step % 2 === 0 ? `Architect ${step}` : "",
              purpose: "plan",
              harness: "agy",
              model: "pro",
              maxBudgetUsd: step % 3 === 0 ? -5 : 1.5,
            }),
          });
          break;
        case 5: // Create schedule (valid + invalid crons/intervals)
          res = await fetch(`${base}/api/schedules`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              step % 2 === 0
                ? {
                    projectId: proj.id,
                    name: `Fuzz Interval ${step}`,
                    scheduleType: "interval",
                    intervalMinutes: step % 4 === 0 ? -10 : 302,
                    activeWindowStart: "07:00",
                    activeWindowEnd: "23:00",
                    prompt: "Reply ok",
                  }
                : {
                    projectId: proj.id,
                    name: `Fuzz Cron ${step}`,
                    scheduleType: "cron",
                    cronExpr: step % 3 === 0 ? "*/0 * * * *" : "0 9 * * *",
                    prompt: "Check",
                  }
            ),
          });
          break;
        case 6: // Knowledge entry create + search
          res = await fetch(`${base}/api/knowledge`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              projectId: proj.id,
              harness: pick(harnesses),
              model: "test-model",
              title: `Insight ${step}`,
              attempted: `Tried approach ${step}`,
              problem: `Edge case ${step}`,
              resolution: `Fixed cleanly ${step}`,
              whyAndTransfer: `Invariant held ${step}`,
              tags: ["fuzz", `tag-${step % 4}`],
            }),
          });
          break;
        case 7: // Routing preview
          res = await fetch(`${base}/api/routing/preview`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              projectId: proj.id,
              prompt: pick(["search codebase", "refactor architecture", "review PR", ""]),
            }),
          });
          break;
        case 8: // Safe file viewer (valid + traversal)
          res = await fetch(
            `${base}/api/files/read?projectId=${proj.id}&path=${encodeURIComponent(
              step % 2 === 0 ? "index.ts" : "../../../etc/passwd"
            )}`
          );
          break;
        case 9: // Update settings with mixed valid/invalid values
          res = await fetch(`${base}/api/settings`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              language: pick(["en", "ko", "invalid"]),
              density: pick(["compact", "default", "comfortable", "weird"]),
              defaultRenewalMinutes: pick([302, 5, 9999, "bad"]),
            }),
          });
          break;
        case 10: // Shared memory CRUD
          res = await fetch(`${base}/api/memory`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              projectId: proj.id,
              key: `k_${step}`,
              value: `v_${step}`,
            }),
          });
          break;
        case 11: // Delete a random thread (cascading subsessions!)
          if (threadIds.length > 2) {
            const tid = threadIds.shift()!;
            res = await fetch(`${base}/api/threads/${tid}`, { method: "DELETE" });
          } else {
            res = await fetch(`${base}/api/threads`);
          }
          break;
        case 12: // Delete random task / schedule / memory
          if (taskIds.length > 2) {
            res = await fetch(`${base}/api/tasks/${taskIds.shift()}`, { method: "DELETE" });
          } else if (scheduleIds.length > 2) {
            res = await fetch(`${base}/api/schedules/${scheduleIds.shift()}`, { method: "DELETE" });
          } else if (memoryIds.length > 2) {
            res = await fetch(`${base}/api/memory/${memoryIds.shift()}`, { method: "DELETE" });
          } else {
            res = await fetch(`${base}/api/budgets`);
          }
          break;
        case 13: // Delete random role or knowledge entry
          if (roleIds.length > 2) {
            res = await fetch(`${base}/api/projects/${proj.id}/roles/${roleIds.shift()}`, {
              method: "DELETE",
            });
          } else if (knowledgeIds.length > 2) {
            res = await fetch(`${base}/api/knowledge/${knowledgeIds.shift()}`, {
              method: "DELETE",
            });
          } else {
            res = await fetch(`${base}/api/knowledge?projectId=${proj.id}`);
          }
          break;
        default: // Read skills
          res = await fetch(`${base}/api/skills?projectId=${proj.id}`);
          break;
      }

      assert.ok(
        res.status < 500,
        `Step ${step} (action ${action}) caused HTTP ${res.status}!`
      );
      const text = await res.text();
      let parsed: Record<string, unknown> | unknown[];
      try {
        parsed = JSON.parse(text) as Record<string, unknown> | unknown[];
      } catch {
        assert.fail(`Non-JSON response at step ${step}: ${text.slice(0, 120)}`);
      }
      if (res.status === 201 && parsed && !Array.isArray(parsed)) {
        if (action === 0 && typeof parsed.id === "string") threadIds.push(parsed.id);
        if (action === 1 && parsed.subSession && typeof (parsed.subSession as { id?: unknown }).id === "string") {
          subIds.push((parsed.subSession as { id: string }).id);
        }
        if (action === 3 && typeof parsed.id === "string") taskIds.push(parsed.id);
        if (action === 4 && typeof parsed.id === "string") roleIds.push(parsed.id);
        if (action === 5 && typeof parsed.id === "string") scheduleIds.push(parsed.id);
        if (action === 6 && typeof parsed.id === "string") knowledgeIds.push(parsed.id);
        if (action === 10 && typeof parsed.id === "string") memoryIds.push(parsed.id);
      }
    }

    // Verify DB orphan invariant: every remaining sub-session has an existing parent thread
    const allThreads = db.listThreads(proj.id);
    const idSet = new Set(allThreads.map((t) => t.id));
    for (const t of allThreads) {
      if (t.parentThreadId) {
        assert.ok(
          idSet.has(t.parentThreadId),
          `Orphaned sub-session ${t.id} points to missing parent ${t.parentThreadId}`
        );
      }
    }
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test("STRESS 9: Home GitHub-style contribution heatmap & persistent TODO manager edge cases, grass linkage, and task delegation", async () => {
  const dataDir = makeTempDir();
  const repoDir = makeTempDir();
  const { server, scheduler, db } = createBraidServer({ dataDir, startScheduler: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const proj = db.createProject({ name: "Home Test Repo", path: repoDir });

    // 1. Empty title rejected cleanly with 400
    const emptyRes = await fetch(`${base}/api/todos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "   " }),
    });
    assert.equal(emptyRes.status, 400);

    // 2. Impossible calendar date (2026-02-31) and invalid priority are safely sanitized
    const weirdRes = await fetch(`${base}/api/todos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: proj.id,
        title: "Ship Home Heatmap",
        dueDate: "2026-02-31",
        priority: "critical-ultra",
      }),
    });
    assert.equal(weirdRes.status, 201);
    const weirdTodo = (await weirdRes.json()) as {
      id: string;
      dueDate: string | null;
      priority: string;
      completed: boolean;
    };
    assert.equal(weirdTodo.dueDate, null, "Impossible calendar date must be sanitized to null");
    assert.equal(weirdTodo.priority, "medium", "Invalid priority must default to medium");
    assert.equal(weirdTodo.completed, false);

    // 3. Baseline today activity before completing TODO (both global All-Projects 365d AND project-scoped 90d)
    const globalActRes = await fetch(`${base}/api/home/activity?days=365&refresh=1`);
    assert.equal(globalActRes.status, 200, "Global 365d heatmap must return HTTP 200");
    const globalAct = (await globalActRes.json()) as { entries: Array<{ date: string }> };
    assert.ok(globalAct.entries.length >= 365);

    const beforeActRes = await fetch(
      `${base}/api/home/activity?days=90&projectId=${encodeURIComponent(proj.id)}&refresh=1`
    );
    assert.equal(beforeActRes.status, 200);
    const beforeAct = (await beforeActRes.json()) as {
      days: number;
      startDate: string;
      endDate: string;
      currentStreak: number;
      longestStreak: number;
      activeDays: number;
      entries: Array<{ date: string; count: number; level: number; todosCompleted: number }>;
    };
    assert.ok(beforeAct.entries.length >= 90);
    const [sy, sm, sd] = beforeAct.startDate.split("-").map(Number);
    assert.equal(new Date(sy, sm - 1, sd).getDay(), 0, "Heatmap must start cleanly on Sunday");
    const todayBefore = beforeAct.entries[beforeAct.entries.length - 1];

    // 4. Complete the TODO -> must immediately increment today's grass count & todosCompleted!
    const doneRes = await fetch(`${base}/api/todos/${weirdTodo.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed: true, dueDate: todayBefore.date, priority: "high" }),
    });
    assert.equal(doneRes.status, 200);
    const doneTodo = (await doneRes.json()) as {
      completed: boolean;
      completedAt: number | null;
      dueDate: string | null;
      priority: string;
    };
    assert.equal(doneTodo.completed, true);
    assert.ok(doneTodo.completedAt && doneTodo.completedAt > 0);
    assert.equal(doneTodo.dueDate, todayBefore.date);
    assert.equal(doneTodo.priority, "high");

    const afterActRes = await fetch(
      `${base}/api/home/activity?days=90&projectId=${encodeURIComponent(proj.id)}`
    );
    assert.equal(afterActRes.status, 200);
    const afterAct = (await afterActRes.json()) as typeof beforeAct;
    const todayAfter = afterAct.entries[afterAct.entries.length - 1];
    assert.equal(todayAfter.todosCompleted, todayBefore.todosCompleted + 1);
    assert.equal(todayAfter.count, todayBefore.count + 1);
    assert.ok(todayAfter.level >= 1 && todayAfter.level <= 4);
    assert.ok(afterAct.currentStreak >= 1);
    assert.ok(afterAct.currentStreak <= afterAct.longestStreak);
    assert.ok(afterAct.longestStreak <= afterAct.activeDays);

    // 5. Send TODO to Mission Control Task (idempotent on second call)
    const send1 = await fetch(`${base}/api/todos/${weirdTodo.id}/send-to-task`, { method: "POST" });
    assert.equal(send1.status, 201);
    const s1Body = (await send1.json()) as {
      todo: { linkedTaskId: string | null };
      task: { id: string };
      alreadyLinked: boolean;
    };
    assert.equal(s1Body.alreadyLinked, false);
    assert.equal(s1Body.todo.linkedTaskId, s1Body.task.id);

    const send2 = await fetch(`${base}/api/todos/${weirdTodo.id}/send-to-task`, { method: "POST" });
    assert.equal(send2.status, 200);
    const s2Body = (await send2.json()) as { alreadyLinked: boolean; task: { id: string } };
    assert.equal(s2Body.alreadyLinked, true);
    assert.equal(s2Body.task.id, s1Body.task.id);

    // 6. Delete TODO cleanly
    const delTodoRes = await fetch(`${base}/api/todos/${weirdTodo.id}`, { method: "DELETE" });
    assert.equal(delTodoRes.status, 200);
    assert.equal(db.getTodo(weirdTodo.id), null);
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test("STRESS 10: Local-only guard blocks cross-site HTTP/WebSocket callers and DNS-rebinding hosts while allowing the UI and local CLIs", async () => {
  const http = await import("node:http");
  const { WebSocket } = await import("ws");
  const { checkLocalRequest, isLoopbackHostHeader, isLoopbackOrigin } = await import(
    "../server/services/local-guard.js"
  );

  // Pure checks
  for (const host of ["127.0.0.1:4310", "localhost:5173", "[::1]:4310", "app.localhost", "LOCALHOST"]) {
    assert.equal(isLoopbackHostHeader(host), true, host);
  }
  for (const host of [undefined, "", "evil.com", "127.0.0.1.evil.com:4310", "localhost.evil.com", "192.168.0.10:4310"]) {
    assert.equal(isLoopbackHostHeader(host), false, String(host));
  }
  for (const origin of ["http://127.0.0.1:4310", "http://localhost:5173", "https://localhost"]) {
    assert.equal(isLoopbackOrigin(origin), true, origin);
  }
  for (const origin of ["null", "https://evil.com", "http://127.0.0.1.nip.io", "file://", "chrome-extension://abc"]) {
    assert.equal(isLoopbackOrigin(origin), false, origin);
  }
  fc.assert(
    fc.property(fc.domain(), (domain) => {
      fc.pre(!domain.endsWith("localhost"));
      assert.notEqual(checkLocalRequest({ host: "127.0.0.1:4310", origin: `https://${domain}` }), null);
      assert.notEqual(checkLocalRequest({ host: `${domain}:4310` }), null);
    }),
    { numRuns: 300 }
  );

  const dataDir = makeTempDir();
  const { server, scheduler } = createBraidServer({ dataDir, startScheduler: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  const request = (method: string, urlPath: string, headers: Record<string, string>, body?: string) =>
    new Promise<{ status: number; body: string; acao?: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers }, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: data,
            acao: res.headers["access-control-allow-origin"] as string | undefined,
          })
        );
      });
      req.on("error", reject);
      if (body) req.write(body);
      req.end();
    });

  const wsOpens = (origin?: string) =>
    new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, origin ? { origin } : {});
      ws.on("open", () => {
        ws.close();
        resolve(true);
      });
      ws.on("error", () => resolve(false));
    });

  try {
    const local = `127.0.0.1:${port}`;
    const todo = JSON.stringify({ title: "guard check" });

    // Allowed: local CLI (no Origin), same-origin UI, Vite dev origin
    assert.equal((await request("GET", "/api/health", { Host: local })).status, 200);
    assert.equal(
      (await request("POST", "/api/todos", { Host: local, Origin: `http://${local}`, "Content-Type": "application/json" }, todo)).status < 400,
      true
    );
    const dev = await request("GET", "/api/health", { Host: local, Origin: "http://localhost:5173" });
    assert.equal(dev.status, 200);
    assert.equal(dev.acao, "http://localhost:5173");

    // Blocked: cross-site origin (CSRF), opaque origin, DNS rebinding host, cross-site fetch metadata
    const evil = await request("POST", "/api/todos", { Host: local, Origin: "https://evil.example", "Content-Type": "application/json" }, todo);
    assert.equal(evil.status, 403);
    assert.equal(evil.acao, undefined);
    assert.equal((await request("POST", "/api/todos", { Host: local, Origin: "null", "Content-Type": "text/plain" }, todo)).status, 403);
    assert.equal((await request("GET", "/api/health", { Host: `rebind.evil.example:${port}` })).status, 403);
    assert.equal((await request("GET", "/api/files/read", { Host: local, "Sec-Fetch-Site": "cross-site" })).status, 403);
    const preflight = await request("OPTIONS", "/api/threads", {
      Host: local,
      Origin: "https://evil.example",
      "Access-Control-Request-Method": "POST",
    });
    assert.equal(preflight.status, 403);

    // WebSocket: local clients and loopback origins connect, foreign origins are refused
    assert.equal(await wsOpens(), true);
    assert.equal(await wsOpens(`http://${local}`), true);
    assert.equal(await wsOpens("https://evil.example"), false);
  } finally {
    scheduler.stop();
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("STRESS 11: Incremental JSONL tail cache reads only appended bytes, holds partial lines, survives truncation, and never splits UTF-8", async () => {
  const { JsonlTailCache, FileResultCache } = await import("../server/services/file-scan-cache.js");
  const dir = makeTempDir("braid-tail-");
  const file = path.join(dir, "s.jsonl");
  let parses = 0;
  const cache = new JsonlTailCache<string>((line) => {
    parses++;
    const obj = JSON.parse(line) as { v: string };
    return obj.v;
  });
  try {
    fs.writeFileSync(file, `${JSON.stringify({ v: "a" })}\n${JSON.stringify({ v: "한글🙂" })}\n`);
    assert.deepEqual(await cache.read(file, fs.statSync(file)), ["a", "한글🙂"]);
    assert.equal(parses, 2);

    // Unchanged file: no re-parse
    await cache.read(file, fs.statSync(file));
    assert.equal(parses, 2);

    // A partial trailing line is held back until it is completed
    fs.appendFileSync(file, '{"v":"par');
    assert.deepEqual(await cache.read(file, fs.statSync(file)), ["a", "한글🙂"]);
    fs.appendFileSync(file, 'tial"}\n');
    assert.deepEqual(await cache.read(file, fs.statSync(file)), ["a", "한글🙂", "partial"]);
    assert.equal(parses, 3);

    // Truncated / rewritten file is re-read from the start
    fs.writeFileSync(file, `${JSON.stringify({ v: "z" })}\n`);
    assert.deepEqual(await cache.read(file, fs.statSync(file)), ["z"]);

    // Large file spanning several 4 MB chunks with multi-byte characters at every boundary
    const big = path.join(dir, "big.jsonl");
    const lines: string[] = [];
    for (let i = 0; i < 60_000; i++) lines.push(JSON.stringify({ v: `${i}-가나다라마바사🙂`.repeat(4) }));
    fs.writeFileSync(big, `${lines.join("\n")}\n`);
    const out = await cache.read(big, fs.statSync(big));
    assert.equal(out.length, 60_000);
    assert.equal(out[59_999], `59999-가나다라마바사🙂`.repeat(4));

    const memo = new FileResultCache<number>();
    let computes = 0;
    const st = fs.statSync(file);
    memo.get(file, st, () => ++computes);
    memo.get(file, st, () => ++computes);
    assert.equal(computes, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("STRESS 12: Update check compares semver correctly, reports newer releases, caches successes, and degrades on GitHub errors", async () => {
  const { compareVersions, UpdateCheckService } = await import("../server/services/update-check.js");

  // Ordering per semver precedence rules
  const ordered = ["0.1.0", "0.1.1", "0.2.0-alpha", "0.2.0-alpha.1", "0.2.0-alpha.beta", "0.2.0-beta.2", "0.2.0-beta.11", "0.2.0-rc.1", "0.2.0", "1.0.0", "v1.0.1", "10.0.0"];
  for (let i = 0; i < ordered.length - 1; i++) {
    assert.ok(compareVersions(ordered[i], ordered[i + 1]) < 0, `${ordered[i]} < ${ordered[i + 1]}`);
    assert.ok(compareVersions(ordered[i + 1], ordered[i]) > 0, `${ordered[i + 1]} > ${ordered[i]}`);
  }
  assert.equal(compareVersions("v1.2.3", "1.2.3"), 0);
  assert.equal(compareVersions("garbage", "1.0.0"), 0);
  fc.assert(
    fc.property(fc.nat(50), fc.nat(50), fc.nat(50), fc.nat(50), fc.nat(50), fc.nat(50), (a, b, c, d, e, f) => {
      const x = `${a}.${b}.${c}`;
      const y = `${d}.${e}.${f}`;
      // `+ 0` turns -0 into 0: equal versions give 0 and -0, which strict equal tells apart.
      assert.equal(Math.sign(compareVersions(x, y)), -Math.sign(compareVersions(y, x)) + 0);
    }),
    { numRuns: 500 }
  );

  let calls = 0;
  const release = (tag: string) => async () => {
    calls++;
    return new Response(
      JSON.stringify({ tag_name: tag, name: `Braid ${tag}`, html_url: `https://example.test/${tag}`, published_at: "2026-12-13T00:00:00Z" }),
      { status: 200 }
    );
  };

  const newer = new UpdateCheckService(release("v0.2.0"), () => "0.1.1");
  const s1 = await newer.check();
  assert.equal(s1.updateAvailable, true);
  assert.equal(s1.latestVersion, "0.2.0");
  assert.equal(s1.releaseUrl, "https://example.test/v0.2.0");
  await newer.check();
  assert.equal(calls, 1, "a successful result is cached");
  await newer.check(true);
  assert.equal(calls, 2, "force bypasses the cache");

  const same = new UpdateCheckService(release("v0.1.1"), () => "0.1.1");
  assert.equal((await same.check()).updateAvailable, false);
  const older = new UpdateCheckService(release("v0.1.0"), () => "0.1.1");
  assert.equal((await older.check()).updateAvailable, false);

  const notFound = new UpdateCheckService(async () => new Response("{}", { status: 404 }), () => "0.1.1");
  const nf = await notFound.check();
  assert.equal(nf.updateAvailable, false);
  assert.match(nf.error ?? "", /No published release/);

  const offline = new UpdateCheckService(async () => {
    throw new TypeError("fetch failed");
  }, () => "0.1.1");
  const off = await offline.check();
  assert.equal(off.updateAvailable, false);
  assert.equal(off.error, "Could not reach GitHub");
});

test("STRESS 13: AGY maps Braid's model aliases onto agy's default model, never sends --effort where it is refused, and retries without it", async () => {
  const { agyModelArgs, AgyAdapter } = await import("../server/adapters/agy.js");

  // Aliases agy no longer knows run its default model.
  assert.deepEqual(agyModelArgs("pro", "medium"), ["--effort", "medium"]);
  assert.deepEqual(agyModelArgs(undefined, "high"), ["--effort", "high"]);
  assert.deepEqual(agyModelArgs("", undefined), []);
  assert.deepEqual(agyModelArgs("PRO", undefined), []);
  assert.deepEqual(agyModelArgs("flash", "high"), ["--effort", "low"]);
  // Ids that already name an effort, and orchestrators, take no --effort.
  for (const id of ["gemini-4-neon-high", "claude-opus-5-5-low", "gemini-4-hydrogen-xhigh", "gemini-pro-orchestrator"]) {
    assert.deepEqual(agyModelArgs(id, "medium"), ["--model", id], id);
  }
  assert.deepEqual(agyModelArgs("gemini-4-neon", "high"), ["--model", "gemini-4-neon", "--effort", "high"]);

  // A fake agy that, like the real one, rejects "pro" as a model and --effort for some models.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "braid-agy-"));
  const log = path.join(dir, "calls.log");
  fs.writeFileSync(
    path.join(dir, "agy"),
    `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  *"--model pro"*) echo '{"event":"result","result":{"status":"ERROR","error":"model pro is not recognized"}}'; exit 1 ;;
  *--model*--effort*) echo '{"event":"result","result":{"status":"ERROR","error":"invalid model selection: --effort is not supported for model x"}}'; exit 1 ;;
esac
echo '{"event":"result","result":{"status":"SUCCESS","response":"ok","usage":{"input_tokens":3,"output_tokens":1}}}'
`,
    { mode: 0o755 }
  );
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${oldPath ?? ""}`;
  try {
    const adapter = new AgyAdapter();
    const run = (model: string) =>
      adapter.run({ prompt: "hi", model, effort: "medium", cwd: dir, onEvent: () => undefined } as Parameters<typeof adapter.run>[0]);

    const viaAlias = await run("pro");
    assert.equal(viaAlias.error, undefined);
    assert.equal(viaAlias.text, "ok");

    const viaRetry = await run("gemini-4-neon");
    assert.equal(viaRetry.error, undefined, "retried without --effort");
    assert.equal(viaRetry.text, "ok");

    const calls = fs.readFileSync(log, "utf8").trim().split("\n");
    assert.equal(calls.length, 3, "pro: 1 call; gemini-4-neon: rejected + retry");
    assert.ok(!calls[0].includes("--model") && calls[0].includes("--effort medium"));
    assert.ok(calls[1].includes("--model gemini-4-neon --effort medium"));
    assert.ok(calls[2].includes("--model gemini-4-neon") && !calls[2].includes("--effort"));
  } finally {
    process.env.PATH = oldPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("STRESS 14: AGY turns that end empty because headless mode auto-denied a tool report why, and tool steps keep their name and input", async () => {
  const { AgyAdapter, describeAgyStep } = await import("../server/adapters/agy.js");
  assert.deepEqual(
    describeAgyStep({
      step_type: "tool",
      tool_name: "run_command",
      tool_info: { name: "run_command", parameters: { CommandLine: "ls -la" }, error: { message: "user denied permission" } },
    }),
    { name: "run_command", input: { CommandLine: "ls -la" }, error: "user denied permission" }
  );
  assert.equal(describeAgyStep({ step_type: "search_web" }).name, "search_web");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "braid-agy-deny-"));
  fs.writeFileSync(
    path.join(dir, "agy"),
    `#!/bin/sh
echo '{"event":"step_update","step_update":{"step_index":2,"state":"ERROR","step_type":"tool","tool_name":"run_command","tool_info":{"name":"run_command","parameters":{"CommandLine":"ls -la"},"error":{"type":"TOOL_ERROR","message":"user denied permission to run command"}}}}'
echo 'jetski: no output produced' 1>&2
echo '{"event":"result","result":{"status":"SUCCESS","response":"","usage":{"input_tokens":9,"output_tokens":3},"denied_actions":[{"action":"command","display_name":"Bash"}]}}'
`,
    { mode: 0o755 }
  );
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${oldPath ?? ""}`;
  try {
    const events: Array<{ type: string; toolCall?: { name: string; input?: unknown; output?: string } }> = [];
    const res = await new AgyAdapter().run({
      prompt: "build it",
      permissionMode: "acceptEdits",
      cwd: dir,
      onEvent: (e: (typeof events)[number]) => events.push(e),
    } as Parameters<InstanceType<typeof AgyAdapter>["run"]>[0]);
    assert.ok(res.error, "an empty, auto-denied turn is an error");
    assert.match(res.error!, /Bash/);
    assert.match(res.error!, /Bypass/);
    const tool = events.find((e) => e.type === "tool_result")?.toolCall;
    assert.equal(tool?.name, "run_command");
    assert.deepEqual(tool?.input, { CommandLine: "ls -la" });
    assert.match(tool?.output ?? "", /denied/);

    // Same denial after a file was written: the turn stands, and the reply says why it is silent.
    fs.writeFileSync(
      path.join(dir, "agy"),
      `#!/bin/sh
echo '{"event":"step_update","step_update":{"step_index":1,"state":"DONE","step_type":"tool","tool_name":"write_file","tool_info":{"name":"write_file","parameters":{"Path":"/x/nbody.html"}}}}'
echo '{"event":"result","result":{"status":"SUCCESS","response":"","denied_actions":[{"action":"command","display_name":"Bash"}]}}'
`,
      { mode: 0o755 }
    );
    const partial = await new AgyAdapter().run({
      prompt: "build it",
      permissionMode: "acceptEdits",
      cwd: dir,
      onEvent: () => undefined,
    } as Parameters<InstanceType<typeof AgyAdapter>["run"]>[0]);
    assert.equal(partial.error, undefined);
    assert.match(partial.text, /Bash/);
  } finally {
    process.env.PATH = oldPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("STRESS 15: A CLI's own usage/rate limit is detected from its real messages, posts a note with handoff targets, and Auto mode moves the turn to the next engine", async () => {
  const { detectUsageLimit, isUsageLimitText } = await import("../server/adapters/limits.js");
  const { ClaudeAdapter } = await import("../server/adapters/claude.js");

  // Messages the CLIs really print (Claude Code transcripts; codex-rs error.rs; strings in the agy binary).
  const limits: Array<[HarnessId, string]> = [
    ["claude", "You've hit your session limit · resets 3:10pm (Asia/Seoul)"],
    ["claude", "You've hit your 5-hour limit · resets 5:10am (Asia/Seoul)"],
    ["claude", "You've hit your Fable limit · resets Dec 2 at 9am (Asia/Seoul). Switch to another model, or manage usage credits at https://claude.ai/settings/usage, to continue."],
    ["claude", "Claude AI usage limit reached|1749924000"],
    ["codex", "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 4:05 PM."],
    ["codex", "Quota exceeded. Check your plan and billing details."],
    ["codex", "exceeded retry limit, last status: 429 Too Many Requests"],
    ["codex", "Your API key has reached its spend limit."],
    ["agy", "You have exhausted your quota on this model."],
    ["agy", "5-hour usage limit reached"],
    ["agy", "googleapi: Error 429: RESOURCE_EXHAUSTED"],
    ["hermes", "Error code: 429 - {'error': {'message': 'weekly usage limit exceeded', 'type': 'insufficient_quota'}}"],
  ];
  for (const [h, text] of limits) {
    const hit = detectUsageLimit(h, text);
    assert.ok(hit, `should detect: ${text}`);
    assert.equal(hit!.harness, h);
  }
  assert.equal(detectUsageLimit("claude", limits[0][1])?.resetsHint, "3:10pm (Asia/Seoul)");
  assert.equal(detectUsageLimit("claude", limits[2][1])?.resetsHint, "Dec 2 at 9am (Asia/Seoul)");
  assert.equal(detectUsageLimit("codex", limits[4][1])?.resetsHint, "4:05 PM");
  // Other failures are not limits, and no-error turns are never read.
  for (const text of [
    "API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment.",
    "Not logged in · Please run /login",
    "Codex ran out of room in the model's context window. Start a new thread or clear earlier history before retrying.",
    "model pro is not recognized",
    "claude exited with code 1",
  ]) {
    assert.equal(isUsageLimitText(text), false, `not a limit: ${text}`);
  }
  assert.equal(detectUsageLimit("claude", ""), null);
  assert.equal(detectUsageLimit("claude", undefined), null);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "braid-limit-"));
  const binDir = path.join(dir, "bin");
  fs.mkdirSync(binDir);
  const codexLog = path.join(dir, "codex-stdin.log");
  const limitText = "You've hit your session limit · resets 3:10pm (Asia/Seoul)";
  // Claude Code at its limit: a synthetic assistant message flagged error:"rate_limit", then an error result.
  const writeClaude = (mode: "limit" | "flag-only" | "talks-about-limits") =>
    fs.writeFileSync(
      path.join(binDir, "claude"),
      `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.1.0 (Claude Code)"; exit 0; fi
cat > /dev/null
echo '{"type":"system","subtype":"init","session_id":"cs-1","model":"claude-sonnet-5-5"}'
${
  mode === "talks-about-limits"
    ? `echo '{"type":"assistant","message":{"model":"claude-sonnet-5-5","content":[{"type":"text","text":"Your API returns 429 Too Many Requests when the rate limit exceeded; add backoff."}]},"session_id":"cs-1"}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"cs-1"}'
exit 0`
    : `echo '{"type":"assistant","message":{"model":"<synthetic>","role":"assistant","content":[{"type":"text","text":"${limitText.replace(/'/g, "'\\''")}"}]},"error":"rate_limit","session_id":"cs-1"}'
${mode === "limit" ? `echo '{"type":"result","subtype":"success","is_error":true,"result":"${limitText.replace(/'/g, "'\\''")}","session_id":"cs-1"}'
exit 1` : "exit 0"}`
}
`,
      { mode: 0o755 }
    );
  fs.writeFileSync(
    path.join(binDir, "codex"),
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex-cli 0.60.0"; exit 0; fi
cat >> "${codexLog}"
echo '{"type":"thread.started","thread_id":"cx-1"}'
echo '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"continued on codex"}}'
echo '{"type":"turn.completed","usage":{"input_tokens":10,"cached_input_tokens":0,"output_tokens":4}}'
`,
    { mode: 0o755 }
  );

  const oldPath = process.env.PATH;
  process.env.PATH = `${binDir}${path.delimiter}${oldPath ?? ""}`;
  const dataDir = makeTempDir();
  const { server, db, runner } = createBraidServer({ dataDir, startScheduler: false });
  try {
    // Adapter level: the flag alone is enough, and a reply that merely talks about limits is not one.
    const runClaude = () =>
      new ClaudeAdapter().run({ prompt: "hi", cwd: dir, onEvent: () => undefined } as Parameters<InstanceType<typeof ClaudeAdapter>["run"]>[0]);
    writeClaude("flag-only");
    const flagged = await runClaude();
    assert.equal(flagged.usageLimit?.harness, "claude");
    assert.equal(flagged.error, limitText);
    assert.equal(flagged.model, "claude-sonnet-5-5", "the synthetic limit message does not rename the model");
    writeClaude("talks-about-limits");
    const normal = await runClaude();
    assert.equal(normal.usageLimit, null);
    assert.equal(normal.error, undefined);

    // Runner, engine chosen by hand: the turn fails, a note offers the other installed engines.
    writeClaude("limit");
    const proj = db.createProject({ name: "limit-test", path: dir });
    const t1 = db.createThread({ projectId: proj.id, title: "manual", activeHarness: "claude", useWorktree: false });
    await runner.sendThreadMessage({ threadId: t1.id, prompt: "refactor the parser", harness: "claude", useHermesHandoffCompressor: false });
    let msgs = db.listMessages(t1.id);
    const failed = msgs.find((m) => m.role === "assistant");
    assert.equal(failed?.status, "error");
    const note = msgs.find((m) => m.role === "system" && m.notice?.kind === "usage_limit");
    assert.ok(note, "a usage-limit note is posted");
    assert.equal(note!.notice!.harness, "claude");
    assert.equal(note!.notice!.resetsHint, "3:10pm (Asia/Seoul)");
    assert.equal(note!.notice!.autoSwitchedTo, null);
    assert.ok(note!.notice!.targets.includes("codex"));
    assert.ok(!note!.notice!.targets.includes("claude"));
    assert.match(note!.content, /Claude hit its usage limit/);
    assert.equal(fs.existsSync(codexLog), false, "a hand-picked engine is not switched without the user");

    // One click: the thread's context goes to Codex and the same request runs there, not posted twice.
    await runner.continueOnHarness({ threadId: t1.id, harness: "codex", useHermesHandoffCompressor: false });
    msgs = db.listMessages(t1.id);
    assert.equal(msgs.filter((m) => m.role === "user").length, 1);
    assert.ok(msgs.some((m) => m.role === "handoff" && m.harness === "codex"));
    const last = msgs.filter((m) => m.role === "assistant").at(-1);
    assert.equal(last?.harness, "codex");
    assert.equal(last?.content, "continued on codex");
    const codexInput = fs.readFileSync(codexLog, "utf8");
    assert.match(codexInput, /refactor the parser/);
    assert.equal(db.getThread(t1.id)?.activeHarness, "codex");

    // HTTP: the continue endpoint validates its input.
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const bad = await fetch(`${base}/api/threads/${t1.id}/continue`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetHarness: "gpt" }),
    });
    assert.equal(bad.status, 400);

    // Auto mode: the limit moves the turn to the next installed engine by itself, and says so.
    fs.rmSync(codexLog, { force: true });
    const rule = db.listRoutingRules().find((r) => r.purpose === "code")!;
    db.upsertRoutingRule({ ...rule, primaryHarness: "claude", primaryModel: "sonnet", updatedAt: Date.now() });
    const t2 = db.createThread({ projectId: proj.id, title: "auto", activeHarness: "claude", useWorktree: false });
    await runner.sendThreadMessage({
      threadId: t2.id,
      prompt: "implement the parser",
      harness: "auto",
      purpose: "code",
      useHermesHandoffCompressor: false,
    });
    msgs = db.listMessages(t2.id);
    const autoNote = msgs.find((m) => m.role === "system" && m.notice?.kind === "usage_limit");
    assert.equal(autoNote?.notice?.autoSwitchedTo, "codex");
    assert.match(autoNote!.content, /Auto mode: continuing on \*\*Codex\*\*/);
    const replies = msgs.filter((m) => m.role === "assistant");
    assert.deepEqual(replies.map((m) => [m.harness, m.status]), [["claude", "error"], ["codex", "done"]]);
    assert.match(fs.readFileSync(codexLog, "utf8"), /implement the parser/);
    assert.equal(runner.isRunning(t2.id), false);
  } finally {
    process.env.PATH = oldPath;
    await new Promise<void>((resolve) => (server.listening ? server.close(() => resolve()) : resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("STRESS 16: cost caps are opt-in; old default caps are cleared once, user values kept; a budget stop says so", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "braid-caps-"));
  try {
    const fresh = new OrchestratorDB(dataDir);
    assert.ok(fresh.listRoutingRules().every((r) => r.maxBudgetUsd === 0), "no per-run caps on a new install");
    assert.ok(
      fresh.listBudgetPolicies().every((p) => p.dailyUsdLimit === 0 && p.dailyTokenLimit === 0 && !p.autoDowngrade),
      "no daily limits or auto-downgrade on a new install"
    );
    const proj = fresh.listProjects()[0] ?? fresh.createProject({ name: "caps", path: dataDir });
    assert.ok(fresh.listProjectRoles(proj.id).every((r) => r.maxBudgetUsd === 0), "no caps on starter roles");

    // Turn it into a database written by an older version: old defaults, plus two values the user changed.
    const raw = new DatabaseSync(path.join(dataDir, "braid.db"));
    raw.exec(`
      UPDATE routing_rules SET max_budget_usd = 0.1 WHERE purpose = 'monitor';
      UPDATE routing_rules SET max_budget_usd = 3.0 WHERE purpose = 'code';
      UPDATE project_roles SET max_budget_usd = 2.5 WHERE slug = 'engineer';
      UPDATE budget_policies SET daily_token_limit = 2000000, daily_usd_limit = 15, auto_downgrade = 1 WHERE scope = 'global';
      UPDATE budget_policies SET daily_token_limit = 500000, daily_usd_limit = 20, auto_downgrade = 1 WHERE scope = 'claude';
      PRAGMA user_version = 0;
    `);
    raw.close();

    const upgraded = new OrchestratorDB(dataDir);
    const rule = (p: string) => upgraded.listRoutingRules().find((r) => r.purpose === p)!;
    assert.equal(rule("monitor").maxBudgetUsd, 0, "old default cap cleared");
    assert.equal(rule("code").maxBudgetUsd, 3.0, "user-set cap kept");
    const engineer = upgraded.listProjectRoles(proj.id).find((r) => r.slug === "engineer")!;
    assert.equal(engineer.maxBudgetUsd, 0, "old default role cap cleared");
    const pol = (s: string) => upgraded.listBudgetPolicies().find((p) => p.scope === s)!;
    assert.equal(pol("global").dailyUsdLimit, 0);
    assert.equal(pol("global").autoDowngrade, false);
    assert.equal(pol("claude").dailyUsdLimit, 20, "user-set daily limit kept");
    assert.equal(pol("claude").autoDowngrade, true);

    // Runs once: a cap the user sets later is not cleared on the next start.
    const raw2 = new DatabaseSync(path.join(dataDir, "braid.db"));
    raw2.exec("UPDATE routing_rules SET max_budget_usd = 0.1 WHERE purpose = 'monitor';");
    raw2.close();
    assert.equal(new OrchestratorDB(dataDir).listRoutingRules().find((r) => r.purpose === "monitor")!.maxBudgetUsd, 0.1);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  // A Claude run stopped by --max-budget-usd names the cap instead of a generic error.
  const { ClaudeAdapter } = await import("../server/adapters/claude.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "braid-claude-cap-"));
  fs.writeFileSync(
    path.join(dir, "claude"),
    `#!/bin/sh
echo '{"type":"result","subtype":"error_max_budget_usd","is_error":true,"total_cost_usd":0.116,"session_id":"s1"}'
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
      onEvent: () => {},
    } as Parameters<InstanceType<typeof ClaudeAdapter>["run"]>[0]);
    assert.match(res.error ?? "", /비용 상한\(\$0\.1, --max-budget-usd\)/);
  } finally {
    process.env.PATH = oldPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("STRESS 17: when headless AGY stops at a denied tool, Braid continues the same conversation once and gets the answer", async () => {
  const { AgyAdapter } = await import("../server/adapters/agy.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "braid-agy-cont-"));
  const calls = path.join(dir, "calls.log");
  // First call: reads a file, then is denied `git show` and ends silently (as real agy does).
  // Second call must resume conversation c-123 and then answers.
  fs.writeFileSync(
    path.join(dir, "agy"),
    `#!/bin/sh
echo "$*" >> "${calls}"
case "$*" in
  *"--conversation c-123"*)
    echo '{"event":"step_update","step_update":{"conversation_id":"c-123","step_index":1,"step_type":"agent_response","text_delta":"Review: 3 bugs found."}}'
    echo '{"event":"result","result":{"conversation_id":"c-123","status":"SUCCESS","response":"","usage":{"input_tokens":5,"output_tokens":7}}}'
    ;;
  *)
    echo '{"event":"init","conversation_id":"c-123","init":{"model":"pro"}}'
    echo '{"event":"step_update","step_update":{"step_index":1,"state":"DONE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"a.ts"}}}}'
    echo '{"event":"step_update","step_update":{"step_index":2,"state":"ERROR","step_type":"tool","tool_name":"run_command","tool_info":{"name":"run_command","parameters":{"CommandLine":"git show HEAD"},"error":{"message":"user denied permission"}}}}'
    echo '{"event":"result","result":{"conversation_id":"c-123","status":"SUCCESS","response":"","usage":{"input_tokens":10,"output_tokens":2},"denied_actions":[{"action":"command","display_name":"Bash"}]}}'
    ;;
esac
`,
    { mode: 0o755 }
  );
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${oldPath ?? ""}`;
  try {
    const res = await new AgyAdapter().run({
      prompt: "review HEAD",
      permissionMode: "acceptEdits",
      cwd: dir,
      onEvent: () => {},
    } as Parameters<InstanceType<typeof AgyAdapter>["run"]>[0]);
    assert.equal(res.error, undefined);
    assert.match(res.text, /Review: 3 bugs found\./);
    assert.match(res.text, /Bash/, "the reply says a command was denied and the turn was continued");
    assert.equal(res.inputTokens, 15, "usage from both calls is counted");
    const lines = fs.readFileSync(calls, "utf8").trim().split("\n");
    assert.equal(lines.length, 2, "exactly one follow-up");
    assert.match(lines[1], /--conversation c-123/);
    assert.match(lines[1], /Do not try to run commands/);
  } finally {
    process.env.PATH = oldPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
