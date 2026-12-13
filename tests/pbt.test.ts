import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  classifyPromptPurpose,
  estimateCostUsd,
  estimateTextTokens,
} from "../server/services/router.js";
import {
  computeNextCronRun,
  computeNextIntervalRun,
  validateCronExpr,
} from "../server/services/scheduler.js";
import {
  configureNumberFormatting,
  formatNumber,
  formatPercent,
  formatTokens,
  formatUsd,
  formatUsdFixed,
} from "../web/src/lib/format.js";
import type { HarnessId, TaskPurpose } from "../server/types.js";

const VALID_PURPOSES = new Set<TaskPurpose>([
  "explore",
  "summarize",
  "plan",
  "code",
  "deep-debug",
  "review",
  "monitor",
]);

test("PBT 1: estimateCostUsd maintains non-negativity, baseline cap, and Hermes $0 invariant across arbitrary token volumes", () => {
  const harnessArb = fc.constantFrom<HarnessId>("hermes", "agy", "claude", "codex");
  const modelArb = fc.constantFrom(
    "qwen4-35b",
    "local-llama-3",
    "flash",
    "flash-lite",
    "pro",
    "haiku",
    "sonnet",
    "opus",
    "codex-mini-latest",
    "gpt-5-codex"
  );

  fc.assert(
    fc.property(
      harnessArb,
      modelArb,
      fc.integer({ min: 0, max: 50_000_000 }),
      fc.integer({ min: 0, max: 10_000_000 }),
      fc.double({ min: 0, max: 1, noNaN: true }),
      (harness, model, inputTokens, outputTokens, cacheRatio) => {
        const cacheReadTokens = Math.floor(inputTokens * cacheRatio);
        const res = estimateCostUsd(harness, model, {
          inputTokens,
          outputTokens,
          cacheReadTokens,
        });

        assert.ok(Number.isFinite(res.actualUsd) && res.actualUsd >= 0);
        assert.ok(Number.isFinite(res.baselineUsd) && res.baselineUsd >= 0);
        assert.ok(Number.isFinite(res.savedUsd) && res.savedUsd >= 0);
        assert.ok(res.savedUsd <= res.baselineUsd + 1e-5);

        // Local Hermes models (qwen/local) must always cost $0
        if (harness === "hermes" && /(qwen|local)/i.test(model)) {
          assert.equal(res.actualUsd, 0);
          assert.ok(Math.abs(res.savedUsd - res.baselineUsd) <= 1e-5);
        }
      }
    ),
    { numRuns: 300 }
  );
});

test("PBT 2: computeNextIntervalRun strictly advances time and always clamps inside daytime active windows", () => {
  const baseMsArb = fc.integer({
    min: Date.UTC(2025, 0, 1, 0, 0, 0),
    max: Date.UTC(2028, 11, 31, 23, 59, 0),
  });
  const intervalArb = fc.integer({ min: 1, max: 1440 });
  const startHourArb = fc.integer({ min: 0, max: 12 });
  const endHourArb = fc.integer({ min: 13, max: 23 });

  fc.assert(
    fc.property(baseMsArb, intervalArb, startHourArb, endHourArb, (fromMs, intervalMin, sh, eh) => {
      const startStr = `${String(sh).padStart(2, "0")}:00`;
      const endStr = `${String(eh).padStart(2, "0")}:00`;

      // Without active window: exact rolling advance
      const plainNext = computeNextIntervalRun(intervalMin, fromMs, null, null);
      assert.equal(plainNext, fromMs + intervalMin * 60_000);
      assert.ok(plainNext > fromMs);

      // With daytime active window: strictly greater and inside [sh:00, eh:00)
      const clampedNext = computeNextIntervalRun(intervalMin, fromMs, startStr, endStr);
      assert.ok(clampedNext > fromMs);
      const dt = new Date(clampedNext);
      const minuteOfDay = dt.getHours() * 60 + dt.getMinutes();
      assert.ok(minuteOfDay >= sh * 60 && minuteOfDay < eh * 60);
    }),
    { numRuns: 300 }
  );
});

test("PBT 3: computeNextCronRun strictly advances time and matches every declared field", () => {
  const minuteArb = fc.integer({ min: 0, max: 59 });
  const hourArb = fc.integer({ min: 0, max: 23 });
  const baseMsArb = fc.integer({
    min: Date.UTC(2026, 0, 1, 0, 0, 0),
    max: Date.UTC(2027, 5, 1, 0, 0, 0),
  });

  fc.assert(
    fc.property(minuteArb, hourArb, baseMsArb, (min, hour, fromMs) => {
      const expr = `${min} ${hour} * * *`;
      assert.equal(validateCronExpr(expr), true);
      const next = computeNextCronRun(expr, fromMs);
      assert.ok(next !== null && next > fromMs);
      const dt = new Date(next);
      assert.equal(dt.getMinutes(), min);
      assert.equal(dt.getHours(), hour);
      assert.equal(dt.getSeconds(), 0);
    }),
    { numRuns: 200 }
  );
});

test("PBT 4: 3-digit comma formatters never emit NaN/Infinity and always group thousands properly", () => {
  configureNumberFormatting({ useCommas: true, compactTokens: true });

  fc.assert(
    fc.property(fc.integer({ min: 0, max: 999_999_999 }), (n) => {
      const numStr = formatNumber(n);
      assert.ok(!numStr.includes("NaN") && !numStr.includes("Infinity"));
      if (n >= 1000) {
        assert.ok(numStr.includes(","), `Expected comma in ${numStr}`);
        assert.match(numStr, /^\d{1,3}(,\d{3})+$/);
      }

      const tokStr = formatTokens(n);
      assert.ok(!tokStr.includes("NaN") && tokStr.length > 0);

      const usdStr = formatUsd(n / 100);
      assert.ok(usdStr.startsWith("$") && !usdStr.includes("NaN"));

      const usdFixed = formatUsdFixed(n / 100);
      assert.match(usdFixed, /^\$\d{1,3}(?:,\d{3})*\.\d{2}$/);

      const pctStr = formatPercent(n % 101);
      assert.ok(pctStr.endsWith("%"));
    }),
    { numRuns: 300 }
  );
});

test("PBT 5: classifyPromptPurpose and estimateTextTokens are total, deterministic, and bounded across arbitrary Unicode", () => {
  fc.assert(
    fc.property(fc.string({ minLength: 0, maxLength: 500 }), (prompt) => {
      const a = classifyPromptPurpose(prompt);
      const b = classifyPromptPurpose(prompt);
      assert.deepEqual(a, b);
      assert.ok(VALID_PURPOSES.has(a.purpose));
      assert.ok(a.confidence > 0 && a.confidence <= 1);
      assert.ok(a.reason.length > 0);

      const toks = estimateTextTokens(prompt);
      assert.ok(Number.isInteger(toks) && toks >= 0);
      if (prompt.length === 0) assert.equal(toks, 0);
      else assert.ok(toks >= 1);
    }),
    { numRuns: 250 }
  );
});
