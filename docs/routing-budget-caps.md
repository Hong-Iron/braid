# Per-run budget caps and explicitly chosen engines

Decision, December 2026. Code: `pickBudgetCap` in `server/services/router.ts`.

## Background

A routing rule (per purpose) and a project role can each set a per-run cost cap
(`maxBudgetUsd`; 0 means no cap). For Claude the cap is passed as
`--max-budget-usd`, and Claude stops the run when it reaches it.

In a benchmark run the classifier labelled a bug-fix prompt about cron as
`monitor`. The `monitor` rule had a $0.10 cap, sized for its own engine (free local
Hermes). The user had picked Claude explicitly, but the cap still went to Claude,
which stopped after 5 s at $0.116 with only "Claude execution error".

## Decision

A cap belongs to the role or rule that sets it and is sized for that role's or rule's
own engine. So:

| Situation | Cap applied? |
| --- | --- |
| Engine is `auto` (Braid picks the role's/rule's engine) | Yes |
| User picked an engine that is the role's/rule's own engine | Yes: the cap was set for it |
| User picked the role itself (`roleId`), whatever the engine | Yes: they chose its settings |
| User picked a different engine than the role/rule was written for | **No** |

As before, the first source decides: a matching project role, then the routing rule.
A role with a cap of 0 means "no cap", even when the rule has one.

Daily budget policies are separate and unchanged: they never downgrade an explicitly
chosen engine, and a cap the user wants on every Claude run belongs in a role or rule
whose engine is Claude.

## Why not keep inheriting the cap

- A cap sized for a free engine is meaningless or harmful on a paid one: $0.10 does
  not cover Claude reading a repository once.
- The purpose behind the cap comes from a keyword classifier, which can be wrong. An
  explicit engine choice is a stronger signal of intent than that guess.
- The opposite rule (drop every cap on an explicit engine) would also drop caps the
  user set for that very engine, or on a role they chose on purpose.

## Related changes

- When a cap does stop Claude (result subtype `error_max_budget_usd`), the error now
  names the cap, the amount spent and the rule, role or schedule that set it, instead
  of "Claude execution error".
- The classifier treats a bug report ("the daily cron job never fires on Sundays",
  "스케줄이 실행되지 않아") as a code change, even without a verb like "fix". A failure
  named only as a condition of a periodic job ("alert me if the backup doesn't run")
  is still monitoring.
