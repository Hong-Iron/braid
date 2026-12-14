# Usage: python3 metrics.py <logdir>  -> prints per-phase metrics as JSON
import json, sys, os, glob
d = sys.argv[1]
out = {"wall": json.load(open(os.path.join(d, "wall.json")))}
def claude_result(p):
    res = [json.loads(l) for l in open(p) if '"type":"result"' in l]
    r = res[-1]; u = r.get("usage", {})
    return {"cli": "claude", "cost_usd": r.get("total_cost_usd"), "input": u.get("input_tokens"),
            "cache_creation": u.get("cache_creation_input_tokens"), "cache_read": u.get("cache_read_input_tokens"),
            "output": u.get("output_tokens"), "turns": r.get("num_turns"), "duration_ms": r.get("duration_ms"),
            "is_error": r.get("is_error"), "subtype": r.get("subtype"), "models": list((r.get("modelUsage") or {}).keys())}
if os.path.exists(os.path.join(d, "phase1.claude.jsonl")):
    out["phase1"] = claude_result(os.path.join(d, "phase1.claude.jsonl"))
    out["phase2"] = claude_result(os.path.join(d, "phase2.claude.jsonl"))
else:
    st = json.load(open(os.path.join(d, "thread.json")))
    msgs = [m for m in st["messages"] if m["role"] in ("assistant", "handoff")]
    out["messages"] = [{"role": m["role"], "harness": m["harness"], "model": m["model"], "input": m["inputTokens"],
                        "output": m["outputTokens"], "cache_read": m["cacheReadTokens"], "cost_usd": m["costUsd"],
                        "duration_ms": m["durationMs"], "status": m["status"],
                        **({"handoff": {k: m["handoffMeta"][k] for k in ("compressor", "rawEstimatedTokens", "compressedTokens")}} if m.get("handoffMeta") else {})}
                       for m in msgs]
print(json.dumps(out, indent=1))
