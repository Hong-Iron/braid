<p align="center">
  <img src="docs/assets/braid-icon.png" width="112" height="112" alt="Braid icon">
</p>

<h1 align="center">Braid</h1>

<p align="center"><b>Out of Claude quota halfway through a task? Switch the thread to Codex, Antigravity or a local model.<br>Braid hands over the context, so the next CLI picks up where the last one stopped.</b></p>

<p align="center">
  <a href="https://github.com/Hong-Iron/braid/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/Hong-Iron/braid?sort=semver"></a>
  <a href="https://github.com/Hong-Iron/braid/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Hong-Iron/braid/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Node 22.13+" src="https://img.shields.io/badge/node-%E2%89%A522.13-3c873a">
  <a href="https://buymeacoffee.com/hongiron"><img alt="Buy Me a Coffee" src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?logo=buymeacoffee&logoColor=black"></a>
</p>

<p align="center">
  <img src="docs/assets/handoff.gif" alt="Claude adds input validation; one click hands the thread to AGY, which writes and runs the tests" width="900">
</p>
<p align="center"><sub>A real run: Claude adds input validation, one click hands the thread to Antigravity, and Antigravity writes and runs the tests. The wait for Antigravity is sped up 5×.</sub></p>

Braid is a local workspace (web or desktop app) for the coding CLIs you already use: **Claude Code (`claude`)**, **Antigravity (`agy`)**, **OpenAI Codex (`codex`)** and **Hermes Agent (`hermes`, a local model)**. Each one runs as its own CLI with all of its features; Braid keeps the conversation, files and diffs in one thread, so any of them can continue it.

```mermaid
flowchart LR
  User["Braid Cockpit (React + WS + SQLite)"] --> Router["Smart Router & Purpose Matrix"]
  Router -->|Explore / Summarize / Monitor $0| Hermes["Hermes Agent (Local LLM)"]
  Router -->|Plan / Review| AGY["Antigravity (agy CLI)"]
  Router -->|Core Code / Deep Debug| Claude["Claude Code (claude CLI)"]
  Router -->|Coding / Reasoning| Codex["OpenAI Codex (codex CLI)"]
  Hermes & AGY & Claude & Codex <--> MCP["Braid Stdio MCP Bridge + Knowledge Journal + Graphify"]
```

---

## How the handoff works

- Click another engine in the thread header (or pick it in the composer). Braid builds a handoff packet from the thread: the goal, a distilled recent history, the previous agent's last reply in full, the files touched, and the uncommitted diff. The next CLI starts from that packet instead of a blank session.
- The packet is made deterministically by default. A local Hermes model can compress long threads further, at no API cost.
- Pipelines do the same between stages (for example plan with one engine, code with another).
- **When a CLI hits its usage limit:** if a turn ends because the CLI ran into its own usage, quota or rate limit (Claude's session/5-hour/weekly limits, Codex's usage limit and quota errors, AGY's quota errors), Braid marks the turn and posts a note with one button per other installed engine. A click hands the thread's context to that engine and re-runs the same request there. In Auto mode Braid does this by itself and says so in the thread. Daily budget limits you set in Braid, and a missing CLI, also switch engines in Auto mode and leave a note.
- **What it does not do yet:** it only reacts once a turn has failed on the limit; it does not read how much quota is left and switch beforehand. Limits are recognised from the messages each CLI prints, so a CLI that changes its wording can slip through until Braid is updated.

**About benchmarks:** earlier versions of this README showed savings figures (-91% cost and others). Most of those rested on assumptions in the benchmark script, so they have been removed until real tasks are measured with and without Braid. See [docs/BENCHMARK.md](docs/BENCHMARK.md).

---

## Core Capabilities

- **Home Dashboard (`⌘1`): GitHub-Style Contribution Grass, Calendar & TODOs**

  <img src="docs/screenshots/home.png" alt="Braid home: contribution graph, calendar and TODOs" width="720">

  - 53-week GitHub-style activity heatmap unifying sessions, agent runs, completed TODOs, Knowledge Journal entries, and scheduled executions across all 4 harnesses, adapting cleanly to all 6 themes and 4 accents.
  - Interactive monthly calendar synced with the heatmap and active schedules, paired with a persistent SQLite TODO list featuring 1-click delegation to the Tasks Board (`POST /api/todos/:id/send-to-task`).
- **4 Native CLI Adapters (Zero Capability Loss)**
  - `claude -p --output-format stream-json --verbose --include-partial-messages`
  - `hermes chat --query-file - --oneshot --format stream-json`
  - `agy -p --output-format stream-json`
  - `codex exec --json` / `codex exec resume <thread_id> --json`
  - Live model discovery directly from each CLI's local config (`~/.claude/settings.json`, `~/.hermes/config.yaml`, `~/.codex/config.toml`, and live `agy` catalog) with searchable dropdowns.
- **Zero-Waste Cross-Harness Handoff (`/handoff`)**
  - Seamlessly switch any active thread between `Hermes ↔ AGY ↔ Claude ↔ Codex` with a deterministic handoff packet (goal, recent history, the last reply in full, touched files, the uncommitted diff), optionally compressed by a local Hermes model.
- **Rolling 5-Hour Quota Window Renewal & Multi-Target Scheduler**
  - Automatically fires ultra-low-token pings (`haiku` / `flash` / `codex-mini-latest`) every `N` minutes (default `302 min = 5h 2m`) strictly inside your configured active hours (e.g. `07:00–23:00`), plus cron & one-shot delivery to Harnesses, Threads, Native Sessions, Telegram/Discord/Slack (`hermes send`), and HTTP Webhooks.
  - Always-visible sidebar HUD tracking remaining **5-hour** & **weekly** quotas across all 4 engines.
- **Per-Project Roles, Multi-Stage Pipelines & Sub-Sessions**
  - Design custom roles and multi-harness relay pipelines (`Scout $0 -> Plan -> Code -> Verify`) per project, switch projects directly inside the workspace, spawn child sub-sessions with inherited context, inspect deliverables/commands/diffs visually, merge child results back into parent threads (with TLA+ concurrency guards), and delete sessions cleanly with recursive cascade.
- **Built-in Shared Skills Hub & Graphify Knowledge Graph**
  - Ships 8 shared cross-harness skills (`graphify`, `ponytail`, `caveman`, `superpowers`, `planning-with-files`, `unslop`, `security-review`, `knowledge-journal`) injected at runtime AND syncable as standard `SKILL.md` files across all 4 CLIs.
- **Compounding 4-Step Project Knowledge Journal (`⌘6`)**
  - Automatically captures **(1) What was attempted, (2) What the problem was, (3) How it was resolved, (4) Why it worked & transferability** with full provenance (harness, model, role, timestamp) into SQLite + `.braid/KNOWLEDGE_BASE.md` + MCP tools (`braid_record_knowledge`, `braid_search_knowledge`).
- **Safe Local File Viewer**
  - Click any file path in chat, tool outputs, deliverables, or git changes to preview with line numbers and reveal in Finder — guarded by `fs.realpathSync` boundary containment and strict secret blocking (`.env`, `.pem`, `.key`, `.git/config`).
- **Local-Only API Guard**
  - The server binds to `127.0.0.1` and additionally rejects non-loopback `Host` headers (DNS rebinding), foreign `Origin` headers on HTTP and WebSocket (cross-site requests from any open web page), and `Sec-Fetch-Site: cross-site` API calls (`server/services/local-guard.ts`). Local CLIs, the MCP bridge, and the Vite dev server keep working.
- **4-Stage Trust Pyramid & Harness Verification (`npm run verify`)**
  1. **Deterministic Architecture Lint**: 6 structural/safety rules across 80 files with agent-remediation error messages (`0` violations).
  2. **Feature Map & Standard CLI**: [docs/feature-map.yaml](docs/feature-map.yaml) + [FEATURE_MAP.md](FEATURE_MAP.md) (`73/73` verified paths) + `scripts/braid-cli.ts`.
  3. **Runtime Evidence, PBT & Adversarial Stress**: 19 core integration tests + 5 `fast-check` PBT suites + 13 adversarial fuzz/security/concurrency suites (7,500+ randomized inputs + 300-step API state-machine fuzz, `0` HTTP 500s).
  4. **Formal Verification**: TLA+ spec ([docs/formal/BraidConcurrency.tla](docs/formal/BraidConcurrency.tla)) verified via bounded state-space model checker (`28` states, `48` transitions, `0` deadlocks) + mathematical invariant proofs.
- **Calm Restraint-First UI & Bilingual Localization**
  - Built following [heydamir/unslop](https://github.com/heydamir/unslop) (CC BY 4.0) design principles: 6 neutral surface themes (`Dark`/`Light` × `Graphite`/`Warm`/`Ink`), tabular 3-digit comma numerals, and full English (`en`, default) & Korean (`ko`) switching.

---

## Screenshots

Captured from a demo workspace with sample data.

| Workspace | Tasks Board |
| --- | --- |
| ![Workspace](docs/screenshots/workspace.png) | ![Tasks Board](docs/screenshots/tasks.png) |
| **Tokens & Cost** | **Roles & Pipelines** |
| ![Tokens & Cost](docs/screenshots/telemetry.png) | ![Roles & Pipelines](docs/screenshots/routing.png) |
| **Knowledge Journal** | **Settings** |
| ![Knowledge Journal](docs/screenshots/knowledge.png) | ![Settings](docs/screenshots/settings.png) |

---

## Install

### Desktop app

Braid runs as its own app window, like other desktop apps; nothing opens in a web browser.

**macOS (Apple Silicon)**

```bash
curl -fsSL https://raw.githubusercontent.com/Hong-Iron/braid/main/install.sh | sh
open -a Braid
```

The script downloads `Braid-app-<version>-darwin-arm64.zip` from the [latest release](https://github.com/Hong-Iron/braid/releases/latest), checks its SHA-256 and installs `Braid.app` into `~/Applications`. Run it again to update; Braid tells you when a new release is out.

> The app is ad hoc signed, not notarized. Installed with the script it opens normally. If you download the zip in a browser instead, macOS will say it can't verify the developer: right-click Braid.app › Open once, or run `xattr -dr com.apple.quarantine Braid.app`.

**Windows / Linux:** download `Braid-app-<version>-win32-x64.zip`, `Braid-app-<version>-linux-x64.tar.gz` or `Braid-app-<version>-linux-arm64.tar.gz` from the releases page, extract it, and run `Braid.exe` or `braid`.

Data lives in `~/.braid/data` (override with `BRAID_DATA_DIR`). The app also works as the stdio MCP bridge: CLIs launch it with the `mcp-bridge` argument and no window opens.

### Command-line version (no window)

For servers or headless use, the `braid` command runs the same cockpit and serves it to your browser:

```bash
curl -fsSL https://raw.githubusercontent.com/Hong-Iron/braid/main/install.sh | BRAID_CLI=1 sh   # macOS
curl -fsSL https://raw.githubusercontent.com/Hong-Iron/braid/main/install.sh | sh              # Linux

braid --port 4400     # another port;  --no-open  skips the browser
braid mcp-bridge      # the stdio MCP bridge that CLIs launch
braid --version
```

### Requirements

- One or more supported CLIs installed locally: `claude`, `hermes`, `agy`, `codex` (Braid detects installed harnesses and falls back gracefully).
- Release builds exist for macOS on Apple Silicon, Linux x64, Linux arm64 (from the release after v0.4.0) and Windows x64. On Intel Macs, run from source.
- Linux: the `braid` binary needs `libatomic1`, which minimal images (Docker, cloud VMs) may lack: `sudo apt-get install libatomic1`.
- From source only: **Node.js 22.13+** (uses the built-in `node:sqlite` module without flags).

### Run from source

```bash
git clone https://github.com/Hong-Iron/braid.git
cd braid
npm install
npm run build
npm start
```

### Build it yourself

```bash
npm run desktop          # run the desktop app from source
npm run build:desktop    # -> release/desktop/…/Braid.app + Braid-app-<version>-<platform>-<arch>.zip
npm run build:exe        # -> release/braid-<version>-<platform>-<arch> (command-line version)
sh scripts/package-exe.sh  # -> .tar.gz + .sha256, as attached to releases
```

This needs a Node 25.5+ binary built with single-executable support. Homebrew's Node is built without it, so point `BRAID_SEA_NODE` at an official [nodejs.org](https://nodejs.org) binary in that case. Publishing a GitHub release runs [`.github/workflows/release.yml`](.github/workflows/release.yml), which builds and attaches the desktop app and the command-line version for macOS (arm64), Linux (x64 and arm64) and Windows (x64).

### Adding projects

In **Workspace › + Add** or **Settings › Projects & MCP**, press **Choose…** to pick the folder in Finder (the system folder dialog on Windows and Linux), or type the path.

### Update Notifications

Braid checks the latest GitHub release on launch and every 6 hours, and shows a notice when a newer version exists. Only the public release endpoint is called. Turn it off, or check manually, under **Settings › General › Updates**.

For hot-reload development:

```bash
npm run dev
```

---

## Verification

```bash
npm run typecheck           # Strict TypeScript check across server, web, and tests
npm run verify              # Typecheck + full 4-stage Trust Pyramid (Arch Lint + Feature Map + Core + PBT + Stress + TLA+)
npm run verify:arch         # Stage 1: Deterministic architecture & safety linter
npm run verify:feature-map  # Stage 2: Feature Map path-drift check
npm run verify:pbt          # Stage 3a: fast-check property-based tests
npm run verify:stress       # Stage 3b: 7,500+ fuzz cases, security attacks & 300-step API state-machine fuzz
npm run verify:formal       # Stage 4: TLA+ bounded model checking & mathematical proofs
npm test                    # Core integration test suite
npm run benchmark           # Component checks (handoff packet size, lookup time); not a with/without measurement
```

---

## Cross-Agent Stdio MCP Bridge

Braid exposes a shared Stdio MCP server (`server/mcp-bridge.ts`) so `claude`, `agy`, `codex`, and `hermes` can directly delegate sub-tasks, query budgets, read shared memory, and record/search the 4-step Knowledge Journal:

```bash
npm run mcp-bridge
```

Or sync it to all installed CLIs in one click inside **Settings › Projects & MCP (`⌘,`)**.

---

## Documentation

- [FEATURE_MAP.md](FEATURE_MAP.md) — Complete feature-to-file index across UI, API, and server services
- [docs/BENCHMARK.md](docs/BENCHMARK.md) — What the benchmark script does and does not show, and the hardening log (19 fixed edge cases)
- [docs/formal/BraidConcurrency.tla](docs/formal/BraidConcurrency.tla) — TLA+ formal concurrency specification

---

## License & Attribution

- Licensed under the [MIT License](LICENSE).
- UI/UX craftsmanship inspired by [heydamir/unslop](https://github.com/heydamir/unslop) (Damir Sokolovsky, CC BY 4.0).
