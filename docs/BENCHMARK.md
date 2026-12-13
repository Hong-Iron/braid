# Benchmark notes: what `npm run benchmark` does and does not show

> **Status: no end-to-end measurement yet.** Earlier versions of the README showed
> "-91% workday cost", "-99% exploration tokens", "-92% handoff tokens" and a
> "22 → 100 completeness score". Those numbers came from the script below, and most
> of them rest on assumptions written into it, so they have been taken down. The
> completeness score was removed entirely: the rubric and most of its scores were
> written by hand.
>
> The plan is to replace them with real tasks run with and without Braid. Until
> then, treat the figures below as checks on individual components.

```bash
npm run benchmark            # human-readable
npm run benchmark -- --json  # JSON
```

## What each section of the script is

| # | Section | What is real | What is assumed | Can it support a with/without claim? |
| --- | --- | --- | --- | --- |
| 1 | Repo exploration | The repo's size in tokens (all source files read in full) | The "with Braid" side: the Graphify report plus Feature Map plus a fixed 2,500 tokens for "the 2-3 files an agent would open". No agent runs. | No. It compares reading everything with reading a few files chosen by assumption. |
| 2 | Handoff packet | `HandoffService` really builds the packet, and its size is counted | The thread is synthetic: the same sentences repeated, which compress far better than real transcripts. Whether the next agent can continue from the packet is not checked. | No. |
| 3 | Workday cost | Prices come from Braid's own price table | Every token count, for both columns, is typed into the script. | No. It is a model of the assumptions. |
| 4 | Knowledge Journal lookup | Lookup time and injected size are measured | 100 synthetic entries | Only as a latency check of one service. |
| 5 | 5-hour renewal | The schedule is computed by the real scheduler | Ping cost uses an assumed ~50-token ping | Describes the feature, not a saving. |

## Real numbers so far

From the demo in the README (a short real thread, Claude haiku → AGY): the handoff
packet was **339 tokens against 429 for the raw transcript (21% smaller)**, and AGY
continued the task (wrote tests, `npm test` 5/5 passing) without re-reading the
conversation. Short threads compress little; the large ratios in the synthetic
benchmark should not be expected.

## How the with/without measurement should be done

- Pick a few real tasks in a real repository (for example: fix a reported bug,
  add a small feature with tests, a review).
- Run each one twice from the same commit: once in a single CLI alone, once through
  Braid (routing plus a handoff at a fixed point).
- Record the tokens and cost each CLI reports, wall time, and whether the result
  passes the same acceptance check (tests, or a written checklist).
- Publish the raw logs next to the numbers.

## Hardening log (19 edge cases found and fixed)

To move beyond happy-path tests, we built `tests/stress-edge.test.ts` (`npm run verify:stress`) executing **7,500+ randomized fuzz inputs**, a **60-request HTTP concurrency storm**, symlink/path-traversal attacks, and a **300-iteration randomized full-API state-machine fuzz loop**.

### Round 1 — Core Math, Scheduling, Security & Recursion (8 Bugs Fixed)
1. **Cost math NaN / negative / cache overflow** (`server/services/router.ts`): `estimateCostUsd` returned `NaN` or negative USD on `NaN`/`Infinity`/negative tokens or `cacheReadTokens > inputTokens`. Fixed via finite non-negative sanitization and `Math.min(safeInput, safeCache)`.
2. **Scheduler invalid cron & NaN interval** (`server/services/scheduler.ts`): `computeNextIntervalRun` returned `NaN` on non-finite intervals; `parseField` accepted `*/0`, inverted ranges `5-2`, and lacked POSIX Sunday `7 -> 0`. Fixed strictly and verified across 3,000 daytime + overnight fuzz runs.
3. **`.git/config` credential exposure** (`server/services/files.ts`): Added `/.git/`, `.htpasswd`, and `.jks` to `isBlockedSecretFile` alongside `.env`, `.pem`, and `.key` (while allowing `.env.example`).
4. **Orphaned grandchild sub-sessions on delete** (`server/db.ts`, `server/index.ts`): `deleteThread` previously deleted only 1 child depth. Upgraded with BFS `listDescendantThreads` + bottom-up cascade deletion + recursive cancellation in both `DELETE /api/threads/:id` and `DELETE /api/sessions`.
5. **Raw Express stack trace on malformed JSON** (`server/index.ts`): Added typed 4-arg JSON parse error middleware returning clean `400 { error: "Invalid JSON request body" }`.
6. **Pipeline regex crash** (`server/services/runner.ts`): Malformed regex in `onlyIfPreviousMatches` previously threw uncaught `SyntaxError`. Wrapped with safe case-insensitive substring fallback.
7. **Native session ID path traversal** (`server/services/telemetry.ts`): Rejected `/`, `\`, `..`, and `\0` at the top of `deleteSession`.
8. **Symlink directory cycle infinite recursion** (`server/services/arch-lint.ts`, `server/services/graphify.ts`): Added explicit `if (ent.isSymbolicLink()) continue;` traversal guards.

### Round 2 & Round 3 — API Boundary Hardening, Concurrency Invariants, Resource Leaks & Live E2E (11 Bugs Fixed)
9. **Regular file registered as project directory** (`server/index.ts`): `POST /api/projects` now enforces `fs.statSync(resolved).isDirectory()`.
10. **Unvalidated AppSettings enum/bounds** (`server/db.ts`): Added `sanitizeAppSettings` validating all UI/harness/effort/permission enums, `HH:MM` active windows, and clamping `defaultRenewalMinutes` to `15..1440`.
11. **Skill slug path traversal & symlink escape** (`server/index.ts`, `server/services/skills.ts`): Enforced strict `[a-z0-9-]` slug sanitization + base-dir containment check in `syncSkillsToHarnesses`, and `fs.realpathSync` containment in `importLocalSkillFile`.
12. **Unbounded routing & budget payloads** (`server/index.ts`): Clamped `maxBudgetUsd`, `dailyTokenLimit`, `dailyUsdLimit`, `warnThresholdPct` (`1..100`), and validated `HarnessId`/`EffortLevel` enums.
13. **Schedule NaN interval & invalid `HH:MM` windows** (`server/index.ts`): Sanitized `intervalMinutes` (`1..43200`) and `HH:MM` regex in `POST /api/schedules` & `POST /api/schedules/presets/five-hour`.
14. **TLA+ `NoMergeWhileChildRunning` enforcement** (`server/index.ts`): `POST /api/threads/:id/merge` now returns `409 Conflict` if either the child sub-session or parent thread is actively running.
15. **Mixed Korean model annotations in English UI mode** (`web/src/components/ModelSelect.tsx`): Localized all server-supplied model option groups and labels cleanly when language is `"en"`.
16. **Unbounded quota token limits** (`server/db.ts`): Added `sanitizeQuotaLimits` rejecting `NaN`/negative/sub-10k caps.
17. **Dangling 25s timer leak on Hermes handoff error** (`server/services/handoff.ts`): Moved `clearTimeout(timer)` into `finally`.
18. **Dangling 10s timer leak on Webhook fetch failure** (`server/services/runner.ts`): Moved `clearTimeout(timer)` into `finally`.
19. **Live-discovered compound Korean model tags in English UI** (`web/src/components/ModelSelect.tsx`): Caught during live browser DOM inspection (`qwen4-35b (활성 기본 · 262k)` and `AGY 실시간 · *` optgroups); upgraded `localizeModelLabel` & `localizeModelGroup` to cleanly translate compound labels and dynamic prefixes in English mode.
