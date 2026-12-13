import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { CollapsedTopStrip, Sidebar, isSettingsTab, type NavTab } from "./components/Sidebar";
import { SettingsShell } from "./components/SettingsTabs";
import { UpdateBanner } from "./components/UpdateBanner";
import { useUpdateCheck } from "./lib/updates";
import { ResizeHandle, useResizableSize } from "./components/ResizeHandle";
import { FileViewerProvider } from "./components/FileViewerModal";
import { api, useBraidStream } from "./lib/api";
import { applyAppSettings, loadCachedSettings } from "./lib/theme";
import { I18nProvider } from "./lib/i18n";
import type {
  AppSettings,
  HarnessStatus,
  PipelinePreset,
  Project,
  ProjectRole,
  QuotaSnapshot,
  SharedSkill,
  StreamEvent,
  TelemetryOverview,
} from "./types";

const HomeView = lazy(() => import("./views/HomeView").then((m) => ({ default: m.HomeView })));
const WorkspaceView = lazy(() => import("./views/WorkspaceView").then((m) => ({ default: m.WorkspaceView })));
const TasksView = lazy(() => import("./views/TasksView").then((m) => ({ default: m.TasksView })));
const SchedulerView = lazy(() => import("./views/SchedulerView").then((m) => ({ default: m.SchedulerView })));
const TelemetryView = lazy(() => import("./views/TelemetryView").then((m) => ({ default: m.TelemetryView })));
const RoutingView = lazy(() => import("./views/RoutingView").then((m) => ({ default: m.RoutingView })));
const SessionsView = lazy(() => import("./views/SessionsView").then((m) => ({ default: m.SessionsView })));
const SkillsView = lazy(() => import("./views/SkillsView").then((m) => ({ default: m.SkillsView })));
const KnowledgeView = lazy(() => import("./views/KnowledgeView").then((m) => ({ default: m.KnowledgeView })));
const ProjectsMcpView = lazy(() => import("./views/ProjectsMcpView").then((m) => ({ default: m.ProjectsMcpView })));
const SettingsView = lazy(() => import("./views/SettingsView").then((m) => ({ default: m.SettingsView })));


// ⌘1..⌘6, matching the sidebar order. Scheduler, Sessions, Skills and Projects live in Settings.
const TAB_KEYS: NavTab[] = ["home", "workspace", "tasks", "telemetry", "routing", "knowledge"];

export function App() {
  const [activeTab, setActiveTab] = useState<NavTab>("home");
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("braid_sidebar_collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [sidebarWidth, setSidebarWidth, resetSidebarWidth] = useResizableSize(
    "braid_pane_sidebar_w",
    240,
    188,
    380
  );
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [harnesses, setHarnesses] = useState<HarnessStatus[]>([]);
  const [pipelines, setPipelines] = useState<PipelinePreset[]>([]);
  const [projectRoles, setProjectRoles] = useState<ProjectRole[]>([]);
  const [sharedSkills, setSharedSkills] = useState<SharedSkill[]>([]);
  const [quota, setQuota] = useState<QuotaSnapshot | null>(null);
  const [quotaLoading, setQuotaLoading] = useState(false);
  const [todaySavedUsd, setTodaySavedUsd] = useState(0);
  const [lastEvent, setLastEvent] = useState<StreamEvent | null>(null);
  const [settings, setSettings] = useState<AppSettings>(() => {
    const initial = loadCachedSettings();
    applyAppSettings(initial);
    return initial;
  });
  const [dbPath, setDbPath] = useState("");
  const latestSettingsRef = useRef<AppSettings>(settings);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const saveSeqRef = useRef(0);

  // Every stream event goes to subscribers synchronously, in order. `lastEvent` alone
  // can drop events: two WebSocket messages may land before React re-renders.
  const streamListenersRef = useRef(new Set<(ev: StreamEvent) => void>());
  const subscribeStream = useCallback((fn: (ev: StreamEvent) => void) => {
    streamListenersRef.current.add(fn);
    return () => {
      streamListenersRef.current.delete(fn);
    };
  }, []);
  const handleWsEvent = useCallback((ev: StreamEvent) => {
    for (const fn of streamListenersRef.current) fn(ev);
    setLastEvent(ev);
  }, []);

  const { connected } = useBraidStream(handleWsEvent);
  const update = useUpdateCheck(settings.checkForUpdates);

  const loadProjects = async () => {
    const list = await api<Project[]>("/api/projects");
    setProjects(list);
    if (list.length > 0 && (!selectedProjectId || !list.some((p) => p.id === selectedProjectId))) {
      setSelectedProjectId(list[0].id);
    }
  };

  const loadHealth = async (refresh = false) => {
    const h = await api<{ harnesses: HarnessStatus[] }>(
      `/api/health${refresh ? "?refresh=1" : ""}`
    );
    setHarnesses(h.harnesses);
  };

  const loadSettings = async () => {
    try {
      const res = await api<{ settings: AppSettings; dbPath: string }>("/api/settings");
      setDbPath(res.dbPath);
      if (saveSeqRef.current === 0) {
        latestSettingsRef.current = res.settings;
        setSettings(res.settings);
        applyAppSettings(res.settings);
      }
    } catch {
      // keep cached settings
    }
  };

  const loadProjectConfig = useCallback(async (projectId?: string) => {
    if (!projectId) {
      const [pipes, skills] = await Promise.all([
        api<PipelinePreset[]>("/api/pipelines"),
        api<SharedSkill[]>("/api/skills"),
      ]);
      setPipelines(pipes);
      setSharedSkills(skills);
      setProjectRoles([]);
      return;
    }
    const [roles, pipes, skills] = await Promise.all([
      api<ProjectRole[]>(`/api/projects/${encodeURIComponent(projectId)}/roles`),
      api<PipelinePreset[]>(`/api/pipelines?projectId=${encodeURIComponent(projectId)}`),
      api<SharedSkill[]>(`/api/skills?projectId=${encodeURIComponent(projectId)}`),
    ]);
    setProjectRoles(roles);
    setPipelines(pipes);
    setSharedSkills(skills);
  }, []);

  const loadQuota = useCallback(async (force = false) => {
    setQuotaLoading(true);
    try {
      const snap = await api<QuotaSnapshot>(`/api/quotas${force ? "?refresh=1" : ""}`);
      setQuota(snap);
    } catch {
      // ignore transient error
    } finally {
      setQuotaLoading(false);
    }
  }, []);

  const loadBootstrap = async () => {
    await Promise.all([
      loadProjects(),
      loadHealth(false),
      loadSettings(),
      loadQuota(false),
      api<TelemetryOverview>("/api/telemetry/overview?days=14")
        .then((ov) => setTodaySavedUsd(ov.today.savedUsd))
        .catch(() => {}),
    ]);
  };

  useEffect(() => {
    void loadBootstrap();
    const timer = window.setInterval(() => {
      void loadQuota(false);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [loadQuota]);

  // Refresh live 5h/weekly quota whenever an agent turn completes
  useEffect(() => {
    if (lastEvent?.type === "result") {
      void loadQuota(true);
    }
  }, [lastEvent, loadQuota]);

  const selectedProject = projects.find((p) => p.id === selectedProjectId) ?? projects[0];

  useEffect(() => {
    void loadProjectConfig(selectedProject?.id);
  }, [selectedProject?.id, loadProjectConfig]);

  // Re-apply theme on OS color-scheme change when mode === "system"
  useEffect(() => {
    if (settings.themeMode !== "system") return;
    const mq = window.matchMedia?.("(prefers-color-scheme: light)");
    if (!mq) return;
    const listener = () => applyAppSettings(settings);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, [settings]);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("braid_sidebar_collapsed", next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  // Global keyboard shortcuts: Cmd/Ctrl + B (Sidebar), 1..6, and Cmd/Ctrl + , (Settings)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
        if (e.key.toLowerCase() === "b") {
          e.preventDefault();
          toggleSidebar();
          return;
        }
        if (e.key === ",") {
          e.preventDefault();
          setActiveTab("settings");
          return;
        }
        const idx = Number(e.key) - 1;
        if (idx >= 0 && idx < TAB_KEYS.length) {
          e.preventDefault();
          setActiveTab(TAB_KEYS[idx]);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSidebar]);

  const handleUpdateSettings = async (patch: Partial<AppSettings>) => {
    const seq = ++saveSeqRef.current;
    const optimistic: AppSettings = { ...latestSettingsRef.current, ...patch };
    latestSettingsRef.current = optimistic;
    setSettings(optimistic);
    applyAppSettings(optimistic);

    // Serialize PUTs so rapid back-to-back theme clicks always persist the latest full state
    saveChainRef.current = saveChainRef.current
      .catch(() => {})
      .then(async () => {
        const res = await api<{ settings: AppSettings; dbPath: string }>("/api/settings", {
          method: "PUT",
          body: JSON.stringify(optimistic),
        });
        setDbPath(res.dbPath);
        if (seq === saveSeqRef.current) {
          latestSettingsRef.current = res.settings;
          setSettings(res.settings);
          applyAppSettings(res.settings);
        }
      });
    await saveChainRef.current;
  };

  const handleResetSettings = async () => {
    const seq = ++saveSeqRef.current;
    saveChainRef.current = saveChainRef.current
      .catch(() => {})
      .then(async () => {
        const res = await api<{ settings: AppSettings; dbPath: string }>("/api/settings/reset", {
          method: "POST",
        });
        setDbPath(res.dbPath);
        if (seq === saveSeqRef.current) {
          latestSettingsRef.current = res.settings;
          setSettings(res.settings);
          applyAppSettings(res.settings);
        }
      });
    await saveChainRef.current;
  };

  const handleReloadProjectConfig = async () => {
    await Promise.all([loadProjectConfig(selectedProject?.id), loadProjects()]);
  };

  const handleOpenThread = (threadId: string) => {
    setActiveThreadId(threadId);
    setActiveTab("workspace");
  };

  return (
    <I18nProvider
      language={settings.language}
      onChangeLanguage={(language) => void handleUpdateSettings({ language })}
    >
      <FileViewerProvider defaultProjectId={selectedProject?.id}>
        <div
          data-fmt={`${settings.useCommas}-${settings.compactTokens}-${settings.language}`}
          className="flex h-screen w-screen overflow-hidden bg-canvas text-ink"
        >
      {!sidebarCollapsed && (
        <>
          <Sidebar
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            harnesses={harnesses}
            wsConnected={connected}
            todaySavedUsd={todaySavedUsd}
            quota={quota}
            quotaLoading={quotaLoading}
            onRefreshQuota={() => loadQuota(true)}
            onQuotaUpdated={setQuota}
            onCollapse={toggleSidebar}
            width={sidebarWidth}
          />
          <ResizeHandle
            orientation="vertical"
            onDelta={(dx) => setSidebarWidth((w) => w + dx)}
            onReset={resetSidebarWidth}
            label="Resize left sidebar"
          />
        </>
      )}

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
        <UpdateBanner status={update.status} />
        {sidebarCollapsed && (
          <CollapsedTopStrip
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            wsConnected={connected}
            todaySavedUsd={todaySavedUsd}
            quota={quota}
            onExpand={toggleSidebar}
          />
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <Suspense fallback={<div className="flex-1" aria-busy="true" />}>
        {activeTab === "home" && (
          <HomeView
            project={selectedProject}
            projects={projects}
            lastEvent={lastEvent}
            onNavigate={setActiveTab}
          />
        )}

        {activeTab === "workspace" && (
          <WorkspaceView
            project={selectedProject}
            projects={projects}
            onSelectProject={setSelectedProjectId}
            onReloadProjects={loadProjects}
            roles={projectRoles}
            skills={sharedSkills}
            harnesses={harnesses}
            pipelines={pipelines}
            activeThreadId={activeThreadId}
            onSelectThread={setActiveThreadId}
            onReloadSkills={() => loadProjectConfig(selectedProject?.id)}
            subscribeStream={subscribeStream}
            settings={settings}
          />
        )}

        {activeTab === "tasks" && (
          <TasksView
            project={selectedProject}
            pipelines={pipelines}
            onOpenThread={handleOpenThread}
          />
        )}

        {activeTab === "telemetry" && <TelemetryView />}

        {activeTab === "routing" && (
          <RoutingView
            project={selectedProject}
            roles={projectRoles}
            harnesses={harnesses}
            pipelines={pipelines}
            onRefreshHarnesses={() => loadHealth(true)}
            onReloadProjectConfig={handleReloadProjectConfig}
          />
        )}

        {activeTab === "knowledge" && (
          <KnowledgeView
            project={selectedProject}
            harnesses={harnesses}
            lastEvent={lastEvent}
            onOpenThread={handleOpenThread}
          />
        )}

        {isSettingsTab(activeTab) && (
          <SettingsShell active={activeTab} onSelect={setActiveTab}>
            {activeTab === "settings" && (
              <SettingsView
                settings={settings}
                dbPath={dbPath}
                harnesses={harnesses}
                onRefreshHarnesses={() => loadHealth(true)}
                onUpdate={handleUpdateSettings}
                onReset={handleResetSettings}
                updateStatus={update.status}
                checkingUpdate={update.checking}
                onCheckUpdate={update.checkNow}
              />
            )}
            {activeTab === "scheduler" && (
              <SchedulerView project={selectedProject} pipelines={pipelines} settings={settings} />
            )}
            {activeTab === "sessions" && <SessionsView onOpenThread={handleOpenThread} />}
            {activeTab === "skills" && (
              <SkillsView
                project={selectedProject}
                skills={sharedSkills}
                onReloadSkills={() => loadProjectConfig(selectedProject?.id)}
              />
            )}
            {activeTab === "projects" && (
              <ProjectsMcpView projects={projects} onReloadProjects={loadProjects} />
            )}
          </SettingsShell>
        )}
        </Suspense>
        </div>
        </main>
        </div>
      </FileViewerProvider>
    </I18nProvider>
  );
}

export default App;
