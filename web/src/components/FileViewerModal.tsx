import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Check,
  Code2,
  Copy,
  Eye,
  FileCode2,
  FolderOpen,
  Search,
  WrapText,
  X,
} from "lucide-react";
import type { FilePreviewResponse } from "../types";
import { api } from "../lib/api";
import { formatNumber, formatRelativeTime } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { CornerResizeHandle, useResizableSize } from "./ResizeHandle";
import { MarkdownView } from "./MarkdownView";
import {
  FileViewerContext,
  useFileViewer,
  type OpenFileRequest,
} from "./fileViewerContext";

export { useFileViewer, type OpenFileRequest };

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${formatNumber(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function FileViewerProvider({
  defaultProjectId,
  children,
}: {
  defaultProjectId?: string;
  children: ReactNode;
}) {
  const [request, setRequest] = useState<OpenFileRequest | null>(null);
  const [data, setData] = useState<FilePreviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renderMarkdown, setRenderMarkdown] = useState(true);
  const [wrapLines, setWrapLines] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [copiedMode, setCopiedMode] = useState<"path" | "content" | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [modalWidth, setModalWidth, resetModalWidth] = useResizableSize(
    "braid_modal_file_w",
    1024,
    520,
    1560
  );
  const [modalHeight, setModalHeight, resetModalHeight] = useResizableSize(
    "braid_modal_file_h",
    720,
    360,
    1020
  );
  const targetLineRef = useRef<HTMLTableRowElement | null>(null);
  const { tr } = useI18n();

  const openFile = useCallback(
    (req: OpenFileRequest | string) => {
      const normalized: OpenFileRequest =
        typeof req === "string"
          ? { path: req, projectId: defaultProjectId }
          : { ...req, projectId: req.projectId ?? defaultProjectId };
      if (!normalized.path.trim()) return;
      setRequest(normalized);
      setFindQuery("");
      setRevealed(false);
    },
    [defaultProjectId]
  );

  const closeFile = useCallback(() => {
    setRequest(null);
    setData(null);
    setError(null);
  }, []);

  useEffect(() => {
    if (!request) return;
    let alive = true;
    setLoading(true);
    setError(null);
    setData(null);

    const params = new URLSearchParams();
    params.set("path", request.path);
    if (request.projectId) params.set("projectId", request.projectId);
    if (request.baseDir) params.set("baseDir", request.baseDir);

    api<FilePreviewResponse>(`/api/files/read?${params.toString()}`)
      .then((res) => {
        if (!alive) return;
        setData(res);
        setRenderMarkdown(res.language === "markdown" && !request.line);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [request]);

  // Close on Escape
  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeFile();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [request, closeFile]);

  // Scroll highlighted target line into view
  useEffect(() => {
    if (data && request?.line && targetLineRef.current) {
      targetLineRef.current.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [data, request?.line, renderMarkdown]);

  const lines = useMemo(() => {
    if (!data || data.isBinary) return [];
    return data.content.split(/\r?\n/);
  }, [data]);

  const trimmedQuery = findQuery.trim().toLowerCase();
  const matchCount = useMemo(() => {
    if (!trimmedQuery) return 0;
    let count = 0;
    for (const ln of lines) {
      if (ln.toLowerCase().includes(trimmedQuery)) count += 1;
    }
    return count;
  }, [lines, trimmedQuery]);

  const copyText = async (mode: "path" | "content", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMode(mode);
      window.setTimeout(() => setCopiedMode(null), 1600);
    } catch {
      // clipboard unavailable
    }
  };

  const handleReveal = async () => {
    if (!request) return;
    try {
      await api("/api/files/reveal", {
        method: "POST",
        body: JSON.stringify({
          path: data?.path ?? request.path,
          projectId: request.projectId,
          baseDir: request.baseDir,
        }),
      });
      setRevealed(true);
      window.setTimeout(() => setRevealed(false), 1800);
    } catch {
      // ignore
    }
  };

  const ctxValue = useMemo(() => ({ openFile, closeFile }), [openFile, closeFile]);

  return (
    <FileViewerContext.Provider value={ctxValue}>
      {children}

      {request && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 md:p-6"
          onClick={closeFile}
          role="dialog"
          aria-modal="true"
          aria-label="파일 미리보기"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ width: `${modalWidth}px`, height: `${modalHeight}px` }}
            className="surface-card relative flex max-h-[94vh] max-w-[96vw] flex-col overflow-hidden shadow-xl"
          >
            <CornerResizeHandle
              onDelta={(dx, dy) => {
                setModalWidth((w) => w + dx * 2);
                setModalHeight((h) => h + dy * 2);
              }}
              onReset={() => {
                resetModalWidth();
                resetModalHeight();
              }}
              label={tr("Resize file viewer window", "파일 뷰어 창 크기 조절")}
            />
            {/* Modal Header */}
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line bg-deep px-5 py-3.5">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <FileCode2 className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.6} />
                  <h2 className="truncate font-mono text-[14.5px] font-semibold text-ink">
                    {data?.name ?? request.path.split("/").pop() ?? request.path}
                  </h2>
                  {data && (
                    <>
                      <span className="shrink-0 whitespace-nowrap rounded border border-line bg-card px-1.5 py-0.5 font-mono text-[10.5px] text-ink-2">
                        {data.language}
                      </span>
                      <span className="shrink-0 whitespace-nowrap font-mono text-[11px] tabular-nums text-ink-3">
                        {formatNumber(data.lineCount)} {tr("lines", "줄")} · {formatBytes(data.sizeBytes)} ·{" "}
                        {formatRelativeTime(data.modifiedAt)}
                      </span>
                    </>
                  )}
                  {request.line && (
                    <span className="shrink-0 whitespace-nowrap rounded border border-accent/35 bg-card px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-accent">
                      Line {formatNumber(request.line)}
                    </span>
                  )}
                </div>
                <div
                  className="truncate font-mono text-[11.5px] text-ink-3"
                  title={data?.path ?? request.path}
                >
                  {data?.displayPath ?? request.path}
                </div>
              </div>

              <div className="flex flex-wrap shrink-0 items-center gap-1.5">
                {data?.language === "markdown" && !data.isBinary && (
                  <button
                    type="button"
                    onClick={() => setRenderMarkdown((v) => !v)}
                    className="btn-secondary inline-flex h-7.5 shrink-0 whitespace-nowrap items-center gap-1 px-2.5 text-[11.5px]"
                  >
                    {renderMarkdown ? (
                      <>
                        <Code2 className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                        {tr("Raw Source", "원본 코드")}
                      </>
                    ) : (
                      <>
                        <Eye className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                        {tr("Markdown View", "마크다운 보기")}
                      </>
                    )}
                  </button>
                )}

                {data && !data.isBinary && !renderMarkdown && (
                  <button
                    type="button"
                    onClick={() => setWrapLines((v) => !v)}
                    className={`btn-secondary inline-flex h-7.5 shrink-0 whitespace-nowrap items-center gap-1 px-2.5 text-[11.5px] ${
                      wrapLines ? "border-accent text-accent" : ""
                    }`}
                  >
                    <WrapText className="h-3.5 w-3.5" strokeWidth={1.5} />
                    {tr("Wrap", "줄 바꿈")}
                  </button>
                )}

                {data && (
                  <>
                    <button
                      type="button"
                      onClick={() => void copyText("path", data.path)}
                      className="btn-secondary inline-flex h-7.5 shrink-0 whitespace-nowrap items-center gap-1 px-2.5 text-[11.5px]"
                    >
                      {copiedMode === "path" ? (
                        <Check className="h-3.5 w-3.5 text-accent" strokeWidth={1.6} />
                      ) : (
                        <Copy className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                      )}
                      {copiedMode === "path" ? tr("Path copied", "경로 복사됨") : tr("Copy Path", "경로 복사")}
                    </button>
                    {!data.isBinary && (
                      <button
                        type="button"
                        onClick={() => void copyText("content", data.content)}
                        className="btn-secondary inline-flex h-7.5 shrink-0 whitespace-nowrap items-center gap-1 px-2.5 text-[11.5px]"
                      >
                        {copiedMode === "content" ? (
                          <Check className="h-3.5 w-3.5 text-accent" strokeWidth={1.6} />
                        ) : (
                          <Copy className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                        )}
                        {copiedMode === "content" ? tr("Copied", "내용 복사됨") : tr("Copy Content", "내용 복사")}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleReveal()}
                      className="btn-secondary inline-flex h-7.5 shrink-0 whitespace-nowrap items-center gap-1 px-2.5 text-[11.5px]"
                      title={tr("Reveal file in macOS Finder", "macOS Finder에서 파일 위치 열기")}
                    >
                      <FolderOpen className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                      {revealed ? tr("Opened", "열림") : "Finder"}
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={closeFile}
                  className="btn-secondary inline-flex h-7.5 w-7.5 shrink-0 items-center justify-center p-0"
                  title={tr("Close (Esc)", "닫기 (Esc)")}
                >
                  <X className="h-4 w-4 text-ink-2" strokeWidth={1.5} />
                </button>
              </div>
            </div>

            {/* In-File Search Bar (Code mode) */}
            {data && !data.isBinary && !renderMarkdown && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-canvas px-5 py-2">
                <div className="relative flex-1 max-w-md">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-3"
                    strokeWidth={1.5}
                  />
                  <input
                    value={findQuery}
                    onChange={(e) => setFindQuery(e.target.value)}
                    placeholder={tr("Search inside file...", "파일 내용 내 검색...")}
                    className="surface-input h-7.5 w-full pl-8 pr-3 font-mono text-[12px] placeholder:text-ink-3"
                  />
                </div>
                <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums text-ink-3">
                  {trimmedQuery && (
                    <span className="text-accent">
                      {formatNumber(matchCount)} {tr("matching lines", "개 줄 일치")}
                    </span>
                  )}
                  {data.truncated && (
                    <span className="text-negative">
                      {tr("Large file (first 512 KB shown)", "대용량 파일(앞 512KB만 표시)")}
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Body */}
            <div className="flex-1 overflow-auto bg-canvas">
              {loading ? (
                <div className="p-10 text-center text-[13px] text-ink-3">
                  {tr("Loading file...", "파일 내용을 불러오는 중...")}
                </div>
              ) : error ? (
                <div className="m-5 rounded-lg border border-negative/35 bg-deep p-4 text-[13px] text-negative">
                  {error}
                </div>
              ) : !data ? null : data.isBinary ? (
                <div className="p-10 text-center space-y-2 text-[13px] text-ink-2">
                  <div>
                    {tr(
                      "Binary files cannot be previewed as text.",
                      "바이너리 파일은 텍스트 뷰어로 표시할 수 없습니다."
                    )}
                  </div>
                  <div className="font-mono text-[11.5px] text-ink-3">
                    {data.path} ({formatBytes(data.sizeBytes)})
                  </div>
                </div>
              ) : renderMarkdown && data.language === "markdown" ? (
                <div className="mx-auto max-w-4xl p-6">
                  <MarkdownView content={data.content} />
                </div>
              ) : (
                <table className="w-full border-collapse font-mono text-[12px] leading-[1.6]">
                  <tbody>
                    {lines.map((lineText, idx) => {
                      const lineNum = idx + 1;
                      const isTarget = request.line === lineNum;
                      const isMatch =
                        Boolean(trimmedQuery) &&
                        lineText.toLowerCase().includes(trimmedQuery);
                      return (
                        <tr
                          key={lineNum}
                          ref={isTarget ? targetLineRef : undefined}
                          className={
                            isTarget
                              ? "bg-accent/15"
                              : isMatch
                                ? "bg-raised"
                                : "hover:bg-deep/50"
                          }
                        >
                          <td
                            className={`w-[1%] min-w-[54px] whitespace-nowrap select-none border-r border-line px-3 py-0.5 text-right align-top tabular-nums ${
                              isTarget
                                ? "border-l-2 border-l-accent font-semibold text-accent"
                                : "text-ink-3"
                            }`}
                          >
                            {lineNum}
                          </td>
                          <td
                            className={`px-4 py-0.5 text-ink ${
                              wrapLines ? "whitespace-pre-wrap break-all" : "whitespace-pre"
                            }`}
                          >
                            {lineText || " "}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </FileViewerContext.Provider>
  );
}
