import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Where Braid keeps its files, depending on how it was started:
 * - from the repo (`npm start` / `npm run dev`): paths relative to the working directory;
 * - as the standalone executable: data under ~/.braid, web assets extracted next to it.
 * Everything is read at call time, so the standalone entry can set the environment first.
 */

/** Set by the standalone entry before the server is created. */
export function isStandalone(): boolean {
  return process.env.BRAID_STANDALONE === "1";
}

export function getBraidHome(): string {
  return process.env.BRAID_HOME || path.join(os.homedir(), ".braid");
}

export function getDataDir(): string {
  if (process.env.BRAID_DATA_DIR) return process.env.BRAID_DATA_DIR;
  return isStandalone() ? path.join(getBraidHome(), "data") : path.resolve(process.cwd(), ".data");
}

export function getWebDir(): string {
  return process.env.BRAID_WEB_DIR || path.resolve(process.cwd(), "dist/web");
}

/** How a CLI should launch the Braid MCP bridge. */
export function getBridgeLaunch(): { command: string; args: string[] } {
  if (isStandalone()) {
    return { command: process.execPath, args: ["mcp-bridge"] };
  }
  return { command: "npx", args: ["tsx", path.resolve(process.cwd(), "server/mcp-bridge.ts")] };
}

let cachedVersion: string | null = null;

/**
 * The running Braid version. The executable build bakes it in through
 * BRAID_BUILD_VERSION; from the repo it is read from package.json.
 */
export function getAppVersion(): string {
  if (cachedVersion) return cachedVersion;
  const baked = process.env.BRAID_BUILD_VERSION;
  if (baked) {
    cachedVersion = baked;
    return baked;
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf8")) as {
      name?: string;
      version?: string;
    };
    cachedVersion = pkg.name === "braid" && pkg.version ? pkg.version : "0.0.0";
  } catch {
    cachedVersion = "0.0.0";
  }
  return cachedVersion;
}
