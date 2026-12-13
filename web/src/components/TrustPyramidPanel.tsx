import { useEffect, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  FileCode2,
  GitBranch,
  Layers,
  Map as MapIcon,
  Play,
  RefreshCw,
  ShieldCheck,
  Terminal,
  XCircle,
} from "lucide-react";
import type {
  Project,
  StateMachineDiagram,
  TrustPyramidSnapshot,
} from "../types";
import { api } from "../lib/api";
import { formatDuration, formatNumber, formatRelativeTime } from "../lib/format";
import { useFileViewer } from "./FileViewerModal";
import { useI18n } from "../lib/i18n";

interface TrustPyramidPanelProps {
  project: Project | undefined;
}

function StateMachineSvg({ diagram }: { diagram: StateMachineDiagram }) {
  const nodeMap = new Map(diagram.nodes.map((n) => [n.id, n]));

  const nodeStroke = (kind: StateMachineDiagram["nodes"][number]["kind"]) => {
    if (kind === "active") return "var(--accent)";
    if (kind === "error") return "var(--negative)";
    if (kind === "terminal") return "var(--accent)";
    return "var(--border-strong)";
  };

  const edgeGeoms = diagram.edges.flatMap((edge, idx) => {
    const from = nodeMap.get(edge.from);
    const to = nodeMap.get(edge.to);
    if (!from || !to) return [];

    const hasReverse = diagram.edges.some(
      (e) => e.from === edge.to && e.to === edge.from
    );
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;

    const startX = from.x + ux * 64;
    const startY = from.y + uy * 26;
    const endX = to.x - ux * 68;
    const endY = to.y - uy * 28;

    const curveOffset = hasReverse ? 34 : 0;
    const nx = -uy;
    const ny = ux;
    const cx = (startX + endX) / 2 + nx * curveOffset;
    const cy = (startY + endY) / 2 + ny * curveOffset;

    const labelX = (startX + 2 * cx + endX) / 4;
    const labelY = (startY + 2 * cy + endY) / 4 + (hasReverse && ny > 0 ? 7 : -5);

    return [{ key: `${edge.from}-${edge.to}-${idx}`, edge, startX, startY, cx, cy, endX, endY, labelX, labelY }];
  });

  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-deep p-3">
      <svg
        viewBox="0 0 760 265"
        className="h-[250px] w-full min-w-[640px]"
        role="img"
        aria-label={diagram.title}
      >
        <defs>
          <marker
            id={`arrow-${diagram.id}`}
            markerWidth="8"
            markerHeight="8"
            refX="7"
            refY="4"
            orient="auto"
          >
            <path d="M 0 1 L 7 4 L 0 7 z" fill="var(--text-muted)" />
          </marker>
        </defs>

        {/* Layer 1: Directed transition paths */}
        {edgeGeoms.map((g) => (
          <path
            key={`path-${g.key}`}
            d={`M ${g.startX} ${g.startY} Q ${g.cx} ${g.cy} ${g.endX} ${g.endY}`}
            fill="none"
            stroke="var(--text-muted)"
            strokeWidth="1.25"
            strokeOpacity="0.65"
            markerEnd={`url(#arrow-${diagram.id})`}
          />
        ))}

        {/* Layer 2: State nodes */}
        {diagram.nodes.map((node) => (
          <g key={node.id} transform={`translate(${node.x - 66}, ${node.y - 24})`}>
            <rect
              width="132"
              height="48"
              rx="8"
              fill="var(--bg-card)"
              stroke={nodeStroke(node.kind)}
              strokeWidth={node.kind === "active" || node.kind === "error" ? "1.6" : "1.1"}
            />
            <text
              x="66"
              y="20"
              textAnchor="middle"
              fontSize="11.5"
              fontWeight="600"
              fill="var(--text-primary)"
            >
              {node.label}
            </text>
            <text
              x="66"
              y="36"
              textAnchor="middle"
              fontSize="9.5"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              fill="var(--text-muted)"
            >
              {node.sublabel}
            </text>
          </g>
        ))}

        {/* Layer 3: Edge labels rendered above nodes so pills never clip */}
        {edgeGeoms.map((g) => {
          const pillW = Math.min(156, g.edge.label.length * 6.2 + 16);
          return (
            <g key={`lbl-${g.key}`}>
              <rect
                x={g.labelX - pillW / 2}
                y={g.labelY - 10}
                width={pillW}
                height={16}
                rx={4}
                fill="var(--bg-card)"
                fillOpacity="0.96"
                stroke="var(--border-subtle)"
                strokeWidth="0.75"
              />
              <text
                x={g.labelX}
                y={g.labelY + 1}
                textAnchor="middle"
                fontSize="9.5"
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                fill="var(--text-secondary)"
              >
                {g.edge.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function TrustPyramidPanel({ project }: TrustPyramidPanelProps) {
  const { isEn, tr } = useI18n();
  const [snapshot, setSnapshot] = useState<TrustPyramidSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [scaffolding, setScaffolding] = useState(false);
  const [activeStage, setActiveStage] = useState<"all" | 1 | 2 | 3 | 4>("all");
  const [selectedDiagramId, setSelectedDiagramId] = useState<string>("thread-subsession");
  const [showMermaid, setShowMermaid] = useState(false);
  const [showTlaSpec, setShowTlaSpec] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { openFile } = useFileViewer();

  const loadSnapshot = async () => {
    if (!project) return;
    setLoading(true);
    setError(null);
    try {
      const data = await api<TrustPyramidSnapshot>(
        `/api/projects/${encodeURIComponent(project.id)}/trust-pyramid`
      );
      setSnapshot(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSnapshot();
  }, [project?.id]);

  const handleRunVerification = async (includeCoreTests = false) => {
    if (!project) return;
    setVerifying(true);
    setError(null);
    try {
      const data = await api<TrustPyramidSnapshot>(
        `/api/projects/${encodeURIComponent(project.id)}/trust-pyramid/verify`,
        {
          method: "POST",
          body: JSON.stringify({
            runDynamicTests: true,
            includeCoreTests,
          }),
        }
      );
      setSnapshot(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setVerifying(false);
    }
  };

  const handleScaffoldFeatureMap = async () => {
    if (!project) return;
    setScaffolding(true);
    setError(null);
    try {
      const data = await api<TrustPyramidSnapshot>(
        `/api/projects/${encodeURIComponent(project.id)}/feature-map/scaffold`,
        { method: "POST" }
      );
      setSnapshot(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScaffolding(false);
    }
  };

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(cmd);
      window.setTimeout(() => setCopiedCmd(null), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  if (!project) {
    return (
      <div className="surface-card p-6 text-[13px] text-ink-2">
        {tr(
          "Select a project from the header or sidebar to run the 4-stage Trust Pyramid verification.",
          "상단 또는 사이드바에서 프로젝트를 선택하면 4단계 신뢰 피라미드 검증을 실행할 수 있습니다."
        )}
      </div>
    );
  }

  if (loading && !snapshot) {
    return (
      <div className="surface-card p-8 text-center text-[13px] text-ink-2">
        {tr(
          "Analyzing Arch Lint · Feature Map · TLA+ model checking…",
          "아키텍처 린트 · Feature Map · TLA+ 모델 체킹 분석 중..."
        )}
      </div>
    );
  }

  if (error) {
    return (
      <div className="surface-card border-negative/40 p-5 text-[13px] text-negative">
        {tr(
          `Failed to load verification data: ${error}`,
          `검증 데이터를 불러오는 중 오류가 발생했습니다: ${error}`
        )}
      </div>
    );
  }

  if (!snapshot) return null;

  const selectedDiagram =
    snapshot.formal.stateMachines.find((d) => d.id === selectedDiagramId) ??
    snapshot.formal.stateMachines[0];

  const showStage = (stageNum: 1 | 2 | 3 | 4) =>
    activeStage === "all" || activeStage === stageNum;

  return (
    <div className="space-y-5">
      {/* Header Scorecard */}
      <div className="surface-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck className="h-4.5 w-4.5 text-accent" strokeWidth={1.6} />
              <h2 className="text-[15.5px] font-semibold text-ink">
                {tr(
                  "Trust Pyramid · 4-Stage Harness Verification Center",
                  "신뢰 피라미드 · 4단계 하네스 엔지니어링 검증 센터"
                )}
              </h2>
              <span
                className={`shrink-0 whitespace-nowrap rounded-md border px-2 py-0.5 font-mono text-[11px] tabular-nums ${
                  snapshot.overallPassed
                    ? "border-accent/35 bg-deep text-accent"
                    : "border-line-strong bg-deep text-ink-2"
                }`}
              >
                {formatNumber(snapshot.scorePct)}% ·{" "}
                {snapshot.overallPassed ? "4/4 PASS" : tr("Check Needed", "검증 필요")}
              </span>
            </div>
            <p className="text-[12.5px] text-ink-2">
              {tr(
                "Structurally guarantees agent quality without relying on prompts: 1) Deterministic Arch Lint → 2) Feature Map & Unified CLI → 3) PBT & Runtime Evidence Loop → 4) TLA+ Concurrency Model Checking & State Machines.",
                "프롬프트 지시에 의존하지 않고 1) 결정론적 아키텍처·린트 → 2) Feature Map·단일 CLI → 3) PBT·런타임 증거 루프 → 4) TLA+ 동시성 모델 체킹·상태 시각화로 에이전트 품질을 구조적으로 보장합니다."
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={loading || verifying}
              onClick={() => void loadSnapshot()}
              className="btn-secondary inline-flex h-8.5 shrink-0 whitespace-nowrap items-center gap-1.5 px-3 text-[12px]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                strokeWidth={1.5}
              />
              {tr("Refresh", "새로고침")}
            </button>
            <button
              type="button"
              disabled={verifying}
              onClick={() => void handleRunVerification(false)}
              className="btn-primary inline-flex h-8.5 shrink-0 whitespace-nowrap items-center gap-1.5 px-3.5 text-[12px]"
            >
              <Play className="h-3.5 w-3.5" strokeWidth={1.6} />
              {verifying
                ? tr("Running 4-Stage Verification…", "4단계 검증 실행 중")
                : tr("Run Full 4-Stage Verification (incl. PBT)", "전체 4단계 검증 실행 (PBT 포함)")}
            </button>
          </div>
        </div>

        {/* 4-Stage Pyramid Cards */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          {snapshot.stages.map((st) => {
            const isSelected = activeStage === st.stage;
            return (
              <button
                key={st.stage}
                type="button"
                onClick={() =>
                  setActiveStage((prev) => (prev === st.stage ? "all" : st.stage))
                }
                className={`rounded-lg border p-3.5 text-left transition-colors ${
                  isSelected
                    ? "border-accent bg-raised"
                    : "border-line bg-deep hover:border-line-strong"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-medium text-ink-3">
                    STAGE {st.stage}
                  </span>
                  <span
                    className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10.5px] ${
                      st.passed ? "text-accent" : "text-ink-3"
                    }`}
                  >
                    {st.passed ? (
                      <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.7} />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 text-negative" strokeWidth={1.7} />
                    )}
                    {st.passed ? "PASS" : "CHECK"}
                  </span>
                </div>
                <div className="mt-1.5 text-[13px] font-semibold text-ink">{st.title}</div>
                <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-ink-3">
                  {st.subtitle}
                </p>
                <div className="mt-2.5 border-t border-line pt-2 font-mono text-[11px] text-ink-2 tabular-nums">
                  {st.metricLabel}
                </div>
              </button>
            );
          })}
        </div>

        {activeStage !== "all" && (
          <div className="flex items-center justify-between rounded-lg border border-line bg-deep px-3 py-1.5 text-[12px] text-ink-2">
            <span>
              {tr(
                `Filtering Stage ${activeStage} details`,
                `Stage ${activeStage} 상세 보기 필터 적용 중`
              )}
            </span>
            <button
              type="button"
              onClick={() => setActiveStage("all")}
              className="text-accent hover:underline"
            >
              {tr("Show All 4 Stages", "전체 4단계 모두 보기")}
            </button>
          </div>
        )}
      </div>

      {/* STAGE 1: Deterministic Architecture & Agent-Remediation Lint */}
      {showStage(1) && (
        <section className="surface-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-ink-2" strokeWidth={1.6} />
              <h3 className="text-[14px] font-semibold text-ink">
                {tr(
                  "Stage 1 · Deterministic Architecture Boundaries & Remediation Lint",
                  "1단계 · 결정론적 아키텍처 경계 & 에이전트 자가수정 린트"
                )}
              </h3>
            </div>
            <div className="flex items-center gap-3 font-mono text-[11.5px] text-ink-2 tabular-nums">
              <span>
                {tr(
                  `Scanned ${formatNumber(snapshot.archLint.scannedFiles)} files`,
                  `스캔 파일 ${formatNumber(snapshot.archLint.scannedFiles)}개`
                )}
              </span>
              <span>
                {tr(
                  `Elapsed ${formatNumber(snapshot.archLint.durationMs)}ms`,
                  `소요 ${formatNumber(snapshot.archLint.durationMs)}ms`
                )}
              </span>
              <span className={snapshot.archLint.passed ? "text-accent" : "text-negative"}>
                {tr(
                  `${formatNumber(snapshot.archLint.errorCount)} violations`,
                  `위반 ${formatNumber(snapshot.archLint.errorCount)}건`
                )}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {snapshot.archLint.rules.map((rule) => (
              <div
                key={rule.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-line bg-deep px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <div className="font-mono text-[11.5px] text-ink-2">{rule.id}</div>
                  <div className="mt-0.5 text-[12px] text-ink-3">{rule.title}</div>
                </div>
                <span
                  className={`shrink-0 whitespace-nowrap rounded-md border px-2 py-0.5 font-mono text-[11px] tabular-nums ${
                    rule.passed
                      ? "border-accent/30 bg-card text-accent"
                      : "border-negative/40 bg-card text-negative"
                  }`}
                >
                  {rule.passed
                    ? tr("0 violations", "0 위반")
                    : tr(`${formatNumber(rule.violations)} violations`, `${formatNumber(rule.violations)}건`)}
                </span>
              </div>
            ))}
          </div>

          {snapshot.archLint.violations.length > 0 ? (
            <div className="space-y-2">
              <div className="text-[12px] font-medium text-negative">
                {tr(
                  "Detected Violations (with Agent Remediation Guides)",
                  "감지된 위반 항목 (에이전트 자가수정 지침 포함)"
                )}
              </div>
              {snapshot.archLint.violations.slice(0, 20).map((v, i) => (
                <div
                  key={`${v.ruleId}-${v.file}-${v.line}-${i}`}
                  className="rounded-lg border border-negative/30 bg-deep p-3 text-[12px] space-y-1"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11.5px]">
                    <span className="text-negative">{v.ruleId}</span>
                    <button
                      type="button"
                      onClick={() =>
                        openFile({ path: v.file, line: v.line, projectId: project.id })
                      }
                      className="text-accent hover:underline"
                      title={tr(`Open ${v.file}:${v.line}`, `${v.file}:${v.line} 열기`)}
                    >
                      {v.file}:{formatNumber(v.line)}
                    </button>
                  </div>
                  <div className="text-ink">{v.message}</div>
                  <div className="rounded bg-card px-2.5 py-1.5 text-[11.5px] text-ink-2">
                    <span className="font-medium text-accent">{tr("Fix: ", "해결 방법: ")}</span>
                    {v.remediation}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-2 rounded-lg border border-accent/25 bg-deep px-3.5 py-2.5 text-[12.5px] text-ink-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.6} />
              <span>
                {tr(
                  "100% compliant with all layer boundaries (web/server/adapters/components/lib), no explicit any, no escape comments, security, and 6-theme token rules.",
                  "모든 계층 경계(web/server/adapters/components/lib), 명시적 any 금지, 도피 주석 차단, 보안 및 6종 테마 토큰 규칙을 100% 준수합니다."
                )}
              </span>
            </div>
          )}
        </section>
      )}

      {/* STAGE 2: Feature Map & Standard CLI */}
      {showStage(2) && (
        <section className="surface-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <MapIcon className="h-4 w-4 text-ink-2" strokeWidth={1.6} />
              <h3 className="text-[14px] font-semibold text-ink">
                {tr(
                  "Stage 2 · Feature Map Context Guide & Standard Verification CLI",
                  "2단계 · Feature Map 컨텍스트 지도 & 표준 검증 CLI"
                )}
              </h3>
            </div>
            <div className="flex items-center gap-2">
              {snapshot.featureMap.exists ? (
                <span className="font-mono text-[11.5px] text-ink-2 tabular-nums">
                  {tr(
                    `${formatNumber(snapshot.featureMap.features.length)} features · paths verified `,
                    `기능 ${formatNumber(snapshot.featureMap.features.length)}개 · 경로 검증 `
                  )}
                  <strong
                    className={
                      snapshot.featureMap.passed ? "text-accent" : "text-negative"
                    }
                  >
                    {formatNumber(snapshot.featureMap.verifiedPaths)} /{" "}
                    {formatNumber(snapshot.featureMap.totalPathsChecked)}
                  </strong>
                </span>
              ) : (
                <button
                  type="button"
                  disabled={scaffolding}
                  onClick={() => void handleScaffoldFeatureMap()}
                  className="btn-primary inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1.5 px-3 text-[12px]"
                >
                  <FileCode2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                  {scaffolding
                    ? tr("Generating…", "생성 중")
                    : tr("Auto-Generate docs/feature-map.yaml", "docs/feature-map.yaml 자동 생성")}
                </button>
              )}
            </div>
          </div>

          {snapshot.featureMap.missingPaths.length > 0 && (
            <div className="rounded-lg border border-negative/35 bg-deep p-3 text-[12px] space-y-1">
              <div className="font-medium text-negative">
                {tr(
                  `Feature Map Path Drift Detected (${formatNumber(snapshot.featureMap.missingPaths.length)})`,
                  `Feature Map 경로 드리프트 감지 (${formatNumber(snapshot.featureMap.missingPaths.length)}건)`
                )}
              </div>
              {snapshot.featureMap.missingPaths.map((m) => (
                <div key={`${m.featureId}-${m.path}`} className="font-mono text-[11.5px] text-ink-2">
                  [{m.featureId}] {tr("Missing path", "누락 경로")}: {m.path}
                </div>
              ))}
            </div>
          )}

          {snapshot.featureMap.features.length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-line">
              <table className="w-full text-left text-[12px]">
                <thead className="border-b border-line bg-deep text-[11px] text-ink-3">
                  <tr>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">
                      {tr("Feature", "기능")}
                    </th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">
                      {tr("Entry Component", "진입 컴포넌트")}
                    </th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">
                      {tr("Core Services", "핵심 서비스")}
                    </th>
                    <th className="px-3 py-2 font-medium text-right whitespace-nowrap">
                      {tr("APIs", "API 수")}
                    </th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">
                      {tr("Key State Transitions", "주요 상태 전이")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {snapshot.featureMap.features.map((feat) => (
                    <tr key={feat.id} className="hover:bg-deep/60">
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="font-medium text-ink">{feat.name}</div>
                        <div className="font-mono text-[10.5px] text-ink-3">
                          {feat.id}
                          {feat.shortcut ? ` · ${feat.shortcut}` : ""}
                        </div>
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-ink-2 whitespace-nowrap">
                        {feat.entryComponent ? (
                          <button
                            type="button"
                            onClick={() =>
                              openFile({ path: feat.entryComponent, projectId: project.id })
                            }
                            className="text-ink-2 hover:text-accent hover:underline"
                            title={tr(`Open ${feat.entryComponent}`, `${feat.entryComponent} 열기`)}
                          >
                            {feat.entryComponent}
                          </button>
                        ) : (
                          "-"
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-ink-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5">
                          {feat.coreServices.slice(0, 2).map((svc, idx) => (
                            <span key={svc} className="inline-flex items-center gap-1">
                              {idx > 0 && <span>,</span>}
                              <button
                                type="button"
                                onClick={() => openFile({ path: svc, projectId: project.id })}
                                className="hover:text-accent hover:underline"
                                title={tr(`Open ${svc}`, `${svc} 열기`)}
                              >
                                {svc}
                              </button>
                            </span>
                          ))}
                          {feat.coreServices.length > 2 && (
                            <span>+{formatNumber(feat.coreServices.length - 2)}</span>
                          )}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-[11px] text-ink-2 tabular-nums whitespace-nowrap">
                        {formatNumber(feat.apiEndpoints.length)}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-ink-3 whitespace-nowrap">
                        {feat.keyStates[0] ?? "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Reusable Standard CLI Commands */}
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-ink-2">
              <Terminal className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.6} />
              {tr("Shared Standard CLI Commands for Agents", "에이전트 공용 표준 CLI 명령어")}
            </div>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {snapshot.featureMap.cliCommands.map((item) => (
                <div
                  key={item.command}
                  className="flex items-center justify-between gap-2 rounded-lg border border-line bg-deep px-3 py-2"
                >
                  <div className="min-w-0">
                    <code className="block truncate font-mono text-[11.5px] text-ink">
                      {item.command}
                    </code>
                    <div className="mt-0.5 truncate text-[11px] text-ink-3">
                      {item.description}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyCommand(item.command)}
                    className="btn-secondary inline-flex h-7 w-7 shrink-0 items-center justify-center p-0"
                    title={tr("Copy command", "명령어 복사")}
                  >
                    {copiedCmd === item.command ? (
                      <Check className="h-3.5 w-3.5 text-accent" strokeWidth={1.7} />
                    ) : (
                      <Copy className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                    )}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* STAGE 3: Runtime Verification Evidence & fast-check PBT */}
      {showStage(3) && (
        <section className="surface-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-ink-2" strokeWidth={1.6} />
              <h3 className="text-[14px] font-semibold text-ink">
                {tr(
                  "Stage 3 · Autonomous Runtime Evidence Bundle & fast-check PBT",
                  "3단계 · 자율 런타임 검증 증거 번들 & fast-check 속성 기반 테스트 (PBT)"
                )}
              </h3>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={verifying}
                onClick={() => void handleRunVerification(true)}
                className="btn-secondary inline-flex h-7.5 shrink-0 whitespace-nowrap items-center gap-1.5 px-2.5 text-[11.5px]"
              >
                <Play className="h-3 w-3" strokeWidth={1.6} />
                {verifying
                  ? tr("Running…", "실행 중")
                  : tr("Refresh PBT + Integration Evidence", "PBT + 통합 테스트 전체 증거 갱신")}
              </button>
            </div>
          </div>

          {snapshot.evidence ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-deep px-3.5 py-2 font-mono text-[11.5px] text-ink-2">
                <button
                  type="button"
                  onClick={() =>
                    openFile({ path: snapshot.evidence!.reportPath, projectId: project.id })
                  }
                  className="truncate text-left hover:text-accent hover:underline"
                  title={tr("Open VERIFICATION_REPORT.md", "VERIFICATION_REPORT.md 열기")}
                >
                  {tr("Evidence report", "증거 리포트")}: {snapshot.evidence.reportPath}
                </button>
                <span className="shrink-0 whitespace-nowrap tabular-nums text-ink-3">
                  {formatRelativeTime(snapshot.evidence.generatedAt)} · {tr("Total", "총")}{" "}
                  {formatDuration(snapshot.evidence.totalDurationMs)}
                </span>
              </div>

              <div className="divide-y divide-line overflow-hidden rounded-lg border border-line">
                {snapshot.evidence.checks.map((ch) => (
                  <div
                    key={ch.id}
                    className="flex flex-wrap items-center justify-between gap-3 bg-card px-3.5 py-2.5 text-[12px]"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-deep px-1.5 py-0.5 font-mono text-[10.5px] text-ink-3">
                          Stage {ch.stage}
                        </span>
                        <span className="font-medium text-ink">{ch.name}</span>
                        <code className="font-mono text-[11px] text-ink-3">{ch.command}</code>
                      </div>
                      <div className="text-[11.5px] text-ink-2">{ch.summary}</div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2.5 font-mono text-[11px] tabular-nums">
                      <span className="text-ink-3">
                        {ch.durationMs > 0 ? formatDuration(ch.durationMs) : "<1ms"}
                      </span>
                      <span
                        className={`rounded border px-2 py-0.5 ${
                          ch.passed
                            ? "border-accent/35 bg-deep text-accent"
                            : "border-negative/35 bg-deep text-negative"
                        }`}
                      >
                        {ch.passed ? "PASS" : "FAIL"}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-line bg-deep p-4 text-[12.5px] text-ink-2">
              {isEn ? (
                <>
                  No verification evidence bundle (
                  <code className="font-mono">.braid/evidence/latest.json</code>) recorded yet.
                  Click <strong>Run Full 4-Stage Verification</strong> above or run{" "}
                  <code className="font-mono">npm run verify</code> in your terminal to capture
                  fast-check PBT (1,350+ randomized cases) and integration test evidence.
                </>
              ) : (
                <>
                  아직 기록된 검증 증거 번들(
                  <code className="font-mono">.braid/evidence/latest.json</code>)이 없습니다.
                  상단 <strong>전체 4단계 검증 실행</strong>을 누르거나 터미널에서{" "}
                  <code className="font-mono">npm run verify</code>를 실행하면 fast-check
                  PBT(1,350+ 무작위 케이스)와 통합 테스트 증거가 자동 저장됩니다.
                </>
              )}
            </div>
          )}
        </section>
      )}

      {/* STAGE 4: Formal Verification (TLA+ Model Checking + Math Proofs + State Machine Visualizations) */}
      {showStage(4) && (
        <section className="surface-card p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <GitBranch className="h-4 w-4 text-ink-2" strokeWidth={1.6} />
              <h3 className="text-[14px] font-semibold text-ink">
                {tr(
                  "Stage 4 · Core Domain Formal Verification (TLA+ Model Checking · Math Invariants · State Machines)",
                  "4단계 · 핵심 도메인 정형 검증 (TLA+ 모델 체킹 · 수학적 불변식 · 상태 머신 시각화)"
                )}
              </h3>
            </div>
            <div className="flex flex-wrap items-center gap-3 font-mono text-[11.5px] text-ink-2 tabular-nums">
              <span>
                {tr(
                  `States ${formatNumber(snapshot.formal.totalStatesExplored)}`,
                  `탐색 상태 ${formatNumber(snapshot.formal.totalStatesExplored)}`
                )}
              </span>
              <span>
                {tr(
                  `Transitions ${formatNumber(snapshot.formal.totalTransitionsChecked)}`,
                  `검증 전이 ${formatNumber(snapshot.formal.totalTransitionsChecked)}`
                )}
              </span>
              <span
                className={
                  snapshot.formal.totalDeadlocks === 0 ? "text-accent" : "text-negative"
                }
              >
                {tr(
                  `Deadlocks ${formatNumber(snapshot.formal.totalDeadlocks)}`,
                  `데드락 ${formatNumber(snapshot.formal.totalDeadlocks)}건`
                )}
              </span>
            </div>
          </div>

          {/* Interactive State Machine Visualizer */}
          {selectedDiagram && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex flex-wrap rounded-lg border border-line bg-deep p-0.5 text-[12px]">
                  {snapshot.formal.stateMachines.map((sm) => (
                    <button
                      key={sm.id}
                      type="button"
                      onClick={() => setSelectedDiagramId(sm.id)}
                      className={`rounded-md px-2.5 py-1 transition-colors ${
                        selectedDiagram.id === sm.id
                          ? "bg-raised font-medium text-ink"
                          : "text-ink-3 hover:text-ink"
                      }`}
                    >
                      {sm.id === "thread-subsession"
                        ? tr("Thread · Subsession", "스레드 · 서브세션")
                        : sm.id === "rolling-renewal"
                          ? tr("5-Hour Rolling Scheduler", "5시간 롤링 스케줄러")
                          : tr("Relay Pipeline", "릴레이 파이프라인")}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => setShowMermaid((v) => !v)}
                  className="btn-secondary inline-flex h-7.5 shrink-0 whitespace-nowrap items-center gap-1.5 px-2.5 text-[11.5px]"
                >
                  <Code2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                  {showMermaid
                    ? tr("View SVG Diagram", "SVG 다이어그램 보기")
                    : tr("View Mermaid Source", "Mermaid 원본 보기")}
                </button>
              </div>

              <div className="flex flex-wrap items-baseline justify-between gap-2 text-[12px]">
                <span className="font-medium text-ink">{selectedDiagram.title}</span>
                <button
                  type="button"
                  onClick={() =>
                    openFile({ path: selectedDiagram.sourceFile, projectId: project.id })
                  }
                  className="font-mono text-[11px] text-ink-3 hover:text-accent hover:underline"
                  title={tr(
                    `Open ${selectedDiagram.sourceFile}`,
                    `${selectedDiagram.sourceFile} 열기`
                  )}
                >
                  {selectedDiagram.sourceFile}
                </button>
              </div>
              <p className="text-[12px] text-ink-3">{selectedDiagram.description}</p>

              {showMermaid ? (
                <pre className="overflow-x-auto rounded-lg border border-line bg-deep p-3.5 font-mono text-[11.5px] leading-relaxed text-ink-2">
                  {selectedDiagram.mermaid}
                </pre>
              ) : (
                <StateMachineSvg diagram={selectedDiagram} />
              )}
            </div>
          )}

          {/* TLA+ Bounded Model Checking Results */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            {snapshot.formal.models.map((m) => (
              <div
                key={m.id}
                className="rounded-lg border border-line bg-deep p-3.5 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-ink">{m.name}</div>
                    <button
                      type="button"
                      onClick={() => openFile({ path: m.targetFile, projectId: project.id })}
                      className="mt-0.5 block font-mono text-[10.5px] text-ink-3 hover:text-accent hover:underline"
                      title={tr(`Open ${m.targetFile}`, `${m.targetFile} 열기`)}
                    >
                      {m.targetFile}
                    </button>
                  </div>
                  <span
                    className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 font-mono text-[10.5px] ${
                      m.passed
                        ? "border-accent/35 bg-card text-accent"
                        : "border-negative/35 bg-card text-negative"
                    }`}
                  >
                    {m.passed ? "VERIFIED" : "COUNTEREXAMPLE"}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-1.5 rounded-md border border-line bg-card px-2 py-1.5 text-center font-mono text-[11px] tabular-nums">
                  <div>
                    <div className="text-[10px] text-ink-3">{tr("States", "상태")}</div>
                    <div className="font-semibold text-ink">
                      {formatNumber(m.statesExplored)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-ink-3">{tr("Transitions", "전이")}</div>
                    <div className="font-semibold text-ink">
                      {formatNumber(m.transitionsChecked)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-ink-3">{tr("Deadlocks", "데드락")}</div>
                    <div
                      className={`font-semibold ${
                        m.deadlocksFound === 0 ? "text-accent" : "text-negative"
                      }`}
                    >
                      {formatNumber(m.deadlocksFound)}
                    </div>
                  </div>
                </div>

                <div className="space-y-1">
                  {m.invariants.map((inv) => (
                    <div
                      key={inv.name}
                      className="flex items-start gap-1.5 text-[11.5px] text-ink-2"
                    >
                      <CheckCircle2
                        className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                          inv.passed ? "text-accent" : "text-negative"
                        }`}
                        strokeWidth={1.7}
                      />
                      <div>
                        <span className="font-mono text-[11px] text-ink">{inv.name}</span>
                        <span className="text-ink-3"> — {inv.description}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* Lean-style Mathematical Domain Invariant Proofs */}
          <div className="space-y-2">
            <div className="text-[12px] font-medium text-ink-2">
              {tr(
                "Core Numeric · Quota · Scheduler Mathematical Invariant Proofs",
                "핵심 수치 · 쿼터 · 스케줄러 수학적 불변 조건 검증"
              )}
            </div>
            <div className="divide-y divide-line overflow-hidden rounded-lg border border-line">
              {snapshot.formal.mathProofs.map((proof) => (
                <div
                  key={proof.id}
                  className="flex flex-wrap items-center justify-between gap-3 bg-deep px-3.5 py-2.5"
                >
                  <div className="min-w-0 space-y-0.5">
                    <code className="block overflow-x-auto font-mono text-[11.5px] text-ink">
                      {proof.theorem}
                    </code>
                    <div className="text-[11.5px] text-ink-3">{proof.description}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
                    <span className="text-ink-3">
                      {formatNumber(proof.casesChecked)} cases
                    </span>
                    <span className={proof.passed ? "text-accent" : "text-negative"}>
                      {proof.passed ? "PROVED" : "FAILED"}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Expandable TLA+ Spec Source */}
          {snapshot.formal.specSource && (
            <div className="rounded-lg border border-line bg-deep">
              <button
                type="button"
                onClick={() => setShowTlaSpec((v) => !v)}
                className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-[12px] font-medium text-ink-2 hover:text-ink"
              >
                <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px]">
                  {showTlaSpec ? (
                    <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.6} />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.6} />
                  )}
                  {tr(
                    "View docs/formal/BraidConcurrency.tla Source",
                    "docs/formal/BraidConcurrency.tla 원문 보기"
                  )}
                </span>
                <span className="font-mono text-[11px] text-ink-3">
                  {tr("TLA+ / TLC compatible", "TLA+ / TLC 호환")}
                </span>
              </button>
              {showTlaSpec && (
                <pre className="max-h-[340px] overflow-auto border-t border-line p-3.5 font-mono text-[11px] leading-relaxed text-ink-2">
                  {snapshot.formal.specSource}
                </pre>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
