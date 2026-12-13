import { useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Download,
  FolderGit2,
  FolderSync,
  GitFork,
  Globe,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import type {
  HarnessId,
  LocalDiscoveredSkill,
  Project,
  SharedSkill,
  SkillCategory,
} from "../types";
import { api } from "../lib/api";
import { ALL_HARNESSES, formatNumber, formatRelativeTime, HARNESS_META } from "../lib/format";
import { GraphifyExplorer } from "../components/GraphifyExplorer";
import { TrustPyramidPanel } from "../components/TrustPyramidPanel";
import { useI18n } from "../lib/i18n";

interface SkillsViewProps {
  project: Project | undefined;
  skills: SharedSkill[];
  onReloadSkills: () => Promise<void>;
}

const CATEGORY_LABEL: Record<SkillCategory, { en: string; ko: string }> = {
  "knowledge-graph": { en: "Knowledge Graph", ko: "지식 그래프" },
  "token-saving": { en: "Token Saving", ko: "토큰 절약" },
  "code-quality": { en: "Code Quality · YAGNI", ko: "코드 품질 · YAGNI" },
  workflow: { en: "Workflow · TDD", ko: "워크플로 · TDD" },
  design: { en: "UI · Design", ko: "UI · 디자인" },
  security: { en: "Security · Audit", ko: "보안 · 감사" },
  custom: { en: "Custom", ko: "커스텀" },
};

export function SkillsView({ project, skills, onReloadSkills }: SkillsViewProps) {
  const { isEn, tr } = useI18n();
  const [tab, setTab] = useState<"library" | "graphify" | "trust-pyramid" | "import">("library");
  const [notice, setNotice] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editInstructions, setEditInstructions] = useState<Record<string, string>>({});

  // Local skill discovery
  const [localSkills, setLocalSkills] = useState<LocalDiscoveredSkill[]>([]);
  const [loadingLocal, setLoadingLocal] = useState(false);

  // Create custom skill modal
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [newCategory, setNewCategory] = useState<SkillCategory>("custom");
  const [newDesc, setNewDesc] = useState("");
  const [newInstructions, setNewInstructions] = useState("");
  const [newHarnesses, setNewHarnesses] = useState<HarnessId[]>([
    "claude",
    "hermes",
    "agy",
    "codex",
  ]);

  const notify = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 2800);
  };

  const loadLocalSkills = async () => {
    setLoadingLocal(true);
    try {
      setLocalSkills(await api<LocalDiscoveredSkill[]>("/api/skills/local"));
    } finally {
      setLoadingLocal(false);
    }
  };

  useEffect(() => {
    if (tab === "import") {
      void loadLocalSkills();
    }
  }, [tab]);

  const activeCount = skills.filter((s) =>
    project ? Boolean(s.enabledForProject) : s.enabledGlobal
  ).length;

  const handleToggleProjectSkill = async (skill: SharedSkill, nextEnabled: boolean, mode?: string) => {
    if (!project) {
      await api(`/api/skills/${skill.id}`, {
        method: "PUT",
        body: JSON.stringify({
          enabledGlobal: nextEnabled,
          activeMode: mode ?? skill.activeMode,
        }),
      });
    } else {
      await api(`/api/projects/${encodeURIComponent(project.id)}/skills/${skill.id}`, {
        method: "PUT",
        body: JSON.stringify({
          enabled: nextEnabled,
          mode: mode ?? skill.projectMode ?? skill.activeMode,
        }),
      });
    }
    await onReloadSkills();
    const resolvedMode = mode ?? skill.projectMode ?? skill.activeMode;
    notify(
      nextEnabled
        ? tr(`${skill.name} enabled (${resolvedMode})`, `${skill.name} 활성화 (${resolvedMode})`)
        : tr(`${skill.name} disabled`, `${skill.name} 비활성화`)
    );
  };

  const handleSync = async (scope: "project" | "global" | "both", skillIds?: string[]) => {
    setSyncing(true);
    try {
      const res = await api<{ syncedCount: number; writtenFiles: string[]; errors: string[] }>(
        "/api/skills/sync",
        {
          method: "POST",
          body: JSON.stringify({
            projectId: project?.id,
            scope,
            skillIds,
          }),
        }
      );
      await onReloadSkills();
      notify(
        tr(
          `Synced ${formatNumber(res.syncedCount)} skills to ${formatNumber(res.writtenFiles.length)} SKILL.md files`,
          `${formatNumber(res.syncedCount)}개 스킬 → ${formatNumber(res.writtenFiles.length)}개 SKILL.md 파일 동기화 완료`
        )
      );
    } finally {
      setSyncing(false);
    }
  };

  const handleSaveInstructions = async (skill: SharedSkill) => {
    const body = editInstructions[skill.id];
    if (body === undefined) return;
    await api(`/api/skills/${skill.id}`, {
      method: "PUT",
      body: JSON.stringify({ instructions: body }),
    });
    await onReloadSkills();
    notify(tr(`Saved instructions for "${skill.name}"`, `"${skill.name}" 지침 저장됨`));
  };

  const handleDeleteSkill = async (skill: SharedSkill) => {
    await api(`/api/skills/${skill.id}`, { method: "DELETE" });
    await onReloadSkills();
    notify(tr(`Deleted skill "${skill.name}"`, `스킬 "${skill.name}" 삭제됨`));
  };

  const handleCreateCustomSkill = async () => {
    if (!newName.trim() || !newInstructions.trim()) return;
    await api("/api/skills", {
      method: "POST",
      body: JSON.stringify({
        name: newName,
        slug: newSlug || undefined,
        category: newCategory,
        description: newDesc,
        instructions: newInstructions,
        harnesses: newHarnesses,
        enabledGlobal: false,
      }),
    });
    setNewName("");
    setNewSlug("");
    setNewDesc("");
    setNewInstructions("");
    setShowCreate(false);
    await onReloadSkills();
    notify(tr("Custom shared skill created", "커스텀 공유 스킬이 등록되었습니다"));
  };

  const handleImportLocal = async (item: LocalDiscoveredSkill) => {
    await api("/api/skills/import-local", {
      method: "POST",
      body: JSON.stringify({ filePath: item.filePath }),
    });
    await Promise.all([onReloadSkills(), loadLocalSkills()]);
    notify(
      tr(
        `Imported local skill "${item.name}" to the 4-harness hub`,
        `로컬 스킬 "${item.name}"을 4개 하네스 공유 허브로 가져왔습니다`
      )
    );
  };

  return (
    <div className="h-full overflow-y-auto p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-[20px] font-semibold text-ink">
              {tr(
                "Shared Skills · Graphify · Trust Pyramid",
                "공유 스킬 · Graphify · 신뢰 피라미드 검증"
              )}
            </h1>
            {project && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-card px-2.5 py-1 font-mono text-[11.5px] text-ink-2">
                <FolderGit2 className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                {project.name}
              </span>
            )}
          </div>
          <p className="text-[13px] text-ink-2">
            {tr(
              "Manage Graphify, Ponytail, Caveman, and Superpowers shared skills alongside the 4-stage Trust Pyramid (Arch Lint · Feature Map · PBT · TLA+ Formal Verification).",
              "Graphify, Ponytail, Caveman, Superpowers 공유 스킬과 4단계 신뢰 피라미드(아키텍처 린트 · Feature Map · PBT · TLA+ 정형 검증)를 한곳에서 관리합니다."
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {notice && (
            <span className="rounded-lg border border-accent/30 bg-card px-3 py-1.5 text-[12px] text-accent">
              {notice}
            </span>
          )}
          <button
            type="button"
            disabled={syncing || !project}
            onClick={() => void handleSync("project")}
            className="btn-secondary inline-flex h-8.5 items-center gap-1.5 px-3 text-[12px]"
            title={tr(
              "Write active skills as SKILL.md into project .claude/skills and .agents/skills",
              "활성 스킬을 프로젝트 .claude/skills 및 .agents/skills 에 SKILL.md로 저장"
            )}
          >
            <FolderSync className="h-3.5 w-3.5 text-ink-2" strokeWidth={1.5} />
            {tr("Sync Project SKILL.md", "프로젝트 SKILL.md 동기화")}
          </button>
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSync("both")}
            className="btn-primary inline-flex h-8.5 items-center gap-1.5 px-3 text-[12px]"
            title={tr(
              "Sync active skills to project and all 4 global harness skill directories",
              "활성 스킬을 프로젝트 + 4개 하네스 전역 스킬 디렉터리에 동시 동기화"
            )}
          >
            <Globe className="h-3.5 w-3.5" strokeWidth={1.5} />
            {syncing
              ? tr("Syncing…", "동기화 중")
              : tr("Share to All 4 Harnesses", "4개 하네스 전체 공유")}
          </button>
        </div>
      </div>

      {/* Sub-Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
        <div className="inline-flex flex-wrap rounded-lg border border-line bg-deep p-0.5 text-[12.5px]">
          {[
            {
              id: "library" as const,
              label: tr(
                `Built-In & Shared (${formatNumber(activeCount)} / ${formatNumber(skills.length)})`,
                `내장 · 공유 스킬 (${formatNumber(activeCount)} / ${formatNumber(skills.length)})`
              ),
            },
            {
              id: "graphify" as const,
              label: tr("Graphify Knowledge Graph", "Graphify 지식 그래프"),
            },
            {
              id: "trust-pyramid" as const,
              label: tr("Trust Pyramid · Verification", "신뢰 피라미드 · 검증"),
            },
            {
              id: "import" as const,
              label: tr("Import Local Skills", "로컬 스킬 가져오기"),
            },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`h-8.5 rounded-md px-3.5 font-medium transition-colors duration-150 ${
                tab === item.id ? "bg-raised text-ink" : "text-ink-3 hover:text-ink"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {tab === "library" && (
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="btn-secondary inline-flex h-8.5 items-center gap-1.5 px-3 text-[12px]"
          >
            <Plus className="h-3.5 w-3.5 text-ink-2" strokeWidth={1.5} />
            {tr("Add Custom Skill", "커스텀 스킬 추가")}
          </button>
        )}
      </div>

      {/* Tab 1: Built-In & Shared Skills Library */}
      {tab === "library" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {skills.map((skill) => {
            const isEnabled = project ? Boolean(skill.enabledForProject) : skill.enabledGlobal;
            const currentMode = (project ? skill.projectMode : skill.activeMode) || skill.activeMode;
            const isExpanded = expandedId === skill.id;
            const draftInst = editInstructions[skill.id] ?? skill.instructions;

            return (
              <div
                key={skill.id}
                className={`surface-card flex flex-col justify-between p-4 space-y-3 transition-colors duration-150 ${
                  isEnabled ? "border-line-strong" : ""
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            isEnabled ? "bg-accent" : "bg-ink-3/40"
                          }`}
                        />
                        <h3 className="text-[14px] font-semibold text-ink">{skill.name}</h3>
                        <code className="rounded bg-raised px-1.5 py-0.5 font-mono text-[11px] text-ink-2">
                          {skill.slashCommand}
                        </code>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-3">
                        <span>
                          {CATEGORY_LABEL[skill.category]
                            ? tr(
                                CATEGORY_LABEL[skill.category].en,
                                CATEGORY_LABEL[skill.category].ko
                              )
                            : skill.category}
                        </span>
                        {skill.inspiration && (
                          <span className="font-mono">· {skill.inspiration}</span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleToggleProjectSkill(skill, !isEnabled, currentMode)}
                      className={`h-8 shrink-0 rounded-lg border px-3 text-[12px] font-medium transition-colors duration-150 ${
                        isEnabled
                          ? "border-accent/40 bg-accent/15 text-accent"
                          : "border-line bg-canvas text-ink-2 hover:border-line-strong hover:text-ink"
                      }`}
                    >
                      {isEnabled ? tr("Active", "활성") : tr("Inactive", "비활성")}
                    </button>
                  </div>

                  <p className="text-[12.5px] leading-relaxed text-ink-2">{skill.description}</p>

                  {/* Modes + Shared Harness Strip */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-3 py-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {skill.modes.length > 1 ? (
                        skill.modes.map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => void handleToggleProjectSkill(skill, true, m)}
                            className={`rounded px-2 py-0.5 font-mono text-[11px] transition-colors duration-150 ${
                              currentMode === m && isEnabled
                                ? "bg-raised text-ink border border-line-strong"
                                : "text-ink-3 hover:text-ink"
                            }`}
                          >
                            {m}
                          </button>
                        ))
                      ) : (
                        <span className="font-mono text-[11px] text-ink-3">mode: {currentMode}</span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 font-mono text-[10.5px] text-ink-3">
                      {skill.harnesses.map((h) => (
                        <span key={h} className="inline-flex items-center gap-1">
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: HARNESS_META[h].dotColor }}
                          />
                          {HARNESS_META[h].short}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Footer Controls */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setExpandedId(isExpanded ? null : skill.id);
                      if (!isExpanded) {
                        setEditInstructions((prev) => ({
                          ...prev,
                          [skill.id]: prev[skill.id] ?? skill.instructions,
                        }));
                      }
                    }}
                    className="inline-flex items-center gap-1 text-[12px] text-ink-2 hover:text-ink"
                  >
                    {isExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                    )}
                    {tr("View · Edit Instructions", "지침 보기 · 편집")}
                  </button>

                  <div className="flex items-center gap-1.5">
                    {skill.lastSyncedAt && (
                      <span className="font-mono text-[10.5px] text-ink-3">
                        {tr(
                          `Synced ${formatRelativeTime(skill.lastSyncedAt)}`,
                          `동기화 ${formatRelativeTime(skill.lastSyncedAt)}`
                        )}
                      </span>
                    )}
                    {skill.slug === "graphify" && (
                      <button
                        type="button"
                        onClick={() => setTab("graphify")}
                        className="btn-secondary inline-flex h-7.5 items-center gap-1 px-2.5 text-[11.5px]"
                      >
                        <GitFork className="h-3 w-3 text-ink-2" strokeWidth={1.5} />
                        {tr("Open Graph", "그래프 열기")}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={syncing}
                      onClick={() => void handleSync(project ? "both" : "global", [skill.id])}
                      className="btn-secondary h-7.5 px-2.5 text-[11.5px]"
                    >
                      {tr("Sync", "동기화")}
                    </button>
                    {!skill.builtIn && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteSkill(skill)}
                        className="btn-secondary flex h-7.5 w-7.5 items-center justify-center hover:text-negative"
                        title={tr("Delete custom skill", "커스텀 스킬 삭제")}
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                      </button>
                    )}
                  </div>
                </div>

                {isExpanded && (
                  <div className="space-y-2 border-t border-line pt-3">
                    <textarea
                      rows={7}
                      value={draftInst}
                      onChange={(e) =>
                        setEditInstructions((prev) => ({ ...prev, [skill.id]: e.target.value }))
                      }
                      className="surface-input w-full p-3 font-mono text-[11.5px] leading-relaxed"
                    />
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => void handleSaveInstructions(skill)}
                        className="btn-primary inline-flex h-8 items-center gap-1.5 px-3 text-[12px]"
                      >
                        <Save className="h-3.5 w-3.5" strokeWidth={1.5} />
                        {tr("Save Instructions", "지침 저장")}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Tab 2: Built-In Graphify Explorer */}
      {tab === "graphify" && <GraphifyExplorer project={project} onNotice={notify} />}

      {/* Tab 3: Trust Pyramid & 4-Stage Harness Engineering Verification */}
      {tab === "trust-pyramid" && <TrustPyramidPanel project={project} />}

      {/* Tab 4: Local Disk Skill Importer */}
      {tab === "import" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold text-ink">
                {tr("Import Local Skills", "로컬 설치 스킬 가져오기")}
              </h2>
              <p className="mt-0.5 text-[12.5px] text-ink-2">
                {isEn ? (
                  <>
                    Import existing <code className="font-mono">SKILL.md</code> files detected in{" "}
                    <code className="font-mono">~/.claude/skills</code>,{" "}
                    <code className="font-mono">~/.hermes/skills</code>,{" "}
                    <code className="font-mono">~/.gemini/antigravity/skills</code>, and{" "}
                    <code className="font-mono">~/.codex/skills</code> into the 4-harness shared
                    pool.
                  </>
                ) : (
                  <>
                    <code className="font-mono">~/.claude/skills</code>,{" "}
                    <code className="font-mono">~/.hermes/skills</code>,{" "}
                    <code className="font-mono">~/.gemini/antigravity/skills</code>,{" "}
                    <code className="font-mono">~/.codex/skills</code>에서 감지된 기존{" "}
                    <code className="font-mono">SKILL.md</code>를 4개 하네스 공유 풀로 가져옵니다.
                  </>
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadLocalSkills()}
              className="btn-secondary inline-flex h-8.5 items-center gap-1.5 px-3 text-[12px]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-ink-3 ${loadingLocal ? "animate-spin" : ""}`}
                strokeWidth={1.5}
              />
              {tr("Rescan", "다시 스캔")}
            </button>
          </div>

          {loadingLocal ? (
            <div className="surface-card p-10 text-center text-[13px] text-ink-3">
              {tr(
                "Scanning local skill directories across all 4 harnesses…",
                "로컬 4개 하네스 스킬 디렉터리를 스캔하는 중"
              )}
            </div>
          ) : localSkills.length === 0 ? (
            <div className="surface-card p-10 text-center text-[13px] text-ink-3">
              {tr(
                "No additional local SKILL.md files found",
                "추가로 감지된 로컬 SKILL.md 파일이 없습니다"
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {localSkills.map((item) => {
                const meta = HARNESS_META[item.harness];
                return (
                  <div
                    key={item.filePath}
                    className="surface-card flex items-start justify-between gap-3 p-4"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: meta.dotColor }}
                        />
                        <span className="truncate text-[13.5px] font-medium text-ink">
                          {item.name}
                        </span>
                        <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-[10.5px] text-ink-2">
                          {meta.label}
                        </span>
                      </div>
                      {item.description && (
                        <p className="line-clamp-2 text-[12px] text-ink-2">{item.description}</p>
                      )}
                      <div className="truncate font-mono text-[10.5px] text-ink-3">
                        {item.filePath}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={item.alreadyImported}
                      onClick={() => void handleImportLocal(item)}
                      className={`inline-flex h-8 shrink-0 items-center gap-1 px-2.5 text-[11.5px] ${
                        item.alreadyImported ? "btn-secondary opacity-50" : "btn-primary"
                      }`}
                    >
                      <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
                      {item.alreadyImported
                        ? tr("Imported", "등록됨")
                        : tr("Import & Share", "공유 가져오기")}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Create Custom Shared Skill Modal */}
      {showCreate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          onClick={() => setShowCreate(false)}
        >
          <div
            className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-line-strong bg-card p-5 space-y-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-ink">
                {tr("New 4-Harness Shared Skill", "새 4-하네스 공유 스킬 작성")}
              </h2>
              <button onClick={() => setShowCreate(false)} className="text-ink-3 hover:text-ink">
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            <div className="space-y-3 text-[13px]">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[12px] text-ink-2">
                    {tr("Skill Name", "스킬 이름")}
                  </label>
                  <input
                    aria-label={tr("Skill Name", "스킬 이름")}
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder={tr("e.g. PR Diff Reviewer", "예: PR Diff 리뷰어")}
                    className="surface-input h-9 w-full px-3"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] text-ink-2">
                    {tr("Slash Slug (ASCII)", "슬래시 슬러그 (영문)")}
                  </label>
                  <input
                    aria-label={tr("Slash Slug (ASCII)", "슬래시 슬러그 (영문)")}
                    value={newSlug}
                    onChange={(e) => setNewSlug(e.target.value)}
                    placeholder="pr-diff-reviewer"
                    className="surface-input h-9 w-full px-3 font-mono text-[12px]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[12px] text-ink-2">
                    {tr("Category", "카테고리")}
                  </label>
                  <select
                    aria-label={tr("Category", "카테고리")}
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value as SkillCategory)}
                    className="surface-input h-9 w-full px-2.5"
                  >
                    {(
                      Object.entries(CATEGORY_LABEL) as Array<
                        [SkillCategory, { en: string; ko: string }]
                      >
                    ).map(([k, v]) => (
                      <option key={k} value={k}>
                        {tr(v.en, v.ko)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[12px] text-ink-2">
                    {tr("Target Harnesses", "적용 하네스")}
                  </label>
                  <div className="flex flex-wrap gap-1.5 pt-1.5">
                    {ALL_HARNESSES.map((h) => {
                      const on = newHarnesses.includes(h);
                      return (
                        <button
                          key={h}
                          type="button"
                          onClick={() =>
                            setNewHarnesses((prev) =>
                              prev.includes(h) ? prev.filter((x) => x !== h) : [...prev, h]
                            )
                          }
                          className={`rounded border px-2 py-0.5 text-[11px] ${
                            on
                              ? "border-line-strong bg-raised text-ink"
                              : "border-line bg-canvas text-ink-3"
                          }`}
                        >
                          {HARNESS_META[h].label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[12px] text-ink-2">
                  {tr("Summary", "요약 설명")}
                </label>
                <input
                  aria-label={tr("Summary", "요약 설명")}
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder={tr(
                    "What this skill does and when to apply it",
                    "이 스킬이 수행하는 역할과 적용 시점"
                  )}
                  className="surface-input h-9 w-full px-3"
                />
              </div>

              <div>
                <label className="mb-1 block text-[12px] text-ink-2">
                  {tr("Skill Instructions (Markdown)", "스킬 지침 (Markdown)")}
                </label>
                <textarea
                  aria-label={tr("Skill Instructions (Markdown)", "스킬 지침 (Markdown)")}
                  rows={6}
                  value={newInstructions}
                  onChange={(e) => setNewInstructions(e.target.value)}
                  placeholder={tr(
                    "## Rules\n- Avoid unnecessary abstractions\n- Run tests for every changed file",
                    "## 규칙\n- 불필요한 추상화 금지\n- 변경 파일마다 테스트 확인"
                  )}
                  className="surface-input w-full p-3 font-mono text-[12px]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="btn-secondary h-9 px-3.5 text-[13px]"
              >
                {tr("Cancel", "취소")}
              </button>
              <button
                type="button"
                disabled={!newName.trim() || !newInstructions.trim()}
                onClick={() => void handleCreateCustomSkill()}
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
