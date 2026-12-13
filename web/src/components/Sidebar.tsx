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
  Settings,
  Sliders,
} from "lucide-react";
import type { HarnessStatus, Project, QuotaSnapshot } from "../types";
import { formatUsdFixed } from "../lib/format";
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
}: SidebarProps) {
  const { lang, tr, setLanguage } = useI18n();
  return (
    <aside className="flex h-full w-60 shrink-0 flex-col border-r border-line bg-deep">
      <div className="flex h-14 items-center justify-between border-b border-line px-4">
        <div className="flex items-center gap-2.5">
          <BraidMark />
          <div className="leading-none">
            <div className="text-[15px] font-semibold text-ink">Braid</div>
            <div className="mt-1 font-mono text-[11px] text-ink-3">4-engine cockpit</div>
          </div>
        </div>
        <div className="flex items-center gap-2">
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
            className="flex items-center gap-1.5 text-[11px] text-ink-3"
          >
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: wsConnected ? "#4cc38a" : "#e5484d" }}
            />
          </span>
        </div>
      </div>

      <div className="border-b border-line px-4 py-3">
        <label className="mb-1.5 block text-[12px] text-ink-3">{tr("Project", "프로젝트")}</label>
        <select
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
