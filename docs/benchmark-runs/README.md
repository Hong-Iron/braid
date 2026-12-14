# Raw logs: with and without Braid, December 2026

The results table and what it shows are in [`../BENCHMARK.md`](../BENCHMARK.md#real-numbers-so-far).
This folder holds everything behind it.

## Layout

| Path | What it is |
| --- | --- |
| `prompts/tN.phase1.txt`, `tN.phase2.txt` | The two prompts for each task, as sent to both arms |
| `acceptance/t1-*.accept.test.ts`, `t2-*.accept.test.ts` | Hidden acceptance tests. The agents never saw them: they were copied into `tests/` only for grading, then removed |
| `acceptance/t3-review-checklist.md` | The three bugs planted for the review task, and how a review is graded |
| `acceptance/t3-planted-commit.diff` | The commit the T3 agents reviewed (on top of `e6f5f0e`) |
| `harness/run-solo.sh` | Claude alone: `claude -p` for step 1, `claude -p --resume <session>` for step 2 |
| `harness/run-braid.mjs` | Through Braid: drives a local Braid server's HTTP API. Step 1 on Claude, step 2 on AGY; Braid's runner builds the handoff packet when the harness changes |
| `harness/metrics.py`, `summarize.py` | Pull tokens, cost and wall time from the logs |
| `harness/grade-code.sh` | Grading for T1/T2: hidden test, `tests/pbt.test.ts`, the cron tests in `tests/core.test.ts` (including any the agent added), `tsc --noEmit` |
| `runs/<task>-solo/` | `phase1.claude.jsonl`, `phase2.claude.jsonl` (the CLI's `stream-json` output), `wall.json`, `final.diff`, `acceptance.txt` |
| `runs/<task>-braid-code/` | `thread.json` (every message Braid stored, with tokens, cost, tool calls and the handoff packet), `runs.json`, `wall.json`, `final.diff`, `acceptance.txt` |
| `runs/t1-braid-default-routing/` | The same T1 run with Braid's routing left on defaults; Claude hit the `monitor` rule's $0.10 cap |

## Edits made to the logs before committing

- The `system/init` event was removed from each `claude -p` log. It lists the
  machine's installed plugins, skills and MCP servers and is not part of the run.
- Home-directory paths are shown as `~`, and the temporary benchmark folder as
  `<scratch>`.

The Braid-arm logs are what Braid stored, not the CLIs' raw streams. Braid does not
record Claude's cache-write tokens, so that column is empty for the Braid arm.

## Rerunning

```bash
export BENCH=/some/empty/dir BRAID_REPO=/path/to/braid
```

1. Clone `BRAID_REPO` into `$BENCH/base`, then check out `e6f5f0e` as the branch `bench-base`.
   For T3, clone `base` into `$BENCH/base-t3` and apply `acceptance/t3-planted-commit.diff` as one commit.
2. Put the prompts in `$BENCH/prompts/` as `tN.phase1` and `tN.phase2`, and the
   acceptance tests in `$BENCH/accept/`.
3. Start Braid on a throwaway data dir:
   `BRAID_DATA_DIR=$BENCH/braid-data PORT=4399 npx tsx server/index.ts` (from `BRAID_REPO`).
4. `harness/run-solo.sh tN` and `RUN_ID=tN-braid-code PURPOSE=code node harness/run-braid.mjs tN`
   (use `PURPOSE=review` for T3), then `harness/grade-code.sh <run-id> tN` for T1/T2.

Versions used: Claude Code 2.1.346 (`claude-sonnet-5-5`), agy 1.5.30, Hermes Agent
v1.0.0 (installed but not used: the packets stayed under the 1,800-token threshold
where Braid calls the Hermes compressor). Spend for all seven runs: $2.17 of
Claude usage at list price, plus AGY quota.
