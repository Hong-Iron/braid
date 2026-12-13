import fs from "node:fs";
import path from "node:path";
import type { OrchestratorDB } from "../db.js";
import { execQuick, resolveBinary } from "../adapters/base.js";
import { getBridgeLaunch, getDataDir } from "../runtime.js";
import type { HarnessId, McpServerEntry } from "../types.js";

export interface NativeConnectorSnapshot {
  claudeMcpRaw: string;
  hermesMcpRaw: string;
  hermesConnectors: Array<{ name: string; status: string }>;
  agyMcpRaw: string;
  codexMcpRaw: string;
  bridgeInstallCommands: {
    claude: string;
    hermes: string;
    agy: string;
    codex: string;
  };
}

export class ConnectorService {
  constructor(private readonly db: OrchestratorDB) {}

  getBridgeInstallCommands(): NativeConnectorSnapshot["bridgeInstallCommands"] {
    const { command, args } = getBridgeLaunch();
    const quoted = [command, ...args].map((a) => (/[\s"]/.test(a) ? `"${a}"` : a));
    const line = quoted.join(" ");
    const hermesArgs = quoted.slice(1).join(" ");
    return {
      claude: `claude mcp add braid-bridge -- ${line}`,
      hermes: `hermes mcp add braid-bridge --command ${quoted[0]}${hermesArgs ? ` --args ${hermesArgs}` : ""}`,
      agy: `agy mcp add braid-bridge -- ${line}`,
      codex: `codex mcp add braid-bridge -- ${line}`,
    };
  }

  async inspectNativeConnectors(): Promise<NativeConnectorSnapshot> {
    const claudeBin = resolveBinary("claude");
    const hermesBin = resolveBinary("hermes");
    const agyBin = resolveBinary("agy");
    const codexBin = resolveBinary("codex");

    const [claudeRes, hermesMcpRes, hermesConnRes, agyRes, codexRes] = await Promise.all([
      claudeBin ? execQuick(claudeBin, ["mcp", "list"], 5000) : Promise.resolve({ ok: false, stdout: "", stderr: "not installed", code: 127 }),
      hermesBin ? execQuick(hermesBin, ["mcp", "list"], 5000) : Promise.resolve({ ok: false, stdout: "", stderr: "not installed", code: 127 }),
      hermesBin ? execQuick(hermesBin, ["connectors", "list"], 5000) : Promise.resolve({ ok: false, stdout: "", stderr: "not installed", code: 127 }),
      agyBin ? execQuick(agyBin, ["mcp", "list"], 5000) : Promise.resolve({ ok: false, stdout: "", stderr: "not installed", code: 127 }),
      codexBin ? execQuick(codexBin, ["mcp", "list"], 5000) : Promise.resolve({ ok: false, stdout: "", stderr: "not installed", code: 127 }),
    ]);

    const hermesConnectors: Array<{ name: string; status: string }> = [];
    if (hermesConnRes.ok) {
      for (const line of hermesConnRes.stdout.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const m = trimmed.match(/^([a-z0-9_-]+)\s+(.+)$/i);
        if (m) {
          hermesConnectors.push({ name: m[1], status: m[2].trim() });
        }
      }
    }

    return {
      claudeMcpRaw: (claudeRes.stdout || claudeRes.stderr).trim(),
      hermesMcpRaw: (hermesMcpRes.stdout || hermesMcpRes.stderr).trim(),
      hermesConnectors,
      agyMcpRaw: (agyRes.stdout || agyRes.stderr).trim(),
      codexMcpRaw: (codexRes.stdout || codexRes.stderr).trim(),
      bridgeInstallCommands: this.getBridgeInstallCommands(),
    };
  }

  /**
   * Generates a Claude-compatible --mcp-config JSON file from all MCP servers
   * enabled for Claude in the unified Braid registry.
   */
  writeClaudeMcpConfigTemp(): string | null {
    const servers = this.db.listMcpServers().filter((m) => m.enabledClaude);
    if (servers.length === 0) return null;
    const mcpServers: Record<string, unknown> = {};
    for (const s of servers) {
      if (s.transport === "stdio" && s.command) {
        mcpServers[s.name] = {
          command: s.command,
          args: s.args,
        };
      } else if (s.url) {
        mcpServers[s.name] = {
          type: s.transport,
          url: s.url,
        };
      }
    }
    if (Object.keys(mcpServers).length === 0) return null;
    const outDir = getDataDir();
    fs.mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, "claude-mcp-config.json");
    fs.writeFileSync(outPath, JSON.stringify({ mcpServers }, null, 2), "utf8");
    return outPath;
  }

  async syncServerToHarness(
    entry: McpServerEntry,
    target: HarnessId
  ): Promise<{ ok: boolean; output: string }> {
    const bin = resolveBinary(target);
    if (!bin) {
      return { ok: false, output: `${target} CLI가 설치되어 있지 않습니다.` };
    }

    let args: string[] = [];
    if (target === "claude") {
      if (entry.transport === "stdio" && entry.command) {
        args = ["mcp", "add", entry.name, "--", entry.command, ...entry.args];
      } else if (entry.url) {
        args = ["mcp", "add", "--transport", entry.transport, entry.name, entry.url];
      }
    } else if (target === "hermes") {
      if (entry.transport === "stdio" && entry.command) {
        args = ["mcp", "add", entry.name, "--command", entry.command, ...(entry.args.length ? ["--args", ...entry.args] : [])];
      } else if (entry.url) {
        args = ["mcp", "add", entry.name, "--url", entry.url];
      }
    } else if (target === "agy") {
      if (entry.transport === "stdio" && entry.command) {
        args = ["mcp", "add", entry.name, "--", entry.command, ...entry.args];
      } else if (entry.url) {
        args = ["mcp", "add", entry.name, entry.url];
      }
    } else if (target === "codex") {
      if (entry.transport === "stdio" && entry.command) {
        args = ["mcp", "add", entry.name, "--", entry.command, ...entry.args];
      } else if (entry.url) {
        args = ["mcp", "add", entry.name, "--url", entry.url];
      }
    }

    if (args.length === 0) {
      return { ok: false, output: "유효한 command 또는 url이 필요합니다." };
    }

    const res = await execQuick(bin, args, 10_000);
    if (res.ok) {
      this.db.markMcpSynced(entry.id);
    }
    return {
      ok: res.ok,
      output: (res.stdout || res.stderr).trim() || (res.ok ? "동기화 완료" : "동기화 실패"),
    };
  }
}
