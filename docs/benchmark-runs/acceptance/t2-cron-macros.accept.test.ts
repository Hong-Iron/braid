// Acceptance check for task T2 (hidden from the agents).
import test from "node:test";
import assert from "node:assert/strict";
import { computeNextCronRun, validateCronExpr } from "../server/services/scheduler.ts";

const at = (s: string) => new Date(s).getTime();
const iso = (ms: number | null) => {
  assert.ok(ms !== null, "expected a next run, got null");
  const d = new Date(ms!);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

test("T2: macros validate", () => {
  for (const m of ["@yearly", "@annually", "@monthly", "@weekly", "@daily", "@midnight", "@hourly"]) {
    assert.equal(validateCronExpr(m), true, m);
    assert.equal(validateCronExpr(`  ${m}  `), true, `${m} with whitespace`);
  }
  assert.equal(validateCronExpr("@reboot"), false);
  assert.equal(validateCronExpr("@every"), false);
  assert.equal(validateCronExpr("@"), false);
  assert.equal(validateCronExpr("@daily 5"), false);
});

test("T2: macros compute the same next run as their 5-field form", () => {
  const from = at("2026-12-14T10:17:00"); // Monday
  assert.equal(iso(computeNextCronRun("@hourly", from)), "2026-12-14 11:00");
  assert.equal(iso(computeNextCronRun("@daily", from)), "2026-12-15 00:00");
  assert.equal(iso(computeNextCronRun("@midnight", from)), "2026-12-15 00:00");
  assert.equal(iso(computeNextCronRun("@weekly", from)), "2026-12-20 00:00"); // Sunday
  assert.equal(iso(computeNextCronRun("@monthly", from)), "2027-01-01 00:00");
  assert.equal(iso(computeNextCronRun("@yearly", from)), "2027-01-01 00:00");
  assert.equal(iso(computeNextCronRun("@annually", from)), "2027-01-01 00:00");
  assert.equal(computeNextCronRun("@reboot", from), null);
});

test("T2: plain 5-field expressions still work", () => {
  assert.equal(iso(computeNextCronRun("0 9 * * *", at("2026-12-14T08:10:00"))), "2026-12-14 09:00");
  assert.equal(validateCronExpr("bad cron"), false);
});
