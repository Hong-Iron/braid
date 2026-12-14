import json, os, subprocess
import os as _os; S = _os.environ["BENCH"]
def m(r): return json.loads(subprocess.check_output(["python3", f"{S}/metrics.py", f"{S}/logs/{r}"]))
rows = []
for t in ("t1", "t2", "t3"):
    d = m(f"{t}-solo"); p1, p2 = d["phase1"], d["phase2"]
    rows.append(dict(run=f"{t}-solo", claude_usd=round(p2["cost_usd"], 4), p1_usd=round(p1["cost_usd"], 4), p2_usd=round(p2["cost_usd"] - p1["cost_usd"], 4),
        claude_cache_read=p1["cache_read"] + p2["cache_read"], claude_cache_write=p1["cache_creation"] + p2["cache_creation"],
        claude_out=p1["output"] + p2["output"], agy=None, wall=round(d["wall"]["phase1_wall_s"] + d["wall"]["phase2_wall_s"], 1), wall_p=d["wall"]))
for r in ("t1-braid-code", "t2-braid-code", "t3-braid-code", "t1-braid-default-routing"):
    d = m(r); ms = d["messages"]
    c = [x for x in ms if x["harness"] == "claude" and x["role"] == "assistant"][0]
    a = [x for x in ms if x["harness"] == "agy" and x["role"] == "assistant"][0]
    h = [x for x in ms if x["role"] == "handoff"][0]["handoff"]
    rows.append(dict(run=r, claude_usd=round(c["cost_usd"], 4), claude_cache_read=c["cache_read"], claude_out=c["output"], claude_status=c["status"],
        agy=dict(input=a["input"], cache_read=a["cache_read"], output=a["output"], braid_est_usd=a["cost_usd"], status=a["status"]),
        handoff=h, wall=round(d["wall"]["phase1_wall_s"] + d["wall"]["phase2_wall_s"], 1), wall_p=d["wall"]))
for r in rows: print(json.dumps(r))
print("total claude spend", round(sum(r["claude_usd"] for r in rows), 3))
