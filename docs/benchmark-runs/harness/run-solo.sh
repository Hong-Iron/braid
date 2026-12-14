#!/bin/bash
# Usage: run-solo.sh <task>   (t1|t2|t3). Runs phase 1 and phase 2 in one claude session (claude -p, then --resume).
set -u
S=${BENCH:?set BENCH}
t=$1; id=$t-solo; dir=$S/runs/$id; log=$S/logs/$id; mkdir -p $log
base=$S/base; [ "$t" = t3 ] && base=$S/base-t3
rm -rf $dir; git clone -q $base $dir; (cd $dir && git checkout -q bench-base)
FLAGS=(-p --output-format stream-json --verbose --model sonnet --effort medium --permission-mode acceptEdits --max-budget-usd 2)
cd $dir
s=$(date +%s.%N 2>/dev/null || python3 -c 'import time;print(time.time())')
s=$(python3 -c 'import time;print(time.time())')
claude "${FLAGS[@]}" < $S/prompts/$t.phase1 > $log/phase1.claude.jsonl 2> $log/phase1.stderr
m=$(python3 -c 'import time;print(time.time())')
sid=$(grep '"type":"result"' $log/phase1.claude.jsonl | tail -1 | python3 -c 'import sys,json;print(json.loads(sys.stdin.read())["session_id"])')
claude "${FLAGS[@]}" --resume "$sid" < $S/prompts/$t.phase2 > $log/phase2.claude.jsonl 2> $log/phase2.stderr
e=$(python3 -c 'import time;print(time.time())')
echo "{\"phase1_wall_s\": $(python3 -c "print(round($m-$s,1))"), \"phase2_wall_s\": $(python3 -c "print(round($e-$m,1))")}" > $log/wall.json
git -C $dir diff > $log/final.diff
cat $log/wall.json
