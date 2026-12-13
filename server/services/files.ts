import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { OrchestratorDB } from "../db.js";
import type { FilePreviewResponse } from "../types.js";

const MAX_READ_BYTES = 512 * 1024; // 512 KB preview cap

const SECRET_BASENAME_PATTERNS = [
  /^\.env(?:\..+)?$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/i,
  /^credentials(?:\.[^.]+)?\.json$/i,
  /^auth\.json$/i,
  /^secrets?(?:\.[^.]+)?\.(?:json|ya?ml|toml)$/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /^\.netrc$/i,
  /^\.htpasswd$/i,
  /\.(?:pem|key|p12|pfx|keystore|jks)$/i,
];

const SAFE_ENV_EXAMPLES = new Set([".env.example", ".env.sample", ".env.template"]);

function isBlockedSecretFile(absPath: string): boolean {
  const normalized = absPath.split(path.sep).join("/");
  if (normalized.includes("/.git/") || normalized.endsWith("/.git")) {
    return true;
  }
  const base = path.basename(absPath);
  if (SAFE_ENV_EXAMPLES.has(base.toLowerCase())) return false;
  return SECRET_BASENAME_PATTERNS.some((rx) => rx.test(base));
}

function detectLanguage(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const base = path.basename(filePath).toLowerCase();
  if (base === "dockerfile") return "dockerfile";
  if (base === "makefile") return "makefile";
  switch (ext) {
    case ".ts":
      return "typescript";
    case ".tsx":
      return "tsx";
    case ".js":
    case ".mjs":
    case ".cjs":
      return "javascript";
    case ".jsx":
      return "jsx";
    case ".json":
    case ".jsonl":
      return "json";
    case ".md":
    case ".mdx":
      return "markdown";
    case ".yaml":
    case ".yml":
      return "yaml";
    case ".css":
    case ".scss":
      return "css";
    case ".html":
    case ".htm":
      return "html";
    case ".py":
      return "python";
    case ".sql":
      return "sql";
    case ".sh":
    case ".zsh":
    case ".bash":
      return "shell";
    case ".tla":
    case ".cfg":
      return "tla";
    case ".toml":
      return "toml";
    case ".xml":
    case ".svg":
      return "xml";
    case ".rs":
      return "rust";
    case ".go":
      return "go";
    default:
      return "text";
  }
}

/** Media the raw endpoint serves, by extension. */
export const MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
};

/**
 * Temp folders agents write screenshots and renders into. Opened for media files only.
 */
function mediaOnlyRoots(): string[] {
  const roots = new Set<string>([os.tmpdir(), "/tmp", "/private/tmp"]);
  const out: string[] = [];
  for (const r of roots) {
    try {
      out.push(fs.realpathSync(r));
    } catch {
      // missing on this platform
    }
  }
  return out;
}

function collectAllowedRoots(db: OrchestratorDB, includeMediaRoots = false): string[] {
  const roots = new Set<string>([path.resolve(process.cwd())]);
  for (const p of db.listProjects()) {
    if (p.path) roots.add(path.resolve(p.path));
  }
  for (const t of db.listThreads()) {
    if (t.worktreePath) roots.add(path.resolve(t.worktreePath));
  }
  // Safe artifact / plan directories inspected in SessionsView
  roots.add(path.resolve(os.homedir(), ".gemini", "antigravity", "brain"));
  roots.add(path.resolve(os.homedir(), ".claude", "plans"));
  if (includeMediaRoots) for (const r of mediaOnlyRoots()) roots.add(r);
  return Array.from(roots);
}

function isInsideRoot(targetAbs: string, rootAbs: string): boolean {
  const normalizedTarget = path.resolve(targetAbs);
  const normalizedRoot = path.resolve(rootAbs);
  return (
    normalizedTarget === normalizedRoot ||
    normalizedTarget.startsWith(normalizedRoot + path.sep)
  );
}

function resolveSafePath(
  db: OrchestratorDB,
  opts: { filePath: string; projectId?: string; baseDir?: string; media?: boolean }
): { absPath: string; matchedRoot: string } {
  const raw = opts.filePath.trim().replace(/^file:\/\//i, "");
  if (!raw) throw new Error("파일 경로가 비어 있습니다.");

  const expanded = raw.startsWith("~/")
    ? path.join(os.homedir(), raw.slice(2))
    : raw;

  const allowedRoots = collectAllowedRoots(db, Boolean(opts.media));
  const project = opts.projectId ? db.getProject(opts.projectId) : null;
  const preferredBase = project?.path
    ? path.resolve(project.path)
    : opts.baseDir && allowedRoots.some((r) => isInsideRoot(opts.baseDir!, r))
      ? path.resolve(opts.baseDir)
      : path.resolve(process.cwd());

  const candidateAbs = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(preferredBase, expanded);

  // Follow symlinks when file exists so symlink escape outside allowed roots is blocked
  const realAbs = fs.existsSync(candidateAbs)
    ? fs.realpathSync(candidateAbs)
    : candidateAbs;

  const matchedRoot = allowedRoots.find((r) => {
    const realRoot = fs.existsSync(r) ? fs.realpathSync(r) : r;
    return isInsideRoot(realAbs, realRoot);
  });

  if (!matchedRoot) {
    throw new Error("허용된 프로젝트 또는 아티팩트 디렉터리 외부의 파일은 열 수 없습니다.");
  }

  if (isBlockedSecretFile(realAbs)) {
    throw new Error("보안 정책상 민감 자격증명/키 파일(.env, auth.json, .pem 등)은 뷰어로 열 수 없습니다.");
  }

  return { absPath: realAbs, matchedRoot };
}

export function readSafeLocalFile(
  db: OrchestratorDB,
  opts: { filePath: string; projectId?: string; baseDir?: string }
): FilePreviewResponse {
  const { absPath, matchedRoot } = resolveSafePath(db, opts);

  if (!fs.existsSync(absPath)) {
    throw new Error(`파일을 찾을 수 없습니다: ${opts.filePath}`);
  }

  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    throw new Error("디렉터리가 아닌 일반 파일만 미리볼 수 있습니다.");
  }

  const bytesToRead = Math.min(stat.size, MAX_READ_BYTES);
  const buffer = Buffer.alloc(bytesToRead);
  const fd = fs.openSync(absPath, "r");
  try {
    fs.readSync(fd, buffer, 0, bytesToRead, 0);
  } finally {
    fs.closeSync(fd);
  }

  const sampleLen = Math.min(buffer.length, 4096);
  let isBinary = false;
  for (let i = 0; i < sampleLen; i++) {
    if (buffer[i] === 0) {
      isBinary = true;
      break;
    }
  }

  const content = isBinary ? "" : buffer.toString("utf8");
  const lineCount = isBinary
    ? 0
    : content.length === 0
      ? 0
      : content.split(/\r?\n/).length;

  const relFromRoot = path.relative(matchedRoot, absPath).split(path.sep).join("/");
  const displayPath =
    relFromRoot && !relFromRoot.startsWith("..") ? relFromRoot : path.basename(absPath);

  return {
    path: absPath,
    displayPath,
    name: path.basename(absPath),
    ext: path.extname(absPath).toLowerCase(),
    language: detectLanguage(absPath),
    sizeBytes: stat.size,
    lineCount,
    modifiedAt: Math.round(stat.mtimeMs),
    truncated: stat.size > MAX_READ_BYTES,
    isBinary,
    content,
  };
}

export function revealSafeLocalFile(
  db: OrchestratorDB,
  opts: { filePath: string; projectId?: string; baseDir?: string }
): { ok: boolean; path: string } {
  const { absPath } = resolveSafePath(db, opts);
  if (!fs.existsSync(absPath)) {
    throw new Error(`파일을 찾을 수 없습니다: ${opts.filePath}`);
  }
  if (process.platform === "darwin") {
    const proc = spawnSync("open", ["-R", absPath], { timeout: 5000 });
    return { ok: proc.status === 0, path: absPath };
  }
  return { ok: false, path: absPath };
}

/**
 * Resolves an image or PDF for the raw media endpoint: same allowed roots and secret
 * rules as the text viewer, plus temp folders, and only for known media extensions.
 */
export function resolveSafeMediaFile(
  db: OrchestratorDB,
  opts: { filePath: string; projectId?: string; baseDir?: string }
): { absPath: string; contentType: string; sizeBytes: number } {
  const ext = path.extname(opts.filePath.trim()).toLowerCase();
  const contentType = MEDIA_TYPES[ext];
  if (!contentType) throw new Error("이미지 또는 PDF 파일만 열 수 있습니다.");
  const { absPath } = resolveSafePath(db, { ...opts, media: true });
  if (MEDIA_TYPES[path.extname(absPath).toLowerCase()] !== contentType) {
    throw new Error("이미지 또는 PDF 파일만 열 수 있습니다.");
  }
  if (!fs.existsSync(absPath)) throw new Error(`파일을 찾을 수 없습니다: ${opts.filePath}`);
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) throw new Error("일반 파일만 열 수 있습니다.");
  return { absPath, contentType, sizeBytes: stat.size };
}
