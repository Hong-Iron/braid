import { useEffect, useState } from "react";
import { Check, Copy, FolderGit2, RefreshCw } from "lucide-react";
import type {
  HarnessId,
  HarnessStatus,
  PipelinePreset,
  Project,
  ProjectRole,
  RouteDecision,
} from "../types";
import { api } from "../lib/api";
import { formatNumber, formatPercent, HARNESS_META } from "../lib/format";
import { ProjectRolesEditor } from "../components/ProjectRolesEditor";
import { PipelineBuilder } from "../components/PipelineBuilder";
import { RoutingMatrixCard } from "../components/RoutingMatrixCard";
import { useI18n } from "../lib/i18n";

const DEFAULT_SIM_PROMPT_EN = "Find and summarize the failure cause from a large build log";
const DEFAULT_SIM_PROMPT_KO = "대용량 빌드 로그에서 실패 원인을 찾아 요약해줘";

interface RoutingViewProps {
  project: Project | undefined;
  roles: ProjectRole[];
  harnesses: HarnessStatus[];
  pipelines: PipelinePreset[];
  onRefreshHarnesses: () => Promise<void>;
  onReloadProjectConfig: () => Promise<void>;
}

export function RoutingView({
  project,
  roles,
  harnesses,
  pipelines,
  onRefreshHarnesses,
  onReloadProjectConfig,
}: RoutingViewProps) {
  const { tr, lang } = useI18n();
  const [section, setSection] = useState<"roles" | "pipelines" | "global">("roles");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [simPrompt, setSimPrompt] = useState(() =>
    tr(DEFAULT_SIM_PROMPT_EN, DEFAULT_SIM_PROMPT_KO)
  );
  const [simResult, setSimResult] = useState<RouteDecision | null>(null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  useEffect(() => {
    setSimPrompt((prev) => {
      if (prev === DEFAULT_SIM_PROMPT_EN || prev === DEFAULT_SIM_PROMPT_KO) {
        return lang === "en" ? DEFAULT_SIM_PROMPT_EN : DEFAULT_SIM_PROMPT_KO;
      }
      return prev;
    });
  }, [lang]);

  const harnessCostBadge = (id: HarnessId): string => {
    if (id === "hermes") return tr("Local $0", "로컬 $0");
    if (id === "agy") return tr("Google quota", "Google 쿼터");
    if (id === "claude") return "Anthropic";
    return tr("OpenAI quota", "OpenAI 쿼터");
  };

  const projectPipelineCount = pipelines.filter((p) => project && p.projectId === project.id).length;

  const notify = (msg: string) => {
    setSavedNotice(msg);
    window.setTimeout(() => setSavedNotice(null), 2200);
  };

  const handleSimulate = async () => {
    const res = await api<RouteDecision>("/api/routing/preview", {
      method: "POST",
      body: JSON.stringify({
        prompt: simPrompt,
        projectId: project?.id,
        harness: "auto",
      }),
    });
    setSimResult(res);
  };

  const copyCommand = (cmd: string) => {
    navigator.clipboard?.writeText(cmd);
    setCopiedCmd(cmd);
    setTimeout(() => setCopiedCmd(null), 1500);
  };

  return (
    <div className="h-full overflow-y-auto p-6 space-y-6">
      {/* Header + Project Scope Pill + Section Tabs */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-[20px] font-semibold text-ink">
              {tr("Roles · Pipelines · Routing", "역할 · 파이프라인 · 모델 설계")}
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
              "Design per-project roles and multi-stage pipelines, and assign live models across 4 harnesses (Hermes · AGY · Claude · Codex).",
              "프로젝트별로 역할과 멀티 스테이지 파이프라인을 직접 설계하고 4개 하네스(Hermes · AGY · Claude · Codex)의 실시간 모델을 할당합니다."
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {savedNotice && (
            <span className="rounded-lg border border-accent/30 bg-card px-3 py-1.5 text-[12px] text-accent">
              {savedNotice}
            </span>
          )}
        </div>
      </div>

      {/* Sub-Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
        <div className="inline-flex rounded-lg border border-line bg-deep p-0.5 text-[12.5px]">
          {[
            {
              id: "roles" as const,
              label: tr(
                `Project Roles (${formatNumber(roles.length)})`,
                `프로젝트 역할 (${formatNumber(roles.length)})`
              ),
            },
            {
              id: "pipelines" as const,
              label: tr(
                `Pipeline Builder (${formatNumber(projectPipelineCount)} / ${formatNumber(pipelines.length)})`,
                `파이프라인 빌더 (${formatNumber(projectPipelineCount)} / ${formatNumber(pipelines.length)})`
              ),
            },
            { id: "global" as const, label: tr("Global Routing · Diagnostics", "전역 라우팅 · 하네스 진단") },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setSection(tab.id)}
              className={`h-8.5 rounded-md px-3.5 font-medium transition-colors duration-150 ${
                section === tab.id ? "bg-raised text-ink" : "text-ink-3 hover:text-ink"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {project && (
          <span className="truncate font-mono text-[11.5px] text-ink-3">{project.path}</span>
        )}
      </div>

      {/* Tab 1: Per-Project Roles Studio */}
      {section === "roles" && (
        <ProjectRolesEditor
          project={project}
          roles={roles}
          harnesses={harnesses}
          onRefreshHarnesses={onRefreshHarnesses}
          onChanged={onReloadProjectConfig}
          onNotice={notify}
        />
      )}

      {/* Tab 2: Per-Project Pipeline Builder */}
      {section === "pipelines" && (
        <PipelineBuilder
          project={project}
          roles={roles}
          pipelines={pipelines}
          harnesses={harnesses}
          onChanged={onReloadProjectConfig}
          onNotice={notify}
        />
      )}

      {/* Tab 3: Global Fallback Routing Matrix & Harness Doctor */}
      {section === "global" && (
        <div className="space-y-6">
          {/* Harness Doctor: 4 Engines */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-medium text-ink">
                {tr("Local Harness Diagnostics", "로컬 하네스 진단")}
              </h2>
              <button
                onClick={() => void onRefreshHarnesses()}
                className="btn-secondary inline-flex h-8 items-center gap-1.5 px-3 text-[12px]"
              >
                <RefreshCw className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                {tr("Re-check", "재진단")}
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
              {harnesses.map((h) => {
                const meta = HARNESS_META[h.id];
                return (
                  <div
                    key={h.id}
                    className="surface-card flex flex-col justify-between p-4 space-y-3"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 text-[14px] font-semibold text-ink">
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: h.installed ? meta.dotColor : "#71717a" }}
                          />
                          {h.name}
                        </span>
                        <span
                          className={`font-mono text-[11.5px] ${
                            h.installed ? "text-accent" : "text-ink-3"
                          }`}
                        >
                          {h.installed ? tr("Active", "활성") : tr("Not installed", "미설치")}
                        </span>
                      </div>

                      <div className="space-y-1 font-mono text-[11.5px] text-ink-3">
                        <div className="truncate">
                          {tr("Version", "버전")}: {h.version || "-"}
                        </div>
                        <div className="truncate">
                          {tr("Path", "경로")}: {h.binaryPath || tr("Not detected", "미감지")}
                        </div>
                        <div>
                          {tr("Model", "모델")}: <span className="text-ink">{h.activeModel || "-"}</span> ·{" "}
                          <span>{harnessCostBadge(h.id)}</span>
                        </div>
                        <div>
                          {tr("Detected models", "감지 모델")}:{" "}
                          <span className="tabular-nums text-ink-2">
                            {tr(
                              formatNumber(h.modelOptions?.length ?? h.models.length),
                              `${formatNumber(h.modelOptions?.length ?? h.models.length)}종`
                            )}
                          </span>
                        </div>
                      </div>

                      <ul className="space-y-1 pt-1 text-[12px] text-ink-2">
                        {h.strengths.map((s) => (
                          <li key={s}>· {s}</li>
                        ))}
                      </ul>
                    </div>

                    {!h.installed && h.installCommand && (
                      <div className="space-y-1.5 border-t border-line pt-3">
                        <div className="text-[11px] text-ink-3">
                          {tr("Install command", "설치 명령")}
                        </div>
                        <div className="flex items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 py-1.5">
                          <code className="flex-1 truncate font-mono text-[11px] text-ink">
                            {h.installCommand}
                          </code>
                          <button
                            onClick={() => copyCommand(h.installCommand!)}
                            className="text-ink-3 hover:text-ink"
                            title={
                              copiedCmd === h.installCommand
                                ? tr("Copied", "복사됨")
                                : tr("Copy command", "명령 복사")
                            }
                          >
                            {copiedCmd === h.installCommand ? (
                              <Check className="h-3.5 w-3.5 text-accent" strokeWidth={1.5} />
                            ) : (
                              <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* Project-Aware Route Simulator */}
          <section className="surface-card p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-medium text-ink">
                {tr("Route Simulator", "라우팅 시뮬레이터")}
              </h2>
              {project && (
                <span className="font-mono text-[11.5px] text-ink-3">
                  {tr(
                    `Order: ${project.name} roles first → global fallback`,
                    `기준: ${project.name} 역할 우선 → 전역 규칙 폴백`
                  )}
                </span>
              )}
            </div>
            <div className="flex gap-2">
              <input
                value={simPrompt}
                onChange={(e) => setSimPrompt(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void handleSimulate()}
                placeholder={tr("Enter a prompt", "프롬프트 입력")}
                className="surface-input h-9 flex-1 px-3 text-[13px]"
              />
              <button onClick={handleSimulate} className="btn-primary h-9 px-4 text-[13px]">
                {tr("Test", "테스트")}
              </button>
            </div>
            {simResult && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-4 py-3 text-[12.5px]">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2 text-ink">
                    <span>
                      {tr("Purpose", "목적")} <code className="text-ink-2">{simResult.purpose}</code>
                    </span>
                    {simResult.roleName && (
                      <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-[11px] text-ink-2">
                        {tr("Role", "역할")}: {simResult.roleName}
                      </span>
                    )}
                    <span>→</span>
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: HARNESS_META[simResult.harness].dotColor }}
                      />
                      {HARNESS_META[simResult.harness].label} / {simResult.model}
                    </span>
                    <span className="font-mono text-ink-3">({simResult.effort})</span>
                  </div>
                  <div className="text-[12px] text-ink-3">{simResult.reason}</div>
                </div>
                <span className="font-mono text-[13px] tabular-nums text-accent">
                  {tr("Est. savings", "절감")} {formatPercent(simResult.estimatedSavingsPct)}
                </span>
              </div>
            )}
          </section>

          {/* Global Purpose Routing Matrix */}
          <RoutingMatrixCard
            harnesses={harnesses}
            onRefreshHarnesses={onRefreshHarnesses}
            onNotice={notify}
            title={tr(
              "Global Purpose Routing Matrix (Default Fallback)",
              "전역 목적별 하네스 · 모델 배치표 (기본 폴백)"
            )}
            subtitle={tr(
              "Default global assignment rules used when no project role matches.",
              "프로젝트 역할에 매칭되는 항목이 없을 때 적용되는 전역 기본 배치 규칙입니다."
            )}
          />
        </div>
      )}
    </div>
  );
}
