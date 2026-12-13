import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Eye,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Trash2,
} from "lucide-react";
import type { HarnessId, NativeSessionSummary, UnifiedThread } from "../types";
import { api } from "../lib/api";
import { useI18n } from "../lib/i18n";
import {
  ALL_HARNESSES,
  formatNumber,
  formatRelativeTime,
  formatTokens,
  formatUsdFixed,
  HARNESS_META,
} from "../lib/format";
import { SessionInspectorDrawer } from "../components/SessionInspectorDrawer";

interface SessionsViewProps {
  onOpenThread: (threadId: string) => void;
}

export function SessionsView({ onOpenThread }: SessionsViewProps) {
  const { tr, isEn } = useI18n();
  const [sessions, setSessions] = useState<NativeSessionSummary[]>([]);
  const [filterHarness, setFilterHarness] = useState<HarnessId | "all">("all");
  const [scope, setScope] = useState<"main" | "all" | "sub">("main");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);

  const [expandedParents, setExpandedParents] = useState<Record<string, boolean>>({});
  const [childrenByParent, setChildrenByParent] = useState<Record<string, NativeSessionSummary[]>>({});
  const [loadingParent, setLoadingParent] = useState<Record<string, boolean>>({});
  const [inspectTarget, setInspectTarget] = useState<{
    source: NativeSessionSummary["source"];
    id: string;
  } | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Record<string, { source: NativeSessionSummary["source"]; id: string }>>({});
  const [dismissedCount, setDismissedCount] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

  const notify = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 2800);
  };

  const load = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (filterHarness !== "all") params.set("harness", filterHarness);
      if (query.trim()) params.set("q", query.trim());
      params.set("scope", scope);
      const [list, dismissed] = await Promise.all([
        api<NativeSessionSummary[]>(`/api/sessions?${params.toString()}`),
        api<{ count: number }>("/api/sessions/dismissed-count").catch(() => ({ count: 0 })),
      ]);
      setSessions(list);
      setDismissedCount(dismissed.count);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 180);
    return () => window.clearTimeout(t);
  }, [filterHarness, scope, query]);

  const toggleExpandChildren = async (parentSession: NativeSessionSummary) => {
    const key = parentSession.id;
    const nextOpen = !expandedParents[key];
    setExpandedParents((prev) => ({ ...prev, [key]: nextOpen }));

    if (nextOpen && !childrenByParent[key]) {
      setLoadingParent((prev) => ({ ...prev, [key]: true }));
      try {
        const list = await api<NativeSessionSummary[]>(
          `/api/sessions?parentId=${encodeURIComponent(parentSession.id)}`
        );
        setChildrenByParent((prev) => ({ ...prev, [key]: list }));
      } finally {
        setLoadingParent((prev) => ({ ...prev, [key]: false }));
      }
    }
  };

  const handleOpenOrImport = async (s: NativeSessionSummary, targetHarness?: HarnessId) => {
    if (s.source === "orchestrator" && !targetHarness) {
      onOpenThread(s.id);
      return;
    }
    const thread = await api<UnifiedThread>("/api/sessions/import", {
      method: "POST",
      body: JSON.stringify({
        nativeId: s.id,
        harness: s.harness,
        title: s.title,
        cwd: s.cwd,
        preview: s.preview,
        targetHarness: targetHarness ?? s.harness,
      }),
    });
    onOpenThread(thread.id);
  };

  const handleDeleteSession = async (
    s: NativeSessionSummary,
    deleteNativeFile: boolean
  ) => {
    const key = `${s.source}:${s.id}`;
    setDeletingKey(key);
    try {
      const res = await api<{
        ok: boolean;
        deletedCount: number;
        results: Array<{ detail: string }>;
      }>("/api/sessions", {
        method: "DELETE",
        body: JSON.stringify({
          source: s.source,
          id: s.id,
          deleteNativeFile,
        }),
      });
      setConfirmDeleteKey(null);
      if (inspectTarget?.source === s.source && inspectTarget?.id === s.id) {
        setInspectTarget(null);
      }
      // Also prune from any expanded parent children cache
      setChildrenByParent((prev) => {
        const next: Record<string, NativeSessionSummary[]> = {};
        for (const [pid, list] of Object.entries(prev)) {
          if (pid !== s.id) {
            next[pid] = list.filter((c) => !(c.source === s.source && c.id === s.id));
          }
        }
        return next;
      });
      await load();
      notify(res.results[0]?.detail || tr("Session deleted", "세션을 삭제했습니다"));
    } finally {
      setDeletingKey(null);
    }
  };

  const handleBatchDelete = async (deleteNativeFile: boolean) => {
    const items = Object.values(selectedKeys);
    if (items.length === 0) return;
    setDeletingKey("__batch__");
    try {
      const res = await api<{ deletedCount: number }>("/api/sessions", {
        method: "DELETE",
        body: JSON.stringify({ items, deleteNativeFile }),
      });
      if (
        inspectTarget &&
        items.some((it) => it.source === inspectTarget.source && it.id === inspectTarget.id)
      ) {
        setInspectTarget(null);
      }
      setSelectedKeys({});
      setSelectMode(false);
      await load();
      notify(
        tr(
          `Deleted ${formatNumber(res.deletedCount)} ${res.deletedCount === 1 ? "session" : "sessions"}`,
          `${formatNumber(res.deletedCount)}개 세션을 삭제했습니다`
        )
      );
    } finally {
      setDeletingKey(null);
    }
  };

  const handleRestoreDismissed = async () => {
    const res = await api<{ restored: number }>("/api/sessions/restore-dismissed", {
      method: "POST",
    });
    await load();
    notify(
      tr(
        `Restored ${formatNumber(res.restored)} hidden ${res.restored === 1 ? "session" : "sessions"}`,
        `목록에서 숨긴 세션 ${formatNumber(res.restored)}개를 복원했습니다`
      )
    );
  };

  const toggleSelectItem = (s: NativeSessionSummary) => {
    const key = `${s.source}:${s.id}`;
    setSelectedKeys((prev) => {
      const next = { ...prev };
      if (next[key]) delete next[key];
      else next[key] = { source: s.source, id: s.id };
      return next;
    });
  };

  const renderSessionRow = (s: NativeSessionSummary, nested = false) => {
    const meta = HARNESS_META[s.harness];
    const rowKey = `${s.source}:${s.id}`;
    const hasChildren = !nested && s.subSessionCount > 0;
    const isExpanded = Boolean(expandedParents[s.id]);
    const children = childrenByParent[s.id] ?? [];
    const isSelected = inspectTarget?.id === s.id && inspectTarget?.source === s.source;
    const isChecked = Boolean(selectedKeys[rowKey]);
    const isConfirming = confirmDeleteKey === rowKey;
    const isDeleting = deletingKey === rowKey;

    const compact = Boolean(inspectTarget);

    return (
      <div key={rowKey} className={nested ? "" : "space-y-1.5"}>
        <div
          onClick={() => {
            if (selectMode) toggleSelectItem(s);
            else setInspectTarget({ source: s.source, id: s.id });
          }}
          className={`flex cursor-pointer ${
            compact ? "flex-col gap-2" : "flex-wrap items-center justify-between gap-3"
          } px-4 py-3 transition-colors duration-150 ${
            nested
              ? `rounded-lg border ${isSelected || isChecked ? "border-line-strong bg-raised" : "border-line bg-canvas hover:border-line-strong"}`
              : `surface-card ${isSelected || isChecked ? "border-line-strong bg-raised" : "hover:border-line-strong"}`
          }`}
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {selectMode && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleSelectItem(s);
                  }}
                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center text-ink-2"
                  title={tr("Select", "선택")}
                >
                  {isChecked ? (
                    <CheckSquare className="h-4 w-4 text-accent" strokeWidth={1.6} />
                  ) : (
                    <Square className="h-4 w-4 text-ink-3" strokeWidth={1.5} />
                  )}
                </button>
              )}
              {hasChildren && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    void toggleExpandChildren(s);
                  }}
                  className="inline-flex h-6 shrink-0 whitespace-nowrap items-center gap-1 rounded border border-line-strong bg-raised px-1.5 font-mono text-[11px] tabular-nums text-ink hover:border-ink/40"
                  title={tr("Expand sub-sessions", "하위 서브 세션 펼치기")}
                >
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-3" strokeWidth={1.5} />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-3" strokeWidth={1.5} />
                  )}
                  {tr(`Sub ${formatNumber(s.subSessionCount)}`, `서브 ${formatNumber(s.subSessionCount)}`)}
                </button>
              )}
              <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 text-[12px] font-medium text-ink-2">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: meta.dotColor }}
                />
                {meta.label}
              </span>
              {s.isSubSession && (
                <span className="shrink-0 whitespace-nowrap rounded bg-raised px-1.5 py-0.5 font-mono text-[10.5px] text-ink-2">
                  {tr("Sub", "서브")}
                  {s.agentRole ? ` · ${s.agentRole}` : ""}
                </span>
              )}
              <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-ink-3">
                {s.source}
              </span>
              {!compact && (
                <h3 className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-ink">
                  {s.title}
                </h3>
              )}
            </div>

            {compact && (
              <h3 className="line-clamp-1 text-[13.5px] font-medium text-ink">{s.title}</h3>
            )}

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11.5px] tabular-nums text-ink-3">
              {s.model && <span className="truncate max-w-[180px]">{s.model}</span>}
              <span>{formatTokens(s.inputTokens + s.outputTokens)} tok</span>
              <span>{formatUsdFixed(s.estimatedCostUsd)}</span>
              <span>{formatNumber(s.messageCount)} msgs</span>
              <span>{formatRelativeTime(s.updatedAt)}</span>
              {s.parentId && !nested && (
                <span className="max-w-[150px] truncate">
                  {tr("Parent", "상위")} {s.parentId.slice(0, 12)}
                </span>
              )}
            </div>

            {s.cwd && <div className="truncate font-mono text-[11px] text-ink-3">{s.cwd}</div>}
          </div>

          <div
            className={`flex shrink-0 items-center gap-1.5 ${compact ? "justify-end border-t border-line pt-2" : ""}`}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setInspectTarget({ source: s.source, id: s.id })}
              className="btn-secondary inline-flex h-7.5 whitespace-nowrap items-center gap-1 px-2.5 text-[11.5px]"
              title={tr("Inspect session content and deliverables", "세션 내용 및 결과물 시각적으로 보기")}
            >
              <Eye className="h-3.5 w-3.5 shrink-0 text-ink-3" strokeWidth={1.5} />
              {tr("Inspect", "내용 · 결과")}
            </button>
            <button
              onClick={() => handleOpenOrImport(s)}
              className="btn-primary inline-flex h-7.5 whitespace-nowrap items-center gap-1 px-2.5 text-[11.5px]"
            >
              <ArrowUpRight className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
              {s.source === "orchestrator" ? tr("Open", "열기") : tr("Resume", "이어받기")}
            </button>
            {!compact && s.harness !== "hermes" && (
              <button
                onClick={() => handleOpenOrImport(s, "hermes")}
                className="btn-secondary h-7.5 whitespace-nowrap px-2.5 text-[11.5px]"
              >
                → Hermes
              </button>
            )}
            {!compact && s.harness !== "claude" && (
              <button
                onClick={() => handleOpenOrImport(s, "claude")}
                className="btn-secondary h-7.5 whitespace-nowrap px-2.5 text-[11.5px]"
              >
                → Claude
              </button>
            )}
            <button
              type="button"
              onClick={() => setConfirmDeleteKey(isConfirming ? null : rowKey)}
              className="btn-secondary inline-flex h-7.5 w-7.5 shrink-0 items-center justify-center p-0 hover:border-negative/40 hover:text-negative"
              title={tr("Delete session", "세션 삭제")}
            >
              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        {isConfirming && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-negative/35 bg-deep px-3.5 py-2 text-[12px]"
          >
            <span className="text-ink-2">
              {s.source === "orchestrator"
                ? tr(
                    `Permanently delete unified thread "${s.title}" (including sub-sessions)?`,
                    `"${s.title}" 통합 스레드(하위 서브 세션 포함)를 영구 삭제할까요?`
                  )
                : s.source === "agy-db"
                  ? tr(
                      "Remove this AGY session from the Braid list? (Original AGY DB is preserved)",
                      "Braid 목록에서 이 AGY 세션을 제거할까요? (AGY 원본 DB는 보존)"
                    )
                  : tr(
                      "Remove from Braid list only, or also delete the original local CLI session file.",
                      "Braid 목록에서만 제거하거나 원본 로컬 CLI 세션 파일까지 삭제할 수 있습니다."
                    )}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {s.source === "orchestrator" ? (
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={() => void handleDeleteSession(s, false)}
                  className="rounded-md border border-negative/45 bg-card px-2.5 py-1 font-medium text-negative hover:bg-raised"
                >
                  {isDeleting ? tr("Deleting", "삭제 중") : tr("Delete Permanently", "영구 삭제")}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={isDeleting}
                    onClick={() => void handleDeleteSession(s, false)}
                    className="rounded-md border border-line-strong bg-card px-2.5 py-1 font-medium text-ink hover:bg-raised"
                  >
                    {isDeleting ? tr("Removing", "처리 중") : tr("Remove from List", "목록에서 제거")}
                  </button>
                  {s.source !== "agy-db" && (
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => void handleDeleteSession(s, true)}
                      className="rounded-md border border-negative/45 bg-card px-2.5 py-1 font-medium text-negative hover:bg-raised"
                    >
                      {tr("Delete Original File", "원본 파일까지 삭제")}
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={() => setConfirmDeleteKey(null)}
                className="px-2 py-1 text-ink-3 hover:text-ink"
              >
                {tr("Cancel", "취소")}
              </button>
            </div>
          </div>
        )}

        {hasChildren && isExpanded && (
          <div className="ml-5 border-l border-line-strong pl-3.5 space-y-1.5">
            {loadingParent[s.id] ? (
              <div className="py-2 text-[12px] text-ink-3">
                {tr("Loading sub-sessions...", "서브 세션 불러오는 중")}
              </div>
            ) : children.length === 0 ? (
              <div className="py-2 text-[12px] text-ink-3">
                {tr("No sub-sessions to show", "표시할 서브 세션이 없습니다")}
              </div>
            ) : (
              children.map((child) => renderSessionRow(child, true))
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-[20px] font-semibold text-ink">
              {tr("Sessions & Sub-Sessions", "통합 세션 · 서브 세션 탐색")}
            </h1>
            <p className="mt-1 text-[13px] text-ink-2">
              {tr(
                "Click any item to inspect its conversation, changed files, executed commands, and final deliverables in the right drawer.",
                "항목을 클릭하면 우측 인스펙터에서 대화 내용, 변경 파일, 실행 명령, 최종 결과물을 바로 확인할 수 있습니다."
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {notice && (
              <span className="rounded-lg border border-accent/35 bg-card px-3 py-1.5 text-[12px] text-accent">
                {notice}
              </span>
            )}
            {dismissedCount > 0 && (
              <button
                type="button"
                onClick={() => void handleRestoreDismissed()}
                className="btn-secondary inline-flex h-9 shrink-0 whitespace-nowrap items-center gap-1.5 px-3 text-[12.5px]"
                title={tr("Show hidden native sessions again", "목록에서 숨긴 네이티브 세션을 다시 표시")}
              >
                <RotateCcw className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                {tr(
                  `Restore ${formatNumber(dismissedCount)} hidden`,
                  `숨긴 세션 ${formatNumber(dismissedCount)}개 복원`
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSelectMode((v) => !v);
                setSelectedKeys({});
              }}
              className={`btn-secondary inline-flex h-9 shrink-0 whitespace-nowrap items-center gap-1.5 px-3 text-[12.5px] ${
                selectMode ? "border-accent text-accent" : ""
              }`}
            >
              <CheckSquare className="h-3.5 w-3.5" strokeWidth={1.5} />
              {selectMode ? tr("Done", "선택 완료") : tr("Batch Delete", "일괄 삭제")}
            </button>
            <button
              onClick={() => void load()}
              className="btn-secondary inline-flex h-9 shrink-0 whitespace-nowrap items-center gap-1.5 px-3 text-[13px]"
            >
              <RefreshCw
                className={`h-4 w-4 text-ink-3 ${loading ? "animate-spin" : ""}`}
                strokeWidth={1.5}
              />
              {tr("Refresh", "새로고침")}
            </button>
          </div>
        </div>

        {selectMode && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line-strong bg-deep px-3.5 py-2 text-[12px]">
            <span className="text-ink-2">
              {isEn ? (
                <>
                  Selected:{" "}
                  <strong className="font-mono text-ink">
                    {formatNumber(Object.keys(selectedKeys).length)}
                  </strong>
                </>
              ) : (
                <>
                  선택된 세션:{" "}
                  <strong className="font-mono text-ink">
                    {formatNumber(Object.keys(selectedKeys).length)}
                  </strong>
                  개
                </>
              )}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={Object.keys(selectedKeys).length === 0 || deletingKey === "__batch__"}
                onClick={() => void handleBatchDelete(false)}
                className="btn-secondary h-7.5 px-2.5 text-[11.5px]"
              >
                {tr("Delete / Remove Selected", "선택 항목 삭제 / 목록 제거")}
              </button>
              <button
                type="button"
                disabled={Object.keys(selectedKeys).length === 0 || deletingKey === "__batch__"}
                onClick={() => void handleBatchDelete(true)}
                className="rounded-md border border-negative/45 bg-card px-2.5 py-1 text-[11.5px] font-medium text-negative hover:bg-raised disabled:opacity-40"
              >
                {tr("Delete Including Original Files", "원본 파일까지 일괄 삭제")}
              </button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[200px] flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-ink-3"
              strokeWidth={1.5}
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tr("Search", "검색")}
              className="surface-input h-9 w-full pl-9 pr-3 text-[13px] placeholder:text-ink-3"
            />
          </div>

          <div className="inline-flex rounded-lg border border-line bg-deep p-0.5 text-[12px]">
            {(
              [
                { id: "main", en: "Tree (Main)", ko: "트리 (메인)" },
                { id: "sub", en: "Sub-Sessions Only", ko: "서브 세션만" },
                { id: "all", en: "All Flat", ko: "전체 평면" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                onClick={() => setScope(item.id)}
                className={`h-8 rounded-md px-3 font-medium transition-colors duration-150 ${
                  scope === item.id ? "bg-raised text-ink" : "text-ink-3 hover:text-ink"
                }`}
              >
                {tr(item.en, item.ko)}
              </button>
            ))}
          </div>

          <div className="inline-flex rounded-lg border border-line bg-deep p-0.5 text-[12px]">
            {(["all", ...ALL_HARNESSES] as const).map((h) => (
              <button
                key={h}
                onClick={() => setFilterHarness(h)}
                className={`h-8 rounded-md px-3 font-medium transition-colors duration-150 ${
                  filterHarness === h ? "bg-raised text-ink" : "text-ink-3 hover:text-ink"
                }`}
              >
                {h === "all" ? tr("All", "전체") : HARNESS_META[h].label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto space-y-2 pr-1">
          {loading && sessions.length === 0 ? (
            <div className="surface-card p-10 text-center text-[13px] text-ink-3">
              {tr("Loading local sessions...", "로컬 세션을 불러오는 중")}
            </div>
          ) : sessions.length === 0 ? (
            <div className="surface-card p-10 text-center text-[13px] text-ink-3">
              {tr("No matching sessions", "일치하는 세션이 없습니다")}
            </div>
          ) : (
            sessions.map((s) => renderSessionRow(s, false))
          )}
        </div>
      </div>

      {/* Visual Session & Deliverable Inspector Drawer */}
      <SessionInspectorDrawer
        target={inspectTarget}
        onClose={() => setInspectTarget(null)}
        onSelectTarget={(source, id) => setInspectTarget({ source, id })}
        onResumeOrImport={(summary, targetHarness) => void handleOpenOrImport(summary, targetHarness)}
        onDeleteSession={handleDeleteSession}
      />
    </div>
  );
}
