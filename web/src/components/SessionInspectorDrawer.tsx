import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FilePlus2,
  FileText,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type { HarnessId, NativeSessionSummary, SessionInspection } from "../types";
import { api } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { ResizeHandle, useResizableSize } from "./ResizeHandle";
import {
  formatNumber,
  formatRelativeTime,
  formatTokens,
  formatUsdFixed,
  HARNESS_META,
} from "../lib/format";
import { MarkdownView } from "./MarkdownView";
import { ToolCallCard } from "./ToolCallCard";
import { useFileViewer } from "./FileViewerModal";

interface SessionInspectorDrawerProps {
  target: { source: NativeSessionSummary["source"]; id: string } | null;
  onClose: () => void;
  onSelectTarget: (source: NativeSessionSummary["source"], id: string) => void;
  onResumeOrImport: (summary: NativeSessionSummary, targetHarness?: HarnessId) => void;
  onDeleteSession?: (
    summary: NativeSessionSummary,
    deleteNativeFile: boolean
  ) => Promise<void>;
  className?: string;
}

const FILE_ACTION_LABEL: Record<string, { en: string; ko: string; color: string }> = {
  artifact: { en: "Artifact", ko: "산출물", color: "text-accent" },
  created: { en: "Created", ko: "생성", color: "text-accent" },
  modified: { en: "Edited", ko: "수정", color: "text-ink" },
  read: { en: "Read", ko: "조회", color: "text-ink-3" },
};

export function SessionInspectorDrawer({
  target,
  onClose,
  onSelectTarget,
  onResumeOrImport,
  onDeleteSession,
  className,
}: SessionInspectorDrawerProps) {
  const { tr, isEn } = useI18n();
  const [data, setData] = useState<SessionInspection | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"deliverables" | "transcript" | "subsessions">("deliverables");
  const [openThinking, setOpenThinking] = useState<Record<string, boolean>>({});
  const [openArtifact, setOpenArtifact] = useState<string | null>(null);
  const [copiedFinal, setCopiedFinal] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [drawerWidth, setDrawerWidth, resetDrawerWidth] = useResizableSize(
    "braid_pane_session_drawer_w",
    520,
    360,
    1100
  );
  const { openFile } = useFileViewer();

  useEffect(() => {
    setConfirmDelete(false);
  }, [target?.source, target?.id]);

  useEffect(() => {
    if (!target) {
      setData(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    setTab("deliverables");
    api<SessionInspection>(
      `/api/sessions/inspect?source=${encodeURIComponent(target.source)}&id=${encodeURIComponent(target.id)}`
    )
      .then((res) => {
        if (!alive) return;
        setData(res);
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
  }, [target?.source, target?.id]);

  if (!target) return null;

  const meta = data ? HARNESS_META[data.summary.harness] : null;
  const maxToolCount = Math.max(1, ...(data?.toolBreakdown.map((t) => t.count) ?? [1]));

  const copyFinalOutput = () => {
    if (!data?.finalOutput) return;
    navigator.clipboard?.writeText(data.finalOutput);
    setCopiedFinal(true);
    setTimeout(() => setCopiedFinal(false), 1500);
  };

  return (
    <div
      style={className ? undefined : { width: `${drawerWidth}px` }}
      className={`relative flex h-full max-w-[90vw] shrink-0 flex-col border-l border-line bg-deep ${className ?? ""}`}
    >
      {!className && (
        <ResizeHandle
          orientation="vertical"
          reverse
          onDelta={(dx) => setDrawerWidth((w) => w + dx)}
          onReset={resetDrawerWidth}
          label={tr("Resize session inspector", "세션 인스펙터 너비 조절")}
          className="absolute inset-y-0 left-0"
        />
      )}
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0 flex-1 space-y-1">
          {data?.summary.parentId && (
            <button
              onClick={() =>
                onSelectTarget(data.summary.source, data.summary.parentId!)
              }
              className="inline-flex items-center gap-1 text-[11.5px] text-ink-3 hover:text-ink"
            >
              <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
              {tr(
                `Parent session (${data.summary.parentId.slice(0, 10)})`,
                `상위 세션 보기 (${data.summary.parentId.slice(0, 10)})`
              )}
            </button>
          )}
          <div className="flex items-center gap-2">
            {meta && (
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: meta.dotColor }}
              />
            )}
            <h2 className="truncate text-[15px] font-semibold text-ink">
              {data?.summary.title || tr("Session Inspector", "세션 상세 분석")}
            </h2>
          </div>
          {data && (
            <div className="flex flex-wrap items-center gap-2.5 font-mono text-[11.5px] tabular-nums text-ink-3">
              <span>{meta?.label}</span>
              {data.summary.isSubSession && (
                <span className="rounded bg-raised px-1.5 py-0.5 text-ink-2">
                  {tr("Sub", "서브")}
                  {data.summary.agentRole ? ` · ${data.summary.agentRole}` : ""}
                </span>
              )}
              {data.summary.model && <span>{data.summary.model}</span>}
              <span>
                {formatTokens(data.summary.inputTokens + data.summary.outputTokens)} tok
              </span>
              <span>{formatUsdFixed(data.summary.estimatedCostUsd)}</span>
              <span>{formatRelativeTime(data.summary.updatedAt)}</span>
            </div>
          )}
        </div>

        <button
          onClick={onClose}
          className="btn-secondary flex h-8 w-8 shrink-0 items-center justify-center"
          title={tr("Close", "닫기")}
        >
          <X className="h-4 w-4 text-ink-2" strokeWidth={1.5} />
        </button>
      </div>

      {/* Action Bar + Tab Switch */}
      {data && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-2.5">
          <div className="inline-flex rounded-lg border border-line bg-canvas p-0.5 text-[12px]">
            {(
              [
                { id: "deliverables", label: tr("Deliverables", "결과물 · 요약") },
                {
                  id: "transcript",
                  label: tr(
                    `Transcript (${formatNumber(data.turns.length)})`,
                    `대화 (${formatNumber(data.turns.length)})`
                  ),
                },
                {
                  id: "subsessions",
                  label: tr(
                    `Sub-Sessions (${formatNumber(data.subSessions.length)})`,
                    `서브 세션 (${formatNumber(data.subSessions.length)})`
                  ),
                },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`h-7 rounded-md px-2.5 font-medium transition-colors duration-150 ${
                  tab === t.id ? "bg-raised text-ink" : "text-ink-3 hover:text-ink"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => onResumeOrImport(data.summary)}
              className="btn-primary inline-flex h-7 items-center gap-1 px-2.5 text-[11.5px]"
            >
              <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.5} />
              {data.summary.source === "orchestrator" ? tr("Open", "열기") : tr("Resume", "이어받기")}
            </button>
            {data.summary.harness !== "hermes" && (
              <button
                onClick={() => onResumeOrImport(data.summary, "hermes")}
                className="btn-secondary h-7 px-2 text-[11px]"
              >
                → Hermes
              </button>
            )}
            {onDeleteSession && (
              <button
                type="button"
                onClick={() => setConfirmDelete((v) => !v)}
                className="btn-secondary inline-flex h-7 w-7 shrink-0 items-center justify-center p-0 hover:border-negative/40 hover:text-negative"
                title={tr("Delete this session", "이 세션 삭제")}
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>
            )}
          </div>
        </div>
      )}

      {data && confirmDelete && onDeleteSession && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-negative/30 bg-canvas px-5 py-2.5 text-[11.5px]">
          <span className="text-ink-2">
            {data.summary.source === "orchestrator"
              ? tr(
                  "Permanently delete this Braid thread (including sub-sessions)?",
                  "이 Braid 스레드(하위 서브 세션 포함)를 영구 삭제할까요?"
                )
              : data.summary.source === "agy-db"
                ? tr(
                    "Remove this AGY session from the Braid list? (Original preserved)",
                    "Braid 목록에서 이 AGY 세션을 제거할까요? (원본 보존)"
                  )
                : tr(
                    "Remove from list only, or also delete the original CLI session file.",
                    "목록에서만 제거하거나 원본 CLI 세션 파일까지 삭제할 수 있습니다."
                  )}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {data.summary.source === "orchestrator" ? (
              <button
                type="button"
                disabled={deleting}
                onClick={async () => {
                  setDeleting(true);
                  try {
                    await onDeleteSession(data.summary, false);
                    setConfirmDelete(false);
                  } finally {
                    setDeleting(false);
                  }
                }}
                className="rounded-md border border-negative/45 bg-deep px-2.5 py-1 font-medium text-negative hover:bg-raised"
              >
                {deleting ? tr("Deleting", "삭제 중") : tr("Delete Permanently", "영구 삭제")}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={async () => {
                    setDeleting(true);
                    try {
                      await onDeleteSession(data.summary, false);
                      setConfirmDelete(false);
                    } finally {
                      setDeleting(false);
                    }
                  }}
                  className="rounded-md border border-line-strong bg-deep px-2.5 py-1 font-medium text-ink hover:bg-raised"
                >
                  {tr("Remove from List", "목록에서 제거")}
                </button>
                {data.summary.source !== "agy-db" && (
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={async () => {
                      setDeleting(true);
                      try {
                        await onDeleteSession(data.summary, true);
                        setConfirmDelete(false);
                      } finally {
                        setDeleting(false);
                      }
                    }}
                    className="rounded-md border border-negative/45 bg-deep px-2.5 py-1 font-medium text-negative hover:bg-raised"
                  >
                    {tr("Delete Original File", "원본 파일까지 삭제")}
                  </button>
                )}
              </>
            )}
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="px-2 py-1 text-ink-3 hover:text-ink"
            >
              {tr("Cancel", "취소")}
            </button>
          </div>
        </div>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        {loading && (
          <div className="surface-card p-8 text-center text-[13px] text-ink-3">
            {tr("Analyzing session content and deliverables...", "세션 내용과 결과물을 분석하는 중")}
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-negative/40 bg-card p-4 text-[13px] text-negative">
            {error}
          </div>
        )}

        {!loading && !error && data && tab === "deliverables" && (
          <>
            {/* Compact KPI Strip */}
            <div className="grid grid-cols-4 gap-2.5">
              <div className="surface-card p-3">
                <div className="text-[11px] text-ink-3">{tr("Files Touched", "변경·조회 파일")}</div>
                <div className="mt-1 font-mono text-[18px] font-medium tabular-nums text-ink">
                  {formatNumber(data.files.length)}
                </div>
              </div>
              <div className="surface-card p-3">
                <div className="text-[11px] text-ink-3">{tr("Commands", "실행 명령")}</div>
                <div className="mt-1 font-mono text-[18px] font-medium tabular-nums text-ink">
                  {formatNumber(data.commands.length)}
                </div>
              </div>
              <div className="surface-card p-3">
                <div className="text-[11px] text-ink-3">{tr("Turns", "대화 턴")}</div>
                <div className="mt-1 font-mono text-[18px] font-medium tabular-nums text-ink">
                  {formatNumber(data.turns.length)}
                </div>
              </div>
              <div className="surface-card p-3">
                <div className="text-[11px] text-ink-3">{tr("Sub-Sessions", "하위 서브")}</div>
                <div className="mt-1 font-mono text-[18px] font-medium tabular-nums text-ink">
                  {formatNumber(data.subSessions.length)}
                </div>
              </div>
            </div>

            {/* Goal / Original Request */}
            <div className="surface-card p-4 space-y-1.5">
              <div className="text-[12px] font-medium text-ink-3">
                {tr("Goal", "작업 요청 (Goal)")}
              </div>
              <div className="text-[13.5px] leading-relaxed text-ink whitespace-pre-wrap">
                {data.goal.slice(0, 1200)}
              </div>
            </div>

            {/* Final Deliverable Output */}
            <div className="surface-card overflow-hidden">
              <div className="flex items-center justify-between border-b border-line bg-canvas px-4 py-2.5">
                <span className="text-[12.5px] font-medium text-ink">
                  {tr("Final Output", "최종 결과물 (Final Output)")}
                </span>
                <button
                  onClick={copyFinalOutput}
                  className="inline-flex items-center gap-1 text-[11.5px] text-ink-2 hover:text-ink"
                >
                  {copiedFinal ? (
                    <Check className="h-3.5 w-3.5 text-accent" strokeWidth={1.5} />
                  ) : (
                    <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
                  )}
                  {copiedFinal ? tr("Copied", "복사됨") : tr("Copy", "복사")}
                </button>
              </div>
              <div className="max-h-96 overflow-y-auto p-4">
                <MarkdownView content={data.finalOutput} />
              </div>
            </div>

            {/* Artifacts (e.g. AGY markdown reports / plans) */}
            {data.artifacts.length > 0 && (
              <div className="surface-card p-4 space-y-2.5">
                <div className="text-[12.5px] font-medium text-ink">
                  {tr(
                    `Artifacts (${formatNumber(data.artifacts.length)})`,
                    `생성 아티팩트 (${formatNumber(data.artifacts.length)})`
                  )}
                </div>
                <div className="space-y-2">
                  {data.artifacts.map((art) => {
                    const isOpen = openArtifact === art.path;
                    return (
                      <div key={art.path} className="overflow-hidden rounded-lg border border-line bg-canvas">
                        <div className="flex h-9 items-center justify-between gap-2 px-3 text-[12.5px] hover:bg-raised/60">
                          <button
                            type="button"
                            onClick={() => setOpenArtifact(isOpen ? null : art.path)}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left font-mono text-ink"
                          >
                            <FileText className="h-3.5 w-3.5 shrink-0 text-ink-3" strokeWidth={1.5} />
                            <span className="truncate">{art.name}</span>
                          </button>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="font-mono text-[11px] tabular-nums text-ink-3">
                              {formatNumber(art.sizeBytes)}B
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                openFile({ path: art.path, baseDir: data.summary.cwd ?? undefined })
                              }
                              className="rounded border border-line bg-deep px-1.5 py-0.5 font-mono text-[10.5px] text-ink-2 hover:border-accent hover:text-accent"
                              title={tr("Open in full-screen viewer", "전체 화면 뷰어로 열기")}
                            >
                              {tr("Open", "열기")}
                            </button>
                          </div>
                        </div>
                        {isOpen && (
                          <div className="max-h-80 overflow-y-auto border-t border-line p-3.5">
                            <MarkdownView content={art.preview} />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Touched Files */}
            {data.files.length > 0 && (
              <div className="surface-card p-4 space-y-2.5">
                <div className="text-[12.5px] font-medium text-ink">
                  {tr(
                    `Files (${formatNumber(data.files.length)})`,
                    `관련 파일 (${formatNumber(data.files.length)})`
                  )}
                </div>
                <div className="max-h-60 space-y-1 overflow-y-auto">
                  {data.files.map((f) => {
                    const badge = FILE_ACTION_LABEL[f.action] ?? FILE_ACTION_LABEL.read;
                    const Icon = f.action === "created" ? FilePlus2 : FileCode2;
                    return (
                      <button
                        key={f.path}
                        type="button"
                        onClick={() =>
                          openFile({ path: f.path, baseDir: data.summary.cwd ?? undefined })
                        }
                        className="flex w-full items-center justify-between gap-2 rounded-md bg-canvas px-2.5 py-1.5 text-left font-mono text-[11.5px] transition-colors hover:bg-raised"
                        title={tr(`Open ${f.path}`, `${f.path} 열기`)}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <Icon className="h-3.5 w-3.5 shrink-0 text-ink-3" strokeWidth={1.5} />
                          <span className={`${isEn ? "w-16" : "w-10"} shrink-0 ${badge.color}`}>
                            {tr(badge.en, badge.ko)}
                          </span>
                          <span className="truncate text-ink-2 hover:text-accent hover:underline">
                            {f.path}
                          </span>
                        </span>
                        <span className="shrink-0 tabular-nums text-ink-3">
                          ×{formatNumber(f.count)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Tool Breakdown Bar List */}
            {data.toolBreakdown.length > 0 && (
              <div className="surface-card p-4 space-y-2.5">
                <div className="text-[12.5px] font-medium text-ink">
                  {tr("Tool Call Breakdown", "툴 호출 분포")}
                </div>
                <div className="space-y-2">
                  {data.toolBreakdown.map((t) => {
                    const w = Math.max(6, Math.round((t.count / maxToolCount) * 100));
                    return (
                      <div key={t.name} className="space-y-1">
                        <div className="flex justify-between font-mono text-[11.5px] tabular-nums">
                          <span className="text-ink-2">{t.name}</span>
                          <span className="text-ink-3">
                            {tr(
                              `${formatNumber(t.count)} ${t.count === 1 ? "call" : "calls"}`,
                              `${formatNumber(t.count)}회`
                            )}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-raised">
                          <div
                            style={{ width: `${w}%`, backgroundColor: meta?.barColor || "#4cc38a" }}
                            className="h-full"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Commands Executed */}
            {data.commands.length > 0 && (
              <div className="surface-card p-4 space-y-2.5">
                <div className="text-[12.5px] font-medium text-ink">
                  {tr(
                    `Commands Executed (${formatNumber(data.commands.length)})`,
                    `실행 명령 (${formatNumber(data.commands.length)})`
                  )}
                </div>
                <div className="max-h-56 space-y-1.5 overflow-y-auto">
                  {data.commands.map((c, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-[11.5px]"
                    >
                      <div className="flex items-center gap-2 text-ink">
                        <Terminal className="h-3.5 w-3.5 shrink-0 text-ink-3" strokeWidth={1.5} />
                        <span className="truncate">{c.command}</span>
                      </div>
                      {c.outputPreview && (
                        <pre
                          className={`mt-1.5 max-h-20 overflow-hidden whitespace-pre-wrap text-[10.5px] ${
                            c.isError ? "text-negative" : "text-ink-3"
                          }`}
                        >
                          {c.outputPreview}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {/* Full Transcript Timeline Tab */}
        {!loading && !error && data && tab === "transcript" && (
          <div className="space-y-4">
            {data.turns.length === 0 ? (
              <div className="surface-card p-8 text-center text-[13px] text-ink-3">
                {tr("No conversation turns recorded", "기록된 대화 턴이 없습니다")}
              </div>
            ) : (
              data.turns.map((turn) => {
                if (turn.role === "user") {
                  return (
                    <div key={turn.id} className="flex justify-end">
                      <div className="max-w-[88%] rounded-xl border border-line-strong bg-raised px-3.5 py-2.5 text-[13px] text-ink whitespace-pre-wrap">
                        {turn.content}
                      </div>
                    </div>
                  );
                }

                const thinkOpen = Boolean(openThinking[turn.id]);
                return (
                  <div key={turn.id} className="space-y-2">
                    <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-ink-3">
                      <span>{turn.model || meta?.label || "assistant"}</span>
                      {(turn.inputTokens || turn.outputTokens) && (
                        <span>
                          {formatTokens(turn.inputTokens)} in / {formatTokens(turn.outputTokens)} out
                        </span>
                      )}
                    </div>

                    {turn.thinking && (
                      <div className="overflow-hidden rounded-lg border border-line bg-card">
                        <button
                          onClick={() =>
                            setOpenThinking((p) => ({ ...p, [turn.id]: !p[turn.id] }))
                          }
                          className="flex h-8 w-full items-center gap-2 px-3 text-[12px] text-ink-2 hover:bg-raised/60"
                        >
                          {thinkOpen ? (
                            <ChevronDown className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                          )}
                          <span>
                            {tr(
                              `Reasoning (${formatNumber(turn.thinking.length)} chars)`,
                              `추론 과정 (${formatNumber(turn.thinking.length)}자)`
                            )}
                          </span>
                        </button>
                        {thinkOpen && (
                          <pre className="max-h-52 overflow-auto border-t border-line bg-canvas p-3 font-mono text-[11px] text-ink-2 whitespace-pre-wrap">
                            {turn.thinking}
                          </pre>
                        )}
                      </div>
                    )}

                    {turn.toolCalls.length > 0 && (
                      <div className="space-y-1.5">
                        {turn.toolCalls.map((tc) => (
                          <ToolCallCard key={tc.id} tool={tc} />
                        ))}
                      </div>
                    )}

                    {turn.content && (
                      <div className="surface-card p-3.5">
                        <MarkdownView content={turn.content} />
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Linked Sub-Sessions Output Tab */}
        {!loading && !error && data && tab === "subsessions" && (
          <div className="space-y-2.5">
            {data.subSessions.length === 0 ? (
              <div className="surface-card p-8 text-center text-[13px] text-ink-3">
                {tr("No sub-sessions linked under this session", "이 세션 아래에 연결된 서브 세션이 없습니다")}
              </div>
            ) : (
              data.subSessions.map((sub) => {
                const sm = HARNESS_META[sub.harness];
                return (
                  <div
                    key={`${sub.source}:${sub.id}`}
                    className="surface-card p-4 space-y-2 transition-colors duration-150 hover:border-line-strong"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: sm.dotColor }}
                          />
                          <span className="truncate text-[13px] font-medium text-ink">
                            {sub.title}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-2.5 font-mono text-[11px] tabular-nums text-ink-3">
                          <span>{sm.label}</span>
                          {sub.agentRole && <span>{sub.agentRole}</span>}
                          <span>{formatTokens(sub.inputTokens + sub.outputTokens)} tok</span>
                          <span>{formatUsdFixed(sub.estimatedCostUsd)}</span>
                          <span>{formatNumber(sub.messageCount)} msgs</span>
                        </div>
                      </div>

                      <button
                        onClick={() => onSelectTarget(sub.source, sub.id)}
                        className="btn-primary h-7 shrink-0 px-2.5 text-[11.5px]"
                      >
                        {tr("View Output", "결과 보기")}
                      </button>
                    </div>
                    {sub.preview && (
                      <div className="line-clamp-2 rounded-lg bg-canvas px-3 py-2 text-[12px] text-ink-2">
                        {sub.preview}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}
