import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildRichEnv } from "../adapters/base.js";

/** Marks the trailer line that ends a streamed command: `\x1eBRAID_END {json}`. */
export const TERMINAL_END_MARK = "\u001eBRAID_END ";
const CWD_MARK = "\u001eBRAID_CWD:";
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export interface TerminalRunResult {
  exitCode: number | null;
  cwd: string;
  truncated: boolean;
  signal: string | null;
}

/** Expands `~` and checks the folder exists; falls back to the home folder. */
export function resolveTerminalCwd(requested: string | undefined): string {
  const raw = (requested ?? "").trim();
  const expanded = raw.startsWith("~") ? path.join(os.homedir(), raw.slice(1)) : raw;
  if (expanded && path.isAbsolute(expanded)) {
    try {
      if (fs.statSync(expanded).isDirectory()) return expanded;
    } catch {
      // fall through
    }
  }
  return os.homedir();
}

/**
 * Runs one shell command in `cwd` (a login shell, so PATH matches the user's terminal),
 * streaming stdout and stderr as they arrive. Reports the folder the command ended in,
 * so `cd` carries over to the next command. Not a PTY: full-screen programs (vim, top)
 * and password prompts don't work.
 */
export function runTerminalCommand(opts: {
  command: string;
  cwd: string;
  onData: (chunk: string) => void;
  signal?: AbortSignal;
}): Promise<TerminalRunResult> {
  return new Promise((resolve) => {
    const isWin = process.platform === "win32";
    const shell = isWin ? "powershell.exe" : process.env.SHELL || "/bin/zsh";
    const script = isWin
      ? opts.command
      : // An EXIT trap reports the final folder even when the command calls `exit`.
        `trap '__braid_status=$?; printf "\\n\\036BRAID_CWD:%s\\n" "$PWD"; exit $__braid_status' EXIT\n${opts.command}`;
    const args = isWin ? ["-NoProfile", "-Command", script] : ["-l", "-c", script];

    const child = spawn(shell, args, {
      cwd: opts.cwd,
      env: { ...buildRichEnv(), TERM: "dumb", NO_COLOR: "1", PAGER: "cat", GIT_PAGER: "cat" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let finalCwd = opts.cwd;
    let bytes = 0;
    let truncated = false;
    let pending = "";

    const emit = (text: string) => {
      if (truncated) return;
      bytes += Buffer.byteLength(text);
      if (bytes > MAX_OUTPUT_BYTES) {
        truncated = true;
        opts.onData("\n[output truncated at 4 MB; command stopped]\n");
        child.kill("SIGTERM");
        return;
      }
      opts.onData(text);
    };

    // Hold back a possible partial marker so it never leaks into the output.
    const onStdout = (buf: Buffer) => {
      pending += buf.toString("utf8");
      const markAt = pending.indexOf(CWD_MARK);
      if (markAt >= 0) {
        const nl = pending.indexOf("\n", markAt);
        if (nl < 0) return;
        finalCwd = pending.slice(markAt + CWD_MARK.length, nl).trim() || finalCwd;
        const before = pending.slice(0, markAt).replace(/\n$/, "");
        pending = pending.slice(nl + 1);
        if (before) emit(before);
        return;
      }
      const keep = pending.lastIndexOf("\u001e");
      if (keep >= 0) {
        if (keep > 0) emit(pending.slice(0, keep));
        pending = pending.slice(keep);
      } else {
        emit(pending);
        pending = "";
      }
    };

    child.stdout.on("data", onStdout);
    child.stderr.on("data", (buf: Buffer) => emit(buf.toString("utf8")));

    const abort = () => child.kill("SIGTERM");
    opts.signal?.addEventListener("abort", abort, { once: true });

    child.on("error", (err) => {
      emit(`${err.message}\n`);
    });
    child.on("close", (code, signal) => {
      opts.signal?.removeEventListener("abort", abort);
      if (pending && !pending.startsWith(CWD_MARK)) emit(pending);
      resolve({ exitCode: code, cwd: finalCwd, truncated, signal: signal ?? null });
    });
  });
}
