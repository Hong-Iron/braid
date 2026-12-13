import { useEffect, useState } from "react";
import { Check, Copy, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { GitProjectSnapshot, HarnessId, McpServerEntry, Project } from "../types";
import { api } from "../lib/api";
import { ALL_HARNESSES, formatNumber, HARNESS_META } from "../lib/format";
import { useFileViewer } from "../components/FileViewerModal";
import { useI18n } from "../lib/i18n";

interface ProjectsMcpViewProps {
  projects: Project[];
  selectedProjectId: string;
  onSelectProject: (id: string) => void;
  onReloadProjects: () => Promise<void>;
  onOpenProjectStudio: (projectId: string) => void;
}

interface NativeConnectorsPayload {
  registry: McpServerEntry[];
  native: {
    claudeMcpRaw: string;
    hermesMcpRaw: string;
    hermesConnectors: Array<{ name: string; status: string }>;
    agyMcpRaw: string;
    codexMcpRaw: string;
    bridgeInstallCommands: { claude: string; hermes: string; agy: string; codex: string };
  };
}

export function ProjectsMcpView({
  projects,
  selectedProjectId,
  onSelectProject,
  onReloadProjects,
  onOpenProjectStudio,
}: ProjectsMcpViewProps) {
  const { tr } = useI18n();
  const [gitSnap, setGitSnap] = useState<GitProjectSnapshot | null>(null);
  const [connectors, setConnectors] = useState<NativeConnectorsPayload | null>(null);
  const [syncLog, setSyncLog] = useState<Record<string, string>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const { openFile } = useFileViewer();

  const [projName, setProjName] = useState("");
  const [projPath, setProjPath] = useState("");
  const [projDesc, setProjDesc] = useState("");
  const [projError, setProjError] = useState<string | null>(null);

  const [mcpName, setMcpName] = useState("");
  const [mcpTransport, setMcpTransport] = useState<"stdio" | "http" | "sse">("stdio");
  const [mcpCommand, setMcpCommand] = useState("");
  const [mcpArgs, setMcpArgs] = useState("");
  const [mcpUrl, setMcpUrl] = useState("");
  const [mcpDesc, setMcpDesc] = useState("");

  const loadConnectors = async () => {
    setConnectors(await api<NativeConnectorsPayload>("/api/connectors"));
  };

  const loadGit = async (id: string) => {
    if (!id) return;
    try {
      setGitSnap(await api<GitProjectSnapshot>(`/api/projects/${id}/git`));
    } catch {
      setGitSnap(null);
    }
  };

  useEffect(() => {
    void loadConnectors();
  }, []);

  useEffect(() => {
    void loadGit(selectedProjectId);
  }, [selectedProjectId]);

  const handleAddProject = async () => {
    if (!projName.trim() || !projPath.trim()) return;
    setProjError(null);
    try {
      const created = await api<Project>("/api/projects", {
        method: "POST",
        body: JSON.stringify({ name: projName, path: projPath, description: projDesc }),
      });
      setProjName("");
      setProjPath("");
      setProjDesc("");
      await onReloadProjects();
      onSelectProject(created.id);
    } catch (e) {
      setProjError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleDeleteProject = async (id: string) => {
    await api(`/api/projects/${id}`, { method: "DELETE" });
    await onReloadProjects();
  };

  const handleAddMcp = async () => {
    if (!mcpName.trim()) return;
    await api("/api/connectors/mcp", {
      method: "POST",
      body: JSON.stringify({
        name: mcpName,
        transport: mcpTransport,
        command: mcpTransport === "stdio" ? mcpCommand : null,
        args: mcpTransport === "stdio" ? mcpArgs.split(/\s+/).filter(Boolean) : [],
        url: mcpTransport !== "stdio" ? mcpUrl : null,
        description: mcpDesc,
      }),
    });
    setMcpName("");
    setMcpCommand("");
    setMcpArgs("");
    setMcpUrl("");
    setMcpDesc("");
    await loadConnectors();
  };

  const handleSyncMcp = async (id: string, targets?: HarnessId[]) => {
    const res = await api<{ results: Record<string, { ok: boolean; output: string }> }>(
      `/api/connectors/mcp/${id}/sync`,
      {
        method: "POST",
        body: JSON.stringify({ targets }),
      }
    );
    const summary = Object.entries(res.results)
      .map(([k, v]) => `${k}: ${v.ok ? "OK" : "FAIL"} ${v.output}`)
      .join(" | ");
    setSyncLog((p) => ({ ...p, [id]: summary }));
    await loadConnectors();
  };

  const handleDeleteMcp = async (id: string) => {
    await api(`/api/connectors/mcp/${id}`, { method: "DELETE" });
    await loadConnectors();
  };

  const copyText = (key: string, val: string) => {
    navigator.clipboard?.writeText(val);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  return (
    <div className="h-full overflow-y-auto p-6 space-y-6">
      <div>
        <h1 className="text-[20px] font-semibold text-ink">
          {tr("Projects · MCP Hub", "프로젝트 · MCP 허브")}
        </h1>
        <p className="mt-1 text-[13px] text-ink-2">
          {tr(
            "Manage local project status and shared MCP servers across all 4 harnesses (Claude · Hermes · AGY · Codex).",
            "로컬 프로젝트 상태와 4개 하네스(Claude · Hermes · AGY · Codex) 공통 MCP 서버를 관리합니다."
          )}
        </p>
      </div>

      <section className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* Registered Projects */}
        <div className="surface-card p-5 space-y-4">
          <h2 className="text-[14px] font-medium text-ink">
            {tr("Registered Projects", "등록된 프로젝트")}
          </h2>

          <div className="space-y-2">
            {projects.map((p) => (
              <div
                key={p.id}
                onClick={() => onSelectProject(p.id)}
                className={`flex cursor-pointer items-center justify-between rounded-lg border px-3.5 py-2.5 text-[13px] transition-colors duration-150 ${
                  p.id === selectedProjectId
                    ? "border-line-strong bg-raised"
                    : "border-line bg-canvas hover:border-line-strong"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium text-ink">{p.name}</span>
                    <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-ink-3">
                      {tr("Roles", "역할")} {formatNumber(p.roleCount ?? 0)} ·{" "}
                      {tr("Pipelines", "파이프라인")} {formatNumber(p.pipelineCount ?? 0)}
                    </span>
                  </div>
                  <div className="truncate font-mono text-[11px] text-ink-3">{p.path}</div>
                </div>
                <div className="ml-2 flex shrink-0 items-center gap-1.5">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenProjectStudio(p.id);
                    }}
                    className="btn-secondary h-7 whitespace-nowrap px-2 text-[11px]"
                  >
                    {tr("Roles · Pipelines", "역할 · 파이프라인")}
                  </button>
                  {projects.length > 1 && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteProject(p.id);
                      }}
                      className="p-1 text-ink-3 hover:text-negative"
                      title={tr("Remove project", "프로젝트 삭제")}
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="space-y-2.5 border-t border-line pt-4 text-[12.5px]">
            <div className="font-medium text-ink-2">
              {tr("Add Local Project", "새 로컬 프로젝트 추가")}
            </div>
            {projError && <div className="text-[12px] text-negative">{projError}</div>}
            <div className="grid grid-cols-2 gap-2">
              <input
                value={projName}
                onChange={(e) => setProjName(e.target.value)}
                placeholder={tr("Project name", "프로젝트 이름")}
                className="surface-input h-9 px-3"
              />
              <input
                value={projPath}
                onChange={(e) => setProjPath(e.target.value)}
                placeholder="/Users/.../my-repo"
                className="surface-input h-9 px-3 font-mono text-[12px]"
              />
            </div>
            <div className="flex gap-2">
              <input
                value={projDesc}
                onChange={(e) => setProjDesc(e.target.value)}
                placeholder={tr("Description (optional)", "설명 (선택)")}
                className="surface-input h-9 flex-1 px-3"
              />
              <button
                onClick={handleAddProject}
                className="btn-primary inline-flex h-9 items-center gap-1 px-3.5 text-[12.5px]"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
                {tr("Add", "추가")}
              </button>
            </div>
          </div>
        </div>

        {/* Selected Project Git & Instructions */}
        <div className="surface-card p-5 space-y-4 text-[12.5px]">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-medium text-ink">
              {tr("Git · Worktrees · Instruction Files", "Git · Worktree · 지침 파일")}
            </h2>
            <button
              onClick={() => void loadGit(selectedProjectId)}
              className="text-ink-3 hover:text-ink"
              title={tr("Refresh Git status", "Git 상태 새로고침")}
            >
              <RefreshCw className="h-4 w-4" strokeWidth={1.5} />
            </button>
          </div>

          {!gitSnap ? (
            <div className="text-ink-3">{tr("Loading...", "불러오는 중")}</div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-3 font-mono text-[12px] tabular-nums text-ink-2">
                <span>
                  {gitSnap.isGitRepo ? `branch ${gitSnap.branch}` : tr("Not a Git repo", "Git 미초기화")}
                </span>
                <span>
                  {tr(
                    `${formatNumber(gitSnap.dirtyCount)} modified`,
                    `변경 ${formatNumber(gitSnap.dirtyCount)}건`
                  )}
                </span>
                <span>
                  {gitSnap.worktrees.length === 1
                    ? tr("1 worktree", "Worktree 1개")
                    : tr(
                        `${formatNumber(gitSnap.worktrees.length)} worktrees`,
                        `Worktree ${formatNumber(gitSnap.worktrees.length)}개`
                      )}
                </span>
              </div>

              {gitSnap.worktrees.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[12px] text-ink-3">Worktrees</div>
                  {gitSnap.worktrees.map((w) => (
                    <div
                      key={w.path}
                      className="flex items-center justify-between rounded-lg bg-canvas px-3 py-2 font-mono text-[11px]"
                    >
                      <span className="truncate text-ink-2">{w.path}</span>
                      <span className="ml-2 shrink-0 text-accent">{w.branch}</span>
                    </div>
                  ))}
                </div>
              )}

              {gitSnap.changedFiles.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[12px] text-ink-3">
                    {tr(
                      `Changed Files (${formatNumber(gitSnap.changedFiles.length)})`,
                      `변경된 파일 (${formatNumber(gitSnap.changedFiles.length)})`
                    )}
                  </div>
                  <div className="max-h-40 space-y-1 overflow-y-auto">
                    {gitSnap.changedFiles.slice(0, 30).map((cf) => (
                      <button
                        key={`${cf.status}-${cf.file}`}
                        type="button"
                        onClick={() => openFile({ path: cf.file, projectId: selectedProjectId })}
                        className="flex w-full items-center justify-between gap-2 rounded-md bg-canvas px-2.5 py-1.5 text-left font-mono text-[11.5px] transition-colors hover:bg-raised"
                        title={tr(`Open ${cf.file}`, `${cf.file} 파일 열기`)}
                      >
                        <span className="truncate text-ink-2 hover:text-accent hover:underline">
                          {cf.file}
                        </span>
                        <span className="shrink-0 rounded bg-deep px-1.5 py-0.5 text-[10px] text-ink-3">
                          {cf.status}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="text-[12px] text-ink-3">
                  {tr("Agent Instruction Files", "에이전트 지침 파일")}
                </div>
                {gitSnap.instructionFiles.length === 0 ? (
                  <div className="text-[12px] text-ink-3">
                    {tr(
                      "No CLAUDE.md, AGENTS.md, or GEMINI.md files detected",
                      "감지된 CLAUDE.md, AGENTS.md, GEMINI.md 파일이 없습니다"
                    )}
                  </div>
                ) : (
                  gitSnap.instructionFiles.map((f) => (
                    <button
                      key={f.name}
                      type="button"
                      onClick={() => openFile({ path: f.path, projectId: selectedProjectId })}
                      className="block w-full rounded-lg border border-line bg-canvas p-3 text-left space-y-1 transition-colors hover:border-accent"
                      title={tr(`View full ${f.name}`, `${f.name} 전체 보기`)}
                    >
                      <div className="flex justify-between font-mono text-[12px] tabular-nums text-ink">
                        <span className="text-accent hover:underline">{f.name}</span>
                        <span className="text-ink-3">{formatNumber(f.sizeBytes)}B</span>
                      </div>
                      <pre className="max-h-24 overflow-hidden text-[11px] text-ink-3 whitespace-pre-wrap">
                        {f.preview}
                      </pre>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Braid Cross-Agent MCP Bridge */}
      {connectors && (
        <section className="surface-card p-5 space-y-4">
          <div className="space-y-1">
            <h2 className="text-[14px] font-medium text-ink">
              {tr("Braid Cross-Agent MCP Bridge", "Braid 크로스-에이전트 MCP 브리지")}
            </h2>
            <p className="text-[12.5px] text-ink-2">
              {tr(
                "Register the bridge on all 4 CLIs so agents can delegate tasks to one another and inspect shared context and daily budgets.",
                "4개 CLI에 브리지를 등록하면 에이전트끼리 직접 작업을 위임하고 공유 컨텍스트와 일일 예산을 조회합니다."
              )}
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            {ALL_HARNESSES.map((h) => {
              const cmd = connectors.native.bridgeInstallCommands[h];
              const meta = HARNESS_META[h];
              return (
                <div
                  key={h}
                  className="rounded-lg border border-line bg-canvas p-3 space-y-2"
                >
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: meta.dotColor }}
                      />
                      {meta.label}
                    </span>
                    <button
                      onClick={() => copyText(h, cmd)}
                      className="inline-flex items-center gap-1 text-[11.5px] text-ink-2 hover:text-ink"
                    >
                      {copiedKey === h ? (
                        <Check className="h-3.5 w-3.5 text-accent" strokeWidth={1.5} />
                      ) : (
                        <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
                      )}
                      {copiedKey === h ? tr("Copied", "복사됨") : tr("Copy", "복사")}
                    </button>
                  </div>
                  <code className="block break-all font-mono text-[11px] text-ink-2">{cmd}</code>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Unified MCP Registry */}
      {connectors && (
        <section className="surface-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-medium text-ink">
              {tr("Unified MCP Server Registry", "통합 MCP 서버 레지스트리")}
            </h2>
            <button
              onClick={() => void loadConnectors()}
              className="btn-secondary inline-flex h-8 items-center gap-1.5 px-2.5 text-[12px]"
            >
              <RefreshCw className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
              {tr("Refresh", "새로고침")}
            </button>
          </div>

          <div className="space-y-2.5">
            {connectors.registry.map((m) => (
              <div
                key={m.id}
                className="rounded-lg border border-line bg-canvas p-3.5 space-y-2 text-[12.5px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-medium text-ink">{m.name}</span>
                      <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-[11px] text-ink-2">
                        {m.transport}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[12px] text-ink-2">{m.description}</div>
                    <div className="mt-1 font-mono text-[11px] text-ink-3">
                      {m.transport === "stdio" ? `${m.command} ${m.args.join(" ")}` : m.url}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => handleSyncMcp(m.id)}
                      className="btn-primary h-8 px-3 text-[12px]"
                    >
                      {tr("Sync 4 Harnesses", "4개 하네스 동기화")}
                    </button>
                    <button
                      onClick={() => handleDeleteMcp(m.id)}
                      className="btn-secondary flex h-8 w-8 items-center justify-center hover:text-negative"
                      title={tr("Delete MCP server", "MCP 서버 삭제")}
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                    </button>
                  </div>
                </div>
                {syncLog[m.id] && (
                  <div className="rounded bg-card px-2.5 py-1.5 font-mono text-[11px] text-ink-2">
                    {syncLog[m.id]}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-6 gap-2 border-t border-line pt-4 text-[12.5px]">
            <input
              value={mcpName}
              onChange={(e) => setMcpName(e.target.value)}
              placeholder={tr("MCP name", "MCP 이름")}
              className="surface-input h-9 px-3"
            />
            <select
              value={mcpTransport}
              onChange={(e) => setMcpTransport(e.target.value as "stdio" | "http" | "sse")}
              className="surface-input h-9 px-2.5"
            >
              <option value="stdio">stdio</option>
              <option value="http">http</option>
              <option value="sse">sse</option>
            </select>
            {mcpTransport === "stdio" ? (
              <>
                <input
                  value={mcpCommand}
                  onChange={(e) => setMcpCommand(e.target.value)}
                  placeholder={tr("command (e.g. npx)", "command (예: npx)")}
                  className="surface-input h-9 px-3 font-mono text-[12px]"
                />
                <input
                  value={mcpArgs}
                  onChange={(e) => setMcpArgs(e.target.value)}
                  placeholder={tr("args (space-separated)", "args (공백 구분)")}
                  className="surface-input h-9 md:col-span-2 px-3 font-mono text-[12px]"
                />
              </>
            ) : (
              <input
                value={mcpUrl}
                onChange={(e) => setMcpUrl(e.target.value)}
                placeholder="https://mcp.example.com/sse"
                className="surface-input h-9 md:col-span-3 px-3 font-mono text-[12px]"
              />
            )}
            <button
              onClick={handleAddMcp}
              className="btn-secondary inline-flex h-9 items-center justify-center gap-1 px-3 text-[12.5px]"
            >
              <Plus className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
              {tr("Add", "추가")}
            </button>
          </div>

          {connectors.native.hermesConnectors.length > 0 && (
            <div className="space-y-2 border-t border-line pt-4">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-ink">
                  {tr(
                    `Hermes Host Connectors (${formatNumber(connectors.native.hermesConnectors.length)})`,
                    `Hermes 호스트 커넥터 (${formatNumber(connectors.native.hermesConnectors.length)}종)`
                  )}
                </span>
                <span className="font-mono text-[11px] text-ink-3">
                  hermes connectors connect &lt;name&gt;
                </span>
              </div>
              <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                {connectors.native.hermesConnectors.map((c) => (
                  <span
                    key={c.name}
                    className={`rounded border px-2 py-0.5 font-mono text-[11px] ${
                      c.status.includes("not")
                        ? "border-line bg-canvas text-ink-3"
                        : "border-accent/35 bg-card text-accent"
                    }`}
                  >
                    {c.name}
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
