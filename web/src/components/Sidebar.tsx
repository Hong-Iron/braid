import {
  Activity,
  Blocks,
  BookOpen,
  Clock,
  FolderGit2,
  History,
  Home,
  KanbanSquare,
  MessageSquareCode,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Sliders,
} from "lucide-react";
import type { HarnessStatus, Project, QuotaSnapshot } from "../types";
import { formatPercent, formatUsdFixed } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { QuotaCornerWidget } from "./QuotaCornerWidget";

export type NavTab =
  | "home"
  | "workspace"
  | "tasks"
  | "scheduler"
  | "telemetry"
  | "routing"
  | "sessions"
  | "skills"
  | "knowledge"
  | "projects"
  | "settings";

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  projects: Project[];
  selectedProjectId: string;
  onSelectProject: (id: string) => void;
  harnesses: HarnessStatus[];
  wsConnected: boolean;
  todaySavedUsd: number;
  quota: QuotaSnapshot | null;
  quotaLoading: boolean;
  onRefreshQuota: () => Promise<void>;
  onQuotaUpdated: (next: QuotaSnapshot) => void;
  onCollapse: () => void;
  width?: number;
}

const NAV_ITEMS: Array<{
  id: NavTab;
  en: string;
  ko: string;
  shortcut: string;
  icon: typeof MessageSquareCode;
}> = [
  { id: "home", en: "Home", ko: "홈", shortcut: "⌘1", icon: Home },
  { id: "workspace", en: "Workspace", ko: "워크스페이스", shortcut: "⌘2", icon: MessageSquareCode },
  { id: "tasks", en: "Tasks Board", ko: "테스크 보드", shortcut: "⌘3", icon: KanbanSquare },
  { id: "scheduler", en: "Scheduler", ko: "예약 스케줄러", shortcut: "⌘4", icon: Clock },
  { id: "telemetry", en: "Tokens & Cost", ko: "토큰 · 비용 분석", shortcut: "⌘5", icon: Activity },
  { id: "routing", en: "Roles & Pipelines", ko: "역할 · 파이프라인", shortcut: "⌘6", icon: Sliders },
  { id: "sessions", en: "Sessions", ko: "통합 세션 탐색", shortcut: "⌘7", icon: History },
  { id: "skills", en: "Skills & Verify", ko: "스킬 · 그래프", shortcut: "⌘8", icon: Blocks },
  { id: "knowledge", en: "Knowledge Journal", ko: "지식 저널", shortcut: "⌘9", icon: BookOpen },
  { id: "projects", en: "Projects & MCP", ko: "프로젝트 · MCP", shortcut: "⌘0", icon: FolderGit2 },
  { id: "settings", en: "Settings", ko: "설정", shortcut: "⌘,", icon: Settings },
];

/** Minimal woven braid mark — adapts cleanly to dark and light themes via currentColor. */
function BraidMark() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className="shrink-0 text-ink"
    >
      <rect x="1.5" y="1.5" width="17" height="17" rx="4.5" stroke="currentColor" strokeOpacity="0.22" />
      <path
        d="M5.5 6.5C8 6.5 8 13.5 10.5 13.5C13 13.5 13 6.5 14.5 6.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <path
        d="M5.5 13.5C8 13.5 8 6.5 10.5 6.5C13 6.5 13 13.5 14.5 13.5"
        stroke="currentColor"
        strokeOpacity="0.45"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="5.5" cy="6.5" r="1.25" fill="#4cc38a" />
      <circle cx="5.5" cy="13.5" r="1.25" fill="#d99b52" />
      <circle cx="14.5" cy="6.5" r="1.25" fill="#5b9cf6" />
      <circle cx="14.5" cy="13.5" r="1.25" fill="#8f939e" />
    </svg>
  );
}

export function Sidebar({
  activeTab,
  onSelectTab,
  projects,
  selectedProjectId,
  onSelectProject,
  wsConnected,
  todaySavedUsd,
  quota,
  quotaLoading,
  onRefreshQuota,
  onQuotaUpdated,
  onCollapse,
  width = 240,
}: SidebarProps) {
  const { lang, tr, setLanguage } = useI18n();
  return (
    <aside
      style={{ width: `${width}px` }}
      className="flex h-full shrink-0 flex-col border-r border-line bg-deep"
    >
      <div className="flex h-14 items-center justify-between border-b border-line px-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <BraidMark />
          <div className="min-w-0 leading-none">
            <div className="text-[15px] font-semibold text-ink">Braid</div>
            <div className="mt-1 truncate whitespace-nowrap font-mono text-[11px] text-ink-3">4-engine cockpit</div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setLanguage(lang === "en" ? "ko" : "en")}
            title={tr("Switch language (EN / 한국어)", "언어 전환 (English / 한국어)")}
            aria-label={tr("Switch language to Korean", "언어를 영어로 전환")}
            className="shrink-0 whitespace-nowrap rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-[10px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:text-ink"
          >
            {lang === "en" ? "EN" : "KO"}
          </button>
          <span
            role="status"
            aria-label={wsConnected ? tr("Stream connected", "스트림 연결됨") : tr("Reconnecting", "재연결 대기")}
            title={wsConnected ? tr("Stream connected", "스트림 연결됨") : tr("Reconnecting", "재연결 대기")}
            className="flex items-center justify-center px-0.5 text-[11px] text-ink-3"
          >
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: wsConnected ? "#4cc38a" : "#e5484d" }}
            />
          </span>
          <button
            type="button"
            onClick={onCollapse}
            aria-label={tr("Close sidebar", "좌측 사이드바 닫기")}
            title={tr("Close sidebar (⌘B)", "좌측 사이드바 닫기 (⌘B)")}
            className="flex h-7 w-7 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-card hover:text-ink"
          >
            <PanelLeftClose className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      <div className="border-b border-line px-4 py-3">
        <label htmlFor="sidebar-project-select" className="mb-1.5 block text-[12px] text-ink-3">
          {tr("Project", "프로젝트")}
        </label>
        <select
          id="sidebar-project-select"
          value={selectedProjectId}
          onChange={(e) => onSelectProject(e.target.value)}
          className="surface-input h-9 w-full px-2.5 text-[13px]"
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-2.5 space-y-0.5">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => onSelectTab(item.id)}
              className={`flex h-8.5 w-full items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors duration-150 ${
                active
                  ? "bg-raised text-ink"
                  : "text-ink-2 hover:bg-card hover:text-ink"
              }`}
            >
              <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                <Icon
                  className={`h-4 w-4 ${active ? "text-ink" : "text-ink-3"}`}
                  strokeWidth={1.5}
                />
              </span>
              <span className="flex-1 truncate text-[13.5px] font-medium">
                {tr(item.en, item.ko)}
              </span>
              <kbd className="keycap">{item.shortcut}</kbd>
            </button>
          );
        })}
      </nav>

      <div className="border-t border-line px-3.5 py-3 space-y-3">
        <QuotaCornerWidget
          quota={quota}
          loading={quotaLoading}
          onRefresh={onRefreshQuota}
          onUpdated={onQuotaUpdated}
          onOpenScheduler={() => onSelectTab("scheduler")}
        />

        <div className="flex items-baseline justify-between border-t border-line pt-2.5 px-0.5">
          <span className="text-[11.5px] text-ink-3">{tr("Saved Today", "오늘 절감액")}</span>
          <span className="font-mono text-[13.5px] font-medium tabular-nums text-accent">
            {formatUsdFixed(todaySavedUsd)}
          </span>
        </div>
      </div>
    </aside>
  );
}

interface CollapsedTopStripProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  projects: Project[];
  selectedProjectId: string;
  onSelectProject: (id: string) => void;
  wsConnected: boolean;
  todaySavedUsd: number;
  quota: QuotaSnapshot | null;
  onExpand: () => void;
}

/**
 * Calm compact utility bar rendered only while the left sidebar is collapsed,
 * keeping 1-click sidebar reopen (⌘B), quick navigation, and live 5h/7d quota always visible.
 */
export function CollapsedTopStrip({
  activeTab,
  onSelectTab,
  projects,
  selectedProjectId,
  onSelectProject,
  wsConnected,
  todaySavedUsd,
  quota,
  onExpand,
}: CollapsedTopStripProps) {
  const { lang, tr, setLanguage } = useI18n();
  const visiblePools = (quota?.pools ?? []).filter(
    (p) => !p.unlimited && (p.fiveHour.remainingPct !== null || p.weekly.remainingPct !== null)
  );

  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-line bg-deep px-3">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={onExpand}
          aria-label={tr("Open sidebar", "좌측 사이드바 열기")}
          title={tr("Open sidebar (⌘B)", "좌측 사이드바 열기 (⌘B)")}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line bg-card px-2 text-[12px] font-medium text-ink transition-colors hover:border-line-strong hover:bg-raised"
        >
          <PanelLeftOpen className="h-3.5 w-3.5 text-ink-2" strokeWidth={1.5} />
          <BraidMark />
          <span className="hidden sm:inline">Braid</span>
          <kbd className="keycap ml-0.5 hidden md:inline-flex">⌘B</kbd>
        </button>

        <select
          value={activeTab}
          onChange={(e) => onSelectTab(e.target.value as NavTab)}
          aria-label={tr("Switch view", "화면 이동")}
          className="surface-input h-7 shrink-0 px-2.5 text-[12px] font-medium"
        >
          {NAV_ITEMS.map((item) => (
            <option key={item.id} value={item.id}>
              {tr(item.en, item.ko)}
            </option>
          ))}
        </select>

        {projects.length > 0 && (
          <select
            value={selectedProjectId}
            onChange={(e) => onSelectProject(e.target.value)}
            aria-label={tr("Project", "프로젝트")}
            className="surface-input hidden h-7 shrink-0 max-w-[180px] px-2.5 text-[12px] sm:block"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2.5 text-[11px]">
        {/* Always-on compact 5h / 7d quota summary even when sidebar is closed */}
        {visiblePools.length > 0 && (
          <div className="hidden items-center gap-2 md:flex">
            {visiblePools.slice(0, 3).map((pool) => {
              const pct5h = pool.fiveHour.remainingPct;
              const pct7d = pool.weekly.remainingPct;
              return (
                <button
                  key={pool.id}
                  type="button"
                  onClick={onExpand}
                  title={tr("Open sidebar for full quota details", "사이드바를 열어 전체 쿼터 상세 보기")}
                  className="inline-flex items-center gap-1.5 rounded-md border border-line bg-card px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-ink-2 transition-colors hover:border-line-strong hover:text-ink"
                >
                  <span className="font-sans font-medium text-ink">{pool.label}</span>
                  {pct5h !== null && (
                    <span className={pct5h <= 20 ? "text-negative" : "text-accent"}>
                      5h {formatPercent(pct5h)}
                    </span>
                  )}
                  {pct7d !== null && (
                    <span className="text-ink-3">7d {formatPercent(pct7d)}</span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        <span className="hidden items-center gap-1 font-mono text-[11.5px] font-medium tabular-nums text-accent sm:inline-flex">
          {formatUsdFixed(todaySavedUsd)}
        </span>

        <button
          type="button"
          onClick={() => setLanguage(lang === "en" ? "ko" : "en")}
          title={tr("Switch language (EN / 한국어)", "언어 전환 (English / 한국어)")}
          className="rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-[10px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:text-ink"
        >
          {lang === "en" ? "EN" : "KO"}
        </button>

        <span
          title={wsConnected ? tr("Stream connected", "스트림 연결됨") : tr("Reconnecting", "재연결 대기")}
          className="h-2 w-2 rounded-full"
          style={{ backgroundColor: wsConnected ? "#4cc38a" : "#e5484d" }}
        />
      </div>
    </div>
  );
}
