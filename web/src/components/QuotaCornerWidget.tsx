import { useEffect, useState } from "react";
import { RefreshCw, Save, SlidersHorizontal, X } from "lucide-react";
import type { QuotaLimitsConfig, QuotaPoolSummary, QuotaSnapshot } from "../types";
import { api } from "../lib/api";
import {
  formatNumber,
  formatPercent,
  formatTokens,
  formatUsdFixed,
  HARNESS_META,
} from "../lib/format";
import { useI18n } from "../lib/i18n";

interface QuotaCornerWidgetProps {
  quota: QuotaSnapshot | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onUpdated: (next: QuotaSnapshot) => void;
  onOpenScheduler: () => void;
}

const CLAUDE_PLAN_PRESETS: Array<{
  id: QuotaLimitsConfig["claudePlan"];
  label: string;
  fiveHour: number;
  weekly: number;
}> = [
  { id: "pro", label: "Pro", fiveHour: 5_000_000, weekly: 35_000_000 },
  { id: "max5x", label: "Max 5x", fiveHour: 25_000_000, weekly: 150_000_000 },
  { id: "max20x", label: "Max 20x", fiveHour: 100_000_000, weekly: 500_000_000 },
];

const CODEX_PLAN_PRESETS: Array<{
  id: QuotaLimitsConfig["codexPlan"];
  label: string;
  fiveHour: number;
  weekly: number;
}> = [
  { id: "plus", label: "Plus", fiveHour: 15_000_000, weekly: 120_000_000 },
  { id: "pro", label: "Pro", fiveHour: 60_000_000, weekly: 400_000_000 },
];

function pctToneClass(pct: number | null): string {
  if (pct === null) return "text-ink-3";
  if (pct <= 20) return "text-negative";
  if (pct <= 45) return "text-[#d99b52]";
  return "text-accent";
}

function barFillClass(pct: number | null): string {
  if (pct === null) return "bg-ink-3/40";
  if (pct <= 20) return "bg-negative";
  if (pct <= 45) return "bg-[#d99b52]";
  return "bg-accent";
}

function compactReset(label: string | null, isEn: boolean): string {
  if (!label) return "";
  return label
    .replace("곧 리셋", isEn ? "soon" : "곧")
    .replace(/\s*후$/, "")
    .replace("일 ", "d ")
    .replace("시간 ", "h ")
    .replace("시간", "h")
    .replace("분", "m")
    .trim();
}

function formatModalReset(label: string | null, isEn: boolean): string {
  if (!label) return "";
  if (!isEn) return `리셋 ${label}`;
  const compact = compactReset(label, true);
  if (!compact) return "";
  return compact === "soon" ? "Resets soon" : `Resets in ${compact}`;
}

function MiniBar({
  tag,
  pct,
  rightText,
}: {
  tag: string;
  pct: number | null;
  rightText?: string;
}) {
  const safePct = pct === null ? 0 : Math.max(0, Math.min(100, pct));
  return (
    <div className="flex items-center gap-1.5 font-mono text-[10.5px] leading-none tabular-nums">
      <span className="w-5 shrink-0 text-ink-3">{tag}</span>
      <div className="h-1 flex-1 overflow-hidden rounded-full bg-raised">
        <div style={{ width: `${safePct}%` }} className={`h-full ${barFillClass(pct)}`} />
      </div>
      <span className={`w-8 shrink-0 text-right font-medium ${pctToneClass(pct)}`}>
        {pct !== null ? formatPercent(pct) : "-"}
      </span>
      {rightText && (
        <span className="w-11 shrink-0 truncate text-right text-[10px] text-ink-3">
          {rightText}
        </span>
      )}
    </div>
  );
}

export function QuotaCornerWidget({
  quota,
  loading,
  onRefresh,
  onUpdated,
  onOpenScheduler,
}: QuotaCornerWidgetProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [draft, setDraft] = useState<QuotaLimitsConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const { isEn, tr } = useI18n();

  useEffect(() => {
    if (quota && modalOpen && !draft) {
      setDraft({ ...quota.limits });
    }
  }, [quota, modalOpen, draft]);

  const openModal = () => {
    if (quota) setDraft({ ...quota.limits });
    setModalOpen(true);
  };

  const handleSaveLimits = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const fresh = await api<QuotaSnapshot>("/api/quotas/limits", {
        method: "PUT",
        body: JSON.stringify(draft),
      });
      onUpdated(fresh);
      setModalOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const pools = quota?.pools ?? [];

  // Separate primary bars (AGY Gemini, Claude) and compact rows (AGY 3P, Codex, Hermes)
  const agyGemini = pools.find((p) => p.id === "agy-gemini");
  const agy3p = pools.find((p) => p.id === "agy-3p");
  const claude = pools.find((p) => p.id === "claude");
  const codex = pools.find((p) => p.id === "codex");
  const hermes = pools.find((p) => p.id === "hermes");

  const renderFullPoolRow = (pool: QuotaPoolSummary) => {
    const meta = HARNESS_META[pool.harness];
    const fiveHint =
      pool.fiveHour.remainingTokens !== null
        ? formatTokens(pool.fiveHour.remainingTokens)
        : compactReset(pool.fiveHour.resetLabel, isEn);
    const weekHint =
      pool.weekly.remainingTokens !== null
        ? formatTokens(pool.weekly.remainingTokens)
        : compactReset(pool.weekly.resetLabel, isEn);

    return (
      <button
        key={pool.id}
        type="button"
        onClick={openModal}
        className="block w-full rounded-md px-1.5 py-1.5 text-left transition-colors duration-150 hover:bg-card"
        title={tr(
          "Click to view 5-hour & weekly quota details and adjust plan limits",
          "클릭해 5시간 · 주간 남은 토큰 상세 및 플랜 한도 조정"
        )}
      >
        <div className="mb-1 flex items-center justify-between gap-1">
          <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] font-medium text-ink">
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: pool.installed ? meta.dotColor : "#71717a" }}
            />
            <span className="truncate">{pool.label}</span>
          </span>
          <span className="shrink-0 font-mono text-[10px] text-ink-3">
            {pool.source === "live-cli" ? tr("Live", "실시간") : tr("Est.", "추정")}
          </span>
        </div>
        <div className="space-y-1">
          <MiniBar tag="5h" pct={pool.fiveHour.remainingPct} rightText={fiveHint} />
          <MiniBar tag={tr("7d", "주")} pct={pool.weekly.remainingPct} rightText={weekHint} />
        </div>
      </button>
    );
  };

  return (
    <>
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11.5px] font-medium text-ink-2">
            {tr("Quota Left (5h · 7d)", "남은 토큰 (5h · 주간)")}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void onRefresh()}
              className="rounded p-1 text-ink-3 transition-colors duration-150 hover:bg-card hover:text-ink"
              title={tr("Refresh quotas", "쿼터 새로고침")}
            >
              <RefreshCw
                className={`h-3 w-3 ${loading ? "animate-spin" : ""}`}
                strokeWidth={1.5}
              />
            </button>
            <button
              type="button"
              onClick={openModal}
              className="rounded p-1 text-ink-3 transition-colors duration-150 hover:bg-card hover:text-ink"
              title={tr("View details & plan limits", "상세 보기 및 한도 설정")}
            >
              <SlidersHorizontal className="h-3 w-3" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        <div className="rounded-lg border border-line bg-canvas p-1.5 space-y-1">
          {!quota ? (
            <div className="px-2 py-3 text-center font-mono text-[11px] text-ink-3">
              {tr("Loading quotas…", "쿼터 집계 중…")}
            </div>
          ) : (
            <>
              {agyGemini && renderFullPoolRow(agyGemini)}
              {claude && renderFullPoolRow(claude)}

              {/* Compact 1-line summary rows for secondary pools */}
              <div className="space-y-0.5 border-t border-line pt-1">
                {agy3p && (
                  <button
                    type="button"
                    onClick={openModal}
                    className="flex w-full items-center justify-between rounded px-1.5 py-1 text-[11px] transition-colors duration-150 hover:bg-card"
                  >
                    <span className="flex items-center gap-1.5 text-ink-2">
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: HARNESS_META.agy.dotColor }}
                      />
                      AGY 3P
                    </span>
                    <span className="font-mono text-[10.5px] tabular-nums text-ink-2">
                      5h{" "}
                      <span className={pctToneClass(agy3p.fiveHour.remainingPct)}>
                        {agy3p.fiveHour.remainingPct !== null
                          ? formatPercent(agy3p.fiveHour.remainingPct)
                          : "-"}
                      </span>{" "}
                      · {tr("7d", "주")}{" "}
                      <span className={pctToneClass(agy3p.weekly.remainingPct)}>
                        {agy3p.weekly.remainingPct !== null
                          ? formatPercent(agy3p.weekly.remainingPct)
                          : "-"}
                      </span>
                    </span>
                  </button>
                )}

                {codex && (
                  <button
                    type="button"
                    onClick={openModal}
                    className="flex w-full items-center justify-between rounded px-1.5 py-1 text-[11px] transition-colors duration-150 hover:bg-card"
                  >
                    <span className="flex items-center gap-1.5 text-ink-2">
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{
                          backgroundColor: codex.installed
                            ? HARNESS_META.codex.dotColor
                            : "#71717a",
                        }}
                      />
                      Codex
                    </span>
                    <span className="font-mono text-[10.5px] tabular-nums text-ink-3">
                      {codex.installed
                        ? `5h ${formatPercent(codex.fiveHour.remainingPct ?? 100)} · ${tr("7d", "주")} ${formatPercent(codex.weekly.remainingPct ?? 100)}`
                        : tr("Not installed", "미설치")}
                    </span>
                  </button>
                )}

                {hermes && (
                  <button
                    type="button"
                    onClick={openModal}
                    className="flex w-full items-center justify-between rounded px-1.5 py-1 text-[11px] transition-colors duration-150 hover:bg-card"
                  >
                    <span className="flex items-center gap-1.5 text-ink-2">
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{
                          backgroundColor: hermes.installed
                            ? HARNESS_META.hermes.dotColor
                            : "#71717a",
                        }}
                      />
                      Hermes
                    </span>
                    <span className="font-mono text-[10.5px] tabular-nums text-accent">
                      {tr("Unlimited ($0)", "무제한 ($0)")}
                    </span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Detailed Quota & Plan Limit Modal */}
      {modalOpen && quota && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-line-strong bg-card p-5 space-y-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-line pb-3">
              <div>
                <h2 className="text-[16px] font-semibold text-ink">
                  {tr("Remaining Quota Details (5-Hour · Weekly)", "남은 토큰 · 쿼터 상세 (5시간 · 주간)")}
                </h2>
                <p className="mt-0.5 text-[12px] text-ink-2">
                  {tr(
                    "AGY shows live official CLI quotas; Claude & Codex compare local active non-cached tokens against your configured plan caps.",
                    "AGY는 실시간 CLI 공식 쿼터를 표시하고, Claude·Codex는 로컬 비캐시 활성 토큰(입력+출력+캐시생성)을 설정된 플랜 한도와 비교합니다."
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded p-1 text-ink-3 hover:text-ink"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            {/* Pool Breakdown Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {pools.map((p) => {
                const meta = HARNESS_META[p.harness];
                return (
                  <div
                    key={p.id}
                    className="rounded-xl border border-line bg-canvas p-3.5 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: p.installed ? meta.dotColor : "#71717a" }}
                        />
                        {p.label}
                      </span>
                      <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-[10.5px] text-ink-2">
                        {p.source === "live-cli"
                          ? tr("Live CLI", "실시간 CLI")
                          : p.unlimited
                            ? tr("Local Unlimited", "로컬 무제한")
                            : tr("Local Estimate", "로컬 추정")}
                      </span>
                    </div>

                    {p.unlimited ? (
                      <div className="space-y-1 font-mono text-[11.5px] tabular-nums text-ink-2">
                        <div className="flex justify-between">
                          <span className="text-ink-3">{tr("5h Offloaded", "5시간 오프로딩")}</span>
                          <span className="text-accent">
                            {formatTokens(p.fiveHour.usedTokens)} tok ($0)
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-ink-3">
                            {tr("Weekly Offloaded", "주간 오프로딩")}
                          </span>
                          <span className="text-accent">
                            {formatTokens(p.weekly.usedTokens)} tok ($0)
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {/* 5-hour window */}
                        <div className="space-y-1">
                          <div className="flex items-center justify-between font-mono text-[11.5px] tabular-nums">
                            <span className="text-ink-2">{tr("5h Remaining", "5시간 남은량")}</span>
                            <span className={`font-medium ${pctToneClass(p.fiveHour.remainingPct)}`}>
                              {p.fiveHour.remainingPct !== null
                                ? formatPercent(p.fiveHour.remainingPct)
                                : "-"}
                              {p.fiveHour.remainingTokens !== null
                                ? ` · ${formatTokens(p.fiveHour.remainingTokens)} tok`
                                : ""}
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-raised">
                            <div
                              style={{ width: `${p.fiveHour.remainingPct ?? 0}%` }}
                              className={`h-full ${barFillClass(p.fiveHour.remainingPct)}`}
                            />
                          </div>
                          <div className="flex justify-between font-mono text-[10.5px] tabular-nums text-ink-3">
                            <span>
                              {p.fiveHour.limitTokens !== null
                                ? tr(
                                    `Used ${formatTokens(p.fiveHour.usedTokens)} / ${formatTokens(p.fiveHour.limitTokens)}`,
                                    `사용 ${formatTokens(p.fiveHour.usedTokens)} / ${formatTokens(p.fiveHour.limitTokens)}`
                                  )
                                : p.fiveHour.usedTokens > 0
                                  ? tr(
                                      `Local log ${formatTokens(p.fiveHour.usedTokens)}`,
                                      `로컬 기록 ${formatTokens(p.fiveHour.usedTokens)}`
                                    )
                                  : tr("Official server", "공식 서버 기준")}
                            </span>
                            <span>{formatModalReset(p.fiveHour.resetLabel, isEn)}</span>
                          </div>
                        </div>

                        {/* Weekly window */}
                        <div className="space-y-1">
                          <div className="flex items-center justify-between font-mono text-[11.5px] tabular-nums">
                            <span className="text-ink-2">
                              {tr("Weekly Remaining", "주간 남은량")}
                            </span>
                            <span className={`font-medium ${pctToneClass(p.weekly.remainingPct)}`}>
                              {p.weekly.remainingPct !== null
                                ? formatPercent(p.weekly.remainingPct)
                                : "-"}
                              {p.weekly.remainingTokens !== null
                                ? ` · ${formatTokens(p.weekly.remainingTokens)} tok`
                                : ""}
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-raised">
                            <div
                              style={{ width: `${p.weekly.remainingPct ?? 0}%` }}
                              className={`h-full ${barFillClass(p.weekly.remainingPct)}`}
                            />
                          </div>
                          <div className="flex justify-between font-mono text-[10.5px] tabular-nums text-ink-3">
                            <span>
                              {p.weekly.limitTokens !== null
                                ? tr(
                                    `Used ${formatTokens(p.weekly.usedTokens)} / ${formatTokens(p.weekly.limitTokens)}`,
                                    `사용 ${formatTokens(p.weekly.usedTokens)} / ${formatTokens(p.weekly.limitTokens)}`
                                  )
                                : p.weekly.usedUsd > 0
                                  ? tr(
                                      `Est. ${formatUsdFixed(p.weekly.usedUsd)}`,
                                      `추정 ${formatUsdFixed(p.weekly.usedUsd)}`
                                    )
                                  : tr("Official server", "공식 서버 기준")}
                            </span>
                            <span>{formatModalReset(p.weekly.resetLabel, isEn)}</span>
                          </div>
                        </div>
                      </div>
                    )}

                    {p.note && <div className="text-[11px] text-ink-3">{p.note}</div>}
                  </div>
                );
              })}
            </div>

            {/* Editable Local Estimation Caps for Claude & Codex */}
            {draft && (
              <div className="rounded-xl border border-line bg-canvas p-4 space-y-4 text-[12.5px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-[13.5px] font-medium text-ink">
                      {tr("Claude · Codex Plan Caps", "Claude · Codex 플랜 기준 한도 설정")}
                    </h3>
                    <p className="text-[11.5px] text-ink-3">
                      {tr(
                        "Adjust 5-hour and weekly active non-cached token caps to match your subscription tier.",
                        "구독 중인 티어에 맞춰 5시간·주간 비캐시 활성 토큰 기준치를 조정합니다."
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setModalOpen(false);
                      onOpenScheduler();
                    }}
                    className="btn-secondary h-8 px-2.5 text-[11.5px]"
                  >
                    {tr(
                      `Manage 5h Auto-Renewal (${formatNumber(quota.renewalCount)})`,
                      `5시간 자동 리뉴얼 관리 (${formatNumber(quota.renewalCount)})`
                    )}
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Claude Caps */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-ink">
                        {tr("Claude Caps", "Claude 한도")}
                      </span>
                      <div className="flex gap-1">
                        {CLAUDE_PLAN_PRESETS.map((pr) => (
                          <button
                            key={pr.id}
                            type="button"
                            onClick={() =>
                              setDraft({
                                ...draft,
                                claudePlan: pr.id,
                                claudeFiveHourTokens: pr.fiveHour,
                                claudeWeeklyTokens: pr.weekly,
                              })
                            }
                            className={`rounded border px-2 py-0.5 text-[11px] ${
                              draft.claudePlan === pr.id
                                ? "border-line-strong bg-raised text-ink"
                                : "border-line bg-card text-ink-3 hover:text-ink"
                            }`}
                          >
                            {pr.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block text-[11px] text-ink-3">
                          {tr("5h Token Cap", "5시간 토큰 한도")}
                        </label>
                        <input
                          aria-label={tr("5h Token Cap", "5시간 토큰 한도")}
                          type="number"
                          step="1000000"
                          min="100000"
                          value={draft.claudeFiveHourTokens}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              claudePlan: "custom",
                              claudeFiveHourTokens: Number(e.target.value),
                            })
                          }
                          className="surface-input h-8.5 w-full px-2.5 text-right font-mono text-[12px]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-ink-3">
                          {tr("Weekly Token Cap", "주간 토큰 한도")}
                        </label>
                        <input
                          aria-label={tr("Weekly Token Cap", "주간 토큰 한도")}
                          type="number"
                          step="5000000"
                          min="500000"
                          value={draft.claudeWeeklyTokens}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              claudePlan: "custom",
                              claudeWeeklyTokens: Number(e.target.value),
                            })
                          }
                          className="surface-input h-8.5 w-full px-2.5 text-right font-mono text-[12px]"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Codex Caps */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-ink">
                        {tr("Codex Caps", "Codex 한도")}
                      </span>
                      <div className="flex gap-1">
                        {CODEX_PLAN_PRESETS.map((pr) => (
                          <button
                            key={pr.id}
                            type="button"
                            onClick={() =>
                              setDraft({
                                ...draft,
                                codexPlan: pr.id,
                                codexFiveHourTokens: pr.fiveHour,
                                codexWeeklyTokens: pr.weekly,
                              })
                            }
                            className={`rounded border px-2 py-0.5 text-[11px] ${
                              draft.codexPlan === pr.id
                                ? "border-line-strong bg-raised text-ink"
                                : "border-line bg-card text-ink-3 hover:text-ink"
                            }`}
                          >
                            {pr.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block text-[11px] text-ink-3">
                          {tr("5h Token Cap", "5시간 토큰 한도")}
                        </label>
                        <input
                          aria-label={tr("5h Token Cap", "5시간 토큰 한도")}
                          type="number"
                          step="1000000"
                          min="100000"
                          value={draft.codexFiveHourTokens}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              codexPlan: "custom",
                              codexFiveHourTokens: Number(e.target.value),
                            })
                          }
                          className="surface-input h-8.5 w-full px-2.5 text-right font-mono text-[12px]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-ink-3">
                          {tr("Weekly Token Cap", "주간 토큰 한도")}
                        </label>
                        <input
                          aria-label={tr("Weekly Token Cap", "주간 토큰 한도")}
                          type="number"
                          step="5000000"
                          min="500000"
                          value={draft.codexWeeklyTokens}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              codexPlan: "custom",
                              codexWeeklyTokens: Number(e.target.value),
                            })
                          }
                          className="surface-input h-8.5 w-full px-2.5 text-right font-mono text-[12px]"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                onClick={() => void onRefresh()}
                className="btn-secondary inline-flex h-9 items-center gap-1.5 px-3 text-[12.5px]"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 text-ink-3 ${loading ? "animate-spin" : ""}`}
                  strokeWidth={1.5}
                />
                {tr("Refresh Now", "지금 다시 조회")}
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="btn-secondary h-9 px-3.5 text-[12.5px]"
                >
                  {tr("Close", "닫기")}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveLimits()}
                  className="btn-primary inline-flex h-9 items-center gap-1.5 px-4 text-[12.5px]"
                >
                  <Save className="h-3.5 w-3.5" strokeWidth={1.5} />
                  {saving ? tr("Saving…", "저장 중") : tr("Save Caps", "한도 저장")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
