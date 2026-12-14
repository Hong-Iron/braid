import { useEffect, useMemo, useRef, useState } from "react";
import { FolderPathInput, folderBaseName } from "../components/FolderPathInput";
import {
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Eye,
  FolderGit2,
  Globe,
  Image as ImageIcon,
  GitBranch,
  GitMerge,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Send,
  Square,
  SquareTerminal,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import type {
  AppSettings,
  EffortLevel,
  GitProjectSnapshot,
  HarnessId,
  HarnessStatus,
  NativeSessionSummary,
  PermissionMode,
  PipelinePreset,
  Project,
  ProjectRole,
  RouteDecision,
  SharedSkill,
  StreamEvent,
  ThreadMessage,
  UnifiedThread,
} from "../types";
import { api } from "../lib/api";
import { useI18n } from "../lib/i18n";
import {
  ALL_HARNESSES,
  formatDuration,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  formatTokens,
  formatUsd,
  formatUsdFixed,
  HARNESS_META,
} from "../lib/format";
import { MarkdownView } from "../components/MarkdownView";
import { ToolCallCard } from "../components/ToolCallCard";
import { HandoffCard } from "../components/HandoffCard";
import { SessionInspectorDrawer } from "../components/SessionInspectorDrawer";
import { ModelSelect, pickDefaultModelForHarness } from "../components/ModelSelect";
import { ResizeHandle, useResizableSize } from "../components/ResizeHandle";
import { MediaThumbs } from "../components/MediaThumbs";
import { TerminalPane } from "../components/panes/TerminalPane";
import { BrowserPane } from "../components/panes/BrowserPane";
import { PreviewPane } from "../components/panes/PreviewPane";
import { findMessageMedia } from "../lib/media";

interface SubSessionSummary extends UnifiedThread {
  running?: boolean;
  lastMessagePreview?: string;
}

interface WorkspaceViewProps {
  project: Project | undefined;
  projects: Project[];
  onSelectProject: (id: string) => void;
  onReloadProjects: () => Promise<void>;
  roles: ProjectRole[];
  skills: SharedSkill[];
  harnesses: HarnessStatus[];
  pipelines: PipelinePreset[];
  activeThreadId: string | null;
  onSelectThread: (id: string | null) => void;
  onReloadSkills: () => Promise<void>;
  subscribeStream: (fn: (ev: StreamEvent) => void) => () => void;
  settings: AppSettings;
}

const SUB_ROLE_PRESETS: Array<{
  key: string;
  en: string;
  ko: string;
  roleEn: string;
  roleKo: string;
  harness: HarnessId;
  model: string;
}> = [
  {
    key: "explore",
    en: "Code Explore ($0)",
    ko: "코드 탐색 ($0)",
    roleEn: "Code Explore",
    roleKo: "코드 탐색",
    harness: "hermes",
    model: "qwen4-35b",
  },
  {
    key: "design",
    en: "Design Review",
    ko: "설계 리뷰",
    roleEn: "Design Review",
    roleKo: "설계 리뷰",
    harness: "agy",
    model: "pro",
  },
  {
    key: "tests",
    en: "Write Tests",
    ko: "테스트 작성",
    roleEn: "Write Tests",
    roleKo: "테스트 작성",
    harness: "codex",
    model: "gpt-5-codex",
  },
  {
    key: "impl",
    en: "Core Implementation",
    ko: "핵심 구현",
    roleEn: "Core Implementation",
    roleKo: "핵심 구현",
    harness: "claude",
    model: "sonnet",
  },
];

export function WorkspaceView({
  project,
  projects,
  onSelectProject,
  onReloadProjects,
  roles,
  skills,
  harnesses,
  pipelines,
  activeThreadId,
  onSelectThread,
  onReloadSkills,
  subscribeStream,
  settings,
}: WorkspaceViewProps) {
  const { tr, isEn } = useI18n();
  const [threads, setThreads] = useState<UnifiedThread[]>([]);
  const [thread, setThread] = useState<UnifiedThread | null>(null);
  const [parentThread, setParentThread] = useState<UnifiedThread | null>(null);
  const [subSessions, setSubSessions] = useState<SubSessionSummary[]>([]);
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [threadsPaneCollapsed, setThreadsPaneCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("braid_threads_pane_collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [inspectorCollapsed, setInspectorCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("braid_inspector_collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [threadsWidth, setThreadsWidth, resetThreadsWidth] = useResizableSize(
    "braid_pane_threads_w",
    236,
    180,
    420
  );
  const [inspectorWidth, setInspectorWidth, resetInspectorWidth] = useResizableSize(
    "braid_pane_inspector_w",
    304,
    240,
    1100
  );
  const [composerHeight, setComposerHeight, resetComposerHeight] = useResizableSize(
    "braid_pane_composer_h",
    64,
    48,
    300
  );

  const toggleThreadsPane = () => {
    setThreadsPaneCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("braid_threads_pane_collapsed", next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const threadMedia = useMemo(
    () => findMessageMedia(messages.flatMap((m) => m.toolCalls)),
    [messages]
  );

  const openPane = (tab: "terminal" | "browser" | "preview") => {
    setMountedPanes((m) => (m[tab] ? m : { ...m, [tab]: true }));
    setInspectorTab(tab);
    if (inspectorCollapsed) {
      setInspectorCollapsed(false);
      try {
        window.localStorage.setItem("braid_inspector_collapsed", "0");
      } catch {
        // ignore storage errors
      }
    }
  };

  const openPreview = (path: string) => {
    setPreviewPath(path);
    openPane("preview");
  };

  const toggleExpandAllProcess = () => {
    setExpandAllProcess((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("braid_expand_process", next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
    setProcessOpen({});
  };

  const toggleInspectorPane = () => {
    setInspectorCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("braid_inspector_collapsed", next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  // Quick Add Project modal inside Workspace
  const [showAddProject, setShowAddProject] = useState(false);
  const [newProjName, setNewProjName] = useState("");
  const [newProjPath, setNewProjPath] = useState("");
  const [newProjHarness, setNewProjHarness] = useState<HarnessId>("hermes");
  const [newProjError, setNewProjError] = useState<string | null>(null);
  const [creatingProj, setCreatingProj] = useState(false);

  // Composer controls
  const [prompt, setPrompt] = useState("");
  const [harnessChoice, setHarnessChoice] = useState<HarnessId | "auto">(settings.defaultHarness);
  const [modelChoice, setModelChoice] = useState("");
  const [effort, setEffort] = useState<EffortLevel>(settings.defaultEffort);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    settings.defaultPermissionMode
  );
  const [pipelineId, setPipelineId] = useState<string>("");
  const [routePreview, setRoutePreview] = useState<RouteDecision | null>(null);
  const [pipelineStage, setPipelineStage] = useState<{
    index: number;
    total: number;
    name: string;
  } | null>(null);

  // Right inspector & visual deliverable drawer
  const [inspectorTab, setInspectorTab] = useState<
    "subs" | "context" | "diff" | "tokens" | "terminal" | "browser" | "preview"
  >("subs");
  // Tool panes stay mounted once opened, so terminal history and the page survive tab switches.
  const [mountedPanes, setMountedPanes] = useState<Record<string, boolean>>({});
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  // Agent steps (reasoning + tool calls) collapse once a reply is finished.
  const [processOpen, setProcessOpen] = useState<Record<string, boolean>>({});
  const [expandAllProcess, setExpandAllProcess] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("braid_expand_process") === "1";
    } catch {
      return false;
    }
  });
  const [inspectTarget, setInspectTarget] = useState<{
    source: NativeSessionSummary["source"];
    id: string;
  } | null>(null);
  const [gitSnap, setGitSnap] = useState<GitProjectSnapshot | null>(null);
  const [goalDraft, setGoalDraft] = useState("");
  const [decisionInput, setDecisionInput] = useState("");
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [handoffLoading, setHandoffLoading] = useState(false);
  const [mergingId, setMergingId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Spawn Sub-Session Form
  const [showSubForm, setShowSubForm] = useState(false);
  const [subRole, setSubRole] = useState(() => tr("Code Explore", "코드 탐색"));
  const [subHarness, setSubHarness] = useState<HarnessId>("hermes");
  const [subModel, setSubModel] = useState("qwen4-35b");
  const [subPrompt, setSubPrompt] = useState("");
  const [subWorktree, setSubWorktree] = useState(false);
  const [subInherit, setSubInherit] = useState(true);
  const [subRunNow, setSubRunNow] = useState(true);

  const messagesEndRef = useRef<HTMLDivElement>(null);

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2400);
  };

  const loadThreads = async () => {
    const q = project ? `?projectId=${encodeURIComponent(project.id)}` : "";
    const list = await api<UnifiedThread[]>(`/api/threads${q}`);
    setThreads(list);
    if (list.length > 0 && (!activeThreadId || !list.some((t) => t.id === activeThreadId))) {
      const firstRoot = list.find((t) => !t.parentThreadId) ?? list[0];
      onSelectThread(firstRoot.id);
    } else if (list.length === 0 && activeThreadId) {
      onSelectThread(null);
    }
  };

  const handleSwitchProject = (nextProjectId: string) => {
    if (!nextProjectId || nextProjectId === project?.id) return;
    const target = projects.find((p) => p.id === nextProjectId);
    setPipelineId("");
    setGitSnap(null);
    onSelectThread(null);
    onSelectProject(nextProjectId);
    if (target) {
      notify(tr(`Switched to project "${target.name}"`, `프로젝트 전환: "${target.name}"`));
    }
  };

  const handleQuickCreateProject = async () => {
    const name = newProjName.trim();
    const projPath = newProjPath.trim();
    if (!name || !projPath) {
      setNewProjError(
        tr("Project name and local folder path are required.", "프로젝트 이름과 로컬 경로가 필요합니다.")
      );
      return;
    }
    setCreatingProj(true);
    setNewProjError(null);
    try {
      const created = await api<Project>("/api/projects", {
        method: "POST",
        body: JSON.stringify({
          name,
          path: projPath,
          defaultHarness: newProjHarness,
        }),
      });
      await onReloadProjects();
      setNewProjName("");
      setNewProjPath("");
      setShowAddProject(false);
      onSelectThread(null);
      onSelectProject(created.id);
      notify(tr(`Added & switched to "${created.name}"`, `"${created.name}" 프로젝트 추가 및 전환됨`));
    } catch (err) {
      setNewProjError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingProj(false);
    }
  };

  const loadThreadDetail = async (id: string) => {
    try {
      const detail = await api<{
        thread: UnifiedThread;
        messages: ThreadMessage[];
        parentThread: UnifiedThread | null;
        subSessions: SubSessionSummary[];
        running: boolean;
      }>(`/api/threads/${id}`);
      setThread(detail.thread);
      setParentThread(detail.parentThread ?? null);
      setSubSessions(detail.subSessions ?? []);
      setMessages(detail.messages);
      setIsRunning(detail.running);
      setGoalDraft(detail.thread.sharedContext.goal || "");
      setEffort(detail.thread.effort);
      setPermissionMode(detail.thread.permissionMode);
      const g = await api<GitProjectSnapshot>(`/api/threads/${id}/git`);
      setGitSnap(g);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    setSubRole((prev) => {
      const preset = SUB_ROLE_PRESETS.find((p) => p.roleEn === prev || p.roleKo === prev);
      return preset ? tr(preset.roleEn, preset.roleKo) : prev;
    });
  }, [tr]);

  useEffect(() => {
    void loadThreads();
  }, [project?.id]);

  useEffect(() => {
    if (activeThreadId) {
      void loadThreadDetail(activeThreadId);
    } else {
      setThread(null);
      setParentThread(null);
      setSubSessions([]);
      setMessages([]);
    }
  }, [activeThreadId]);

  const handleStreamEvent = (lastEvent: StreamEvent) => {
    if (!activeThreadId) return;

    // Refresh sub-session list when any child sub-session starts or finishes
    if (
      lastEvent.threadId &&
      lastEvent.threadId !== activeThreadId &&
      (lastEvent.type === "init" || lastEvent.type === "result" || lastEvent.type === "error")
    ) {
      void loadThreadDetail(activeThreadId);
      void loadThreads();
      return;
    }

    if (lastEvent.threadId !== activeThreadId) return;

    if (lastEvent.type === "pipeline_stage") {
      setPipelineStage({
        index: lastEvent.stageIndex ?? 0,
        total: lastEvent.stageTotal ?? 1,
        name: lastEvent.stageName ?? "",
      });
      return;
    }

    if (lastEvent.type === "init" && lastEvent.messageId) {
      setIsRunning(true);
      setMessages((prev) => {
        if (prev.some((m) => m.id === lastEvent.messageId)) return prev;
        return [
          ...prev,
          {
            id: lastEvent.messageId!,
            threadId: activeThreadId,
            role: "assistant",
            harness: lastEvent.harness ?? "hermes",
            model: lastEvent.model ?? "",
            content: "",
            thinking: null,
            toolCalls: [],
            handoffMeta: null,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            costUsd: 0,
            durationMs: 0,
            status: "streaming",
            createdAt: lastEvent.timestamp,
          },
        ];
      });
      return;
    }

    if (lastEvent.type === "text_delta" && lastEvent.messageId && lastEvent.text) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === lastEvent.messageId ? { ...m, content: m.content + lastEvent.text } : m
        )
      );
      return;
    }

    if (lastEvent.type === "thinking_delta" && lastEvent.messageId && lastEvent.text) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === lastEvent.messageId
            ? { ...m, thinking: (m.thinking ?? "") + lastEvent.text }
            : m
        )
      );
      return;
    }

    if (lastEvent.type === "tool_use" && lastEvent.messageId && lastEvent.toolCall) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === lastEvent.messageId
            ? { ...m, toolCalls: [...m.toolCalls, lastEvent.toolCall!] }
            : m
        )
      );
      return;
    }

    if (lastEvent.type === "tool_result" && lastEvent.messageId && lastEvent.toolCall) {
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== lastEvent.messageId) return m;
          const idx = m.toolCalls.findIndex((t) => t.id === lastEvent.toolCall!.id);
          if (idx < 0) return { ...m, toolCalls: [...m.toolCalls, lastEvent.toolCall!] };
          const copy = [...m.toolCalls];
          copy[idx] = { ...copy[idx], ...lastEvent.toolCall };
          return { ...m, toolCalls: copy };
        })
      );
      return;
    }

    if (lastEvent.type === "system_note") {
      void loadThreadDetail(activeThreadId);
      return;
    }

    if (lastEvent.type === "handoff" || lastEvent.type === "result" || lastEvent.type === "error") {
      // A stage finishing mid-pipeline isn't the end of the run: keep Stop and the stage chip.
      const midPipeline =
        lastEvent.type === "result" &&
        pipelineStage !== null &&
        pipelineStage.index + 1 < pipelineStage.total;
      if (lastEvent.type !== "handoff" && !midPipeline) {
        setIsRunning(false);
        setPipelineStage(null);
      }
      if (lastEvent.type !== "handoff" && lastEvent.messageId) {
        // Mark the message finished right away; the reload below fills in the rest.
        const finished = lastEvent.messageId;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === finished && m.status === "streaming"
              ? { ...m, status: lastEvent.type === "error" ? "error" : "done" }
              : m
          )
        );
      }
      void loadThreadDetail(activeThreadId);
      void loadThreads();
    }
  };
  const streamHandlerRef = useRef(handleStreamEvent);
  streamHandlerRef.current = handleStreamEvent;
  useEffect(() => subscribeStream((ev) => streamHandlerRef.current(ev)), [subscribeStream]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, messages[messages.length - 1]?.content.length]);

  useEffect(() => {
    if (!prompt.trim() || prompt.trim().startsWith("/") || pipelineId) {
      setRoutePreview(null);
      return;
    }
    const t = window.setTimeout(async () => {
      try {
        const res = await api<RouteDecision>("/api/routing/preview", {
          method: "POST",
          body: JSON.stringify({
            prompt,
            projectId: project?.id,
            harness: harnessChoice,
            model: modelChoice || undefined,
            effort,
          }),
        });
        setRoutePreview(res);
      } catch {
        // ignore
      }
    }, 300);
    return () => window.clearTimeout(t);
  }, [prompt, project?.id, harnessChoice, modelChoice, effort, pipelineId]);

  // Build hierarchical Parent -> Children tree for the left rail
  const { rootThreads, childrenMap } = useMemo(() => {
    const idSet = new Set(threads.map((t) => t.id));
    const roots: UnifiedThread[] = [];
    const map = new Map<string, UnifiedThread[]>();
    for (const t of threads) {
      if (t.parentThreadId && idSet.has(t.parentThreadId)) {
        const arr = map.get(t.parentThreadId) ?? [];
        arr.push(t);
        map.set(t.parentThreadId, arr);
      } else {
        roots.push(t);
      }
    }
    return { rootThreads: roots, childrenMap: map };
  }, [threads]);

  const promptAddProject = () => {
    setNewProjError(null);
    setShowAddProject(true);
  };

  const handleNewThread = async () => {
    if (!project) return promptAddProject();
    const created = await api<UnifiedThread>("/api/threads", {
      method: "POST",
      body: JSON.stringify({
        projectId: project.id,
        title: tr("New Unified Thread", "새 통합 스레드"),
        activeHarness: project.defaultHarness || "hermes",
      }),
    });
    setThreads((prev) => [created, ...prev]);
    onSelectThread(created.id);
  };

  const handleDeleteThread = async (id: string) => {
    await api(`/api/threads/${id}`, { method: "DELETE" });
    await loadThreads();
    if (activeThreadId === id) {
      const remaining = threads.filter((t) => t.id !== id && t.parentThreadId !== id);
      onSelectThread(remaining[0]?.id ?? null);
    } else if (activeThreadId) {
      await loadThreadDetail(activeThreadId);
    }
  };

  const handleSpawnSubSession = async () => {
    const targetParentId = thread?.parentThreadId ?? thread?.id;
    if (!targetParentId) return;
    const res = await api<{ subSession: UnifiedThread; started: boolean }>(
      `/api/threads/${targetParentId}/subsessions`,
      {
        method: "POST",
        body: JSON.stringify({
          role: subRole || tr("Sub-task", "서브 작업"),
          harness: subHarness,
          model: subModel || undefined,
          prompt: subPrompt.trim(),
          useWorktree: subWorktree,
          inheritParentContext: subInherit,
          runImmediately: subRunNow && Boolean(subPrompt.trim()),
        }),
      }
    );
    setSubPrompt("");
    setShowSubForm(false);
    notify(
      tr(
        `Sub-session "${res.subSession.title}" created`,
        `서브 세션 "${res.subSession.title}" 생성됨`
      )
    );
    await loadThreads();
    await loadThreadDetail(activeThreadId!);
  };

  const handleMergeSubSession = async (subId: string) => {
    setMergingId(subId);
    try {
      const res = await api<{ parentThreadId: string }>(`/api/threads/${subId}/merge`, {
        method: "POST",
        body: JSON.stringify({ useHermesCompressor: false }),
      });
      notify(
        tr(
          "Merged sub-session results into parent thread",
          "서브 세션 결과를 상위 스레드에 병합했습니다"
        )
      );
      await loadThreads();
      if (activeThreadId === subId) {
        onSelectThread(res.parentThreadId);
      } else if (activeThreadId) {
        await loadThreadDetail(activeThreadId);
      }
    } finally {
      setMergingId(null);
    }
  };

  const handleSend = async () => {
    const text = prompt.trim();
    if (!text) return;

    let tid = activeThreadId;
    if (!tid && !project) return promptAddProject();
    if (!tid && project) {
      const created = await api<UnifiedThread>("/api/threads", {
        method: "POST",
        body: JSON.stringify({
          projectId: project.id,
          title: text.slice(0, 48),
          activeHarness: harnessChoice === "auto" ? "hermes" : harnessChoice,
        }),
      });
      tid = created.id;
      setThreads((prev) => [created, ...prev]);
      onSelectThread(created.id);
    }
    if (!tid) return;

    setPrompt("");
    setIsRunning(true);

    if (!text.startsWith("/")) {
      setMessages((prev) => [
        ...prev,
        {
          id: `opt_${Date.now()}`,
          threadId: tid!,
          role: "user",
          harness: null,
          model: null,
          content: text,
          thinking: null,
          toolCalls: [],
          handoffMeta: null,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          costUsd: 0,
          durationMs: 0,
          status: "done",
          createdAt: Date.now(),
        },
      ]);
    }

    try {
      await api(`/api/threads/${tid}/messages`, {
        method: "POST",
        body: JSON.stringify({
          prompt: text,
          harness: harnessChoice,
          model: modelChoice || undefined,
          effort,
          permissionMode,
          pipelineId: pipelineId || null,
        }),
      });
      if (text.startsWith("/")) {
        setTimeout(() => {
          setIsRunning(false);
          void loadThreadDetail(tid!);
        }, 400);
      }
    } catch {
      setIsRunning(false);
    }
  };

  const handleCancel = async (targetId = activeThreadId) => {
    if (!targetId) return;
    await api(`/api/threads/${targetId}/cancel`, { method: "POST" });
    if (targetId === activeThreadId) {
      setIsRunning(false);
      setPipelineStage(null);
    } else if (activeThreadId) {
      void loadThreadDetail(activeThreadId);
    }
  };

  const handleQuickHandoff = async (target: HarnessId) => {
    if (!thread || handoffLoading) return;
    setHandoffLoading(true);
    try {
      await api(`/api/threads/${thread.id}/handoff`, {
        method: "POST",
        body: JSON.stringify({
          targetHarness: target,
          useHermesCompressor: settings.autoCompressHandoffWithHermes,
        }),
      });
      setHarnessChoice(target);
      setModelChoice("");
      await loadThreadDetail(thread.id);
    } finally {
      setHandoffLoading(false);
    }
  };

  // A usage-limit note's button: hand the thread over and re-run its last request there.
  const handleContinueOn = async (target: HarnessId) => {
    if (!thread || isRunning || handoffLoading) return;
    setHandoffLoading(true);
    setIsRunning(true);
    try {
      await api(`/api/threads/${thread.id}/continue`, {
        method: "POST",
        body: JSON.stringify({
          targetHarness: target,
          useHermesCompressor: settings.autoCompressHandoffWithHermes,
        }),
      });
      setHarnessChoice(target);
      setModelChoice("");
    } catch {
      setIsRunning(false);
    } finally {
      setHandoffLoading(false);
    }
  };

  // Only the newest limit note offers buttons; older ones are history. A later reply also retires it.
  const latestLimitNoteId = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === "system" && m.notice?.kind === "usage_limit") return m.id;
      if (m.role === "assistant" && m.status === "done") return null;
    }
    return null;
  })();

  const handleSaveGoal = async () => {
    if (!thread) return;
    const updated = await api<UnifiedThread>(`/api/threads/${thread.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        sharedContext: {
          ...thread.sharedContext,
          goal: goalDraft,
          lastUpdatedBy: "user",
          lastUpdatedAt: Date.now(),
        },
      }),
    });
    setThread(updated);
  };

  const handleAddDecision = async () => {
    if (!thread || !decisionInput.trim()) return;
    const updated = await api<UnifiedThread>(`/api/threads/${thread.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        sharedContext: {
          ...thread.sharedContext,
          decisions: [...thread.sharedContext.decisions, decisionInput.trim()],
          lastUpdatedBy: "user",
          lastUpdatedAt: Date.now(),
        },
      }),
    });
    setThread(updated);
    setDecisionInput("");
  };

  const handleToggleSkillQuick = async (skill: SharedSkill) => {
    if (!project) return;
    const next = !skill.enabledForProject;
    await api(`/api/projects/${encodeURIComponent(project.id)}/skills/${skill.id}`, {
      method: "PUT",
      body: JSON.stringify({
        enabled: next,
        mode: skill.projectMode || skill.activeMode,
      }),
    });
    await onReloadSkills();
    notify(
      `${skill.slashCommand} ${next ? tr("enabled", "활성화됨") : tr("disabled", "비활성화됨")}`
    );
  };

  const handleToggleWorktree = async () => {
    if (!thread) return;
    const updated = await api<UnifiedThread>(`/api/threads/${thread.id}`, {
      method: "PATCH",
      body: JSON.stringify({ useWorktree: !thread.useWorktree }),
    });
    setThread(updated);
  };

  return (
    <div className="relative flex h-full min-h-0 flex-1 overflow-hidden">
      {/* Left Thread & Sub-Session Tree */}
      {!threadsPaneCollapsed && (
        <>
          <div
            style={{ width: `${threadsWidth}px` }}
            className="flex shrink-0 flex-col border-r border-line bg-deep"
          >
        {/* In-Workspace Project Switcher */}
        <div className="border-b border-line px-3 py-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-3">
              <FolderGit2 className="h-3.5 w-3.5" strokeWidth={1.5} />
              {tr("Workspace Project", "워크스페이스 프로젝트")}
            </span>
            <button
              type="button"
              onClick={() => {
                setNewProjError(null);
                setShowAddProject(true);
              }}
              className="rounded border border-line bg-canvas px-1.5 py-0.5 text-[10.5px] text-ink-2 transition-colors hover:border-line-strong hover:text-ink"
              title={tr("Add a new local project folder", "새 로컬 프로젝트 폴더 추가")}
            >
              + {tr("Add", "추가")}
            </button>
          </div>
          <select
            value={project?.id ?? ""}
            onChange={(e) => handleSwitchProject(e.target.value)}
            aria-label={tr("Switch workspace project", "워크스페이스 프로젝트 전환")}
            className="surface-input h-8 w-full px-2 text-[12.5px] font-medium"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          {project ? (
            <div
              className="truncate font-mono text-[10.5px] text-ink-3"
              title={project.path}
            >
              {project.path}
            </div>
          ) : (
            <div className="text-[11px] text-ink-3">
              {tr("Add a project folder to start.", "시작하려면 프로젝트 폴더를 추가하세요.")}
            </div>
          )}
        </div>

        <div className="flex h-11 items-center justify-between border-b border-line px-3">
          <span className="text-[12.5px] font-medium text-ink">
            {tr("Threads · Subs", "스레드 · 서브 세션")}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleNewThread}
              className="btn-secondary inline-flex h-7 items-center gap-1 px-2 text-[11.5px]"
            >
              <Plus className="h-3.5 w-3.5 text-ink-2" strokeWidth={1.5} />
              {tr("New", "새 스레드")}
            </button>
            <button
              type="button"
              onClick={toggleThreadsPane}
              aria-label={tr("Close threads panel", "스레드 목록 닫기")}
              title={tr("Close threads panel", "스레드 목록 닫기")}
              className="flex h-7 w-7 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-card hover:text-ink"
            >
              <PanelLeftClose className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
          {rootThreads.length === 0 ? (
            <div className="rounded-lg border border-dashed border-line p-4 text-center text-[12px] text-ink-3">
              {tr("No threads yet", "생성된 스레드가 없습니다")}
            </div>
          ) : (
            rootThreads.map((t) => {
              const meta = HARNESS_META[t.activeHarness];
              const selected = t.id === activeThreadId;
              const children = childrenMap.get(t.id) ?? [];

              return (
                <div key={t.id} className="space-y-1">
                  <div
                    onClick={() => onSelectThread(t.id)}
                    className={`group flex cursor-pointer items-start justify-between gap-2 rounded-lg px-2.5 py-2 transition-colors duration-150 ${
                      selected ? "bg-raised" : "hover:bg-card"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: meta.dotColor }}
                        />
                        <span className="truncate text-[13px] font-medium text-ink">
                          {t.title}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-2 pl-4 font-mono text-[11px] tabular-nums text-ink-3">
                        <span>{formatTokens(t.totalInputTokens + t.totalOutputTokens)} tok</span>
                        {children.length > 0 && (
                          <span className="text-ink-2">
                            {tr(`Sub ${formatNumber(children.length)}`, `서브 ${formatNumber(children.length)}`)}
                          </span>
                        )}
                        <span className="ml-auto">{formatRelativeTime(t.updatedAt)}</span>
                      </div>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteThread(t.id);
                      }}
                      className="rounded p-1 text-ink-3 opacity-0 transition-opacity duration-150 group-hover:opacity-100 hover:bg-canvas hover:text-negative"
                      title={tr("Delete", "삭제")}
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                    </button>
                  </div>

                  {/* Nested Child Sub-Sessions */}
                  {children.length > 0 && (
                    <div className="ml-3 border-l border-line pl-2.5 space-y-1">
                      {children.map((sub) => {
                        const sm = HARNESS_META[sub.activeHarness];
                        const subSelected = sub.id === activeThreadId;
                        return (
                          <div
                            key={sub.id}
                            onClick={() => onSelectThread(sub.id)}
                            className={`group flex cursor-pointer items-start justify-between gap-1.5 rounded-md px-2 py-1.5 transition-colors duration-150 ${
                              subSelected ? "bg-raised" : "hover:bg-card"
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                {sub.status === "running" ? (
                                  <Loader2
                                    className="h-3 w-3 shrink-0 animate-spin text-ink"
                                    strokeWidth={1.5}
                                  />
                                ) : (
                                  <span
                                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                                    style={{ backgroundColor: sm.dotColor }}
                                  />
                                )}
                                <span className="truncate text-[12px] text-ink">
                                  {sub.title}
                                </span>
                              </div>
                              <div className="mt-0.5 flex items-center gap-2 pl-3 font-mono text-[10.5px] tabular-nums text-ink-3">
                                <span>{sub.subagentRole || tr("Sub", "서브")}</span>
                                {sub.mergedIntoParentAt && (
                                  <span className="text-accent">{tr("Merged", "병합됨")}</span>
                                )}
                                <span className="ml-auto">
                                  {formatTokens(sub.totalInputTokens + sub.totalOutputTokens)}
                                </span>
                              </div>
                            </div>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleDeleteThread(sub.id);
                              }}
                              className="rounded p-0.5 text-ink-3 opacity-0 group-hover:opacity-100 hover:text-negative"
                              title={tr("Delete sub-session", "서브 세션 삭제")}
                            >
                              <Trash2 className="h-3 w-3" strokeWidth={1.5} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
          </div>
          <ResizeHandle
            orientation="vertical"
            onDelta={(dx) => setThreadsWidth((w) => w + dx)}
            onReset={resetThreadsWidth}
            label={tr("Resize threads panel", "스레드 목록 너비 조절")}
          />
        </>
      )}

      {/* Center Conversation Column */}
      <div className="flex min-w-0 flex-1 flex-col bg-canvas">
        <header className="flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-line px-4 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {threadsPaneCollapsed && (
              <button
                type="button"
                onClick={toggleThreadsPane}
                aria-label={tr("Open threads panel", "스레드 목록 열기")}
                title={tr("Open threads panel", "스레드 목록 열기")}
                className="mr-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-card text-ink-2 transition-colors hover:border-line-strong hover:text-ink"
              >
                <PanelLeftOpen className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>
            )}
            {projects.length > 0 && (
              <>
                <div className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-card px-2 py-0.5">
                  <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-ink-3" strokeWidth={1.5} />
                  <select
                    value={project?.id ?? ""}
                    onChange={(e) => handleSwitchProject(e.target.value)}
                    aria-label={tr("Active project", "활성 프로젝트")}
                    className="max-w-[140px] cursor-pointer bg-transparent py-0.5 text-[12px] font-medium text-ink focus:outline-none"
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <span className="shrink-0 text-ink-3">/</span>
              </>
            )}
            {parentThread && (
              <>
                <button
                  onClick={() => onSelectThread(parentThread.id)}
                  className="max-w-[120px] truncate text-[12.5px] text-ink-3 hover:text-ink"
                >
                  {parentThread.title}
                </button>
                <span className="shrink-0 text-ink-3">/</span>
              </>
            )}
            <h1 className="min-w-[80px] truncate text-[14px] font-semibold text-ink">
              {thread ? thread.title : tr("Workspace", "워크스페이스")}
            </h1>
            {thread?.subagentRole && (
              <span className="shrink-0 whitespace-nowrap rounded bg-raised px-1.5 py-0.5 font-mono text-[11px] text-ink-2">
                {thread.subagentRole}
              </span>
            )}
          </div>

          {thread && (
            <div className="flex flex-wrap items-center gap-1">
              {thread.parentThreadId && (
                <button
                  disabled={mergingId === thread.id}
                  onClick={() => void handleMergeSubSession(thread.id)}
                  className="btn-primary mr-0.5 inline-flex h-7.5 shrink-0 whitespace-nowrap items-center gap-1 px-2.5 text-[11.5px]"
                >
                  <GitMerge className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                  {mergingId === thread.id ? tr("Merging", "병합 중") : tr("Merge", "병합")}
                </button>
              )}

              {ALL_HARNESSES.map((h) => {
                const m = HARNESS_META[h];
                const isCur = thread.activeHarness === h;
                return (
                  <button
                    key={h}
                    disabled={handoffLoading || isCur}
                    onClick={() => handleQuickHandoff(h)}
                    className={`inline-flex h-7.5 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg border px-2 text-[11.5px] transition-colors duration-150 ${
                      isCur
                        ? "border-line-strong bg-raised text-ink"
                        : "border-line bg-card text-ink-2 hover:border-line-strong hover:text-ink"
                    }`}
                    title={
                      isCur
                        ? tr("Active harness", "현재 활성 하네스")
                        : tr(
                            `Compress context and switch to ${m.label}`,
                            `문맥을 압축해 ${m.label}로 전환`
                          )
                    }
                  >
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: m.dotColor }}
                    />
                    <span>{m.label}</span>
                  </button>
                );
              })}

              <button
                onClick={() =>
                  setInspectTarget({ source: "orchestrator", id: thread.id })
                }
                className="ml-0.5 inline-flex h-7.5 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg border border-line bg-card px-2 text-[11.5px] text-ink-2 transition-colors duration-150 hover:border-line-strong hover:text-ink"
                title={tr(
                  "Inspect goal, deliverables, changed files, and sub-sessions",
                  "이 세션의 목표·결과물·변경 파일·서브 세션 시각화 보기"
                )}
              >
                <Eye className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                <span>{tr("Output", "결과물")}</span>
              </button>

              <button
                onClick={handleToggleWorktree}
                className={`inline-flex h-7.5 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg border px-2 text-[11.5px] transition-colors duration-150 ${
                  thread.useWorktree
                    ? "border-line-strong bg-raised text-ink"
                    : "border-line bg-card text-ink-3 hover:text-ink"
                }`}
                title={tr("Run isolated in Git Worktree", "Git Worktree 격리 실행")}
              >
                <GitBranch className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                <span className="hidden 2xl:inline">Worktree</span>
                <span className="2xl:hidden">WT</span>
              </button>

              <button
                type="button"
                onClick={toggleExpandAllProcess}
                aria-pressed={expandAllProcess}
                title={
                  expandAllProcess
                    ? tr("Fold agent steps of finished replies", "완료된 답변의 과정 모두 접기")
                    : tr("Show agent steps of every reply", "모든 답변의 과정 펼치기")
                }
                className={`inline-flex h-7.5 shrink-0 items-center gap-1.5 rounded-lg border px-2 text-[12px] transition-colors duration-150 ${
                  expandAllProcess
                    ? "border-line-strong bg-raised text-ink"
                    : "border-line bg-card text-ink-3 hover:text-ink"
                }`}
              >
                {expandAllProcess ? (
                  <ChevronsDownUp className="h-3.5 w-3.5" strokeWidth={1.5} />
                ) : (
                  <ChevronsUpDown className="h-3.5 w-3.5" strokeWidth={1.5} />
                )}
                <span className="hidden 2xl:inline">
                  {expandAllProcess ? tr("Fold steps", "과정 접기") : tr("Show steps", "과정 펼치기")}
                </span>
              </button>

              <button
                type="button"
                onClick={toggleInspectorPane}
                aria-label={
                  inspectorCollapsed
                    ? tr("Open right inspector", "우측 인스펙터 열기")
                    : tr("Close right inspector", "우측 인스펙터 닫기")
                }
                title={
                  inspectorCollapsed
                    ? tr("Open right inspector", "우측 인스펙터 열기")
                    : tr("Close right inspector", "우측 인스펙터 닫기")
                }
                className="hidden lg:inline-flex h-7.5 w-7.5 shrink-0 items-center justify-center rounded-lg border border-line bg-card text-ink-3 transition-colors duration-150 hover:border-line-strong hover:text-ink"
              >
                {inspectorCollapsed ? (
                  <PanelRightOpen className="h-3.5 w-3.5" strokeWidth={1.5} />
                ) : (
                  <PanelRightClose className="h-3.5 w-3.5" strokeWidth={1.5} />
                )}
              </button>
            </div>
          )}
        </header>

        {toast && (
          <div className="border-b border-line bg-card px-5 py-1.5 text-[12px] text-accent">
            {toast}
          </div>
        )}

        {pipelineStage && (
          <div className="flex items-center gap-2 border-b border-line bg-card px-5 py-2 text-[12px] text-ink-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-ink" strokeWidth={1.5} />
            <span className="font-mono">
              {tr(
                `Stage ${formatNumber(pipelineStage.index + 1)} / ${formatNumber(pipelineStage.total)} · ${pipelineStage.name}`,
                `스테이지 ${formatNumber(pipelineStage.index + 1)} / ${formatNumber(pipelineStage.total)} · ${pipelineStage.name}`
              )}
            </span>
          </div>
        )}

        {/* Messages */}
        <div className="flex-1 overflow-y-auto px-6 py-6 space-y-5">
          {messages.length === 0 ? (
            <div className="mx-auto max-w-2xl pt-6 space-y-6">
              <div className="space-y-2">
                <h2 className="text-[20px] font-semibold text-ink">
                  {tr(
                    "Connect 4 coding harnesses and parallel sub-sessions in one thread",
                    "4개 코딩 하네스와 병렬 서브 세션을 하나로 연결합니다"
                  )}
                </h2>
                <p className="text-[14px] text-ink-2">
                  {tr(
                    "Fork exploration, design, testing, and implementation into parallel sub-sessions across different harnesses, then merge only the compressed results back into the parent thread.",
                    "메인 스레드에서 탐색·설계·테스트·구현을 각기 다른 하네스의 서브 세션으로 분기해 병렬 실행하고, 완료된 결과만 압축해 상위 스레드에 병합할 수 있습니다."
                  )}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[
                  {
                    key: "explore",
                    title: tr("Explore Local Codebase", "로컬 코드베이스 탐색"),
                    desc: tr(
                      "Map directory structure and core modules with a local Hermes model",
                      "Hermes 로컬 모델로 디렉터리 구조와 핵심 모듈 정리"
                    ),
                    prompt: tr(
                      "Summarize the directory structure and core module responsibilities of this project concisely",
                      "현재 프로젝트의 폴더 구조와 핵심 모듈 역할을 간결히 정리해줘"
                    ),
                    meta: "Hermes · $0",
                  },
                  {
                    key: "relay",
                    title: tr("2-Stage Token-Saving Relay", "2단계 토큰 절약 릴레이"),
                    desc: tr(
                      "Explore with Hermes, then implement with Claude via compressed brief",
                      "Hermes 탐색 후 압축 브리프로 Claude 구현"
                    ),
                    prompt: tr(
                      "Design the new feature, implement it with minimal scope, and verify with tests",
                      "새 기능을 설계하고 최소 범위로 구현한 뒤 테스트까지 검증해줘"
                    ),
                    meta: tr("Relay Pipeline", "릴레이 파이프라인"),
                    pipe: "pipe_hermes_to_claude",
                  },
                  {
                    key: "route",
                    title: tr("Routing Preview", "라우팅 미리보기"),
                    desc: tr(
                      "Simulate which harness a prompt gets routed to",
                      "프롬프트가 어느 하네스에 배치되는지 시뮬레이션"
                    ),
                    prompt: tr(
                      "/route Extract and summarize error patterns from large log files",
                      "/route 대규모 로그 파일에서 에러 패턴을 추출하고 요약해줘"
                    ),
                    meta: "/route",
                  },
                  {
                    key: "help",
                    title: tr("Slash Command Guide", "슬래시 커맨드 안내"),
                    desc: tr(
                      "View handoff, compact, diff, and budget commands",
                      "핸드오프, 압축, Diff, 예산 조회 명령 확인"
                    ),
                    prompt: "/help",
                    meta: "/help",
                  },
                ].map((s) => (
                  <button
                    key={s.key}
                    onClick={() => {
                      setPrompt(s.prompt);
                      if (s.pipe) setPipelineId(s.pipe);
                    }}
                    className="surface-card flex flex-col justify-between p-4 text-left transition-colors duration-150 hover:border-line-strong hover:bg-raised"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13.5px] font-medium text-ink">{s.title}</span>
                      <span className="font-mono text-[11px] text-ink-3">{s.meta}</span>
                    </div>
                    <p className="mt-1.5 text-[12.5px] text-ink-2">{s.desc}</p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => {
              if (msg.role === "handoff" && msg.handoffMeta) {
                return <HandoffCard key={msg.id} meta={msg.handoffMeta} />;
              }

              if (msg.role === "system") {
                const notice = msg.notice?.kind === "usage_limit" ? msg.notice : null;
                const offerTargets =
                  notice && !notice.autoSwitchedTo && msg.id === latestLimitNoteId
                    ? notice.targets
                    : [];
                return (
                  <div key={msg.id} className="surface-card px-4 py-3 text-[13px] text-ink-2">
                    <MarkdownView content={msg.content} />
                    {offerTargets.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        {offerTargets.map((h) => {
                          const m = HARNESS_META[h];
                          return (
                            <button
                              key={h}
                              disabled={isRunning || handoffLoading}
                              onClick={() => void handleContinueOn(h)}
                              className="inline-flex h-7.5 items-center gap-1.5 rounded-lg border border-line bg-card px-2.5 text-[12px] text-ink transition-colors duration-150 hover:border-line-strong disabled:opacity-50"
                              title={tr(
                                `Hand this thread's context to ${m.label} and re-run the last request`,
                                `이 스레드의 문맥을 ${m.label}로 넘기고 마지막 요청을 다시 실행`
                              )}
                            >
                              <span
                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                style={{ backgroundColor: m.dotColor }}
                              />
                              {tr(`Continue on ${m.label}`, `${m.label}로 이어서`)}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              }

              if (msg.role === "user") {
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div className="max-w-[80%] rounded-xl border border-line bg-raised px-4 py-2.5 text-[14px] text-ink whitespace-pre-wrap">
                      {msg.content}
                    </div>
                  </div>
                );
              }

              const meta = msg.harness ? HARNESS_META[msg.harness] : HARNESS_META.hermes;
              const thinkOpen = Boolean(expandedThinking[msg.id]);
              const hasProcess = msg.toolCalls.length > 0 || Boolean(msg.thinking);
              // Open while working; folded once finished, unless the user chose otherwise.
              const processExpanded =
                processOpen[msg.id] ?? (expandAllProcess || msg.status === "streaming");
              const runningTools = msg.toolCalls.filter((t) => t.status === "running").length;
              const failedTools = msg.toolCalls.filter(
                (t) => t.status === "error" || t.isError
              ).length;
              const lastTool = msg.toolCalls[msg.toolCalls.length - 1];
              const media = findMessageMedia(msg.toolCalls);

              return (
                <div key={msg.id} className="space-y-2">
                  <div className="flex items-center gap-2 text-[12px]">
                    <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: meta.dotColor }}
                      />
                      {meta.label}
                    </span>
                    {msg.model && (
                      <span className="font-mono text-[12px] text-ink-3">{msg.model}</span>
                    )}
                    {msg.status === "streaming" ? (
                      <span className="inline-flex items-center gap-1 text-ink-2">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
                        {tr("Generating...", "응답 생성 중")}
                      </span>
                    ) : msg.status === "done" ? (
                      <span className="inline-flex items-center gap-1 text-accent">
                        <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                        {tr("Done", "완료")}
                      </span>
                    ) : msg.status === "error" ? (
                      <span className="inline-flex items-center gap-1 text-negative">
                        <XCircle className="h-3.5 w-3.5" strokeWidth={1.5} />
                        {tr("Failed", "실패")}
                      </span>
                    ) : msg.status === "cancelled" ? (
                      <span className="inline-flex items-center gap-1 text-ink-3">
                        <Square className="h-3 w-3" strokeWidth={1.5} />
                        {tr("Stopped", "중지됨")}
                      </span>
                    ) : null}
                    <div className="ml-auto flex items-center gap-3 font-mono text-[11px] tabular-nums text-ink-3">
                      {(msg.inputTokens > 0 || msg.outputTokens > 0) && (
                        <span>
                          {formatTokens(msg.inputTokens)} in / {formatTokens(msg.outputTokens)} out
                        </span>
                      )}
                      {msg.cacheReadTokens > 0 && (
                        <span className="text-accent">
                          cache {formatTokens(msg.cacheReadTokens)}
                        </span>
                      )}
                      <span>{formatUsd(msg.costUsd)}</span>
                      {msg.durationMs > 0 && <span>{formatDuration(msg.durationMs)}</span>}
                    </div>
                  </div>

                  {hasProcess && (
                    <div className="overflow-hidden rounded-lg border border-line bg-canvas">
                      <button
                        type="button"
                        onClick={() => setProcessOpen((p) => ({ ...p, [msg.id]: !processExpanded }))}
                        aria-expanded={processExpanded}
                        className="flex h-8 w-full items-center gap-2 px-3 text-[12px] text-ink-2 hover:bg-card"
                      >
                        {processExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                        )}
                        {runningTools > 0 ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-ink-2" strokeWidth={1.5} />
                        ) : failedTools > 0 ? (
                          <XCircle className="h-3.5 w-3.5 text-negative" strokeWidth={1.5} />
                        ) : null}
                        <span>
                          {tr(
                            `${msg.toolCalls.length} step${msg.toolCalls.length === 1 ? "" : "s"}${msg.thinking ? " · reasoning" : ""}`,
                            `과정 ${formatNumber(msg.toolCalls.length)}단계${msg.thinking ? " · 추론" : ""}`
                          )}
                          {failedTools > 0 && (
                            <span className="text-negative">
                              {tr(` · ${failedTools} failed`, ` · ${formatNumber(failedTools)}개 실패`)}
                            </span>
                          )}
                        </span>
                        {!processExpanded && lastTool && (
                          <span className="min-w-0 flex-1 truncate text-left font-mono text-[11.5px] text-ink-3">
                            {lastTool.name}
                          </span>
                        )}
                      </button>
                      {processExpanded && (
                        <div className="space-y-1.5 border-t border-line p-2">
                      {msg.thinking && (
                        <div className="overflow-hidden rounded-lg border border-line bg-card">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedThinking((p) => ({ ...p, [msg.id]: !p[msg.id] }))
                            }
                            className="flex h-8 w-full items-center gap-2 px-3 text-[12px] text-ink-2 hover:bg-raised/60"
                          >
                            {thinkOpen ? (
                              <ChevronDown className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                            )}
                            <span>
                              {tr(
                                `Reasoning (${formatNumber(msg.thinking.length)} chars)`,
                                `추론 과정 (${formatNumber(msg.thinking.length)}자)`
                              )}
                            </span>
                          </button>
                          {thinkOpen && (
                            <pre className="max-h-60 overflow-auto border-t border-line bg-deep p-3 font-mono text-[11.5px] text-ink-2 whitespace-pre-wrap">
                              {msg.thinking}
                            </pre>
                          )}
                        </div>
                      )}

                      {msg.toolCalls.length > 0 && (
                        <div className="space-y-1.5">
                          {msg.toolCalls.map((tc) => (
                            <ToolCallCard key={tc.id} tool={tc} />
                          ))}
                        </div>
                      )}
                        </div>
                      )}
                    </div>
                  )}

                  {media.length > 0 && (
                    <MediaThumbs paths={media} projectId={project?.id} onOpen={openPreview} />
                  )}

                  <div className="surface-card px-4 py-3.5">
                    <MarkdownView content={msg.content || (msg.status === "streaming" ? "…" : "")} />
                  </div>
                </div>
              );
            })
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Composer */}
        <ResizeHandle
          orientation="horizontal"
          reverse
          onDelta={(dy) => setComposerHeight((h) => h + dy)}
          onReset={resetComposerHeight}
          label={tr("Resize prompt input height", "입력창 높이 조절")}
        />
        <div className="border-t border-line bg-deep px-5 py-3 space-y-2.5">
          {routePreview && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-card px-3 py-2 text-[12px]">
              <div className="flex min-w-0 items-center gap-2 text-ink-2">
                <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-ink-3" strokeWidth={1.5} />
                <span className="truncate">
                  {routePreview.roleName ? (
                    <>
                      {tr("Role", "역할")} <code className="text-ink">{routePreview.roleName}</code> →{" "}
                    </>
                  ) : (
                    <>
                      {tr("Purpose", "목적")} <code className="text-ink">{routePreview.purpose}</code> →{" "}
                    </>
                  )}
                  <span className="inline-flex items-center gap-1 font-medium text-ink">
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: HARNESS_META[routePreview.harness].dotColor }}
                    />
                    {HARNESS_META[routePreview.harness].label}
                  </span>{" "}
                  <code className="text-ink-2">{routePreview.model}</code>
                </span>
                <span className="hidden md:inline truncate text-ink-3">
                  · {routePreview.reason}
                </span>
              </div>
              <span className="shrink-0 font-mono text-[12px] tabular-nums text-accent">
                {tr("Saved", "절감")} {formatPercent(routePreview.estimatedSavingsPct)}
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <div className="inline-flex rounded-lg border border-line bg-canvas p-0.5">
              {(["auto", ...ALL_HARNESSES] as const).map((h) => {
                const active = harnessChoice === h && !pipelineId;
                return (
                  <button
                    key={h}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setPipelineId("");
                      setHarnessChoice(h);
                      setModelChoice("");
                    }}
                    className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 font-medium transition-colors duration-150 ${
                      active ? "bg-raised text-ink" : "text-ink-3 hover:text-ink"
                    }`}
                  >
                    {h !== "auto" && (
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: HARNESS_META[h].dotColor }}
                      />
                    )}
                    <span>{h === "auto" ? tr("Auto", "자동") : HARNESS_META[h].label}</span>
                  </button>
                );
              })}
            </div>

            {harnessChoice !== "auto" && !pipelineId && (
              <ModelSelect
                harness={harnessChoice}
                harnesses={harnesses}
                value={modelChoice}
                onChange={setModelChoice}
                allowEmpty
                emptyLabel={tr("Default model", "기본 모델")}
                className="h-8 max-w-[200px]"
              />
            )}

            <select
              aria-label={tr("Effort", "추론 강도")}
              value={effort}
              onChange={(e) => setEffort(e.target.value as EffortLevel)}
              className="surface-input h-8 px-2.5 text-[12px]"
            >
              <option value="low">Effort: low</option>
              <option value="medium">Effort: medium</option>
              <option value="high">Effort: high</option>
              <option value="xhigh">Effort: xhigh</option>
              <option value="max">Effort: max</option>
            </select>

            <select
              aria-label={tr("Permission mode", "권한 모드")}
              value={permissionMode}
              onChange={(e) => setPermissionMode(e.target.value as PermissionMode)}
              className="surface-input h-8 px-2.5 text-[12px]"
            >
              <option value="acceptEdits">{tr("Permission: Accept Edits", "권한: Accept Edits")}</option>
              <option value="plan">{tr("Permission: Plan", "권한: Plan")}</option>
              <option value="auto">{tr("Permission: Auto", "권한: Auto")}</option>
              <option value="bypass">{tr("Permission: Bypass", "권한: Bypass")}</option>
            </select>

            <select
              aria-label={tr("Pipeline", "파이프라인")}
              value={pipelineId}
              onChange={(e) => setPipelineId(e.target.value)}
              className="surface-input h-8 max-w-[210px] px-2.5 text-[12px]"
            >
              <option value="">{tr("Single turn", "단일 턴")}</option>
              {pipelines.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.projectId
                    ? `${tr("[Project]", "[프로젝트]")} ${p.name}`
                    : `${tr("Relay:", "릴레이:")} ${p.name}`}
                </option>
              ))}
            </select>

            <div className="hidden lg:flex flex-wrap items-center gap-1.5">
              {skills
                .filter((s) => ["graphify", "ponytail", "caveman"].includes(s.slug))
                .map((s) => {
                  const on = Boolean(s.enabledForProject);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => void handleToggleSkillQuick(s)}
                      className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md border px-2 py-1 font-mono text-[11px] transition-colors duration-150 ${
                        on
                          ? "border-accent/40 bg-accent/10 text-accent"
                          : "border-line bg-card text-ink-3 hover:border-line-strong hover:text-ink"
                      }`}
                      title={tr(
                        `${s.name} — click to toggle for this project`,
                        `${s.name} — 클릭해 현재 프로젝트에서 켜기/끄기`
                      )}
                    >
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${on ? "bg-accent" : "bg-ink-3/40"}`}
                      />
                      {s.slashCommand}
                    </button>
                  );
                })}
              {["/handoff claude", "/compact", "/diff"].map((sc) => (
                <button
                  key={sc}
                  type="button"
                  onClick={() => setPrompt(sc)}
                  className="shrink-0 whitespace-nowrap rounded-md border border-line bg-card px-2 py-1 font-mono text-[11px] text-ink-3 transition-colors duration-150 hover:border-line-strong hover:text-ink"
                >
                  {sc}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-end gap-2">
            <textarea
              aria-label={tr("Message", "메시지")}
              style={{ height: `${composerHeight}px` }}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder={tr(
                "Message or slash command (Enter to run, Shift+Enter for newline)",
                "메시지 또는 슬래시 커맨드 입력 (Enter 실행, Shift+Enter 줄바꿈)"
              )}
              className="surface-input flex-1 resize-none px-3.5 py-2.5 text-[13.5px] placeholder:text-ink-3"
            />
            {isRunning ? (
              <button
                onClick={() => void handleCancel()}
                className="inline-flex h-11 items-center gap-1.5 rounded-lg border border-negative/40 bg-negative/15 px-4 text-[13px] font-medium text-negative transition-colors duration-150 hover:bg-negative/25"
              >
                <Square className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                {tr("Stop", "중단")}
              </button>
            ) : (
              <button
                onClick={handleSend}
                disabled={!prompt.trim()}
                className="btn-primary inline-flex h-11 items-center gap-1.5 px-4 text-[13px]"
              >
                <Send className="h-3.5 w-3.5" strokeWidth={1.5} />
                {tr("Run", "실행")}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Right Inspector: Sub-Sessions / Context / Diff / Tokens */}
      {!inspectorCollapsed && (
        <>
          <ResizeHandle
            orientation="vertical"
            reverse
            onDelta={(dx) => setInspectorWidth((w) => w + dx)}
            onReset={resetInspectorWidth}
            label={tr("Resize right inspector", "우측 인스펙터 너비 조절")}
            className="hidden lg:block"
          />
          <aside
            style={{ width: `${inspectorWidth}px` }}
            className="hidden lg:flex shrink-0 flex-col border-l border-line bg-deep"
          >
        <div className="flex h-10 shrink-0 items-center gap-0.5 border-b border-line px-2">
          {(
            [
              { id: "terminal", label: tr("Terminal", "터미널"), Icon: SquareTerminal },
              { id: "browser", label: tr("Browser", "브라우저"), Icon: Globe },
              { id: "preview", label: tr("Preview", "미리보기"), Icon: ImageIcon },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = inspectorTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => openPane(id)}
                aria-pressed={active}
                className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] transition-colors duration-150 ${
                  active ? "bg-raised text-ink" : "text-ink-3 hover:bg-card hover:text-ink"
                }`}
              >
                <Icon className="h-3.5 w-3.5" strokeWidth={1.5} />
                {label}
              </button>
            );
          })}
        </div>
        <div className="grid h-11 shrink-0 grid-cols-4 border-b border-line text-[12px]">
          {[
            {
              id: "subs",
              label: tr(
                `Subs (${formatNumber(subSessions.length)})`,
                `서브 (${formatNumber(subSessions.length)})`
              ),
            },
            { id: "context", label: tr("Context", "컨텍스트") },
            {
              id: "diff",
              label: gitSnap?.dirtyCount ? `Diff (${formatNumber(gitSnap.dirtyCount)})` : "Diff",
            },
            { id: "tokens", label: tr("Tokens", "토큰") },
          ].map((tab) => {
            const active = inspectorTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setInspectorTab(tab.id as typeof inspectorTab)}
                className={`border-b-2 font-medium transition-colors duration-150 ${
                  active
                    ? "border-ink text-ink"
                    : "border-transparent text-ink-3 hover:text-ink"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Tool panes: kept mounted after first open so their state survives tab switches. */}
        {mountedPanes.terminal && (
          <div className={inspectorTab === "terminal" ? "min-h-0 flex-1" : "hidden"}>
            <TerminalPane initialCwd={thread?.worktreePath || project?.path || "~"} />
          </div>
        )}
        {mountedPanes.browser && (
          <div className={inspectorTab === "browser" ? "min-h-0 flex-1" : "hidden"}>
            <BrowserPane />
          </div>
        )}
        {mountedPanes.preview && (
          <div className={inspectorTab === "preview" ? "min-h-0 flex-1" : "hidden"}>
            <PreviewPane
              path={previewPath}
              recent={threadMedia}
              projectId={project?.id}
              onSelect={setPreviewPath}
            />
          </div>
        )}

        <div
          className={`flex-1 overflow-y-auto p-4 space-y-4 text-[12.5px] ${
            inspectorTab === "terminal" || inspectorTab === "browser" || inspectorTab === "preview"
              ? "hidden"
              : ""
          }`}
        >
          {inspectorTab === "subs" && thread && (
            <>
              <div className="flex items-center justify-between">
                <span className="font-medium text-ink">
                  {tr("Parallel Sub-Sessions", "병렬 서브 세션 관리")}
                </span>
                <button
                  onClick={() => setShowSubForm((v) => !v)}
                  className="btn-primary inline-flex h-7 items-center gap-1 px-2.5 text-[11.5px]"
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
                  {tr("Fork", "분기 생성")}
                </button>
              </div>

              {parentThread && (
                <div className="surface-card flex items-center justify-between p-3 text-[12px]">
                  <div className="min-w-0">
                    <div className="text-[11px] text-ink-3">{tr("Parent Thread", "상위 스레드")}</div>
                    <div className="truncate font-medium text-ink">{parentThread.title}</div>
                  </div>
                  <button
                    onClick={() => onSelectThread(parentThread.id)}
                    className="btn-secondary h-7 shrink-0 px-2.5 text-[11px]"
                  >
                    {tr("Open", "이동")}
                  </button>
                </div>
              )}

              {showSubForm && (
                <div className="surface-card p-3.5 space-y-3">
                  <div className="flex flex-wrap gap-1.5">
                    {(roles.length > 0
                      ? roles.map((r) => ({
                          key: r.id,
                          label: r.name,
                          roleName: r.name,
                          harness: r.harness,
                          model: r.model,
                        }))
                      : SUB_ROLE_PRESETS.map((p) => ({
                          key: p.key,
                          label: tr(p.en, p.ko),
                          roleName: tr(p.roleEn, p.roleKo),
                          harness: p.harness,
                          model: p.model,
                        }))
                    ).map((p) => (
                      <button
                        key={p.key}
                        type="button"
                        onClick={() => {
                          setSubRole(p.roleName);
                          setSubHarness(p.harness);
                          setSubModel(p.model);
                        }}
                        className="inline-flex items-center gap-1 rounded border border-line bg-canvas px-2 py-1 text-[11px] text-ink-2 hover:text-ink"
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: HARNESS_META[p.harness].dotColor }}
                        />
                        {p.label}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <input
                      value={subRole}
                      onChange={(e) => setSubRole(e.target.value)}
                      placeholder={tr("Role (e.g. Code Explore)", "역할 (예: 코드 탐색)")}
                      className="surface-input h-8 px-2.5 text-[12px]"
                    />
                    <select
                      value={subHarness}
                      onChange={(e) => {
                        const h = e.target.value as HarnessId;
                        setSubHarness(h);
                        setSubModel(pickDefaultModelForHarness(h, harnesses));
                      }}
                      className="surface-input h-8 px-2 text-[12px]"
                    >
                      {ALL_HARNESSES.map((h) => (
                        <option key={h} value={h}>
                          {HARNESS_META[h].label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <ModelSelect
                    harness={subHarness}
                    harnesses={harnesses}
                    value={subModel}
                    onChange={setSubModel}
                    className="h-8 w-full"
                    placeholder={tr("Enter model ID", "모델 ID 입력")}
                  />

                  <textarea
                    rows={3}
                    value={subPrompt}
                    onChange={(e) => setSubPrompt(e.target.value)}
                    placeholder={tr(
                      "Prompt to delegate to sub-session (leave empty to create idle)",
                      "서브 세션에 위임할 작업 프롬프트 (비워두면 대기 상태로 생성)"
                    )}
                    className="surface-input w-full p-2.5 text-[12px]"
                  />

                  <div className="space-y-1.5 text-[11.5px] text-ink-2">
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={subInherit}
                        onChange={(e) => setSubInherit(e.target.checked)}
                      />
                      <span>{tr("Inherit compressed parent context", "상위 스레드 컨텍스트 압축 상속")}</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={subWorktree}
                        onChange={(e) => setSubWorktree(e.target.checked)}
                      />
                      <span>{tr("Run isolated in Git Worktree", "독립 Git Worktree 격리 실행")}</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={subRunNow}
                        onChange={(e) => setSubRunNow(e.target.checked)}
                      />
                      <span>{tr("Run in background immediately", "생성 즉시 백그라운드 실행")}</span>
                    </label>
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      onClick={() => setShowSubForm(false)}
                      className="btn-secondary h-8 px-3 text-[12px]"
                    >
                      {tr("Cancel", "취소")}
                    </button>
                    <button
                      onClick={() => void handleSpawnSubSession()}
                      className="btn-primary h-8 px-3 text-[12px]"
                    >
                      {tr("Create Sub-Session", "서브 세션 생성")}
                    </button>
                  </div>
                </div>
              )}

              {subSessions.length === 0 ? (
                <div className="rounded-lg border border-dashed border-line p-5 text-center text-[12px] text-ink-3">
                  {isEn ? (
                    <>
                      No sub-sessions yet. Click <strong className="text-ink">Fork</strong> above to delegate parallel work.
                    </>
                  ) : (
                    <>
                      하위 서브 세션이 없습니다. 우측 상단 <strong className="text-ink">분기 생성</strong>으로 병렬 작업을 위임하세요.
                    </>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {subSessions.map((sub) => {
                    const sm = HARNESS_META[sub.activeHarness];
                    return (
                      <div key={sub.id} className="surface-card p-3 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              {sub.running || sub.status === "running" ? (
                                <Loader2
                                  className="h-3.5 w-3.5 shrink-0 animate-spin text-ink"
                                  strokeWidth={1.5}
                                />
                              ) : (
                                <span
                                  className="h-2 w-2 shrink-0 rounded-full"
                                  style={{ backgroundColor: sm.dotColor }}
                                />
                              )}
                              <span className="truncate font-medium text-ink">{sub.title}</span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-ink-3">
                              <span>{sm.label}</span>
                              {sub.subagentRole && <span>· {sub.subagentRole}</span>}
                              <span>
                                {formatTokens(sub.totalInputTokens + sub.totalOutputTokens)} tok
                              </span>
                              {sub.mergedIntoParentAt && (
                                <span className="text-accent">{tr("Merged", "병합됨")}</span>
                              )}
                            </div>
                          </div>
                        </div>

                        {sub.lastMessagePreview && (
                          <div className="line-clamp-2 rounded bg-canvas p-2 text-[11.5px] text-ink-2">
                            {sub.lastMessagePreview}
                          </div>
                        )}

                        <div className="flex items-center gap-1.5 pt-1">
                          <button
                            onClick={() =>
                              setInspectTarget({ source: "orchestrator", id: sub.id })
                            }
                            className="btn-secondary inline-flex h-7 items-center justify-center gap-1 px-2 text-[11px]"
                            title={tr("Inspect content & deliverables", "내용 · 결과물 시각화 보기")}
                          >
                            <Eye className="h-3 w-3 text-ink-2" strokeWidth={1.5} />
                            {tr("Output", "결과")}
                          </button>
                          <button
                            onClick={() => onSelectThread(sub.id)}
                            className="btn-secondary h-7 flex-1 text-[11px]"
                          >
                            {tr("Open", "열기")}
                          </button>
                          {sub.running || sub.status === "running" ? (
                            <button
                              onClick={() => void handleCancel(sub.id)}
                              className="btn-secondary h-7 px-2 text-[11px] text-negative"
                            >
                              {tr("Stop", "중단")}
                            </button>
                          ) : (
                            <button
                              disabled={mergingId === sub.id}
                              onClick={() => void handleMergeSubSession(sub.id)}
                              className="btn-primary h-7 px-2.5 text-[11px]"
                            >
                              {mergingId === sub.id ? tr("Merging", "병합 중") : tr("Merge", "병합")}
                            </button>
                          )}
                          <button
                            onClick={() => void handleDeleteThread(sub.id)}
                            className="btn-secondary flex h-7 w-7 shrink-0 items-center justify-center hover:text-negative"
                            title={tr("Delete", "삭제")}
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {inspectorTab === "context" && thread && (
            <>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-ink">{tr("Shared Goal", "공유 목표")}</span>
                  <button
                    onClick={handleSaveGoal}
                    className="text-[12px] text-ink-2 hover:text-ink"
                  >
                    {tr("Save", "저장")}
                  </button>
                </div>
                <textarea
                  rows={3}
                  value={goalDraft}
                  onChange={(e) => setGoalDraft(e.target.value)}
                  className="surface-input w-full p-2.5 text-[12.5px]"
                  placeholder={tr(
                    "Goal shared across handoffs and forked sub-sessions",
                    "핸드오프 및 서브 세션 분기 시 공통 전달될 목표"
                  )}
                />
              </div>

              <div className="space-y-2">
                <span className="font-medium text-ink">
                  {tr("Confirmed Decisions", "확정된 결정사항")}
                </span>
                <div className="space-y-1.5">
                  {thread.sharedContext.decisions.length === 0 ? (
                    <div className="text-[12px] text-ink-3">
                      {tr("No recorded decisions", "기록된 결정사항이 없습니다")}
                    </div>
                  ) : (
                    thread.sharedContext.decisions.map((d, i) => (
                      <div
                        key={i}
                        className="rounded-lg border border-line bg-card px-3 py-2 text-[12px] text-ink-2"
                      >
                        {d}
                      </div>
                    ))
                  )}
                </div>
                <div className="flex gap-1.5 pt-1">
                  <input
                    value={decisionInput}
                    onChange={(e) => setDecisionInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && void handleAddDecision()}
                    placeholder={tr("Add decision", "결정사항 추가")}
                    className="surface-input h-8 flex-1 px-2.5 text-[12px]"
                  />
                  <button onClick={handleAddDecision} className="btn-secondary h-8 px-2.5 text-[12px]">
                    {tr("Add", "추가")}
                  </button>
                </div>
              </div>

              {thread.sharedContext.compressedSummary && (
                <div className="space-y-2">
                  <span className="font-medium text-ink">
                    {tr("Latest Handoff Summary", "최근 핸드오프 요약")}
                  </span>
                  <div className="max-h-60 overflow-y-auto rounded-lg border border-line bg-canvas p-3 text-[12px] text-ink-2 whitespace-pre-wrap">
                    {thread.sharedContext.compressedSummary}
                  </div>
                </div>
              )}
            </>
          )}

          {inspectorTab === "diff" && (
            <div className="space-y-3">
              {!gitSnap?.isGitRepo ? (
                <div className="text-ink-3">{tr("Not a Git repository", "Git 저장소가 아닙니다")}</div>
              ) : (
                <>
                  <div className="flex items-center justify-between rounded-lg border border-line bg-card px-3 py-2 font-mono text-[12px]">
                    <span className="text-ink">{gitSnap.branch}</span>
                    <span className="tabular-nums text-ink-3">
                      {tr(
                        `${formatNumber(gitSnap.dirtyCount)} changed`,
                        `변경 ${formatNumber(gitSnap.dirtyCount)}건`
                      )}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {gitSnap.changedFiles.map((f) => (
                      <div
                        key={f.file}
                        className="flex items-center gap-2 rounded bg-card px-2.5 py-1.5 font-mono text-[11.5px]"
                      >
                        <span className="w-5 text-[#d99b52]">{f.status}</span>
                        <span className="truncate text-ink-2">{f.file}</span>
                      </div>
                    ))}
                  </div>
                  {gitSnap.diffPreview && (
                    <MarkdownView content={`\`\`\`diff\n${gitSnap.diffPreview.slice(0, 6000)}\n\`\`\``} />
                  )}
                </>
              )}
            </div>
          )}

          {inspectorTab === "tokens" && thread && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-2.5">
                <div className="surface-card p-3">
                  <div className="text-[11px] text-ink-3">{tr("Input Tokens", "입력 토큰")}</div>
                  <div className="mt-1 font-mono text-[16px] font-medium tabular-nums text-ink">
                    {formatTokens(thread.totalInputTokens)}
                  </div>
                </div>
                <div className="surface-card p-3">
                  <div className="text-[11px] text-ink-3">{tr("Output Tokens", "출력 토큰")}</div>
                  <div className="mt-1 font-mono text-[16px] font-medium tabular-nums text-ink">
                    {formatTokens(thread.totalOutputTokens)}
                  </div>
                </div>
                <div className="surface-card p-3">
                  <div className="text-[11px] text-ink-3">{tr("Actual Cost", "실제 비용")}</div>
                  <div className="mt-1 font-mono text-[16px] font-medium tabular-nums text-ink">
                    {formatUsdFixed(thread.totalCostUsd)}
                  </div>
                </div>
                <div className="surface-card p-3">
                  <div className="text-[11px] text-ink-3">{tr("Est. Savings", "추정 절감액")}</div>
                  <div className="mt-1 font-mono text-[16px] font-medium tabular-nums text-accent">
                    {formatUsdFixed(thread.estimatedSavingsUsd)}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="font-medium text-ink">
                  {tr("Linked Native Sessions", "연결된 네이티브 세션")}
                </div>
                {[
                  { idKey: "hermes" as HarnessId, val: thread.hermesSessionId },
                  { idKey: "agy" as HarnessId, val: thread.agyConversationId },
                  { idKey: "claude" as HarnessId, val: thread.claudeSessionId },
                  { idKey: "codex" as HarnessId, val: thread.codexThreadId },
                ].map((s) => (
                  <div
                    key={s.idKey}
                    className="flex items-center justify-between rounded-lg border border-line bg-card px-3 py-2 font-mono text-[11px]"
                  >
                    <span className="flex items-center gap-2 text-ink-2">
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: HARNESS_META[s.idKey].dotColor }}
                      />
                      {HARNESS_META[s.idKey].label}
                    </span>
                    <span className="max-w-[155px] truncate text-ink">
                      {s.val || tr("Not linked", "미연결")}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
          </aside>
        </>
      )}

      {/* Visual Deliverable Inspector Overlay */}
      {inspectTarget && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/45"
          onClick={() => setInspectTarget(null)}
        >
          <div
            className="flex h-full max-w-[92vw] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <SessionInspectorDrawer
              target={inspectTarget}
              onClose={() => setInspectTarget(null)}
              onSelectTarget={(source, id) => setInspectTarget({ source, id })}
              onResumeOrImport={(summary) => {
                setInspectTarget(null);
                if (summary.source === "orchestrator") {
                  onSelectThread(summary.id);
                }
              }}
              onDeleteSession={async (summary) => {
                if (summary.source === "orchestrator") {
                  await handleDeleteThread(summary.id);
                  setInspectTarget(null);
                }
              }}
            />
          </div>
        </div>
      )}

      {/* Quick Add Local Project Modal (Inside Workspace) */}
      {showAddProject && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setShowAddProject(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card w-full max-w-md p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-line pb-3">
              <div>
                <h2 className="text-[15px] font-semibold text-ink">
                  {tr("Add Local Project", "로컬 프로젝트 추가")}
                </h2>
                <p className="mt-0.5 text-[12px] text-ink-3">
                  {tr(
                    "Register a local repository folder and switch to it immediately.",
                    "로컬 저장소 폴더를 등록하고 즉시 워크스페이스를 전환합니다."
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddProject(false)}
                className="btn-secondary flex h-8 w-8 items-center justify-center p-0"
              >
                <X className="h-4 w-4 text-ink-2" strokeWidth={1.5} />
              </button>
            </div>

            {newProjError && (
              <div className="rounded-lg border border-negative/35 bg-deep px-3 py-2 text-[12px] text-negative">
                {newProjError}
              </div>
            )}

            <div className="space-y-3 text-[12.5px]">
              <label className="block space-y-1 text-ink-2">
                <span>{tr("Project Name", "프로젝트 이름")}</span>
                <input
                  value={newProjName}
                  onChange={(e) => setNewProjName(e.target.value)}
                  placeholder={tr("e.g. backend-api", "예: backend-api")}
                  className="surface-input h-9 w-full px-3 text-[13px]"
                />
              </label>

              <label className="block space-y-1 text-ink-2">
                <span>{tr("Local Folder Path", "로컬 폴더 경로")}</span>
                <FolderPathInput
                  value={newProjPath}
                  onChange={setNewProjPath}
                  onPicked={(p) => setNewProjName((name) => name.trim() || folderBaseName(p))}
                  onEnter={() => void handleQuickCreateProject()}
                />
              </label>

              <label className="block space-y-1 text-ink-2">
                <span>{tr("Default Harness", "기본 하네스")}</span>
                <select
                  value={newProjHarness}
                  onChange={(e) => setNewProjHarness(e.target.value as HarnessId)}
                  className="surface-input h-9 w-full px-2.5 text-[12.5px]"
                >
                  {ALL_HARNESSES.map((h) => (
                    <option key={h} value={h}>
                      {HARNESS_META[h].label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-line pt-3">
              <button
                type="button"
                onClick={() => setShowAddProject(false)}
                className="btn-secondary h-8.5 px-3 text-[12.5px]"
              >
                {tr("Cancel", "취소")}
              </button>
              <button
                type="button"
                disabled={creatingProj || !newProjName.trim() || !newProjPath.trim()}
                onClick={() => void handleQuickCreateProject()}
                className="btn-primary inline-flex h-8.5 items-center gap-1.5 px-3.5 text-[12.5px]"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
                {creatingProj ? tr("Adding...", "추가 중...") : tr("Add & Switch", "추가 후 전환")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
