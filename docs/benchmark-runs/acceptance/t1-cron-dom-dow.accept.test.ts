// Acceptance check for task T1 (hidden from the agents; copied into tests/ only for grading).
// Standard cron: when both day-of-month and day-of-week are restricted, a day matches if EITHER matches.
import test from "node:test";
import assert from "node:assert/strict";
import { computeNextCronRun, validateCronExpr } from "../server/services/scheduler.ts";

const at = (s: string) => new Date(s).getTime();
const iso = (ms: number | null) => {
  assert.ok(ms !== null);
  const d = new Date(ms!);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

test("T1: DOM and DOW both restricted -> OR semantics", () => {
  // Mon 2026-12-14 is a Monday. "0 9 1 * 1" = 09:00 on the 1st OR on Mondays.
  assert.equal(iso(computeNextCronRun("0 9 1 * 1", at("2026-12-13T10:00:00"))), "2026-12-14 09:00");
  // From Tue 2026-12-29: next Monday is 2027-01-04, but the 1st (Fri 2027-01-01) comes first.
  assert.equal(iso(computeNextCronRun("0 9 1 * 1", at("2026-12-29T10:00:00"))), "2027-01-01 09:00");
  // "0 0 13 * 5" (13th or Friday) from Sat 2026-12-12 -> Sun 13th.
  assert.equal(iso(computeNextCronRun("0 0 13 * 5", at("2026-12-12T01:00:00"))), "2026-12-13 00:00");
  assert.equal(validateCronExpr("0 9 1 * 1"), true);
});

test("T1: only one of DOM/DOW restricted keeps AND with the wildcard (unchanged behaviour)", () => {
  // Weekdays only: from Sat 2026-12-12 -> Mon 14th.
  assert.equal(iso(computeNextCronRun("30 8 * * 1-5", at("2026-12-12T09:00:00"))), "2026-12-14 08:30");
  // 15th only: from 2026-12-14 -> 15th.
  assert.equal(iso(computeNextCronRun("0 12 15 * *", at("2026-12-14T09:00:00"))), "2026-12-15 12:00");
  // Step on DOW ("*/2") counts as restricted; step on DOM "*/1" is all days.
  assert.equal(iso(computeNextCronRun("0 6 * * *", at("2026-12-14T07:00:00"))), "2026-12-15 06:00");
  // Feb 30 never happens but month restricts; 31st in months that have it.
  assert.equal(iso(computeNextCronRun("0 0 31 * *", at("2026-12-01T00:00:00"))), "2026-12-31 00:00");
});
