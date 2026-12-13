import type { ToolCallItem } from "../types";

const MEDIA_EXT = /\.(png|jpe?g|gif|webp|bmp|avif|svg|pdf)$/i;
const PATH_IN_TEXT =
  /(?:^|[\s"'`(=:[])((?:\/|~\/)[^\s"'`()<>|;,\]]+?\.(?:png|jpe?g|gif|webp|bmp|avif|svg|pdf))(?=$|[\s"'`),.;:\]])/gi;
const PATH_KEYS = ["file_path", "path", "Path", "TargetFile", "filename", "file", "output_path", "outputPath"];

export function isMediaPath(p: string): boolean {
  return MEDIA_EXT.test(p.trim());
}

export function isPdfPath(p: string): boolean {
  return /\.pdf$/i.test(p.trim());
}

export function mediaUrl(p: string, projectId?: string | null): string {
  const q = new URLSearchParams({ path: p });
  if (projectId) q.set("projectId", projectId);
  return `/api/files/raw?${q.toString()}`;
}

export function baseName(p: string): string {
  const parts = p.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

/** Image and PDF paths a tool call wrote, read, or mentioned. */
export function findMediaPaths(tool: ToolCallItem): string[] {
  const found = new Set<string>();
  const scanText = (text: string) => {
    for (const m of text.matchAll(PATH_IN_TEXT)) found.add(m[1]);
  };
  if (tool.input && typeof tool.input === "object") {
    for (const k of PATH_KEYS) {
      const v = (tool.input as Record<string, unknown>)[k];
      if (typeof v === "string" && isMediaPath(v)) found.add(v.trim());
    }
    for (const v of Object.values(tool.input)) if (typeof v === "string") scanText(v);
  } else if (typeof tool.input === "string") {
    scanText(tool.input);
  }
  if (tool.output) scanText(tool.output.slice(0, 20_000));
  return [...found];
}

/** Media across all tool calls of a message, in order, without duplicates. */
export function findMessageMedia(tools: ToolCallItem[]): string[] {
  const seen = new Set<string>();
  for (const t of tools) for (const p of findMediaPaths(t)) seen.add(p);
  return [...seen];
}
