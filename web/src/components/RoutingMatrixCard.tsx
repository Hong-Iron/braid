import { useEffect, useState } from "react";
import { RefreshCw, Save } from "lucide-react";
import type {
  EffortLevel,
  HarnessId,
  HarnessStatus,
  RoutingRule,
  TaskPurpose,
} from "../types";
import { api } from "../lib/api";
import { ALL_HARNESSES, HARNESS_META } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { ModelSelect, pickDefaultModelForHarness } from "./ModelSelect";

interface RoutingMatrixCardProps {
  harnesses: HarnessStatus[];
  onRefreshHarnesses: () => Promise<void>;
  onNotice?: (msg: string) => void;
  title?: string;
  subtitle?: string;
}

const PURPOSE_I18N: Record<
  TaskPurpose,
  { labelEn: string; descEn: string; labelKo: string; descKo: string }
> = {
  explore: {
    labelEn: "Code Exploration / Search / Log Analysis",
    descEn: "Offload bulky repo scans and log triage to free local Hermes models",
    labelKo: "코드 탐색 / 검색 / 로그 분석",
    descKo: "대용량 파일 탐색과 로그 스캔을 로컬 무료 모델(Hermes)로 오프로딩",
  },
  summarize: {
    labelEn: "Summarization / Docs / Handoff Compression",
    descEn: "Compress long histories, diffs, and docs on $0 local models to save paid context",
    labelKo: "요약 / 문서화 / 핸드오프 압축",
    descKo: "긴 대화 기록·Diff·문서 요약을 $0 로컬 모델로 처리해 유료 컨텍스트 절감",
  },
  plan: {
    labelEn: "Architecture / Research / Planning",
    descEn: "Use Google Antigravity's separate quota pool to preserve Claude quota during design",
    labelKo: "아키텍처 설계 / 리서치 / 계획",
    descKo: "Google Antigravity 별도 쿼터 풀을 사용해 Claude 쿼터를 아끼며 설계",
  },
  code: {
    labelEn: "Core Implementation / Multi-file Edits",
    descEn: "Feed compressed handoff briefs to Claude Sonnet for precise edits at minimum tokens",
    labelKo: "핵심 구현 / 멀티파일 수정",
    descKo: "압축된 핸드오프 브리프를 받아 Claude Sonnet이 최소 토큰으로 정밀 구현",
  },
  "deep-debug": {
    labelEn: "Deep Debugging / Refactoring",
    descEn: "Reserve Opus / High Effort selectively for complex bugs and architectural refactors",
    labelKo: "고난도 디버깅 / 리팩터링",
    descKo: "난이도 높은 버그·설계 문제에만 선택적으로 Opus/High Effort 투입",
  },
  review: {
    labelEn: "Code Review / Test Verification",
    descEn: "Run first-pass checks on AGY Flash or Hermes, escalating to Claude only on issues",
    labelKo: "코드 리뷰 / 테스트 검증",
    descKo: "AGY Flash 또는 Hermes로 1차 검증 후 이슈 시에만 Claude 에스컬레이션",
  },
  monitor: {
    labelEn: "Scheduled Monitoring / Health Checks",
    descEn: "Keep recurring cron checks 100% on local Hermes models for $0 fixed cost",
    labelKo: "예약 모니터링 / 정기 점검",
    descKo: "주기적 Cron 점검은 100% Hermes 로컬 모델로 실행해 고정비 $0 유지",
  },
};

export function RoutingMatrixCard({
  harnesses,
  onRefreshHarnesses,
  onNotice,
  title,
  subtitle,
}: RoutingMatrixCardProps) {
  const { tr } = useI18n();
  const [rules, setRules] = useState<RoutingRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingPurpose, setSavingPurpose] = useState<TaskPurpose | "all" | null>(null);
  const [localNotice, setLocalNotice] = useState<string | null>(null);

  const emitNotice = (msg: string) => {
    if (onNotice) {
      onNotice(msg);
    } else {
      setLocalNotice(msg);
      window.setTimeout(() => setLocalNotice(null), 2200);
    }
  };

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api<RoutingRule[]>("/api/routing/rules")
      .then((list) => {
        if (alive) setRules(list);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const updateLocalRule = (purpose: TaskPurpose, patch: Partial<RoutingRule>) => {
    setRules((prev) => prev.map((r) => (r.purpose === purpose ? { ...r, ...patch } : r)));
  };

  const handleSaveRule = async (rule: RoutingRule) => {
    setSavingPurpose(rule.purpose);
    try {
      await api(`/api/routing/rules/${rule.purpose}`, {
        method: "PUT",
        body: JSON.stringify(rule),
      });
      const copy = PURPOSE_I18N[rule.purpose];
      const displayLabel = copy ? tr(copy.labelEn, copy.labelKo) : rule.label;
      emitNotice(tr(`Saved "${displayLabel}"`, `"${displayLabel}" 저장됨`));
    } finally {
      setSavingPurpose(null);
    }
  };

  const handleSaveAll = async () => {
    if (rules.length === 0) return;
    setSavingPurpose("all");
    try {
      await Promise.all(
        rules.map((rule) =>
          api(`/api/routing/rules/${rule.purpose}`, {
            method: "PUT",
            body: JSON.stringify(rule),
          })
        )
      );
      emitNotice(
        tr("All purpose routing rules saved", "모든 목적별 배치 · 모델 규칙이 저장되었습니다")
      );
    } finally {
      setSavingPurpose(null);
    }
  };

  return (
    <section className="surface-card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3.5">
        <div>
          <h2 className="text-[14px] font-semibold text-ink">
            {title ??
              tr(
                "Purpose-Based Harness & Model Assignment",
                "목적별 하네스 · 모델 배치 설정"
              )}
          </h2>
          <p className="mt-0.5 text-[12px] text-ink-3">
            {subtitle ??
              tr(
                "Assign primary/fallback harnesses, live models, effort levels, and per-run USD caps for each task purpose.",
                "작업 목적별로 1차/폴백 하네스, 실시간 모델, 추론 강도(Effort), 1회 한도($)를 설정합니다."
              )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {localNotice && (
            <span className="rounded-lg border border-accent/30 bg-deep px-2.5 py-1 text-[11.5px] text-accent">
              {localNotice}
            </span>
          )}
          <button
            type="button"
            onClick={() => void onRefreshHarnesses()}
            className="btn-secondary inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1.5 px-2.5 text-[12px]"
          >
            <RefreshCw className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
            {tr("Refresh Models", "모델 목록 새로고침")}
          </button>
          <button
            type="button"
            disabled={loading || savingPurpose !== null || rules.length === 0}
            onClick={() => void handleSaveAll()}
            className="btn-primary inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1.5 px-3 text-[12px]"
          >
            <Save className="h-3.5 w-3.5" strokeWidth={1.5} />
            {savingPurpose === "all"
              ? tr("Saving...", "저장 중...")
              : tr("Save All", "전체 저장")}
          </button>
        </div>
      </div>

      {loading && rules.length === 0 ? (
        <div className="p-6 text-center text-[12.5px] text-ink-3">
          {tr("Loading purpose routing rules...", "목적별 배치 규칙을 불러오는 중...")}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[12.5px]">
            <thead className="whitespace-nowrap border-b border-line bg-canvas text-[12px] text-ink-3">
              <tr>
                <th className="px-4 py-2.5 font-normal">{tr("Purpose", "목적")}</th>
                <th className="px-2.5 py-2.5 font-normal">{tr("Primary Harness", "1차 하네스")}</th>
                <th className="px-2.5 py-2.5 font-normal">{tr("Primary Model", "1차 모델")}</th>
                <th className="px-2.5 py-2.5 font-normal">Effort</th>
                <th className="px-2.5 py-2.5 font-normal">
                  {tr("Fallback Harness", "폴백 하네스")}
                </th>
                <th className="px-2.5 py-2.5 font-normal">{tr("Fallback Model", "폴백 모델")}</th>
                <th className="px-2.5 py-2.5 font-normal">{tr("Max / Run ($)", "1회 한도($)")}</th>
                <th className="px-4 py-2.5 text-right font-normal">{tr("Save", "저장")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rules.map((r) => {
                const copy = PURPOSE_I18N[r.purpose];
                const label = copy ? tr(copy.labelEn, copy.labelKo) : r.label;
                const desc = copy ? tr(copy.descEn, copy.descKo) : r.description;
                return (
                  <tr key={r.purpose} className="hover:bg-raised/45">
                    <td className="min-w-[190px] px-4 py-3">
                      <div className="font-medium text-ink">{label}</div>
                      <div className="text-[11.5px] text-ink-3">{desc}</div>
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-3">
                      <select
                        aria-label={`${label}: ${tr("Primary harness", "기본 하네스")}`}
                        value={r.primaryHarness}
                        onChange={(e) => {
                          const nextHarness = e.target.value as HarnessId;
                          updateLocalRule(r.purpose, {
                            primaryHarness: nextHarness,
                            primaryModel: pickDefaultModelForHarness(
                              nextHarness,
                              harnesses,
                              r.primaryModel
                            ),
                          });
                        }}
                        className="surface-input h-8 w-[88px] px-2 text-[12px]"
                      >
                        {ALL_HARNESSES.map((h) => (
                          <option key={h} value={h}>
                            {HARNESS_META[h].label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-3">
                      <ModelSelect
                        harness={r.primaryHarness}
                        harnesses={harnesses}
                        value={r.primaryModel}
                        aria-label={`${label}: ${tr("Primary model", "기본 모델")}`}
                        onChange={(m) => updateLocalRule(r.purpose, { primaryModel: m })}
                        className="h-8 w-[168px]"
                      />
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-3">
                      <select
                        aria-label={`${label}: ${tr("Effort", "추론 강도")}`}
                        value={r.effort}
                        onChange={(e) =>
                          updateLocalRule(r.purpose, { effort: e.target.value as EffortLevel })
                        }
                        className="surface-input h-8 w-[84px] px-2 text-[12px]"
                      >
                        <option value="low">low</option>
                        <option value="medium">medium</option>
                        <option value="high">high</option>
                        <option value="xhigh">xhigh</option>
                        <option value="max">max</option>
                      </select>
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-3">
                      <select
                        aria-label={`${label}: ${tr("Fallback harness", "폴백 하네스")}`}
                        value={r.fallbackHarness}
                        onChange={(e) => {
                          const nextHarness = e.target.value as HarnessId;
                          updateLocalRule(r.purpose, {
                            fallbackHarness: nextHarness,
                            fallbackModel: pickDefaultModelForHarness(
                              nextHarness,
                              harnesses,
                              r.fallbackModel
                            ),
                          });
                        }}
                        className="surface-input h-8 w-[88px] px-2 text-[12px]"
                      >
                        {ALL_HARNESSES.map((h) => (
                          <option key={h} value={h}>
                            {HARNESS_META[h].label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-3">
                      <ModelSelect
                        harness={r.fallbackHarness}
                        harnesses={harnesses}
                        value={r.fallbackModel}
                        aria-label={`${label}: ${tr("Fallback model", "폴백 모델")}`}
                        onChange={(m) => updateLocalRule(r.purpose, { fallbackModel: m })}
                        className="h-8 w-[168px]"
                      />
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-3">
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        aria-label={`${label}: ${tr("Max USD per run", "1회 한도(USD)")}`}
                        value={r.maxBudgetUsd || ""}
                        placeholder={tr("None", "없음")}
                        title={tr("Empty = no cap", "비우면 상한 없음")}
                        onChange={(e) =>
                          updateLocalRule(r.purpose, {
                            maxBudgetUsd: Number(e.target.value || 0),
                          })
                        }
                        className="surface-input h-8 w-16 px-2 text-right font-mono text-[12px] tabular-nums"
                      />
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      <button
                        type="button"
                        disabled={savingPurpose === r.purpose || savingPurpose === "all"}
                        onClick={() => void handleSaveRule(r)}
                        className="btn-secondary inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1 px-2.5 text-[12px]"
                      >
                        <Save className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
                        {savingPurpose === r.purpose
                          ? tr("...", "...")
                          : tr("Save", "저장")}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
