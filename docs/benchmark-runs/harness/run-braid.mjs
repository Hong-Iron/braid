// Usage: node run-braid.mjs <task>  — phase 1 on Claude (sonnet), phase 2 on AGY (pro) through Braid's own
// auto-handoff (sendThreadMessage switches harness -> HandoffService packet as system append).
import fs from "node:fs";
import { execSync } from "node:child_process";
const S = process.env.BENCH;
const API = "http://127.0.0.1:4399";
const t = process.argv[2];
const id = process.env.RUN_ID || `${t}-braid`, dir = `${S}/runs/${id}`, log = `${S}/logs/${id}`;
fs.mkdirSync(log, { recursive: true });
const base = t === "t3" ? `${S}/base-t3` : `${S}/base`;
fs.rmSync(dir, { recursive: true, force: true });
execSync(`git clone -q ${base} ${dir} && git -C ${dir} checkout -q bench-base`);
const j = async (method, path, body) => {
  const r = await fetch(API + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${txt}`);
  return JSON.parse(txt);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const proj = await j("POST", "/api/projects", { name: id, path: dir, defaultHarness: "claude" });
const thread = await j("POST", "/api/threads", { projectId: proj.id, title: id, activeHarness: "claude", activeModel: "sonnet", effort: "medium", permissionMode: "acceptEdits" });
async function turn(prompt, harness, model) {
  const before = (await j("GET", `/api/threads/${thread.id}`)).messages.filter((m) => m.role === "assistant").length;
  const t0 = Date.now();
  await j("POST", `/api/threads/${thread.id}/messages`, { prompt, harness, model, effort: "medium", permissionMode: "acceptEdits", ...(process.env.PURPOSE ? { purpose: process.env.PURPOSE } : {}) });
  for (;;) {
    await sleep(3000);
    const st = await j("GET", `/api/threads/${thread.id}`);
    const n = st.messages.filter((m) => m.role === "assistant" && m.status !== "streaming").length;
    if (!st.running && n > before) return (Date.now() - t0) / 1000;
    if (Date.now() - t0 > 30 * 60_000) throw new Error("timeout");
  }
}
const p1 = fs.readFileSync(`${S}/prompts/${t}.phase1`, "utf8");
const p2 = fs.readFileSync(`${S}/prompts/${t}.phase2`, "utf8");
const w1 = await turn(p1, "claude", "sonnet");
const w2 = await turn(p2, "agy", "pro");
const st = await j("GET", `/api/threads/${thread.id}`);
fs.writeFileSync(`${log}/thread.json`, JSON.stringify(st, null, 2));
const runs = await j("GET", `/api/runs?threadId=${thread.id}`).catch(() => null);
if (runs) fs.writeFileSync(`${log}/runs.json`, JSON.stringify(runs, null, 2));
fs.writeFileSync(`${log}/wall.json`, JSON.stringify({ phase1_wall_s: +w1.toFixed(1), phase2_wall_s: +w2.toFixed(1) }));
fs.writeFileSync(`${log}/final.diff`, execSync(`git -C ${dir} diff`).toString());
console.log(JSON.stringify({ w1, w2, messages: st.messages.map((m) => ({ role: m.role, harness: m.harness, model: m.model, in: m.inputTokens, out: m.outputTokens, cache: m.cacheReadTokens, cost: m.costUsd, status: m.status, comp: m.handoffMeta?.compressor })) }, null, 1));
