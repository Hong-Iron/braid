/**
 * Entry point of the standalone `braid` executable (Node single executable application).
 *
 *   braid                 start the cockpit on 127.0.0.1:4310 and open it in the browser
 *   braid --port 4400     use another port (or PORT=4400)
 *   braid --no-open       do not open the browser
 *   braid mcp-bridge      run the stdio MCP bridge (what CLIs launch)
 *   braid --version
 *
 * Data lives in ~/.braid/data (override with BRAID_DATA_DIR). The web UI is embedded in the
 * executable and extracted to ~/.braid/app/<version>/web on first run.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

process.env.BRAID_STANDALONE = "1";

interface SeaApi {
  isSea(): boolean;
  getAsset(key: string): ArrayBuffer;
}

function loadSea(): SeaApi | null {
  try {
    const req = createRequire(process.execPath);
    return req("node:sea") as SeaApi;
  } catch {
    return null;
  }
}

/** CLI arguments after the executable (SEA may repeat the executable path in argv[1]). */
function cliArgs(): string[] {
  const argv = process.argv.slice(1);
  if (argv[0] && path.resolve(argv[0]) === path.resolve(process.execPath)) argv.shift();
  return argv;
}

function flagValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i >= 0) return args[i + 1];
  const eq = args.find((a) => a.startsWith(`${name}=`));
  return eq?.slice(name.length + 1);
}

/** Extracts the embedded web UI once per version and points the server at it. */
function prepareWebAssets(sea: SeaApi | null, version: string, braidHome: string): void {
  if (process.env.BRAID_WEB_DIR || !sea?.isSea()) return;
  const webDir = path.join(braidHome, "app", version, "web");
  const marker = path.join(webDir, ".complete");
  if (!fs.existsSync(marker)) {
    const manifest = JSON.parse(Buffer.from(sea.getAsset("web-manifest.json")).toString("utf8")) as string[];
    for (const rel of manifest) {
      const target = path.join(webDir, rel);
      if (!target.startsWith(webDir + path.sep)) continue; // never write outside webDir
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, Buffer.from(sea.getAsset(`web/${rel}`)));
    }
    fs.writeFileSync(marker, new Date().toISOString());
  }
  process.env.BRAID_WEB_DIR = webDir;
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // opening the browser is a convenience only
  }
}

async function main(): Promise<void> {
  const args = cliArgs();
  // Loaded lazily so BRAID_STANDALONE is set before any module reads the runtime paths.
  const runtime = await import("./runtime.js");
  const version = runtime.getAppVersion();

  if (args.includes("--version") || args.includes("-v")) {
    console.log(version);
    return;
  }
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`braid ${version}

Usage:
  braid [--port <n>] [--no-open]   start the cockpit (default port 4310)
  braid mcp-bridge                 run the stdio MCP bridge
  braid --version

Data: ${runtime.getDataDir()}`);
    return;
  }
  if (args[0] === "mcp-bridge") {
    const bridge = await import("./mcp-bridge.js");
    bridge.runMcpBridgeStdio();
    return;
  }

  prepareWebAssets(loadSea(), version, runtime.getBraidHome());

  const port = Number(flagValue(args, "--port") ?? process.env.PORT ?? 4310);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    console.error(`Invalid port: ${String(flagValue(args, "--port") ?? process.env.PORT)}`);
    process.exit(2);
  }

  const { startBraidServer } = await import("./index.js");
  try {
    await startBraidServer(port);
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
    console.error(
      code === "EADDRINUSE"
        ? `Port ${port} is already in use. Is Braid already running? Try --port <n>.`
        : `Braid failed to start: ${err instanceof Error ? err.message : String(err)}`
    );
    process.exit(1);
  }
  console.log(`   Data: ${runtime.getDataDir()}`);
  if (!args.includes("--no-open")) openBrowser(`http://127.0.0.1:${port}`);
}

void main();
