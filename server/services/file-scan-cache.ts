import fs from "node:fs";

/**
 * Incremental readers for the native CLI logs (~/.claude/projects, ~/.codex/sessions).
 *
 * Those logs can total gigabytes. Re-reading them with readFileSync on every quota or
 * telemetry refresh blocked the event loop for seconds, which stalled every other API
 * request and left the UI on loading states. These caches read only what changed and
 * yield to the event loop between chunks.
 */

const CHUNK_BYTES = 4 * 1024 * 1024;
const NEWLINE = 0x0a;

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

interface TailState<T> {
  ino: number;
  /** Byte offset just past the last complete line consumed. */
  offset: number;
  items: T[];
}

/**
 * Parses append-only JSONL files incrementally: on each call only the bytes appended since
 * the previous call are read and parsed. A file that shrank or was replaced is re-read.
 */
export class JsonlTailCache<T> {
  private readonly files = new Map<string, TailState<T>>();

  constructor(private readonly parseLine: (line: string, filePath: string) => T | null) {}

  async read(filePath: string, stat: fs.Stats): Promise<T[]> {
    let state = this.files.get(filePath);
    if (!state || state.ino !== stat.ino || stat.size < state.offset) {
      state = { ino: stat.ino, offset: 0, items: [] };
      this.files.set(filePath, state);
    }
    if (stat.size === state.offset) return state.items;

    let handle: fs.promises.FileHandle;
    try {
      handle = await fs.promises.open(filePath, "r");
    } catch {
      return state.items;
    }
    try {
      let position = state.offset;
      let carry: Buffer = Buffer.alloc(0);
      while (position < stat.size) {
        const len = Math.min(CHUNK_BYTES, stat.size - position);
        const chunk = Buffer.alloc(len);
        const { bytesRead } = await handle.read(chunk, 0, len, position);
        if (bytesRead <= 0) break;
        position += bytesRead;

        const buf = carry.length > 0 ? Buffer.concat([carry, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
        const lastNl = buf.lastIndexOf(NEWLINE);
        if (lastNl === -1) {
          carry = buf;
          continue;
        }
        // Split on the newline byte so multi-byte UTF-8 characters are never cut in half.
        const text = buf.subarray(0, lastNl).toString("utf8");
        carry = Buffer.from(buf.subarray(lastNl + 1));
        for (const line of text.split("\n")) {
          if (!line) continue;
          const item = this.parseLine(line, filePath);
          if (item !== null) state.items.push(item);
        }
        await yieldToEventLoop();
      }
      // Leave a trailing partial line (still being written) for the next call.
      state.offset = position - carry.length;
    } finally {
      await handle.close();
    }
    return state.items;
  }

  /** Drops state for files no longer in the scan window. */
  retainOnly(paths: Set<string>): void {
    for (const key of this.files.keys()) {
      if (!paths.has(key)) this.files.delete(key);
    }
  }
}

/**
 * Memoizes a per-file computation by (size, mtime, inode), so unchanged files are never
 * re-read. Use for files whose summary is not a simple append-only accumulation.
 */
export class FileResultCache<R> {
  private readonly files = new Map<string, { size: number; mtimeMs: number; ino: number; result: R }>();

  get(filePath: string, stat: fs.Stats, compute: () => R): R {
    const hit = this.files.get(filePath);
    if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs && hit.ino === stat.ino) {
      return hit.result;
    }
    const result = compute();
    this.files.set(filePath, { size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino, result });
    return result;
  }

  retainOnly(paths: Set<string>): void {
    for (const key of this.files.keys()) {
      if (!paths.has(key)) this.files.delete(key);
    }
  }
}
