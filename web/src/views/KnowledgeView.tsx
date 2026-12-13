import { useCallback, useEffect, useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Clock,
  Cpu,
  Edit3,
  Eye,
  FileCode2,
  FolderGit2,
  Globe,
  History,
  Pin,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  HarnessId,
  HarnessStatus,
  KnowledgeEntry,
  KnowledgeExtractionMode,
  KnowledgeListResponse,
  KnowledgeOutcome,
  Project,
  StreamEvent,
} from "../types";
import { api } from "../lib/api";
import {
  ALL_HARNESSES,
  formatDuration,
  formatNumber,
  formatRelativeTime,
  formatTokens,
  formatUsdFixed,
  HARNESS_META,
} from "../lib/format";
import { ModelSelect } from "../components/ModelSelect";
import { useFileViewer } from "../components/FileViewerModal";
import { useI18n } from "../lib/i18n";

interface KnowledgeViewProps {
  project: Project | undefined;
  harnesses: HarnessStatus[];
  lastEvent: StreamEvent | null;
  onOpenThread: (threadId: string) => void;
}

const OUTCOME_META: Record<
  KnowledgeOutcome,
  { label: { en: string; ko: string }; borderClass: string; textClass: string }
> = {
  resolved: {
    label: { en: "Resolved", ko: "해결됨" },
    borderClass: "border-accent/35",
    textClass: "text-accent",
  },
  failed: {
    label: { en: "Failed · Lesson", ko: "실패 · 교훈" },
    borderClass: "border-negative/40",
    textClass: "text-negative",
  },
  partial: {
    label: { en: "Partial", ko: "부분 해결" },
    borderClass: "border-line-strong",
    textClass: "text-ink",
  },
  insight: {
    label: { en: "Insight", ko: "인사이트" },
    borderClass: "border-line-strong",
    textClass: "text-ink-2",
  },
};

const EXTRACTION_LABEL: Record<KnowledgeExtractionMode, { en: string; ko: string }> = {
  "agent-structured": { en: "Agent self-logged", ko: "에이전트 자가 기록" },
  "hermes-distilled": { en: "Hermes $0 distilled", ko: "Hermes $0 심층정리" },
  deterministic: { en: "Auto-extracted", ko: "실행 자동 추출" },
  manual: { en: "Manual", ko: "직접 기록" },
};

function formatExactDateTime(tsMs: number): string {
  const d = new Date(tsMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function KnowledgeView({
  project,
  harnesses,
  lastEvent,
  onOpenThread,
}: KnowledgeViewProps) {
  const { tr } = useI18n();
  const [data, setData] = useState<KnowledgeListResponse | null>(null);
  const { openFile } = useFileViewer();
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [scope, setScope] = useState<"project_plus_global" | "project" | "all">(
    "project_plus_global"
  );
  const [query, setQuery] = useState("");
  const [filterHarness, setFilterHarness] = useState<HarnessId | "all">("all");
  const [filterModel, setFilterModel] = useState<string>("all");
  const [filterOutcome, setFilterOutcome] = useState<KnowledgeOutcome | "all">("all");
  const [filterDays, setFilterDays] = useState<number>(0);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [sort, setSort] = useState<"newest" | "pinned" | "oldest">("newest");

  // Actions
  const [backfilling, setBackfilling] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [distillingId, setDistillingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Prompt Injection Preview
  const [showPreview, setShowPreview] = useState(false);
  const [previewPrompt, setPreviewPrompt] = useState<string>("");
  const [previewCount, setPreviewCount] = useState<number>(0);

  // Create Manual Entry Modal
  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newHarness, setNewHarness] = useState<HarnessId>("claude");
  const [newModel, setNewModel] = useState("claude-sonnet-4-6");
  const [newRole, setNewRole] = useState("");
  const [newOutcome, setNewOutcome] = useState<KnowledgeOutcome>("resolved");
  const [newAttempted, setNewAttempted] = useState("");
  const [newProblem, setNewProblem] = useState("");
  const [newResolution, setNewResolution] = useState("");
  const [newWhy, setNewWhy] = useState("");
  const [newTags, setNewTags] = useState("");
  const [newFiles, setNewFiles] = useState("");
  const [newPinned, setNewPinned] = useState(false);
  const [newSharedGlobal, setNewSharedGlobal] = useState(false);

  // Inline Edit State
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{
    title: string;
    outcome: KnowledgeOutcome;
    attempted: string;
    problem: string;
    resolution: string;
    whyAndTransfer: string;
    tagsText: string;
  } | null>(null);

  const openCreateModal = () => {
    setNewRole(tr("Manual", "직접 기록"));
    setShowCreate(true);
  };

  const notify = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 3000);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (project?.id && scope !== "all") params.set("projectId", project.id);
      params.set("scope", scope);
      if (filterHarness !== "all") params.set("harness", filterHarness);
      if (filterModel !== "all") params.set("model", filterModel);
      if (filterOutcome !== "all") params.set("outcome", filterOutcome);
      if (query.trim()) params.set("q", query.trim());
      if (filterDays > 0) params.set("days", String(filterDays));
      if (pinnedOnly) params.set("pinnedOnly", "1");
      params.set("sort", sort);
      const res = await api<KnowledgeListResponse>(`/api/knowledge?${params.toString()}`);
      setData(res);
    } finally {
      setLoading(false);
    }
  }, [
    project?.id,
    scope,
    filterHarness,
    filterModel,
    filterOutcome,
    query,
    filterDays,
    pinnedOnly,
    sort,
  ]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 160);
    return () => window.clearTimeout(t);
  }, [load]);

  // Live refresh whenever any agent turn finishes and auto-records knowledge
  useEffect(() => {
    if (lastEvent?.type === "knowledge_recorded") {
      void load();
    }
  }, [lastEvent, load]);

  const handleLoadPreview = async () => {
    if (!project) return;
    if (showPreview) {
      setShowPreview(false);
      return;
    }
    const res = await api<{ prompt: string; entryCount: number }>(
      `/api/projects/${encodeURIComponent(project.id)}/knowledge/preview-prompt?q=${encodeURIComponent(query)}`
    );
    setPreviewPrompt(res.prompt);
    setPreviewCount(res.entryCount);
    setShowPreview(true);
  };

  const handleBackfill = async () => {
    if (!project) return;
    setBackfilling(true);
    try {
      const res = await api<{ createdCount: number }>(
        `/api/projects/${encodeURIComponent(project.id)}/knowledge/backfill`,
        { method: "POST" }
      );
      await load();
      notify(
        res.createdCount > 0
          ? tr(
              `Extracted ${formatNumber(res.createdCount)} 4-step knowledge entries from past runs`,
              `과거 실행 기록에서 ${formatNumber(res.createdCount)}건의 4단계 지식을 추출했습니다`
            )
          : tr("No new past runs to extract", "새로 추출할 과거 실행 기록이 없습니다")
      );
    } finally {
      setBackfilling(false);
    }
  };

  const handleSyncLedger = async () => {
    if (!project) return;
    setSyncing(true);
    try {
      const res = await api<{ markdownPath: string; entryCount: number }>(
        `/api/projects/${encodeURIComponent(project.id)}/knowledge/sync`,
        { method: "POST" }
      );
      notify(
        tr(
          `Synced ${formatNumber(res.entryCount)} entries to .braid/KNOWLEDGE_BASE.md`,
          `${formatNumber(res.entryCount)}건의 지식을 .braid/KNOWLEDGE_BASE.md로 동기화했습니다`
        )
      );
    } finally {
      setSyncing(false);
    }
  };

  const handleTogglePin = async (entry: KnowledgeEntry) => {
    await api(`/api/knowledge/${entry.id}`, {
      method: "PUT",
      body: JSON.stringify({ pinned: !entry.pinned }),
    });
    await load();
    notify(
      entry.pinned
        ? tr("Unpinned", "고정 해제됨")
        : tr(
            "Pinned as key knowledge (prioritized in future agent prompts)",
            "핵심 지식으로 고정됨 (향후 에이전트 우선 주입)"
          )
    );
  };

  const handleToggleGlobal = async (entry: KnowledgeEntry) => {
    await api(`/api/knowledge/${entry.id}`, {
      method: "PUT",
      body: JSON.stringify({ sharedGlobal: !entry.sharedGlobal }),
    });
    await load();
    notify(
      entry.sharedGlobal
        ? tr("Scoped to current project only", "현재 프로젝트 전용으로 변경됨")
        : tr("Shared globally across all projects", "모든 프로젝트와 전역 공유 활성화됨")
    );
  };

  const handleDistill = async (entry: KnowledgeEntry) => {
    setDistillingId(entry.id);
    try {
      const res = await api<{ usedHermes: boolean }>(`/api/knowledge/${entry.id}/distill`, {
        method: "POST",
      });
      await load();
      notify(
        res.usedHermes
          ? tr(
              "Distilled principles & transferability with local Hermes ($0)",
              "Hermes 로컬($0) 모델로 4단계 원리·일반화 항목을 심층 정리했습니다"
            )
          : tr(
              "Local Hermes did not respond; kept existing entry",
              "Hermes 로컬 모델이 응답하지 않아 기존 기록을 유지했습니다"
            )
      );
    } finally {
      setDistillingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    await api(`/api/knowledge/${id}`, { method: "DELETE" });
    setConfirmDeleteId(null);
    await load();
    notify(tr("Knowledge entry deleted", "지식 기록이 삭제되었습니다"));
  };

  const handleCreateManual = async () => {
    if (!project || !newTitle.trim() || !newAttempted.trim()) return;
    await api("/api/knowledge", {
      method: "POST",
      body: JSON.stringify({
        projectId: project.id,
        title: newTitle,
        harness: newHarness,
        model: newModel || "default",
        agentRole: newRole || tr("Manual", "수동 기록"),
        outcome: newOutcome,
        attempted: newAttempted,
        problem: newProblem,
        resolution: newResolution,
        whyAndTransfer: newWhy,
        tags: newTags,
        filesTouched: newFiles,
        pinned: newPinned,
        sharedGlobal: newSharedGlobal,
      }),
    });
    setNewTitle("");
    setNewAttempted("");
    setNewProblem("");
    setNewResolution("");
    setNewWhy("");
    setNewTags("");
    setNewFiles("");
    setNewPinned(false);
    setNewSharedGlobal(false);
    setShowCreate(false);
    await load();
    notify(
      tr(
        "4-step knowledge saved and shared across all harnesses",
        "4단계 지식 기록이 저장되고 모든 하네스에 공유되었습니다"
      )
    );
  };

  const startEdit = (entry: KnowledgeEntry) => {
    setEditingId(entry.id);
    setEditDraft({
      title: entry.title,
      outcome: entry.outcome,
      attempted: entry.attempted,
      problem: entry.problem,
      resolution: entry.resolution,
      whyAndTransfer: entry.whyAndTransfer,
      tagsText: entry.tags.join(", "),
    });
  };

  const saveEdit = async () => {
    if (!editingId || !editDraft) return;
    await api(`/api/knowledge/${editingId}`, {
      method: "PUT",
      body: JSON.stringify({
        title: editDraft.title,
        outcome: editDraft.outcome,
        attempted: editDraft.attempted,
        problem: editDraft.problem,
        resolution: editDraft.resolution,
        whyAndTransfer: editDraft.whyAndTransfer,
        tags: editDraft.tagsText
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean),
      }),
    });
    setEditingId(null);
    setEditDraft(null);
    await load();
    notify(tr("Knowledge entry updated", "지식 기록이 수정되었습니다"));
  };

  const stats = data?.stats;
  const entries = data?.entries ?? [];
  const allModels = stats?.byModel ?? [];

  return (
    <div className="h-full overflow-y-auto p-6 space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-[20px] font-semibold text-ink">
              {tr("Project Knowledge Journal", "프로젝트 지식 저널")}
            </h1>
            {project && (
              <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg border border-line bg-card px-2.5 py-1 font-mono text-[11.5px] text-ink-2">
                <FolderGit2 className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                {project.name}
              </span>
            )}
          </div>
          <p className="text-[13px] text-ink-2">
            {tr(
              "Auto-captures ① Attempted ② Problem ③ Resolution ④ Why & Transferability with agent, model, and timestamp metadata on every turn, shared across all 4 harnesses.",
              "에이전트가 결과를 낼 때마다 ① 시도 ② 문제 ③ 해결 ④ 원리·다른 경우를 에이전트·모델·시점 메타데이터와 함께 자동 축적하고 4개 하네스가 공유합니다."
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {notice && (
            <span className="rounded-lg border border-accent/35 bg-card px-3 py-1.5 text-[12px] text-accent">
              {notice}
            </span>
          )}
          <button
            type="button"
            disabled={!project || backfilling}
            onClick={() => void handleBackfill()}
            className="btn-secondary inline-flex h-8.5 shrink-0 whitespace-nowrap items-center gap-1.5 px-3 text-[12px]"
            title={tr(
              "Auto-extract unrecorded knowledge from past runs",
              "기존 실행 기록에서 아직 정리되지 않은 지식을 자동 추출"
            )}
          >
            <History className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
            {backfilling ? tr("Extracting…", "추출 중") : tr("Extract from Runs", "실행 기록에서 추출")}
          </button>
          <button
            type="button"
            disabled={!project || syncing}
            onClick={() => void handleSyncLedger()}
            className="btn-secondary inline-flex h-8.5 shrink-0 whitespace-nowrap items-center gap-1.5 px-3 text-[12px]"
            title={tr(
              "Sync knowledge to .braid/KNOWLEDGE_BASE.md and knowledge.jsonl",
              "누적 지식을 .braid/KNOWLEDGE_BASE.md 및 knowledge.jsonl로 동기화"
            )}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 text-ink-3 ${syncing ? "animate-spin" : ""}`}
              strokeWidth={1.5}
            />
            {tr("Sync KNOWLEDGE_BASE.md", "KNOWLEDGE_BASE.md 동기화")}
          </button>
          <button
            type="button"
            disabled={!project}
            onClick={() => void handleLoadPreview()}
            className="btn-secondary inline-flex h-8.5 shrink-0 whitespace-nowrap items-center gap-1.5 px-3 text-[12px]"
          >
            <Eye className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
            {showPreview
              ? tr("Close Preview", "주입 미리보기 닫기")
              : tr("Preview Prompt Injection", "프롬프트 주입 보기")}
          </button>
          <button
            type="button"
            disabled={!project}
            onClick={openCreateModal}
            className="btn-primary inline-flex h-8.5 shrink-0 whitespace-nowrap items-center gap-1.5 px-3.5 text-[12px]"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.6} />
            {tr("Add Entry", "직접 지식 기록")}
          </button>
        </div>
      </div>

      {/* Prompt Injection Preview */}
      {showPreview && (
        <div className="surface-card p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span className="font-medium text-ink">
              {tr(
                `Knowledge context auto-injected into the next agent turn (${formatNumber(previewCount)} selected)`,
                `다음 에이전트 턴에 자동 주입되는 지식 컨텍스트 (${formatNumber(previewCount)}건 선별)`
              )}
            </span>
            {data?.ledgerPath && (
              <button
                type="button"
                onClick={() => openFile({ path: data.ledgerPath!, projectId: project?.id })}
                className="font-mono text-[11px] text-accent hover:underline"
                title={tr("Open KNOWLEDGE_BASE.md", "KNOWLEDGE_BASE.md 파일 열기")}
              >
                {data.ledgerPath}
              </button>
            )}
          </div>
          <pre className="max-h-[240px] overflow-auto rounded-lg border border-line bg-deep p-3 font-mono text-[11px] leading-relaxed text-ink-2 whitespace-pre-wrap">
            {previewPrompt}
          </pre>
        </div>
      )}

      {/* Provenance & Contribution KPI Strip */}
      {stats && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          <div className="surface-card p-4 space-y-1.5">
            <div className="text-[11.5px] text-ink-3">
              {tr("Total Entries", "누적 지식 기록")}
            </div>
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[22px] font-semibold tabular-nums text-ink">
                {formatNumber(stats.total)}
              </span>
              <span className="text-[12px] text-ink-3">{tr("entries", "건")}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-ink-3">
              <span>
                {tr(
                  `Pinned ${formatNumber(stats.pinnedCount)}`,
                  `고정 ${formatNumber(stats.pinnedCount)}`
                )}
              </span>
              <span>·</span>
              <span>
                {tr(
                  `Global ${formatNumber(stats.globalSharedCount)}`,
                  `전역 공유 ${formatNumber(stats.globalSharedCount)}`
                )}
              </span>
            </div>
          </div>

          <div className="surface-card p-4 space-y-2">
            <div className="text-[11.5px] text-ink-3">
              {tr("Outcome Breakdown", "결과 유형 분포")}
            </div>
            <div className="flex flex-wrap gap-1.5 font-mono text-[11px] tabular-nums">
              {(["resolved", "failed", "partial", "insight"] as const).map((o) => (
                <button
                  key={o}
                  type="button"
                  onClick={() => setFilterOutcome((prev) => (prev === o ? "all" : o))}
                  className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-md border px-2 py-1 transition-colors ${
                    filterOutcome === o
                      ? "border-accent bg-raised"
                      : "border-line bg-deep hover:border-line-strong"
                  }`}
                >
                  <span className={OUTCOME_META[o].textClass}>
                    {tr(OUTCOME_META[o].label.en, OUTCOME_META[o].label.ko)}
                  </span>
                  <span className="font-semibold text-ink">{formatNumber(stats.byOutcome[o])}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="surface-card p-4 space-y-2">
            <div className="text-[11.5px] text-ink-3">
              {tr("Contributions by Harness", "에이전트(하네스)별 기여")}
            </div>
            <div className="flex flex-wrap gap-1.5 font-mono text-[11px] tabular-nums">
              {ALL_HARNESSES.map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => setFilterHarness((prev) => (prev === h ? "all" : h))}
                  className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-md border px-2 py-1 transition-colors ${
                    filterHarness === h
                      ? "border-accent bg-raised"
                      : "border-line bg-deep hover:border-line-strong"
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 text-ink-2">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: HARNESS_META[h].dotColor }}
                    />
                    {HARNESS_META[h].label}
                  </span>
                  <span className="font-semibold text-ink">{formatNumber(stats.byHarness[h])}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="surface-card p-4 space-y-2">
            <div className="flex items-center justify-between text-[11.5px] text-ink-3">
              <span>{tr("Top Models", "참여 모델 TOP")}</span>
              {stats.latestRecordedAt && (
                <span className="font-mono text-[10.5px]">
                  {tr(
                    `Latest ${formatRelativeTime(stats.latestRecordedAt)}`,
                    `최근 ${formatRelativeTime(stats.latestRecordedAt)}`
                  )}
                </span>
              )}
            </div>
            {allModels.length === 0 ? (
              <div className="text-[12px] text-ink-3">
                {tr("No model records yet", "아직 기록된 모델 데이터가 없습니다")}
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {allModels.slice(0, 5).map((m) => (
                  <button
                    key={`${m.harness}:${m.model}`}
                    type="button"
                    onClick={() =>
                      setFilterModel((prev) => (prev === m.model ? "all" : m.model))
                    }
                    className={`inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                      filterModel === m.model
                        ? "border-accent bg-raised text-ink"
                        : "border-line bg-deep text-ink-2 hover:border-line-strong"
                    }`}
                  >
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: HARNESS_META[m.harness].dotColor }}
                    />
                    <span className="truncate max-w-[130px]">{m.model}</span>
                    <span className="tabular-nums text-ink-3">{formatNumber(m.count)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Multi-Dimensional Filter Bar */}
      <div className="surface-card p-3.5 space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-[220px] flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-ink-3"
              strokeWidth={1.5}
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tr(
                "Search attempts, problems, resolutions, principles, files, tags, models",
                "시도 · 문제 · 해결 · 원리 · 파일 · 태그 · 모델 검색"
              )}
              className="surface-input h-9 w-full pl-9 pr-3 text-[13px] placeholder:text-ink-3"
            />
          </div>

          <div className="inline-flex rounded-lg border border-line bg-deep p-0.5 text-[12px]">
            {(
              [
                {
                  id: "project_plus_global",
                  label: tr("Project + Global", "프로젝트 + 전역"),
                },
                { id: "project", label: tr("Current Project", "현재 프로젝트만") },
                { id: "all", label: tr("All Projects", "전체 프로젝트") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setScope(opt.id)}
                className={`h-8 shrink-0 whitespace-nowrap rounded-md px-2.5 font-medium transition-colors ${
                  scope === opt.id ? "bg-raised text-ink" : "text-ink-3 hover:text-ink"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <select
            value={filterHarness}
            onChange={(e) => setFilterHarness(e.target.value as HarnessId | "all")}
            className="surface-input h-8 px-2.5 text-[12px]"
            aria-label={tr("Filter by harness", "에이전트 필터")}
          >
            <option value="all">{tr("All Harnesses", "모든 에이전트")}</option>
            {ALL_HARNESSES.map((h) => (
              <option key={h} value={h}>
                {HARNESS_META[h].label}
              </option>
            ))}
          </select>

          <select
            value={filterModel}
            onChange={(e) => setFilterModel(e.target.value)}
            className="surface-input h-8 max-w-[220px] px-2.5 font-mono text-[11.5px]"
            aria-label={tr("Filter by model", "모델 필터")}
          >
            <option value="all">{tr("All Models", "모든 모델")}</option>
            {Array.from(new Set(allModels.map((m) => m.model))).map((modelName) => (
              <option key={modelName} value={modelName}>
                {modelName}
              </option>
            ))}
          </select>

          <select
            value={filterOutcome}
            onChange={(e) => setFilterOutcome(e.target.value as KnowledgeOutcome | "all")}
            className="surface-input h-8 px-2.5 text-[12px]"
            aria-label={tr("Filter by outcome", "결과 상태 필터")}
          >
            <option value="all">{tr("All Outcomes", "모든 결과")}</option>
            <option value="resolved">{tr("Resolved", "해결됨")}</option>
            <option value="failed">{tr("Failed · Lesson", "실패 · 교훈")}</option>
            <option value="partial">{tr("Partial", "부분 해결")}</option>
            <option value="insight">{tr("Insight", "인사이트")}</option>
          </select>

          <select
            value={filterDays}
            onChange={(e) => setFilterDays(Number(e.target.value))}
            className="surface-input h-8 px-2.5 text-[12px]"
            aria-label={tr("Filter by timeframe", "기간 필터")}
          >
            <option value={0}>{tr("All Time", "전체 시점")}</option>
            <option value={1}>{tr("Last 24h", "최근 24시간")}</option>
            <option value={7}>{tr("Last 7 days", "최근 7일")}</option>
            <option value={30}>{tr("Last 30 days", "최근 30일")}</option>
          </select>

          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as "newest" | "pinned" | "oldest")}
            className="surface-input h-8 px-2.5 text-[12px]"
            aria-label={tr("Sort order", "정렬")}
          >
            <option value="newest">{tr("Newest", "최신순")}</option>
            <option value="pinned">{tr("Pinned First", "고정 우선")}</option>
            <option value="oldest">{tr("Oldest", "오래된순")}</option>
          </select>

          <button
            type="button"
            onClick={() => setPinnedOnly((v) => !v)}
            className={`inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg border px-2.5 text-[12px] transition-colors ${
              pinnedOnly
                ? "border-accent bg-raised text-accent"
                : "border-line bg-deep text-ink-2 hover:border-line-strong"
            }`}
          >
            <Pin className="h-3.5 w-3.5" strokeWidth={1.5} />
            {tr("Pinned Only", "고정만")}
          </button>

          {(filterHarness !== "all" ||
            filterModel !== "all" ||
            filterOutcome !== "all" ||
            filterDays > 0 ||
            pinnedOnly ||
            query.trim()) && (
            <button
              type="button"
              onClick={() => {
                setFilterHarness("all");
                setFilterModel("all");
                setFilterOutcome("all");
                setFilterDays(0);
                setPinnedOnly(false);
                setQuery("");
              }}
              className="text-[12px] text-accent hover:underline"
            >
              {tr("Reset Filters", "필터 초기화")}
            </button>
          )}
        </div>
      </div>

      {/* Knowledge Cards List */}
      {loading && entries.length === 0 ? (
        <div className="surface-card p-10 text-center text-[13px] text-ink-3">
          {tr("Loading project knowledge…", "누적 프로젝트 지식을 불러오는 중...")}
        </div>
      ) : entries.length === 0 ? (
        <div className="surface-card p-10 text-center space-y-3">
          <BookOpen className="mx-auto h-7 w-7 text-ink-3" strokeWidth={1.4} />
          <div className="text-[14px] font-medium text-ink">
            {tr("No project knowledge entries yet", "표시할 프로젝트 지식 기록이 아직 없습니다")}
          </div>
          <p className="mx-auto max-w-lg text-[12.5px] leading-relaxed text-ink-3">
            {tr(
              "When an agent finishes a turn in Workspace, Tasks, or Pipelines, the 4 questions (Attempted, Problem, Resolution, Why & Transferability) are recorded automatically. Extract from past runs or add your first entry manually.",
              "워크스페이스·테스크·파이프라인에서 에이전트가 실행을 마치면 4가지 질문(시도 · 문제 · 해결 · 원리 및 다른 경우)이 자동으로 쌓입니다. 기존 실행 이력에서 추출하거나 첫 지식을 직접 기록해 보세요."
            )}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <button
              type="button"
              disabled={!project || backfilling}
              onClick={() => void handleBackfill()}
              className="btn-secondary inline-flex h-8.5 items-center gap-1.5 px-3 text-[12px]"
            >
              <History className="h-3.5 w-3.5" strokeWidth={1.5} />
              {tr("Auto-Extract from Past Runs", "기존 실행에서 자동 추출")}
            </button>
            <button
              type="button"
              disabled={!project}
              onClick={openCreateModal}
              className="btn-primary inline-flex h-8.5 items-center gap-1.5 px-3.5 text-[12px]"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.6} />
              {tr("Add Manual Entry", "직접 지식 기록 추가")}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3.5">
          {entries.map((entry) => {
            const hMeta = HARNESS_META[entry.harness];
            const oMeta = OUTCOME_META[entry.outcome];
            const isEditing = editingId === entry.id && editDraft !== null;
            const totalTok = entry.inputTokens + entry.outputTokens;

            return (
              <article
                key={entry.id}
                className={`surface-card p-4 space-y-3.5 ${
                  entry.pinned ? "border-accent/45" : ""
                }`}
              >
                {/* Provenance Metadata Header */}
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-3">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      {entry.pinned && (
                        <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded border border-accent/35 bg-deep px-1.5 py-0.5 font-mono text-[10.5px] text-accent">
                          <Pin className="h-3 w-3" strokeWidth={1.6} />
                          {tr("Pinned", "고정")}
                        </span>
                      )}
                      {entry.sharedGlobal && (
                        <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded border border-line-strong bg-deep px-1.5 py-0.5 font-mono text-[10.5px] text-ink-2">
                          <Globe className="h-3 w-3 text-ink-3" strokeWidth={1.5} />
                          {tr("Global", "전역 공유")}
                        </span>
                      )}
                      <span
                        className={`shrink-0 whitespace-nowrap rounded border bg-deep px-2 py-0.5 font-mono text-[10.5px] ${oMeta.borderClass} ${oMeta.textClass}`}
                      >
                        {tr(oMeta.label.en, oMeta.label.ko)}
                      </span>
                      <h3 className="text-[14.5px] font-semibold text-ink">{entry.title}</h3>
                    </div>

                    {/* Exact Agent / Model / Role / Timestamp / Telemetry strip */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11.5px] text-ink-3 tabular-nums">
                      <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 font-medium text-ink">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: hMeta.dotColor }}
                        />
                        {hMeta.label}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded bg-deep px-1.5 py-0.5 text-ink-2">
                        <Cpu className="h-3 w-3 text-ink-3" strokeWidth={1.5} />
                        {entry.model}
                      </span>
                      <span className="rounded bg-deep px-1.5 py-0.5 text-ink-2">
                        {entry.agentRole}
                      </span>
                      <span
                        className="inline-flex items-center gap-1 text-ink-2"
                        title={tr(
                          `Recorded at: ${formatExactDateTime(entry.createdAt)}`,
                          `정확한 기록 시각: ${formatExactDateTime(entry.createdAt)}`
                        )}
                      >
                        <Clock className="h-3 w-3 text-ink-3" strokeWidth={1.5} />
                        {formatExactDateTime(entry.createdAt)} ({formatRelativeTime(entry.createdAt)})
                      </span>
                      <span>
                        {tr(
                          EXTRACTION_LABEL[entry.extractionMode].en,
                          EXTRACTION_LABEL[entry.extractionMode].ko
                        )}
                      </span>
                      {totalTok > 0 && (
                        <span>
                          {formatTokens(totalTok)} tok · {formatUsdFixed(entry.costUsd)}
                        </span>
                      )}
                      {entry.durationMs > 0 && <span>{formatDuration(entry.durationMs)}</span>}
                      {scope === "all" && (
                        <span className="rounded border border-line px-1.5 py-0.5 text-ink-2">
                          {entry.projectName}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Card Actions */}
                  <div className="flex flex-wrap shrink-0 items-center gap-1.5">
                    {entry.threadId && (
                      <button
                        type="button"
                        onClick={() => onOpenThread(entry.threadId!)}
                        className="btn-secondary inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1 px-2 text-[11px]"
                        title={tr("Open source thread", "원본 스레드로 이동")}
                      >
                        <ArrowUpRight className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                        {tr("Thread", "원본 스레드")}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleTogglePin(entry)}
                      className={`btn-secondary inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1 px-2 text-[11px] ${
                        entry.pinned ? "border-accent/40 text-accent" : ""
                      }`}
                      title={tr(
                        "Pinned entries are injected first into all future harness prompts",
                        "고정 시 향후 모든 하네스 프롬프트에 최우선 주입"
                      )}
                    >
                      <Pin className="h-3 w-3" strokeWidth={1.5} />
                      {entry.pinned ? tr("Pinned", "고정됨") : tr("Pin", "고정")}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleGlobal(entry)}
                      className={`btn-secondary inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1 px-2 text-[11px] ${
                        entry.sharedGlobal ? "border-accent/40 text-accent" : ""
                      }`}
                      title={tr(
                        "Share this knowledge across all projects",
                        "다른 프로젝트에서도 이 지식을 함께 공유"
                      )}
                    >
                      <Globe className="h-3 w-3" strokeWidth={1.5} />
                      {entry.sharedGlobal
                        ? tr("Global On", "전역 공유중")
                        : tr("Share Global", "전역 공유")}
                    </button>
                    <button
                      type="button"
                      disabled={distillingId === entry.id}
                      onClick={() => void handleDistill(entry)}
                      className="btn-secondary inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1 px-2 text-[11px]"
                      title={tr(
                        "Refine all 4 steps (especially principles & transferability) with local Hermes ($0)",
                        "Hermes 로컬($0) 모델로 4가지 항목(특히 원리·일반화)을 심층 다듬기"
                      )}
                    >
                      <Sparkles className="h-3 w-3 text-ink-3" strokeWidth={1.5} />
                      {distillingId === entry.id
                        ? tr("Distilling…", "정리 중")
                        : tr("Hermes $0 Distill", "Hermes $0 정리")}
                    </button>
                    <button
                      type="button"
                      onClick={() => (isEditing ? setEditingId(null) : startEdit(entry))}
                      className="btn-secondary inline-flex h-7 w-7 shrink-0 items-center justify-center p-0"
                      title={tr("Edit entry", "내용 편집")}
                    >
                      <Edit3 className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                    </button>
                    {confirmDeleteId === entry.id ? (
                      <div className="inline-flex items-center gap-1 rounded-lg border border-negative/40 bg-deep px-2 py-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => void handleDelete(entry.id)}
                          className="font-medium text-negative hover:underline"
                        >
                          {tr("Confirm Delete", "삭제 확인")}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="text-ink-3 hover:text-ink"
                        >
                          {tr("Cancel", "취소")}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(entry.id)}
                        className="btn-secondary inline-flex h-7 w-7 shrink-0 items-center justify-center p-0 hover:border-negative/40 hover:text-negative"
                        title={tr("Delete entry", "지식 삭제")}
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                      </button>
                    )}
                  </div>
                </div>

                {/* Structured 4-Step Knowledge Body (or Inline Editor) */}
                {isEditing && editDraft ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                      <input
                        value={editDraft.title}
                        onChange={(e) =>
                          setEditDraft({ ...editDraft, title: e.target.value })
                        }
                        className="surface-input h-8.5 px-2.5 text-[12.5px] md:col-span-2"
                        placeholder={tr("Title", "제목")}
                      />
                      <select
                        value={editDraft.outcome}
                        onChange={(e) =>
                          setEditDraft({
                            ...editDraft,
                            outcome: e.target.value as KnowledgeOutcome,
                          })
                        }
                        className="surface-input h-8.5 px-2.5 text-[12px]"
                      >
                        <option value="resolved">{tr("Resolved", "해결됨")}</option>
                        <option value="failed">{tr("Failed · Lesson", "실패 · 교훈")}</option>
                        <option value="partial">{tr("Partial", "부분 해결")}</option>
                        <option value="insight">{tr("Insight", "인사이트")}</option>
                      </select>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                      <label className="space-y-1 text-[11.5px] text-ink-3">
                        <span>{tr("1. What was attempted", "1. 무엇을 시도했는지")}</span>
                        <textarea
                          rows={3}
                          value={editDraft.attempted}
                          onChange={(e) =>
                            setEditDraft({ ...editDraft, attempted: e.target.value })
                          }
                          className="surface-input w-full p-2 text-[12px] text-ink"
                        />
                      </label>
                      <label className="space-y-1 text-[11.5px] text-ink-3">
                        <span>{tr("2. What went wrong", "2. 무엇이 문제였는지")}</span>
                        <textarea
                          rows={3}
                          value={editDraft.problem}
                          onChange={(e) =>
                            setEditDraft({ ...editDraft, problem: e.target.value })
                          }
                          className="surface-input w-full p-2 text-[12px] text-ink"
                        />
                      </label>
                      <label className="space-y-1 text-[11.5px] text-ink-3">
                        <span>{tr("3. How it was resolved", "3. 어떻게 해결했는지")}</span>
                        <textarea
                          rows={3}
                          value={editDraft.resolution}
                          onChange={(e) =>
                            setEditDraft({ ...editDraft, resolution: e.target.value })
                          }
                          className="surface-input w-full p-2 text-[12px] text-ink"
                        />
                      </label>
                      <label className="space-y-1 text-[11.5px] text-ink-3">
                        <span>
                          {tr(
                            "4. Why it worked & how it transfers",
                            "4. 왜 작동했고 · 다른 경우에는 어떻게 될지"
                          )}
                        </span>
                        <textarea
                          rows={3}
                          value={editDraft.whyAndTransfer}
                          onChange={(e) =>
                            setEditDraft({ ...editDraft, whyAndTransfer: e.target.value })
                          }
                          className="surface-input w-full p-2 text-[12px] text-ink"
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <input
                        value={editDraft.tagsText}
                        onChange={(e) =>
                          setEditDraft({ ...editDraft, tagsText: e.target.value })
                        }
                        placeholder={tr("Tags (comma-separated)", "태그 (쉼표 구분)")}
                        className="surface-input h-8 flex-1 min-w-[200px] px-2.5 font-mono text-[11.5px]"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="btn-secondary h-8 px-3 text-[12px]"
                        >
                          {tr("Cancel", "취소")}
                        </button>
                        <button
                          type="button"
                          onClick={() => void saveEdit()}
                          className="btn-primary inline-flex h-8 items-center gap-1 px-3 text-[12px]"
                        >
                          <Save className="h-3.5 w-3.5" strokeWidth={1.5} />
                          {tr("Save", "저장")}
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                    <div className="rounded-lg border border-line bg-deep p-3 space-y-1">
                      <div className="font-mono text-[11px] font-medium text-ink-3">
                        {tr("1. What was attempted", "1. 무엇을 시도했는지")}
                      </div>
                      <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink">
                        {entry.attempted}
                      </p>
                    </div>
                    <div className="rounded-lg border border-line bg-deep p-3 space-y-1">
                      <div className="font-mono text-[11px] font-medium text-ink-3">
                        {tr("2. What went wrong", "2. 무엇이 문제였는지")}
                      </div>
                      <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink">
                        {entry.problem}
                      </p>
                    </div>
                    <div className="rounded-lg border border-line bg-deep p-3 space-y-1">
                      <div className="font-mono text-[11px] font-medium text-accent">
                        {tr("3. How it was resolved", "3. 어떻게 해결했는지")}
                      </div>
                      <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink">
                        {entry.resolution}
                      </p>
                    </div>
                    <div className="rounded-lg border border-line bg-deep p-3 space-y-1">
                      <div className="font-mono text-[11px] font-medium text-accent">
                        {tr(
                          "4. Why it worked & how it transfers",
                          "4. 왜 작동했고 · 다른 경우에는 어떻게 될지"
                        )}
                      </div>
                      <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink">
                        {entry.whyAndTransfer}
                      </p>
                    </div>
                  </div>
                )}

                {/* Touched Files & Tags Footer */}
                {(entry.filesTouched.length > 0 || entry.tags.length > 0) && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {entry.filesTouched.map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => openFile({ path: f, projectId: entry.projectId })}
                        className="inline-flex items-center gap-1 rounded border border-line bg-canvas px-2 py-0.5 font-mono text-[11px] text-ink-2 transition-colors hover:border-accent hover:text-accent"
                        title={tr(`Open ${f}`, `${f} 파일 열기`)}
                      >
                        <FileCode2 className="h-3 w-3 shrink-0 text-ink-3" strokeWidth={1.5} />
                        {f}
                      </button>
                    ))}
                    {entry.tags.map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setQuery(t)}
                        className="rounded bg-raised px-2 py-0.5 font-mono text-[11px] text-ink-3 hover:text-ink"
                      >
                        #{t}
                      </button>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Manual Knowledge Composer Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="surface-card max-h-[90vh] w-full max-w-2xl overflow-y-auto p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <div>
                <h2 className="text-[15.5px] font-semibold text-ink">
                  {tr("Record 4-Step Project Knowledge", "4단계 프로젝트 지식 직접 기록")}
                </h2>
                <p className="mt-0.5 text-[12px] text-ink-3">
                  {tr(
                    "Immediately added to the knowledge base referenced by all 4 harnesses (Claude · AGY · Hermes · Codex).",
                    "저장 즉시 4개 하네스(Claude · AGY · Hermes · Codex)가 자동 참조하는 지식 베이스에 반영됩니다."
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="btn-secondary flex h-8 w-8 items-center justify-center p-0"
              >
                <X className="h-4 w-4 text-ink-2" strokeWidth={1.5} />
              </button>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                <label className="space-y-1 text-[12px] text-ink-2 md:col-span-2">
                  <span>{tr("Title", "제목")}</span>
                  <input
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder={tr(
                      "e.g. Fix SQLite duplicate path UNIQUE constraint error",
                      "예: SQLite 중복 경로 UNIQUE 제약 오류 해결"
                    )}
                    className="surface-input h-9 w-full px-3 text-[13px]"
                  />
                </label>
                <label className="space-y-1 text-[12px] text-ink-2">
                  <span>{tr("Outcome", "결과")}</span>
                  <select
                    value={newOutcome}
                    onChange={(e) => setNewOutcome(e.target.value as KnowledgeOutcome)}
                    className="surface-input h-9 w-full px-2.5 text-[12.5px]"
                  >
                    <option value="resolved">{tr("Resolved", "해결됨")}</option>
                    <option value="failed">{tr("Failed · Lesson", "실패 · 교훈")}</option>
                    <option value="partial">{tr("Partial", "부분 해결")}</option>
                    <option value="insight">{tr("Insight", "인사이트")}</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                <label className="space-y-1 text-[12px] text-ink-2">
                  <span>{tr("Harness", "담당 에이전트")}</span>
                  <select
                    value={newHarness}
                    onChange={(e) => setNewHarness(e.target.value as HarnessId)}
                    className="surface-input h-9 w-full px-2.5 text-[12.5px]"
                  >
                    {ALL_HARNESSES.map((h) => (
                      <option key={h} value={h}>
                        {HARNESS_META[h].label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1 text-[12px] text-ink-2">
                  <span>{tr("Model", "사용 모델")}</span>
                  <ModelSelect
                    harness={newHarness}
                    harnesses={harnesses}
                    value={newModel}
                    onChange={setNewModel}
                    className="h-9 w-full text-[12px]"
                  />
                </label>
                <label className="space-y-1 text-[12px] text-ink-2">
                  <span>{tr("Role", "역할")}</span>
                  <input
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value)}
                    placeholder={tr("e.g. Core Implementation", "예: 핵심 구현")}
                    className="surface-input h-9 w-full px-2.5 text-[12.5px]"
                  />
                </label>
              </div>

              <label className="block space-y-1 text-[12px] text-ink-2">
                <span>{tr("1. What was attempted", "1. 무엇을 시도했는지")}</span>
                <textarea
                  rows={2}
                  value={newAttempted}
                  onChange={(e) => setNewAttempted(e.target.value)}
                  placeholder={tr(
                    "Describe the approach or changes attempted",
                    "어떤 접근이나 변경을 시도했는지 구체적으로 작성"
                  )}
                  className="surface-input w-full p-2.5 text-[12.5px]"
                />
              </label>

              <label className="block space-y-1 text-[12px] text-ink-2">
                <span>
                  {tr(
                    "2. What went wrong (if any)",
                    "2. (문제가 있었다면) 무엇이 문제였는지"
                  )}
                </span>
                <textarea
                  rows={2}
                  value={newProblem}
                  onChange={(e) => setNewProblem(e.target.value)}
                  placeholder={tr(
                    "Errors, symptoms, and root cause (or 'None' if no issue)",
                    "발생한 오류, 증상, 근본 원인 (문제 없었다면 '없음')"
                  )}
                  className="surface-input w-full p-2.5 text-[12.5px]"
                />
              </label>

              <label className="block space-y-1 text-[12px] text-ink-2">
                <span>
                  {tr(
                    "3. How it was resolved (if solved)",
                    "3. (해결했다면) 어떻게 해결했는지"
                  )}
                </span>
                <textarea
                  rows={2}
                  value={newResolution}
                  onChange={(e) => setNewResolution(e.target.value)}
                  placeholder={tr(
                    "Applied fix and verification results",
                    "적용한 수정 사항과 검증 결과"
                  )}
                  className="surface-input w-full p-2.5 text-[12.5px]"
                />
              </label>

              <label className="block space-y-1 text-[12px] text-ink-2">
                <span>
                  {tr(
                    "4. Why it worked & how it behaves in other cases",
                    "4. 그 해결책이 왜 작동했고, 다른 경우에는 어떻게 될지"
                  )}
                </span>
                <textarea
                  rows={3}
                  value={newWhy}
                  onChange={(e) => setNewWhy(e.target.value)}
                  placeholder={tr(
                    "Underlying mechanism, edge cases, and caveats for similar scenarios",
                    "해결이 성립한 근본 원리와 유사 케이스/예외 조건에서의 동작 및 주의점"
                  )}
                  className="surface-input w-full p-2.5 text-[12.5px]"
                />
              </label>

              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                <label className="space-y-1 text-[12px] text-ink-2">
                  <span>{tr("Related Files (comma-separated)", "연관 파일 (쉼표 구분)")}</span>
                  <input
                    value={newFiles}
                    onChange={(e) => setNewFiles(e.target.value)}
                    placeholder="server/db.ts, server/services/runner.ts"
                    className="surface-input h-8.5 w-full px-2.5 font-mono text-[11.5px]"
                  />
                </label>
                <label className="space-y-1 text-[12px] text-ink-2">
                  <span>{tr("Tags (comma-separated)", "태그 (쉼표 구분)")}</span>
                  <input
                    value={newTags}
                    onChange={(e) => setNewTags(e.target.value)}
                    placeholder="sqlite, concurrency, bugfix"
                    className="surface-input h-8.5 w-full px-2.5 font-mono text-[11.5px]"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-1 text-[12.5px] text-ink-2">
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={newPinned}
                    onChange={(e) => setNewPinned(e.target.checked)}
                  />
                  {tr(
                    "Pin as key knowledge (always prioritized)",
                    "핵심 지식으로 고정 (항상 우선 주입)"
                  )}
                </label>
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={newSharedGlobal}
                    onChange={(e) => setNewSharedGlobal(e.target.checked)}
                  />
                  {tr("Share globally across all projects", "모든 프로젝트에 전역 공유")}
                </label>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-line pt-3">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="btn-secondary h-8.5 px-3 text-[12.5px]"
              >
                {tr("Cancel", "취소")}
              </button>
              <button
                type="button"
                disabled={!newTitle.trim() || !newAttempted.trim()}
                onClick={() => void handleCreateManual()}
                className="btn-primary inline-flex h-8.5 items-center gap-1.5 px-4 text-[12.5px]"
              >
                <Save className="h-3.5 w-3.5" strokeWidth={1.5} />
                {tr("Save to Knowledge Base", "지식 베이스에 저장")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
