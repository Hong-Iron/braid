import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getBraidHome } from "../runtime.js";

function runGit(cwd: string, args: string[], timeoutMs = 6000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        resolve({ ok: false, stdout: String(stdout ?? ""), stderr: String(stderr || err.message) });
        return;
      }
      resolve({ ok: true, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

export interface GitProjectSnapshot {
  isGitRepo: boolean;
  branch: string | null;
  dirtyCount: number;
  changedFiles: Array<{ status: string; file: string }>;
  diffStat: string;
  diffPreview: string;
  worktrees: Array<{ path: string; branch: string; head: string }>;
  instructionFiles: Array<{ name: string; path: string; sizeBytes: number; preview: string }>;
}

export async function inspectProjectGit(cwd: string): Promise<GitProjectSnapshot> {
  const instructionFiles: GitProjectSnapshot["instructionFiles"] = [];
  for (const fname of ["CLAUDE.md", "AGENTS.md", "GEMINI.md", "SOUL.md", ".cursorrules"]) {
    const full = path.join(cwd, fname);
    try {
      const stat = fs.statSync(full);
      if (stat.isFile()) {
        const content = fs.readFileSync(full, "utf8");
        instructionFiles.push({
          name: fname,
          path: full,
          sizeBytes: stat.size,
          preview: content.slice(0, 1200),
        });
      }
    } catch {
      // not present
    }
  }

  const check = await runGit(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (!check.ok || check.stdout.trim() !== "true") {
    return {
      isGitRepo: false,
      branch: null,
      dirtyCount: 0,
      changedFiles: [],
      diffStat: "",
      diffPreview: "",
      worktrees: [],
      instructionFiles,
    };
  }

  const [branchRes, statusRes, statRes, diffRes, wtRes] = await Promise.all([
    runGit(cwd, ["branch", "--show-current"]),
    runGit(cwd, ["status", "--short"]),
    runGit(cwd, ["diff", "--stat"]),
    runGit(cwd, ["diff", "--unified=2"]),
    runGit(cwd, ["worktree", "list", "--porcelain"]),
  ]);

  const changedFiles = statusRes.stdout
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((line) => ({
      status: line.slice(0, 2).trim() || "?",
      file: line.slice(3).trim(),
    }));

  const worktrees: GitProjectSnapshot["worktrees"] = [];
  let curWt: Partial<{ path: string; branch: string; head: string }> = {};
  for (const line of wtRes.stdout.split("\n")) {
    if (line.startsWith("worktree ")) {
      if (curWt.path) {
        worktrees.push({
          path: curWt.path,
          branch: curWt.branch || "(detached)",
          head: curWt.head || "",
        });
      }
      curWt = { path: line.slice("worktree ".length).trim() };
    } else if (line.startsWith("HEAD ")) {
      curWt.head = line.slice("HEAD ".length).trim().slice(0, 8);
    } else if (line.startsWith("branch ")) {
      curWt.branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
    }
  }
  if (curWt.path) {
    worktrees.push({
      path: curWt.path,
      branch: curWt.branch || "(detached)",
      head: curWt.head || "",
    });
  }

  return {
    isGitRepo: true,
    branch: branchRes.stdout.trim() || "HEAD",
    dirtyCount: changedFiles.length,
    changedFiles,
    diffStat: statRes.stdout.trim(),
    diffPreview: diffRes.stdout.slice(0, 18_000),
    worktrees,
    instructionFiles,
  };
}

/**
 * Where a repo's thread worktrees live: under ~/.braid/worktrees, outside the project.
 * Inside the project they showed up as untracked files and agents working in the project
 * root could read (and copy) other threads' work.
 */
export function worktreeRootFor(repoPath: string): string {
  let real = path.resolve(repoPath);
  try {
    real = fs.realpathSync(real);
  } catch {
    // keep the resolved path
  }
  const name = path.basename(real).replace(/[^a-zA-Z0-9_.-]/g, "-") || "repo";
  const hash = createHash("sha1").update(real).digest("hex").slice(0, 8);
  return path.join(getBraidHome(), "worktrees", `${name}-${hash}`);
}

export async function createIsolatedWorktree(
  repoPath: string,
  slug: string
): Promise<{ ok: boolean; worktreePath?: string; branch?: string; error?: string }> {
  const safeSlug = slug.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 32) || "task";
  const branch = `braid/${safeSlug}-${Date.now().toString(36)}`;
  const wtRoot = worktreeRootFor(repoPath);
  const wtPath = path.join(wtRoot, branch.replace("/", "_"));
  fs.mkdirSync(wtRoot, { recursive: true });
  const res = await runGit(repoPath, ["worktree", "add", "-b", branch, wtPath]);
  if (!res.ok) {
    return { ok: false, error: res.stderr };
  }
  return { ok: true, worktreePath: wtPath, branch };
}
