import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OrchestratorDB } from "../server/db.js";
import { AdapterRegistry } from "../server/adapters/index.js";
import { GraphifyService } from "../server/services/graphify.js";
import { HandoffService } from "../server/services/handoff.js";
import { KnowledgeJournalService } from "../server/services/knowledge.js";
import { estimateCostUsd, estimateTextTokens } from "../server/services/router.js";
import { computeNextIntervalRun } from "../server/services/scheduler.js";
import { runArchitectureLint } from "../server/services/arch-lint.js";
import { verifyFeatureMap } from "../server/services/feature-map.js";
import { runFormalVerification } from "../server/services/formal-verify.js";
import type { HarnessId } from "../server/types.js";

interface WorkflowTaskSpec {
  name: string;
  purpose: "explore" | "plan" | "code" | "review" | "monitor" | "summarize";
  rawInputTokens: number;
  rawOutputTokens: number;
  braidHarness: HarnessId;
  braidModel: string;
  braidInputTokens: number;
  braidOutputTokens: number;
}

function collectSourceStats(rootDir: string): { fileCount: number; totalBytes: number; totalTokens: number } {
  const dirs = ["server", "web/src", "scripts", "tests"];
  const exts = new Set([".ts", ".tsx", ".css", ".js", ".json"]);
  let fileCount = 0;
  let totalBytes = 0;
  let totalTokens = 0;

  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.isSymbolicLink() || ent.name === "node_modules" || ent.name === "dist") continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && exts.has(path.extname(ent.name))) {
        const content = fs.readFileSync(full, "utf8");
        fileCount += 1;
        totalBytes += Buffer.byteLength(content, "utf8");
        totalTokens += estimateTextTokens(content);
      }
    }
  };

  for (const d of dirs) walk(path.join(rootDir, d));
  return { fileCount, totalBytes, totalTokens };
}

function fmtNum(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

function fmtUsd(n: number): string {
  return `$${n.toFixed(4)}`;
}

async function runBenchmark() {
  const repoRoot = process.cwd();
  const jsonMode = process.argv.includes("--json");
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "braid-bench-"));

  try {
    // ------------------------------------------------------------------
    // 1. Live Repo Exploration Benchmark (Raw Full-Scan vs Graphify + Feature Map)
    // ------------------------------------------------------------------
    const rawRepo = collectSourceStats(repoRoot);
    const graphify = new GraphifyService();
    const graphSnap = graphify.buildProjectGraph(
      { id: "bench", name: path.basename(repoRoot), path: repoRoot },
      false
    );
    const compactGraphPrompt = graphify.readCompactReport(repoRoot, 2600) ?? "";
    const featureMapPath = path.join(repoRoot, "FEATURE_MAP.md");
    const featureMapText = fs.existsSync(featureMapPath)
      ? fs.readFileSync(featureMapPath, "utf8")
      : "";
    const braidExploreTokens =
      estimateTextTokens(compactGraphPrompt || JSON.stringify(graphSnap.topHubs)) +
      Math.min(1_200, estimateTextTokens(featureMapText)) +
      2_500; // ASSUMPTION: the agent opens only 2-3 targeted files (~2.5k tokens). Not measured.
    const exploreReductionPct = Math.max(
      0,
      Number((((rawRepo.totalTokens - braidExploreTokens) / Math.max(1, rawRepo.totalTokens)) * 100).toFixed(1))
    );
    const rawExploreCost = estimateCostUsd("claude", "sonnet", {
      inputTokens: rawRepo.totalTokens,
      outputTokens: 1_500,
    });
    const braidExploreCost = estimateCostUsd("hermes", "qwen4-35b", {
      inputTokens: braidExploreTokens,
      outputTokens: 1_200,
    });

    // ------------------------------------------------------------------
    // 2. Real Cross-Harness Handoff Compression Benchmark
    // ------------------------------------------------------------------
    const db = new OrchestratorDB(tempDataDir);
    const adapters = new AdapterRegistry();
    const handoff = new HandoffService(db, adapters);
    const proj =
      db.listProjects().find((p) => path.resolve(p.path) === path.resolve(repoRoot)) ??
      db.createProject({ name: "Braid Bench", path: repoRoot });
    const thread = db.createThread({
      projectId: proj.id,
      title: "Multi-stage feature refactor",
      activeHarness: "hermes",
      activeModel: "qwen4-35b",
    });

    // SYNTHETIC thread: repeated sentences, which compress far better than real transcripts.
    for (let i = 0; i < 8; i++) {
      db.createMessage({
        threadId: thread.id,
        role: "user",
        harness: "hermes",
        model: "qwen4-35b",
        content: `Step ${i + 1}: Inspect server/services/router.ts, server/db.ts, and web/src/views/SettingsView.tsx for validation boundaries, error handling, and token cost invariants. `.repeat(6),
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
        content: `Findings ${i + 1}: Audited route handlers, verified SQLite prepared statements, mapped edge cases in estimateCostUsd and computeNextIntervalRun, checked symbol imports across 62 modules. `.repeat(18),
        thinking: null,
        toolCalls: [{ id: `tc_${i}`, name: "Read", status: "done" }],
        handoffMeta: null,
        inputTokens: 4_500,
        outputTokens: 1_200,
        cacheReadTokens: 0,
        costUsd: 0,
        durationMs: 420,
        status: "done",
      });
    }

    const handoffPacket = await handoff.buildHandoffPacket({
      threadId: thread.id,
      projectPath: repoRoot,
      fromHarness: "hermes",
      toHarness: "claude",
      fromModel: "qwen4-35b",
      toModel: "sonnet",
      useHermesCompressor: false, // deterministic zero-latency baseline
    });
    const handoffReductionPct =
      handoffPacket.rawEstimatedTokens > 0
        ? Number(((handoffPacket.tokensSaved / handoffPacket.rawEstimatedTokens) * 100).toFixed(1))
        : 0;

    // ------------------------------------------------------------------
    // 3. Full Engineering Workday Simulation (10 Typical Tasks)
    //    Baseline: Single-CLI Claude Sonnet vs Braid 4-Engine Routing + Compression
    // ------------------------------------------------------------------
    const workdayTasks: WorkflowTaskSpec[] = [
      {
        name: "Codebase Discovery & Impact Scan (x2)",
        purpose: "explore",
        rawInputTokens: rawRepo.totalTokens * 2,
        rawOutputTokens: 3_000,
        braidHarness: "hermes",
        braidModel: "qwen4-35b",
        braidInputTokens: braidExploreTokens * 2,
        braidOutputTokens: 2_400,
      },
      {
        name: "Architecture & Refactor Planning (x2)",
        purpose: "plan",
        rawInputTokens: 64_000,
        rawOutputTokens: 6_000,
        braidHarness: "agy",
        braidModel: "pro",
        braidInputTokens: 24_000,
        braidOutputTokens: 5_000,
      },
      {
        name: "Multi-File Core Implementation (x2)",
        purpose: "code",
        rawInputTokens: 110_000,
        rawOutputTokens: 12_000,
        braidHarness: "claude",
        braidModel: "sonnet",
        braidInputTokens: 36_000, // compressed handoff + Graphify + targeted files
        braidOutputTokens: 10_000,
      },
      {
        name: "Diff Review & Test Verification (x2)",
        purpose: "review",
        rawInputTokens: 52_000,
        rawOutputTokens: 4_800,
        braidHarness: "agy",
        braidModel: "flash",
        braidInputTokens: 18_000,
        braidOutputTokens: 3_600,
      },
      {
        name: "Recurring Repo Health / Log Checks (x2)",
        purpose: "monitor",
        rawInputTokens: 40_000,
        rawOutputTokens: 2_400,
        braidHarness: "hermes",
        braidModel: "qwen4-35b",
        braidInputTokens: 12_000,
        braidOutputTokens: 1_800,
      },
      {
        name: "Cross-Session Handoff Summaries (x2)",
        purpose: "summarize",
        rawInputTokens: handoffPacket.rawEstimatedTokens * 2,
        rawOutputTokens: 2_400,
        braidHarness: "hermes",
        braidModel: "qwen4-35b",
        braidInputTokens: handoffPacket.compressedTokens * 2,
        braidOutputTokens: 1_200,
      },
    ];

    let withoutTotalUsd = 0;
    let withTotalUsd = 0;
    let withoutClaudeTokens = 0;
    let withClaudeTokens = 0;
    let withoutTotalTokens = 0;
    let withTotalTokens = 0;

    const taskBreakdown = workdayTasks.map((t) => {
      const baseCost = estimateCostUsd("claude", "sonnet", {
        inputTokens: t.rawInputTokens,
        outputTokens: t.rawOutputTokens,
      }).actualUsd;
      const braidCost = estimateCostUsd(t.braidHarness, t.braidModel, {
        inputTokens: t.braidInputTokens,
        outputTokens: t.braidOutputTokens,
      }).actualUsd;

      const rawTok = t.rawInputTokens + t.rawOutputTokens;
      const braidTok = t.braidInputTokens + t.braidOutputTokens;

      withoutTotalUsd += baseCost;
      withTotalUsd += braidCost;
      withoutTotalTokens += rawTok;
      withTotalTokens += braidTok;
      withoutClaudeTokens += rawTok;
      if (t.braidHarness === "claude") {
        withClaudeTokens += braidTok;
      }

      return {
        name: t.name,
        braidTarget: `${t.braidHarness}/${t.braidModel}`,
        withoutTokens: rawTok,
        withTokens: braidTok,
        withoutUsd: Number(baseCost.toFixed(4)),
        withUsd: Number(braidCost.toFixed(4)),
        usdSavedPct: baseCost > 0 ? Number((((baseCost - braidCost) / baseCost) * 100).toFixed(1)) : 0,
      };
    });

    const totalUsdSavedPct = Number(
      (((withoutTotalUsd - withTotalUsd) / Math.max(1e-6, withoutTotalUsd)) * 100).toFixed(1)
    );
    const claudeQuotaOffloadPct = Number(
      (((withoutClaudeTokens - withClaudeTokens) / Math.max(1, withoutClaudeTokens)) * 100).toFixed(1)
    );

    // ------------------------------------------------------------------
    // 4. Compounding 4-Step Knowledge Journal Retrieval Benchmark (100 entries)
    // ------------------------------------------------------------------
    const knowledgeSvc = new KnowledgeJournalService(db, adapters);
    for (let i = 0; i < 100; i++) {
      db.createKnowledgeEntry({
        projectId: proj.id,
        harness: (["hermes", "agy", "claude", "codex"] as const)[i % 4],
        model: i % 4 === 0 ? "qwen4-35b" : i % 4 === 1 ? "pro" : i % 4 === 2 ? "sonnet" : "gpt-5-codex",
        title: `Verified engineering note #${i}: ${i % 5 === 0 ? "SQLite WAL concurrency & cascade delete" : "Routing & scheduler boundary"}`,
        attempted: `Attempted change #${i} across server services`,
        problem: i % 5 === 0 ? "Grandchild sub-sessions became orphaned during single-level delete" : "Boundary validation edge case",
        resolution: i % 5 === 0 ? "Switched to BFS listDescendantThreads bottom-up deletion" : "Added finite numeric clamping and enum validation",
        whyAndTransfer: "Guarantees zero orphaned foreign references at arbitrary tree depth; applies to any self-referential hierarchy",
        tags: i % 5 === 0 ? ["sqlite", "subsession", "cascade"] : ["validation", "scheduler"],
        pinned: i === 0,
      });
    }
    const kStart = performance.now();
    const kInject = knowledgeSvc.buildInjectionPrompt(
      proj.id,
      "Fix orphaned grandchild sub-sessions on recursive delete in sqlite"
    );
    const kLatencyMs = Number((performance.now() - kStart).toFixed(2));
    const kTokens = estimateTextTokens(kInject.prompt);

    // ------------------------------------------------------------------
    // 5. Rolling 5-Hour Renewal Cadence Simulation (16h Active Window 07:00-23:00)
    // ------------------------------------------------------------------
    const dayStart = new Date(2026, 4, 15, 7, 0, 0).getTime();
    const dayEnd = new Date(2026, 4, 15, 23, 0, 0).getTime();
    const renewalTimes: number[] = [];
    let cursor = dayStart - 60_000;
    while (true) {
      const next = computeNextIntervalRun(302, cursor, "07:00", "23:00");
      if (next > dayEnd || renewalTimes.length >= 10) break;
      renewalTimes.push(next);
      cursor = next;
    }
    const pingCostEach = estimateCostUsd("claude", "haiku", {
      inputTokens: 45,
      outputTokens: 5,
    }).actualUsd;

    const result = {
      generatedAt: new Date().toISOString(),
      repoStats: {
        ...rawRepo,
        graphifyFiles: graphSnap.stats.fileCount,
        graphifyEdges: graphSnap.stats.edgeCount,
        graphifySymbols: graphSnap.stats.symbolCount,
        braidExploreTokens,
        exploreReductionPct,
        rawExploreUsd: Number(rawExploreCost.actualUsd.toFixed(4)),
        braidExploreUsd: Number(braidExploreCost.actualUsd.toFixed(4)),
      },
      handoffCompression: {
        rawEstimatedTokens: handoffPacket.rawEstimatedTokens,
        compressedTokens: handoffPacket.compressedTokens,
        tokensSaved: handoffPacket.tokensSaved,
        reductionPct: handoffReductionPct,
      },
      workdayComparison: {
        withoutTotalTokens,
        withTotalTokens,
        withoutClaudeTokens,
        withClaudeTokens,
        claudeQuotaOffloadPct,
        withoutTotalUsd: Number(withoutTotalUsd.toFixed(4)),
        withTotalUsd: Number(withTotalUsd.toFixed(4)),
        usdSaved: Number((withoutTotalUsd - withTotalUsd).toFixed(4)),
        totalUsdSavedPct,
        tasks: taskBreakdown,
      },
      knowledgeJournal: {
        entriesIndexed: 100,
        injectedEntries: kInject.entryCount,
        retrievalLatencyMs: kLatencyMs,
        injectedPromptTokens: kTokens,
      },
      fiveHourRenewal: {
        activeWindow: "07:00-23:00",
        intervalMinutes: 302,
        dailyRenewals: renewalTimes.length,
        renewalScheduleLocal: renewalTimes.map((ts) => {
          const d = new Date(ts);
          return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
        }),
        dailyPingCostUsd: Number((pingCostEach * renewalTimes.length).toFixed(6)),
      },
    };

    if (jsonMode) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }

    console.log("\n======================================================================");
    console.log("  BRAID BENCHMARK: component checks, NOT an end-to-end with/without measurement");
    console.log("======================================================================");
    console.log("\n[1] Repo size vs. an ASSUMED Braid read set (no agent run)");
    console.log(`  Source files scanned      : ${fmtNum(rawRepo.fileCount)} files (${fmtNum(rawRepo.totalBytes)} bytes)`);
    console.log(`  Without Braid (full scan) : ${fmtNum(rawRepo.totalTokens)} tokens (${fmtUsd(rawExploreCost.actualUsd)} on Claude Sonnet)`);
    console.log(`  Assumed Braid read set    : ${fmtNum(braidExploreTokens)} tokens (${fmtUsd(braidExploreCost.actualUsd)} on Hermes local)`);
    console.log(`  Ratio (assumption-driven) : -${exploreReductionPct}%`);

    console.log("\n[2] Handoff packet size on a SYNTHETIC 16-message thread (repeated text; answer quality not checked)");
    console.log(`  Raw Transcript + Diff     : ${fmtNum(handoffPacket.rawEstimatedTokens)} tokens`);
    console.log(`  Braid Handoff Packet      : ${fmtNum(handoffPacket.compressedTokens)} tokens`);
    console.log(`  Tokens Saved              : ${fmtNum(handoffPacket.tokensSaved)} tokens (-${handoffReductionPct}%)`);

    console.log("\n[3] MODELED workday: token counts are hand-entered assumptions, not measurements");
    for (const row of taskBreakdown) {
      console.log(
        `  - ${row.name.padEnd(42)} | ${row.braidTarget.padEnd(16)} | ${fmtUsd(row.withoutUsd)} -> ${fmtUsd(row.withUsd)} (-${row.usdSavedPct}%)`
      );
    }
    console.log("  --------------------------------------------------------------------");
    console.log(
      `  TOTAL COST                : ${fmtUsd(withoutTotalUsd)} -> ${fmtUsd(withTotalUsd)} (Saved ${fmtUsd(withoutTotalUsd - withTotalUsd)} / -${totalUsdSavedPct}%)`
    );
    console.log(
      `  CLAUDE QUOTA CONSUMPTION  : ${fmtNum(withoutClaudeTokens)} -> ${fmtNum(withClaudeTokens)} tokens (-${claudeQuotaOffloadPct}% offloaded)`
    );

    console.log("\n[4] Knowledge Journal lookup (measured, 100 synthetic entries)");
    console.log(`  Retrieval Latency         : ${kLatencyMs} ms (top ${kInject.entryCount} relevant lessons)`);
    console.log(`  Injected Context Budget   : ${fmtNum(kTokens)} tokens (strictly bounded)`);

    console.log("\n[5] 5-hour renewal schedule (computed; cost from the price table)");
    console.log(`  Scheduled Daily Renewals  : ${renewalTimes.length} windows (${result.fiveHourRenewal.renewalScheduleLocal.join(", ")})`);
    console.log(`  Daily Ping Overhead Cost  : $${result.fiveHourRenewal.dailyPingCostUsd.toFixed(6)} (minimal-token haiku)`);

  } finally {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
}

runBenchmark().catch((err) => {
  console.error(err);
  process.exit(1);
});
