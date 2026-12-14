#!/bin/bash
# Usage: grade-code.sh <runid> <task>  — copies hidden test in, runs it + PBT + core cron test + typecheck.
S=${BENCH:?set BENCH}
id=$1; t=$2; dir=$S/runs/$id; out=$S/logs/$id/acceptance.txt
[ -e $dir/node_modules ] || ln -s ${BRAID_REPO}/node_modules $dir/node_modules
f=$(ls $S/accept/$t-*.accept.test.ts); cp $f $dir/tests/
cd $dir
{
echo "== hidden acceptance test: $(basename $f)"; npx tsx --test tests/$(basename $f) 2>&1 | grep -E "^✔|^✖|^ℹ (pass|fail)"
echo "== tests/pbt.test.ts (existing property tests)"; npx tsx --test tests/pbt.test.ts 2>&1 | grep -E "^ℹ (pass|fail)"
echo "== tests/core.test.ts cron + any test the agent added (name filter: cron|Cron|macro|DOM|day-of)"; npx tsx --test --test-name-pattern="[Cc]ron|macro|DOM|DOW|day-of|@" tests/core.test.ts 2>&1 | grep -E "^✔|^✖|^ℹ (pass|fail)"
rm -f tests/$(basename $f)
echo "== typecheck (hidden test removed)"; npx tsc -p tsconfig.json --noEmit 2>&1 | tail -5; echo "tsc exit: ${PIPESTATUS[0]}"
} > $out 2>&1
rm -f tests/$(basename $f)
cat $out
