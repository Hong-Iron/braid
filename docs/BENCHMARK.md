# Benchmark notes: what `npm run benchmark` does and does not show

> **Status: one small end-to-end measurement (3 tasks, one run each), plus a re-run of
> the Braid arm after the fixes it led to. See [Real numbers so far](#real-numbers-so-far).** Earlier versions of the README showed
> "-91% workday cost", "-99% exploration tokens", "-92% handoff tokens" and a
> "22 → 100 completeness score". Those numbers came from the script below, and most
> of them rest on assumptions written into it, so they have been taken down. The
> completeness score was removed entirely: the rubric and most of its scores were
> written by hand.
>
> Treat the figures from `npm run benchmark` as checks on individual components, not
> as with/without results.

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

### With and without Braid: 3 tasks, December 2026

Raw logs, prompts, acceptance checks and the scripts that ran them are in
[`docs/benchmark-runs/`](benchmark-runs/README.md).

**Setup.** Repository: Braid itself at commit `e6f5f0e`. Each task was split into two
prompts: step 1 "investigate, don't edit", step 2 "now do it". Each task ran once in
each arm, from a fresh clone of the same commit:

- **Claude alone:** `claude -p` (Sonnet, effort medium) for step 1, then
  `claude -p --resume` in the same session for step 2.
- **Through Braid:** a Braid thread (Braid 0.4.0 from source, empty data dir). Step 1
  on Claude (Sonnet, effort medium), step 2 on AGY (`pro`, effort medium). Switching
  harness triggers Braid's own handoff packet. Routing purpose was set to `code`
  (`review` for T3); the default routing run is reported separately below.

Both arms used the accept-edits permission mode: agents could edit files but not run
commands. I ran the acceptance checks afterwards. T1 and T2 use hidden tests that the
agents never saw, plus the existing property tests and `tsc`. T3 uses a written
checklist of three bugs planted in the reviewed commit.

| Task | Arm | Claude cost (CLI) | Claude tokens: cache read / cache write / output | Handoff packet | AGY tokens: input / cache read / output | Wall time (step 1 + step 2) | Acceptance |
| --- | --- | ---: | --- | --- | --- | ---: | --- |
| T1 bug fix: cron day-of-month/day-of-week OR rule | Claude alone | $0.326 | 454,296 / 56,551 / 5,474 | — | — | 42 s (25 + 17) | **Pass** (hidden test 2/2, tsc clean) |
| | Braid, Claude → AGY | $0.215 | 171,202 / n/r / 3,529 | 465 tok (raw est. 1,232) | 35,199 / 71,420 / 6,357 | 93 s (33 + 60) | **Pass** (hidden test 2/2, tsc clean) |
| T2 feature + tests: `@daily`-style cron macros | Claude alone | $0.541 | 496,241 / 97,596 / 10,048 | — | — | 70 s (32 + 37) | **Pass** (hidden test 3/3, tsc clean) |
| | Braid, Claude → AGY | $0.285 | 254,684 / n/r / 4,888 | 464 tok (raw est. 1,218) | 96,973 / 549,459 / 15,839 | 186 s (45 + 141) | **Pass** (hidden test 3/3, tsc clean) |
| T3 review of a commit with 3 planted bugs | Claude alone | $0.498 | 994,850 / 70,281 / 11,699 | — | — | 91 s (26 + 65) | **Pass** (3/3 found, no false positives) |
| | Braid, Claude → AGY | $0.193 | 115,560 / n/r / 2,209 | 464 tok (raw est. 856) | 10,619 / 0 / 284 | 33 s (24 + 9) | **Fail**: AGY wrote no review (see below) |
| **Total** | Claude alone | **$1.365** | | | | 202 s | 3 / 3 |
| | Braid | **$0.693** + AGY quota | | | 142,791 / 620,879 / 22,480 | 313 s | 2 / 3 |

"Claude cost (CLI)" is the `total_cost_usd` that `claude -p` reports, at list prices.
With `--resume` that figure is cumulative, so the solo step-2 cost is the difference
(T1 $0.231 + $0.096, T2 $0.261 + $0.280, T3 $0.264 + $0.234). AGY is not billed per
token; it draws on a separate quota pool. Braid's own estimate for those AGY tokens
was $0.068, $0.171 and $0.016. "n/r": Braid stores no cache-write count for Claude
turns. Each arm of a task ran at the same time as the other, so wall times include
some contention.

**What this shows**

- **Claude spend fell by about half ($1.37 → $0.69)**, because step 2 ran on AGY
  instead of Claude. That is the case Braid is for: moving work to a second quota
  when the first runs out. The AGY tokens were not free. They came out of the AGY
  quota, and in T2 AGY's step 2 used more tokens than Claude's step 2 in the solo arm
  (97k fresh input + 549k cache read, against 48k cache write + 262k cache read).
- **Braid was slower on both tasks it passed**: 93 s against 42 s, and 186 s
  against 70 s. Almost all of the gap is AGY's step 2, which started cold and read
  the code again.
- **The packet was 464–465 tokens against Braid's estimate of 856–1,232 for the raw
  transcript** (about 45–62% smaller). The Hermes compressor never ran: it starts
  only above 1,800 estimated tokens, so every packet was the deterministic one.
- **T3 failed because of the packet.** The deterministic packet keeps only the first
  360 characters of each message, which cut Claude's step-1 notes partway through
  the first of the three changes. AGY then ran `git show HEAD` to read the diff
  again. Headless AGY auto-denies that in accept-edits mode, so the turn ended with
  no review. Solo Claude found all three bugs. A review handed off mid-way
  needs the notes intact, or a permission mode that lets the next agent read git.

**Default routing.** Before the runs above, T1 was run through Braid with routing
left on defaults (no purpose given). The router classified the cron bug report as
`monitor`, whose default rule caps a run at $0.10. Claude was stopped after 5 s at
$0.116 with an error and no findings. AGY then fixed the bug from the original
prompt alone (passes the hidden test). Its packet was 361 tokens against a 302-token
raw estimate, so it was larger than the raw transcript. Logs:
`benchmark-runs/runs/t1-braid-default-routing/`.

**Limits.** One run per cell, so run-to-run variance is unknown. One repository,
and three small tasks in two files of it. The handoff point is fixed after step 1;
in real use you switch when a limit hits, wherever that is. Agents could not run
tests or commands in either arm, which hurt AGY in T3.

### After the fixes: the Braid arm re-run

The failures above led to four fixes (PR #15):

- **Cost caps:** no per-run caps and no daily limits by default.
- **Classifier:** a bug report is no longer classified as `monitor`.
- **Handoff packet:** now keeps the first request, the previous agent's last reply in
  full, and the uncommitted diff.
- **AGY denials:** when headless AGY stops at a denied tool, Braid continues the same
  AGY conversation once and asks it to finish without commands.

The Braid arm was then re-run with the same setup, from the same commit. The
Claude-alone arm was not re-run; its numbers above are reused.

| Task | Claude cost (CLI) | Claude tokens: cache read / output | Handoff packet | AGY tokens: input / cache read / output | Wall time (step 1 + step 2) | Acceptance |
| --- | ---: | --- | --- | --- | ---: | --- |
| T1 bug fix | $0.337 | 278,365 / 4,403 | 1,371 tok (raw est. 1,305) | 23,061 / 50,327 / 5,610 | 84 s (36 + 48) | **Pass** (hidden test 2/2, tsc clean) |
| T2 feature + tests | $0.371 | 230,026 / 4,995 | 1,301 tok (raw est. 1,265) | 25,635 / 48,632 / 7,836 | 99 s (39 + 60) | **Pass** (hidden test 3/3, tsc clean) |
| T3 review | $0.264 | 238,055 / 3,174 | 1,176 tok (raw est. 1,009) | 49,208 / 97,348 / 8,952 | 120 s (33 + 87) | **Pass** (3/3 found, no false positives) |
| **Total** | **$0.972** + AGY quota | | | 97,904 / 196,307 / 22,398 | 303 s | 3 / 3 |
| T1, default routing | $0.526 | 555,611 / 4,855 | 1,188 tok (raw est. 1,151) | 18,524 / 41,912 / 4,688 | 87 s (45 + 42) | **Pass**; routed to `code`, no cap |

Braid's own estimate for the AGY tokens was $0.059, $0.082 and $0.096 (T1–T3).

- **All three tasks pass**, the same as Claude alone. Claude spend is $0.97 against
  $1.37 for Claude alone, plus AGY quota. Wall time is 303 s against 202 s.
- **The packets are no longer smaller than the raw transcript.** On these short
  threads, carrying the whole last reply and the diff makes the packet about the
  size of the transcript (1,176–1,371 tokens). A packet only gets smaller than the
  transcript on long threads.
- **T3 needed two fixes, not one.** The fuller packet alone was not enough:
  - **Attempt 1, fuller packet only.** AGY still tried `git show HEAD`, was
    auto-denied and ended the turn with no review.
  - **Attempt 2, plus a note.** Every non-bypass run now gets a note telling the
    agent to carry on if a tool is denied. AGY still stopped the same way.
  - **The passing run.** Braid continued the same AGY conversation, and AGY wrote
    the review. The review says it could not run `git show` or the tests.

  Logs for both failed attempts are kept.
- **T1 and T2 ran before the note and the AGY follow-up were added.** AGY was
  denied nothing in those runs, so the AGY change did not affect them.
- **Default routing now classifies the T1 prompt as `code`**, and Claude runs
  without a cap.

Logs: [`benchmark-runs/runs-after-fix/`](benchmark-runs/runs-after-fix/).

### Earlier: README demo

From the demo in the README (a short real thread, Claude haiku → AGY): the handoff
packet was **339 tokens against 429 for the raw transcript (21% smaller)**, and AGY
continued the task (wrote tests, `npm test` 5/5 passing) without re-reading the
conversation. Short threads compress little; the large ratios in the synthetic
benchmark should not be expected.

## How the with/without measurement is done

- Pick a few real tasks in a real repository (for example: fix a reported bug,
  add a small feature with tests, a review).
- Run each one twice from the same commit: once in a single CLI alone, once through
  Braid (routing plus a handoff at a fixed point).
- Record the tokens and cost each CLI reports, wall time, and whether the result
  passes the same acceptance check (tests, or a written checklist).
- Publish the raw logs next to the numbers.

The December 2026 run above follows this. To make it stronger: repeat each cell
3–5 times, add tasks from another repository, and add a run where AGY may read git.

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
