import { spawn, execFile, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  EffortLevel,
  HarnessId,
  HarnessStatus,
  PermissionMode,
  StreamEvent,
} from "../types.js";
import type { UsageLimitHit } from "./limits.js";

export interface AdapterRunOptions {
  prompt: string;
  cwd: string;
  model?: string;
  effort?: EffortLevel;
  permissionMode?: PermissionMode;
  nativeSessionId?: string | null;
  systemAppend?: string | null;
  useWorktree?: boolean;
  maxBudgetUsd?: number;
  /** Where maxBudgetUsd came from (e.g. `라우팅 규칙 "monitor"`), named when the cap stops a run. */
  budgetSource?: string;
  mcpConfigPath?: string | null;
  noSessionPersistence?: boolean;
  onEvent: (event: StreamEvent) => void;
  signal?: AbortSignal;
}

export interface AdapterRunResult {
  text: string;
  thinking: string;
  nativeSessionId: string | null;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  thinkingTokens: number;
  costUsd: number | null;
  durationMs: number;
  exitCode: number;
  error?: string;
  /** Set when the turn ended because the CLI hit its own usage/rate limit. */
  usageLimit?: UsageLimitHit | null;
}

export interface HarnessAdapter {
  readonly id: HarnessId;
  detectStatus(): Promise<HarnessStatus>;
  run(options: AdapterRunOptions): Promise<AdapterRunResult>;
}

const EXTRA_PATHS = [
  path.join(os.homedir(), ".local", "bin"),
  path.join(os.homedir(), ".gemini", "antigravity", "bin"),
  path.join(os.homedir(), "Library", "Application Support", "Antigravity", "bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];

export function buildRichEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const currentPath = process.env.PATH || "";
  const parts = currentPath.split(path.delimiter).filter(Boolean);
  for (const p of EXTRA_PATHS) {
    if (!parts.includes(p)) parts.push(p);
  }
  return {
    ...process.env,
    PATH: parts.join(path.delimiter),
    ...(extra ?? {}),
  };
}

export function resolveBinary(name: string): string | null {
  const env = buildRichEnv();
  const dirs = (env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

export function execQuick(
  bin: string,
  args: string[],
  timeoutMs = 6000
): Promise<{ ok: boolean; stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, env: buildRichEnv(), maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const code = typeof (err as { code?: unknown }).code === "number"
            ? Number((err as { code: number }).code)
            : 1;
          resolve({
            ok: false,
            stdout: String(stdout ?? ""),
            stderr: String(stderr || err.message || ""),
            code,
          });
          return;
        }
        resolve({
          ok: true,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          code: 0,
        });
      }
    );
  });
}

export function spawnLineStream(
  bin: string,
  args: string[],
  opts: {
    cwd: string;
    stdinText?: string;
    env?: Record<string, string>;
    signal?: AbortSignal;
    onLine: (line: string) => void;
    onStderr?: (chunk: string) => void;
  }
): Promise<{ exitCode: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(bin, args, {
        cwd: opts.cwd,
        env: buildRichEnv(opts.env),
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      reject(err);
      return;
    }

    let stdoutBuf = "";
    let stderrBuf = "";
    let settled = false;

    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      if (stdoutBuf.trim()) {
        opts.onLine(stdoutBuf);
      }
      resolve({ exitCode: code, stderr: stderrBuf });
    };

    const onAbort = () => {
      try {
        child.kill("SIGTERM");
        setTimeout(() => {
          if (!child.killed) child.kill("SIGKILL");
        }, 2500);
      } catch {
        // ignore
      }
    };

    if (opts.signal) {
      if (opts.signal.aborted) {
        onAbort();
      } else {
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdoutBuf += chunk;
      let nl = stdoutBuf.indexOf("\n");
      while (nl !== -1) {
        const line = stdoutBuf.slice(0, nl);
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (line.trim()) {
          opts.onLine(line);
        }
        nl = stdoutBuf.indexOf("\n");
      }
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderrBuf += chunk;
      opts.onStderr?.(chunk);
    });

    child.on("error", (err) => {
      opts.signal?.removeEventListener("abort", onAbort);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    child.on("close", (code) => {
      opts.signal?.removeEventListener("abort", onAbort);
      finish(code ?? 1);
    });

    if (opts.stdinText !== undefined) {
      child.stdin?.write(opts.stdinText);
    }
    child.stdin?.end();
  });
}
