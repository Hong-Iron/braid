import { useEffect, useState } from "react";
import {
  BellRing,
  Bot,
  CalendarClock,
  CheckCircle2,
  Clock,
  Globe,
  MessageSquare,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Send,
  Terminal,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import type {
  AppSettings,
  HarnessId,
  HarnessStatus,
  NativeSessionSummary,
  PipelinePreset,
  Project,
  ScheduleItem,
  ScheduleRunLog,
  ScheduleTargetType,
  UnifiedThread,
} from "../types";
import { api } from "../lib/api";
import {
  ALL_HARNESSES,
  formatDuration,
  formatNumber,
  formatRelativeTime,
  formatTokens,
  formatUsd,
  HARNESS_META,
} from "../lib/format";
import { ModelSelect } from "../components/ModelSelect";
import { useI18n } from "../lib/i18n";

interface SchedulerViewProps {
  project: Project | undefined;
  pipelines: PipelinePreset[];
  settings: AppSettings;
}

interface TargetsPayload {
  harnesses: HarnessStatus[];
  threads: UnifiedThread[];
  nativeSessions: NativeSessionSummary[];
  hermesTargets: { available: boolean; targets: string[]; raw: string };
}

type TranslateFn = (en: string, ko: string) => string;

const CRON_PRESETS = [
  { labelEn: "Every 30m", labelKo: "매 30분", expr: "*/30 * * * *" },
  { labelEn: "Hourly", labelKo: "매 정시", expr: "0 * * * *" },
  { labelEn: "Daily 09:00", labelKo: "매일 09:00", expr: "0 9 * * *" },
  { labelEn: "Weekdays 09:00", labelKo: "평일 09:00", expr: "0 9 * * 1-5" },
  { labelEn: "Daily 00:00", labelKo: "매일 00:00", expr: "0 0 * * *" },
];

const INTERVAL_PRESETS = [
  { labelEn: "5h 1m (301m)", labelKo: "5시간 1분 (301분)", mins: 301 },
  { labelEn: "5h 2m (302m)", labelKo: "5시간 2분 (302분)", mins: 302 },
  { labelEn: "5h 5m (305m)", labelKo: "5시간 5분 (305분)", mins: 305 },
  { labelEn: "1h (60m)", labelKo: "1시간 (60분)", mins: 60 },
  { labelEn: "30m", labelKo: "30분", mins: 30 },
];

function formatCountdown(targetMs: number | null, nowMs: number, tr: TranslateFn): string {
  if (!targetMs) return "-";
  const diff = targetMs - nowMs;
  if (diff <= 0) return tr("Due now", "곧 실행");
  const totalSec = Math.floor(diff / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return tr(`in ${formatNumber(h)}h ${m}m`, `${formatNumber(h)}시간 ${m}분 후`);
  if (m > 0) return tr(`in ${formatNumber(m)}m ${s}s`, `${formatNumber(m)}분 ${s}초 후`);
  return tr(`in ${s}s`, `${s}초 후`);
}

function formatClockTime(tsMs: number | null, locale: string): string {
  if (!tsMs) return "-";
  return new Date(tsMs).toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function formatIntervalLabel(mins: number | null, tr: TranslateFn): string {
  if (!mins) return tr("Interval", "간격");
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return tr(`Every ${formatNumber(h)}h ${m}m`, `매 ${formatNumber(h)}시간 ${m}분`);
  if (h > 0) return tr(`Every ${formatNumber(h)}h`, `매 ${formatNumber(h)}시간`);
  return tr(`Every ${formatNumber(m)}m`, `매 ${formatNumber(m)}분`);
}

function targetMeta(s: ScheduleItem, threads: UnifiedThread[], tr: TranslateFn) {
  if (s.targetType === "webhook") {
    return {
      icon: Globe,
      dotColor: "#a1a1a6",
      label: `Webhook · ${(s.targetId || "").replace(/^https?:\/\//, "").slice(0, 26)}`,
    };
  }
  if (s.targetType === "hermes-platform") {
    return {
      icon: BellRing,
      dotColor: "#4cc38a",
      label: `${tr("Messenger", "메신저")} · ${s.targetId || tr("Unassigned", "미지정")}`,
    };
  }
  if (s.targetType === "thread") {
    const t = threads.find((x) => x.id === s.targetId);
    return {
      icon: MessageSquare,
      dotColor: "#a1a1a6",
      label: `${tr("Thread", "스레드")} · ${t?.title.slice(0, 22) || s.targetId?.slice(0, 10) || tr("Thread", "스레드")}`,
    };
  }
  if (s.targetType === "native-session") {
    const m = HARNESS_META[s.harness];
    return {
      icon: Terminal,
      dotColor: m.dotColor,
      label: `${tr(`${m.label} session`, `${m.label} 세션`)} · ${(s.targetId || "").slice(0, 12)}`,
    };
  }
  const m = HARNESS_META[s.harness];
  return {
    icon: Bot,
    dotColor: m.dotColor,
    label: `${m.label}${s.model ? ` · ${s.model}` : ""}`,
  };
}

export function SchedulerView({ project, pipelines, settings }: SchedulerViewProps) {
  const { tr, isEn } = useI18n();
  const locale = isEn ? "en-US" : "ko-KR";
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [logs, setLogs] = useState<ScheduleRunLog[]>([]);
  const [targets, setTargets] = useState<TargetsPayload | null>(null);
  const [hermesNative, setHermesNative] = useState<{ available: boolean; raw: string }>({
    available: false,
    raw: "",
  });
  const [nowMs, setNowMs] = useState(Date.now());
  const [toast, setToast] = useState<string | null>(null);

  const [quickInterval, setQuickInterval] = useState(settings.defaultRenewalMinutes);
  const [quickUseActiveHours, setQuickUseActiveHours] = useState(true);
  const [quickStart, setQuickStart] = useState(settings.defaultActiveStart);
  const [quickEnd, setQuickEnd] = useState(settings.defaultActiveEnd);
  const [quickRunNow, setQuickRunNow] = useState(false);

  const [showModal, setShowModal] = useState(false);
  const [name, setName] = useState("");
  const [targetType, setTargetType] = useState<ScheduleTargetType>("harness");
  const [targetId, setTargetId] = useState("");
  const [scheduleType, setScheduleType] = useState<"interval" | "cron" | "once">("interval");
  const [intervalMinutes, setIntervalMinutes] = useState(settings.defaultRenewalMinutes);
  const [useActiveWindow, setUseActiveWindow] = useState(false);
  const [activeWindowStart, setActiveWindowStart] = useState(settings.defaultActiveStart);
  const [activeWindowEnd, setActiveWindowEnd] = useState(settings.defaultActiveEnd);
  const [cronExpr, setCronExpr] = useState("0 9 * * *");
  const [onceTime, setOnceTime] = useState("");
  const [mode, setMode] = useState<"single" | "pipeline">("single");
  const [harness, setHarness] = useState<HarnessId>("claude");
  const [model, setModel] = useState("haiku");
  const [pipelineId, setPipelineId] = useState("pipe_zero_cost_triage");
  const [prompt, setPrompt] = useState("Reply with exactly: ok");
  const [minimalTokenMode, setMinimalTokenMode] = useState(true);
  const [isWindowRenewal, setIsWindowRenewal] = useState(true);
  const [runImmediately, setRunImmediately] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2600);
  };

  const load = async () => {
    const q = project ? `?projectId=${encodeURIComponent(project.id)}` : "";
    const [res, tgt] = await Promise.all([
      api<{
        schedules: ScheduleItem[];
        logs: ScheduleRunLog[];
        hermesNative: { available: boolean; raw: string };
      }>(`/api/schedules${q}`),
      api<TargetsPayload>("/api/schedules/targets"),
    ]);
    setSchedules(res.schedules);
    setLogs(res.logs ?? []);
    setHermesNative(res.hermesNative);
    setTargets(tgt);
  };

  useEffect(() => {
    void load();
    const poll = window.setInterval(() => void load(), 15_000);
    const clock = window.setInterval(() => setNowMs(Date.now()), 5_000);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(clock);
    };
  }, [project?.id]);

  const handleQuickPreset = async (target: "claude" | "agy" | "codex" | "all") => {
    if (!project) return;
    await api("/api/schedules/presets/five-hour", {
      method: "POST",
      body: JSON.stringify({
        projectId: project.id,
        target,
        intervalMinutes: quickInterval,
        activeWindowStart: quickUseActiveHours ? quickStart : null,
        activeWindowEnd: quickUseActiveHours ? quickEnd : null,
        runImmediately: quickRunNow,
      }),
    });
    notify(
      target === "all"
        ? tr(
            "Registered 5h renewal for Claude · AGY · Codex",
            "Claude · AGY · Codex 5시간 리뉴얼이 등록되었습니다"
          )
        : tr(
            `Registered ${target.toUpperCase()} 5h renewal`,
            `${target.toUpperCase()} 5시간 리뉴얼이 등록되었습니다`
          )
    );
    await load();
  };

  const handleCreate = async () => {
    if (!project || !name.trim() || !prompt.trim()) return;
    setError(null);
    try {
      await api("/api/schedules", {
        method: "POST",
        body: JSON.stringify({
          projectId: project.id,
          name,
          scheduleType,
          intervalMinutes: scheduleType === "interval" ? intervalMinutes : null,
          activeWindowStart: scheduleType === "interval" && useActiveWindow ? activeWindowStart : null,
          activeWindowEnd: scheduleType === "interval" && useActiveWindow ? activeWindowEnd : null,
          cronExpr: scheduleType === "cron" ? cronExpr : null,
          runAt: scheduleType === "once" && onceTime ? new Date(onceTime).getTime() : null,
          targetType,
          targetId: targetType === "harness" ? null : targetId.trim() || null,
          mode: targetType === "harness" ? mode : "single",
          harness,
          model: model.trim(),
          purpose: "monitor",
          pipelineId: targetType === "harness" && mode === "pipeline" ? pipelineId : null,
          prompt,
          minimalTokenMode,
          isWindowRenewal,
          runImmediately,
        }),
      });
      setShowModal(false);
      setName("");
      notify(tr("Schedule created", "예약 메시지가 등록되었습니다"));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleToggle = async (s: ScheduleItem) => {
    await api(`/api/schedules/${s.id}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled: !s.enabled }),
    });
    await load();
  };

  const handleRunNow = async (s: ScheduleItem) => {
    await api(`/api/schedules/${s.id}/run`, { method: "POST" });
    notify(tr(`Started immediate send for "${s.name}"`, `"${s.name}" 즉시 발송을 시작했습니다`));
    setTimeout(() => void load(), 1200);
  };

  const handleDelete = async (id: string) => {
    await api(`/api/schedules/${id}`, { method: "DELETE" });
    await load();
  };

  const defaultRenewalModel = (h: HarnessId) => {
    if (h === "claude") return "haiku";
    if (h === "agy") return "flash";
    if (h === "codex") return "codex-mini-latest";
    return "qwen4-35b";
  };

  return (
    <div className="h-full overflow-y-auto p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[20px] font-semibold text-ink">{tr("Scheduler", "예약 스케줄러")}</h1>
          <p className="mt-1 text-[13px] text-ink-2">
            {tr(
              "Send recurring messages to harnesses, threads, native sessions, messengers, or webhooks and renew 5-hour rate-limit windows.",
              "원하는 하네스, 스레드, 네이티브 세션, 메신저, Webhook에 메시지를 반복 발송하고 5시간 제한 윈도우를 갱신합니다."
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {toast && (
            <span className="rounded-lg border border-accent/30 bg-card px-3 py-1.5 text-[12px] text-accent">
              {toast}
            </span>
          )}
          <button
            onClick={() => void load()}
            className="btn-secondary inline-flex h-9 items-center gap-1.5 px-3 text-[13px]"
          >
            <RefreshCw className="h-4 w-4 text-ink-3" strokeWidth={1.5} />
            {tr("Refresh", "새로고침")}
          </button>
          <button
            onClick={() => setShowModal(true)}
            className="btn-primary inline-flex h-9 items-center gap-1.5 px-3.5 text-[13px]"
          >
            <Plus className="h-4 w-4" strokeWidth={1.5} />
            {tr("New Schedule", "커스텀 예약 등록")}
          </button>
        </div>
      </div>

      {/* 5-Hour Rolling Window Renewal Strip */}
      <section className="surface-card p-5 space-y-4">
        <div className="space-y-1">
          <div className="text-[12px] text-ink-3">
            {tr("5-Hour Rolling Window Auto-Renewal", "5시간 롤링 윈도우 자동 리뉴얼")}
          </div>
          <h2 className="text-[15px] font-semibold text-ink">
            {isEn ? (
              <>
                Resend every {formatNumber(quickInterval)}m from last send using ultra-low-token models (
                <code className="font-mono text-ink-2">haiku</code> ·{" "}
                <code className="font-mono text-ink-2">flash</code> ·{" "}
                <code className="font-mono text-ink-2">codex-mini</code>)
              </>
            ) : (
              <>
                초저토큰 모델(<code className="font-mono text-ink-2">haiku</code> ·{" "}
                <code className="font-mono text-ink-2">flash</code> ·{" "}
                <code className="font-mono text-ink-2">codex-mini</code>)로 직전 발송 기준 정확히{" "}
                {formatNumber(quickInterval)}분마다 재발송
              </>
            )}
          </h2>
          <p className="text-[12.5px] text-ink-2">
            {isEn ? (
              <>
                Standard cron (<code>0 */5 * * *</code>) drifts to a 4-hour gap across midnight. The rolling interval scheduler aligns each cycle to the actual send time.
              </>
            ) : (
              <>
                일반 Cron(<code>0 */5 * * *</code>)은 자정 경계에서 4시간 간격으로 어긋납니다. 롤링 간격 스케줄러는 실제 발송 시각에 맞춰 다음 주기를 정렬합니다.
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-canvas px-4 py-3 text-[12.5px]">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-ink-3" strokeWidth={1.5} />
            <span className="text-ink-2">{tr("Interval", "주기")}</span>
            <select
              aria-label={tr("Interval", "주기")}
              value={quickInterval}
              onChange={(e) => setQuickInterval(Number(e.target.value))}
              className="surface-input h-8 px-2 font-mono text-[12px]"
            >
              <option value={301}>{tr("301m (5h 1m)", "301분 (5시간 1분)")}</option>
              <option value={302}>{tr("302m (5h 2m)", "302분 (5시간 2분)")}</option>
              <option value={305}>{tr("305m (5h 5m)", "305분 (5시간 5분)")}</option>
              <option value={310}>{tr("310m (5h 10m)", "310분 (5시간 10분)")}</option>
            </select>
          </div>

          <label className="flex cursor-pointer items-center gap-1.5 text-ink-2">
            <input
              type="checkbox"
              checked={quickUseActiveHours}
              onChange={(e) => setQuickUseActiveHours(e.target.checked)}
            />
            <span>{tr("Active hours", "활동 시간대")}</span>
          </label>
          {quickUseActiveHours && (
            <div className="flex items-center gap-1.5 font-mono text-[12px]">
              <input
                type="time"
                aria-label={tr("Active hours start", "활동 시작 시각")}
                value={quickStart}
                onChange={(e) => setQuickStart(e.target.value)}
                className="surface-input h-8 px-2 text-[12px]"
              />
              <span className="text-ink-3">~</span>
              <input
                type="time"
                aria-label={tr("Active hours end", "활동 종료 시각")}
                value={quickEnd}
                onChange={(e) => setQuickEnd(e.target.value)}
                className="surface-input h-8 px-2 text-[12px]"
              />
            </div>
          )}

          <label className="flex cursor-pointer items-center gap-1.5 text-ink-2">
            <input
              type="checkbox"
              checked={quickRunNow}
              onChange={(e) => setQuickRunNow(e.target.checked)}
            />
            <span>{tr("Send once immediately", "등록 즉시 1회 발송")}</span>
          </label>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <button
              onClick={() => void handleQuickPreset("claude")}
              className="btn-secondary inline-flex h-8 items-center gap-1.5 px-3 text-[12px]"
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: HARNESS_META.claude.dotColor }} />
              Claude 5h
            </button>
            <button
              onClick={() => void handleQuickPreset("agy")}
              className="btn-secondary inline-flex h-8 items-center gap-1.5 px-3 text-[12px]"
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: HARNESS_META.agy.dotColor }} />
              AGY 5h
            </button>
            <button
              onClick={() => void handleQuickPreset("codex")}
              className="btn-secondary inline-flex h-8 items-center gap-1.5 px-3 text-[12px]"
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: HARNESS_META.codex.dotColor }} />
              Codex 5h
            </button>
            <button
              onClick={() => void handleQuickPreset("all")}
              className="btn-primary inline-flex h-8 items-center px-3 text-[12px]"
            >
              {tr("Register All 3", "3종 동시 등록")}
            </button>
          </div>
        </div>
      </section>

      {/* Schedules Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {schedules.length === 0 ? (
          <div className="col-span-full surface-card p-10 text-center space-y-1.5">
            <CalendarClock className="mx-auto h-5 w-5 text-ink-3" strokeWidth={1.5} />
            <div className="text-[14px] font-medium text-ink">
              {tr("No scheduled messages", "등록된 예약 메시지가 없습니다")}
            </div>
            <p className="text-[12.5px] text-ink-3">
              {tr(
                "Start with a 5-hour renewal preset above or create a custom schedule.",
                "상단의 5시간 리뉴얼 프리셋이나 커스텀 예약 등록 버튼으로 시작하세요."
              )}
            </p>
          </div>
        ) : (
          schedules.map((s) => {
            const dest = targetMeta(s, targets?.threads ?? [], tr);
            const DestIcon = dest.icon;
            const pipe = pipelines.find((p) => p.id === s.pipelineId);

            let windowProgressPct = 0;
            if (s.scheduleType === "interval" && s.intervalMinutes && s.nextRunAt) {
              const spanMs = s.intervalMinutes * 60_000;
              const remainingMs = Math.max(0, s.nextRunAt - nowMs);
              windowProgressPct = Math.min(
                100,
                Math.max(0, Math.round(((spanMs - remainingMs) / spanMs) * 100))
              );
            }

            return (
              <div
                key={s.id}
                className={`surface-card p-4 space-y-3 ${!s.enabled ? "opacity-60" : ""}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          s.enabled ? "bg-accent" : "bg-ink-3/50"
                        }`}
                      />
                      <h3 className="truncate text-[14px] font-semibold text-ink">{s.name}</h3>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[11.5px] text-ink-2">
                      <span className="inline-flex items-center gap-1.5 rounded bg-raised px-2 py-0.5 text-ink">
                        <DestIcon className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                        {dest.label}
                      </span>
                      <span className="font-mono text-ink-2">
                        {s.scheduleType === "interval"
                          ? formatIntervalLabel(s.intervalMinutes, tr)
                          : s.scheduleType === "cron"
                            ? `cron ${s.cronExpr}`
                            : `${tr("Once", "1회")} ${s.runAt ? new Date(s.runAt).toLocaleString(locale) : "-"}`}
                      </span>
                      {s.activeWindowStart && s.activeWindowEnd && (
                        <span className="font-mono text-ink-3">
                          {s.activeWindowStart}~{s.activeWindowEnd}
                        </span>
                      )}
                      {s.minimalTokenMode && (
                        <span className="font-mono text-accent">{tr("Ultra-low token", "초저토큰")}</span>
                      )}
                      {s.mode === "pipeline" && pipe && (
                        <span className="font-mono text-ink-3">{pipe.name.split("(")[0]}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      onClick={() => void handleRunNow(s)}
                      className="btn-secondary inline-flex h-8 items-center gap-1.5 px-2.5 text-[12px]"
                      title={tr("Send once now", "즉시 1회 발송")}
                    >
                      <Send className="h-3.5 w-3.5 text-ink-2" strokeWidth={1.5} />
                      {tr("Send Now", "지금 발송")}
                    </button>
                    <button
                      onClick={() => void handleToggle(s)}
                      className="btn-secondary flex h-8 w-8 items-center justify-center"
                      title={s.enabled ? tr("Pause", "일시정지") : tr("Resume", "재개")}
                    >
                      {s.enabled ? (
                        <Pause className="h-3.5 w-3.5 text-ink-2" strokeWidth={1.5} />
                      ) : (
                        <Play className="h-3.5 w-3.5 text-ink-2" strokeWidth={1.5} />
                      )}
                    </button>
                    <button
                      onClick={() => void handleDelete(s.id)}
                      className="btn-secondary flex h-8 w-8 items-center justify-center hover:text-negative"
                      title={tr("Delete", "삭제")}
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                    </button>
                  </div>
                </div>

                {s.scheduleType === "interval" && s.enabled && s.nextRunAt && (
                  <div className="space-y-1.5 rounded-lg border border-line bg-canvas px-3 py-2.5">
                    <div className="flex items-center justify-between font-mono text-[11.5px] tabular-nums">
                      <span className="text-ink-2">
                        {s.isWindowRenewal
                          ? tr("5h window countdown", "5시간 윈도우 카운트다운")
                          : tr("Next recurring send", "다음 반복 발송")}
                      </span>
                      <span className="text-ink">
                        {formatCountdown(s.nextRunAt, nowMs, tr)} ({formatClockTime(s.nextRunAt, locale)})
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-raised">
                      <div
                        style={{ width: `${windowProgressPct}%`, backgroundColor: dest.dotColor }}
                        className="h-full"
                      />
                    </div>
                  </div>
                )}

                <p className="line-clamp-2 rounded-lg bg-canvas px-3 py-2 font-mono text-[12px] text-ink-2">
                  {s.prompt}
                </p>

                {s.lastResponse && (
                  <div className="line-clamp-2 text-[12px] text-ink-3">
                    {tr("Last reply", "최근 응답")}: {s.lastResponse}
                  </div>
                )}

                <div className="flex items-center justify-between border-t border-line pt-2.5 font-mono text-[11.5px] tabular-nums text-ink-3">
                  <span>
                    {tr("Next", "다음")}:{" "}
                    <span className="text-ink-2">
                      {s.enabled && s.nextRunAt
                        ? `${formatCountdown(s.nextRunAt, nowMs, tr)} (${formatClockTime(s.nextRunAt, locale)})`
                        : tr("Paused", "일시정지")}
                    </span>
                  </span>
                  <span>
                    {tr(`${formatNumber(s.runCount)} runs`, `누적 ${formatNumber(s.runCount)}회`)} ·{" "}
                    <span
                      className={
                        s.lastStatus === "done"
                          ? "text-accent"
                          : s.lastStatus === "failed"
                            ? "text-negative"
                            : "text-ink-3"
                      }
                    >
                      {s.lastStatus || tr("Pending", "대기")}
                    </span>
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Delivery Logs */}
      <section className="surface-card overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="text-[13.5px] font-medium text-ink">
            {tr("Recent Delivery Logs", "최근 예약 메시지 발송 이력")}
          </h2>
          <span className="font-mono text-[12px] tabular-nums text-ink-3">
            {tr(`${formatNumber(logs.length)} entries`, `${formatNumber(logs.length)}건`)}
          </span>
        </div>
        {logs.length === 0 ? (
          <div className="p-6 text-center text-[12.5px] text-ink-3">
            {tr("No delivery logs yet", "발송 이력이 없습니다")}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead className="border-b border-line bg-canvas text-[12px] text-ink-3">
                <tr>
                  <th className="px-4 py-2.5 font-normal">{tr("Time", "시각")}</th>
                  <th className="px-4 py-2.5 font-normal">{tr("Schedule", "예약명")}</th>
                  <th className="px-4 py-2.5 font-normal">{tr("Target", "대상")}</th>
                  <th className="px-4 py-2.5 font-normal">{tr("Status", "상태")}</th>
                  <th className="px-4 py-2.5 text-right font-normal">{tr("Tokens · Cost", "토큰 · 비용")}</th>
                  <th className="px-4 py-2.5 font-normal">{tr("Response", "응답")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {logs.slice(0, 20).map((l) => (
                  <tr key={l.id} className="hover:bg-raised/50">
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[12px] tabular-nums text-ink-3">
                      {formatRelativeTime(l.executedAt)} ({formatClockTime(l.executedAt, locale)})
                    </td>
                    <td className="px-4 py-2.5 font-medium text-ink">{l.scheduleName}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[12px] text-ink-2">
                      {l.targetSummary}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      {l.status === "done" ? (
                        <span className="inline-flex items-center gap-1.5 text-[12px] text-accent">
                          <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                          {tr("Success", "성공")} ({formatDuration(l.durationMs)})
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-[12px] text-negative">
                          <XCircle className="h-3.5 w-3.5" strokeWidth={1.5} />
                          {tr("Failed", "실패")}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono text-[12px] tabular-nums text-ink-2">
                      {formatTokens(l.inputTokens + l.outputTokens)} tok · {formatUsd(l.costUsd)}
                    </td>
                    <td className="max-w-xs truncate px-4 py-2.5 text-[12px] text-ink-3">
                      {l.error || l.responsePreview || "-"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Native Hermes Cron */}
      <div className="surface-card p-4 space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-[13px] font-medium text-ink">
            {tr("Hermes Native Cron", "Hermes 네이티브 Cron")} (
            <code className="font-mono text-ink-2">hermes cron list</code>)
          </h2>
          <span className="font-mono text-[11.5px] text-ink-3">
            {hermesNative.available ? tr("Connected", "연동됨") : tr("Not detected", "미감지")}
          </span>
        </div>
        <pre className="max-h-32 overflow-auto rounded-lg bg-canvas p-3 font-mono text-[11.5px] text-ink-3">
          {hermesNative.raw ||
            tr("No native Hermes cron jobs registered", "등록된 네이티브 Hermes cron 작업이 없습니다")}
        </pre>
      </div>

      {/* Create Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-line-strong bg-card p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-ink">
                {tr("New Custom Schedule", "커스텀 예약 메시지 등록")}
              </h2>
              <button onClick={() => setShowModal(false)} className="text-ink-3 hover:text-ink">
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            {error && (
              <div className="rounded-lg border border-negative/40 bg-negative/10 px-3 py-2 text-[12.5px] text-negative">
                {error}
              </div>
            )}

            <div className="space-y-3.5 text-[13px]">
              <div>
                <label className="mb-1 block text-[12px] text-ink-2">
                  {tr("Schedule Name", "예약 이름")}
                </label>
                <input
                  aria-label={tr("Schedule Name", "예약 이름")}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={tr(
                    "e.g. Claude 5h renewal or recurring messenger alert",
                    "Claude 5시간 리뉴얼 또는 메신저 정기 알림"
                  )}
                  className="surface-input h-9 w-full px-3"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] text-ink-2">
                  {tr("Target", "보낼 대상")}
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
                  {[
                    { id: "harness", label: tr("AI Harness", "AI 하네스"), sub: tr("5h renewal", "5h 리뉴얼") },
                    { id: "thread", label: tr("Thread", "스레드"), sub: tr("Existing chat", "기존 대화") },
                    { id: "native-session", label: tr("Native Session", "네이티브 세션"), sub: tr("Session ID", "세션 ID") },
                    { id: "hermes-platform", label: tr("Messenger", "메신저"), sub: "TG·Slack" },
                    { id: "webhook", label: "Webhook", sub: "HTTP POST" },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setTargetType(opt.id as ScheduleTargetType);
                        setTargetId("");
                      }}
                      className={`rounded-lg border px-2.5 py-2 text-left transition-colors duration-150 ${
                        targetType === opt.id
                          ? "border-line-strong bg-raised text-ink"
                          : "border-line bg-canvas text-ink-2 hover:text-ink"
                      }`}
                    >
                      <div className="text-[12px] font-medium">{opt.label}</div>
                      <div className="text-[10.5px] text-ink-3">{opt.sub}</div>
                    </button>
                  ))}
                </div>
              </div>

              {targetType === "harness" && (
                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="mb-1 block text-[12px] text-ink-2">
                      {tr("Harness", "하네스")}
                    </label>
                    <select
                      aria-label={tr("Harness", "하네스")}
                      value={harness}
                      onChange={(e) => {
                        const h = e.target.value as HarnessId;
                        setHarness(h);
                        setModel(defaultRenewalModel(h));
                      }}
                      className="surface-input h-9 w-full px-2.5"
                    >
                      {ALL_HARNESSES.map((h) => (
                        <option key={h} value={h}>
                          {HARNESS_META[h].label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] text-ink-2">
                      {tr("Model", "모델")}
                    </label>
                    <ModelSelect
                      aria-label={tr("Model", "모델")}
                      harness={harness}
                      harnesses={targets?.harnesses ?? []}
                      value={model}
                      onChange={setModel}
                      className="h-9 w-full"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] text-ink-2">
                      {tr("Execution Mode", "실행 모드")}
                    </label>
                    <select
                      aria-label={tr("Execution Mode", "실행 모드")}
                      value={mode}
                      onChange={(e) => setMode(e.target.value as "single" | "pipeline")}
                      className="surface-input h-9 w-full px-2.5"
                    >
                      <option value="single">{tr("Single message", "단일 메시지")}</option>
                      <option value="pipeline">{tr("Relay pipeline", "릴레이 파이프라인")}</option>
                    </select>
                  </div>
                </div>
              )}

              {targetType === "harness" && mode === "pipeline" && (
                <div>
                  <label className="mb-1 block text-[12px] text-ink-2">
                    {tr("Pipeline", "파이프라인")}
                  </label>
                  <select
                    aria-label={tr("Pipeline", "파이프라인")}
                    value={pipelineId}
                    onChange={(e) => setPipelineId(e.target.value)}
                    className="surface-input h-9 w-full px-2.5"
                  >
                    {pipelines.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {targetType === "thread" && (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="mb-1 block text-[12px] text-ink-2">
                      {tr("Target Thread", "대상 스레드")}
                    </label>
                    <select
                      aria-label={tr("Target Thread", "대상 스레드")}
                      value={targetId}
                      onChange={(e) => setTargetId(e.target.value)}
                      className="surface-input h-9 w-full px-2.5"
                    >
                      <option value="">{tr("Select thread", "스레드 선택")}</option>
                      {(targets?.threads ?? []).map((t) => (
                        <option key={t.id} value={t.id}>
                          [{HARNESS_META[t.activeHarness].short}] {t.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] text-ink-2">
                      {tr("Harness", "발송 하네스")}
                    </label>
                    <select
                      aria-label={tr("Harness", "발송 하네스")}
                      value={harness}
                      onChange={(e) => setHarness(e.target.value as HarnessId)}
                      className="surface-input h-9 w-full px-2.5"
                    >
                      {ALL_HARNESSES.map((h) => (
                        <option key={h} value={h}>
                          {HARNESS_META[h].label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {targetType === "native-session" && (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="mb-1 block text-[12px] text-ink-2">
                        {tr("Harness", "하네스")}
                      </label>
                      <select
                        aria-label={tr("Harness", "하네스")}
                        value={harness}
                        onChange={(e) => setHarness(e.target.value as HarnessId)}
                        className="surface-input h-9 w-full px-2.5"
                      >
                        {ALL_HARNESSES.map((h) => (
                          <option key={h} value={h}>
                            {HARNESS_META[h].label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[12px] text-ink-2">
                        {tr("Session ID", "세션 ID")}
                      </label>
                      <input
                        aria-label={tr("Session ID", "세션 ID")}
                        value={targetId}
                        onChange={(e) => setTargetId(e.target.value)}
                        placeholder={tr("Enter session UUID", "세션 UUID 입력")}
                        className="surface-input h-9 w-full px-2.5 font-mono text-[12px]"
                      />
                    </div>
                  </div>
                  {(targets?.nativeSessions ?? []).filter((s) => s.harness === harness).length > 0 && (
                    <select
                      value={targetId}
                      onChange={(e) => setTargetId(e.target.value)}
                      className="surface-input h-9 w-full px-2.5 text-[12px]"
                    >
                      <option value="">
                        {tr(
                          `Choose from recent ${HARNESS_META[harness].label} sessions`,
                          `최근 ${HARNESS_META[harness].label} 세션에서 선택`
                        )}
                      </option>
                      {(targets?.nativeSessions ?? [])
                        .filter((s) => s.harness === harness)
                        .slice(0, 15)
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.title.slice(0, 48)} ({s.id.slice(0, 8)})
                          </option>
                        ))}
                    </select>
                  )}
                </div>
              )}

              {targetType === "hermes-platform" && (
                <div className="space-y-1.5">
                  <label className="block text-[12px] text-ink-2">
                    {tr("Messenger Target", "메신저 대상")} (<code className="font-mono">hermes send --to</code>)
                  </label>
                  <input
                    value={targetId}
                    onChange={(e) => setTargetId(e.target.value)}
                    placeholder="telegram, discord:#ops, slack:#general"
                    className="surface-input h-9 w-full px-3 font-mono text-[12px]"
                  />
                  {(targets?.hermesTargets.targets ?? []).length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {targets!.hermesTargets.targets.map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setTargetId(t)}
                          className="rounded border border-line bg-raised px-2 py-0.5 font-mono text-[11px] text-ink"
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {targetType === "webhook" && (
                <div>
                  <label className="mb-1 block text-[12px] text-ink-2">Webhook URL</label>
                  <input
                    aria-label="Webhook URL"
                    value={targetId}
                    onChange={(e) => setTargetId(e.target.value)}
                    placeholder="https://hooks.slack.com/services/..."
                    className="surface-input h-9 w-full px-3 font-mono text-[12px]"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[12px] text-ink-2">
                    {tr("Recurrence", "반복 방식")}
                  </label>
                  <select
                    aria-label={tr("Recurrence", "반복 방식")}
                    value={scheduleType}
                    onChange={(e) =>
                      setScheduleType(e.target.value as "interval" | "cron" | "once")
                    }
                    className="surface-input h-9 w-full px-2.5"
                  >
                    <option value="interval">{tr("Rolling interval (every N min)", "롤링 간격 (매 N분)")}</option>
                    <option value="cron">{tr("Cron (fixed time)", "Cron (고정 시각)")}</option>
                    <option value="once">{tr("One-time", "1회 예약")}</option>
                  </select>
                </div>

                {scheduleType === "interval" ? (
                  <div>
                    <label className="mb-1 block text-[12px] text-ink-2">
                      {tr("Interval (min)", "반복 간격 (분)")}
                    </label>
                    <input
                      aria-label={tr("Interval (min)", "반복 간격 (분)")}
                      type="number"
                      min={1}
                      max={43200}
                      value={intervalMinutes}
                      onChange={(e) => setIntervalMinutes(Number(e.target.value))}
                      className="surface-input h-9 w-full px-3 font-mono text-[12px]"
                    />
                  </div>
                ) : scheduleType === "cron" ? (
                  <div>
                    <label className="mb-1 block text-[12px] text-ink-2">
                      {tr("Cron Expression", "Cron 표현식")}
                    </label>
                    <input
                      aria-label={tr("Cron Expression", "Cron 표현식")}
                      value={cronExpr}
                      onChange={(e) => setCronExpr(e.target.value)}
                      className="surface-input h-9 w-full px-3 font-mono text-[12px]"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="mb-1 block text-[12px] text-ink-2">
                      {tr("Run At", "실행 시각")}
                    </label>
                    <input
                      aria-label={tr("Run At", "실행 시각")}
                      type="datetime-local"
                      value={onceTime}
                      onChange={(e) => setOnceTime(e.target.value)}
                      className="surface-input h-9 w-full px-2.5"
                    />
                  </div>
                )}
              </div>

              {scheduleType === "interval" && (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-1.5">
                    {INTERVAL_PRESETS.map((p) => (
                      <button
                        key={p.mins}
                        type="button"
                        onClick={() => setIntervalMinutes(p.mins)}
                        className={`rounded-md border px-2 py-1 text-[11px] ${
                          intervalMinutes === p.mins
                            ? "border-line-strong bg-raised text-ink"
                            : "border-line bg-canvas text-ink-2"
                        }`}
                      >
                        {tr(p.labelEn, p.labelKo)}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink-2">
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={useActiveWindow}
                        onChange={(e) => setUseActiveWindow(e.target.checked)}
                      />
                      <span>{tr("Restrict active hours", "활동 시간대 제한")}</span>
                    </label>
                    {useActiveWindow && (
                      <div className="flex items-center gap-1 font-mono">
                        <input
                          type="time"
                          value={activeWindowStart}
                          onChange={(e) => setActiveWindowStart(e.target.value)}
                          className="surface-input h-7 px-2 text-[11.5px]"
                        />
                        <span>~</span>
                        <input
                          type="time"
                          value={activeWindowEnd}
                          onChange={(e) => setActiveWindowEnd(e.target.value)}
                          className="surface-input h-7 px-2 text-[11.5px]"
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}

              {scheduleType === "cron" && (
                <div className="flex flex-wrap gap-1.5">
                  {CRON_PRESETS.map((p) => (
                    <button
                      key={p.expr}
                      type="button"
                      onClick={() => setCronExpr(p.expr)}
                      className="rounded-md border border-line bg-canvas px-2 py-1 text-[11px] text-ink-2 hover:text-ink"
                    >
                      {tr(p.labelEn, p.labelKo)} ({p.expr})
                    </button>
                  ))}
                </div>
              )}

              <div>
                <label className="mb-1 block text-[12px] text-ink-2">
                  {tr("Message", "보낼 메시지")}
                </label>
                <textarea
                  aria-label={tr("Message", "보낼 메시지")}
                  rows={3}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  className="surface-input w-full p-3 font-mono text-[12px]"
                />
              </div>

              <div className="flex flex-wrap gap-4 pt-1 text-[12px] text-ink-2">
                {(targetType === "harness" ||
                  targetType === "thread" ||
                  targetType === "native-session") && (
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={minimalTokenMode}
                      onChange={(e) => setMinimalTokenMode(e.target.checked)}
                    />
                    <span>{tr("Ultra-low-token mode", "초저토큰 모드")}</span>
                  </label>
                )}
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={isWindowRenewal}
                    onChange={(e) => setIsWindowRenewal(e.target.checked)}
                  />
                  <span>{tr("Show 5h countdown", "5시간 카운트다운 표시")}</span>
                </label>
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={runImmediately}
                    onChange={(e) => setRunImmediately(e.target.checked)}
                  />
                  <span>{tr("Send once after saving", "저장 직후 1회 발송")}</span>
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setShowModal(false)} className="btn-secondary h-9 px-3.5 text-[13px]">
                {tr("Cancel", "취소")}
              </button>
              <button
                onClick={handleCreate}
                disabled={!name.trim() || !prompt.trim()}
                className="btn-primary h-9 px-4 text-[13px]"
              >
                {tr("Save", "저장")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
