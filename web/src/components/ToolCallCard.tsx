import { useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, FileCode2, Loader2, Terminal, XCircle } from "lucide-react";
import type { ToolCallItem } from "../types";
import { formatDuration } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { useFileViewer } from "./FileViewerModal";

function extractToolFilePath(input: ToolCallItem["input"]): string | null {
  if (!input || typeof input !== "object") return null;
  const rec = input as Record<string, unknown>;
  for (const k of ["file_path", "path", "Path", "TargetFile", "filename", "file"]) {
    const val = rec[k];
    if (typeof val === "string" && val.trim() && !val.startsWith("http")) {
      return val.trim();
    }
  }
  return null;
}

function summarizeInput(input: ToolCallItem["input"]): string {
  if (!input) return "";
  if (typeof input === "string") return input.slice(0, 80);
  const priorityKeys = ["command", "CommandLine", "file_path", "path", "Path", "query", "pattern", "url"];
  for (const k of priorityKeys) {
    if (k in input && input[k]) {
      return String(input[k]).slice(0, 90);
    }
  }
  const json = JSON.stringify(input);
  return json.length > 90 ? json.slice(0, 90) + "…" : json;
}

export function ToolCallCard({ tool }: { tool: ToolCallItem }) {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
  const { openFile } = useFileViewer();
  const summary = summarizeInput(tool.input);
  const filePath = extractToolFilePath(tool.input);

  return (
    <div className="overflow-hidden rounded-lg border border-line bg-canvas text-[12px]">
      <div className="flex h-9 w-full items-center gap-2 px-3 transition-colors duration-150 hover:bg-card">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {open ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} />
          )}
          {tool.status === "running" ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-ink-2" strokeWidth={1.5} />
          ) : tool.status === "error" || tool.isError ? (
            <XCircle className="h-4 w-4 shrink-0 text-negative" strokeWidth={1.5} />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.5} />
          )}
          <Terminal className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} />
          <span className="shrink-0 font-mono font-medium text-ink">{tool.name}</span>
          {summary && (
            <span className="flex-1 truncate font-mono text-[12px] text-ink-3">{summary}</span>
          )}
        </button>
        {filePath && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openFile(filePath);
            }}
            className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded border border-line bg-deep px-1.5 py-0.5 font-mono text-[10.5px] text-ink-2 hover:border-accent hover:text-accent"
            title={tr(`Open ${filePath}`, `${filePath} 열기`)}
          >
            <FileCode2 className="h-3 w-3" strokeWidth={1.5} />
            {tr("Open", "열기")}
          </button>
        )}
        {tool.durationMs !== undefined && tool.durationMs > 0 && (
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-3">
            {formatDuration(tool.durationMs)}
          </span>
        )}
      </div>

      {open && (
        <div className="space-y-3 border-t border-line bg-deep p-3">
          {tool.input !== undefined && (
            <div>
              <div className="mb-1 text-[11px] text-ink-3">{tr("Input", "입력")}</div>
              <pre className="max-h-48 overflow-auto rounded-md bg-canvas p-2.5 font-mono text-[11.5px] text-ink-2">
                {typeof tool.input === "string"
                  ? tool.input
                  : JSON.stringify(tool.input, null, 2)}
              </pre>
            </div>
          )}
          {tool.output !== undefined && (
            <div>
              <div className="mb-1 text-[11px] text-ink-3">{tr("Output", "출력")}</div>
              <pre
                className={`max-h-60 overflow-auto rounded-md bg-canvas p-2.5 font-mono text-[11.5px] whitespace-pre-wrap ${
                  tool.isError ? "text-negative" : "text-ink-2"
                }`}
              >
                {tool.output || tr("(empty)", "(비어 있음)")}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
