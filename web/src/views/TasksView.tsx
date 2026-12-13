import { useEffect, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  GitBranch,
  Loader2,
  Play,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import type { HarnessId, PipelinePreset, Project, TaskItem, TaskPurpose, TaskStatus } from "../types";
import { api } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { ALL_HARNESSES, formatNumber, formatRelativeTime, HARNESS_META } from "../lib/format";

interface TasksViewProps {
  project: Project | undefined;
  pipelines: PipelinePreset[];
  onOpenThread: (threadId: string) => void;
}

const COLUMNS: Array<{ status: TaskStatus; en: string; ko: string }> = [
  { status: "backlog", en: "Backlog", ko: "백로그" },
  { status: "running", en: "Running", ko: "실행 중" },
  { status: "review", en: "In Review", ko: "리뷰 대기" },
  { status: "done", en: "Done", ko: "완료" },
  { status: "failed", en: "Failed", ko: "실패" },
];

const HARNESS_COST_BADGE: Record<HarnessId, { en: string; ko: string }> = {
  hermes: { en: "Local $0", ko: "로컬 $0" },
  agy: { en: "Google quota", ko: "Google 쿼터" },
  claude: { en: "Anthropic", ko: "Anthropic" },
  codex: { en: "OpenAI quota", ko: "OpenAI 쿼터" },
};

export function TasksView({ project, pipelines, onOpenThread }: TasksViewProps) {
  const { tr } = useI18n();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [showModal, setShowModal] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [mode, setMode] = useState<"single" | "pipeline">("pipeline");
  const [harness, setHarness] = useState<HarnessId>("hermes");
  const [purpose, setPurpose] = useState<TaskPurpose>("code");
  const [pipelineId, setPipelineId] = useState(pipelines[0]?.id ?? "pipe_hermes_to_claude");
  const [priority, setPriority] = useState<TaskItem["priority"]>("medium");
  const [useWorktree, setUseWorktree] = useState(false);

  const load = async () => {
    const q = project ? `?projectId=${encodeURIComponent(project.id)}` : "";
    setTasks(await api<TaskItem[]>(`/api/tasks${q}`));
  };

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [project?.id]);

  const handleCreate = async () => {
    if (!title.trim() || !project) return;
    await api("/api/tasks", {
      method: "POST",
      body: JSON.stringify({
        projectId: project.id,
        title,
        description,
        mode,
        harness,
        purpose,
        pipelineId: mode === "pipeline" ? pipelineId : null,
        priority,
        useWorktree,
      }),
    });
    setTitle("");
    setDescription("");
    setShowModal(false);
    await load();
  };

  const handleRun = async (id: string) => {
    await api(`/api/tasks/${id}/run`, { method: "POST" });
    await load();
  };

  const handleMove = async (id: string, status: TaskStatus) => {
    await api(`/api/tasks/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
    await load();
  };

  const handleDelete = async (id: string) => {
    await api(`/api/tasks/${id}`, { method: "DELETE" });
    await load();
  };

  return (
    <div className="flex h-full flex-col overflow-hidden p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[20px] font-semibold text-ink">{tr("Tasks Board", "테스크 보드")}</h1>
          <p className="mt-1 text-[13px] text-ink-2">
            {tr(
              "Assign work to a single harness or multi-stage relay and isolate changes in Git Worktrees.",
              "단일 하네스 또는 멀티 스테이지 릴레이로 작업을 배치하고 Git Worktree로 격리합니다."
            )}
          </p>
        </div>
        <button
          onClick={() => setShowModal(true)}
          className="btn-primary inline-flex h-9 items-center gap-1.5 px-3.5 text-[13px]"
        >
          <Plus className="h-4 w-4" strokeWidth={1.5} />
          {tr("New Task", "새 테스크")}
        </button>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-3 xl:grid-cols-5 gap-3 overflow-x-auto pb-2">
        {COLUMNS.map((col) => {
          const items = tasks.filter((t) =>
            col.status === "backlog"
              ? t.status === "backlog" || t.status === "scheduled"
              : t.status === col.status
          );
          return (
            <div
              key={col.status}
              className="flex min-h-0 flex-col rounded-xl border border-line bg-deep"
            >
              <div className="flex h-10 items-center justify-between border-b border-line px-3.5">
                <span className="text-[13px] font-medium text-ink">{tr(col.en, col.ko)}</span>
                <span className="font-mono text-[12px] tabular-nums text-ink-3">
                  {formatNumber(items.length)}
                </span>
              </div>

              <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                {items.length === 0 ? (
                  <div className="py-10 text-center text-[12px] text-ink-3">
                    {tr("Empty", "비어 있음")}
                  </div>
                ) : (
                  items.map((t) => {
                    const meta = HARNESS_META[t.harness];
                    const pipe = pipelines.find((p) => p.id === t.pipelineId);
                    return (
                      <div
                        key={t.id}
                        className="surface-card p-3.5 space-y-2.5 transition-colors duration-150 hover:border-line-strong"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-[13px] font-medium text-ink leading-snug">
                            {t.title}
                          </h3>
                          <button
                            onClick={() => handleDelete(t.id)}
                            className="text-ink-3 hover:text-negative"
                            title={tr("Delete task", "테스크 삭제")}
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                        </div>

                        {t.description && (
                          <p className="line-clamp-2 text-[12px] text-ink-2">{t.description}</p>
                        )}

                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-2">
                          {t.mode === "pipeline" ? (
                            <span className="rounded bg-raised px-2 py-0.5 font-mono text-ink">
                              {pipe ? pipe.name.split("(")[0].trim() : tr("Relay", "릴레이")}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 rounded bg-raised px-2 py-0.5 text-ink">
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{ backgroundColor: meta.dotColor }}
                              />
                              {meta.label} · {t.purpose}
                            </span>
                          )}
                          {t.useWorktree && (
                            <span className="inline-flex items-center gap-1 rounded bg-canvas px-1.5 py-0.5 font-mono text-ink-3">
                              <GitBranch className="h-3 w-3" strokeWidth={1.5} />
                              worktree
                            </span>
                          )}
                        </div>

                        {t.lastOutput && (
                          <div className="line-clamp-3 rounded-lg bg-canvas p-2 font-mono text-[11px] text-ink-3">
                            {t.lastOutput}
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-1 border-t border-line pt-2">
                          <span className="font-mono text-[11px] text-ink-3">
                            {formatRelativeTime(t.updatedAt)}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {t.threadId && (
                              <button
                                onClick={() => onOpenThread(t.threadId!)}
                                className="btn-secondary inline-flex h-7 items-center gap-1 px-2 text-[11px]"
                              >
                                <ExternalLink className="h-3 w-3 text-ink-3" strokeWidth={1.5} />
                                {tr("Thread", "스레드")}
                              </button>
                            )}
                            {t.status !== "running" && t.status !== "done" && (
                              <button
                                onClick={() => handleRun(t.id)}
                                className="btn-primary inline-flex h-7 items-center gap-1 px-2.5 text-[11px]"
                              >
                                <Play className="h-3 w-3 fill-current" strokeWidth={1.5} />
                                {tr("Run", "실행")}
                              </button>
                            )}
                            {t.status === "running" && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-ink-2">
                                <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.5} />
                                {tr("Running", "진행 중")}
                              </span>
                            )}
                            {t.status === "review" && (
                              <button
                                onClick={() => handleMove(t.id, "done")}
                                className="btn-secondary inline-flex h-7 items-center gap-1 px-2 text-[11px] text-accent"
                              >
                                <CheckCircle2 className="h-3 w-3" strokeWidth={1.5} />
                                {tr("Done", "완료")}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          );
        })}
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-line-strong bg-card p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-ink">
                {tr("New Task", "새 테스크 등록")}
              </h2>
              <button onClick={() => setShowModal(false)} className="text-ink-3 hover:text-ink">
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            <div className="space-y-3 text-[13px]">
              <div>
                <label className="mb-1 block text-[12px] text-ink-2">
                  {tr("Task Title", "작업 제목")}
                </label>
                <input
                  aria-label={tr("Task Title", "작업 제목")}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={tr("Add auth middleware tests", "인증 미들웨어 테스트 보강")}
                  className="surface-input h-9 w-full px-3"
                />
              </div>

              <div>
                <label className="mb-1 block text-[12px] text-ink-2">
                  {tr("Instructions & Acceptance Criteria", "상세 지시 및 완료 기준")}
                </label>
                <textarea
                  aria-label={tr("Instructions & Acceptance Criteria", "상세 지시 및 완료 기준")}
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={tr("Requirements and verification criteria", "요구사항과 검증 기준")}
                  className="surface-input w-full p-3"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[12px] text-ink-2">
                    {tr("Execution Mode", "실행 방식")}
                  </label>
                  <select
                    aria-label={tr("Execution Mode", "실행 방식")}
                    value={mode}
                    onChange={(e) => setMode(e.target.value as "single" | "pipeline")}
                    className="surface-input h-9 w-full px-2.5"
                  >
                    <option value="pipeline">{tr("Multi-Harness Relay", "멀티 하네스 릴레이")}</option>
                    <option value="single">{tr("Single Harness", "단일 하네스")}</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[12px] text-ink-2">
                    {tr("Priority", "우선순위")}
                  </label>
                  <select
                    aria-label={tr("Priority", "우선순위")}
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as TaskItem["priority"])}
                    className="surface-input h-9 w-full px-2.5"
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </div>
              </div>

              {mode === "pipeline" ? (
                <div>
                  <label className="mb-1 block text-[12px] text-ink-2">
                    {tr("Relay Pipeline", "릴레이 파이프라인")}
                  </label>
                  <select
                    aria-label={tr("Relay Pipeline", "릴레이 파이프라인")}
                    value={pipelineId}
                    onChange={(e) => setPipelineId(e.target.value)}
                    className="surface-input h-9 w-full px-2.5"
                  >
                    {pipelines.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-[12px] text-ink-2">
                      {tr("Harness", "담당 하네스")}
                    </label>
                    <select
                      aria-label={tr("Harness", "담당 하네스")}
                      value={harness}
                      onChange={(e) => setHarness(e.target.value as HarnessId)}
                      className="surface-input h-9 w-full px-2.5"
                    >
                      {ALL_HARNESSES.map((h) => (
                        <option key={h} value={h}>
                          {HARNESS_META[h].label} ({tr(HARNESS_COST_BADGE[h].en, HARNESS_COST_BADGE[h].ko)})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] text-ink-2">
                      {tr("Purpose", "목적")}
                    </label>
                    <select
                      aria-label={tr("Purpose", "목적")}
                      value={purpose}
                      onChange={(e) => setPurpose(e.target.value as TaskPurpose)}
                      className="surface-input h-9 w-full px-2.5"
                    >
                      <option value="explore">explore</option>
                      <option value="plan">plan</option>
                      <option value="code">code</option>
                      <option value="deep-debug">deep-debug</option>
                      <option value="review">review</option>
                      <option value="summarize">summarize</option>
                    </select>
                  </div>
                </div>
              )}

              <label className="flex cursor-pointer items-center gap-2 pt-1 text-[12.5px] text-ink-2">
                <input
                  type="checkbox"
                  checked={useWorktree}
                  onChange={(e) => setUseWorktree(e.target.checked)}
                />
                <span>
                  {tr(
                    "Isolate execution in a dedicated Git Worktree branch",
                    "독립 Git Worktree 브랜치에서 격리 실행"
                  )}
                </span>
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setShowModal(false)} className="btn-secondary h-9 px-3.5 text-[13px]">
                {tr("Cancel", "취소")}
              </button>
              <button
                onClick={handleCreate}
                disabled={!title.trim()}
                className="btn-primary h-9 px-4 text-[13px]"
              >
                {tr("Create", "등록")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
