import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  Calendar as CalendarIcon,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flame,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import {
  ALL_HARNESSES,
  HARNESS_META,
  formatNumber,
  formatTokens,
  formatUsdFixed,
} from "../lib/format";
import { useI18n } from "../lib/i18n";
import type {
  ActivityHeatmapDay,
  ActivityHeatmapResponse,
  Project,
  ScheduleItem,
  StreamEvent,
  TodoItem,
  TodoPriority,
} from "../types";
import type { NavTab } from "../components/Sidebar";
import { ResizeHandle, useResizableSize } from "../components/ResizeHandle";

interface HomeViewProps {
  project?: Project;
  projects: Project[];
  lastEvent: StreamEvent | null;
  onNavigate: (tab: NavTab) => void;
}

type TodoFilterMode = "day" | "today" | "upcoming" | "open" | "completed";
type RangeDays = 90 | 180 | 365;

function toLocalIsoDate(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function heatClass(level: 0 | 1 | 2 | 3 | 4): string {
  return `heat-cell-${level}`;
}

const PRIORITY_DOT_COLOR: Record<TodoPriority, string> = {
  high: "var(--negative-color)",
  medium: "#d99b52",
  low: "var(--text-muted)",
};

const WEEKDAYS_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS_KO = ["일", "월", "화", "수", "목", "금", "토"];
const MONTHS_EN_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function scheduleRunsOnDate(sch: ScheduleItem, dateIso: string): boolean {
  if (!sch.enabled) return false;
  if (sch.scheduleType === "interval") {
    // Rolling 5h/interval schedules run every day unless nextRunAt is explicitly far in the future
    return true;
  }
  if (sch.scheduleType === "once") {
    const targetTs = sch.nextRunAt ?? sch.runAt;
    if (!targetTs) return false;
    return toLocalIsoDate(new Date(targetTs)) === dateIso;
  }
  if (sch.nextRunAt && toLocalIsoDate(new Date(sch.nextRunAt)) === dateIso) {
    return true;
  }
  // Light cron check for daily or day-of-week schedules so the calendar gives useful visual cues
  if (sch.cronExpr) {
    const parts = sch.cronExpr.trim().split(/\s+/);
    if (parts.length === 5) {
      const [, , dom, mon, dow] = parts;
      const dt = parseIsoDate(dateIso);
      const matchSimple = (expr: string, val: number) => {
        if (expr === "*") return true;
        return expr.split(",").some((tok) => {
          const n = Number(tok);
          return Number.isFinite(n) && (n === val || (val === 0 && n === 7));
        });
      };
      return (
        matchSimple(dom, dt.getDate()) &&
        matchSimple(mon, dt.getMonth() + 1) &&
        matchSimple(dow, dt.getDay())
      );
    }
  }
  return false;
}

export function HomeView({ project, projects, lastEvent, onNavigate }: HomeViewProps) {
  const { tr, isEn } = useI18n();
  const todayIso = useMemo(() => toLocalIsoDate(new Date()), []);

  const [scope, setScope] = useState<"all" | "project">("all");
  const [rangeDays, setRangeDays] = useState<RangeDays>(365);
  const [selectedDate, setSelectedDate] = useState<string>(todayIso);
  const [calendarMonth, setCalendarMonth] = useState<{ year: number; month: number }>(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [hoveredDay, setHoveredDay] = useState<ActivityHeatmapDay | null>(null);

  const [activity, setActivity] = useState<ActivityHeatmapResponse | null>(null);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // TODO composer & filter state
  const [todoFilter, setTodoFilter] = useState<TodoFilterMode>("open");
  const [todoQuery, setTodoQuery] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newNotes, setNewNotes] = useState("");
  const [showNewNotes, setShowNewNotes] = useState(false);
  const [newDueDate, setNewDueDate] = useState<string>(todayIso);
  const [newPriority, setNewPriority] = useState<TodoPriority>("medium");
  const [submittingTodo, setSubmittingTodo] = useState(false);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editDueDate, setEditDueDate] = useState("");
  const [editPriority, setEditPriority] = useState<TodoPriority>("medium");

  // Resizable Calendar <-> TODO split width on desktop
  const [calendarWidth, setCalendarWidth, resetCalendarWidth] = useResizableSize(
    "braid_pane_home_cal_w",
    430,
    310,
    680
  );

  const projectNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) map.set(p.id, p.name);
    return map;
  }, [projects]);

  // Only depend on the project when the view is scoped to it; otherwise the initial
  // project load would trigger a second, identical fetch of the whole dashboard.
  const scopedProjectId = scope === "project" ? project?.id : undefined;
  const loadData = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) setRefreshing(true);
      try {
        const projQuery = scopedProjectId ? `&projectId=${encodeURIComponent(scopedProjectId)}` : "";
        const [actRes, todoRes, schedRes] = await Promise.all([
          api<ActivityHeatmapResponse>(
            `/api/home/activity?days=${rangeDays}${projQuery}${forceRefresh ? "&refresh=1" : ""}`
          ),
          api<TodoItem[]>(
            `/api/todos?scope=${scope}${projQuery}`
          ),
          api<{ schedules: ScheduleItem[] }>("/api/schedules").catch(() => ({ schedules: [] })),
        ]);
        setActivity(actRes);
        setTodos(todoRes);
        setSchedules(schedRes.schedules ?? []);
      } catch {
        // retain prior UI state on transient error
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [scope, scopedProjectId, rangeDays]
  );

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  // Auto-refresh grass when an agent run or knowledge entry completes
  useEffect(() => {
    if (lastEvent?.type === "result" || lastEvent?.type === "knowledge_recorded") {
      void loadData(true);
    }
  }, [lastEvent, loadData]);

  // Keep quick-add due date synced when user clicks a different calendar/grass date
  const handleSelectDate = (dateIso: string, switchFilterToDay = false) => {
    setSelectedDate(dateIso);
    setNewDueDate(dateIso);
    const dt = parseIsoDate(dateIso);
    setCalendarMonth({ year: dt.getFullYear(), month: dt.getMonth() });
    if (switchFilterToDay) {
      setTodoFilter("day");
    }
  };

  // Build lookup map of YYYY-MM-DD -> ActivityHeatmapDay
  const activityByDate = useMemo(() => {
    const map = new Map<string, ActivityHeatmapDay>();
    for (const d of activity?.entries ?? []) {
      map.set(d.date, d);
    }
    return map;
  }, [activity]);

  // Group heatmap entries into 7-day Sunday..Saturday week columns
  const heatmapWeeks = useMemo(() => {
    const entries = activity?.entries ?? [];
    const weeks: Array<Array<ActivityHeatmapDay | null>> = [];
    for (let i = 0; i < entries.length; i += 7) {
      const slice: Array<ActivityHeatmapDay | null> = entries.slice(i, i + 7);
      while (slice.length < 7) slice.push(null);
      weeks.push(slice);
    }
    return weeks;
  }, [activity]);

  // Month label positions above week columns
  const monthLabels = useMemo(() => {
    const labels: Array<{ weekIdx: number; label: string }> = [];
    let lastMonth = -1;
    heatmapWeeks.forEach((week, idx) => {
      const firstValid = week.find((d) => d !== null);
      if (!firstValid) return;
      const dt = parseIsoDate(firstValid.date);
      const m = dt.getMonth();
      if (m !== lastMonth) {
        // Avoid crowded label overlap on column 0/1
        if (labels.length === 0 || idx - labels[labels.length - 1].weekIdx >= 3) {
          labels.push({
            weekIdx: idx,
            label: isEn ? MONTHS_EN_SHORT[m] : `${m + 1}월`,
          });
        }
        lastMonth = m;
      }
    });
    return labels;
  }, [heatmapWeeks, isEn]);

  // Harness activity totals across the selected heatmap window
  const harnessTotals = useMemo(() => {
    const totals: Record<"hermes" | "agy" | "claude" | "codex", number> = {
      hermes: 0,
      agy: 0,
      claude: 0,
      codex: 0,
    };
    for (const d of activity?.entries ?? []) {
      totals.hermes += d.byHarness.hermes ?? 0;
      totals.agy += d.byHarness.agy ?? 0;
      totals.claude += d.byHarness.claude ?? 0;
      totals.codex += d.byHarness.codex ?? 0;
    }
    return totals;
  }, [activity]);

  // Map YYYY-MM-DD -> TODO stats for fast Calendar rendering
  const todoCountByDate = useMemo(() => {
    const map = new Map<string, { open: number; done: number; hasHigh: boolean }>();
    for (const t of todos) {
      if (!t.dueDate) continue;
      const cur = map.get(t.dueDate) ?? { open: 0, done: 0, hasHigh: false };
      if (t.completed) cur.done += 1;
      else {
        cur.open += 1;
        if (t.priority === "high") cur.hasHigh = true;
      }
      map.set(t.dueDate, cur);
    }
    return map;
  }, [todos]);

  // Calendar 6x7 day cells
  const calendarCells = useMemo(() => {
    const { year, month } = calendarMonth;
    const firstOfMonth = new Date(year, month, 1);
    const startOffset = firstOfMonth.getDay(); // 0 = Sun
    const gridStart = new Date(year, month, 1 - startOffset);
    const cells: Array<{ dateIso: string; dayNum: number; inMonth: boolean }> = [];
    for (let i = 0; i < 42; i++) {
      const dt = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
      cells.push({
        dateIso: toLocalIsoDate(dt),
        dayNum: dt.getDate(),
        inMonth: dt.getMonth() === month,
      });
    }
    return cells;
  }, [calendarMonth]);

  const activeDayStats: ActivityHeatmapDay | null =
    hoveredDay ?? activityByDate.get(selectedDate) ?? null;

  const selectedDaySchedules = useMemo(
    () => schedules.filter((s) => scheduleRunsOnDate(s, selectedDate)),
    [schedules, selectedDate]
  );

  // Until the first load finishes, show a dash instead of misleading zeros.
  const statsPending = loading && !activity;
  const statValue = (formatted: string) => (statsPending ? "—" : formatted);

  // TODO summary stats
  const openTodoCount = useMemo(() => todos.filter((t) => !t.completed).length, [todos]);
  const completedTodoCount = useMemo(() => todos.filter((t) => t.completed).length, [todos]);
  const selectedDayTodoCount = useMemo(
    () => todos.filter((t) => t.dueDate === selectedDate).length,
    [todos, selectedDate]
  );
  const todayTodoCount = useMemo(
    () => todos.filter((t) => t.dueDate === todayIso && !t.completed).length,
    [todos, todayIso]
  );

  // Filtered TODO items
  const filteredTodos = useMemo(() => {
    const q = todoQuery.trim().toLowerCase();
    return todos.filter((t) => {
      if (todoFilter === "day" && t.dueDate !== selectedDate) return false;
      if (todoFilter === "today" && t.dueDate !== todayIso) return false;
      if (todoFilter === "upcoming" && (t.completed || !t.dueDate || t.dueDate < todayIso)) {
        return false;
      }
      if (todoFilter === "open" && t.completed) return false;
      if (todoFilter === "completed" && !t.completed) return false;
      if (q) {
        const hay = `${t.title} ${t.notes} ${t.dueDate ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [todos, todoFilter, selectedDate, todayIso, todoQuery]);

  // Handlers
  const handleAddTodo = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title || submittingTodo) return;
    setSubmittingTodo(true);
    try {
      const created = await api<TodoItem>("/api/todos", {
        method: "POST",
        body: JSON.stringify({
          projectId: project?.id ?? null,
          title,
          notes: newNotes.trim(),
          dueDate: newDueDate || null,
          priority: newPriority,
        }),
      });
      setTodos((prev) => [created, ...prev]);
      setNewTitle("");
      setNewNotes("");
      setShowNewNotes(false);
    } finally {
      setSubmittingTodo(false);
    }
  };

  const handleToggleTodo = async (item: TodoItem) => {
    const nextCompleted = !item.completed;
    setTodos((prev) =>
      prev.map((t) =>
        t.id === item.id
          ? { ...t, completed: nextCompleted, completedAt: nextCompleted ? Date.now() : null }
          : t
      )
    );
    try {
      const updated = await api<TodoItem>(`/api/todos/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify({ completed: nextCompleted }),
      });
      setTodos((prev) => prev.map((t) => (t.id === item.id ? updated : t)));
      // Refresh contribution heatmap immediately so today's grass reflects the completed TODO!
      const projQuery =
        scope === "project" && project?.id ? `&projectId=${encodeURIComponent(project.id)}` : "";
      const actRes = await api<ActivityHeatmapResponse>(
        `/api/home/activity?days=${rangeDays}${projQuery}`
      );
      setActivity(actRes);
    } catch {
      void loadData(false);
    }
  };

  const handleDeleteTodo = async (id: string) => {
    setTodos((prev) => prev.filter((t) => t.id !== id));
    try {
      await api(`/api/todos/${id}`, { method: "DELETE" });
      const projQuery =
        scope === "project" && project?.id ? `&projectId=${encodeURIComponent(project.id)}` : "";
      const actRes = await api<ActivityHeatmapResponse>(
        `/api/home/activity?days=${rangeDays}${projQuery}`
      );
      setActivity(actRes);
    } catch {
      void loadData(false);
    }
  };

  const handleStartEdit = (item: TodoItem) => {
    setEditingId(item.id);
    setEditTitle(item.title);
    setEditNotes(item.notes);
    setEditDueDate(item.dueDate ?? "");
    setEditPriority(item.priority);
  };

  const handleSaveEdit = async (id: string) => {
    const title = editTitle.trim();
    if (!title) return;
    try {
      const updated = await api<TodoItem>(`/api/todos/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          title,
          notes: editNotes.trim(),
          dueDate: editDueDate || null,
          priority: editPriority,
        }),
      });
      setTodos((prev) => prev.map((t) => (t.id === id ? updated : t)));
      setEditingId(null);
    } catch {
      // ignore
    }
  };

  const handleSendToTask = async (item: TodoItem) => {
    try {
      const res = await api<{ todo: TodoItem }>(`/api/todos/${item.id}/send-to-task`, {
        method: "POST",
      });
      setTodos((prev) => prev.map((t) => (t.id === item.id ? res.todo : t)));
      onNavigate("tasks");
    } catch {
      // ignore
    }
  };

  const shiftMonth = (delta: number) => {
    setCalendarMonth((prev) => {
      const dt = new Date(prev.year, prev.month + delta, 1);
      return { year: dt.getFullYear(), month: dt.getMonth() };
    });
  };

  const formattedTodayHeader = useMemo(() => {
    const now = new Date();
    return now.toLocaleDateString(isEn ? "en-US" : "ko-KR", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  }, [isEn]);

  const monthHeading = useMemo(() => {
    const dt = new Date(calendarMonth.year, calendarMonth.month, 1);
    return dt.toLocaleDateString(isEn ? "en-US" : "ko-KR", {
      year: "numeric",
      month: "long",
    });
  }, [calendarMonth, isEn]);

  const completionPct =
    todos.length > 0 ? Math.round((completedTodoCount / todos.length) * 100) : 0;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-canvas">
      {/* Calm Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-line px-6 py-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h1 className="text-[18px] font-semibold tracking-tight text-ink">
              {tr("Home", "홈")}
            </h1>
            <span className="rounded-md border border-line bg-card px-2 py-0.5 text-[11.5px] text-ink-3">
              {formattedTodayHeader}
            </span>
          </div>
          <p className="mt-0.5 text-[12.5px] text-ink-3">
            {tr(
              "Daily contribution grass across all 4 harnesses, monthly schedule calendar, and persistent TODOs.",
              "4개 하네스 통합 잔디심기 활동 그래프, 월간 캘린더, 영구 TODO 리스트를 한 화면에서 관리합니다."
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Scope toggle */}
          <div className="inline-flex rounded-lg border border-line bg-card p-0.5 text-[12px]">
            <button
              type="button"
              onClick={() => setScope("all")}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                scope === "all" ? "bg-raised text-ink" : "text-ink-3 hover:text-ink"
              }`}
            >
              {tr("All Projects", "전체 프로젝트")}
            </button>
            <button
              type="button"
              onClick={() => setScope("project")}
              disabled={!project}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors disabled:opacity-40 ${
                scope === "project" ? "bg-raised text-ink" : "text-ink-3 hover:text-ink"
              }`}
            >
              {project ? project.name : tr("Current Project", "현재 프로젝트")}
            </button>
          </div>

          <button
            type="button"
            onClick={() => onNavigate("workspace")}
            className="btn-secondary inline-flex h-8 items-center gap-1.5 px-3 text-[12.5px]"
          >
            <span>{tr("Workspace", "워크스페이스")}</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
          </button>

          <button
            type="button"
            onClick={() => void loadData(true)}
            disabled={refreshing}
            className="btn-secondary inline-flex h-8 w-8 items-center justify-center"
            title={tr("Refresh activity", "활동 새로고침")}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 text-ink-2 ${refreshing ? "animate-spin" : ""}`}
              strokeWidth={1.5}
            />
          </button>
        </div>
      </header>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[1440px] space-y-5">
          {/* 4-Card KPI Strip */}
          <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="surface-card px-4 py-3.5">
              <div className="text-[11.5px] font-medium text-ink-3">
                {tr(`Contributions (${rangeDays}d)`, `누적 활동 (${rangeDays}일)`)}
              </div>
              <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                <span className="shrink-0 whitespace-nowrap font-mono text-[21px] font-semibold tabular-nums text-ink">
                  {statValue(formatNumber(activity?.totalContributions ?? 0))}
                </span>
                <span className="whitespace-nowrap font-mono text-[11px] tabular-nums text-ink-3">
                  {statValue(formatNumber(activity?.activeDays ?? 0))} {tr("active days", "활동일")}
                </span>
              </div>
            </div>

            <div className="surface-card px-4 py-3.5">
              <div className="flex items-center justify-between text-[11.5px] font-medium text-ink-3">
                <span>{tr("Contribution Streak", "연속 잔디 스트릭")}</span>
                <Flame className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={1.5} />
              </div>
              <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                <span className="shrink-0 whitespace-nowrap font-mono text-[21px] font-semibold tabular-nums text-ink">
                  {statValue(formatNumber(activity?.currentStreak ?? 0))}
                  <span className="ml-1 text-[12.5px] font-normal text-ink-3">
                    {tr("days", "일")}
                  </span>
                </span>
                <span className="whitespace-nowrap font-mono text-[11px] tabular-nums text-ink-3">
                  {tr("Best", "최장")} {statValue(formatNumber(activity?.longestStreak ?? 0))}
                  {tr("d", "일")}
                </span>
              </div>
            </div>

            <div className="surface-card px-4 py-3.5">
              <div className="flex items-center justify-between text-[11.5px] font-medium text-ink-3">
                <span>{tr("TODO Progress", "TODO 진행 현황")}</span>
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-ink-3" strokeWidth={1.5} />
              </div>
              <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                <span className="shrink-0 whitespace-nowrap font-mono text-[21px] font-semibold tabular-nums text-ink">
                  {statValue(formatNumber(openTodoCount))}
                  <span className="ml-1 text-[12px] font-normal text-ink-3">
                    {tr("open", "남음")}
                  </span>
                </span>
                <span className="whitespace-nowrap font-mono text-[11px] tabular-nums text-accent">
                  {statValue(formatNumber(completedTodoCount))} {tr("done", "완료")} ({statValue(String(completionPct))}%)
                </span>
              </div>
            </div>

            <div className="surface-card px-4 py-3.5">
              <div className="text-[11.5px] font-medium text-ink-3">
                {tr(`Tokens & Saved (${rangeDays}d)`, `토큰 · 절감액 (${rangeDays}일)`)}
              </div>
              <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                <span className="shrink-0 whitespace-nowrap font-mono text-[21px] font-semibold tabular-nums text-accent">
                  {statValue(formatUsdFixed(activity?.totalSavedUsd ?? 0))}
                </span>
                <span className="whitespace-nowrap font-mono text-[11px] tabular-nums text-ink-3">
                  {statValue(formatTokens(activity?.totalTokens ?? 0))} tok
                </span>
              </div>
            </div>
          </section>

          {/* GitHub-Style Contribution Grass Heatmap */}
          <section className="surface-card p-5">
            <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[14.5px] font-semibold text-ink">
                  {tr("Contribution Graph", "활동 잔디심기")}
                </h2>
                <p className="mt-0.5 text-[12px] text-ink-3">
                  {activeDayStats ? (
                    <span className="font-mono tabular-nums">
                      <span className="font-medium text-ink">{activeDayStats.date}</span>
                      {" · "}
                      <span className="text-accent">
                        {formatNumber(activeDayStats.count)}{" "}
                        {tr("contributions", "활동")}
                      </span>
                      {" ("}
                      {formatNumber(activeDayStats.sessionsCount + activeDayStats.runsCount)}{" "}
                      {tr("sessions", "세션")}
                      {" · "}
                      {formatNumber(activeDayStats.todosCompleted)} TODO
                      {" · "}
                      {formatNumber(activeDayStats.knowledgeCount)}{" "}
                      {tr("notes", "지식")}
                      {activeDayStats.totalTokens > 0
                        ? ` · ${formatTokens(activeDayStats.totalTokens)} tok`
                        : ""}
                      {activeDayStats.savedUsd > 0
                        ? ` · ${formatUsdFixed(activeDayStats.savedUsd)} ${tr("saved", "절감")}`
                        : ""}
                      {")"}
                    </span>
                  ) : (
                    tr(
                      "Hover or click any day to inspect activity and sync the calendar.",
                      "날짜 칸에 마우스를 올리거나 클릭하면 상세 활동과 캘린더가 연동됩니다."
                    )
                  )}
                </p>
              </div>

              <div className="inline-flex rounded-lg border border-line bg-canvas p-0.5 text-[11.5px]">
                {([90, 180, 365] as RangeDays[]).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setRangeDays(d)}
                    className={`rounded-md px-2.5 py-1 font-mono tabular-nums transition-colors ${
                      rangeDays === d ? "bg-raised font-medium text-ink" : "text-ink-3 hover:text-ink"
                    }`}
                  >
                    {d}d
                  </button>
                ))}
              </div>
            </div>

            {loading && !activity ? (
              <div className="flex h-36 items-center justify-center text-[13px] text-ink-3">
                {tr("Loading contribution history…", "활동 잔디 데이터를 집계 중입니다…")}
              </div>
            ) : (
              <div className="overflow-x-auto pb-1">
                <div className="flex w-full min-w-[580px] flex-col gap-1.5 px-0.5 py-0.5">
                  {/* Month Labels aligned to exact CSS grid week columns */}
                  <div className="flex items-center gap-2">
                    <div className="w-6 shrink-0" />
                    <div
                      className="grid flex-1 gap-[2.5px]"
                      style={{
                        gridTemplateColumns: `repeat(${Math.max(1, heatmapWeeks.length)}, minmax(0, 1fr))`,
                      }}
                    >
                      {monthLabels.map((m) => (
                        <span
                          key={`${m.weekIdx}-${m.label}`}
                          style={{ gridColumnStart: m.weekIdx + 1, gridRowStart: 1 }}
                          className="overflow-visible whitespace-nowrap font-mono text-[10.5px] text-ink-3"
                        >
                          {m.label}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Weekday Axis + Responsive 7-Row x N-Week Grid */}
                  <div className="flex items-stretch gap-2">
                    <div className="grid w-6 shrink-0 grid-rows-7 gap-[2.5px] font-mono text-[10px] text-ink-3">
                      <span className="flex items-center" />
                      <span className="flex items-center">{isEn ? "Mon" : "월"}</span>
                      <span className="flex items-center" />
                      <span className="flex items-center">{isEn ? "Wed" : "수"}</span>
                      <span className="flex items-center" />
                      <span className="flex items-center">{isEn ? "Fri" : "금"}</span>
                      <span className="flex items-center" />
                    </div>

                    <div
                      className="grid flex-1 gap-[2.5px]"
                      style={{
                        gridTemplateColumns: `repeat(${Math.max(1, heatmapWeeks.length)}, minmax(0, 1fr))`,
                      }}
                      onMouseLeave={() => setHoveredDay(null)}
                      role="grid"
                      aria-label={tr("GitHub-style contribution heatmap", "깃허브식 활동 잔디 그래프")}
                    >
                      {heatmapWeeks.map((week, wIdx) => (
                        <div key={wIdx} className="grid grid-rows-7 gap-[2.5px]">
                          {week.map((day, dIdx) => {
                            if (!day) {
                              return <div key={dIdx} className="aspect-square w-full max-w-[14px]" />;
                            }
                            const isSelected = day.date === selectedDate;
                            const isToday = day.date === todayIso;
                            return (
                              <button
                                key={day.date}
                                type="button"
                                onMouseEnter={() => setHoveredDay(day)}
                                onFocus={() => setHoveredDay(day)}
                                onClick={() => handleSelectDate(day.date, false)}
                                aria-label={`${day.date}: ${day.count}`}
                                title={`${day.date} · ${formatNumber(day.count)} ${tr("contributions", "활동")}`}
                                className={`aspect-square w-full max-w-[14px] rounded-[2.5px] transition-transform duration-100 hover:scale-125 ${heatClass(
                                  day.level
                                )} ${
                                  isSelected
                                    ? "ring-1.5 ring-ink ring-offset-1 ring-offset-card"
                                    : isToday
                                      ? "ring-1 ring-ink-2"
                                      : ""
                                }`}
                              />
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Legend & Harness Breakdown */}
            <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3 text-[11.5px] text-ink-3">
              <div className="flex flex-wrap items-center gap-3">
                {ALL_HARNESSES.map((h) => (
                  <span key={h} className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: HARNESS_META[h].dotColor }}
                    />
                    <span className="text-ink-2">{HARNESS_META[h].label}</span>
                    <span>{formatNumber(harnessTotals[h])}</span>
                  </span>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                <span>{tr("Less", "적음")}</span>
                {([0, 1, 2, 3, 4] as const).map((lvl) => (
                  <span
                    key={lvl}
                    className={`inline-block h-[11px] w-[11px] rounded-[2px] ${heatClass(lvl)}`}
                  />
                ))}
                <span>{tr("More", "많음")}</span>
              </div>
            </div>
          </section>

          {/* Bottom Split: Monthly Calendar (Left) + Resizable Divider + Persistent TODO Manager (Right) */}
          <section className="flex flex-col gap-5 lg:flex-row lg:items-stretch lg:gap-0">
            {/* Monthly Calendar */}
            <div
              style={{ ["--cal-w" as string]: `${calendarWidth}px` }}
              className="surface-card flex flex-col p-5 lg:w-[var(--cal-w)] lg:shrink-0"
            >
              <div className="mb-4 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CalendarIcon className="h-4 w-4 text-ink-3" strokeWidth={1.5} />
                  <h2 className="text-[14.5px] font-semibold text-ink">{monthHeading}</h2>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => shiftMonth(-1)}
                    className="btn-secondary flex h-7 w-7 items-center justify-center"
                    aria-label={tr("Previous month", "이전 달")}
                  >
                    <ChevronLeft className="h-3.5 w-3.5 text-ink-2" strokeWidth={1.5} />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectDate(todayIso, false)}
                    className="btn-secondary h-7 px-2.5 text-[11.5px]"
                  >
                    {tr("Today", "오늘")}
                  </button>
                  <button
                    type="button"
                    onClick={() => shiftMonth(1)}
                    className="btn-secondary flex h-7 w-7 items-center justify-center"
                    aria-label={tr("Next month", "다음 달")}
                  >
                    <ChevronRight className="h-3.5 w-3.5 text-ink-2" strokeWidth={1.5} />
                  </button>
                </div>
              </div>

              {/* Weekday Headers */}
              <div className="mb-1.5 grid grid-cols-7 gap-1 text-center font-mono text-[11px] text-ink-3">
                {(isEn ? WEEKDAYS_EN : WEEKDAYS_KO).map((w) => (
                  <div key={w} className="py-1">
                    {w}
                  </div>
                ))}
              </div>

              {/* 6x7 Calendar Cells */}
              <div className="grid grid-cols-7 gap-1">
                {calendarCells.map((cell) => {
                  const act = activityByDate.get(cell.dateIso);
                  const todoInfo = todoCountByDate.get(cell.dateIso);
                  const isToday = cell.dateIso === todayIso;
                  const isSelected = cell.dateIso === selectedDate;
                  const hasSched =
                    cell.inMonth && schedules.some((s) => scheduleRunsOnDate(s, cell.dateIso));

                  return (
                    <button
                      key={cell.dateIso}
                      type="button"
                      onClick={() => handleSelectDate(cell.dateIso, false)}
                      className={`group relative flex h-12 flex-col items-center justify-between rounded-lg border px-1 py-1.5 transition-colors ${
                        isSelected
                          ? "border-line-strong bg-raised text-ink"
                          : isToday
                            ? "border-accent/50 bg-card text-ink hover:bg-raised"
                            : cell.inMonth
                              ? "border-transparent bg-canvas/40 text-ink-2 hover:border-line hover:bg-raised"
                              : "border-transparent bg-transparent text-ink-3/45 hover:bg-canvas/40"
                      }`}
                    >
                      <span
                        className={`font-mono text-[12px] tabular-nums leading-none ${
                          isToday ? "font-semibold text-accent" : isSelected ? "font-semibold text-ink" : ""
                        }`}
                      >
                        {cell.dayNum}
                      </span>

                      {/* Subtle Bottom Activity & TODO Indicators */}
                      <div className="flex items-center gap-1">
                        {act && act.level > 0 && (
                          <span
                            className={`h-1.5 w-1.5 rounded-[1.5px] ${heatClass(act.level)}`}
                            title={`${formatNumber(act.count)} ${tr("contributions", "활동")}`}
                          />
                        )}
                        {todoInfo && todoInfo.open > 0 && (
                          <span
                            className="inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 font-mono text-[9px] font-medium tabular-nums leading-none text-canvas"
                            style={{
                              backgroundColor: todoInfo.hasHigh
                                ? "var(--negative-color)"
                                : "#d99b52",
                            }}
                            title={`${todoInfo.open} ${tr("open TODOs", "남은 TODO")}`}
                          >
                            {todoInfo.open}
                          </span>
                        )}
                        {todoInfo && todoInfo.open === 0 && todoInfo.done > 0 && (
                          <span
                            className="h-1.5 w-1.5 rounded-full bg-accent"
                            title={`${todoInfo.done} ${tr("completed", "완료")}`}
                          />
                        )}
                        {hasSched && !todoInfo?.open && (
                          <span
                            className="h-1 w-1 rounded-full bg-ink-3"
                            title={tr("Scheduled jobs", "예약 작업")}
                          />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Selected Day Agenda Summary */}
              <div className="mt-4 space-y-2.5 border-t border-line pt-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[12.5px] font-semibold tabular-nums text-ink">
                      {selectedDate}
                    </span>
                    {selectedDate === todayIso && (
                      <span className="rounded bg-raised px-1.5 py-0.5 text-[10.5px] font-medium text-accent">
                        {tr("Today", "오늘")}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setTodoFilter("day")}
                    className="text-[11.5px] text-ink-3 transition-colors hover:text-ink"
                  >
                    {formatNumber(selectedDayTodoCount)} {tr("TODOs on this day", "건의 TODO")} →
                  </button>
                </div>

                {/* Day Activity Metrics */}
                {(() => {
                  const dayStat = activityByDate.get(selectedDate);
                  return (
                    <div className="grid grid-cols-3 gap-2">
                      <div className="rounded-lg border border-line bg-canvas px-2.5 py-2">
                        <div className="text-[10.5px] text-ink-3">
                          {tr("Agent Runs", "에이전트 실행")}
                        </div>
                        <div className="mt-0.5 font-mono text-[13px] font-medium tabular-nums text-ink">
                          {formatNumber((dayStat?.sessionsCount ?? 0) + (dayStat?.runsCount ?? 0))}
                        </div>
                      </div>
                      <div className="rounded-lg border border-line bg-canvas px-2.5 py-2">
                        <div className="text-[10.5px] text-ink-3">
                          {tr("TODOs / Notes", "완료 TODO · 지식")}
                        </div>
                        <div className="mt-0.5 font-mono text-[13px] font-medium tabular-nums text-ink">
                          {formatNumber(dayStat?.todosCompleted ?? 0)} /{" "}
                          {formatNumber(dayStat?.knowledgeCount ?? 0)}
                        </div>
                      </div>
                      <div className="rounded-lg border border-line bg-canvas px-2.5 py-2">
                        <div className="text-[10.5px] text-ink-3">
                          {tr("Saved USD", "절감액")}
                        </div>
                        <div className="mt-0.5 font-mono text-[13px] font-medium tabular-nums text-accent">
                          {formatUsdFixed(dayStat?.savedUsd ?? 0)}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* Schedules firing on selected date */}
                {selectedDaySchedules.length > 0 && (
                  <div className="rounded-lg border border-line bg-canvas px-3 py-2.5">
                    <div className="mb-1.5 flex items-center justify-between text-[11px] text-ink-3">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <Clock className="h-3 w-3" strokeWidth={1.5} />
                        {tr("Scheduled Automations", "예정된 자동 실행")} (
                        {formatNumber(selectedDaySchedules.length)})
                      </span>
                      <button
                        type="button"
                        onClick={() => onNavigate("scheduler")}
                        className="text-ink-2 hover:text-ink"
                      >
                        {tr("Manage", "관리")}
                      </button>
                    </div>
                    <div className="space-y-1">
                      {selectedDaySchedules.slice(0, 3).map((sch) => (
                        <div
                          key={sch.id}
                          className="flex items-center justify-between gap-2 text-[12px]"
                        >
                          <span className="truncate text-ink-2">{sch.name}</span>
                          <span className="shrink-0 font-mono text-[10.5px] text-ink-3">
                            {sch.scheduleType === "interval"
                              ? `${sch.intervalMinutes ?? 302}m`
                              : sch.cronExpr || tr("Once", "1회")}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Drag Handle between Calendar and TODO List */}
            <ResizeHandle
              orientation="vertical"
              onDelta={(dx) => setCalendarWidth((w) => w + dx)}
              onReset={resetCalendarWidth}
              label={tr("Resize calendar and TODO split", "캘린더 · TODO 너비 조절")}
              className="hidden lg:block lg:mx-1.5"
            />

            {/* Persistent TODO List Manager */}
            <div className="surface-card flex min-w-0 flex-1 flex-col p-5">
              <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-[14.5px] font-semibold text-ink">
                    {tr("TODO List", "TODO 리스트")}
                  </h2>
                  <span className="rounded-md border border-line bg-canvas px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-ink-3">
                    {formatNumber(openTodoCount)} {tr("open", "진행 중")}
                  </span>
                </div>

                {/* Search Input */}
                <div className="relative w-48">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-3"
                    strokeWidth={1.5}
                  />
                  <input
                    type="text"
                    value={todoQuery}
                    onChange={(e) => setTodoQuery(e.target.value)}
                    placeholder={tr("Search TODOs…", "TODO 검색…")}
                    className="surface-input h-7.5 w-full pl-8 pr-2.5 text-[12px]"
                  />
                </div>
              </div>

              {/* Quick Add Form */}
              <form onSubmit={(e) => void handleAddTodo(e)} className="mb-3.5 space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder={tr(
                      `Add a TODO for ${newDueDate || "anytime"}…`,
                      `${newDueDate || "날짜 미지정"} 할 일을 입력하세요…`
                    )}
                    className="surface-input h-9 min-w-0 flex-1 px-3 text-[13px]"
                  />

                  <button
                    type="submit"
                    disabled={!newTitle.trim() || submittingTodo}
                    className="btn-primary inline-flex h-9 shrink-0 whitespace-nowrap items-center gap-1.5 px-3.5 text-[12.5px]"
                  >
                    <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>{tr("Add", "추가")}</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="date"
                    value={newDueDate}
                    onChange={(e) => setNewDueDate(e.target.value)}
                    aria-label={tr("Due date", "마감일")}
                    className="surface-input h-7.5 w-[132px] shrink-0 px-2 font-mono text-[11.5px]"
                  />

                  <select
                    value={newPriority}
                    onChange={(e) => setNewPriority(e.target.value as TodoPriority)}
                    aria-label={tr("Priority", "우선순위")}
                    className="surface-input h-7.5 shrink-0 px-2 text-[11.5px]"
                  >
                    <option value="high">{tr("High priority", "우선순위: 높음")}</option>
                    <option value="medium">{tr("Medium priority", "우선순위: 보통")}</option>
                    <option value="low">{tr("Low priority", "우선순위: 낮음")}</option>
                  </select>

                  <button
                    type="button"
                    onClick={() => setShowNewNotes((v) => !v)}
                    className={`btn-secondary h-7.5 shrink-0 whitespace-nowrap px-2.5 text-[11.5px] ${
                      showNewNotes ? "border-line-strong text-ink" : "text-ink-3"
                    }`}
                  >
                    {showNewNotes ? tr("Hide note", "메모 닫기") : tr("+ Note", "+ 메모")}
                  </button>
                </div>

                {showNewNotes && (
                  <input
                    type="text"
                    value={newNotes}
                    onChange={(e) => setNewNotes(e.target.value)}
                    placeholder={tr(
                      "Optional note, acceptance criteria, or context for an agent…",
                      "선택 메모, 완료 기준, 또는 에이전트 전달용 컨텍스트…"
                    )}
                    className="surface-input h-8.5 w-full px-3 text-[12.5px]"
                  />
                )}
              </form>

              {/* Filter Tabs */}
              <div className="mb-3 flex flex-wrap items-center gap-1 border-b border-line pb-2.5 text-[12px]">
                {(
                  [
                    {
                      id: "open",
                      label: tr("Open", "진행 중"),
                      count: openTodoCount,
                    },
                    {
                      id: "day",
                      label: `${tr("Day", "선택일")} (${selectedDate.slice(5)})`,
                      count: selectedDayTodoCount,
                    },
                    {
                      id: "today",
                      label: tr("Today", "오늘"),
                      count: todayTodoCount,
                    },
                    {
                      id: "upcoming",
                      label: tr("Upcoming", "예정"),
                      count: todos.filter(
                        (t) => !t.completed && Boolean(t.dueDate) && (t.dueDate ?? "") >= todayIso
                      ).length,
                    },
                    {
                      id: "completed",
                      label: tr("Completed", "완료됨"),
                      count: completedTodoCount,
                    },
                  ] as Array<{ id: TodoFilterMode; label: string; count: number }>
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setTodoFilter(tab.id)}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                      todoFilter === tab.id
                        ? "bg-raised text-ink"
                        : "text-ink-3 hover:bg-canvas hover:text-ink"
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span className="font-mono text-[10.5px] tabular-nums opacity-75">
                      {formatNumber(tab.count)}
                    </span>
                  </button>
                ))}
              </div>

              {/* TODO List Items */}
              <div className="flex-1 space-y-1.5 overflow-y-auto pr-0.5" style={{ maxHeight: "410px" }}>
                {filteredTodos.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line py-12 text-center">
                    <CheckCircle2 className="mb-2 h-6 w-6 text-ink-3/60" strokeWidth={1.5} />
                    <div className="text-[13px] font-medium text-ink-2">
                      {todoFilter === "completed"
                        ? tr("No completed TODOs yet.", "아직 완료된 TODO가 없습니다.")
                        : tr("No TODOs match this view.", "이 조건에 해당하는 TODO가 없습니다.")}
                    </div>
                    <p className="mt-1 text-[12px] text-ink-3">
                      {tr(
                        "Completing a TODO immediately lights up today's square on the contribution graph.",
                        "TODO를 완료하면 상단 잔디심기 그래프의 오늘 칸이 즉시 채워집니다."
                      )}
                    </p>
                  </div>
                ) : (
                  filteredTodos.map((item) => {
                    const isOverdue =
                      !item.completed && Boolean(item.dueDate) && (item.dueDate ?? "") < todayIso;
                    const isEditing = editingId === item.id;

                    if (isEditing) {
                      return (
                        <div
                          key={item.id}
                          className="rounded-lg border border-line-strong bg-canvas p-3 space-y-2"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={editTitle}
                              onChange={(e) => setEditTitle(e.target.value)}
                              className="surface-input h-8 min-w-[180px] flex-1 px-2.5 text-[12.5px]"
                            />
                            <input
                              type="date"
                              value={editDueDate}
                              onChange={(e) => setEditDueDate(e.target.value)}
                              className="surface-input h-8 px-2 font-mono text-[11.5px]"
                            />
                            <select
                              value={editPriority}
                              onChange={(e) => setEditPriority(e.target.value as TodoPriority)}
                              className="surface-input h-8 px-2 text-[11.5px]"
                            >
                              <option value="high">{tr("High", "높음")}</option>
                              <option value="medium">{tr("Medium", "보통")}</option>
                              <option value="low">{tr("Low", "낮음")}</option>
                            </select>
                          </div>
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={editNotes}
                              onChange={(e) => setEditNotes(e.target.value)}
                              placeholder={tr("Notes…", "메모…")}
                              className="surface-input h-8 flex-1 px-2.5 text-[12px]"
                            />
                            <button
                              type="button"
                              onClick={() => void handleSaveEdit(item.id)}
                              className="btn-primary h-8 px-3 text-[12px]"
                            >
                              {tr("Save", "저장")}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="btn-secondary flex h-8 w-8 items-center justify-center"
                            >
                              <X className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                            </button>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={item.id}
                        className={`group flex items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors ${
                          item.completed
                            ? "border-transparent bg-canvas/50 opacity-75"
                            : "border-line bg-canvas hover:border-line-strong"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => void handleToggleTodo(item)}
                          aria-label={
                            item.completed
                              ? tr("Mark incomplete", "미완료로 변경")
                              : tr("Mark complete", "완료로 표시")
                          }
                          className={`mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-[5px] border transition-colors ${
                            item.completed
                              ? "border-accent bg-accent text-canvas"
                              : "border-line-strong bg-card hover:border-accent"
                          }`}
                        >
                          {item.completed && <Check className="h-3 w-3" strokeWidth={2.25} />}
                        </button>

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className="h-1.5 w-1.5 shrink-0 rounded-full"
                              style={{ backgroundColor: PRIORITY_DOT_COLOR[item.priority] }}
                              title={item.priority}
                            />
                            <span
                              className={`text-[13px] font-medium ${
                                item.completed ? "text-ink-3 line-through" : "text-ink"
                              }`}
                            >
                              {item.title}
                            </span>
                          </div>

                          {item.notes && (
                            <p className="mt-0.5 text-[12px] text-ink-3">{item.notes}</p>
                          )}

                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-ink-3">
                            {item.dueDate && (
                              <button
                                type="button"
                                onClick={() => handleSelectDate(item.dueDate!, false)}
                                className={`font-mono tabular-nums transition-colors hover:text-ink ${
                                  isOverdue ? "font-medium text-negative" : ""
                                }`}
                              >
                                {item.dueDate}
                                {isOverdue ? ` · ${tr("Overdue", "기한 초과")}` : ""}
                              </button>
                            )}
                            {scope === "all" && item.projectId && projectNameById.has(item.projectId) && (
                              <span className="rounded bg-raised px-1.5 py-0.5 text-[10.5px] text-ink-2">
                                {projectNameById.get(item.projectId)}
                              </span>
                            )}
                            {item.linkedTaskId && (
                              <button
                                type="button"
                                onClick={() => onNavigate("tasks")}
                                className="inline-flex items-center gap-1 rounded bg-raised px-1.5 py-0.5 text-[10.5px] text-accent hover:underline"
                              >
                                {tr("Linked Task", "태스크 연동됨")}
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1 opacity-80 transition-opacity group-hover:opacity-100">
                          {!item.linkedTaskId && !item.completed && (
                            <button
                              type="button"
                              onClick={() => void handleSendToTask(item)}
                              title={tr("Delegate to Tasks Board", "테스크 보드로 에이전트 위임")}
                              className="flex h-7 w-7 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-raised hover:text-accent"
                            >
                              <Send className="h-3.5 w-3.5" strokeWidth={1.5} />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleStartEdit(item)}
                            title={tr("Edit TODO", "수정")}
                            className="flex h-7 w-7 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-raised hover:text-ink"
                          >
                            <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteTodo(item.id)}
                            title={tr("Delete TODO", "삭제")}
                            className="flex h-7 w-7 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-raised hover:text-negative"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
