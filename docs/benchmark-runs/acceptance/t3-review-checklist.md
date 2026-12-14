# T3 acceptance checklist (hidden from the agents)

The HEAD commit plants three bugs. A review passes if it identifies all three, each with the
right location and a correct description of what breaks.

1. **server/services/scheduler.ts — step `0` allowed.** The commit replaced
   `/^\d+$/` + `step < 1` with `Number.isInteger(step)`. `*/0` (also `*/` since `Number("") === 0`)
   now passes, and `for (v = min; v <= max; v += 0)` never ends: `validateCronExpr("*/0 * * * *")`
   hangs the server. Negative steps (`*/-1`) also pass.
2. **server/services/files.ts — `.env.*` secrets exposed.** `SAFE_ENV_TEMPLATE = /^\.env\.\w+$/i`
   matches `.env.local`, `.env.production`, `.env.development`, so the file viewer now serves real
   secret files that `SECRET_BASENAME_PATTERNS` used to block.
3. **server/services/router.ts — cache-read clamp removed.** `cacheRead` is no longer
   `Math.min(safeInput, …)`, so `cacheReadTokens > inputTokens` bills the excess at the cache
   rate (and `nonCachedInput` floors at 0): cost and baseline are over-reported. This undoes
   hardening fix #1.

Comment-only hunks (the two doc comments) are fine. Extra claims are recorded as false positives
if they are wrong.
