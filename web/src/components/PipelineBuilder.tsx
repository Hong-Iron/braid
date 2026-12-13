import { useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Copy,
  Pencil,
  Plus,
  Save,
  Trash2,
  X,
} from "lucide-react";
import type {
  EffortLevel,
  HarnessId,
  HarnessStatus,
  PipelinePreset,
  PipelineStage,
  Project,
  ProjectRole,
  TaskPurpose,
} from "../types";
import { api } from "../lib/api";
import { ALL_HARNESSES, formatNumber, HARNESS_META } from "../lib/format";
import { ModelSelect, pickDefaultModelForHarness } from "./ModelSelect";
import { useI18n } from "../lib/i18n";

type TranslateFn = (en: string, ko: string) => string;

interface PipelineDraft {
  id?: string;
  scope: "project" | "global";
  name: string;
  description: string;
  stages: PipelineStage[];
}

function makeStageId(): string {
  return `st_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function stageFromRole(role: ProjectRole, index: number, tr: TranslateFn): PipelineStage {
  const defaultTemplate =
    role.purpose === "explore"
      ? tr(
          "Summarize relevant file paths, key symbols, dependencies, and caveats as concise bullets (do not edit code):\n\n{{input}}",
          "관련 파일 경로, 핵심 심볼, 의존성, 주의사항을 간결한 불릿으로 정리해줘 (코드 수정 금지):\n\n{{input}}"
        )
      : role.purpose === "plan"
        ? tr(
            "Using the previous brief, produce a minimal-scope design and task plan:\n\nGoal: {{input}}",
            "이전 브리프를 바탕으로 최소 변경 범위의 설계와 작업 계획을 수립해줘:\n\n목표: {{input}}"
          )
        : role.purpose === "review"
          ? tr(
              "Verify the changed diff and test results, and report only defects or improvements:\n\nGoal: {{input}}",
              "변경된 diff와 테스트 결과를 검증하고 결함·개선점만 보고해줘:\n\n목표: {{input}}"
            )
          : tr(
              "Implement accurately using the compressed brief from the previous stage and report the result:\n\nGoal: {{input}}",
              "이전 단계의 압축 브리프를 참고해 정확하게 구현하고 결과를 보고해줘:\n\n목표: {{input}}"
            );

  return {
    id: makeStageId(),
    name: `${index + 1}. ${role.name}`,
    roleId: role.id,
    roleName: role.name,
    purpose: role.purpose,
    harness: role.harness,
    model: role.model,
    effort: role.effort,
    promptTemplate: defaultTemplate,
    compressHandoff: index > 0,
  };
}

function defaultEmptyStage(
  index: number,
  harnesses: HarnessStatus[],
  tr: TranslateFn
): PipelineStage {
  return {
    id: makeStageId(),
    name: `${index + 1}. ${tr("New Stage", "새 스테이지")}`,
    roleId: null,
    roleName: null,
    purpose: index === 0 ? "explore" : "code",
    harness: index === 0 ? "hermes" : "claude",
    model: pickDefaultModelForHarness(index === 0 ? "hermes" : "claude", harnesses),
    effort: index === 0 ? "low" : "medium",
    promptTemplate:
      index === 0
        ? tr(
            "Collect the necessary files and key context concisely for this request:\n\n{{input}}",
            "다음 요청을 위해 필요한 파일과 핵심 컨텍스트를 간결히 수집해줘:\n\n{{input}}"
          )
        : tr(
            "Complete the task using the previous stage output and summarize key changes:\n\n{{input}}",
            "이전 단계 결과를 바탕으로 작업을 수행하고 핵심 변경사항을 정리해줘:\n\n{{input}}"
          ),
    compressHandoff: index > 0,
  };
}

interface PipelineBuilderProps {
  project: Project | undefined;
  roles: ProjectRole[];
  pipelines: PipelinePreset[];
  harnesses: HarnessStatus[];
  onChanged: () => Promise<void>;
  onNotice: (msg: string) => void;
}

export function PipelineBuilder({
  project,
  roles,
  pipelines,
  harnesses,
  onChanged,
  onNotice,
}: PipelineBuilderProps) {
  const { tr, isEn } = useI18n();
  const [draft, setDraft] = useState<PipelineDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const projectPipelines = pipelines.filter((p) => project && p.projectId === project.id);
  const globalPipelines = pipelines.filter((p) => !p.projectId);

  const startCreate = () => {
    setError(null);
    const initialStages =
      roles.length >= 2
        ? [stageFromRole(roles[0], 0, tr), stageFromRole(roles[1], 1, tr)]
        : [defaultEmptyStage(0, harnesses, tr), defaultEmptyStage(1, harnesses, tr)];
    setDraft({
      scope: project ? "project" : "global",
      name: project
        ? tr(`${project.name} Custom Relay`, `${project.name} 맞춤 릴레이`)
        : tr("Custom Pipeline", "커스텀 파이프라인"),
      description: "",
      stages: initialStages,
    });
  };

  const startEdit = (pipe: PipelinePreset) => {
    setError(null);
    setDraft({
      id: pipe.id,
      scope: pipe.projectId ? "project" : "global",
      name: pipe.name,
      description: pipe.description,
      // Show linked stages with their role's current settings (what will actually run).
      stages: pipe.stages.map((s) => {
        const role = s.roleId ? roles.find((r) => r.id === s.roleId) : undefined;
        return role
          ? {
              ...s,
              roleName: role.name,
              harness: role.harness,
              model: role.model,
              effort: role.effort,
              purpose: role.purpose,
            }
          : { ...s };
      }),
    });
  };

  const handleCloneToProject = async (pipe: PipelinePreset) => {
    if (!project) return;
    const created = await api<PipelinePreset>(`/api/pipelines/${pipe.id}/duplicate`, {
      method: "POST",
      body: JSON.stringify({
        projectId: project.id,
        name: `${pipe.name.split("(")[0].trim()} (${project.name})`,
      }),
    });
    await onChanged();
    startEdit(created);
    onNotice(
      tr(
        `Cloned "${created.name}" to project pipelines`,
        `"${created.name}"이 프로젝트 파이프라인으로 복제되었습니다`
      )
    );
  };

  const handleDelete = async (pipe: PipelinePreset) => {
    await api(`/api/pipelines/${pipe.id}`, { method: "DELETE" });
    if (draft?.id === pipe.id) setDraft(null);
    await onChanged();
    onNotice(tr(`Deleted pipeline "${pipe.name}"`, `파이프라인 "${pipe.name}" 삭제됨`));
  };

  const updateStage = (idx: number, patch: Partial<PipelineStage>) => {
    if (!draft) return;
    setDraft({
      ...draft,
      stages: draft.stages.map((st, i) => (i === idx ? { ...st, ...patch } : st)),
    });
  };

  // Editing a role-linked stage's settings by hand unlinks it: linked stages follow the role.
  const overrideStage = (idx: number, patch: Partial<PipelineStage>) => {
    const st = draft?.stages[idx];
    updateStage(idx, st?.roleId ? { ...patch, roleId: null, roleName: null } : patch);
  };

  const applyRoleToStage = (idx: number, roleId: string) => {
    if (!draft) return;
    if (!roleId) {
      updateStage(idx, { roleId: null, roleName: null });
      return;
    }
    const role = roles.find((r) => r.id === roleId);
    if (!role) return;
    updateStage(idx, {
      roleId: role.id,
      roleName: role.name,
      name: `${idx + 1}. ${role.name}`,
      purpose: role.purpose,
      harness: role.harness,
      model: role.model,
      effort: role.effort,
    });
  };

  const moveStage = (idx: number, delta: -1 | 1) => {
    if (!draft) return;
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= draft.stages.length) return;
    const copy = [...draft.stages];
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item);
    setDraft({ ...draft, stages: copy });
  };

  const removeStage = (idx: number) => {
    if (!draft || draft.stages.length <= 1) return;
    setDraft({
      ...draft,
      stages: draft.stages.filter((_, i) => i !== idx),
    });
  };

  const appendStageFromRole = (role?: ProjectRole) => {
    if (!draft) return;
    const nextStage = role
      ? stageFromRole(role, draft.stages.length, tr)
      : defaultEmptyStage(draft.stages.length, harnesses, tr);
    setDraft({
      ...draft,
      stages: [...draft.stages, nextStage],
    });
  };

  const handleSave = async () => {
    if (!draft) return;
    if (!draft.name.trim()) {
      setError(tr("Enter a pipeline name.", "파이프라인 이름을 입력하세요."));
      return;
    }
    if (draft.stages.length === 0) {
      setError(tr("At least one stage is required.", "최소 1개 이상의 스테이지가 필요합니다."));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload = {
        projectId: draft.scope === "project" && project ? project.id : null,
        name: draft.name.trim(),
        description: draft.description.trim(),
        stages: draft.stages,
      };
      if (draft.id) {
        await api(`/api/pipelines/${draft.id}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        onNotice(tr(`Updated pipeline "${payload.name}"`, `파이프라인 "${payload.name}" 수정됨`));
      } else {
        await api("/api/pipelines", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        onNotice(tr(`Created pipeline "${payload.name}"`, `파이프라인 "${payload.name}" 생성됨`));
      }
      setDraft(null);
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const renderPipelineCard = (p: PipelinePreset, editable: boolean) => (
    <div key={p.id} className="surface-card flex flex-col justify-between p-4 space-y-3.5">
      <div className="space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[14px] font-semibold text-ink">{p.name}</h3>
              <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-[10.5px] text-ink-2">
                {p.projectId
                  ? tr("Project only", "프로젝트 전용")
                  : p.builtIn
                    ? tr("Shared template", "공용 템플릿")
                    : tr("Global shared", "전체 공용")}
              </span>
              <span className="font-mono text-[11px] tabular-nums text-ink-3">
                {p.stages.length === 1
                  ? tr("1 stage", "1단계")
                  : tr(`${formatNumber(p.stages.length)} stages`, `${formatNumber(p.stages.length)}단계`)}
              </span>
            </div>
            {p.description && <p className="mt-1 text-[12px] text-ink-2">{p.description}</p>}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {editable ? (
              <>
                <button
                  onClick={() => startEdit(p)}
                  className="btn-secondary inline-flex h-7.5 items-center gap-1 px-2.5 text-[11.5px]"
                >
                  <Pencil className="h-3 w-3 text-ink-2" strokeWidth={1.5} />
                  {tr("Edit", "편집")}
                </button>
                {!p.builtIn && (
                  <button
                    onClick={() => void handleDelete(p)}
                    className="btn-secondary flex h-7.5 w-7.5 items-center justify-center hover:text-negative"
                    title={tr("Delete", "삭제")}
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                  </button>
                )}
              </>
            ) : (
              project && (
                <button
                  onClick={() => void handleCloneToProject(p)}
                  className="btn-secondary inline-flex h-7.5 items-center gap-1 px-2.5 text-[11.5px]"
                >
                  <Copy className="h-3 w-3 text-ink-2" strokeWidth={1.5} />
                  {tr("Clone to Project", "이 프로젝트로 복제")}
                </button>
              )
            )}
          </div>
        </div>

        <div className="space-y-1.5">
          {p.stages.map((st, idx) => {
            const m = HARNESS_META[st.harness];
            return (
              <div
                key={st.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-3 py-2 text-[12px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="font-mono text-[11px] text-ink-3">{idx + 1}.</span>
                  <span className="truncate text-ink">
                    {st.name.replace(/^\d+\.\s*/, "")}
                  </span>
                  {st.roleName && (
                    <span className="shrink-0 rounded bg-raised px-1.5 py-0.5 font-mono text-[10px] text-ink-2">
                      {st.roleName}
                    </span>
                  )}
                  {st.onlyIfPreviousMatches && (
                    <span className="shrink-0 font-mono text-[10px] text-ink-3">
                      {tr("Conditional", "조건부")}
                    </span>
                  )}
                </div>
                <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[11px] text-ink-2">
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: m.dotColor }}
                  />
                  {m.short}:{st.model}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">
            {project
              ? tr(
                  `${project.name} · Multi-Stage Pipeline Designer`,
                  `${project.name} · 멀티 스테이지 파이프라인 설계`
                )
              : tr("Pipeline Designer", "파이프라인 설계")}
          </h2>
          <p className="mt-0.5 text-[12.5px] text-ink-2">
            {tr(
              "Combine project roles and models into an explore → plan → implement → verify relay. Saved pipelines are ready to run from Workspace, Tasks, and Scheduler.",
              "프로젝트 역할과 모델을 조합해 탐색 → 설계 → 구현 → 검증 릴레이를 직접 구성합니다. 저장된 파이프라인은 워크스페이스·테스크·예약에서 바로 실행할 수 있습니다."
            )}
          </p>
        </div>

        <button
          onClick={startCreate}
          className="btn-primary inline-flex h-8.5 items-center gap-1.5 px-3.5 text-[12.5px]"
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
          {tr("New Pipeline", "새 파이프라인 설계")}
        </button>
      </div>

      {/* Interactive Pipeline Designer */}
      {draft && (
        <div className="surface-card border-line-strong p-5 space-y-5">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <h3 className="text-[14.5px] font-semibold text-ink">
              {draft.id
                ? tr("Edit Pipeline", "파이프라인 편집")
                : tr("New Pipeline Builder", "새 파이프라인 빌더")}
            </h3>
            <button onClick={() => setDraft(null)} className="text-ink-3 hover:text-ink">
              <X className="h-4 w-4" strokeWidth={1.5} />
            </button>
          </div>

          {error && (
            <div className="rounded-lg border border-negative/40 bg-negative/10 px-3 py-2 text-[12px] text-negative">
              {error}
            </div>
          )}

          {/* Pipeline Meta */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[12.5px]">
            <div>
              <label className="mb-1 block text-[11.5px] text-ink-2">
                {tr("Pipeline Name", "파이프라인 이름")}
              </label>
              <input
                aria-label={tr("Pipeline Name", "파이프라인 이름")}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder={tr(
                  "e.g. Hermes Explore → AGY Plan → Claude Code",
                  "예: Hermes 탐색 → AGY 설계 → Claude 구현"
                )}
                className="surface-input h-9 w-full px-3"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11.5px] text-ink-2">
                {tr("Scope", "적용 범위")}
              </label>
              <select
                aria-label={tr("Scope", "적용 범위")}
                value={draft.scope}
                onChange={(e) =>
                  setDraft({ ...draft, scope: e.target.value as "project" | "global" })
                }
                className="surface-input h-9 w-full px-2.5"
              >
                {project && (
                  <option value="project">
                    {tr(`This project only (${project.name})`, `현재 프로젝트 전용 (${project.name})`)}
                  </option>
                )}
                <option value="global">{tr("Shared across all projects", "모든 프로젝트 공용")}</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[11.5px] text-ink-2">
                {tr("Description", "설명")}
              </label>
              <input
                aria-label={tr("Description", "설명")}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                placeholder={tr(
                  "Purpose and token-saving strategy of this pipeline",
                  "이 파이프라인의 목적과 토큰 절약 전략"
                )}
                className="surface-input h-9 w-full px-3"
              />
            </div>
          </div>

          {/* Visual Flow Strip */}
          <div className="rounded-xl border border-line bg-canvas p-3.5 space-y-2">
            <div className="flex items-center justify-between text-[11.5px] text-ink-3">
              <span>
                {draft.stages.length === 1
                  ? tr("Execution flow preview (1 stage)", "실행 흐름 미리보기 (1단계)")
                  : tr(
                      `Execution flow preview (${formatNumber(draft.stages.length)} stages)`,
                      `실행 흐름 미리보기 (${formatNumber(draft.stages.length)}단계)`
                    )}
              </span>
              <span className="font-mono">
                {tr(
                  "Compressed handoffs reduce input tokens between stages",
                  "단계 간 압축 핸드오프로 입력 토큰 절감"
                )}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {draft.stages.map((st, idx) => {
                const m = HARNESS_META[st.harness];
                return (
                  <div key={st.id} className="flex items-center gap-2">
                    <div className="flex items-center gap-2 rounded-lg border border-line-strong bg-card px-3 py-1.5 text-[12px]">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: m.dotColor }}
                      />
                      <span className="font-medium text-ink">
                        {idx + 1}. {st.name.replace(/^\d+\.\s*/, "")}
                      </span>
                      <span className="font-mono text-[11px] text-ink-3">
                        {m.short}:{st.model || "-"}
                      </span>
                    </div>
                    {idx < draft.stages.length - 1 && (
                      <div className="flex items-center gap-1 text-[10.5px] text-ink-3">
                        <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.5} />
                        {draft.stages[idx + 1].compressHandoff && (
                          <span className="font-mono text-accent">{tr("Compressed", "압축")}</span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Stage Editors */}
          <div className="space-y-3">
            {draft.stages.map((st, idx) => (
              <div
                key={st.id}
                className="rounded-xl border border-line bg-canvas p-4 space-y-3 text-[12.5px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-raised font-mono text-[11.5px] font-medium text-ink">
                      {idx + 1}
                    </span>
                    <input
                      value={st.name}
                      onChange={(e) => updateStage(idx, { name: e.target.value })}
                      className="surface-input h-8 w-56 px-2.5 text-[12.5px] font-medium"
                      placeholder={tr("Stage name", "스테이지 이름")}
                    />
                    {roles.length > 0 && (
                      <select
                        value={st.roleId || ""}
                        onChange={(e) => applyRoleToStage(idx, e.target.value)}
                        className="surface-input h-8 w-[210px] truncate px-2 text-[11.5px]"
                        title={tr(
                          "Selecting a project role auto-fills harness, model, and instructions",
                          "프로젝트 역할을 선택하면 하네스·모델·지침이 자동 연동됩니다"
                        )}
                      >
                        <option value="">
                          {tr("No linked role (custom)", "역할 연결 안 함 (직접 설정)")}
                        </option>
                        {roles.map((r) => (
                          <option key={r.id} value={r.id}>
                            {tr("Role", "역할")}: {r.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveStage(idx, -1)}
                      className="btn-secondary flex h-7.5 w-7.5 items-center justify-center disabled:opacity-35"
                      title={tr("Move up", "위로 이동")}
                    >
                      <ArrowUp className="h-3.5 w-3.5 text-ink-2" strokeWidth={1.5} />
                    </button>
                    <button
                      type="button"
                      disabled={idx === draft.stages.length - 1}
                      onClick={() => moveStage(idx, 1)}
                      className="btn-secondary flex h-7.5 w-7.5 items-center justify-center disabled:opacity-35"
                      title={tr("Move down", "아래로 이동")}
                    >
                      <ArrowDown className="h-3.5 w-3.5 text-ink-2" strokeWidth={1.5} />
                    </button>
                    <button
                      type="button"
                      disabled={draft.stages.length <= 1}
                      onClick={() => removeStage(idx)}
                      className="btn-secondary flex h-7.5 w-7.5 items-center justify-center hover:text-negative disabled:opacity-35"
                      title={tr("Delete stage", "스테이지 삭제")}
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                  <div>
                    <label className="mb-1 block text-[11px] text-ink-3">
                      {tr("Harness", "하네스")}
                    </label>
                    <select
                      aria-label={tr("Harness", "하네스")}
                      value={st.harness}
                      onChange={(e) => {
                        const nextH = e.target.value as HarnessId;
                        overrideStage(idx, {
                          harness: nextH,
                          model: pickDefaultModelForHarness(nextH, harnesses, st.model),
                        });
                      }}
                      className="surface-input h-8.5 w-full px-2 text-[12px]"
                    >
                      {ALL_HARNESSES.map((h) => (
                        <option key={h} value={h}>
                          {HARNESS_META[h].label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="lg:col-span-2">
                    <label className="mb-1 block text-[11px] text-ink-3">
                      {tr("Assigned Model", "할당 모델")}
                    </label>
                    <ModelSelect
                      aria-label={tr("Assigned Model", "할당 모델")}
                      harness={st.harness}
                      harnesses={harnesses}
                      value={st.model}
                      onChange={(m) => overrideStage(idx, { model: m })}
                      className="h-8.5 w-full"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] text-ink-3">Effort</label>
                    <select
                      aria-label="Effort"
                      value={st.effort}
                      onChange={(e) =>
                        overrideStage(idx, { effort: e.target.value as EffortLevel })
                      }
                      className="surface-input h-8.5 w-full px-2 text-[12px]"
                    >
                      <option value="low">low</option>
                      <option value="medium">medium</option>
                      <option value="high">high</option>
                      <option value="xhigh">xhigh</option>
                      <option value="max">max</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] text-ink-3">
                      {tr("Purpose", "목적")}
                    </label>
                    <select
                      aria-label={tr("Purpose", "목적")}
                      value={st.purpose}
                      onChange={(e) =>
                        overrideStage(idx, { purpose: e.target.value as TaskPurpose })
                      }
                      className="surface-input h-8.5 w-full px-2 text-[12px]"
                    >
                      <option value="explore">explore</option>
                      <option value="plan">plan</option>
                      <option value="code">code</option>
                      <option value="deep-debug">deep-debug</option>
                      <option value="review">review</option>
                      <option value="summarize">summarize</option>
                      <option value="monitor">monitor</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] text-ink-3">
                    {isEn ? (
                      <>
                        Prompt Template (<code className="font-mono">{"{{input}}"}</code> is replaced with the user request)
                      </>
                    ) : (
                      <>
                        프롬프트 템플릿 (<code className="font-mono">{"{{input}}"}</code> 자리에 사용자 요청이 치환됨)
                      </>
                    )}
                  </label>
                  <textarea
                    rows={2}
                    value={st.promptTemplate}
                    onChange={(e) => updateStage(idx, { promptTemplate: e.target.value })}
                    className="surface-input w-full p-2.5 font-mono text-[11.5px]"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-4 text-[11.5px] text-ink-2">
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={st.compressHandoff}
                      onChange={(e) => updateStage(idx, { compressHandoff: e.target.checked })}
                    />
                    <span>
                      {tr(
                        "Pass previous stage output via compressed handoff",
                        "이전 단계 결과를 압축 핸드오프로 전달"
                      )}
                    </span>
                  </label>

                  {idx > 0 && (
                    <div className="flex items-center gap-1.5">
                      <span className="text-ink-3">
                        {tr("Run only if previous matches regex:", "조건부 실행 정규식:")}
                      </span>
                      <input
                        value={st.onlyIfPreviousMatches || ""}
                        onChange={(e) =>
                          updateStage(idx, {
                            onlyIfPreviousMatches: e.target.value.trim() || undefined,
                          })
                        }
                        placeholder={tr("Optional (e.g. FAIL|ERROR)", "선택 (예: FAIL|ERROR)")}
                        className="surface-input h-7 w-40 px-2 font-mono text-[11px]"
                      />
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Quick Add Stage Bar */}
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <button
              type="button"
              onClick={() => appendStageFromRole()}
              className="btn-secondary inline-flex h-8 items-center gap-1 px-2.5 text-[12px]"
            >
              <Plus className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
              {tr("Add Blank Stage", "빈 스테이지 추가")}
            </button>
            {roles.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => appendStageFromRole(r)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 text-[11.5px] text-ink-2 transition-colors duration-150 hover:border-line-strong hover:text-ink"
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: HARNESS_META[r.harness].dotColor }}
                />
                + {r.name}
              </button>
            ))}

            <div className="ml-auto flex items-center gap-2">
              <button
                type="button"
                onClick={() => setDraft(null)}
                className="btn-secondary h-9 px-3.5 text-[12.5px]"
              >
                {tr("Cancel", "취소")}
              </button>
              <button
                type="button"
                disabled={saving || !draft.name.trim()}
                onClick={() => void handleSave()}
                className="btn-primary inline-flex h-9 items-center gap-1.5 px-4 text-[12.5px]"
              >
                <Save className="h-3.5 w-3.5" strokeWidth={1.5} />
                {saving ? tr("Saving...", "저장 중") : tr("Save Pipeline", "파이프라인 저장")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Project Custom Pipelines */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-[13px] font-medium text-ink-2">
            {tr(
              `Project Pipelines (${formatNumber(projectPipelines.length)})`,
              `이 프로젝트의 파이프라인 (${formatNumber(projectPipelines.length)})`
            )}
          </h3>
        </div>
        {projectPipelines.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-deep p-6 text-center text-[12.5px] text-ink-3">
            {isEn ? (
              <>
                No project-specific pipelines yet. Click <strong>New Pipeline</strong> above or clone a shared template below to customize.
              </>
            ) : (
              <>
                아직 이 프로젝트 전용 파이프라인이 없습니다. 상단 <strong>새 파이프라인 설계</strong>로 만들거나 아래 공용 템플릿을 복제해 커스터마이징하세요.
              </>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {projectPipelines.map((p) => renderPipelineCard(p, true))}
          </div>
        )}
      </div>

      {/* Global Built-in / Shared Pipelines */}
      <div className="space-y-2.5">
        <h3 className="text-[13px] font-medium text-ink-2">
          {tr(
            `Shared Default Templates (${formatNumber(globalPipelines.length)})`,
            `공용 기본 파이프라인 템플릿 (${formatNumber(globalPipelines.length)})`
          )}
        </h3>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {globalPipelines.map((p) => renderPipelineCard(p, !p.builtIn))}
        </div>
      </div>
    </div>
  );
}
