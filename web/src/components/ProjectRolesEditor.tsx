import { useState } from "react";
import { Copy, Pencil, Plus, RefreshCw, RotateCcw, Save, Trash2, X } from "lucide-react";
import type {
  EffortLevel,
  HarnessId,
  HarnessStatus,
  Project,
  ProjectRole,
  TaskPurpose,
} from "../types";
import { api } from "../lib/api";
import { ALL_HARNESSES, formatNumber, formatUsdFixed, HARNESS_META } from "../lib/format";
import { ModelSelect, pickDefaultModelForHarness } from "./ModelSelect";
import { useI18n } from "../lib/i18n";

const PURPOSE_OPTIONS: Array<{ value: TaskPurpose; en: string; ko: string }> = [
  { value: "explore", en: "explore · Research / Discovery", ko: "explore · 탐색/조사" },
  { value: "plan", en: "plan · Architecture / Design", ko: "plan · 설계/계획" },
  { value: "code", en: "code · Core Implementation", ko: "code · 핵심 구현" },
  { value: "deep-debug", en: "deep-debug · Debugging / Refactoring", ko: "deep-debug · 디버깅/리팩터링" },
  { value: "review", en: "review · Review / Testing", ko: "review · 리뷰/테스트" },
  { value: "summarize", en: "summarize · Summary / Docs", ko: "summarize · 요약/문서화" },
  { value: "monitor", en: "monitor · Routine Checks", ko: "monitor · 정기 점검" },
];

interface RoleDraft {
  id?: string;
  name: string;
  description: string;
  purpose: TaskPurpose;
  harness: HarnessId;
  model: string;
  effort: EffortLevel;
  fallbackHarness: HarnessId;
  fallbackModel: string;
  maxBudgetUsd: number;
  systemPrompt: string;
}

function emptyDraft(harnesses: HarnessStatus[]): RoleDraft {
  return {
    name: "",
    description: "",
    purpose: "code",
    harness: "hermes",
    model: pickDefaultModelForHarness("hermes", harnesses),
    effort: "medium",
    fallbackHarness: "agy",
    fallbackModel: pickDefaultModelForHarness("agy", harnesses),
    maxBudgetUsd: 0,
    systemPrompt: "",
  };
}

interface ProjectRolesEditorProps {
  project: Project | undefined;
  roles: ProjectRole[];
  harnesses: HarnessStatus[];
  onRefreshHarnesses: () => Promise<void>;
  onChanged: () => Promise<void>;
  onNotice: (msg: string) => void;
}

export function ProjectRolesEditor({
  project,
  roles,
  harnesses,
  onRefreshHarnesses,
  onChanged,
  onNotice,
}: ProjectRolesEditorProps) {
  const { tr, isEn } = useI18n();
  const [draft, setDraft] = useState<RoleDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!project) {
    return (
      <div className="surface-card p-8 text-center text-[13px] text-ink-3">
        {tr("Select a project from the left sidebar first.", "좌측 사이드바에서 프로젝트를 먼저 선택하세요.")}
      </div>
    );
  }

  const startCreate = () => {
    setError(null);
    setDraft(emptyDraft(harnesses));
  };

  const startEdit = (role: ProjectRole) => {
    setError(null);
    setDraft({
      id: role.id,
      name: role.name,
      description: role.description,
      purpose: role.purpose,
      harness: role.harness,
      model: role.model,
      effort: role.effort,
      fallbackHarness: role.fallbackHarness,
      fallbackModel: role.fallbackModel,
      maxBudgetUsd: role.maxBudgetUsd,
      systemPrompt: role.systemPrompt,
    });
  };

  const handleDuplicate = async (role: ProjectRole) => {
    await api(`/api/projects/${project.id}/roles`, {
      method: "POST",
      body: JSON.stringify({
        name: `${role.name} (${tr("Copy", "복사")})`,
        description: role.description,
        purpose: role.purpose,
        harness: role.harness,
        model: role.model,
        effort: role.effort,
        fallbackHarness: role.fallbackHarness,
        fallbackModel: role.fallbackModel,
        maxBudgetUsd: role.maxBudgetUsd,
        systemPrompt: role.systemPrompt,
      }),
    });
    await onChanged();
    onNotice(tr(`Duplicated role "${role.name}"`, `역할 "${role.name}" 복제됨`));
  };

  const handleDelete = async (role: ProjectRole) => {
    await api(`/api/projects/${project.id}/roles/${role.id}`, { method: "DELETE" });
    if (draft?.id === role.id) setDraft(null);
    await onChanged();
    onNotice(tr(`Deleted role "${role.name}"`, `역할 "${role.name}" 삭제됨`));
  };

  const handleSeedDefaults = async () => {
    await api(`/api/projects/${project.id}/roles/seed-defaults`, {
      method: "POST",
      body: JSON.stringify({ replace: roles.length === 0 }),
    });
    await onChanged();
    onNotice(tr("Added 4 default roles", "기본 4종 역할을 추가했습니다"));
  };

  const handleSave = async () => {
    if (!draft || !draft.name.trim()) {
      setError(tr("Enter a role name.", "역할 이름을 입력하세요."));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (draft.id) {
        await api(`/api/projects/${project.id}/roles/${draft.id}`, {
          method: "PUT",
          body: JSON.stringify(draft),
        });
        onNotice(tr(`Saved role "${draft.name.trim()}"`, `역할 "${draft.name.trim()}" 저장됨`));
      } else {
        await api(`/api/projects/${project.id}/roles`, {
          method: "POST",
          body: JSON.stringify(draft),
        });
        onNotice(tr(`Added role "${draft.name.trim()}"`, `새 역할 "${draft.name.trim()}" 추가됨`));
      }
      setDraft(null);
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">
            {tr(
              `${project.name} · Roles & Model Assignments (${formatNumber(roles.length)})`,
              `${project.name} · 역할 및 모델 할당 (${formatNumber(roles.length)}종)`
            )}
          </h2>
          <p className="mt-0.5 text-[12.5px] text-ink-2">
            {tr(
              "Define roles for this project with assigned harness, model, and dedicated instructions. Applied immediately across auto-routing, sub-sessions, and pipeline stages.",
              "이 프로젝트에서 사용할 역할을 직접 정의하고 하네스·모델·전용 지침을 배정합니다. 자동 라우팅, 서브 세션 분기, 파이프라인 스테이지에 즉시 연동됩니다."
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => void onRefreshHarnesses()}
            className="btn-secondary inline-flex h-8.5 items-center gap-1.5 px-2.5 text-[12px]"
          >
            <RefreshCw className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
            {tr("Refresh Models", "모델 새로고침")}
          </button>
          <button
            onClick={() => void handleSeedDefaults()}
            className="btn-secondary inline-flex h-8.5 items-center gap-1.5 px-2.5 text-[12px]"
            title={tr("Add 4 standard role templates", "표준 4종 역할 템플릿 추가")}
          >
            <RotateCcw className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
            {tr("Add Defaults", "기본 역할 추가")}
          </button>
          <button
            onClick={startCreate}
            className="btn-primary inline-flex h-8.5 items-center gap-1.5 px-3 text-[12.5px]"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
            {tr("New Role", "새 역할 설계")}
          </button>
        </div>
      </div>

      {/* Role Create / Edit Panel */}
      {draft && (
        <div className="surface-card border-line-strong p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <h3 className="text-[14px] font-semibold text-ink">
              {draft.id ? tr("Edit Role", "역할 수정") : tr("New Project Role", "새 프로젝트 역할 설계")}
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

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[12.5px]">
            <div>
              <label className="mb-1 block text-[11.5px] text-ink-2">
                {tr("Role Name", "역할 이름")}
              </label>
              <input
                aria-label={tr("Role Name", "역할 이름")}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder={tr(
                  "e.g. Backend API Implementation / UI Audit",
                  "예: 백엔드 API 구현 / UI 감사"
                )}
                className="surface-input h-9 w-full px-3"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11.5px] text-ink-2">
                {tr("Linked Purpose (auto-routing match)", "연결 목적 (자동 라우팅 매칭)")}
              </label>
              <select
                aria-label={tr("Linked Purpose (auto-routing match)", "연결 목적 (자동 라우팅 매칭)")}
                value={draft.purpose}
                onChange={(e) => setDraft({ ...draft, purpose: e.target.value as TaskPurpose })}
                className="surface-input h-9 w-full px-2.5"
              >
                {PURPOSE_OPTIONS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {tr(p.en, p.ko)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[11.5px] text-ink-2">
                {tr("Summary", "역할 요약 설명")}
              </label>
              <input
                aria-label={tr("Summary", "역할 요약 설명")}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                placeholder={tr("Scope of responsibility for this role", "이 역할이 담당하는 책임 범위")}
                className="surface-input h-9 w-full px-3"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-[12.5px]">
            <div>
              <label className="mb-1 block text-[11.5px] text-ink-2">
                {tr("Primary Harness", "1차 하네스")}
              </label>
              <select
                aria-label={tr("Primary Harness", "1차 하네스")}
                value={draft.harness}
                onChange={(e) => {
                  const nextH = e.target.value as HarnessId;
                  setDraft({
                    ...draft,
                    harness: nextH,
                    model: pickDefaultModelForHarness(nextH, harnesses, draft.model),
                  });
                }}
                className="surface-input h-9 w-full px-2.5"
              >
                {ALL_HARNESSES.map((h) => (
                  <option key={h} value={h}>
                    {HARNESS_META[h].label}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-2">
              <label className="mb-1 block text-[11.5px] text-ink-2">
                {tr("Primary Model", "1차 할당 모델")}
              </label>
              <ModelSelect
                aria-label={tr("Primary Model", "1차 할당 모델")}
                harness={draft.harness}
                harnesses={harnesses}
                value={draft.model}
                onChange={(m) => setDraft({ ...draft, model: m })}
                className="h-9 w-full"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11.5px] text-ink-2">
                {tr("Reasoning Effort", "추론 강도 (Effort)")}
              </label>
              <select
                aria-label={tr("Reasoning Effort", "추론 강도 (Effort)")}
                value={draft.effort}
                onChange={(e) => setDraft({ ...draft, effort: e.target.value as EffortLevel })}
                className="surface-input h-9 w-full px-2.5"
              >
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
                <option value="xhigh">xhigh</option>
                <option value="max">max</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[11.5px] text-ink-2">
                {tr("Fallback Harness", "폴백 하네스")}
              </label>
              <select
                aria-label={tr("Fallback Harness", "폴백 하네스")}
                value={draft.fallbackHarness}
                onChange={(e) => {
                  const nextH = e.target.value as HarnessId;
                  setDraft({
                    ...draft,
                    fallbackHarness: nextH,
                    fallbackModel: pickDefaultModelForHarness(nextH, harnesses, draft.fallbackModel),
                  });
                }}
                className="surface-input h-9 w-full px-2.5"
              >
                {ALL_HARNESSES.map((h) => (
                  <option key={h} value={h}>
                    {HARNESS_META[h].label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[11.5px] text-ink-2">
                {tr("Max / Run (USD)", "1회 한도 (USD)")}
              </label>
              <input
                aria-label={tr("Max / Run (USD)", "1회 한도 (USD)")}
                type="number"
                step="0.25"
                min="0"
                value={draft.maxBudgetUsd || ""}
                placeholder={tr("None", "없음")}
                onChange={(e) => setDraft({ ...draft, maxBudgetUsd: Number(e.target.value || 0) })}
                className="surface-input h-9 w-full px-2.5 text-right font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-[12.5px]">
            <div>
              <label className="mb-1 block text-[11.5px] text-ink-2">
                {tr("Fallback Model", "폴백 모델")}
              </label>
              <ModelSelect
                aria-label={tr("Fallback Model", "폴백 모델")}
                harness={draft.fallbackHarness}
                harnesses={harnesses}
                value={draft.fallbackModel}
                onChange={(m) => setDraft({ ...draft, fallbackModel: m })}
                className="h-9 w-full"
              />
            </div>

            <div className="lg:col-span-2">
              <label className="mb-1 block text-[11.5px] text-ink-2">
                {tr(
                  "Role System Prompt (auto-injected when this role runs)",
                  "역할 전용 시스템 지침 (이 역할 실행 시 프롬프트에 자동 주입)"
                )}
              </label>
              <textarea
                aria-label={tr("Role System Prompt", "역할 전용 시스템 지침")}
                rows={2}
                value={draft.systemPrompt}
                onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })}
                placeholder={tr(
                  "e.g. Limit edits to server/ and always run unit tests after changes.",
                  "예: 수정 범위는 server/ 디렉터리로 제한하고 변경 후 반드시 단위 테스트를 실행하세요."
                )}
                className="surface-input w-full p-2.5 text-[12.5px]"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button onClick={() => setDraft(null)} className="btn-secondary h-9 px-3.5 text-[12.5px]">
              {tr("Cancel", "취소")}
            </button>
            <button
              disabled={saving || !draft.name.trim()}
              onClick={() => void handleSave()}
              className="btn-primary inline-flex h-9 items-center gap-1.5 px-4 text-[12.5px]"
            >
              <Save className="h-3.5 w-3.5" strokeWidth={1.5} />
              {saving ? tr("Saving...", "저장 중") : tr("Save Role", "역할 저장")}
            </button>
          </div>
        </div>
      )}

      {/* Roles Grid */}
      {roles.length === 0 ? (
        <div className="surface-card p-10 text-center space-y-2">
          <div className="text-[14px] font-medium text-ink">
            {tr("No project roles defined", "정의된 프로젝트 역할이 없습니다")}
          </div>
          <p className="text-[12.5px] text-ink-3">
            {isEn ? (
              <>
                Use <strong>New Role</strong> or <strong>Add Defaults</strong> above to configure agent roles for this project.
              </>
            ) : (
              <>
                우측 상단의 <strong>새 역할 설계</strong> 또는 <strong>기본 역할 추가</strong>로 이 프로젝트의 에이전트 역할을 구성하세요.
              </>
            )}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
          {roles.map((role) => {
            const prim = HARNESS_META[role.harness];
            const fb = HARNESS_META[role.fallbackHarness];
            return (
              <div key={role.id} className="surface-card flex flex-col justify-between p-4 space-y-3">
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[14px] font-semibold text-ink">{role.name}</h3>
                        <span className="rounded bg-raised px-2 py-0.5 font-mono text-[11px] text-ink-2">
                          {role.purpose}
                        </span>
                      </div>
                      {role.description && (
                        <p className="text-[12px] text-ink-2">{role.description}</p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        onClick={() => startEdit(role)}
                        className="btn-secondary flex h-7.5 w-7.5 items-center justify-center"
                        title={tr("Edit role", "역할 수정")}
                      >
                        <Pencil className="h-3.5 w-3.5 text-ink-2" strokeWidth={1.5} />
                      </button>
                      <button
                        onClick={() => void handleDuplicate(role)}
                        className="btn-secondary flex h-7.5 w-7.5 items-center justify-center"
                        title={tr("Duplicate role", "역할 복제")}
                      >
                        <Copy className="h-3.5 w-3.5 text-ink-2" strokeWidth={1.5} />
                      </button>
                      <button
                        onClick={() => void handleDelete(role)}
                        className="btn-secondary flex h-7.5 w-7.5 items-center justify-center hover:text-negative"
                        title={tr("Delete role", "역할 삭제")}
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                      </button>
                    </div>
                  </div>

                  {/* Assigned Model & Fallback Strip */}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-[11.5px] tabular-nums">
                    <span className="inline-flex items-center gap-1.5 text-ink">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: prim.dotColor }}
                      />
                      {prim.label} · <strong>{role.model || "-"}</strong>
                    </span>
                    <span className="text-ink-3">effort:{role.effort}</span>
                    <span className="text-ink-3">
                      {tr("fallback", "폴백")} {fb.short}:{role.fallbackModel || "-"}
                    </span>
                    <span className="ml-auto text-ink-2">
                      {role.maxBudgetUsd > 0
                        ? `${tr("cap", "한도")} ${formatUsdFixed(role.maxBudgetUsd)}`
                        : tr("no cap", "한도 없음")}
                    </span>
                  </div>

                  {role.systemPrompt && (
                    <div className="line-clamp-2 rounded-lg bg-deep px-3 py-2 text-[11.5px] text-ink-3">
                      {role.systemPrompt}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
