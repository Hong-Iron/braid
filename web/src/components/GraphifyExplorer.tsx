import { useEffect, useMemo, useState } from "react";
import { Check, Copy, FileCode2, GitFork, RefreshCw } from "lucide-react";
import type { CodeGraphNode, CodeGraphSnapshot, Project } from "../types";
import { api } from "../lib/api";
import { formatNumber, formatPercent, formatRelativeTime, formatTokens } from "../lib/format";
import { MarkdownView } from "./MarkdownView";
import { useFileViewer } from "./FileViewerModal";
import { useI18n } from "../lib/i18n";

interface GraphifyExplorerProps {
  project: Project | undefined;
  onNotice: (msg: string) => void;
}

const CLUSTER_COLORS = ["#4cc38a", "#5b9cf6", "#d99b52", "#9aa0a6", "#7cb39b", "#8a9cb8"];

export function GraphifyExplorer({ project, onNotice }: GraphifyExplorerProps) {
  const { isEn, tr } = useI18n();
  const [graph, setGraph] = useState<CodeGraphSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [building, setBuilding] = useState(false);
  const [clusterFilter, setClusterFilter] = useState<string>("all");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [copiedReport, setCopiedReport] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const { openFile } = useFileViewer();

  const loadGraph = async () => {
    if (!project) return;
    setLoading(true);
    try {
      const snap = await api<CodeGraphSnapshot>(
        `/api/projects/${encodeURIComponent(project.id)}/graphify`
      );
      setGraph(snap);
      if (snap.hubs[0]) setSelectedNodeId(snap.hubs[0].id);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setClusterFilter("all");
    void loadGraph();
  }, [project?.id]);

  const handleRebuild = async () => {
    if (!project) return;
    setBuilding(true);
    try {
      const snap = await api<CodeGraphSnapshot>(
        `/api/projects/${encodeURIComponent(project.id)}/graphify/build`,
        { method: "POST" }
      );
      setGraph(snap);
      if (snap.hubs[0]) setSelectedNodeId(snap.hubs[0].id);
      onNotice(
        tr(
          `Graphify knowledge graph updated (${formatNumber(snap.stats.fileCount)} files · ${formatNumber(snap.stats.edgeCount)} dependencies)`,
          `Graphify 지식 그래프 갱신됨 (${formatNumber(snap.stats.fileCount)}개 파일 · ${formatNumber(snap.stats.edgeCount)}개 의존성)`
        )
      );
    } finally {
      setBuilding(false);
    }
  };

  const copyReport = () => {
    if (!graph?.reportMarkdown) return;
    navigator.clipboard?.writeText(graph.reportMarkdown);
    setCopiedReport(true);
    setTimeout(() => setCopiedReport(false), 1500);
  };

  const clusterColorMap = useMemo(() => {
    const map = new Map<string, string>();
    (graph?.clusters ?? []).forEach((c, idx) => {
      map.set(c.name, CLUSTER_COLORS[idx % CLUSTER_COLORS.length]);
    });
    return map;
  }, [graph?.clusters]);

  // Compute deterministic calm cluster-ring layout for up to 48 top nodes
  const layout = useMemo(() => {
    if (!graph) {
      return {
        positions: new Map<string, { x: number; y: number; r: number }>(),
        visibleNodes: [] as CodeGraphNode[],
        visibleEdges: [] as Array<{ source: string; target: string }>,
      };
    }

    const filtered =
      clusterFilter === "all"
        ? graph.nodes.slice(0, 48)
        : graph.nodes.filter((n) => n.cluster === clusterFilter).slice(0, 48);

    const visibleIds = new Set(filtered.map((n) => n.id));
    const visibleEdges = graph.edges.filter(
      (e) => visibleIds.has(e.source) && visibleIds.has(e.target)
    );

    const byCluster = new Map<string, CodeGraphNode[]>();
    for (const n of filtered) {
      const arr = byCluster.get(n.cluster) ?? [];
      arr.push(n);
      byCluster.set(n.cluster, arr);
    }
    const clusters = Array.from(byCluster.entries());

    const width = 760;
    const height = 430;
    const cx = width / 2;
    const cy = height / 2;
    const positions = new Map<string, { x: number; y: number; r: number }>();

    if (clusters.length === 1) {
      const list = clusters[0][1];
      list.forEach((n, idx) => {
        const ring = idx === 0 ? 0 : idx <= 8 ? 1 : 2;
        const radius = ring === 0 ? 0 : ring === 1 ? 115 : 185;
        const countInRing = ring === 0 ? 1 : ring === 1 ? Math.min(8, list.length - 1) : Math.max(1, list.length - 9);
        const posInRing = ring === 1 ? idx - 1 : idx - 9;
        const angle = (posInRing / countInRing) * Math.PI * 2 - Math.PI / 2;
        const r = Math.min(13, 5 + Math.round(Math.sqrt(n.inDegree + n.outDegree) * 2.2));
        positions.set(n.id, {
          x: cx + Math.cos(angle) * radius * 1.45,
          y: cy + Math.sin(angle) * radius * 0.92,
          r,
        });
      });
    } else {
      clusters.forEach(([, list], cIdx) => {
        const cAngle = (cIdx / clusters.length) * Math.PI * 2 - Math.PI / 2;
        const groupCx = cx + Math.cos(cAngle) * 255;
        const groupCy = cy + Math.sin(cAngle) * 148;
        list.forEach((n, idx) => {
          const localR = idx === 0 ? 0 : 42 + Math.floor((idx - 1) / 6) * 32;
          const localAngle = ((idx - 1) / Math.max(1, Math.min(6, list.length - 1))) * Math.PI * 2;
          const r = Math.min(11.5, 4.5 + Math.round(Math.sqrt(n.inDegree + n.outDegree) * 1.9));
          positions.set(n.id, {
            x: Math.max(44, Math.min(width - 44, groupCx + Math.cos(localAngle) * localR * 1.15)),
            y: Math.max(32, Math.min(height - 32, groupCy + Math.sin(localAngle) * localR * 0.85)),
            r,
          });
        });
      });
    }

    return { positions, visibleNodes: filtered, visibleEdges };
  }, [graph, clusterFilter]);

  if (!project) {
    return (
      <div className="surface-card p-8 text-center text-[13px] text-ink-3">
        {tr("Select a project from the sidebar first.", "사이드바에서 프로젝트를 먼저 선택하세요.")}
      </div>
    );
  }

  const selectedNode = graph?.nodes.find((n) => n.id === selectedNodeId) ?? null;
  const incoming = selectedNode
    ? (graph?.edges ?? []).filter((e) => e.target === selectedNode.id).map((e) => e.source)
    : [];
  const outgoing = selectedNode
    ? (graph?.edges ?? []).filter((e) => e.source === selectedNode.id).map((e) => e.target)
    : [];

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">
            {tr(
              `${project.name} · Graphify Local Codebase Knowledge Graph`,
              `${project.name} · Graphify 로컬 코드베이스 지식 그래프`
            )}
          </h2>
          <p className="mt-0.5 text-[12.5px] text-ink-2">
            {isEn ? (
              <>
                Parses project modules, symbols, and dependencies locally with zero external tools,
                writing <code className="font-mono text-ink">.braid/graphify/GRAPH_REPORT.md</code>{" "}
                shared across all 4 harnesses.
              </>
            ) : (
              <>
                외부 도구 없이 프로젝트의 모듈·심볼·의존성을 로컬 파싱해{" "}
                <code className="font-mono text-ink">.braid/graphify/GRAPH_REPORT.md</code>로
                저장하고 4개 하네스에 공유합니다.
              </>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={copyReport}
            disabled={!graph}
            className="btn-secondary inline-flex h-8.5 items-center gap-1.5 px-3 text-[12px]"
          >
            {copiedReport ? (
              <Check className="h-3.5 w-3.5 text-accent" strokeWidth={1.5} />
            ) : (
              <Copy className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
            )}
            {copiedReport ? tr("Copied", "복사됨") : tr("Copy Report", "리포트 복사")}
          </button>
          <button
            type="button"
            onClick={() => void handleRebuild()}
            disabled={building}
            className="btn-primary inline-flex h-8.5 items-center gap-1.5 px-3.5 text-[12.5px]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${building ? "animate-spin" : ""}`} strokeWidth={1.5} />
            {building ? tr("Building Graph…", "그래프 구축 중") : tr("Rebuild Graph", "그래프 재구축")}
          </button>
        </div>
      </div>

      {loading && !graph ? (
        <div className="surface-card p-10 text-center text-[13px] text-ink-3">
          {tr("Analyzing codebase knowledge graph…", "코드베이스 지식 그래프를 분석하는 중")}
        </div>
      ) : graph ? (
        <>
          {/* 4 KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="surface-card p-4">
              <div className="text-[12px] text-ink-3">{tr("Indexed Files", "인덱싱 파일")}</div>
              <div className="mt-1.5 font-mono text-[22px] font-medium leading-none tabular-nums text-ink">
                {formatNumber(graph.stats.fileCount)}
              </div>
              <div className="mt-1.5 font-mono text-[11px] text-ink-3">
                {tr(
                  `${formatNumber(graph.stats.clusterCount)} clusters`,
                  `클러스터 ${formatNumber(graph.stats.clusterCount)}개`
                )}
              </div>
            </div>
            <div className="surface-card p-4">
              <div className="text-[12px] text-ink-3">{tr("Dependency Edges", "의존성 엣지")}</div>
              <div className="mt-1.5 font-mono text-[22px] font-medium leading-none tabular-nums text-ink">
                {formatNumber(graph.stats.edgeCount)}
              </div>
              <div className="mt-1.5 font-mono text-[11px] text-ink-3">
                {tr("Local import/require resolution", "로컬 import/require 해석")}
              </div>
            </div>
            <div className="surface-card p-4">
              <div className="text-[12px] text-ink-3">{tr("Extracted Symbols", "추출 심볼")}</div>
              <div className="mt-1.5 font-mono text-[22px] font-medium leading-none tabular-nums text-ink">
                {formatNumber(graph.stats.symbolCount)}
              </div>
              <div className="mt-1.5 font-mono text-[11px] text-ink-3">
                {tr("Functions · Classes · Types", "함수 · 클래스 · 타입")}
              </div>
            </div>
            <div className="surface-card p-4">
              <div className="text-[12px] text-ink-3">
                {tr("Exploration Token Savings", "탐색 토큰 절감")}
              </div>
              <div className="mt-1.5 font-mono text-[22px] font-medium leading-none tabular-nums text-accent">
                {formatPercent(graph.stats.tokenReductionPct)}
              </div>
              <div className="mt-1.5 font-mono text-[11px] tabular-nums text-ink-3">
                {formatTokens(graph.stats.estimatedFullRepoTokens)} →{" "}
                {formatTokens(graph.stats.compactReportTokens)} tok
              </div>
            </div>
          </div>

          {/* Cluster Filter Bar */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setClusterFilter("all")}
              className={`h-7.5 rounded-lg border px-2.5 text-[11.5px] font-medium transition-colors duration-150 ${
                clusterFilter === "all"
                  ? "border-line-strong bg-raised text-ink"
                  : "border-line bg-card text-ink-2 hover:text-ink"
              }`}
            >
              {tr(
                `All (${formatNumber(graph.nodes.length)})`,
                `전체 (${formatNumber(graph.nodes.length)})`
              )}
            </button>
            {graph.clusters.slice(0, 10).map((c) => (
              <button
                key={c.name}
                type="button"
                onClick={() => setClusterFilter(c.name)}
                className={`inline-flex h-7.5 items-center gap-1.5 rounded-lg border px-2.5 font-mono text-[11px] transition-colors duration-150 ${
                  clusterFilter === c.name
                    ? "border-line-strong bg-raised text-ink"
                    : "border-line bg-card text-ink-2 hover:text-ink"
                }`}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: clusterColorMap.get(c.name) || "#85858b" }}
                />
                {c.name} ({formatNumber(c.fileCount)})
              </button>
            ))}
            <span className="ml-auto font-mono text-[11px] text-ink-3">
              {tr(
                `Updated ${formatRelativeTime(graph.generatedAt)}`,
                `갱신 ${formatRelativeTime(graph.generatedAt)}`
              )}
            </span>
          </div>

          {/* Interactive SVG Graph + Selected Node Inspector */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 surface-card overflow-hidden">
              <div className="flex items-center justify-between border-b border-line px-4 py-2.5 text-[12px]">
                <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                  <GitFork className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                  {tr(
                    `Module Dependency Map (Top ${formatNumber(layout.visibleNodes.length)} nodes · click to trace)`,
                    `모듈 의존성 맵 (상위 ${formatNumber(layout.visibleNodes.length)}개 노드 · 클릭해 연결 추적)`
                  )}
                </span>
                <span className="font-mono text-[11px] text-ink-3">
                  {tr(
                    `${formatNumber(layout.visibleEdges.length)} edges`,
                    `엣지 ${formatNumber(layout.visibleEdges.length)}개`
                  )}
                </span>
              </div>

              <div className="bg-canvas p-2">
                <svg
                  viewBox="0 0 760 430"
                  className="h-[380px] w-full select-none"
                  role="img"
                  aria-label={tr(
                    "Graphify module dependency knowledge graph",
                    "Graphify 모듈 의존성 지식 그래프"
                  )}
                >
                  {/* Dependency edges */}
                  {layout.visibleEdges.map((e) => {
                    const p1 = layout.positions.get(e.source);
                    const p2 = layout.positions.get(e.target);
                    if (!p1 || !p2) return null;
                    const highlighted =
                      selectedNodeId && (e.source === selectedNodeId || e.target === selectedNodeId);
                    return (
                      <line
                        key={`${e.source}->${e.target}`}
                        x1={p1.x}
                        y1={p1.y}
                        x2={p2.x}
                        y2={p2.y}
                        stroke={highlighted ? "var(--accent-color)" : "var(--border-strong)"}
                        strokeOpacity={highlighted ? 0.85 : 0.35}
                        strokeWidth={highlighted ? 1.6 : 0.9}
                      />
                    );
                  })}

                  {/* Module nodes */}
                  {layout.visibleNodes.map((n, idx) => {
                    const pos = layout.positions.get(n.id);
                    if (!pos) return null;
                    const isSelected = n.id === selectedNodeId;
                    const isNeighbor =
                      selectedNodeId &&
                      (incoming.includes(n.id) || outgoing.includes(n.id));
                    const color = clusterColorMap.get(n.cluster) || "#85858b";
                    const showLabel =
                      isSelected ||
                      (clusterFilter !== "all" && layout.visibleNodes.length <= 16) ||
                      (!selectedNodeId && idx < 6) ||
                      (isNeighbor && incoming.length + outgoing.length <= 7);
                    const shortLabel =
                      n.label.length > 20 ? `${n.label.slice(0, 18)}…` : n.label;
                    return (
                      <g
                        key={n.id}
                        transform={`translate(${pos.x}, ${pos.y})`}
                        onClick={() => setSelectedNodeId(n.id)}
                        className="cursor-pointer"
                      >
                        <title>{`${n.id} (in: ${n.inDegree}, out: ${n.outDegree})`}</title>
                        <circle
                          r={isSelected ? pos.r + 3 : pos.r}
                          fill={color}
                          fillOpacity={isSelected ? 1 : isNeighbor ? 0.92 : 0.68}
                          stroke={isSelected ? "var(--text-primary)" : "var(--bg-canvas)"}
                          strokeWidth={isSelected ? 2 : 1.2}
                        />
                        {showLabel && (
                          <g transform={`translate(0, ${pos.r + 12})`}>
                            {isSelected && (
                              <rect
                                x={-(shortLabel.length * 3.4 + 6)}
                                y={-9}
                                width={shortLabel.length * 6.8 + 12}
                                height={14}
                                rx={4}
                                fill="var(--bg-card)"
                                stroke="var(--border-strong)"
                                strokeWidth={0.8}
                              />
                            )}
                            <text
                              y={1}
                              textAnchor="middle"
                              fontSize="10"
                              fontWeight={isSelected ? "600" : "400"}
                              fontFamily="JetBrains Mono, monospace"
                              fill={isSelected ? "var(--text-primary)" : "var(--text-secondary)"}
                            >
                              {shortLabel}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>

            {/* Node Detail Inspector */}
            <div className="surface-card flex flex-col p-4 space-y-3.5 text-[12px]">
              <div className="flex items-center justify-between border-b border-line pb-2.5">
                <span className="font-medium text-ink">
                  {tr("Selected Module Details", "선택 모듈 상세")}
                </span>
                {selectedNode && (
                  <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-[10.5px] text-ink-2">
                    {selectedNode.cluster}
                  </span>
                )}
              </div>

              {!selectedNode ? (
                <div className="py-12 text-center text-ink-3">
                  {tr(
                    "Click a node in the graph on the left.",
                    "좌측 그래프에서 노드를 클릭하세요."
                  )}
                </div>
              ) : (
                <div className="space-y-3 overflow-y-auto">
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => openFile({ path: selectedNode.id, projectId: project.id })}
                        className="flex min-w-0 items-center gap-1.5 text-left font-mono text-[12px] font-medium text-accent hover:underline break-all"
                        title={tr(`Open ${selectedNode.id}`, `${selectedNode.id} 소스 파일 열기`)}
                      >
                        <FileCode2 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                        {selectedNode.id}
                      </button>
                      <button
                        type="button"
                        onClick={() => openFile({ path: selectedNode.id, projectId: project.id })}
                        className="btn-secondary h-6.5 shrink-0 whitespace-nowrap px-2 text-[11px]"
                      >
                        {tr("Open File", "파일 열기")}
                      </button>
                    </div>
                    <div className="flex gap-3 font-mono text-[11px] tabular-nums text-ink-3">
                      <span>{formatNumber(selectedNode.lines)} lines</span>
                      <span>
                        {tr(
                          `In ${formatNumber(selectedNode.inDegree)}`,
                          `참조됨 ${formatNumber(selectedNode.inDegree)}`
                        )}
                      </span>
                      <span>
                        {tr(
                          `Out ${formatNumber(selectedNode.outDegree)}`,
                          `참조함 ${formatNumber(selectedNode.outDegree)}`
                        )}
                      </span>
                    </div>
                  </div>

                  {selectedNode.exports.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-ink-3">
                        {tr("Exported Symbols", "Export 심볼")}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {selectedNode.exports.map((sym) => (
                          <span
                            key={sym}
                            className="rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-[10.5px] text-ink-2"
                          >
                            {sym}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {incoming.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-ink-3">
                        {tr(
                          `Referenced by (${formatNumber(incoming.length)})`,
                          `이 모듈을 참조하는 파일 (${formatNumber(incoming.length)})`
                        )}
                      </div>
                      <div className="max-h-28 overflow-y-auto space-y-1">
                        {incoming.map((src) => (
                          <button
                            key={src}
                            type="button"
                            onClick={() => setSelectedNodeId(src)}
                            className="block w-full truncate rounded bg-canvas px-2 py-1 text-left font-mono text-[11px] text-ink-2 hover:bg-raised hover:text-ink"
                          >
                            ← {src}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {outgoing.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-ink-3">
                        {tr(
                          `Depends on (${formatNumber(outgoing.length)})`,
                          `이 모듈이 의존하는 파일 (${formatNumber(outgoing.length)})`
                        )}
                      </div>
                      <div className="max-h-28 overflow-y-auto space-y-1">
                        {outgoing.map((dst) => (
                          <button
                            key={dst}
                            type="button"
                            onClick={() => setSelectedNodeId(dst)}
                            className="block w-full truncate rounded bg-canvas px-2 py-1 text-left font-mono text-[11px] text-ink-2 hover:bg-raised hover:text-ink"
                          >
                            → {dst}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Architectural Hubs & Collapsible GRAPH_REPORT.md */}
          <div className="surface-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
              <div>
                <h3 className="text-[13.5px] font-medium text-ink">
                  {tr("Core Hub Modules & Shared Report", "핵심 허브 모듈 & 공유 리포트")} (
                  <code className="font-mono text-ink-2">GRAPH_REPORT.md</code>)
                </h3>
                <p className="text-[11.5px] text-ink-3">
                  {tr(
                    "In projects with the Graphify skill active, this compact structural report is auto-injected into all 4 harness contexts.",
                    "Graphify 스킬이 활성화된 프로젝트에서는 이 압축 구조 리포트가 4개 하네스 컨텍스트에 자동 주입됩니다."
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowReport((v) => !v)}
                className="btn-secondary h-8 px-3 text-[12px]"
              >
                {showReport
                  ? tr("Hide Report", "리포트 접기")
                  : tr("View GRAPH_REPORT.md", "GRAPH_REPORT.md 보기")}
              </button>
            </div>

            {showReport ? (
              <div className="max-h-96 overflow-y-auto bg-canvas p-4">
                <MarkdownView content={graph.reportMarkdown} />
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2 p-4">
                {graph.hubs.slice(0, 9).map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => setSelectedNodeId(h.id)}
                    className={`rounded-lg border px-3 py-2 text-left transition-colors duration-150 ${
                      selectedNodeId === h.id
                        ? "border-line-strong bg-raised"
                        : "border-line bg-canvas hover:border-line-strong"
                    }`}
                  >
                    <div className="truncate font-mono text-[11.5px] font-medium text-ink">
                      {h.id}
                    </div>
                    <div className="mt-1 flex items-center gap-2 font-mono text-[10.5px] tabular-nums text-ink-3">
                      <span className="shrink-0 whitespace-nowrap text-accent">
                        in {formatNumber(h.inDegree)}
                      </span>
                      <span className="shrink-0 whitespace-nowrap">
                        out {formatNumber(h.outDegree)}
                      </span>
                      {h.exports.length > 0 && (
                        <span className="min-w-0 truncate">{h.exports.slice(0, 2).join(", ")}</span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
