import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { BudgetPolicy, HarnessId, RunRecord, TelemetryOverview } from "../types";
import { api } from "../lib/api";
import { useI18n } from "../lib/i18n";
import {
  formatDuration,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  formatTokens,
  formatUsdFixed,
  HARNESS_META,
} from "../lib/format";

export function TelemetryView() {
  const { tr } = useI18n();
  const [days, setDays] = useState(14);
  const [overview, setOverview] = useState<TelemetryOverview | null>(null);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [budgets, setBudgets] = useState<BudgetPolicy[]>([]);
  const [loading, setLoading] = useState(false);

  const load = async (force = false) => {
    setLoading(true);
    try {
      const [ov, r, b] = await Promise.all([
        api<TelemetryOverview>(`/api/telemetry/overview?days=${days}${force ? "&refresh=1" : ""}`),
        api<RunRecord[]>("/api/runs?limit=40"),
        api<{ policies: BudgetPolicy[] }>("/api/budgets"),
      ]);
      setOverview(ov);
      setRuns(r);
      setBudgets(b.policies);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [days]);

  const handleUpdateBudget = async (p: BudgetPolicy, dailyUsdLimit: number) => {
    await api(`/api/budgets/${p.scope}`, {
      method: "PUT",
      // A limit only does something with auto-downgrade on; Hermes is already the $0 target.
      body: JSON.stringify({
        dailyUsdLimit,
        autoDowngrade: dailyUsdLimit > 0 && p.scope !== "hermes",
      }),
    });
    await load();
  };

  const maxDayTokens = Math.max(
    1,
    ...(overview?.dailySeries.map(
      (d) => d.claudeTokens + d.hermesTokens + d.agyTokens + d.codexTokens
    ) ?? [1])
  );

  return (
    <div className="h-full overflow-y-auto p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[20px] font-semibold text-ink">
            {tr("Tokens & Cost", "토큰 · 비용 분석")}
          </h1>
          <p className="mt-1 text-[13px] text-ink-2">
            {tr(
              "Aggregates local Claude, Hermes, Antigravity, and Codex session stores alongside Braid run logs.",
              "로컬 Claude, Hermes, Antigravity, Codex 세션 저장소와 Braid 실행 기록을 통합 집계합니다."
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-line bg-deep p-0.5 text-[12px]">
            {[7, 14, 30].map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                className={`h-8 rounded-md px-3 font-medium transition-colors duration-150 ${
                  days === d ? "bg-raised text-ink" : "text-ink-3 hover:text-ink"
                }`}
              >
                {tr(`${formatNumber(d)}d`, `${formatNumber(d)}일`)}
              </button>
            ))}
          </div>
          <button
            onClick={() => void load(true)}
            className="btn-secondary inline-flex h-9 items-center gap-1.5 px-3 text-[13px]"
          >
            <RefreshCw className={`h-4 w-4 text-ink-3 ${loading ? "animate-spin" : ""}`} strokeWidth={1.5} />
            {tr("Recalculate", "재집계")}
          </button>
        </div>
      </div>

      {!overview && loading && (
        <div className="surface-card p-10 text-center text-[13px] text-ink-3">
          {tr(
            "Aggregating token telemetry across 4 local harnesses...",
            "로컬 4개 하네스 토큰 데이터를 집계하는 중"
          )}
        </div>
      )}

      {overview && (
        <>
          {/* 4 Stat Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="surface-card p-5">
              <div className="text-[12.5px] text-ink-2">
                {tr(`Est. Savings (${formatNumber(days)}d)`, `추정 절감액 (${formatNumber(days)}일)`)}
              </div>
              <div className="mt-2 font-mono text-[28px] font-medium leading-none tabular-nums text-accent">
                {formatUsdFixed(overview.totals.estimatedSavingsUsd)}
              </div>
              <div className="mt-3 font-mono text-[12px] tabular-nums text-ink-3">
                {tr("Baseline", "기준")} {formatUsdFixed(overview.totals.claudeOnlyBaselineUsd)} →{" "}
                {tr("Actual", "실제")}{" "}
                <span className="text-ink-2">{formatUsdFixed(overview.totals.actualUsd)}</span>
              </div>
            </div>

            <div className="surface-card p-5">
              <div className="text-[12.5px] text-ink-2">
                {tr("Non-Claude Offload Share", "비-Claude 오프로딩 비중")}
              </div>
              <div className="mt-2 font-mono text-[28px] font-medium leading-none tabular-nums text-ink">
                {formatPercent(overview.totals.offloadedTokenSharePct)}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11.5px] tabular-nums text-ink-3">
                <span>H {formatTokens(overview.totals.hermesTokens)}</span>
                <span>A {formatTokens(overview.totals.agyTokens)}</span>
                <span>X {formatTokens(overview.totals.codexTokens)}</span>
                <span>C {formatTokens(overview.totals.claudeTokens)}</span>
              </div>
            </div>

            <div className="surface-card p-5">
              <div className="text-[12.5px] text-ink-2">
                {tr(`Total Tokens (${formatNumber(days)}d)`, `총 처리 토큰 (${formatNumber(days)}일)`)}
              </div>
              <div className="mt-2 font-mono text-[28px] font-medium leading-none tabular-nums text-ink">
                {formatTokens(overview.totals.totalTokens)}
              </div>
              <div className="mt-3 font-mono text-[12px] tabular-nums text-ink-3">
                {tr("Today", "오늘 지출")}{" "}
                <span className="text-ink-2">{formatUsdFixed(overview.today.totalUsd)}</span> ·{" "}
                {tr("Saved", "절감")}{" "}
                <span className="text-accent">{formatUsdFixed(overview.today.savedUsd)}</span>
              </div>
            </div>

            <div className="surface-card p-5">
              <div className="text-[12.5px] text-ink-2">
                {tr("Prompt Cache Hit Rate", "프롬프트 캐시 히트율")}
              </div>
              <div className="mt-2 font-mono text-[28px] font-medium leading-none tabular-nums text-ink">
                {formatPercent(overview.totals.cacheHitRatePct)}
              </div>
              <div className="mt-3 font-mono text-[12px] tabular-nums text-ink-3">
                {tr("Cache Read", "캐시 재사용")} {formatTokens(overview.totals.cacheReadTokens)} tok
              </div>
            </div>
          </div>

          {/* Quiet source meta line */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 border-y border-line py-2.5 font-mono text-[12px] tabular-nums text-ink-3">
            <span>{tr("Sources", "감지 소스")}</span>
            <span>
              Claude {formatNumber(overview.sources.claudeJsonlFiles)} ({tr("sub", "서브")}{" "}
              {formatNumber(overview.sources.claudeSubagentFiles)})
            </span>
            <span>
              Hermes {formatNumber(overview.sources.hermesDbSessions)} ({tr("sub", "서브")}{" "}
              {formatNumber(overview.sources.hermesSubSessions)})
            </span>
            <span>
              AGY {formatNumber(overview.sources.agyDbConversations)} ({tr("sub", "서브")}{" "}
              {formatNumber(overview.sources.agySubConversations)})
            </span>
            <span>Codex {formatNumber(overview.sources.codexJsonlFiles)}</span>
            <span>
              {tr("Braid Runs", "Braid 실행")}{" "}
              {formatNumber(overview.sources.orchestratorRuns)} · {tr("sub", "서브")}{" "}
              {formatNumber(overview.sources.orchestratorSubSessions)}
            </span>
          </div>

          {/* Asymmetric 2/3 Primary Chart + 1/3 Budget List */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className="xl:col-span-2 surface-card p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-[14px] font-medium text-ink">
                    {tr(
                      `Daily Token Distribution by Harness (${formatNumber(days)}d)`,
                      `일별 하네스 토큰 분포 (${formatNumber(days)}일)`
                    )}
                  </h2>
                  <div className="mt-0.5 font-mono text-[11.5px] tabular-nums text-ink-3">
                    {tr("Daily peak", "일 최대")} {formatTokens(maxDayTokens)} tok
                  </div>
                </div>
                <div className="flex items-center gap-4 text-[12px] text-ink-2">
                  {(["hermes", "agy", "codex", "claude"] as HarnessId[]).map((h) => (
                    <span key={h} className="inline-flex items-center gap-1.5">
                      <span
                        className="h-2 w-2 rounded-xs"
                        style={{ backgroundColor: HARNESS_META[h].barColor }}
                      />
                      {HARNESS_META[h].label}
                    </span>
                  ))}
                </div>
              </div>

              <div className="relative h-64 pt-4">
                <div className="pointer-events-none absolute inset-x-0 top-4 bottom-6 flex flex-col justify-between">
                  {[1, 0.5, 0].map((ratio) => (
                    <div
                      key={ratio}
                      className="flex items-center border-b border-line pb-1"
                    >
                      <span className="font-mono text-[10px] tabular-nums text-ink-3">
                        {formatTokens(maxDayTokens * ratio)}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="relative z-10 flex h-full items-end gap-1.5 pl-14">
                  {overview.dailySeries.map((d) => {
                    const total = d.claudeTokens + d.hermesTokens + d.agyTokens + d.codexTokens;
                    const heightPct =
                      total > 0 ? Math.max(3, Math.round((total / maxDayTokens) * 100)) : 1;
                    const hShare = total > 0 ? (d.hermesTokens / total) * 100 : 0;
                    const aShare = total > 0 ? (d.agyTokens / total) * 100 : 0;
                    const xShare = total > 0 ? (d.codexTokens / total) * 100 : 0;
                    const cShare = total > 0 ? (d.claudeTokens / total) * 100 : 0;
                    return (
                      <div
                        key={d.date}
                        className="group relative flex h-full flex-1 flex-col items-center justify-end"
                      >
                        <div className="pointer-events-none absolute -top-2 z-20 hidden w-44 rounded-lg border border-line-strong bg-card px-3 py-2 font-mono text-[11px] tabular-nums shadow-md group-hover:block">
                          <div className="mb-1 text-ink">{d.date}</div>
                          <div className="flex justify-between text-ink-2">
                            <span>Hermes</span>
                            <span>{formatTokens(d.hermesTokens)}</span>
                          </div>
                          <div className="flex justify-between text-ink-2">
                            <span>AGY</span>
                            <span>{formatTokens(d.agyTokens)}</span>
                          </div>
                          <div className="flex justify-between text-ink-2">
                            <span>Codex</span>
                            <span>{formatTokens(d.codexTokens)}</span>
                          </div>
                          <div className="flex justify-between text-ink-2">
                            <span>Claude</span>
                            <span>{formatTokens(d.claudeTokens)}</span>
                          </div>
                          <div className="mt-1 flex justify-between border-t border-line pt-1 text-accent">
                            <span>{tr("Saved", "절감")}</span>
                            <span>{formatUsdFixed(d.savedUsd)}</span>
                          </div>
                        </div>

                        <div className="flex h-[calc(100%-24px)] w-full items-end justify-center">
                          <div
                            style={{ height: `${heightPct}%` }}
                            className="flex w-full max-w-[28px] flex-col-reverse overflow-hidden rounded-t bg-raised"
                          >
                            <div
                              style={{ height: `${hShare}%`, backgroundColor: HARNESS_META.hermes.barColor }}
                            />
                            <div
                              style={{ height: `${aShare}%`, backgroundColor: HARNESS_META.agy.barColor }}
                            />
                            <div
                              style={{ height: `${xShare}%`, backgroundColor: HARNESS_META.codex.barColor }}
                            />
                            <div
                              style={{ height: `${cShare}%`, backgroundColor: HARNESS_META.claude.barColor }}
                            />
                          </div>
                        </div>
                        <span className="mt-2 font-mono text-[10px] tabular-nums text-ink-3">
                          {d.date.slice(5)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Budget Guard List */}
            <div className="surface-card p-5 space-y-4">
              <h2 className="text-[14px] font-medium text-ink">
                {tr("Daily Budget Guard (Today)", "오늘 일일 예산 가드")}
              </h2>

              <div className="space-y-4">
                {budgets.map((b) => {
                  const spentUsd =
                    b.scope === "global"
                      ? overview.today.totalUsd
                      : b.scope === "claude"
                        ? overview.today.claudeUsd
                        : b.scope === "agy"
                          ? overview.today.agyUsd
                          : b.scope === "codex"
                            ? overview.today.codexUsd
                            : overview.today.hermesUsd;
                  const pct =
                    b.dailyUsdLimit > 0
                      ? Math.min(100, Math.round((spentUsd / b.dailyUsdLimit) * 100))
                      : 0;
                  const fillClass =
                    pct >= 90 ? "bg-negative" : pct >= b.warnThresholdPct ? "bg-[#d99b52]" : "bg-accent";
                  return (
                    <div key={b.scope} className="space-y-1.5">
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="font-medium text-ink">
                          {b.scope === "global"
                            ? tr("Global", "전체")
                            : HARNESS_META[b.scope as HarnessId]?.label ?? b.scope}
                        </span>
                        <div className="flex items-center gap-1.5 font-mono text-[12px] tabular-nums">
                          <span className="text-ink">{formatUsdFixed(spentUsd)}</span>
                          <span className="text-ink-3">/</span>
                          <input
                            type="number"
                            step="1"
                            min="0"
                            aria-label={`${
                              b.scope === "global"
                                ? tr("Global", "전체")
                                : HARNESS_META[b.scope as HarnessId]?.label ?? b.scope
                            }: ${tr("Daily USD limit", "일일 USD 한도")}`}
                            defaultValue={b.dailyUsdLimit || ""}
                            placeholder={tr("None", "없음")}
                            onBlur={(e) => {
                              const v = Number(e.target.value || 0);
                              if (!Number.isNaN(v) && v !== b.dailyUsdLimit) {
                                void handleUpdateBudget(b, v);
                              }
                            }}
                            className="surface-input h-7 w-16 px-1.5 text-right font-mono text-[12px]"
                          />
                          <span className="text-ink-3">USD</span>
                        </div>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-raised">
                        <div style={{ width: `${pct}%` }} className={`h-full ${fillClass}`} />
                      </div>
                      {b.autoDowngrade && (
                        <div className="font-mono text-[11px] text-ink-3">
                          {tr("On limit →", "초과 시 전환 →")} {b.downgradeToHarness}/{b.downgradeToModel}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Model Breakdown Table */}
          <div className="surface-card overflow-hidden">
            <div className="border-b border-line px-5 py-3.5">
              <h2 className="text-[14px] font-medium text-ink">
                {tr("Tokens & Cost by Model", "모델별 토큰 및 비용 내역")}
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[12.5px]">
                <thead className="border-b border-line bg-canvas text-[12px] text-ink-3">
                  <tr>
                    <th className="px-5 py-2.5 font-normal">{tr("Harness", "하네스")}</th>
                    <th className="px-4 py-2.5 font-normal">{tr("Model", "모델")}</th>
                    <th className="px-4 py-2.5 text-right font-normal">{tr("Sessions", "세션")}</th>
                    <th className="px-4 py-2.5 text-right font-normal">{tr("Input Tokens", "입력 토큰")}</th>
                    <th className="px-4 py-2.5 text-right font-normal">{tr("Output Tokens", "출력 토큰")}</th>
                    <th className="px-4 py-2.5 text-right font-normal">{tr("Cache Read", "캐시 재사용")}</th>
                    <th className="px-4 py-2.5 text-right font-normal">{tr("Cost", "비용")}</th>
                    <th className="px-5 py-2.5 text-right font-normal">{tr("Savings", "절감액")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line font-mono tabular-nums">
                  {overview.byModel.slice(0, 15).map((row) => {
                    const m = HARNESS_META[row.harness as HarnessId];
                    return (
                      <tr key={`${row.harness}:${row.model}`} className="hover:bg-raised/45">
                        <td className="px-5 py-2.5 font-sans">
                          <span className="inline-flex items-center gap-2 text-ink">
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: m.dotColor }}
                            />
                            {m.label}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-ink">{row.model}</td>
                        <td className="px-4 py-2.5 text-right text-ink-2">
                          {formatNumber(row.sessions)}
                        </td>
                        <td className="px-4 py-2.5 text-right text-ink-2">
                          {formatTokens(row.inputTokens)}
                        </td>
                        <td className="px-4 py-2.5 text-right text-ink-2">
                          {formatTokens(row.outputTokens)}
                        </td>
                        <td className="px-4 py-2.5 text-right text-ink-2">
                          {formatTokens(row.cacheReadTokens)}
                        </td>
                        <td className="px-4 py-2.5 text-right text-ink">
                          {formatUsdFixed(row.actualUsd)}
                        </td>
                        <td className="px-5 py-2.5 text-right text-accent">
                          {row.savedUsd > 0 ? `+${formatUsdFixed(row.savedUsd)}` : "-"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Recent Braid Runs */}
          {runs.length > 0 && (
            <div className="surface-card overflow-hidden">
              <div className="border-b border-line px-5 py-3.5">
                <h2 className="text-[14px] font-medium text-ink">
                  {tr("Recent Braid Runs", "최근 Braid 실행 이력")}
                </h2>
              </div>
              <div className="divide-y divide-line">
                {runs.slice(0, 12).map((r) => {
                  const m = HARNESS_META[r.harness];
                  return (
                    <div
                      key={r.id}
                      className="flex flex-wrap items-center gap-3 px-5 py-2.5 text-[12.5px]"
                    >
                      <span className="inline-flex w-20 items-center gap-1.5 text-ink">
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: m.dotColor }}
                        />
                        {m.label}
                      </span>
                      <span className="font-mono text-[12px] text-ink-3">{r.model}</span>
                      <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-[11px] text-ink-2">
                        {r.purpose}
                      </span>
                      <span className="flex-1 truncate text-ink">{r.prompt}</span>
                      <span className="font-mono text-[12px] tabular-nums text-ink-2">
                        {formatTokens(r.inputTokens + r.outputTokens)} tok
                      </span>
                      <span className="font-mono text-[12px] tabular-nums text-accent">
                        -{formatUsdFixed(r.savedUsd)}
                      </span>
                      <span className="font-mono text-[11.5px] tabular-nums text-ink-3">
                        {formatDuration(r.durationMs)} · {formatRelativeTime(r.startedAt)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
